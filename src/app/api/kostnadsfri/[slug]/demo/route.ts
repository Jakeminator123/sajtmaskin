import { randomUUID } from "node:crypto";
import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import { ensureSessionIdFromRequest } from "@/lib/auth/session";
import { createToken, setAuthCookie } from "@/lib/auth/auth";
import { alinaAudience } from "@/lib/avatar/alina-audience";
import { ALINA_CAMPAIGN_PASS_COOKIE, ALINA_CAMPAIGN_PASS_MAX_AGE, createAlinaCampaignPass } from "@/lib/avatar/alina-campaign-pass";
import { alinaAvailable } from "@/lib/avatar/alina-local";
import { recordPageView } from "@/lib/db/services/analytics";
import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { findOrCreateKostnadsfriCampaignUser } from "@/lib/db/services/kostnadsfri-account";
import { withQuickDemo } from "@/lib/db/services/kostnadsfri-quick";
import { getUserByEmail } from "@/lib/db/services/users";
import { openQuickBuilder, QuickBuilderUnavailable } from "@/lib/db/services/kostnadsfri-builder";
import { getKostnadsfriCampaignPolicy, hasKostnadsfriQuickBuild } from "@/lib/db/services/kostnadsfri-campaign";
import { hasQuickBuilderCampaignMarker, readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import { createKostnadsfriCampaignReceipt, KOSTNADSFRI_CAMPAIGN_COOKIE, KOSTNADSFRI_CAMPAIGN_RECEIPT_MAX_AGE } from "@/lib/kostnadsfri/campaign-receipt";
import { quickMailCorrelationFromView } from "@/lib/kostnadsfri/quick-mail-link";
import { isInviteSlug, kostnadsfriEventPath, kostnadsfriStepEventPath, quickMailCorrelationReferrer, type KostnadsfriAnalyticsEvent } from "@/lib/kostnadsfri/analytics-paths";
import { normalizeAlinaPlan } from "@/lib/kostnadsfri/alina-plan";
import { alinaStartInputSchema, normalizeAlinaAnswers } from "@/lib/kostnadsfri/alina-start-prompt";
import { readAlinaStyle } from "@/lib/kostnadsfri/alina-style";
import { visibleEdits } from "@/lib/kostnadsfri/sketch-edits";
import { startPageFloor } from "@/lib/kostnadsfri/draft-floor";
import { normalizeDraftLook } from "@/lib/kostnadsfri/draft-look";
import { QUICK_START_PARAM } from "@/lib/kostnadsfri/quick-start";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { acceptsQuickKey, isQuickMailViewToken, QUICK_EDIT_LIMIT, quickEditingPaused, quickEnabled, quickSessionKey, readQuickDemo, readQuickDemoForReentry, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { reserveQuickEdit, rewriteQuickSite, settleQuickEdit } from "@/lib/kostnadsfri/quick-edit";
import { renderQuickSiteHtml, type QuickSite } from "@/lib/kostnadsfri/quick-site";
import { withRateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;
const cookieName = "sajtmaskin_quick_demo";
const privateHeaders = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
const editKeySchema = z.string().regex(/^[\w-]{43}$/);
const action = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("view"), editKey: editKeySchema.optional(), firstLoad: z.boolean().optional() }),
  z.object({ kind: z.literal("state"), editKey: editKeySchema.optional(), firstLoad: z.boolean().optional() }), z.object({ kind: z.literal("download") }),
  z.object({ kind: z.literal("start"), editKey: editKeySchema }),
  // `switchAccount` from an older open page is stripped by zod: there is no step to confirm.
  z.object({ kind: z.literal("builder"), editKey: editKeySchema.optional(), start: alinaStartInputSchema.optional() }),
  z.object({ kind: z.literal("edit"), id: z.uuid(), wish: z.string().trim().min(2).max(800) }),
]);

function reply(data: object, status = 200) { return NextResponse.json(data, { status, headers: privateHeaders }); }
const denied = () => reply({ error: "Den privata länken är inte tillgänglig." }, 403);
function snapshot(draft: QuickDemo) {
  return { remaining: QUICK_EDIT_LIMIT - draft.completed.length, html: renderQuickSiteHtml(draft.site), paused: quickEditingPaused(draft) };
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  if (!quickEnabled()) return denied();
  const { slug } = await params;
  if (!isInviteSlug(slug) || request.headers.get("origin") !== request.nextUrl.origin) return denied();
  return withRateLimit(request, "kostnadsfri:demo", async () => {
    // Reserve room for up to 14 edited section headings. Other actions keep their original budget.
    const body = await readRequestTextWithLimit(request, 12_288);
    if (!body.ok) return reply({ error: "För stort önskemål." }, 413);
    let json: unknown;
    try { json = JSON.parse(body.text); } catch { return reply({ error: "Ogiltig begäran." }, 400); }
    const parsed = action.safeParse(json);
    if (new TextEncoder().encode(body.text).byteLength > 4_096 &&
        !(parsed.success && parsed.data.kind === "builder" && parsed.data.start?.edits?.headings?.length)) {
      return reply({ error: "För stort önskemål." }, 413);
    }
    if (!parsed.success) return reply({ error: "Ogiltig demoåtgärd." }, 400);
    const command = parsed.data;
    const page = await getKostnadsfriPageBySlug(slug);
    const live = page && readQuickDemo(page);
    // Återinträde (2026-12-07): past the proposal's time limit or the invitation's
    // end date, a proposal that opened the builder only shows its state and opens it.
    const draft = live || (page && readQuickDemoForReentry(page));
    const viewKey = request.headers.get("x-quick-view");
    if (!page || !draft || !acceptsQuickKey(page, draft, viewKey, "view")) return denied();
    if (!live && command.kind !== "view" && command.kind !== "state" && command.kind !== "builder") return denied();
    const session = ensureSessionIdFromRequest(request);
    const cookie = request.cookies.get(cookieName)?.value;
    const hasSessionKey = acceptsQuickKey(page, draft, cookie, "session", session.sessionId);
    // D1: the mail's own 27-char token gives the start right; the long view key does not.
    const hasMailToken = isQuickMailViewToken(page, draft, viewKey);
    const serverCorrelation = quickMailCorrelationFromView(viewKey, page, draft);
    const correlation = serverCorrelation ??
      quickMailCorrelationReferrer(request.headers.get("x-mail-id"), request.headers.get("x-mail-variant"));
    const userAgent = request.headers.get("user-agent") ?? undefined;
    const metric = (kind: Exclude<KostnadsfriAnalyticsEvent, "besok">, userId?: string | null) =>
      ({ kind, sessionId: session.sessionId, userId: userId ?? undefined, userAgent, correlation });
    const track = (event: "snabbvisning" | "nedladdning") => {
      after(async () => {
        try {
          if (event === "nedladdning" && hasSessionKey && draft.demoUserId) {
            const ownerId = draft.demoUserId;
            const recorded = await withQuickDemo(slug, (lockedPage, current) => {
              if (current.demoUserId !== ownerId || !acceptsQuickKey(lockedPage, current, cookie, "session", session.sessionId)) {
                return { result: false };
              }
              return { result: true, event: metric(event, ownerId) };
            }, ownerId);
            if (recorded) return;
          }
          await recordPageView(kostnadsfriEventPath(slug, event), session.sessionId, undefined,
            undefined, userAgent, correlation);
        } catch { console.error("[kostnadsfri/demo] Kunde inte registrera händelsen", event); }
      });
    };
    const withSession = (response: NextResponse) => {
      for (const value of session.setCookies) response.headers.append("Set-Cookie", value);
      return response;
    };

    if (command.kind === "view" || command.kind === "state") {
      const hasEditKey = acceptsQuickKey(page, draft, command.editKey, "edit");
      let canEdit = false;
      let canStart = false;
      if (hasEditKey || hasMailToken || (hasSessionKey && draft.demoUserId)) {
        const owner = await getUserByEmail(kostnadsfriCampaignEmail(slug));
        const available = owner
          ? isUnclaimedCampaignAccount(owner) && (!draft.demoUserId || draft.demoUserId === owner.id)
          : !draft.demoUserId;
        canEdit = Boolean(draft.demoUserId) && hasSessionKey && available;
        canStart = (hasEditKey || hasMailToken) && available;
      }
      const marker = readQuickBuilderCampaignMarker(page.extra_data);
      let remaining = QUICK_EDIT_LIMIT - draft.completed.length;
      let verifying = 0;
      if (marker && (canEdit || canStart) && draft.demoUserId) {
        const policy = await getKostnadsfriCampaignPolicy({ projectId: marker.projectId, chatId: marker.chatId, userId: draft.demoUserId, phase: "continuation" });
        // A cost guard (D5) that withholds the free build leaves no free change to
        // promise: the builder's credit gate refuses it, so the counter shows 0.
        remaining = policy?.quickBlocked ? 0 : policy?.quickRemaining ?? 0;
        verifying = policy?.quickVerifying ?? 0;
      }
      // D6: the mail token page's first state call counts the view without consent.
      // Every other page (the classic path's long key) counts only on "view",
      // which it sends after cookie consent, exactly as before 2026-12-07.
      if (command.kind === "view" || (command.firstLoad && hasMailToken)) track("snabbvisning");
      // Alina's question flow is shown only to the mail token's page that may still start.
      if (command.firstLoad && canStart && hasMailToken && !marker) {
        after(async () => {
          try {
            await recordPageView(kostnadsfriStepEventPath(slug, "alina"), session.sessionId, undefined,
              undefined, userAgent, serverCorrelation);
          } catch { console.error("[kostnadsfri/demo] Kunde inte registrera händelsen", "alina"); }
        });
      }
      // H30 PR B: where Alina's question flow shows, and `campaign` is in the audience
      // with a talserver, she may say her script aloud. A signed pass lets the scene
      // and `/api/alina/*` serve this page only.
      const pass = live && hasMailToken && canStart && !marker && alinaAudience().campaign && alinaAvailable(request)
        ? await createAlinaCampaignPass(slug) : null;
      const inBuilder = Boolean(marker && (canEdit || canStart));
      // Återbesök (ägarbeslut 2026-12-10): only the mail's short link, and only when
      // it may open the builder already, learns that the first build has begun or
      // is done; its page then goes on to the builder with the `builder` call below.
      // A failed read leaves the page as before («Fortsätt där ni slutade»).
      const built = inBuilder && hasMailToken
        ? await hasKostnadsfriQuickBuild(page).catch(() => {
          console.error("[kostnadsfri/demo] Kunde inte läsa om bygget finns");
          return false;
        })
        : false;
      // `live`: the proposal still holds. False only on återinträde, where download is not given.
      const response = withSession(reply({ remaining, verifying, canEdit, canStart, inBuilder, built, paused: quickEditingPaused(draft), live: Boolean(live), ...(pass ? { voice: true } : {}) }));
      if (pass) {
        response.cookies.set(ALINA_CAMPAIGN_PASS_COOKIE, pass, {
          httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "strict", path: "/", maxAge: ALINA_CAMPAIGN_PASS_MAX_AGE,
        });
      }
      return response;
    }
    if (command.kind === "download") {
      track("nedladdning");
      return withSession(new NextResponse(renderQuickSiteHtml(draft.site), { headers: { ...privateHeaders,
        "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${slug}.html"` } }));
    }
    if (command.kind === "builder") {
      if (!acceptsQuickKey(page, draft, command.editKey, "edit") && !hasMailToken && !(hasSessionKey && draft.demoUserId)) return denied();
      // Kund direkt (ägarbeslut 2026-12-08): the link's builder always opens on the
      // invitation's campaign account. A visitor signed in with another account is
      // switched by the auth cookie below, without a confirmation step; a claimed
      // invitation is denied before the cookie is touched, so that session stays.
      const user = await findOrCreateKostnadsfriCampaignUser({ email: kostnadsfriCampaignEmail(slug), companyName: page.company_name });
      if (!isUnclaimedCampaignAccount(user)) return denied();
      try {
        // Alina's answers count only from the mail token's own page; any other key ignores them.
        const answers = command.start && hasMailToken ? normalizeAlinaAnswers(draft.site, command.start.answers) : undefined;
        // A choice that is not the plan's own ids is dropped whole: the build then runs without a plan.
        const sections = answers && command.start?.sections
          ? normalizeAlinaPlan(draft.site, answers, command.start.sections) ?? undefined : undefined;
        // The style counts only as one of the server's own ids; anything else is no choice.
        const style = answers ? readAlinaStyle(command.start?.style)?.id : undefined;
        // The draft's look counts only for a themed draft and only when it is not its own.
        const look = answers ? normalizeDraftLook(draft.site, command.start?.look) : undefined;
        const edits = answers && command.start?.edits
          ? visibleEdits(startPageFloor(draft.site, answers, sections ?? []), command.start.edits) : undefined;
        // One page counts only as the literal tick; absent is the builder's Auto.
        const onePage = answers && command.start?.onePage === true ? (true as const) : undefined;
        const start = answers
          ? { answers, ...(edits && { edits }), ...(sections ? { sections } : {}), ...(style ? { style } : {}),
              ...(look !== undefined ? { look } : {}), ...(onePage ? { onePage } : {}) }
          : undefined;
        const opened = await openQuickBuilder({ slug, userId: user.id, sessionId: session.sessionId, viewKey,
          editKey: command.editKey, sessionKey: cookie, correlation, userAgent, start });
        const secure = request.nextUrl.protocol === "https:";
        await setAuthCookie(createToken(user.id, user.email, user.password_hash), { secure });
        const query = new URLSearchParams({ project: opened.marker.projectId, chatId: opened.marker.chatId });
        if (opened.quickStartId) query.set(QUICK_START_PARAM, opened.quickStartId);
        const response = reply({ url: "/builder?" + query.toString() });
        response.cookies.set(cookieName, quickSessionKey(page, opened.draft, session.sessionId), {
          httpOnly: true, secure, sameSite: "strict", path: `/api/kostnadsfri/${slug}/demo`,
          maxAge: Math.max(0, Math.floor((opened.draft.expiresAt - Date.now()) / 1000)),
        });
        response.cookies.set(KOSTNADSFRI_CAMPAIGN_COOKIE, createKostnadsfriCampaignReceipt({ slug, sessionId: session.sessionId }), {
          httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: KOSTNADSFRI_CAMPAIGN_RECEIPT_MAX_AGE,
        });
        // The page's voice pass ends where the builder starts (H30 PR B).
        if (request.cookies.has(ALINA_CAMPAIGN_PASS_COOKIE)) {
          response.cookies.set(ALINA_CAMPAIGN_PASS_COOKIE, "", { httpOnly: true, secure, sameSite: "strict", path: "/", maxAge: 0 });
        }
        return withSession(response);
      } catch (error) {
        if (error instanceof QuickBuilderUnavailable) return reply({ error: error.message }, error.status);
        console.error("[kostnadsfri/demo] Det gick inte att öppna byggaren", error instanceof Error ? error.name : "unknown");
        return reply({ error: "Byggaren kunde inte öppnas. Försök igen." }, 503);
      }
    }
    if (hasQuickBuilderCampaignMarker(page.extra_data)) return reply({ error: "Fortsätt redigera i byggaren." }, 409);
    if (command.kind === "start") {
      if (!acceptsQuickKey(page, draft, command.editKey, "edit")) return denied();
      const user = await findOrCreateKostnadsfriCampaignUser({ email: kostnadsfriCampaignEmail(slug), companyName: page.company_name });
      if (!isUnclaimedCampaignAccount(user)) return denied();
      const start = await withQuickDemo(slug, (row, current) => {
        if (hasQuickBuilderCampaignMarker(row.extra_data) || !acceptsQuickKey(row, current, command.editKey, "edit") || (current.demoUserId && current.demoUserId !== user.id)) return { result: null };
        const first = !current.demoUserId;
        return { result: { draft: current }, next: first ? { ...current, demoUserId: user.id } : undefined,
          event: first ? metric("demokonto", user.id) : undefined };
      }, user.id);
      if (!start) return denied();
      const response = reply({ remaining: QUICK_EDIT_LIMIT - start.draft.completed.length, canEdit: true, paused: quickEditingPaused(start.draft) });
      response.cookies.set(cookieName, quickSessionKey(page, start.draft, session.sessionId), {
        httpOnly: true, secure: request.nextUrl.protocol === "https:", sameSite: "strict",
        path: `/api/kostnadsfri/${slug}/demo`, maxAge: Math.floor((start.draft.expiresAt - Date.now()) / 1000),
      });
      return withSession(response);
    }
    if (!hasSessionKey || !draft.demoUserId) return denied();
    const lease = randomUUID();
    type Reservation = { state: "denied" | "busy" | "empty" | "unavailable" | "complete" | "reserved"; draft: QuickDemo };
    const reserved = await withQuickDemo<Reservation>(slug, (row, current) => {
      if (hasQuickBuilderCampaignMarker(row.extra_data) || !acceptsQuickKey(row, current, cookie, "session", session.sessionId)) return { result: { state: "denied", draft: current } };
      const { next, result } = reserveQuickEdit(current, command.id, lease);
      return { result: { state: result, draft: current }, next,
        event: next ? metric("demoonskemal", current.demoUserId) : undefined };
    }, draft.demoUserId);
    if (!reserved || reserved.state === "denied") return denied();
    if (reserved.state === "complete") return reply(snapshot(reserved.draft));
    if (reserved.state === "empty") return reply({ error: "Alla tre textändringar är använda." }, 409);
    if (reserved.state === "unavailable") return reply({ paused: true, error: "Textredigeringen har pausats efter upprepade försök. Du kan fortfarande öppna och ladda ned sajten." }, 429);
    if (reserved.state === "busy") return reply({ error: "En textändring pågår. Prova igen om en stund." }, 409);
    let copy: Pick<QuickSite, "heading" | "introduction"> | undefined;
    try { copy = await rewriteQuickSite(reserved.draft.site, command.wish, draft.demoUserId, session.sessionId); }
    catch { /* Release below. A failed or unchanged answer costs no prompt. */ }
    const updated = await withQuickDemo(slug, (row, current) => {
      if (hasQuickBuilderCampaignMarker(row.extra_data)) return { result: null };
      const next = settleQuickEdit(current, lease, copy);
      return { result: next, next: next ?? undefined,
        event: next ? metric(copy ? "demoandring" : "demofel", current.demoUserId) : undefined };
    }, draft.demoUserId, lease);
    if (!updated || !copy) {
      return reply({ paused: updated ? quickEditingPaused(updated) : false, error: "Ändringen kunde inte sparas. Ditt önskemål har inte förbrukat en tur." }, 503);
    }
    return reply(snapshot(updated));
  });
}
