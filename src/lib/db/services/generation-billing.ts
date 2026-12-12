import { and, eq, gt, gte, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  CREDIT_PACKAGE_SEK_PER_CREDIT_ORE,
  CREDIT_PACKAGE_VAT_PERCENT,
} from "@/lib/billing/credit-packages";
import {
  FREE_GENERATION_VERSIONS,
  GENERATION_OVERDRAFT_CREDITS,
  remainingFreeGenerationVersions,
} from "@/lib/credits/pricing";
import {
  calculateCustomerCharge,
  calculateModelCost,
  costUsdToMicroUsd,
  DEFAULT_MARKUP_BASIS_POINTS,
  DEFAULT_SEK_PER_CREDIT_ORE,
  DEFAULT_USD_TO_SEK_ORE,
  MODEL_PRICE_VERSION,
  type ModelCost,
} from "@/lib/billing/model-cost";
import { resolveChatDisplayTitle } from "@/lib/db/chat-display-title";
import { db } from "@/lib/db/client";
import {
  appProjects,
  engineChats,
  engineVersions,
  generationBillings,
  generationBillingSettings,
  kostnadsfriCampaignEntitlements,
  llmUsage,
  transactions,
  users,
} from "@/lib/db/schema";
import {
  isQuickBuilderCampaignPhase,
  QUICK_BUILDER_OUR_FAULT_FIELD,
  readQuickBuilderBillingEntitlementId,
  readQuickBuilderInterruptedByOurFault,
  type KostnadsfriCampaignPhase,
} from "@/lib/kostnadsfri/quick-builder-campaign";
import { settleQuickBuilderCampaignSlot, shouldWriteQuickBuilderCampaignMarker } from "./kostnadsfri-campaign";
import { isTestUser } from "./users";
import { assertDbConfigured } from "./shared";

export const GENERATION_BILLING_SETTINGS_ID = "generation";

function formatSekPerCredit(ore: number): string {
  return `${(ore / 100).toLocaleString("sv-SE", { minimumFractionDigits: 2 })} kr`;
}

export type GenerationBillingSettings = {
  markupBasisPoints: number;
  markupMultiplier: number;
  usdToSekOre: number;
  usdToSek: number;
  sekPerCreditOre: number;
  sekPerCredit: number;
  updatedAt: string | null;
  updatedBy: string | null;
};

/**
 * Kreditvärdet som avräkningen och videopriset får använda (H03, E1).
 *
 * Migrationen och äldre databaser har raden 300 öre, och `ensureSettings`
 * skriver aldrig över en befintlig rad. Värdet begränsas därför vid läsning,
 * så att en lagrad rad över listpriset (Startpaketets pris per credit) räknas
 * som listpriset utan migration.
 */
function effectiveSekPerCreditOre(storedOre: number): number {
  return Math.min(storedOre, CREDIT_PACKAGE_SEK_PER_CREDIT_ORE);
}

function mapSettings(
  row: typeof generationBillingSettings.$inferSelect,
): GenerationBillingSettings {
  const sekPerCreditOre = effectiveSekPerCreditOre(row.sek_per_credit_ore);
  return {
    markupBasisPoints: row.markup_basis_points,
    markupMultiplier: row.markup_basis_points / 10_000,
    usdToSekOre: row.usd_to_sek_ore,
    usdToSek: row.usd_to_sek_ore / 100,
    sekPerCreditOre,
    sekPerCredit: sekPerCreditOre / 100,
    updatedAt: row.updated_at?.toISOString() ?? null,
    updatedBy: row.updated_by,
  };
}

async function ensureSettings() {
  await db
    .insert(generationBillingSettings)
    .values({
      id: GENERATION_BILLING_SETTINGS_ID,
      markup_basis_points: DEFAULT_MARKUP_BASIS_POINTS,
      usd_to_sek_ore: DEFAULT_USD_TO_SEK_ORE,
      sek_per_credit_ore: DEFAULT_SEK_PER_CREDIT_ORE,
    })
    .onConflictDoNothing({ target: generationBillingSettings.id });
}

export async function getGenerationBillingSettings(): Promise<GenerationBillingSettings> {
  assertDbConfigured();
  await ensureSettings();
  const rows = await db
    .select()
    .from(generationBillingSettings)
    .where(eq(generationBillingSettings.id, GENERATION_BILLING_SETTINGS_ID))
    .limit(1);
  if (!rows[0]) throw new Error("Generation billing settings missing");
  return mapSettings(rows[0]);
}

export async function updateGenerationBillingSettings(input: {
  markupMultiplier: number;
  usdToSek: number;
  sekPerCredit: number;
  updatedBy: string;
}): Promise<GenerationBillingSettings> {
  assertDbConfigured();
  const markupBasisPoints = Math.round(input.markupMultiplier * 10_000);
  const usdToSekOre = Math.round(input.usdToSek * 100);
  const sekPerCreditOre = Math.round(input.sekPerCredit * 100);
  if (markupBasisPoints < 10_000 || markupBasisPoints > 100_000) {
    throw new RangeError("Påslaget måste vara mellan X1,0 och X10,0.");
  }
  if (usdToSekOre < 100 || usdToSekOre > 10_000) {
    throw new RangeError("USD/SEK måste vara mellan 1 och 100.");
  }
  if (sekPerCreditOre < 1 || sekPerCreditOre > CREDIT_PACKAGE_SEK_PER_CREDIT_ORE) {
    // Ett kreditvärde över listpriset ger för få credits per bygge (H03, E1).
    throw new RangeError(
      `SEK per credit måste vara mellan 0,01 och ${formatSekPerCredit(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE)}, som är listpriset för en credit (Startpaketets pris).`,
    );
  }

  await ensureSettings();
  const rows = await db
    .update(generationBillingSettings)
    .set({
      markup_basis_points: markupBasisPoints,
      usd_to_sek_ore: usdToSekOre,
      sek_per_credit_ore: sekPerCreditOre,
      updated_by: input.updatedBy,
      updated_at: new Date(),
    })
    .where(eq(generationBillingSettings.id, GENERATION_BILLING_SETTINGS_ID))
    .returning();
  if (!rows[0]) throw new Error("Generation billing settings could not be updated");
  return mapSettings(rows[0]);
}

export type GenerationBillingTarget = {
  chatId: string;
  versionId: string;
  userId?: string | null;
  isTest?: boolean;
  claimKey?: string | null;
  /** Additional exact request receipts, persisted atomically with the completion marker. */
  claimKeys?: string[];
  /**
   * Successful own-engine finalize defaults to eligible. Post-processing that
   * has to create a marker for an older/imported version must pass false so it
   * cannot consume one of the account's free versions (H25).
   */
  freeGenerationEligible?: boolean;
  /**
   * Stores database NOW() as an inclusive usage lower bound when the marker is
   * first inserted. Only markerless historical/imported post-processing sets
   * this. Conflict retries never replace the already persisted boundary.
   */
  usageStartsAtNow?: boolean;
  campaignEntitlementId?: string | null;
  campaignPhase?: KostnadsfriCampaignPhase | null;
  /** Only the version's authoritative verification owner may signal an exhausted retry path. */
  quickVerificationTerminal?: boolean;
  quickVerificationRevision?: string | null;
  /**
   * The stream saved this version as a partial after OUR provider account or
   * infrastructure interrupted it, not the customer (ägarbeslut 2026-12-12),
   * also when the provider's stream stopped before its final event. A fresh
   * non-campaign marker then takes no free version and charges no credits,
   * except the paid repairs past {@link STREAM_INTERRUPTION_FREE_REPAIRS}.
   * A conflict on an existing marker never adds it.
   */
  interruptedByOurFault?: boolean;
  /**
   * Set only by a verification owner whose run on the version ended in a
   * final, non-retryable stop: the post-finalize chain under its lease
   * (`runVersionPostchecks`) and the quality-gate route under its lease. The
   * settlement then waives a version whose row is `failed` (D04, see
   * {@link QUALITY_GATE_REJECTED_UNBILLED_STATUS}). Everyone else leaves it out.
   */
  qualityGateFinalStop?: boolean;
};

export function normalizeGenerationBillingClaimKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((claimKey): claimKey is string => typeof claimKey === "string")
        .map((claimKey) => claimKey.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * Status for a version recovered after a stream that our provider account or
 * infrastructure interrupted (ägarbeslut 2026-12-12). It is not a finished
 * version: it takes no free version and the customer is charged nothing,
 * while the provider cost stays on the row and in `llm_usage`.
 */
export const STREAM_INTERRUPTED_UNBILLED_STATUS = "stream_interrupted_unbilled";

/** `price_breakdown` key that carries the waiver through every later settlement. */
const STREAM_INTERRUPTION_WAIVED_FIELD = "streamInterruptionWaived";

/** True when the marker was written for a version recovered after our fault. */
export function readStreamInterruptionWaived(priceBreakdown: unknown): boolean {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) {
    return false;
  }
  return (priceBreakdown as Record<string, unknown>)[STREAM_INTERRUPTION_WAIVED_FIELD] === true;
}

/**
 * Ägarbeslut 2026-12-12 («Ska gratis reparationer på en version med undantag
 * ha ett tak?» «ja 2»): a waived version gets this many free repairs. Each
 * later one is an ordinary repair: the usual start requirement, and its own
 * usage is charged. The cap counts every repair of the version, whatever
 * started it: the Fixa button, Alina's `request_repair`, the automatic
 * autofix and the manual repair route (samordnarens beslut, implemented by
 * the agent; `bookStreamInterruptionRepair`).
 */
export const STREAM_INTERRUPTION_FREE_REPAIRS = 2;

/** The customer's notice that a repair on a waived version is past the free ones. */
export const STREAM_INTERRUPTION_REPAIR_CAP_SV =
  "De två kostnadsfria reparationerna av den här versionen är använda. Den här reparationen kostar credits som vanligt.";

/**
 * The refusal a repair past the free ones gets until the customer agrees to
 * pay for it. Nothing has run and nothing is charged when it is shown.
 */
export const STREAM_INTERRUPTION_REPAIR_OFFER_SV =
  "De två kostnadsfria reparationerna av den här versionen är använda. En ny reparation kostar credits som vanligt och startar först när du väljer det.";

/** `code` and `reason` of that refusal (HTTP 409). */
export const STREAM_INTERRUPTION_REPAIR_CAP_CODE = "repair_cap_reached";

/** `price_breakdown` key: the repair requests (claim keys) booked on a waived version. */
const STREAM_INTERRUPTION_REPAIRS_FIELD = "streamInterruptionRepairs";

/**
 * D04 (beslutsdokument 05, 2026-12-12; granskarens beslut på Jakobs
 * uttryckliga delegation, antaget av Jakob samma dag): a version that the
 * mandatory technical quality gate finally rejects costs 0 credits and takes
 * none of the account's free versions. Its provider cost stays in `llm_usage`
 * and on the marker as our own cost.
 *
 * Finally rejected: a verification owner ended its run in a final,
 * non-retryable stop (`qualityGateFinalStop`) and the version row is
 * `verification_state = 'failed'`. A gate switched off, unavailable or not
 * configured leaves the row `pending`; an advisory warning promotes it; a newer
 * version supersedes it; a retryable stop leaves it open. None of those is a
 * rejection. The agent's implementation adds three bounds, so a customer
 * cannot get unbounded free model work by asking for versions the gate
 * rejects: only an ordinary account's marker (no campaign, no test account,
 * no stream waiver) that is at most {@link QUALITY_GATE_REJECTION_WINDOW_MS}
 * old and was never seen approved, and at most
 * {@link QUALITY_GATE_REJECTION_WAIVERS_PER_DAY} such waivers per account in
 * that window. The waiver lapses when the version is later approved (a repair
 * that passes): it is then charged as any approved version.
 */
export const QUALITY_GATE_REJECTED_UNBILLED_STATUS = "quality_gate_rejected_unbilled";

/** `price_breakdown` key: the version is finally rejected and waived (D04). */
const QUALITY_GATE_REJECTED_FIELD = "qualityGateRejected";

/** `price_breakdown` key: a settlement saw the version approved; it is never waived after that. */
const QUALITY_GATE_APPROVED_FIELD = "qualityGateApproved";

/** At most this many rejection waivers per account within {@link QUALITY_GATE_REJECTION_WINDOW_MS}. */
export const QUALITY_GATE_REJECTION_WAIVERS_PER_DAY = 3;

/** A rejection is waived only on a marker at most this old (24 h), and the cap counts this window. */
export const QUALITY_GATE_REJECTION_WINDOW_MS = 24 * 60 * 60 * 1000;

function readPriceBreakdownFlag(priceBreakdown: unknown, field: string): boolean {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) {
    return false;
  }
  return (priceBreakdown as Record<string, unknown>)[field] === true;
}

/** True when the marker carries the D04 waiver for a finally rejected version. */
export function readQualityGateRejected(priceBreakdown: unknown): boolean {
  return readPriceBreakdownFlag(priceBreakdown, QUALITY_GATE_REJECTED_FIELD);
}

/**
 * A version the customer is not charged for: cut short by our fault or finally
 * rejected by the quality gate. Both get the same two free repairs
 * ({@link bookStreamInterruptionRepair}).
 */
function isWaivedVersionMarker(priceBreakdown: unknown): boolean {
  return readStreamInterruptionWaived(priceBreakdown) || readQualityGateRejected(priceBreakdown);
}

/** The repair bookings of a waived version, whichever waiver it has. */
export type StreamInterruptionRepairs = { free: string[]; paid: string[] };

/** The repairs booked on a waived marker, by request claim key. */
export function readStreamInterruptionRepairs(priceBreakdown: unknown): StreamInterruptionRepairs {
  const value =
    priceBreakdown && typeof priceBreakdown === "object" && !Array.isArray(priceBreakdown)
      ? (priceBreakdown as Record<string, unknown>)[STREAM_INTERRUPTION_REPAIRS_FIELD]
      : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return { free: [], paid: [] };
  const { free, paid } = value as { free?: unknown; paid?: unknown };
  return {
    free: normalizeGenerationBillingClaimKeys(free),
    paid: normalizeGenerationBillingClaimKeys(paid),
  };
}

function readUsageClaimKey(meta: unknown): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const claimKey = (meta as { claimKey?: unknown }).claimKey;
  return typeof claimKey === "string" && claimKey.trim() ? claimKey.trim() : null;
}

/**
 * Establishes the durable completion/work marker owned by successful finalize.
 *
 * This is intentionally separate from usage recording: a version id exists
 * while finalize is still running, so verifier/repair usage must never create
 * the first billing row or claim the free-generation entitlement.
 *
 * `streamInterruptionWaived` is true only when this call wrote the waiver
 * (ägarbeslut 2026-12-12): a fresh marker for a version our fault cut short.
 * A conflict (retry, a repair in place of a version with a marker) and a
 * campaign marker never write it, so they answer false. A quick campaign
 * slot's fresh marker for such a version gets `QUICK_BUILDER_OUR_FAULT_FIELD`
 * instead of the waiver.
 */
export async function establishGenerationBilling(
  input: GenerationBillingTarget,
): Promise<{ streamInterruptionWaived: boolean }> {
  assertDbConfigured();
  await ensureSettings();
  const settingsRows = await db
    .select()
    .from(generationBillingSettings)
    .where(eq(generationBillingSettings.id, GENERATION_BILLING_SETTINGS_ID))
    .limit(1);
  const settings = settingsRows[0];
  if (!settings) throw new Error("Generation billing settings missing");
  const claimKeys = normalizeGenerationBillingClaimKeys([input.claimKey, ...(input.claimKeys ?? [])]);
  const campaignEntitlementId = input.campaignEntitlementId?.trim() || null;
  const campaignPhase = campaignEntitlementId ? (input.campaignPhase ?? null) : null;
  if (campaignEntitlementId && !campaignPhase) {
    throw new Error("Campaign billing phase missing");
  }
  const quickCampaignPhase = isQuickBuilderCampaignPhase(campaignPhase) ? campaignPhase : null;
  // Ägarbeslut 2026-12-12: campaign markers keep their own rules unchanged.
  // The waiver is written only by the insert, so a later conflict (repair,
  // autofix, retry) can neither add it to a paid marker nor remove it.
  const streamInterruptionWaived = input.interruptedByOurFault === true && !campaignEntitlementId;
  // A quick slot's marker gets no waiver, but our fault must not count as the
  // customer's failed attempt (granskarbeslut 2026-12-12 på Jakobs
  // uttryckliga delegation): the mark keeps it out once verification releases
  // the slot (`countFailedQuickFreeAttempts`). Insert-only, like the waiver.
  const quickAttemptOurFault = input.interruptedByOurFault === true && Boolean(quickCampaignPhase);
  const now = new Date();

  const writeMarker = (writer: Pick<typeof db, "insert">) => writer
    .insert(generationBillings)
    .values({
      id: nanoid(),
      version_id: input.versionId,
      chat_id: input.chatId,
      user_id: input.userId ?? null,
      status: "pending",
      free_generation_eligible:
        quickCampaignPhase || streamInterruptionWaived ? false : (input.freeGenerationEligible ?? true),
      campaign_entitlement_id: campaignEntitlementId,
      campaign_phase: campaignPhase,
      claim_keys: claimKeys,
      usage_started_at: input.usageStartsAtNow ? sql`NOW()` : null,
      markup_basis_points: settings.markup_basis_points,
      usd_to_sek_ore: settings.usd_to_sek_ore,
      sek_per_credit_ore: effectiveSekPerCreditOre(settings.sek_per_credit_ore),
      pricing_version: MODEL_PRICE_VERSION,
      ...(streamInterruptionWaived && {
        price_breakdown: { [STREAM_INTERRUPTION_WAIVED_FIELD]: true },
      }),
      ...(quickAttemptOurFault && {
        price_breakdown: { [QUICK_BUILDER_OUR_FAULT_FIELD]: true },
      }),
    })
    .onConflictDoUpdate({
      target: generationBillings.version_id,
      set: {
        chat_id: input.chatId,
        user_id: sql`COALESCE(${generationBillings.user_id}, ${input.userId ?? null})`,
        status: "pending",
        campaign_entitlement_id: sql`COALESCE(${generationBillings.campaign_entitlement_id}, ${campaignEntitlementId})`,
        campaign_phase: sql`COALESCE(${generationBillings.campaign_phase}, ${campaignPhase})`,
        claim_keys: claimKeys.length > 0
          ? sql`(
              SELECT jsonb_agg(DISTINCT receipt.value ORDER BY receipt.value)
              FROM jsonb_array_elements_text(
                COALESCE(${generationBillings.claim_keys}, '[]'::jsonb)
                  || ${JSON.stringify(claimKeys)}::jsonb
              ) AS receipt(value)
            )`
          : sql`COALESCE(${generationBillings.claim_keys}, '[]'::jsonb)`,
        updated_at: now,
      },
    });
  if (campaignEntitlementId && quickCampaignPhase) {
    await db.transaction(async (tx) => {
      const shouldWrite = await shouldWriteQuickBuilderCampaignMarker(tx, { entitlementId: campaignEntitlementId, phase: quickCampaignPhase,
        chatId: input.chatId, versionId: input.versionId, userId: input.userId });
      if (shouldWrite) await writeMarker(tx);
    });
    return { streamInterruptionWaived: false };
  }
  if (!streamInterruptionWaived) {
    await writeMarker(db);
    return { streamInterruptionWaived: false };
  }
  // Only the insert carries the waiver. `xmax = 0` holds for a row this
  // statement inserted and not for one its conflict branch updated.
  const written = await writeMarker(db).returning({ inserted: sql<boolean>`(xmax = 0)` });
  return { streamInterruptionWaived: written[0]?.inserted === true };
}

/**
 * Appends a repair request key to an existing marker without an INSERT path.
 * This deliberately cannot create a marker or change its usage boundary,
 * eligibility, or frozen pricing snapshot.
 */
export async function appendGenerationBillingClaimKey(input: {
  versionId: string;
  claimKey?: string | null;
}): Promise<void> {
  assertDbConfigured();
  const claimKey = input.claimKey?.trim();
  if (!claimKey) return;
  const rows = await db
    .update(generationBillings)
    .set({
      status: "pending",
      claim_keys: sql`CASE
        WHEN COALESCE(${generationBillings.claim_keys}, '[]'::jsonb)
          @> jsonb_build_array(${claimKey}::text)
        THEN COALESCE(${generationBillings.claim_keys}, '[]'::jsonb)
        ELSE COALESCE(${generationBillings.claim_keys}, '[]'::jsonb)
          || jsonb_build_array(${claimKey}::text)
      END`,
      updated_at: new Date(),
    })
    .where(eq(generationBillings.version_id, input.versionId))
    .returning({ id: generationBillings.id });
  if (!rows[0]) throw new Error("Generation billing completion marker missing");
}

export type StreamInterruptionRepairBooking = "free" | "paid" | "cap_reached" | "not_waived";

function lockMarkerForRepairBooking(tx: Pick<typeof db, "select">, versionId: string) {
  return tx
    .select({
      id: generationBillings.id,
      chatId: generationBillings.chat_id,
      claimKeys: generationBillings.claim_keys,
      priceBreakdown: generationBillings.price_breakdown,
      freeGenerationEligible: generationBillings.free_generation_eligible,
      freeGenerationApplied: generationBillings.free_generation_applied,
      campaignFreeApplied: generationBillings.campaign_free_applied,
      campaignEntitlementId: generationBillings.campaign_entitlement_id,
      campaignPhase: generationBillings.campaign_phase,
    })
    .from(generationBillings)
    .where(eq(generationBillings.version_id, versionId))
    .for("update");
}

/**
 * Books a repair request on a version waived after our fault (ägarbeslut
 * 2026-12-12), or finally rejected by the quality gate (D04; the agent's
 * implementation gives it the same two free repairs, so repairs of a rejected
 * version stay bounded), whatever started the repair. One call under the marker's row
 * lock, the lock settlement takes, decides and writes, so two concurrent
 * requests can never both take the last free repair, and the answer is the
 * booking the caller must use:
 *
 * - `free`: one of the {@link STREAM_INTERRUPTION_FREE_REPAIRS} free repairs.
 * - `paid`: the free ones are used and the customer agreed to pay
 *   (`acceptPaid`); an ordinary repair whose own usage settlement charges.
 *   The caller still runs the credit gate and gives the booking back if the
 *   gate refuses.
 * - `cap_reached`: the free ones are used and the customer has not agreed.
 *   Nothing is written; the caller must not start the repair.
 * - `not_waived`: no marker, a marker of another chat, no waiver, or a
 *   marker free for another reason (the account's free versions, the
 *   campaign). Those keep their rules and have no cap.
 *
 * A request already booked keeps its booking. Like
 * {@link appendGenerationBillingClaimKey}, it adds the request key and never
 * creates a marker.
 */
export async function bookStreamInterruptionRepair(input: {
  versionId: string;
  /** The chat the request is scoped to; a marker of another chat is never booked. */
  chatId?: string | null;
  claimKey?: string | null;
  /** The customer agreed to pay for a repair past the free ones. */
  acceptPaid?: boolean;
}): Promise<StreamInterruptionRepairBooking> {
  assertDbConfigured();
  const claimKey = input.claimKey?.trim();
  if (!claimKey) throw new Error("Repair claim key missing");
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker) return "not_waived";
    if (input.chatId && marker.chatId !== input.chatId) return "not_waived";
    if (!isWaivedVersionMarker(marker.priceBreakdown)) return "not_waived";
    const quickVerificationAttempt = Boolean(readQuickBuilderBillingEntitlementId(marker));
    if (isGenerationBillingMarkerFreeForRepair({ ...marker, quickVerificationAttempt })) return "not_waived";
    const repairs = readStreamInterruptionRepairs(marker.priceBreakdown);
    if (repairs.free.includes(claimKey)) return "free";
    if (repairs.paid.includes(claimKey)) return "paid";
    const booking = repairs.free.length < STREAM_INTERRUPTION_FREE_REPAIRS
      ? "free"
      : input.acceptPaid
        ? "paid"
        : "cap_reached";
    if (booking === "cap_reached") return booking;
    await tx
      .update(generationBillings)
      .set({
        status: "pending",
        claim_keys: normalizeGenerationBillingClaimKeys([
          ...normalizeGenerationBillingClaimKeys(marker.claimKeys),
          claimKey,
        ]),
        price_breakdown: {
          ...(marker.priceBreakdown as Record<string, unknown>),
          [STREAM_INTERRUPTION_REPAIRS_FIELD]: { ...repairs, [booking]: [...repairs[booking], claimKey] },
        },
        updated_at: new Date(),
      })
      .where(eq(generationBillings.id, marker.id));
    return booking;
  });
}

/**
 * Gives a booked repair back when it delivered nothing: it never started, or
 * it ended without a result because of us or because there was nothing to
 * repair (the callers list when). A free booking always goes back, so the
 * slot is free again. A paid booking goes back only with `includePaid`: when
 * the credit gate refused it, or when an autofix wrote nothing or was cut
 * short by us, so its usage stays under the waiver and is never charged on
 * top of what the stream already charged. The request key stays on the
 * marker; usage it may have is then waived like other late usage.
 */
export async function releaseStreamInterruptionRepair(input: {
  versionId: string;
  claimKey?: string | null;
  includePaid?: boolean;
}): Promise<void> {
  assertDbConfigured();
  const claimKey = input.claimKey?.trim();
  if (!claimKey) return;
  await db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker) return;
    const repairs = readStreamInterruptionRepairs(marker.priceBreakdown);
    const releasePaid = input.includePaid === true && repairs.paid.includes(claimKey);
    if (!repairs.free.includes(claimKey) && !releasePaid) return;
    await tx
      .update(generationBillings)
      .set({
        price_breakdown: {
          ...(marker.priceBreakdown as Record<string, unknown>),
          [STREAM_INTERRUPTION_REPAIRS_FIELD]: {
            free: repairs.free.filter((key) => key !== claimKey),
            paid: releasePaid ? repairs.paid.filter((key) => key !== claimKey) : repairs.paid,
          },
        },
        updated_at: new Date(),
      })
      .where(eq(generationBillings.id, marker.id));
  });
}

type UsageRow = typeof llmUsage.$inferSelect;

export type GenerationQuote = {
  llmCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  providerCostMicroUsd: number;
  firstUsageAt: Date | null;
  lastUsageAt: Date | null;
  unpricedModels: string[];
  estimatedModels: string[];
  incompleteUsageIds: string[];
  pricingVersions: string[];
  breakdown: Array<ModelCost & { phase: string; usageId: string; priceVersion: string }>;
};

export function buildGenerationQuote(rows: UsageRow[]): GenerationQuote {
  const breakdown: GenerationQuote["breakdown"] = [];
  const unpriced = new Set<string>();
  const estimated = new Set<string>();
  const incompleteUsageIds: string[] = [];
  const pricingVersions = new Set<string>();
  let providerCostMicroUsd = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let firstUsageAt: Date | null = null;
  let lastUsageAt: Date | null = null;

  for (const row of rows) {
    inputTokens += row.input_tokens ?? 0;
    cachedInputTokens += row.cached_input_tokens ?? 0;
    cacheWriteTokens += row.cache_write_tokens ?? 0;
    outputTokens += row.output_tokens ?? 0;
    reasoningTokens += row.reasoning_tokens ?? 0;
    if (!firstUsageAt || row.created_at < firstUsageAt) firstUsageAt = row.created_at;
    if (!lastUsageAt || row.created_at > lastUsageAt) lastUsageAt = row.created_at;

    const hasTokenUsage = [
      row.input_tokens,
      row.cached_input_tokens,
      row.cache_write_tokens,
      row.output_tokens,
      row.reasoning_tokens,
    ].some((value) => value !== null);
    // Failed calls are persisted even without tokens and will never gain any.
    // Only a still-pending successful row (ok !== false, all token cols null)
    // must block pricing as incomplete usage.
    if (!hasTokenUsage && row.ok !== false) incompleteUsageIds.push(row.id);
    // Exclude failed rows from pricing entirely. calculateModelCost of an
    // unknown/unpriced model would otherwise populate unpricedModels, set
    // hasCompletePrice=false and fall back to lockedCredits (often 0).
    if (row.ok === false) continue;

    const frozenBreakdown =
      row.cost_breakdown &&
      typeof row.cost_breakdown === "object" &&
      !Array.isArray(row.cost_breakdown)
        ? (row.cost_breakdown as ModelCost & { priceVersion?: string })
        : null;
    const priced =
      frozenBreakdown ??
      calculateModelCost(row.model, {
        inputTokens: row.input_tokens,
        cachedInputTokens: row.cached_input_tokens,
        cacheWriteTokens: row.cache_write_tokens,
        outputTokens: row.output_tokens,
        reasoningTokens: row.reasoning_tokens,
      });
    if (!priced) {
      unpriced.add(row.model);
      continue;
    }
    const priceVersion =
      row.pricing_version ?? frozenBreakdown?.priceVersion ?? MODEL_PRICE_VERSION;
    const callCostMicroUsd = row.cost_microusd ?? costUsdToMicroUsd(priced.costUsd);
    providerCostMicroUsd += callCostMicroUsd;
    pricingVersions.add(priceVersion);
    if (priced.estimated) estimated.add(row.model);
    breakdown.push({
      ...priced,
      costUsd: callCostMicroUsd / 1_000_000,
      phase: row.phase,
      usageId: row.id,
      priceVersion,
    });
  }

  return {
    llmCalls: rows.length,
    inputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    providerCostMicroUsd,
    firstUsageAt,
    lastUsageAt,
    unpricedModels: [...unpriced].sort(),
    estimatedModels: [...estimated].sort(),
    incompleteUsageIds,
    pricingVersions: [...pricingVersions].sort(),
    breakdown,
  };
}

async function resolveBillingOwner(chatId: string, preferredUserId?: string | null) {
  if (preferredUserId && !preferredUserId.startsWith("guest:")) {
    const preferred = await db.select().from(users).where(eq(users.id, preferredUserId)).limit(1);
    if (preferred[0]) return preferred[0];
  }

  const ownerRows = await db
    .select({ user: users })
    .from(engineChats)
    .leftJoin(appProjects, eq(appProjects.id, engineChats.projectId))
    .leftJoin(users, eq(users.id, appProjects.user_id))
    .where(eq(engineChats.id, chatId))
    .limit(1);
  return ownerRows[0]?.user ?? null;
}

export type SettlementResult = {
  status: string;
  creditsCharged: number;
  creditsAddedThisRun: number;
  creditsRefundedThisRun: number;
  /** Credits som versionen inte debiterats för eftersom saldot nådde övertrasseringsgränsen. */
  creditsWrittenOff: number;
  /**
   * Kundens saldo efter den här körningen, läst under samma radlås. `null` när
   * ingen användare debiteras (test, anonym) eller när en nyare avräkning redan
   * hunnit före.
   */
  balanceAfter: number | null;
  providerCostMicroUsd: number;
  unpricedModels: string[];
  freeGenerationApplied: boolean;
  campaignFreeApplied: boolean;
};

export type GenerationChargeDecision = {
  desiredCredits: number;
  status: string;
  freeGenerationApplied: boolean;
  shouldClaimFreeGeneration: boolean;
  /**
   * Claimen tar kontots sista kostnadsfria version (H25), så
   * `users.free_generation_available` stängs i samma transaktion.
   */
  freeGenerationExhausted: boolean;
  campaignFreeApplied: boolean;
  shouldClaimCampaignFree: boolean;
};

export function resolveGenerationChargeDecision(input: {
  hasOwner: boolean;
  ownerIsTest: boolean;
  hasCompletePrice: boolean;
  hasEstimatedPrice: boolean;
  llmCalls: number;
  hasIncompleteUsage: boolean;
  calculatedCredits: number;
  lockedCredits: number;
  existingFreeGenerationApplied: boolean;
  freeGenerationEligible: boolean;
  freeGenerationAvailable: boolean;
  /**
   * Kontots andra versioner som redan avräknats gratis
   * (`free_generation_applied`), räknade under användarens radlås (H25).
   */
  freeGenerationsUsed: number;
  existingCampaignFreeApplied?: boolean;
  campaignFreeEligible?: boolean;
  /** The marker carries the waiver for a stream we interrupted (2026-12-12). */
  streamInterruptionWaived?: boolean;
  /**
   * D04: the version is finally rejected by the quality gate and waived. It
   * takes no free version, and one it already took is given back.
   */
  qualityGateRejected?: boolean;
  /**
   * With either waiver: the usage of the paid repairs booked past the free
   * ones (`bookStreamInterruptionRepair`), priced on its own.
   */
  streamInterruptionPaidRepairs?: {
    hasCompletePrice: boolean;
    hasEstimatedPrice: boolean;
    calculatedCredits: number;
  };
}): GenerationChargeDecision {
  let desiredCredits = input.hasCompletePrice ? input.calculatedCredits : input.lockedCredits;
  let status = input.hasCompletePrice
    ? input.hasEstimatedPrice
      ? "charged_estimated"
      : "charged"
    : input.llmCalls === 0
      ? "no_usage"
      : input.hasIncompleteUsage
        ? "usage_incomplete"
        : "unpriced";

  if (!input.hasCompletePrice && input.lockedCredits > 0) {
    status = "needs_reconciliation";
  }

  const shouldClaimCampaignFree =
    input.hasOwner &&
    !input.ownerIsTest &&
    input.campaignFreeEligible === true &&
    input.existingCampaignFreeApplied !== true &&
    input.lockedCredits === 0;
  const campaignFreeApplied = input.existingCampaignFreeApplied === true || shouldClaimCampaignFree;
  const qualityGateRejected = input.qualityGateRejected === true;
  const waived = input.streamInterruptionWaived === true || qualityGateRejected;
  const shouldClaimFreeGeneration =
    input.hasOwner &&
    !input.ownerIsTest &&
    !campaignFreeApplied &&
    !waived &&
    input.freeGenerationEligible &&
    !input.existingFreeGenerationApplied &&
    input.lockedCredits === 0 &&
    input.freeGenerationAvailable &&
    input.freeGenerationsUsed < FREE_GENERATION_VERSIONS;
  const freeGenerationExhausted =
    shouldClaimFreeGeneration && input.freeGenerationsUsed + 1 >= FREE_GENERATION_VERSIONS;
  // D04: a finally rejected version consumes no free version, so one it took
  // at finalize (while the check was still running) is given back.
  const freeGenerationApplied =
    !qualityGateRejected && (input.existingFreeGenerationApplied || shouldClaimFreeGeneration);

  if (!input.hasOwner) {
    desiredCredits = 0;
    status = "anonymous_unbilled";
  } else if (input.ownerIsTest) {
    desiredCredits = 0;
    status = "test";
  } else if (campaignFreeApplied) {
    desiredCredits = 0;
    if (input.hasCompletePrice) status = "campaign_free_generation";
  } else if (freeGenerationApplied) {
    // A successfully-finalized version that took one of the account's free
    // slots owns it even when its telemetry still needs reconciliation. Waive/refund the customer
    // charge independently, but retain the diagnostic status until the usage
    // snapshot is complete enough to label `free_generation`.
    desiredCredits = 0;
    if (input.hasCompletePrice) status = "free_generation";
  } else if (waived) {
    // Ägarbeslut 2026-12-12: we carry the cost of a version our provider or
    // infrastructure cut short. D04: the same for a version the quality gate
    // finally rejected. Late and automated usage on the same version
    // stays waived, and so do the free repairs; a paid repair past them is
    // charged on its own usage. An incomplete snapshot keeps its
    // diagnostic status so reconciliation still runs.
    const paid = input.streamInterruptionPaidRepairs;
    desiredCredits = !paid ? 0 : paid.hasCompletePrice ? paid.calculatedCredits : input.lockedCredits;
    if (input.hasCompletePrice) {
      status = desiredCredits > 0
        ? paid?.hasEstimatedPrice ? "charged_estimated" : "charged"
        : input.streamInterruptionWaived
          ? STREAM_INTERRUPTED_UNBILLED_STATUS
          : QUALITY_GATE_REJECTED_UNBILLED_STATUS;
    }
  } else if (input.hasCompletePrice && desiredCredits === 0) {
    status = "zero_cost";
  }

  return {
    desiredCredits,
    status,
    freeGenerationApplied,
    shouldClaimFreeGeneration,
    freeGenerationExhausted,
    campaignFreeApplied,
    shouldClaimCampaignFree,
  };
}

/**
 * Kontots versioner som redan avräknats gratis. Avräkningen anropar den först
 * när användarens rad är låst: en parallell avräkning av en annan version
 * håller samma lås tills den committat, och i READ COMMITTED ser nästa sats
 * dess `free_generation_applied`. Därför kan två samtidiga byggen aldrig ge
 * fler än {@link FREE_GENERATION_VERSIONS} gratis (H25).
 */
async function countFreeGenerationVersions(
  executor: Pick<typeof db, "select">,
  userId: string,
  excludeVersionId?: string,
): Promise<number> {
  const rows = await executor
    .select({ used: sql<number>`count(*)::int` })
    .from(generationBillings)
    .where(
      and(
        eq(generationBillings.user_id, userId),
        eq(generationBillings.free_generation_applied, true),
        excludeVersionId ? ne(generationBillings.version_id, excludeVersionId) : undefined,
      ),
    );
  return Number(rows[0]?.used ?? 0);
}

/**
 * The quality gate's state on the version row, as settlement reads it (D04):
 * `approved` when promoted or passed (an advisory warning promotes too),
 * `failed` when the verification ended red, and `open` for everything else
 * (pending, including a gate that was switched off, unavailable or not
 * configured; verifying; repairing; a repair awaiting acceptance; superseded).
 * `null` when the row of that chat is gone.
 */
export type VersionGateState = "approved" | "failed" | "open";

export function resolveVersionGateState(version: {
  verificationState: string | null;
  releaseState: string | null;
}): VersionGateState {
  if (version.releaseState === "promoted" || version.verificationState === "passed") return "approved";
  return version.verificationState === "failed" ? "failed" : "open";
}

async function readVersionGateState(
  executor: Pick<typeof db, "select">,
  target: { chatId: string; versionId: string },
): Promise<VersionGateState | null> {
  const rows = await executor
    .select({
      verificationState: engineVersions.verificationState,
      releaseState: engineVersions.releaseState,
    })
    .from(engineVersions)
    .where(and(eq(engineVersions.id, target.versionId), eq(engineVersions.chatId, target.chatId)));
  return rows[0] ? resolveVersionGateState(rows[0]) : null;
}

/**
 * The account's other markers created since `since` that carry the rejection
 * waiver (D04). Called under the user's row lock, like
 * {@link countFreeGenerationVersions}, so two concurrent settlements can never
 * give more than {@link QUALITY_GATE_REJECTION_WAIVERS_PER_DAY}.
 */
async function countQualityGateRejectionWaivers(
  executor: Pick<typeof db, "select">,
  userId: string,
  excludeVersionId: string,
  since: Date,
): Promise<number> {
  const rows = await executor
    .select({ waived: sql<number>`count(*)::int` })
    .from(generationBillings)
    .where(
      and(
        eq(generationBillings.user_id, userId),
        ne(generationBillings.version_id, excludeVersionId),
        gt(generationBillings.created_at, since),
        sql`${generationBillings.price_breakdown} ->> ${sql.raw(`'${QUALITY_GATE_REJECTED_FIELD}'`)} = 'true'`,
      ),
    );
  return Number(rows[0]?.waived ?? 0);
}

function markerCreatedAtMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return typeof value === "string" ? Date.parse(value) : Number.NaN;
}

/**
 * Kostnadsfria versioner kvar för kontot (H25), för kontosvaret till
 * byggaren. Ett konto utan flaggan läses aldrig mot databasen.
 */
export async function getRemainingFreeGenerationVersions(user: {
  id: string;
  free_generation_available: boolean;
}): Promise<number> {
  if (!user.free_generation_available) return 0;
  assertDbConfigured();
  return remainingFreeGenerationVersions({
    available: true,
    used: await countFreeGenerationVersions(db, user.id),
  });
}

/** Avskrivna credits som en tidigare avräkning sparat på versionens rad. */
export function readWrittenOffCredits(priceBreakdown: unknown): number {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) {
    return 0;
  }
  const value = (priceBreakdown as { writtenOffCredits?: unknown }).writtenOffCredits;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0;
}

export type SettlementBalanceChange = {
  creditsToAdd: number;
  creditsToRefund: number;
  /** Versionens totala avskrivning efter den här körningen. */
  writtenOffCredits: number;
  writtenOffThisRun: number;
};

/**
 * Saldoändringen för en avräkning (ägarbeslut E3 2026-12-06).
 *
 * Versionen är redan levererad, så avräkningen kastar inte längre fel när
 * saldot inte räcker. Den drar saldot till högst
 * {@link GENERATION_OVERDRAFT_CREDITS} under noll och skriver av resten.
 * Avskrivningen sparas på versionen så att en senare avstämning, även efter
 * att kunden fyllt på, aldrig tar ut samma credits igen. Sjunker det önskade
 * beloppet (till exempel gratisgenerering) släpps avskrivningen före återbetalning.
 * `balance` är det låsta saldot, eller null när ingen användare debiteras.
 */
export function resolveSettlementBalanceChange(input: {
  desiredCredits: number;
  chargedCredits: number;
  writtenOffCredits: number;
  balance: number | null;
}): SettlementBalanceChange {
  const covered = input.chargedCredits + input.writtenOffCredits;
  if (input.desiredCredits >= covered) {
    const owed = input.desiredCredits - covered;
    const chargeable =
      input.balance === null
        ? owed
        : Math.min(owed, Math.max(0, input.balance + GENERATION_OVERDRAFT_CREDITS));
    const writtenOffThisRun = owed - chargeable;
    return {
      creditsToAdd: chargeable,
      creditsToRefund: 0,
      writtenOffCredits: input.writtenOffCredits + writtenOffThisRun,
      writtenOffThisRun,
    };
  }
  const excess = covered - input.desiredCredits;
  const releasedWriteOff = Math.min(input.writtenOffCredits, excess);
  return {
    creditsToAdd: 0,
    creditsToRefund: excess - releasedWriteOff,
    writtenOffCredits: input.writtenOffCredits - releasedWriteOff,
    writtenOffThisRun: 0,
  };
}

/**
 * Räknar om versionens marker-avgränsade usage och debiterar endast positiv differens.
 * Versionsraden låses i samma DB-transaktion som användarsaldot, vilket gör
 * återförsök och parallella verifier-/repair-anrop idempotenta.
 */
export async function settleGenerationBilling(
  input: GenerationBillingTarget,
): Promise<SettlementResult> {
  assertDbConfigured();

  const owner = await resolveBillingOwner(input.chatId, input.userId);
  const ownerIsTest = input.isTest ?? (owner ? isTestUser(owner) : false);
  const now = new Date();

  return db.transaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(generationBillings)
      .where(eq(generationBillings.version_id, input.versionId))
      .for("update");
    const locked = lockedRows[0];
    if (!locked) throw new Error("Generation billing completion marker missing");

    const usageRows = await tx
      .select()
      .from(llmUsage)
      .where(
        locked.usage_started_at
          ? and(
              eq(llmUsage.version_id, input.versionId),
              gte(llmUsage.created_at, locked.usage_started_at),
            )
          : eq(llmUsage.version_id, input.versionId),
      );
    const quote = buildGenerationQuote(usageRows);

    // En äldre, långsammare settlement kan ha räknat på färre usage-rader än
    // en parallell körning som redan hann committa. Låt aldrig den gamla
    // snapshoten skriva över den nyare eller sänka kostnadsunderlaget.
    const priorWrittenOffCredits = readWrittenOffCredits(locked.price_breakdown);
    if (locked.llm_calls > quote.llmCalls) {
      return {
        status: locked.status,
        creditsCharged: locked.credits_charged,
        creditsAddedThisRun: 0,
        creditsRefundedThisRun: 0,
        creditsWrittenOff: priorWrittenOffCredits,
        balanceAfter: null,
        providerCostMicroUsd: locked.provider_cost_microusd,
        unpricedModels: [],
        freeGenerationApplied: locked.free_generation_applied,
        campaignFreeApplied: locked.campaign_free_applied,
      };
    }

    const customerCharge = calculateCustomerCharge({
      providerCostMicroUsd: quote.providerCostMicroUsd,
      usdToSekOre: locked.usd_to_sek_ore,
      markupBasisPoints: locked.markup_basis_points,
      sekPerCreditOre: locked.sek_per_credit_ore,
    });
    const hasCompletePrice =
      quote.llmCalls > 0 &&
      quote.unpricedModels.length === 0 &&
      quote.incompleteUsageIds.length === 0;
    const streamInterruptionWaived = readStreamInterruptionWaived(locked.price_breakdown);

    let lockedUser: {
      diamonds: number;
      freeGenerationAvailable: boolean;
    } | null = null;
    let campaignEntitlement: typeof kostnadsfriCampaignEntitlements.$inferSelect | null = null;
    let campaignFreeEligible = false;
    const quickEntitlementId = readQuickBuilderBillingEntitlementId({ campaignPhase: locked.campaign_phase,
      campaignEntitlementId: locked.campaign_entitlement_id, priceBreakdown: locked.price_breakdown });
    const priceBreakdown = locked.price_breakdown as { quickBuilderVerifiedRevision?: unknown } | null;
    if (quickEntitlementId && locked.chat_id !== input.chatId) throw new Error("Quick builder billing chat mismatch");
    const quick = quickEntitlementId ? await settleQuickBuilderCampaignSlot(tx, {
      entitlementId: quickEntitlementId, chatId: input.chatId, versionId: input.versionId,
      reservedPhase: isQuickBuilderCampaignPhase(locked.campaign_phase) ? locked.campaign_phase : null,
      ...(locked.campaign_free_applied && typeof priceBreakdown?.quickBuilderVerifiedRevision === "string"
        ? { approvedRevision: priceBreakdown.quickBuilderVerifiedRevision } : {}),
      verificationTerminal: input.quickVerificationTerminal,
      verificationRevision: input.quickVerificationRevision,
    }) : null;
    if (!quick && locked.campaign_entitlement_id && locked.campaign_phase && owner && !ownerIsTest) {
      const entitlementRows = await tx
        .select()
        .from(kostnadsfriCampaignEntitlements)
        .where(eq(kostnadsfriCampaignEntitlements.id, locked.campaign_entitlement_id))
        .limit(1)
        .for("update");
      campaignEntitlement = entitlementRows[0] ?? null;
      const chatRows = await tx
        .select({ projectId: engineChats.projectId })
        .from(engineChats)
        .where(eq(engineChats.id, input.chatId))
        .limit(1);
      const bindingMatches =
        campaignEntitlement?.user_id === owner.id &&
        campaignEntitlement.project_id === chatRows[0]?.projectId;
      campaignFreeEligible =
        Boolean(bindingMatches) &&
        (locked.campaign_phase === "initial"
          ? (!campaignEntitlement!.initial_chat_id ||
              campaignEntitlement!.initial_chat_id === input.chatId) &&
            (!campaignEntitlement!.initial_version_id ||
              campaignEntitlement!.initial_version_id === input.versionId)
          : campaignEntitlement!.initial_chat_id === input.chatId &&
            Boolean(campaignEntitlement!.initial_version_id) &&
            (!campaignEntitlement!.followup_version_id ||
              campaignEntitlement!.followup_version_id === input.versionId));
    }
    // D04: only an ordinary account's marker can be waived for a final
    // rejection; campaign markers, test accounts and the stream waiver keep
    // their own rules. The row is read without a lock: the verification owner
    // settles while it still holds the version's lease, so no other verdict
    // can be written meanwhile, and every later settlement reads again.
    const gateEligible = Boolean(owner) && !ownerIsTest && !quick && !quickEntitlementId &&
      !locked.campaign_entitlement_id && !locked.campaign_phase && !streamInterruptionWaived;
    const gateState = gateEligible ? await readVersionGateState(tx, input) : null;
    const qualityGateApproved =
      readPriceBreakdownFlag(locked.price_breakdown, QUALITY_GATE_APPROVED_FIELD) || gateState === "approved";
    // A waiver stays until the version is approved (it then lapses and the
    // version is charged as any approved version).
    let qualityGateRejected =
      gateEligible && readQualityGateRejected(locked.price_breakdown) && gateState !== "approved";

    if (owner && !ownerIsTest && (!quick || locked.credits_charged > 0)) {
      const lockedUsers = await tx
        .select({
          diamonds: users.diamonds,
          freeGenerationAvailable: users.free_generation_available,
        })
        .from(users)
        .where(eq(users.id, owner.id))
        .for("update");
      if (!lockedUsers[0]) throw new Error("Billing user not found");
      lockedUser = lockedUsers[0];
    }
    // D04: a new waiver needs the owner's final stop and a `failed` row, on a
    // marker never seen approved and at most a day old; the cap is counted
    // after the user's row lock, like the free versions.
    const rejectionWindowStart = new Date(now.getTime() - QUALITY_GATE_REJECTION_WINDOW_MS);
    if (
      owner &&
      lockedUser &&
      gateEligible &&
      !qualityGateRejected &&
      !qualityGateApproved &&
      input.qualityGateFinalStop === true &&
      gateState === "failed" &&
      markerCreatedAtMs(locked.created_at) > rejectionWindowStart.getTime()
    ) {
      qualityGateRejected =
        (await countQualityGateRejectionWaivers(tx, owner.id, input.versionId, rejectionWindowStart)) <
        QUALITY_GATE_REJECTION_WAIVERS_PER_DAY;
    }
    // Ägarbeslut 2026-12-12 and D04: on a waived version only the paid
    // repairs booked past the free ones are charged, each on its own request's usage.
    const waived = streamInterruptionWaived || qualityGateRejected;
    const repairLedger = readStreamInterruptionRepairs(locked.price_breakdown);
    const paidRepairKeys = new Set(waived ? repairLedger.paid : []);
    const paidRepairQuote = paidRepairKeys.size > 0
      ? buildGenerationQuote(usageRows.filter((row) => paidRepairKeys.has(readUsageClaimKey(row.meta) ?? "")))
      : null;
    // D04: a free repair costs 0 also when the rejected version it repaired is
    // later approved and charged; its usage stays out of the charge.
    const freeRepairKeys = new Set(waived ? [] : repairLedger.free);
    const calculatedCredits = freeRepairKeys.size > 0
      ? calculateCustomerCharge({
          providerCostMicroUsd: buildGenerationQuote(
            usageRows.filter((row) => !freeRepairKeys.has(readUsageClaimKey(row.meta) ?? "")),
          ).providerCostMicroUsd,
          usdToSekOre: locked.usd_to_sek_ore,
          markupBasisPoints: locked.markup_basis_points,
          sekPerCreditOre: locked.sek_per_credit_ore,
        }).credits
      : customerCharge.credits;
    // H25: räknas efter användarens radlås, bara när versionen kan ta en plats.
    const freeGenerationsUsed =
      owner &&
      !quick &&
      !qualityGateRejected &&
      lockedUser?.freeGenerationAvailable &&
      locked.free_generation_eligible &&
      !locked.free_generation_applied
        ? await countFreeGenerationVersions(tx, owner.id, input.versionId)
        : 0;

    const approvedQuickStatus = hasCompletePrice ? "campaign_free_generation" : quote.llmCalls === 0
      ? "no_usage" : quote.incompleteUsageIds.length ? "usage_incomplete" : "unpriced";
    const decision = quick ? {
      desiredCredits: 0,
      status: quick.outcome === "approved" ? approvedQuickStatus
        : quick.outcome === "pending" ? "campaign_verification_pending" : "campaign_verification_unapproved",
      freeGenerationApplied: false, shouldClaimFreeGeneration: false, freeGenerationExhausted: false,
      campaignFreeApplied: quick.outcome === "approved", shouldClaimCampaignFree: false,
    } : resolveGenerationChargeDecision({
      hasOwner: Boolean(owner),
      ownerIsTest,
      hasCompletePrice,
      hasEstimatedPrice: quote.estimatedModels.length > 0,
      llmCalls: quote.llmCalls,
      hasIncompleteUsage: quote.incompleteUsageIds.length > 0,
      calculatedCredits,
      // Avskrivna credits räknas som redan avräknade: ofullständig usage ska
      // varken ta ut dem igen eller låta versionen bli gratis i efterhand.
      lockedCredits: locked.credits_charged + priorWrittenOffCredits,
      existingFreeGenerationApplied: locked.free_generation_applied,
      freeGenerationEligible: locked.free_generation_eligible,
      freeGenerationAvailable: lockedUser?.freeGenerationAvailable ?? false,
      freeGenerationsUsed,
      existingCampaignFreeApplied: locked.campaign_free_applied,
      campaignFreeEligible,
      streamInterruptionWaived,
      qualityGateRejected,
      ...(paidRepairQuote && {
        streamInterruptionPaidRepairs: {
          hasCompletePrice:
            paidRepairQuote.unpricedModels.length === 0 && paidRepairQuote.incompleteUsageIds.length === 0,
          hasEstimatedPrice: paidRepairQuote.estimatedModels.length > 0,
          calculatedCredits: calculateCustomerCharge({
            providerCostMicroUsd: paidRepairQuote.providerCostMicroUsd,
            usdToSekOre: locked.usd_to_sek_ore,
            markupBasisPoints: locked.markup_basis_points,
            sekPerCreditOre: locked.sek_per_credit_ore,
          }).credits,
        },
      }),
    });
    const { desiredCredits, freeGenerationApplied, campaignFreeApplied } = decision;
    if (decision.shouldClaimCampaignFree && campaignEntitlement) {
      await tx
        .update(kostnadsfriCampaignEntitlements)
        .set(
          locked.campaign_phase === "initial"
            ? {
                initial_chat_id: input.chatId,
                initial_version_id: input.versionId,
                initial_claimed_at: now,
                updated_at: now,
              }
            : {
                followup_version_id: input.versionId,
                followup_claimed_at: now,
                updated_at: now,
              },
        )
        .where(eq(kostnadsfriCampaignEntitlements.id, campaignEntitlement.id));
    }
    if (owner && decision.shouldClaimFreeGeneration) {
      // H25: flaggan står kvar tills kontots sista kostnadsfria version är
      // avräknad. `free_generation_claimed_*` pekar på den senast claimade
      // versionen, och när flaggan stängts alltså på den som tog sista platsen.
      await tx
        .update(users)
        .set({
          ...(decision.freeGenerationExhausted ? { free_generation_available: false } : {}),
          free_generation_claimed_version_id: input.versionId,
          free_generation_claimed_at: now,
          updated_at: now,
        })
        .where(eq(users.id, owner.id));
    }
    // D04: a finally rejected version gives back the free version it took at
    // finalize. A closed flag on an account whose version held a free one was
    // closed by the last claim (accounts created closed never claim), so it
    // reopens while the account's other free versions are fewer than the limit.
    if (
      owner &&
      lockedUser &&
      locked.free_generation_applied &&
      !freeGenerationApplied &&
      !lockedUser.freeGenerationAvailable &&
      (await countFreeGenerationVersions(tx, owner.id, input.versionId)) < FREE_GENERATION_VERSIONS
    ) {
      await tx
        .update(users)
        .set({ free_generation_available: true, updated_at: now })
        .where(eq(users.id, owner.id));
    }

    const balanceChange = resolveSettlementBalanceChange({
      desiredCredits,
      chargedCredits: locked.credits_charged,
      writtenOffCredits: priorWrittenOffCredits,
      balance: owner && !ownerIsTest && lockedUser ? lockedUser.diamonds : null,
    });
    const { creditsToAdd, creditsToRefund, writtenOffCredits, writtenOffThisRun } = balanceChange;
    const status =
      writtenOffCredits > 0 &&
      (decision.status === "charged" || decision.status === "charged_estimated")
        ? "written_off"
        : decision.status;
    const transactionIds = Array.isArray(locked.transaction_ids) ? [...locked.transaction_ids] : [];

    if (owner && !ownerIsTest && lockedUser && creditsToAdd > 0) {
      const balanceAfter = lockedUser.diamonds - creditsToAdd;
      await tx
        .update(users)
        .set({ diamonds: balanceAfter, updated_at: now })
        .where(eq(users.id, owner.id));

      const transactionId = nanoid();
      await tx.insert(transactions).values({
        id: transactionId,
        user_id: owner.id,
        type: "generation_usage",
        amount: -creditsToAdd,
        balance_after: balanceAfter,
        description: `Generering X${(locked.markup_basis_points / 10_000).toFixed(2)} (${(
          customerCharge.providerCostOre / 100
        ).toFixed(2)} kr leverantörskostnad)${
          writtenOffThisRun > 0 ? `, ${writtenOffThisRun} credits avskrivna` : ""
        }`,
        created_at: now,
      });
      transactionIds.push(transactionId);
    }

    if (owner && !ownerIsTest && lockedUser && creditsToRefund > 0) {
      const balanceAfter = lockedUser.diamonds + creditsToRefund;
      await tx
        .update(users)
        .set({ diamonds: balanceAfter, updated_at: now })
        .where(eq(users.id, owner.id));

      const transactionId = nanoid();
      await tx.insert(transactions).values({
        id: transactionId,
        user_id: owner.id,
        type: "generation_usage_refund",
        amount: creditsToRefund,
        balance_after: balanceAfter,
        description: `Kostnadsavstämning för generering (${creditsToRefund} credits tillbaka)`,
        created_at: now,
      });
      transactionIds.push(transactionId);
    }

    const totalCredits = locked.credits_charged + creditsToAdd - creditsToRefund;
    await tx
      .update(generationBillings)
      .set({
        chat_id: input.chatId,
        user_id: owner?.id ?? locked.user_id ?? input.userId ?? null,
        status,
        provider_cost_microusd: quote.providerCostMicroUsd,
        provider_cost_ore: customerCharge.providerCostOre,
        billable_ore: customerCharge.billableOre,
        credits_charged: totalCredits,
        free_generation_applied: freeGenerationApplied,
        campaign_free_applied: campaignFreeApplied,
        ...(quick && { campaign_entitlement_id: quick.phase ? quickEntitlementId : null, campaign_phase: quick.phase }),
        llm_calls: quote.llmCalls,
        input_tokens: quote.inputTokens,
        cached_input_tokens: quote.cachedInputTokens,
        cache_write_tokens: quote.cacheWriteTokens,
        output_tokens: quote.outputTokens,
        reasoning_tokens: quote.reasoningTokens,
        pricing_version:
          quote.pricingVersions.length > 0 ? quote.pricingVersions.join("+") : MODEL_PRICE_VERSION,
        price_breakdown: {
          calls: quote.breakdown,
          unpricedModels: quote.unpricedModels,
          estimatedModels: quote.estimatedModels,
          incompleteUsageIds: quote.incompleteUsageIds,
          ...(writtenOffCredits > 0 && { writtenOffCredits }),
          ...(quickEntitlementId && { quickBuilderEntitlementId: quickEntitlementId }),
          ...(quick?.revision && { quickBuilderVerifiedRevision: quick.revision }),
          ...(readQuickBuilderInterruptedByOurFault(locked.price_breakdown) && { [QUICK_BUILDER_OUR_FAULT_FIELD]: true }),
          ...(streamInterruptionWaived && { [STREAM_INTERRUPTION_WAIVED_FIELD]: true }),
          ...(qualityGateRejected && { [QUALITY_GATE_REJECTED_FIELD]: true }),
          ...(qualityGateApproved && { [QUALITY_GATE_APPROVED_FIELD]: true }),
          // Kept after a rejection's waiver lapses, so its free repairs stay free.
          ...((repairLedger.free.length > 0 || repairLedger.paid.length > 0) && {
            [STREAM_INTERRUPTION_REPAIRS_FIELD]: repairLedger,
          }),
        },
        transaction_ids: transactionIds,
        first_usage_at: quote.firstUsageAt,
        last_usage_at: quote.lastUsageAt,
        updated_at: now,
      })
      .where(eq(generationBillings.id, locked.id));

    return {
      status,
      creditsCharged: totalCredits,
      creditsAddedThisRun: creditsToAdd,
      creditsRefundedThisRun: creditsToRefund,
      creditsWrittenOff: writtenOffCredits,
      balanceAfter:
        owner && !ownerIsTest && lockedUser
          ? lockedUser.diamonds - creditsToAdd + creditsToRefund
          : null,
      providerCostMicroUsd: quote.providerCostMicroUsd,
      unpricedModels: quote.unpricedModels,
      freeGenerationApplied,
      campaignFreeApplied,
    };
  });
}

export type GenerationBillingMarkerPolicy = {
  freeGenerationEligible: boolean;
  freeGenerationApplied: boolean;
  campaignFreeApplied: boolean;
  campaignEntitlementId: string | null;
  campaignPhase: KostnadsfriCampaignPhase | null;
  quickVerificationAttempt?: boolean;
  streamInterruptionWaived?: boolean;
  /** Finally rejected by the quality gate and settled at zero (D04). */
  qualityGateRejected?: boolean;
};

/**
 * Repair preflight treats the original generation as already paid when either
 * the account's free slot or the campaign slot was reserved on this version.
 * Campaign reservation lives on the completion marker before settlement sets
 * `campaign_free_applied`, so entitlement/phase must also count as free. A
 * version waived after our fault (2026-12-12), or finally rejected by the
 * quality gate (D04), settles every later call on it at zero credits, so its
 * repair is free in the same way, but only the first
 * {@link STREAM_INTERRUPTION_FREE_REPAIRS}: the repair route and the autofix
 * stream book each one (`bookStreamInterruptionRepair`) and run the rest only
 * as ordinary repairs the customer agreed to pay for.
 */
export function isGenerationBillingMarkerFreeForRepair(
  marker: GenerationBillingMarkerPolicy,
): boolean {
  return (
    marker.freeGenerationApplied ||
    marker.campaignFreeApplied ||
    marker.quickVerificationAttempt === true ||
    marker.streamInterruptionWaived === true ||
    marker.qualityGateRejected === true ||
    Boolean(marker.campaignEntitlementId && marker.campaignPhase)
  );
}

/**
 * A repair on this version must be booked (`bookStreamInterruptionRepair`):
 * it is free only through a waiver (our fault, or a final quality-gate
 * rejection), not through the account's free versions or the campaign.
 */
export function isRepairBookedOnWaivedVersion(marker: GenerationBillingMarkerPolicy): boolean {
  return (
    (marker.streamInterruptionWaived === true || marker.qualityGateRejected === true) &&
    !isGenerationBillingMarkerFreeForRepair({
      ...marker,
      streamInterruptionWaived: false,
      qualityGateRejected: false,
    })
  );
}

/**
 * Lightweight marker lookup for post-processing preflight. Unlike settlement,
 * this never mutates balance, status, or the free-generation entitlement.
 */
export async function getGenerationBillingMarkerPolicy(
  versionId: string,
): Promise<GenerationBillingMarkerPolicy | null> {
  assertDbConfigured();
  const rows = await db
    .select({
      freeGenerationEligible: generationBillings.free_generation_eligible,
      freeGenerationApplied: generationBillings.free_generation_applied,
      campaignFreeApplied: generationBillings.campaign_free_applied,
      campaignEntitlementId: generationBillings.campaign_entitlement_id,
      campaignPhase: generationBillings.campaign_phase,
      priceBreakdown: generationBillings.price_breakdown,
    })
    .from(generationBillings)
    .where(eq(generationBillings.version_id, versionId))
    .limit(1);
  if (!rows[0]) return null;
  const { priceBreakdown, ...marker } = rows[0];
  const quickVerificationAttempt = Boolean(readQuickBuilderBillingEntitlementId({ ...marker, priceBreakdown }));
  const streamInterruptionWaived = readStreamInterruptionWaived(priceBreakdown);
  const qualityGateRejected = readQualityGateRejected(priceBreakdown);
  return {
    ...marker,
    ...(quickVerificationAttempt && { quickVerificationAttempt }),
    ...(streamInterruptionWaived && { streamInterruptionWaived }),
    ...(qualityGateRejected && { qualityGateRejected }),
  };
}

/**
 * Recalculates late usage only when successful finalize already established
 * the durable billing marker. Returns `null` for an in-progress version and
 * can never create a billing row itself.
 */
export async function settleExistingGenerationBillingIfPresent(
  input: GenerationBillingTarget,
): Promise<SettlementResult | null> {
  assertDbConfigured();
  const rows = await db
    .select({ id: generationBillings.id })
    .from(generationBillings)
    .where(eq(generationBillings.version_id, input.versionId))
    .limit(1);
  if (!rows[0]) return null;
  return settleGenerationBilling(input);
}

/**
 * Settles a version after a verification run outside the post-finalize chain:
 * the direct quality-gate route (also retries after a quick reservation was
 * released) and an accepted repair. A quick-builder marker settles its
 * campaign slot, an ordinary marker settles so a final rejection is waived and
 * an approval lifts the waiver (D04). A classic campaign marker keeps its own
 * settlement. `ordinaryOnly` leaves quick markers alone (an accepted repair).
 */
export async function settleGenerationBillingAfterVerification(
  input: GenerationBillingTarget & { ordinaryOnly?: boolean },
): Promise<void> {
  const { ordinaryOnly, ...target } = input;
  const marker = await getGenerationBillingMarkerPolicy(target.versionId);
  if (!marker) return;
  if (marker.quickVerificationAttempt) {
    if (!ordinaryOnly) await settleGenerationBilling(target);
    return;
  }
  if (marker.campaignEntitlementId || marker.campaignPhase) return;
  await settleGenerationBilling(target);
}

export type GenerationBillingReconciliationResult = {
  attempted: number;
  settled: number;
  failed: number;
};

/**
 * Re-opens an existing marker and attaches every persisted request key.
 *
 * Unlike the interactive best-effort attach, this recovery path has no age
 * cutoff: the stored claim key is request-unique and remains the safe boundary
 * even when an operator retries the row days later. Marking the row pending
 * first ensures an attachment or settlement failure stays visible/retriable.
 */
export async function reattributeGenerationBillingUsage(input: {
  chatId: string;
  versionId: string;
  claimKeys: unknown;
}): Promise<void> {
  assertDbConfigured();
  const claimKeys = normalizeGenerationBillingClaimKeys(input.claimKeys);
  await db.execute(sql`
    UPDATE generation_billings
    SET status = 'pending', updated_at = NOW()
    WHERE version_id = ${input.versionId}
  `);
  if (claimKeys.length === 0) return;

  await db.execute(sql`
    UPDATE llm_usage
    SET chat_id = ${input.chatId}, version_id = ${input.versionId}
    WHERE (
      chat_id = ${input.chatId}
      OR (
        chat_id IS NULL
        AND phase = 'brief'
        AND user_id = (
          SELECT user_id FROM generation_billings
          WHERE version_id = ${input.versionId} AND chat_id = ${input.chatId}
        )
      )
    )
      AND version_id IS NULL
      AND meta ->> 'claimKey' IN (
        SELECT jsonb_array_elements_text(${JSON.stringify(claimKeys)}::jsonb)
      )
  `);
}

/**
 * Retries durable billing rows. Missing rows are deliberately not inferred
 * from versioned usage: a version id exists before finalize has completed, so
 * usage alone is not a safe completion signal. Every retry is idempotent.
 */
export async function reconcilePendingGenerationBillings(
  limit = 100,
): Promise<GenerationBillingReconciliationResult> {
  assertDbConfigured();
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 500);
  type Candidate = {
    versionId: string;
    chatId: string;
    userId: string | null;
    claimKeys: unknown;
  };
  const result = await db.execute(sql`
    SELECT
      gb.version_id AS "versionId",
      gb.chat_id AS "chatId",
      gb.user_id AS "userId",
      gb.claim_keys AS "claimKeys"
    FROM generation_billings gb
    WHERE
      gb.status IN (
        'pending',
        'no_usage',
        'usage_incomplete',
        'unpriced',
        'needs_reconciliation',
        'campaign_verification_pending'
      )
      OR gb.llm_calls <> (
        SELECT COUNT(*)::integer
        FROM llm_usage counted
        WHERE counted.version_id = gb.version_id
          AND (
            gb.usage_started_at IS NULL
            OR counted.created_at >= gb.usage_started_at
          )
      )
      OR EXISTS (
        SELECT 1
        FROM llm_usage unattached
        WHERE (
          unattached.chat_id = gb.chat_id
          OR (
            unattached.chat_id IS NULL
            AND unattached.phase = 'brief'
            AND unattached.user_id = gb.user_id
          )
        )
          AND unattached.version_id IS NULL
          AND unattached.meta ->> 'claimKey' IS NOT NULL
          AND COALESCE(gb.claim_keys, '[]'::jsonb)
            @> jsonb_build_array(unattached.meta ->> 'claimKey')
      )
    ORDER BY gb.updated_at ASC
    LIMIT ${safeLimit}
  `);
  const candidates = (result as unknown as { rows?: Candidate[] }).rows ?? [];
  let settled = 0;
  let failed = 0;

  for (const candidate of candidates) {
    try {
      await reattributeGenerationBillingUsage({
        chatId: candidate.chatId,
        versionId: candidate.versionId,
        claimKeys: candidate.claimKeys,
      });
      await settleGenerationBilling({
        chatId: candidate.chatId,
        versionId: candidate.versionId,
        userId: candidate.userId,
      });
      settled += 1;
    } catch (error) {
      failed += 1;
      console.error(
        "[generation-billing] Admin reconciliation failed:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  return { attempted: candidates.length, settled, failed };
}

export type AdminGenerationBillingRow = {
  id: string;
  versionId: string;
  versionNumber: number | null;
  chatId: string;
  chatTitle: string | null;
  projectId: string | null;
  projectName: string | null;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  status: string;
  providerCostMicroUsd: number;
  providerCostOre: number;
  markupBasisPoints: number;
  billableOre: number;
  usdToSekOre: number;
  sekPerCreditOre: number;
  creditsCharged: number;
  /** Credits som skrevs av när saldot nådde övertrasseringsgränsen (H03, E3). */
  writtenOffCredits: number;
  freeGenerationApplied: boolean;
  llmCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  pricingVersion: string;
  priceBreakdown: unknown;
  promptExcerpt: string | null;
  /** Our cost at the served tier; `null` = «nivå okänd» (see {@link readServedTierCost}). */
  servedTier: ServedTierCost | null;
  createdAt: string;
  updatedAt: string;
};

export type ServedTierCost = {
  costMicroUsd: number;
  costOre: number;
  /** Calls whose response gave no tier, or a tier without a price: counted at standard. */
  uncertainCalls: number;
};

/**
 * Our cost for one version at the tier the provider served (`llm_usage.meta`,
 * #2130). Since ägarbeslut 2026-12-11 a usage row is frozen at its served tier,
 * so the billing snapshot already is that cost and the difference is 0. A row
 * frozen earlier stays at the standard price, which the customer was charged
 * on; this adds each such priced call's difference to it. `null` when no call
 * in the version recorded a priced tier (every build from before the tier was
 * stored, #2094): the level is unknown, and the standard price may be too low.
 * {@link servedCostOreSql} is the same rule for the admin totals.
 */
export function readServedTierCost(row: {
  providerCostMicroUsd: number;
  usdToSekOre: number;
  servedTierPricedCalls: unknown;
  servedTierUncertainCalls: unknown;
  servedTierDeltaMicroUsd: unknown;
}): ServedTierCost | null {
  const pricedCalls = Number(row.servedTierPricedCalls) || 0;
  if (pricedCalls <= 0) return null;
  const costMicroUsd = Math.max(0, Number(row.providerCostMicroUsd) + (Number(row.servedTierDeltaMicroUsd) || 0));
  return {
    costMicroUsd,
    costOre: Math.max(0, Math.round((costMicroUsd * Number(row.usdToSekOre)) / 1_000_000)),
    uncertainCalls: Number(row.servedTierUncertainCalls) || 0,
  };
}

export type GenerationBillingUserSummary = {
  userId: string | null;
  name: string;
  email: string | null;
  generations: number;
  providerCostOre: number;
  billableOre: number;
  marginOre: number;
  creditsCharged: number;
  freeGenerations: number;
};

export type GenerationBillingLedgerRow = {
  creditsCharged: number;
  sekPerCreditOre: number;
  providerCostOre: number;
};

/**
 * Kreditvärdet är brutto: listpriset inklusive moms (E1 2026-12-06). Admin
 * visar Debiterat och Marginal netto, så bruttot delas med (100 + moms) / 100.
 * Paketrabatten (2026-12-07) är inte avdragen: en credit ur ett större paket
 * räknas till listpris här, fast kunden betalade mindre för den.
 * TS-vägen och SQL-vägen ({@link chargedCreditValueSql}) använder samma tak,
 * samma nämnare och avrundar per rad, så de kan inte glida isär.
 */
export const ADMIN_REVENUE_GROSS_PERCENT = 100 + CREDIT_PACKAGE_VAT_PERCENT;

/**
 * Nettokreditvärde exklusive moms enligt radens snapshot, inte vad kunden
 * betalade för paketet. Snapshotet räknas högst till listpriset, samma tak som
 * avräkningen ({@link effectiveSekPerCreditOre}): rader från före taket
 * (2026-12-06) bär inställningen 300 öre, fast listpriset har varit 1 kr per
 * credit sedan 2026-09-13 (PENG-1). Avskrivna credits ingår inte: bara
 * `creditsCharged` räknas som intäkt.
 */
export function billedOreTowardAdminRevenue(row: {
  creditsCharged: number;
  sekPerCreditOre: number;
}): number {
  return Math.round(
    (Number(row.creditsCharged) * effectiveSekPerCreditOre(Number(row.sekPerCreditOre)) * 100) /
      ADMIN_REVENUE_GROSS_PERCENT,
  );
}

export function summarizeGenerationBillingRows(rows: GenerationBillingLedgerRow[]): {
  providerCostOre: number;
  billableOre: number;
  marginOre: number;
} {
  let providerCostOre = 0;
  let billableOre = 0;
  for (const row of rows) {
    providerCostOre += Number(row.providerCostOre);
    billableOre += billedOreTowardAdminRevenue(row);
  }
  return {
    providerCostOre,
    billableOre,
    marginOre: billableOre - providerCostOre,
  };
}

/** SQL-motsvarigheten till {@link billedOreTowardAdminRevenue}, summerad, med samma tak. */
function chargedCreditValueSql(tableAlias?: "gb") {
  const credits = tableAlias ? sql`gb.credits_charged` : sql`credits_charged`;
  const rate = tableAlias ? sql`gb.sek_per_credit_ore` : sql`sek_per_credit_ore`;
  return sql`COALESCE(SUM(ROUND(${credits} * LEAST(${rate}, ${CREDIT_PACKAGE_SEK_PER_CREDIT_ORE}::integer) * 100.0 / ${ADMIN_REVENUE_GROSS_PERCENT}::numeric)), 0)::integer`;
}

/**
 * Our cost at the served service tier for each billing row `gb` (#2130,
 * llm_usage.meta), as `served.priced_calls`, `served.uncertain_calls` and
 * `served.delta_microusd`. Same rows as the settlement: this version, from
 * usage_started_at, ok calls. A row frozen at its served tier (ägarbeslut
 * 2026-12-11) has tierCostMicroUsd = cost_microusd, so its delta is 0.
 */
function servedTierLateralSql() {
  return sql`LEFT JOIN LATERAL (
      SELECT
        COUNT(lu.id) FILTER (WHERE lu.meta->>'priceTierStatus' = 'priced')::integer AS priced_calls,
        COUNT(lu.id) FILTER (WHERE lu.meta->>'priceTierStatus' IN ('unknown', 'unpriced'))::integer AS uncertain_calls,
        ROUND(COALESCE(SUM((lu.meta->>'tierCostMicroUsd')::numeric - lu.cost_microusd) FILTER (
          WHERE lu.meta->>'priceTierStatus' = 'priced'
            AND jsonb_typeof(lu.meta->'tierCostMicroUsd') = 'number'
            AND lu.cost_microusd IS NOT NULL
        ), 0))::bigint AS delta_microusd
      FROM llm_usage lu
      WHERE lu.version_id = gb.version_id
        AND (gb.usage_started_at IS NULL OR lu.created_at >= gb.usage_started_at)
        AND lu.ok IS NOT FALSE
    ) served ON true`;
}

/**
 * Our cost in öre for one billing row, the SQL side of {@link readServedTierCost}:
 * at the served tier when a call in the version recorded a priced one, otherwise
 * the billing snapshot. Admin's Självkostnad and Marginal are built on it, so a
 * Fast build from before the served tier was billed shows what it cost us.
 */
function servedCostOreSql() {
  return sql`CASE
      WHEN served.priced_calls > 0
        THEN ROUND(GREATEST(0, gb.provider_cost_microusd + served.delta_microusd) * gb.usd_to_sek_ore / 1000000.0)
      ELSE gb.provider_cost_ore
    END`;
}

export function mapGenerationBillingUserSummary(row: {
  userId: string | null;
  name: string;
  email: string | null;
  generations: number;
  providerCostOre: number;
  billableOre: number;
  creditsCharged: number;
  freeGenerations: number;
}): GenerationBillingUserSummary {
  const providerCostOre = Number(row.providerCostOre);
  const billableOre = Number(row.billableOre);
  return {
    userId: row.userId,
    name: row.name,
    email: row.email,
    generations: Number(row.generations),
    providerCostOre,
    billableOre,
    marginOre: billableOre - providerCostOre,
    creditsCharged: Number(row.creditsCharged),
    freeGenerations: Number(row.freeGenerations),
  };
}

export async function getGenerationBillingAdminData(
  days: number,
  limit = 200,
  windowEnd = new Date(),
) {
  assertDbConfigured();
  const safeDays = Math.min(Math.max(Math.trunc(days), 1), 365);
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 500);
  const normalizedWindowEnd = new Date(windowEnd);
  const windowStart = new Date(normalizedWindowEnd.getTime() - safeDays * 24 * 60 * 60 * 1000);
  const settings = await getGenerationBillingSettings();
  const [result, summaryResult, usersResult, providerResult] = await Promise.all([
    db.execute(sql`
    SELECT
      gb.id,
      gb.version_id AS "versionId",
      ev.version_number AS "versionNumber",
      gb.chat_id AS "chatId",
      ec.title AS "chatTitle",
      ap.id AS "projectId",
      ap.name AS "projectName",
      first_user.content AS "firstUserPrompt",
      gb.user_id AS "userId",
      u.name AS "userName",
      u.email AS "userEmail",
      gb.status,
      gb.provider_cost_microusd AS "providerCostMicroUsd",
      gb.provider_cost_ore AS "providerCostOre",
      gb.markup_basis_points AS "markupBasisPoints",
      gb.billable_ore AS "billableOre",
      gb.usd_to_sek_ore AS "usdToSekOre",
      gb.sek_per_credit_ore AS "sekPerCreditOre",
      gb.credits_charged AS "creditsCharged",
      gb.free_generation_applied AS "freeGenerationApplied",
      gb.llm_calls AS "llmCalls",
      gb.input_tokens AS "inputTokens",
      gb.cached_input_tokens AS "cachedInputTokens",
      gb.cache_write_tokens AS "cacheWriteTokens",
      gb.output_tokens AS "outputTokens",
      gb.reasoning_tokens AS "reasoningTokens",
      gb.pricing_version AS "pricingVersion",
      gb.price_breakdown AS "priceBreakdown",
      LEFT(prompt.prompt_original, 500) AS "promptExcerpt",
      served.priced_calls AS "servedTierPricedCalls",
      served.uncertain_calls AS "servedTierUncertainCalls",
      served.delta_microusd AS "servedTierDeltaMicroUsd",
      gb.created_at::text AS "createdAt",
      gb.updated_at::text AS "updatedAt"
    FROM generation_billings gb
    LEFT JOIN engine_versions ev ON ev.id = gb.version_id
    LEFT JOIN engine_chats ec ON ec.id = gb.chat_id
    LEFT JOIN app_projects ap ON ap.id = ec.project_id
    LEFT JOIN LATERAL (
      SELECT em.content
      FROM engine_messages em
      WHERE em.chat_id = gb.chat_id AND em.role = 'user'
      ORDER BY em.created_at ASC
      LIMIT 1
    ) first_user ON true
    LEFT JOIN users u ON u.id = gb.user_id
    LEFT JOIN LATERAL (
      SELECT pl.prompt_original
      FROM prompt_logs pl
      WHERE pl.chat_id = gb.chat_id
        AND pl.created_at <= gb.created_at
      ORDER BY pl.created_at DESC
      LIMIT 1
    ) prompt ON true
    ${servedTierLateralSql()}
    WHERE gb.created_at >= ${windowStart}
      AND gb.created_at < ${normalizedWindowEnd}
    ORDER BY gb.created_at DESC
    LIMIT ${safeLimit}
  `),
    db.execute(sql`
      SELECT
        COUNT(*)::integer AS generations,
        COALESCE(SUM(${servedCostOreSql()}), 0)::integer AS "providerCostOre",
        ${chargedCreditValueSql("gb")} AS "billableOre",
        COALESCE(SUM(gb.credits_charged), 0)::integer AS "creditsCharged",
        COALESCE(SUM(
          CASE
            WHEN jsonb_typeof(gb.price_breakdown -> 'writtenOffCredits') = 'number'
              THEN (gb.price_breakdown ->> 'writtenOffCredits')::numeric
            ELSE 0
          END
        ), 0)::integer AS "writtenOffCredits",
        COUNT(*) FILTER (WHERE gb.free_generation_applied)::integer AS "freeGenerations",
        COALESCE(SUM(gb.llm_calls), 0)::integer AS "llmCalls"
      FROM generation_billings gb
      ${servedTierLateralSql()}
      WHERE gb.created_at >= ${windowStart}
        AND gb.created_at < ${normalizedWindowEnd}
    `),
    db.execute(sql`
      SELECT
        gb.user_id AS "userId",
        COALESCE(u.name, u.email, 'Gäst') AS name,
        u.email,
        COUNT(*)::integer AS generations,
        COALESCE(SUM(${servedCostOreSql()}), 0)::integer AS "providerCostOre",
        ${chargedCreditValueSql("gb")} AS "billableOre",
        COALESCE(SUM(gb.credits_charged), 0)::integer AS "creditsCharged",
        COUNT(*) FILTER (WHERE gb.free_generation_applied)::integer AS "freeGenerations"
      FROM generation_billings gb
      LEFT JOIN users u ON u.id = gb.user_id
      ${servedTierLateralSql()}
      WHERE gb.created_at >= ${windowStart}
        AND gb.created_at < ${normalizedWindowEnd}
      GROUP BY gb.user_id, u.name, u.email
      ORDER BY COALESCE(SUM(${servedCostOreSql()}), 0) DESC
    `),
    db.execute(sql`
      SELECT
        COALESCE(
          SUM(
            CASE
              WHEN call ->> 'provider' = 'openai'
                THEN ROUND(COALESCE(NULLIF(call ->> 'costUsd', '')::numeric, 0) * 1000000)
              ELSE 0
            END
          ),
          0
        )::bigint AS "openAiProviderCostMicroUsd"
      FROM generation_billings gb
      CROSS JOIN LATERAL jsonb_array_elements(
        COALESCE(gb.price_breakdown -> 'calls', '[]'::jsonb)
      ) AS call
      WHERE gb.created_at >= ${windowStart}
        AND gb.created_at < ${normalizedWindowEnd}
    `),
  ]);
  const rows = (
    (
      result as unknown as {
        rows?: Array<
          Omit<AdminGenerationBillingRow, "servedTier"> & {
            firstUserPrompt?: string | null;
            servedTierPricedCalls?: unknown;
            servedTierUncertainCalls?: unknown;
            servedTierDeltaMicroUsd?: unknown;
          }
        >;
      }
    ).rows ?? []
  ).map((row): AdminGenerationBillingRow => {
    const { firstUserPrompt, servedTierPricedCalls, servedTierUncertainCalls, servedTierDeltaMicroUsd, ...rest } = row;
    return {
      ...rest,
      servedTier: readServedTierCost({
        providerCostMicroUsd: Number(rest.providerCostMicroUsd),
        usdToSekOre: Number(rest.usdToSekOre),
        servedTierPricedCalls,
        servedTierUncertainCalls,
        servedTierDeltaMicroUsd,
      }),
      chatTitle: resolveChatDisplayTitle({
        title: rest.chatTitle,
        projectName: rest.projectName,
        firstUserPrompt,
      }),
      providerCostMicroUsd: Number(rest.providerCostMicroUsd),
      providerCostOre: Number(rest.providerCostOre),
      markupBasisPoints: Number(rest.markupBasisPoints),
      billableOre: Number(rest.billableOre),
      usdToSekOre: Number(rest.usdToSekOre),
      sekPerCreditOre: Number(rest.sekPerCreditOre),
      creditsCharged: Number(rest.creditsCharged),
      writtenOffCredits: readWrittenOffCredits(rest.priceBreakdown),
      llmCalls: Number(rest.llmCalls),
      inputTokens: Number(rest.inputTokens),
      cachedInputTokens: Number(rest.cachedInputTokens),
      cacheWriteTokens: Number(rest.cacheWriteTokens),
      outputTokens: Number(rest.outputTokens),
      reasoningTokens: Number(rest.reasoningTokens),
    };
  });

  type SummaryRow = {
    generations: number;
    providerCostOre: number;
    billableOre: number;
    creditsCharged: number;
    writtenOffCredits: number;
    freeGenerations: number;
    llmCalls: number;
  };
  const rawSummary = (summaryResult as unknown as { rows?: SummaryRow[] }).rows?.[0];
  const summary = {
    generations: Number(rawSummary?.generations ?? 0),
    providerCostOre: Number(rawSummary?.providerCostOre ?? 0),
    billableOre: Number(rawSummary?.billableOre ?? 0),
    creditsCharged: Number(rawSummary?.creditsCharged ?? 0),
    writtenOffCredits: Number(rawSummary?.writtenOffCredits ?? 0),
    freeGenerations: Number(rawSummary?.freeGenerations ?? 0),
    llmCalls: Number(rawSummary?.llmCalls ?? 0),
    openAiProviderCostMicroUsd: Number(
      (
        providerResult as unknown as {
          rows?: Array<{ openAiProviderCostMicroUsd: number }>;
        }
      ).rows?.[0]?.openAiProviderCostMicroUsd ?? 0,
    ),
  };
  type UserSummaryRow = {
    userId: string | null;
    name: string;
    email: string | null;
    generations: number;
    providerCostOre: number;
    billableOre: number;
    creditsCharged: number;
    freeGenerations: number;
  };
  const usersSummary = ((usersResult as unknown as { rows?: UserSummaryRow[] }).rows ?? []).map(
    (row) => mapGenerationBillingUserSummary(row),
  );

  return {
    settings,
    days: safeDays,
    windowStart: windowStart.toISOString(),
    windowEnd: normalizedWindowEnd.toISOString(),
    summary,
    users: usersSummary,
    generations: rows,
  };
}
