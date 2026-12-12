import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appProjects, engineVersions, kostnadsfriCampaignEntitlements, kostnadsfriPages, users } from "@/lib/db/schema";
import { kostnadsfriStepEventPath } from "@/lib/kostnadsfri/analytics-paths";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import { alinaCompanyFacts, composeAlinaStartPrompt } from "@/lib/kostnadsfri/alina-start-prompt";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import type { CampaignFirstBuildInput } from "@/lib/kostnadsfri/campaign-first-build";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import { hasUnreadableQuickDemo, readQuickDemo, readQuickDemoForReentry } from "@/lib/kostnadsfri/quick-access";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import {
  readQuickStartRecord,
  type QuickStartConsumeResponse,
  type QuickStartRecord,
  type QuickStartReleaseResponse,
} from "@/lib/kostnadsfri/quick-start";
import { DEFAULT_MODEL_ID } from "@/lib/models/catalog";
import { recordPageView } from "./analytics";
import { activeQuickBuilderCampaignMarker, getKostnadsfriCampaignPolicy, readQuickStartChatTaken } from "./kostnadsfri-campaign";
import { assertDbConfigured, type KostnadsfriPage } from "./shared";

/** The signed-in account is not the invitation's unclaimed campaign owner. */
export class QuickStartDenied extends Error {
  readonly status = 403;
  constructor() {
    super("Starten hör till ett annat konto.");
  }
}

export type QuickStartConsumeResult = QuickStartConsumeResponse & { httpStatus: number };

export const QUICK_START_MESSAGES = {
  // True as long as nothing else changes the site first: a later visit through the
  // mail link gets the same open start back from openQuickBuilder and runs it here.
  daily_cap: "Skissen är sparad. Det första bygget kan inte starta just nu, men det väntar på er. Öppna länken från mejlet igen i morgon så startar det härifrån.",
  disabled: "Skissen är sparad. Det första bygget är pausat just nu, men det väntar på er. Öppna länken från mejlet igen senare så startar det härifrån.",
  not_found: "Starten hittades inte. Skissen finns kvar här i byggaren.",
  // The build reached the server (a turn in the chat, or one running now): the chat shows how it goes.
  consumed: "Bygget har redan startats. Följ det i chatten här i byggaren.",
  moved_on: "Sajten har redan ändrats efter skissen, så den första starten behövs inte längre.",
  // No free change is left (or a cost guard applies): no hint that writing in the chat is free.
  no_free_build: "Bygget kunde inte starta av sig självt. Skissen finns kvar här i byggaren.",
} as const;

type UnavailableReason = Extract<QuickStartConsumeResponse, { status: "unavailable" }>["reason"];

function unavailable(reason: UnavailableReason): QuickStartConsumeResult {
  return { status: "unavailable", reason, message: QUICK_START_MESSAGES[reason], httpStatus: reason === "not_found" ? 404 : 409 };
}

function matches(record: QuickStartRecord | null, input: { id: string; projectId: string; chatId: string }): record is QuickStartRecord {
  return Boolean(record && record.id === input.id && record.projectId === input.projectId && record.chatId === input.chatId);
}

/**
 * Releases a pending Alina start to the signed-in unclaimed campaign account
 * that owns the project, only while the chat still stands on its seeded first
 * version, and under the free-build guards. A capped day consumes nothing.
 *
 * A start the builder already took is handed out again only while nothing of
 * its build has reached the server (`readQuickStartChatTaken`: no customer
 * turn, no later version, no build holding the chat's lock), so a lost answer
 * or a reload before the send does not strand the company on its draft. Two
 * holders of the prompt (two tabs) can then both send; the build route lets
 * only one build through: the chat's build lock refuses the second while the
 * first runs (409 `generation_in_progress`), and once the first has saved a
 * version the stale-base gate refuses a send made for the draft.
 */
export async function consumeQuickStart(input: {
  checkOnly?: boolean;
  id: string;
  projectId: string;
  chatId: string;
  user: { id: string; email: string; provider?: string | null };
}): Promise<QuickStartConsumeResult> {
  assertDbConfigured();
  const [entitlement] = await db
    .select()
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
    .limit(1);
  const [page] = entitlement?.kostnadsfri_page_id
    ? await db.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, entitlement.kostnadsfri_page_id)).limit(1)
    : [];
  if (!entitlement || !page || page.slug !== entitlement.invitation_slug) return unavailable("not_found");
  const record = readQuickStartRecord(page.extra_data);
  if (!matches(record, input)) return unavailable("not_found");
  if (input.user.email !== kostnadsfriCampaignEmail(page.slug) || !isUnclaimedCampaignAccount(input.user)) {
    throw new QuickStartDenied();
  }
  // Before the policy: a build already under way must not read as «no free build».
  if (record.consumedAt !== null) {
    const taken = await readQuickStartChatTaken(db, input.chatId);
    if (taken) return unavailable(taken);
  }

  const policy = await getKostnadsfriCampaignPolicy({
    projectId: input.projectId,
    userId: input.user.id,
    chatId: input.chatId,
    phase: "continuation",
  });
  if (!policy) throw new QuickStartDenied();
  if (policy.quickBlocked === "daily_cap" || policy.quickBlocked === "disabled") {
    return { status: "capped", reason: policy.quickBlocked, message: QUICK_START_MESSAGES[policy.quickBlocked], httpStatus: 200 };
  }
  if (!policy.benefit) return unavailable("no_free_build");

  return db.transaction(async (tx): Promise<QuickStartConsumeResult> => {
    const [locked] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, page.id)).for("update");
    const current = locked ? readQuickStartRecord(locked.extra_data) : null;
    if (!locked || !matches(current, input)) return unavailable("not_found");
    const [binding] = await tx
      .select()
      .from(kostnadsfriCampaignEntitlements)
      .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
      .limit(1);
    if (!binding || !sameKostnadsfriPageId(binding.kostnadsfri_page_id, locked.id)) return unavailable("not_found");
    const [owner] = await tx
      .select({ id: users.id, email: users.email, provider: users.provider })
      .from(users)
      .where(eq(users.id, input.user.id))
      .for("share");
    const [project] = await tx
      .select({ userId: appProjects.user_id })
      .from(appProjects)
      .where(eq(appProjects.id, input.projectId))
      .limit(1);
    if (!owner || owner.email !== kostnadsfriCampaignEmail(locked.slug) || !isUnclaimedCampaignAccount(owner) ||
        project?.userId !== input.user.id || binding.user_id !== input.user.id) {
      throw new QuickStartDenied();
    }
    const marker = activeQuickBuilderCampaignMarker(locked, binding);
    const draft = readQuickDemo(locked);
    if (!marker || !draft || marker.chatId !== input.chatId) return unavailable("no_free_build");
    if (marker.initialVersionId !== current.initialVersionId) return unavailable("moved_on");
    const [seeded] = await tx
      .select({ id: engineVersions.id })
      .from(engineVersions)
      .where(and(eq(engineVersions.id, marker.initialVersionId), eq(engineVersions.chatId, input.chatId)))
      .limit(1);
    const [later] = await tx
      .select({ id: engineVersions.id })
      .from(engineVersions)
      .where(and(eq(engineVersions.chatId, input.chatId), gt(engineVersions.versionNumber, 1)))
      .limit(1);
    if (!seeded || later) return unavailable("moved_on");
    // Taken before: again, under the row lock, only while nothing of its build reached the server.
    if (current.consumedAt !== null) {
      const taken = await readQuickStartChatTaken(tx, input.chatId);
      if (taken) return unavailable(taken);
    }
    // Validate before the builder switches tier. This is not a reservation:
    // the eventual consume repeats every guard under the same row lock.
    if (input.checkOnly) return { status: "ready", baseVersionId: marker.initialVersionId, httpStatus: 200 };

    // Same jsonb merge form as openQuickBuilder: only the quickStart key changes, under the row lock.
    // No `byggstart` here: the build route writes it once the build reaches it (`recordQuickStartReceived`).
    await writeQuickStart(tx, locked.id, { ...current, consumedAt: Date.now() });
    const prompt = composeAlinaStartPrompt({
      site: draft.site,
      facts: alinaCompanyFacts(locked, draft.site),
      answers: current.answers,
      sections: current.sections,
      style: current.style,
    });
    // Fixed script from the theme, the answers' ids and the chosen sections: no model call, no register text.
    // Without a stored choice the guide names the cube's defaults, the sketch's parts among them.
    const guide = buildAlinaBuildGuide({ site: alinaPlanSiteFor(draft.site), answers: current.answers, sections: current.sections });
    // The first build runs on the new-build default, Hög (owner decision 2026-12-11, D4's Hög again).
    return { status: "started", prompt, modelTier: DEFAULT_MODEL_ID, baseVersionId: marker.initialVersionId, guide, httpStatus: 200 };
  });
}

type QuickStartTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function writeQuickStart(tx: QuickStartTransaction, pageId: KostnadsfriPage["id"], record: QuickStartRecord) {
  await tx
    .update(kostnadsfriPages)
    .set({
      extra_data: sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb) || ${JSON.stringify({ quickStart: record })}::jsonb`,
      updated_at: new Date(),
    })
    .where(eq(kostnadsfriPages.id, pageId));
}

/**
 * `byggstart` (D6): the build route has taken the invitation's first build in
 * the builder's marker chat, that is written the customer's turn. Called by the
 * route right after that row, so the funnel counts builds that reached the
 * server, not prompts handed to a page. Written once per start, under the
 * page's row lock and with the correlation stored at `bygge`; a later turn in
 * the chat writes nothing. A start taken before 2026-12-12 (`firstConsumedAt`)
 * got its row at the consume and gets none here.
 */
export async function recordQuickStartReceived(input: {
  projectId: string;
  chatId: string;
  userId: string;
  sessionId?: string;
  userAgent?: string;
}): Promise<void> {
  assertDbConfigured();
  const [entitlement] = await db
    .select({ pageId: kostnadsfriCampaignEntitlements.kostnadsfri_page_id, slug: kostnadsfriCampaignEntitlements.invitation_slug })
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
    .limit(1);
  const pageId = entitlement?.pageId;
  if (!pageId) return;
  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, pageId)).for("update");
    if (!locked || locked.slug !== entitlement.slug) return;
    const record = readQuickStartRecord(locked.extra_data);
    const marker = readQuickBuilderCampaignMarker(locked.extra_data);
    if (!record || record.projectId !== input.projectId || record.chatId !== input.chatId ||
        marker?.projectId !== input.projectId || marker.chatId !== input.chatId) return;
    if (record.receivedAt !== undefined || record.firstConsumedAt !== undefined) return;
    await writeQuickStart(tx, locked.id, { ...record, receivedAt: Date.now() });
    await recordPageView(
      kostnadsfriStepEventPath(locked.slug, "byggstart"),
      input.sessionId,
      input.userId,
      undefined,
      input.userAgent,
      record.correlation,
      tx,
    );
  });
}

export type QuickStartReleaseResult = QuickStartReleaseResponse & { httpStatus: number };

/**
 * Hands a consumed start back when the builder's send did not get going
 * (refused, failed, aborted, or never sent because the tier kept changing).
 * Only the signed-in owner may do it, and only while the chat still stands on
 * its seeded first version; otherwise the build did happen and nothing changes.
 * The start can then run again from the builder's «Försök igen» or a later
 * visit. Every run it admits still counts toward the D5 failed-attempt guard,
 * so handing back never gives more free builds.
 */
export async function releaseQuickStart(input: {
  id: string;
  projectId: string;
  chatId: string;
  user: { id: string; email: string; provider?: string | null };
}): Promise<QuickStartReleaseResult> {
  assertDbConfigured();
  const notFound = { status: "unavailable" as const, reason: "not_found" as const, message: QUICK_START_MESSAGES.not_found, httpStatus: 404 };
  const [entitlement] = await db
    .select()
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
    .limit(1);
  if (!entitlement?.kostnadsfri_page_id) return notFound;
  const pageId = entitlement.kostnadsfri_page_id;
  return db.transaction(async (tx): Promise<QuickStartReleaseResult> => {
    const [locked] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, pageId)).for("update");
    const current = locked ? readQuickStartRecord(locked.extra_data) : null;
    if (!locked || locked.slug !== entitlement.invitation_slug || !matches(current, input)) return notFound;
    if (input.user.email !== kostnadsfriCampaignEmail(locked.slug) || !isUnclaimedCampaignAccount(input.user)) {
      throw new QuickStartDenied();
    }
    const [owner] = await tx
      .select({ id: users.id, email: users.email, provider: users.provider })
      .from(users)
      .where(eq(users.id, input.user.id))
      .for("share");
    const [project] = await tx
      .select({ userId: appProjects.user_id })
      .from(appProjects)
      .where(eq(appProjects.id, input.projectId))
      .limit(1);
    if (!owner || owner.email !== kostnadsfriCampaignEmail(locked.slug) || !isUnclaimedCampaignAccount(owner) ||
        project?.userId !== input.user.id || entitlement.user_id !== input.user.id) {
      throw new QuickStartDenied();
    }
    if (current.consumedAt === null) return { status: "released", httpStatus: 200 };
    const [later] = await tx
      .select({ id: engineVersions.id })
      .from(engineVersions)
      .where(and(eq(engineVersions.chatId, input.chatId), gt(engineVersions.versionNumber, 1)))
      .limit(1);
    if (later) {
      return { status: "unavailable", reason: "moved_on", message: QUICK_START_MESSAGES.moved_on, httpStatus: 409 };
    }
    await writeQuickStart(tx, locked.id, { ...current, consumedAt: null });
    return { status: "released", httpStatus: 200 };
  });
}

/**
 * `readCampaignFirstBuildInput`'s outcome:
 * - the input, for the chat the invitation's builder marker points at;
 * - `"unreadable_draft"` when the marker points at this chat and the page keeps
 *   a draft that may be read, but its shape cannot be read
 *   (`hasUnreadableQuickDemo`). It is a campaign build all the same, so the
 *   caller must stop rather than build without the company's choices;
 * - `null` («gäller inte»): no invitation, a marker for another chat, or no
 *   draft that may be read (none stored, the flag off, the company opted out,
 *   the invitation closed by hand). The turn is then an ordinary build.
 */
export type CampaignFirstBuildRead = CampaignFirstBuildInput | "unreadable_draft" | null;

/**
 * What the first build after Alina's questions is made from: the saved draft,
 * the allowlisted company facts, the register's activity text and her answers.
 * See `CampaignFirstBuildRead` for the other outcomes. It decides nothing about
 * cost or access: the caller already owns the chat and the credit gate has run.
 */
export async function readCampaignFirstBuildInput(input: {
  projectId: string;
  chatId: string;
}): Promise<CampaignFirstBuildRead> {
  assertDbConfigured();
  const [entitlement] = await db
    .select({ pageId: kostnadsfriCampaignEntitlements.kostnadsfri_page_id })
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
    .limit(1);
  if (!entitlement?.pageId) return null;
  const [page] = await db.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, entitlement.pageId)).limit(1);
  const marker = page && readQuickBuilderCampaignMarker(page.extra_data);
  if (!page || marker?.projectId !== input.projectId || marker.chatId !== input.chatId) return null;
  const draft = readQuickDemoForReentry(page);
  if (!draft) return hasUnreadableQuickDemo(page) ? "unreadable_draft" : null;
  const stored = readQuickStartRecord(page.extra_data);
  const record = stored && stored.chatId === input.chatId ? stored : null;
  const profile = (page.extra_data as { profile?: { businessDescription?: unknown } } | null)?.profile;
  return {
    site: draft.site,
    facts: alinaCompanyFacts(page, draft.site),
    activity: typeof profile?.businessDescription === "string" ? profile.businessDescription : null,
    answers: record?.answers ?? [],
    sections: record?.sections ?? [],
    style: record?.style,
    ...(record?.look !== undefined ? { look: record.look } : {}),
    ...(record?.onePage ? { onePage: true as const } : {}),
  };
}
