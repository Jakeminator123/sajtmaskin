import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appProjects, engineVersions, kostnadsfriCampaignEntitlements, kostnadsfriPages, users } from "@/lib/db/schema";
import { kostnadsfriStepEventPath } from "@/lib/kostnadsfri/analytics-paths";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import { alinaCompanyFacts, composeAlinaStartPrompt } from "@/lib/kostnadsfri/alina-start-prompt";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import {
  extractKostnadsfriCompanyProfile,
  registerAddressForAnalysis,
  type KostnadsfriRegisterAddress,
} from "@/lib/kostnadsfri/company-profile";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import type { CampaignFirstBuildInput } from "@/lib/kostnadsfri/campaign-first-build";
import { alinaPlanSiteFor } from "@/lib/kostnadsfri/draft-floor";
import { hasUnreadableQuickDemo, readQuickDemo, readQuickDemoForReentry } from "@/lib/kostnadsfri/quick-access";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import {
  QUICK_START_BUSY_MESSAGE,
  QUICK_START_NOT_FOUND_MESSAGE,
  QUICK_START_TAKEN_MESSAGE,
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
  not_found: QUICK_START_NOT_FOUND_MESSAGE,
  // A turn carrying the start reached the build route: the chat shows how it goes.
  consumed: QUICK_START_TAKEN_MESSAGE,
  moved_on: "Sajten har redan ändrats efter skissen, så den första starten behövs inte längre.",
  // No free change is left (or a cost guard applies): no hint that writing in the chat is free.
  no_free_build: "Bygget kunde inte starta av sig självt. Skissen finns kvar här i byggaren.",
  // The chat's lock is held or cannot be read, and nothing of the start reached the server.
  busy: QUICK_START_BUSY_MESSAGE,
} as const;

type UnavailableReason = Extract<QuickStartConsumeResponse, { status: "unavailable" }>["reason"];

function unavailable(reason: UnavailableReason): QuickStartConsumeResult {
  return { status: "unavailable", reason, message: QUICK_START_MESSAGES[reason], httpStatus: reason === "not_found" ? 404 : 409 };
}

/** Nothing is decided: the id stays, and the builder asks again (503, `Retry-After`). */
function busy(): QuickStartConsumeResult {
  return { status: "busy", reason: "chat_busy", message: QUICK_START_MESSAGES.busy, httpStatus: 503 };
}

/** A taken start's outcome as the consume's answer; `null` while it may be handed out again. */
function takenAnswer(taken: Awaited<ReturnType<typeof readQuickStartChatTaken>>): QuickStartConsumeResult | null {
  if (taken === "busy") return busy();
  return taken ? unavailable(taken) : null;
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
 * its build has reached the server (`readQuickStartChatTaken`: no turn of the
 * start, no later version), so a lost answer or a reload before the send does
 * not strand the company on its draft. While the chat's lock is held or cannot
 * be read, nothing is decided (`busy`, 503): the builder keeps the id and asks
 * again. Two holders of the prompt (two tabs) can both send; the build route
 * decides, under the chat's lock and before the credit gate, that only one
 * turn per start gets through (`admitQuickStartTurn`).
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
    const answer = takenAnswer(await readQuickStartChatTaken(db, record));
    if (answer) return answer;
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
      const answer = takenAnswer(await readQuickStartChatTaken(tx, current));
      if (answer) return answer;
    }
    // Validate before the builder switches tier. This is not a reservation:
    // the eventual consume repeats every guard under the same row lock.
    if (input.checkOnly) return { status: "ready", baseVersionId: marker.initialVersionId, httpStatus: 200 };

    // Same jsonb merge form as openQuickBuilder: only the quickStart key changes, under the row lock.
    // No `byggstart` here: the build route writes it with the customer's turn (`addFirstBuildTurn`).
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

type QuickStartReader = Pick<typeof db, "select">;

/** The invitation page bound to the project, read as the start's own row (no lock). */
async function readInvitationEntitlement(projectId: string) {
  const [entitlement] = await db
    .select({ pageId: kostnadsfriCampaignEntitlements.kostnadsfri_page_id, slug: kostnadsfriCampaignEntitlements.invitation_slug })
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, projectId))
    .limit(1);
  return entitlement?.pageId ? { pageId: entitlement.pageId, slug: entitlement.slug } : null;
}

/** A turn of the start already reached the build route since it was last handed back, or the chat moved on. */
async function quickStartTurnTaken(database: QuickStartReader, record: QuickStartRecord): Promise<boolean> {
  if (record.sentAt !== undefined) return true;
  const [later] = await database
    .select({ id: engineVersions.id })
    .from(engineVersions)
    .where(and(eq(engineVersions.chatId, record.chatId), gt(engineVersions.versionNumber, 1)))
    .limit(1);
  return Boolean(later);
}

export type QuickStartTurnAdmission = "open" | "taken" | "not_found";

/**
 * The build route's check of a turn that carries Alina's start
 * (`meta.quickStartId`): one build per start. Called under the chat's build
 * lock and before the credit gate, so a refused turn never touches a free slot,
 * credits or the customer's turns. `open` while no turn of the start has
 * reached the route since it was last handed back (`sentAt`) and the chat has
 * no version after the draft. A second tab that got the prompt, or a send that
 * arrives after the first build (a frozen background tab), gets `taken`. Only
 * the start this chat and project own is `open`; anything else is `not_found`.
 * `addFirstBuildTurn` repeats the check with the customer's turn.
 */
export async function admitQuickStartTurn(input: { id: string; projectId: string; chatId: string }): Promise<QuickStartTurnAdmission> {
  assertDbConfigured();
  const entitlement = await readInvitationEntitlement(input.projectId);
  const [page] = entitlement
    ? await db.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, entitlement.pageId)).limit(1)
    : [];
  const record = page && page.slug === entitlement?.slug ? readQuickStartRecord(page.extra_data) : null;
  if (!matches(record, input)) return "not_found";
  return (await quickStartTurnTaken(db, record)) ? "taken" : "open";
}

/**
 * Writes the customer's turn of a campaign first build, or of a turn carrying
 * Alina's start, in one transaction with what the turn means for the start,
 * under the invitation's row lock:
 * - `sentAt`, when the turn carries the start (`quickStartId`): the route has
 *   taken the start's build. Refused (`taken`, nothing written) when another
 *   turn of the start got there first or the chat moved on.
 * - `receivedAt` and the funnel's `byggstart` (D6), on the invitation's first
 *   build in the marker chat (`firstBuild`), once per start and with the
 *   correlation stored at `bygge`. A start taken before 2026-12-12
 *   (`firstConsumedAt`) got its row at the consume and gets none here.
 * The turn and the step row cannot part: a failed write fails the turn before
 * the build starts, and the next attempt writes both. A turn in a chat no
 * invitation points at is written as it is.
 */
export async function addFirstBuildTurn(input: {
  projectId: string;
  chatId: string;
  userId: string;
  sessionId?: string;
  userAgent?: string;
  quickStartId: string | null;
  firstBuild: boolean;
  addTurn: (tx: QuickStartTransaction) => Promise<unknown>;
}): Promise<"added" | "taken"> {
  assertDbConfigured();
  const entitlement = await readInvitationEntitlement(input.projectId);
  return db.transaction(async (tx): Promise<"added" | "taken"> => {
    const [locked] = entitlement
      ? await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, entitlement.pageId)).for("update")
      : [];
    const page = locked && locked.slug === entitlement?.slug ? locked : null;
    const record = page ? readQuickStartRecord(page.extra_data) : null;
    const marker = page ? readQuickBuilderCampaignMarker(page.extra_data) : null;
    const ours = record && record.projectId === input.projectId && record.chatId === input.chatId &&
      marker?.projectId === input.projectId && marker.chatId === input.chatId ? record : null;
    if (input.quickStartId !== null &&
        (!ours || ours.id !== input.quickStartId || await quickStartTurnTaken(tx, ours))) return "taken";
    await input.addTurn(tx);
    if (!page || !ours) return "added";
    const now = Date.now();
    const sent = input.quickStartId !== null;
    const received = input.firstBuild && ours.receivedAt === undefined && ours.firstConsumedAt === undefined;
    if (!sent && !received) return "added";
    await writeQuickStart(tx, page.id, { ...ours, ...(sent && { sentAt: now }), ...(received && { receivedAt: now }) });
    if (received) {
      await recordPageView(
        kostnadsfriStepEventPath(page.slug, "byggstart"),
        input.sessionId,
        input.userId,
        undefined,
        input.userAgent,
        ours.correlation,
        tx,
      );
    }
    return "added";
  });
}

export type QuickStartReleaseResult = QuickStartReleaseResponse & { httpStatus: number };

/**
 * Hands a consumed start back when the builder's send did not get going
 * (refused, failed, aborted, or never sent because the tier kept changing).
 * Only the signed-in owner may do it, and only while the chat still stands on
 * its seeded first version; otherwise the build did happen and nothing changes.
 * The start can then run again from the builder's «Försök igen» or a later
 * visit: handing back clears `sentAt`, so the build route admits the start's
 * next turn. Every run it admits still counts toward the D5 failed-attempt
 * guard, so handing back never gives more free builds.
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
    // Handed back: the next turn carrying the start may run again (`sentAt` cleared).
    const { sentAt: _sent, ...handedBack } = current;
    await writeQuickStart(tx, locked.id, { ...handedBack, consumedAt: null });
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
    ...(record?.edits && { edits: record.edits }),
    ...(record?.look !== undefined ? { look: record.look } : {}),
    ...(record?.onePage ? { onePage: true as const } : {}),
  };
}

/**
 * The register's address for Alina's analysis (owner decision 2026-12-12), for
 * the chat the invitation's builder marker points at, or `null`. One read: the
 * project's invitation, bound to this account, joined to its page. Read under
 * the same conditions as the first build's draft (`readQuickDemoForReentry`:
 * the flag on, the company not opted out, the invitation not closed by hand),
 * and only in the form `registerAddressForAnalysis` accepts. The caller has
 * verified that the requester owns the chat; the address never comes from the
 * client. The binding (`user_id`) is the owner check: it is the campaign
 * account until the company saves it, and the company's own account after
 * (`transferKostnadsfriCampaignAccount` moves it with the projects), so the
 * analysis keeps its source across the takeover (dokument 06 §3). Any other
 * account gets `null`.
 */
export async function readCampaignRegisterAddress(input: {
  projectId: string;
  chatId: string;
  userId: string;
}): Promise<KostnadsfriRegisterAddress | null> {
  assertDbConfigured();
  const [row] = await db
    .select({ page: kostnadsfriPages, invitationSlug: kostnadsfriCampaignEntitlements.invitation_slug })
    .from(kostnadsfriCampaignEntitlements)
    .innerJoin(kostnadsfriPages, eq(kostnadsfriPages.id, kostnadsfriCampaignEntitlements.kostnadsfri_page_id))
    .where(and(
      eq(kostnadsfriCampaignEntitlements.project_id, input.projectId),
      eq(kostnadsfriCampaignEntitlements.user_id, input.userId),
    ))
    .limit(1);
  const page = row && row.page.slug === row.invitationSlug ? row.page : null;
  const marker = page && readQuickBuilderCampaignMarker(page.extra_data);
  if (!page || marker?.projectId !== input.projectId || marker.chatId !== input.chatId) return null;
  if (!readQuickDemoForReentry(page)) return null;
  return registerAddressForAnalysis(
    extractKostnadsfriCompanyProfile(page.extra_data as Record<string, unknown> | null),
  );
}
