import { and, desc, eq, gt, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, dbConfigured } from "@/lib/db/client";
import {
  appProjects,
  engineChats,
  engineMessages,
  engineVersions,
  generationBillings,
  kostnadsfriCampaignEntitlements,
  kostnadsfriMailEvents,
  kostnadsfriPages,
  users,
} from "@/lib/db/schema";
import { isFreeGenerationModelTier } from "@/lib/credits/pricing";
import { isPageAccessible } from "@/lib/kostnadsfri";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { readVerifiedKostnadsfriCampaignReceipt } from "@/lib/kostnadsfri/campaign-receipt";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import { isChatGenerationLockHeld } from "@/lib/gen/stream/generation-lock";
import {
  hasQuickBuilderCampaignMarker,
  isQuickBuilderCampaignPhase,
  QUICK_BUILDER_CAMPAIGN_PHASES,
  quickBuilderCampaignSlots,
  readQuickBuilderBillingEntitlementId,
  readQuickBuilderCampaignMarker,
  type KostnadsfriCampaignPhase,
  type QuickBuilderCampaignMarker,
  type QuickBuilderCampaignPhase,
} from "@/lib/kostnadsfri/quick-builder-campaign";
import { readQuickStartRecord, type QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import { unsubscribedAtFromExtra } from "@/lib/kostnadsfri/unsubscribe";
import {
  countFailedQuickFreeAttempts,
  countQuickFreeBuildsToday,
  decideQuickFreeBuildBlock,
  readKostnadsfriDailyFreeBuildLimit,
  type QuickFreeBuildBlock,
} from "./kostnadsfri-free-build-guard";
import { hasTerminalServerResumeFailure } from "./server-repair-budget";
import { assertDbConfigured, type KostnadsfriPage } from "./shared";

export type { KostnadsfriCampaignPhase } from "@/lib/kostnadsfri/quick-builder-campaign";
export type { QuickFreeBuildBlock } from "./kostnadsfri-free-build-guard";
export type KostnadsfriCampaignRequestedPhase = "initial" | "followup" | "continuation";

export type KostnadsfriCampaignBenefit = {
  entitlementId: string;
  phase: KostnadsfriCampaignPhase;
};

export type KostnadsfriCampaignPolicy = {
  entitlementId: string;
  benefit: KostnadsfriCampaignBenefit | null;
  quickRemaining?: number;
  quickVerifying?: number;
  /** Set when a quick slot exists but a D5 cost guard withholds it (benefit is then null). */
  quickBlocked?: QuickFreeBuildBlock;
};

export function resolveKostnadsfriCampaignPhase(input: {
  requestedPhase: KostnadsfriCampaignRequestedPhase;
  chatId?: string | null;
  initialChatId?: string | null;
  initialVersionId?: string | null;
}): KostnadsfriCampaignPhase | null {
  const phase: KostnadsfriCampaignPhase =
    input.requestedPhase === "continuation"
      ? input.initialVersionId
        ? "followup"
        : "initial"
      : input.requestedPhase;
  if (phase === "initial") {
    if (input.initialVersionId) return null;
    return input.chatId
      ? input.initialChatId === input.chatId
        ? "initial"
        : null
      : input.initialChatId
        ? null
        : "initial";
  }
  return input.chatId && input.initialChatId === input.chatId && input.initialVersionId
    ? "followup"
    : null;
}

export type KostnadsfriCampaignReservedSlot = {
  phase: KostnadsfriCampaignPhase;
  versionId: string;
  chatId: string;
  approved?: boolean;
};

export type KostnadsfriCampaignRestoredSlots = {
  initialChatId: string | null;
  initialVersionId: string | null;
  followupVersionId: string | null;
};

/**
 * A successful finalize writes the campaign completion marker before
 * settlement can copy version ids onto the entitlement. Later benefit
 * checks must treat that marker as the consumed init/follow-up so a
 * retry of settlement cannot spend a second init or hide the follow-up.
 */
export function restoreKostnadsfriCampaignSlotsFromMarkers(input: {
  initialChatId?: string | null;
  initialVersionId?: string | null;
  followupVersionId?: string | null;
  reservedSlots: KostnadsfriCampaignReservedSlot[];
}): KostnadsfriCampaignRestoredSlots {
  const initialMarker = input.reservedSlots.find((slot) => slot.phase === "initial");
  const followupMarker = input.reservedSlots.find((slot) => slot.phase === "followup");
  return {
    initialChatId: input.initialChatId ?? initialMarker?.chatId ?? null,
    initialVersionId: input.initialVersionId ?? initialMarker?.versionId ?? null,
    followupVersionId: input.followupVersionId ?? followupMarker?.versionId ?? null,
  };
}

export function decideKostnadsfriCampaignBenefit(input: {
  entitlementId: string;
  requestedPhase: KostnadsfriCampaignRequestedPhase;
  chatId?: string | null;
  initialChatId?: string | null;
  initialVersionId?: string | null;
  followupVersionId?: string | null;
  reservedSlots: KostnadsfriCampaignReservedSlot[];
}): {
  restored: KostnadsfriCampaignRestoredSlots;
  needsRestore: boolean;
  phase: KostnadsfriCampaignPhase | null;
  benefit: KostnadsfriCampaignBenefit | null;
} {
  const restored = restoreKostnadsfriCampaignSlotsFromMarkers({
    initialChatId: input.initialChatId,
    initialVersionId: input.initialVersionId,
    followupVersionId: input.followupVersionId,
    reservedSlots: input.reservedSlots,
  });
  const needsRestore =
    restored.initialChatId !== (input.initialChatId ?? null) ||
    restored.initialVersionId !== (input.initialVersionId ?? null) ||
    restored.followupVersionId !== (input.followupVersionId ?? null);
  const phase = resolveKostnadsfriCampaignPhase({
    requestedPhase: input.requestedPhase,
    chatId: input.chatId,
    initialChatId: restored.initialChatId,
    initialVersionId: restored.initialVersionId,
  });
  if (!phase) {
    return { restored, needsRestore, phase: null, benefit: null };
  }
  if (input.reservedSlots.some((slot) => slot.phase === phase)) {
    return { restored, needsRestore, phase, benefit: null };
  }
  if (phase === "followup" && restored.followupVersionId) {
    return { restored, needsRestore, phase, benefit: null };
  }
  return {
    restored,
    needsRestore,
    phase,
    benefit: { entitlementId: input.entitlementId, phase },
  };
}

/**
 * Pins the invitation to the chat created by the admitted initial request.
 * This is a retry binding, not consumption: the initial slot is claimed only
 * when settlement records a successful version.
 */
export async function bindKostnadsfriCampaignInitialChat(input: {
  entitlementId: string;
  projectId: string;
  userId: string;
  chatId: string;
}): Promise<boolean> {
  assertDbConfigured();
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(kostnadsfriCampaignEntitlements)
      .where(eq(kostnadsfriCampaignEntitlements.id, input.entitlementId))
      .limit(1)
      .for("update");
    const entitlement = rows[0];
    if (
      !entitlement ||
      entitlement.project_id !== input.projectId ||
      entitlement.user_id !== input.userId ||
      entitlement.initial_version_id ||
      (entitlement.initial_chat_id && entitlement.initial_chat_id !== input.chatId)
    ) {
      return false;
    }

    const chats = await tx
      .select({ projectId: engineChats.projectId })
      .from(engineChats)
      .where(eq(engineChats.id, input.chatId))
      .limit(1);
    if (chats[0]?.projectId !== input.projectId) return false;

    if (!entitlement.initial_chat_id) {
      await tx
        .update(kostnadsfriCampaignEntitlements)
        .set({ initial_chat_id: input.chatId, updated_at: new Date() })
        .where(eq(kostnadsfriCampaignEntitlements.id, entitlement.id));
    }
    return true;
  });
}

type Entitlement = typeof kostnadsfriCampaignEntitlements.$inferSelect;

export function activeQuickBuilderCampaignMarker(page: KostnadsfriPage, entitlement: Entitlement) {
  const marker = readQuickBuilderCampaignMarker(page.extra_data);
  if (process.env.QUICK_KOSTNADSFRI !== "1" || !marker || marker.expiresAt <= Date.now() ||
      !isPageAccessible(page).accessible || unsubscribedAtFromExtra(page.extra_data) ||
      !sameKostnadsfriPageId(entitlement.kostnadsfri_page_id, page.id) || entitlement.invitation_slug !== page.slug ||
      entitlement.project_id !== marker.projectId || entitlement.initial_chat_id !== marker.chatId ||
      entitlement.initial_version_id !== marker.initialVersionId) return null;
  return marker;
}

export function getQuickBuilderAvailableSlots(input: {
  marker: QuickBuilderCampaignMarker;
  requestedPhase: KostnadsfriCampaignRequestedPhase;
  chatId?: string | null;
  followupVersionId?: string | null;
  reservedSlots: KostnadsfriCampaignReservedSlot[];
}): QuickBuilderCampaignPhase[] {
  if (input.requestedPhase !== "continuation" || input.chatId !== input.marker.chatId) return [];
  const consumed = new Set(input.reservedSlots.map((slot) => slot.phase));
  const usedLegacyFollowup = Boolean(input.followupVersionId) || consumed.has("followup");
  return quickBuilderCampaignSlots(input.marker, usedLegacyFollowup).filter((phase) => !consumed.has(phase));
}

type CampaignTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Recheck quick admission in the transaction that writes its successful-version marker. */
export async function shouldWriteQuickBuilderCampaignMarker(tx: CampaignTransaction, input: {
  entitlementId: string;
  phase: QuickBuilderCampaignPhase;
  userId?: string | null;
  chatId: string;
  versionId: string;
}): Promise<boolean> {
  const unavailable = () => new Error("Quick builder campaign benefit is no longer available");
  if (!input.userId) throw unavailable();
  const [existing] = await tx.select({ chatId: generationBillings.chat_id, userId: generationBillings.user_id,
    campaignEntitlementId: generationBillings.campaign_entitlement_id, campaignPhase: generationBillings.campaign_phase,
    priceBreakdown: generationBillings.price_breakdown })
    .from(generationBillings).where(eq(generationBillings.version_id, input.versionId)).for("update");
  if (existing) {
    if (readQuickBuilderBillingEntitlementId(existing) === input.entitlementId && existing.chatId === input.chatId &&
        existing.userId === input.userId) return existing.campaignPhase === input.phase;
    throw unavailable();
  }
  const [knownEntitlement] = await tx.select({ pageId: kostnadsfriCampaignEntitlements.kostnadsfri_page_id })
    .from(kostnadsfriCampaignEntitlements).where(eq(kostnadsfriCampaignEntitlements.id, input.entitlementId));
  if (!knownEntitlement?.pageId) throw unavailable();

  // Claim transfers lock the user before the entitlement. Take locks in the same order.
  const [page] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, knownEntitlement.pageId)).for("share");
  const [owner] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.userId)).for("share");
  const [entitlement] = await tx.select().from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.id, input.entitlementId)).for("update");
  if (!entitlement) throw unavailable();

  const marker = page && activeQuickBuilderCampaignMarker(page, entitlement);
  if (!owner || !marker || entitlement.user_id !== owner.id || input.versionId === marker.initialVersionId) throw unavailable();
  const [version] = await tx.select({ id: engineVersions.id }).from(engineVersions)
    .innerJoin(engineChats, eq(engineChats.id, engineVersions.chatId))
    .innerJoin(appProjects, eq(appProjects.id, engineChats.projectId))
    .where(and(eq(engineVersions.id, input.versionId), eq(engineVersions.chatId, input.chatId),
      isNull(engineVersions.editKind), gt(engineVersions.versionNumber, 1), ne(engineVersions.verificationState, "failed"),
      eq(engineChats.projectId, marker.projectId), eq(appProjects.user_id, owner.id)));
  if (!version) throw unavailable();

  const reservedSlots = await readCampaignSlots(tx, entitlement.id);
  // A concurrent exact replay may have inserted its marker while this transaction
  // waited for the entitlement lock. It already owns the completion receipt.
  if (reservedSlots.some((slot) => slot.versionId === input.versionId && slot.chatId === input.chatId && slot.phase === input.phase)) {
    return false;
  }
  const slots = getQuickBuilderAvailableSlots({ marker, requestedPhase: "continuation", chatId: input.chatId,
    followupVersionId: entitlement.followup_version_id, reservedSlots });
  if (slots[0] !== input.phase) throw unavailable();
  return true;
}

async function readCampaignSlots(tx: CampaignTransaction, entitlementId: string): Promise<KostnadsfriCampaignReservedSlot[]> {
  const rows = await tx.select({ phase: generationBillings.campaign_phase,
    versionId: generationBillings.version_id, chatId: generationBillings.chat_id,
    approved: sql<boolean>`coalesce(${generationBillings.campaign_free_applied}
      and (${generationBillings.price_breakdown} ->> 'quickBuilderVerifiedRevision') is not null, false)` })
    .from(generationBillings)
    .where(eq(generationBillings.campaign_entitlement_id, entitlementId));
  return rows.flatMap((row) => row.phase ? [{ ...row, phase: row.phase }] : []);
}

export function hasChangedQuickBuilderFiles(previous: string, candidate: string): boolean {
  const toFileMap = (source: string) => {
    const files = parseStoredCodeFilesJson(source);
    if (!files?.length) return null;
    const fileMap = new Map(files.map(({ path, content }) => [
      path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, ""), content.replaceAll("\r\n", "\n"),
    ]));
    return fileMap.size === files.length ? fileMap : null;
  };
  const before = toFileMap(previous);
  const after = toFileMap(candidate);
  return Boolean(before && after && (before.size !== after.size || [...after].some(([path, content]) => before.get(path) !== content)));
}

/** A slot is provisional until a revision is promoted, passed and different from the customer's prior source. */
export async function settleQuickBuilderCampaignSlot(tx: CampaignTransaction, input: {
  entitlementId: string;
  chatId: string;
  versionId: string;
  reservedPhase: QuickBuilderCampaignPhase | null;
  approvedRevision?: string;
  verificationTerminal?: boolean;
  verificationRevision?: string | null;
}): Promise<{ phase: QuickBuilderCampaignPhase | null; outcome: "pending" | "approved" | "unapproved"; revision?: string }> {
  if (input.approvedRevision && input.reservedPhase) {
    return { phase: input.reservedPhase, outcome: "approved", revision: input.approvedRevision };
  }
  const unapproved = { phase: null, outcome: "unapproved" } as const;
  const [version] = await tx.select({ number: engineVersions.versionNumber, files: engineVersions.filesJson,
    revision: engineVersions.filesRevision,
    createdAt: engineVersions.createdAt,
    lifecycleStage: engineVersions.lifecycleStage,
    release: engineVersions.releaseState, verification: engineVersions.verificationState,
    editKind: engineVersions.editKind, projectId: engineChats.projectId,
    newer: sql<boolean>`exists (select 1 from engine_versions newer where newer.chat_id = ${engineVersions.chatId}
      and newer.version_number > ${engineVersions.versionNumber})`,
  }).from(engineVersions).innerJoin(engineChats, eq(engineChats.id, engineVersions.chatId))
    .where(and(eq(engineVersions.id, input.versionId), eq(engineVersions.chatId, input.chatId))).for("share");
  if (!version?.revision || version.editKind !== null || version.number <= 1) return unapproved;
  if (version.release !== "promoted" || version.verification !== "passed") {
    if ((input.verificationTerminal && input.verificationRevision === version.revision) || version.newer ||
        ["failed", "superseded"].includes(version.verification)) return unapproved;
    if (input.reservedPhase && await hasTerminalServerResumeFailure(tx, { id: input.versionId, chatId: input.chatId,
      filesRevision: version.revision, createdAt: version.createdAt, lifecycleStage: version.lifecycleStage })) return unapproved;
    return input.reservedPhase ? { phase: input.reservedPhase, outcome: "pending" } : unapproved;
  }
  const [entitlement] = await tx.select().from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.id, input.entitlementId)).for("update");
  if (!entitlement?.initial_version_id || entitlement.initial_version_id === input.versionId ||
      entitlement.initial_chat_id !== input.chatId || entitlement.project_id !== version.projectId) return unapproved;
  // A genuine approval survives a later supersession. Compare the customer's
  // stored working files on that row, including any in-place edits.
  const previouslyApproved = sql<boolean>`exists (
    select 1 from ${generationBillings}
    where ${generationBillings.version_id} = ${engineVersions.id}
      and ${generationBillings.chat_id} = ${engineVersions.chatId}
      and ${generationBillings.campaign_entitlement_id} = ${entitlement.id}
      and ${inArray(generationBillings.campaign_phase, [...QUICK_BUILDER_CAMPAIGN_PHASES])}
      and ${generationBillings.campaign_free_applied} = true
      and ${generationBillings.price_breakdown} ->> 'quickBuilderVerifiedRevision' is not null
  )`;
  const [prior] = await tx.select({ files: engineVersions.filesJson }).from(engineVersions)
    .where(and(eq(engineVersions.chatId, input.chatId), lt(engineVersions.versionNumber, version.number),
      or(eq(engineVersions.id, entitlement.initial_version_id), previouslyApproved, and(eq(engineVersions.releaseState, "promoted"),
        eq(engineVersions.verificationState, "passed")))))
    .orderBy(desc(engineVersions.versionNumber)).limit(1);
  if (!prior || !hasChangedQuickBuilderFiles(prior.files, version.files)) return unapproved;
  if (input.reservedPhase) return { phase: input.reservedPhase, outcome: "approved", revision: version.revision };

  // A previously rejected attempt may pass on a real retry. Reserve again
  // under the same entitlement lock used by new generations.
  if (!entitlement.kostnadsfri_page_id) return unapproved;
  const [page] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, entitlement.kostnadsfri_page_id));
  const marker = page && activeQuickBuilderCampaignMarker(page, entitlement);
  if (!marker) return unapproved;
  const [phase] = getQuickBuilderAvailableSlots({ marker, requestedPhase: "continuation", chatId: input.chatId,
    followupVersionId: entitlement.followup_version_id, reservedSlots: await readCampaignSlots(tx, entitlement.id) });
  return phase ? { phase, outcome: "approved", revision: version.revision } : unapproved;
}

function canReuseBinding(
  entitlement: Entitlement,
  input: { projectId: string; userId: string | null; sessionId: string },
): boolean {
  if (entitlement.project_id !== input.projectId) return false;
  if (entitlement.user_id) return entitlement.user_id === input.userId;
  return entitlement.session_id === input.sessionId;
}

/**
 * The project an invitation is already bound to, returned only to the user who
 * owns that project. A revisit from a fresh session has no stored project id,
 * and building into a new project would be rejected by the existing binding.
 */
export async function getKostnadsfriBoundProjectIdForOwner(
  invitationSlug: string,
  userId: string,
): Promise<string | null> {
  assertDbConfigured();
  const rows = await db
    .select({ projectId: kostnadsfriCampaignEntitlements.project_id, ownerId: appProjects.user_id })
    .from(kostnadsfriCampaignEntitlements)
    .innerJoin(appProjects, eq(appProjects.id, kostnadsfriCampaignEntitlements.project_id))
    .where(eq(kostnadsfriCampaignEntitlements.invitation_slug, invitationSlug))
    .limit(1);
  const row = rows[0];
  return row && row.ownerId === userId ? row.projectId : null;
}

/**
 * F07 step 2: true when the project has a free-build invitation that is this
 * account's or not yet claimed. Read only, never claims or locks: the Deep
 * Brief uses it to leave the build block to the build start, which decides
 * whether the campaign benefit applies (`getKostnadsfriCampaignPolicy`).
 */
export async function hasKostnadsfriCampaignEntitlement(projectId: string, userId: string): Promise<boolean> {
  assertDbConfigured();
  const rows = await db
    .select({ userId: kostnadsfriCampaignEntitlements.user_id })
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, projectId))
    .limit(1);
  const row = rows[0];
  return Boolean(row && (row.userId === null || row.userId === userId));
}

/**
 * Redeems a password verification for one project. The signed receipt is
 * scoped to the anonymous session; source/slug values from the browser never
 * create an entitlement on their own.
 */
export async function bindVerifiedKostnadsfriCampaign(input: {
  receipt: string | null;
  invitationSlug: string;
  projectId: string;
  userId: string | null;
  sessionId: string;
}): Promise<KostnadsfriCampaignBenefit | null> {
  assertDbConfigured();
  const receipt = readVerifiedKostnadsfriCampaignReceipt(input.receipt, {
    slug: input.invitationSlug,
    sessionId: input.sessionId,
  });
  if (!receipt) {
    return null;
  }

  return db.transaction(async (tx) => {
    const projectRows = await tx
      .select()
      .from(appProjects)
      .where(eq(appProjects.id, input.projectId))
      .limit(1)
      .for("update");
    const project = projectRows[0];
    const ownsProject = project?.user_id
      ? project.user_id === input.userId
      : project?.session_id === input.sessionId;
    if (!project || !ownsProject) return null;

    const pageRows = await tx
      .select()
      .from(kostnadsfriPages)
      .where(eq(kostnadsfriPages.slug, input.invitationSlug))
      .limit(1);
    const page = pageRows[0] ?? null;
    if (page && (!isPageAccessible(page).accessible || hasQuickBuilderCampaignMarker(page.extra_data))) return null;

    let verifiedMailMessageId: string | null = null;
    if (receipt.mailMessageId) {
      const mailRows = await tx
        .select({ messageId: kostnadsfriMailEvents.message_id })
        .from(kostnadsfriMailEvents)
        .where(
          and(
            eq(kostnadsfriMailEvents.message_id, receipt.mailMessageId),
            eq(kostnadsfriMailEvents.slug, input.invitationSlug),
            eq(kostnadsfriMailEvents.outcome, "accepted"),
          ),
        )
        .limit(1);
      verifiedMailMessageId = mailRows[0]?.messageId ?? null;
    }

    const existingRows = await tx
      .select()
      .from(kostnadsfriCampaignEntitlements)
      .where(eq(kostnadsfriCampaignEntitlements.invitation_slug, input.invitationSlug))
      .limit(1)
      .for("update");
    let entitlement = existingRows[0] ?? null;

    if (!entitlement) {
      const insertedRows = await tx
        .insert(kostnadsfriCampaignEntitlements)
        .values({
          id: nanoid(),
          invitation_slug: input.invitationSlug,
          kostnadsfri_page_id: page?.id ?? null,
          project_id: input.projectId,
          user_id: project.user_id ?? null,
          session_id: input.sessionId,
          mail_message_id: verifiedMailMessageId,
        })
        .onConflictDoNothing({ target: kostnadsfriCampaignEntitlements.invitation_slug })
        .returning();
      entitlement = insertedRows[0] ?? null;
      if (!entitlement) {
        const racedRows = await tx
          .select()
          .from(kostnadsfriCampaignEntitlements)
          .where(eq(kostnadsfriCampaignEntitlements.invitation_slug, input.invitationSlug))
          .limit(1)
          .for("update");
        entitlement = racedRows[0] ?? null;
      }
    }

    if (!entitlement || !canReuseBinding(entitlement, input)) return null;
    if (!entitlement.mail_message_id && verifiedMailMessageId) {
      const updatedRows = await tx
        .update(kostnadsfriCampaignEntitlements)
        .set({ mail_message_id: verifiedMailMessageId, updated_at: new Date() })
        .where(
          and(
            eq(kostnadsfriCampaignEntitlements.id, entitlement.id),
            isNull(kostnadsfriCampaignEntitlements.mail_message_id),
          ),
        )
        .returning();
      entitlement = updatedRows[0] ?? entitlement;
    }
    if (!entitlement.user_id && project.user_id) {
      const updatedRows = await tx
        .update(kostnadsfriCampaignEntitlements)
        .set({ user_id: project.user_id, updated_at: new Date() })
        .where(
          and(
            eq(kostnadsfriCampaignEntitlements.id, entitlement.id),
            isNull(kostnadsfriCampaignEntitlements.user_id),
          ),
        )
        .returning();
      entitlement = updatedRows[0] ?? entitlement;
    }

    return { entitlementId: entitlement.id, phase: "initial" };
  });
}

/**
 * Returns a policy for every campaign-bound project, including exhausted or
 * wrong-chat slots. That distinction prevents the account's general first-free
 * entitlement from being spent as an accidental third campaign generation.
 */
export async function getKostnadsfriCampaignPolicy(input: {
  projectId: string;
  userId: string;
  sessionId?: string | null;
  phase: KostnadsfriCampaignRequestedPhase;
  chatId?: string | null;
  /**
   * Requested tier; only Låg, Mellan and Hög may use any campaign-free build,
   * on every path (ägarbeslut 2026-12-07). The credit gate passes the run's
   * tier. Without one (the Alina start, the proposal's counter) nothing is
   * withheld for the tier.
   */
  modelTier?: string | null;
}): Promise<KostnadsfriCampaignPolicy | null> {
  assertDbConfigured();
  return db.transaction(async (tx) => {
    const projects = await tx
      .select({ userId: appProjects.user_id })
      .from(appProjects)
      .where(eq(appProjects.id, input.projectId))
      .limit(1);
    if (projects[0]?.userId !== input.userId) return null;

    const rows = await tx
      .select()
      .from(kostnadsfriCampaignEntitlements)
      .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
      .limit(1)
      .for("update");
    let entitlement = rows[0];
    if (!entitlement) return null;
    const unavailablePolicy = (): KostnadsfriCampaignPolicy => ({
      entitlementId: entitlement.id,
      benefit: null,
    });
    if (entitlement.user_id && entitlement.user_id !== input.userId) {
      return unavailablePolicy();
    }
    if (!entitlement.user_id) {
      if (!input.sessionId || entitlement.session_id !== input.sessionId) {
        return unavailablePolicy();
      }
      const claimed = await tx
        .update(kostnadsfriCampaignEntitlements)
        .set({ user_id: input.userId, updated_at: new Date() })
        .where(
          and(
            eq(kostnadsfriCampaignEntitlements.id, entitlement.id),
            isNull(kostnadsfriCampaignEntitlements.user_id),
          ),
        )
        .returning();
      entitlement = claimed[0] ?? entitlement;
    }

    const [page] = entitlement.kostnadsfri_page_id ? await tx.select().from(kostnadsfriPages)
      .where(eq(kostnadsfriPages.id, entitlement.kostnadsfri_page_id)).limit(1) : [];
    const reservedSlots = await readCampaignSlots(tx, entitlement.id);
    if (page && hasQuickBuilderCampaignMarker(page.extra_data)) {
      const marker = activeQuickBuilderCampaignMarker(page, entitlement);
      const slots = marker ? getQuickBuilderAvailableSlots({ marker, requestedPhase: input.phase,
        chatId: input.chatId, followupVersionId: entitlement.followup_version_id, reservedSlots }) : [];
      const quickVerifying = marker && input.phase === "continuation" && input.chatId === marker.chatId
        ? reservedSlots.filter((slot) => isQuickBuilderCampaignPhase(slot.phase) && !slot.approved).length : 0;
      const quickRemaining = slots.length + quickVerifying;
      // The tier rule holds on every path (2026-12-07). The daily cap and the
      // failed-attempt guard (D5) only apply to builders opened from the
      // mail's own link; the classic password leads here without an origin.
      if (slots[0]) {
        const mail = marker?.origin === "mail";
        const limit = mail ? readKostnadsfriDailyFreeBuildLimit() : 1;
        const quickBlocked = decideQuickFreeBuildBlock({
          limit,
          modelTier: input.modelTier,
          failedAttempts: mail && limit > 0 ? await countFailedQuickFreeAttempts(tx, marker.chatId) : 0,
          usedToday: mail && limit > 0 ? await countQuickFreeBuildsToday(tx) : 0,
        });
        if (quickBlocked) {
          return { entitlementId: entitlement.id, quickRemaining, quickVerifying, benefit: null, quickBlocked };
        }
      }
      return { entitlementId: entitlement.id, quickRemaining, quickVerifying,
        benefit: slots[0] ? { entitlementId: entitlement.id, phase: slots[0] } : null };
    }
    if ((entitlement.kostnadsfri_page_id && !page) || reservedSlots.some((slot) => isQuickBuilderCampaignPhase(slot.phase))) {
      return { ...unavailablePolicy(), quickRemaining: 0 };
    }
    const decision = decideKostnadsfriCampaignBenefit({
      entitlementId: entitlement.id,
      requestedPhase: input.phase,
      chatId: input.chatId,
      initialChatId: entitlement.initial_chat_id,
      initialVersionId: entitlement.initial_version_id,
      followupVersionId: entitlement.followup_version_id,
      reservedSlots,
    });
    if (decision.needsRestore) {
      const now = new Date();
      const restoredRows = await tx
        .update(kostnadsfriCampaignEntitlements)
        .set({
          initial_chat_id: decision.restored.initialChatId,
          initial_version_id: decision.restored.initialVersionId,
          initial_claimed_at: decision.restored.initialVersionId
            ? (entitlement.initial_claimed_at ?? now)
            : entitlement.initial_claimed_at,
          followup_version_id: decision.restored.followupVersionId,
          followup_claimed_at: decision.restored.followupVersionId
            ? (entitlement.followup_claimed_at ?? now)
            : entitlement.followup_claimed_at,
          updated_at: now,
        })
        .where(eq(kostnadsfriCampaignEntitlements.id, entitlement.id))
        .returning();
      entitlement = restoredRows[0] ?? entitlement;
    }
    if (!decision.benefit) return unavailablePolicy();
    // Extra hög and Super are never campaign-free; the run is priced like any other build.
    if (input.modelTier && !isFreeGenerationModelTier({ modelId: input.modelTier })) return unavailablePolicy();
    // The guide's free build and change end with the invitation's end date, like
    // the quick builder's (`activeQuickBuilderCampaignMarker`); återinträde past
    // it gives no free build (ägarbeslut 2026-12-07).
    if (page && !isPageAccessible(page).accessible) return unavailablePolicy();

    return {
      entitlementId: entitlement.id,
      benefit: decision.benefit,
    };
  });
}

/**
 * D5 tier lock for direct-link builders: true when a follow-up in the marker
 * chat of a builder opened from the mail's own link asks for a tier above Hög.
 * The caller then leaves the campaign out of the credit gate, so the run is an
 * ordinary paid run and never takes a free quick slot. Every other campaign
 * path gets the same tier rule from the policy, which the credit gate asks
 * with the run's tier (ägarbeslut 2026-12-07). Reads only when the tier is not
 * free.
 */
export async function kostnadsfriQuickTierLocked(input: {
  projectId: string | null | undefined;
  chatId: string;
  modelTier: string | null | undefined;
}): Promise<boolean> {
  if (!input.projectId || !input.modelTier) return false;
  if (decideQuickFreeBuildBlock({ limit: 1, usedToday: 0, failedAttempts: 0, modelTier: input.modelTier }) !== "tier") {
    return false;
  }
  if (!dbConfigured) return false;
  const [entitlement] = await db
    .select({ pageId: kostnadsfriCampaignEntitlements.kostnadsfri_page_id })
    .from(kostnadsfriCampaignEntitlements)
    .where(eq(kostnadsfriCampaignEntitlements.project_id, input.projectId))
    .limit(1);
  if (!entitlement?.pageId) return false;
  const [page] = await db
    .select({ extra: kostnadsfriPages.extra_data })
    .from(kostnadsfriPages)
    .where(eq(kostnadsfriPages.id, entitlement.pageId))
    .limit(1);
  const marker = readQuickBuilderCampaignMarker(page?.extra);
  return Boolean(marker && marker.origin === "mail" && marker.projectId === input.projectId && marker.chatId === input.chatId);
}

/**
 * Återinträde (ägarbeslut 2026-12-07): the project an invitation has built on
 * its unsaved campaign account. The invitation's own keys lead back to it after
 * the proposal's time limit and after the invitation's end date. It grants no
 * free build; a saved account (claimed) or a project that never got a version
 * returns null, so those keep today's behaviour.
 */
export async function getKostnadsfriReentryProject(
  invitationSlug: string,
): Promise<{ projectId: string; chatId: string; userId: string } | null> {
  assertDbConfigured();
  const [row] = await db
    .select({
      projectId: kostnadsfriCampaignEntitlements.project_id,
      chatId: kostnadsfriCampaignEntitlements.initial_chat_id,
      versionId: kostnadsfriCampaignEntitlements.initial_version_id,
      boundUserId: kostnadsfriCampaignEntitlements.user_id,
      ownerId: appProjects.user_id,
      chatProjectId: engineChats.projectId,
      email: users.email,
      provider: users.provider,
    })
    .from(kostnadsfriCampaignEntitlements)
    .innerJoin(appProjects, eq(appProjects.id, kostnadsfriCampaignEntitlements.project_id))
    .innerJoin(users, eq(users.id, appProjects.user_id))
    .innerJoin(engineChats, eq(engineChats.id, kostnadsfriCampaignEntitlements.initial_chat_id))
    .where(eq(kostnadsfriCampaignEntitlements.invitation_slug, invitationSlug))
    .limit(1);
  if (!row?.versionId || !row.chatId || !row.ownerId || row.boundUserId !== row.ownerId ||
      row.chatProjectId !== row.projectId || row.email !== kostnadsfriCampaignEmail(invitationSlug) ||
      !isUnclaimedCampaignAccount(row)) return null;
  return { projectId: row.projectId, chatId: row.chatId, userId: row.ownerId };
}

type CampaignReader = Pick<typeof db, "select">;

/**
 * What has become of a start the builder already took, read from what the
 * server holds. A start's `consumedAt` proves nothing here: the answer that
 * carried the prompt can be lost, or the page reloaded, before the send.
 * - `moved_on`: a version after the draft in the marker chat.
 * - `consumed`: the build route took a turn carrying this start since it was
 *   last handed back (`sentAt`, written with the customer's turn). A start
 *   taken before 2026-12-12 (`firstConsumedAt`, no `sentAt`; its builder sent
 *   no start id) counts any customer turn in the chat.
 * - `busy`: none of that, but a build or another writer holds the chat's lock,
 *   or the lock cannot be read (`isChatGenerationLockHeld`). Whether a build of
 *   the start is on its way is not known, so nothing is decided: the builder
 *   waits and asks again (`useQuickStartFollowup`).
 * - `null`: nothing of the start reached the server, so it may be handed out
 *   again (`consumeQuickStart`, `openQuickBuilder`).
 */
export async function readQuickStartChatTaken(
  database: CampaignReader,
  start: Pick<QuickStartRecord, "chatId" | "sentAt" | "firstConsumedAt">,
): Promise<"moved_on" | "consumed" | "busy" | null> {
  const [later] = await database
    .select({ id: engineVersions.id })
    .from(engineVersions)
    .where(and(eq(engineVersions.chatId, start.chatId), gt(engineVersions.versionNumber, 1)))
    .limit(1);
  if (later) return "moved_on";
  if (start.sentAt !== undefined) return "consumed";
  if (start.firstConsumedAt !== undefined) {
    const [turn] = await database
      .select({ id: engineMessages.id })
      .from(engineMessages)
      .where(and(eq(engineMessages.chatId, start.chatId), eq(engineMessages.role, "user")))
      .limit(1);
    if (turn) return "consumed";
  }
  return (await isChatGenerationLockHeld(start.chatId)) ? "busy" : null;
}

/**
 * Återbesök (ägarbeslut 2026-12-10): the invitation's first real build has
 * begun or is done, so the mail's short link goes on to the builder instead of
 * showing the draft again. Read from the invitation's own row and the marker
 * chat: a version after the seeded draft in the marker chat and project (the
 * same «moved on» `consumeQuickStart` checks), or the marker chat's start taken
 * by the builder whose build has reached the server or may be on its way
 * (`readQuickStartChatTaken`: `consumed`, or `busy` while the chat's lock is
 * held; the builder call then hands the start out and the builder waits).
 * A start still waiting (a capped day, a send handed back, or taken but never
 * sent) is no build: the page then offers «Fortsätt där ni slutade», and
 * `openQuickBuilder` hands the start out again. It decides no access: the
 * caller has checked the link, and the builder call checks again.
 */
export async function hasKostnadsfriQuickBuild(page: KostnadsfriPage): Promise<boolean> {
  const marker = readQuickBuilderCampaignMarker(page.extra_data);
  if (!marker) return false;
  assertDbConfigured();
  const [later] = await db
    .select({ chatId: engineVersions.chatId, projectId: engineChats.projectId })
    .from(engineVersions)
    .innerJoin(engineChats, eq(engineChats.id, engineVersions.chatId))
    .where(and(eq(engineVersions.chatId, marker.chatId), eq(engineChats.projectId, marker.projectId),
      gt(engineVersions.versionNumber, 1)))
    .limit(1);
  if (later && later.chatId === marker.chatId && later.projectId === marker.projectId) return true;
  const start = readQuickStartRecord(page.extra_data);
  if (!start || start.consumedAt === null || start.chatId !== marker.chatId || start.projectId !== marker.projectId) {
    return false;
  }
  return (await readQuickStartChatTaken(db, start)) !== null;
}
