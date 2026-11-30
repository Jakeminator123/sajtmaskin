import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db } from "@/lib/db/client";
import {
  appProjects,
  engineChats,
  engineVersions,
  generationBillings,
  kostnadsfriCampaignEntitlements,
  kostnadsfriMailEvents,
  kostnadsfriPages,
  users,
} from "@/lib/db/schema";
import { isPageAccessible } from "@/lib/kostnadsfri";
import { readVerifiedKostnadsfriCampaignReceipt } from "@/lib/kostnadsfri/campaign-receipt";
import {
  hasQuickBuilderCampaignMarker,
  isQuickBuilderCampaignPhase,
  quickBuilderCampaignSlots,
  readQuickBuilderCampaignMarker,
  type KostnadsfriCampaignPhase,
  type QuickBuilderCampaignMarker,
  type QuickBuilderCampaignPhase,
} from "@/lib/kostnadsfri/quick-builder-campaign";
import { unsubscribedAtFromExtra } from "@/lib/kostnadsfri/unsubscribe";
import { assertDbConfigured, type KostnadsfriPage } from "./shared";

export type { KostnadsfriCampaignPhase } from "@/lib/kostnadsfri/quick-builder-campaign";
export type KostnadsfriCampaignRequestedPhase = "initial" | "followup" | "continuation";

export type KostnadsfriCampaignBenefit = {
  entitlementId: string;
  phase: KostnadsfriCampaignPhase;
};

export type KostnadsfriCampaignPolicy = {
  entitlementId: string;
  benefit: KostnadsfriCampaignBenefit | null;
  quickRemaining?: number;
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
      entitlement.kostnadsfri_page_id !== page.id || entitlement.invitation_slug !== page.slug ||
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
    entitlementId: generationBillings.campaign_entitlement_id, phase: generationBillings.campaign_phase })
    .from(generationBillings).where(eq(generationBillings.version_id, input.versionId)).for("update");
  if (existing) {
    if (existing.entitlementId === input.entitlementId && existing.phase === input.phase &&
        existing.chatId === input.chatId && existing.userId === input.userId) return true;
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
    versionId: generationBillings.version_id, chatId: generationBillings.chat_id })
    .from(generationBillings).where(eq(generationBillings.campaign_entitlement_id, entitlementId));
  return rows.filter((row): row is KostnadsfriCampaignReservedSlot => row.phase !== null);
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
      return { entitlementId: entitlement.id, quickRemaining: slots.length,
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

    return {
      entitlementId: entitlement.id,
      benefit: decision.benefit,
    };
  });
}
