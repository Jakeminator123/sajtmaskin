import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appProjects, engineVersions, kostnadsfriCampaignEntitlements, kostnadsfriPages, users } from "@/lib/db/schema";
import { kostnadsfriStepEventPath } from "@/lib/kostnadsfri/analytics-paths";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import type { AlinaFunctionId } from "@/lib/kostnadsfri/alina-functions";
import { alinaCompanyFacts, composeAlinaStartPrompt } from "@/lib/kostnadsfri/alina-start-prompt";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import type { CampaignFirstBuildInput } from "@/lib/kostnadsfri/campaign-first-build";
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
import { activeQuickBuilderCampaignMarker, getKostnadsfriCampaignPolicy } from "./kostnadsfri-campaign";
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
  consumed: "Bygget har redan startats.",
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
 * Releases a pending Alina start exactly once, to the signed-in unclaimed
 * campaign account that owns the project, and only while the chat still
 * stands on its seeded first version. A capped day consumes nothing.
 */
export async function consumeQuickStart(input: {
  id: string;
  projectId: string;
  chatId: string;
  user: { id: string; email: string; provider?: string | null };
  sessionId?: string;
  userAgent?: string;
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
  if (record.consumedAt !== null) return unavailable("consumed");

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
    if (current.consumedAt !== null) return unavailable("consumed");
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

    const now = Date.now();
    const consumed: QuickStartRecord = { ...current, consumedAt: now, firstConsumedAt: current.firstConsumedAt ?? now };
    // Same jsonb merge form as openQuickBuilder: only the quickStart key changes, under the row lock.
    await writeQuickStart(tx, locked.id, consumed);
    // A start handed back after a failed send and consumed again is still one first build.
    if (current.firstConsumedAt === undefined) {
      await recordPageView(
        kostnadsfriStepEventPath(locked.slug, "byggstart"),
        input.sessionId,
        input.user.id,
        undefined,
        input.userAgent,
        current.correlation,
        tx,
      );
    }
    const prompt = composeAlinaStartPrompt({
      site: draft.site,
      facts: alinaCompanyFacts(locked, draft.site),
      answers: current.answers,
      sections: current.sections,
      style: current.style,
    });
    // Fixed script from the theme, the answers' ids and the chosen sections: no model call, no register text.
    const guide = buildAlinaBuildGuide({ site: draft.site, answers: current.answers, sections: current.sections });
    // The first build runs on the new-build default, Mellan (owner decision 2026-12-10, which changed D4's Hög).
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
export type CampaignFirstBuildRead = CampaignFirstBuildStart | "unreadable_draft" | null;

/**
 * The input plus the functions ticked in the blueprint's function row
 * (`alina-functions.ts`). They are no text for the brief: the phase makes them
 * the build's own clicks (`initBuildChoices.dossierIds`).
 */
export type CampaignFirstBuildStart = CampaignFirstBuildInput & { functions?: AlinaFunctionId[] };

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
    ...(record?.functions?.length ? { functions: record.functions } : {}),
  };
}
