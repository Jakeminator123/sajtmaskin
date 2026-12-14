import { createHash } from "node:crypto";

import { and, eq, gte, ne, or, sql, type SQL } from "drizzle-orm";
import { nanoid } from "nanoid";
import priceTable from "@/../config/ai_models/pricing.json";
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
import type { GateToolingStopCause } from "@/lib/gen/verify/gate-code-refusal";
import {
  appProjects,
  deployments,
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
import {
  QUALITY_GATE_OPEN_REPAIR_FIELD,
  QUALITY_GATE_ORDER_FIELD,
  QUALITY_GATE_ORDER_FIELDS,
  QUALITY_GATE_RECOVERED_AT_FIELD,
  readQualityGateOpenRepair,
  readQualityGateOrder,
  type QualityGateOpenRepair,
} from "./quality-gate-order";
import {
  admitOurCostRun,
  recordOurCostRun,
  releaseOurCostRun,
  type OurCostGuardRefusal,
} from "./our-cost-guard";
import { reopenUnbilledOrderBuildBlock } from "./unbilled-order-block";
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
   * F07 (N2 on #2230): the stream saved this version as a partial after a
   * stop that was not our fault (Avbryt, a client that left, a cut answer, an
   * unknown error) and failed it. Such a build is charged as before
   * (ägarbeslut 2026-12-12), so the order is closed as `recovered`
   * (quality-gate-order.ts) by the insert, when the marker is written now.
   * SM-196: a conflict (a repair in place of a version with a marker) closes
   * only its own request (the open repair), never the version's order: an
   * order still open keeps its right to a verdict. Ignored with
   * {@link interruptedByOurFault}, whose waiver decides instead.
   */
  recoveredAfterStreamAbort?: boolean;
  /**
   * Set only by a verification owner whose run failed the version for good,
   * with the reason: the post-finalize chain under its lease
   * (`runVersionPostchecks`) and the quality-gate route under its lease. The
   * settlement first records it on the marker ({@link recordQualityGateStop})
   * and then waives the version (D04). Everyone else leaves it out.
   */
  qualityGateVerdict?: QualityGateStopVerdict;
  /**
   * With an `our_fault` verdict, a gate that failed only on our tooling
   * ({@link QualityGateStopCause}): the reason the guard on our cost counts.
   */
  qualityGateStopCause?: QualityGateStopCause;
  /**
   * F07 step 2 (R2): the repair request whose result the verdict is on. When
   * the order itself can no longer be stopped, a paid repair is stopped as
   * its own order instead ({@link recordQualityGateRepairStop}).
   */
  repairRequest?: QualityGateRepairRequest;
};

/** A repair request a verdict may stop on its own (F07 step 2, R2). */
export type QualityGateRepairRequest = {
  /** The request's usage key (`llm_usage.meta.claimKey`). */
  claimKey: string;
  /**
   * The caller ran the request as an ordinary paid repair on this marker (the
   * repair route's credit gate let it in). Without it only a paid booking on
   * a waived version ({@link bookStreamInterruptionRepair}) can be stopped.
   */
  ordinaryPaid?: boolean;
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
 * D04 (beslutsdokument 05, 2026-12-12, preciserat i Jakobs meddelande till
 * samordnaren samma dag, punkterna A–D): an order that the mandatory technical
 * quality gate finally stops costs 0 credits and takes none of the account's
 * free versions. Its provider cost stays in `llm_usage` and on the marker as
 * our own cost.
 *
 * Finally stopped: the version's verification owner failed the version row
 * (`verification_state = 'failed'`) and said why (`qualityGateVerdict`):
 *
 * - `rejected`: the gate measured the code and it failed (a failed check the
 *   repair could not fix, or blocking verifier findings).
 * - `our_fault`: our own verification broke (a crash after the lane started,
 *   or only tooling/configuration checks failed). Our outage is our cost
 *   (05 §3D), so it is waived the same way, but it never counts toward the
 *   account's build block ({@link getQualityGateBuildBlock}).
 *
 * A gate switched off, unavailable or not configured leaves the row
 * `pending`; an advisory warning promotes it; a newer version supersedes it;
 * a retryable stop leaves it open. None of those is a stop. Only an order the
 * gate never approved can be stopped: once a promotion approved it, it is
 * delivered (quality-gate-order.ts, fynd F1 on #2210). The verdict is
 * recorded once on the marker ({@link recordQualityGateStop}) and the waiver
 * never lapses: a later approval, automatic or manual acceptance of a free
 * repair, charges nothing back and takes back no free version (point C).
 * There is no cap on waivers and no age limit on the marker (point B); the
 * protection against repeated cost is the build block instead.
 */
export const QUALITY_GATE_REJECTED_UNBILLED_STATUS = "quality_gate_rejected_unbilled";

/** Status of a version our own verification fault finally stopped (D04, `our_fault`). */
export const VERIFICATION_FAILED_UNBILLED_STATUS = "verification_failed_unbilled";

/** Why the quality gate finally stopped a version (D04). */
export type QualityGateStopVerdict = "rejected" | "our_fault";

/**
 * An `our_fault` stop of a gate that failed only on our tooling, which the
 * customer's code can bring about: every gate check is a tooling run on the
 * customer's own files (`GateToolingStopCause`: an install on our tooling, or
 * any other tooling failure such as a full disk or a missing tool). The
 * owner's decision 2026-12-14 (PR E, replacing F2 on #2254): like every
 * `our_fault` stop it costs 0, counts in none of the customer's caps, and
 * counts in the internal guard on runs at our cost (`our-cost-guard.ts`),
 * with this cause as the journal's reason (B1b on #2290).
 */
export type QualityGateStopCause = GateToolingStopCause;

/** `price_breakdown` key: the recorded verdict, written once. */
const QUALITY_GATE_STOP_FIELD = "qualityGateStop";
/** `price_breakdown` key: when the verdict was recorded (ISO 8601, UTC). */
const QUALITY_GATE_STOPPED_AT_FIELD = "qualityGateStoppedAt";
/** `price_breakdown` keys: an admin reopened the build block; the stop no longer counts toward it. */
const QUALITY_GATE_BLOCK_RELEASED_AT_FIELD = "qualityGateBlockReleasedAt";
const QUALITY_GATE_BLOCK_RELEASED_BY_FIELD = "qualityGateBlockReleasedBy";
const QUALITY_GATE_STOP_FIELDS = [
  QUALITY_GATE_STOP_FIELD,
  QUALITY_GATE_STOPPED_AT_FIELD,
  QUALITY_GATE_BLOCK_RELEASED_AT_FIELD,
  QUALITY_GATE_BLOCK_RELEASED_BY_FIELD,
] as const;

/**
 * Point B: after this many counted `rejected` stops per account within
 * {@link QUALITY_GATE_BUILD_BLOCK_WINDOW_MS}, new build starts stop before any
 * model call. Counted are stopped build orders and stopped paid repairs the
 * customer explicitly accepted (`acceptPaid`), never an autofix the client or
 * Alina started on its own nor an ordinary repair (the coordinator's decision
 * on fynd F1 and F5, #2231, its reading of points B and C). The block refuses
 * new build starts, the Deep Brief and an explicitly paid new repair; never a
 * refund, a free repair, a repair of an open order, a post-build repair the
 * server verified or the repair route's ordinary repair. An autofix the
 * client's meta alone calls one, on a version whose order is closed, is a
 * build start (fynd F3 on #2210).
 */
export const QUALITY_GATE_BUILD_BLOCK_REJECTIONS = 3;

/** The block's rolling window: 24 hours. */
export const QUALITY_GATE_BUILD_BLOCK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** `code` of the refusal a blocked build start gets. */
export const QUALITY_GATE_BUILD_BLOCK_CODE = "quality_gate_build_block";

/**
 * The customer's explanation of the block, with the time it lifts, true in
 * either state (fynd F4 on #2231): while a counted stopped version still has
 * a free repair it says so; otherwise, and always for a refused paid repair,
 * it says that new builds and paid repairs wait until then.
 */
export function qualityGateBuildBlockMessage(reopensAt: Date, options: { freeRepairsLeft?: boolean } = {}): string {
  const time = formatQualityGateReopenTime(reopensAt);
  const intro =
    "Tre av dina beställningar har stoppats av den tekniska kvalitetskontrollen det senaste dygnet. " +
    "De kostade inga credits. ";
  return options.freeRepairsLeft
    ? intro +
        `Nya byggen kan startas igen ${time}; kontakta oss om du behöver bygga tidigare. ` +
        "Stoppade versioner som har kostnadsfria reparationer kvar kan fortfarande repareras."
    : intro + `Nya byggen och betalda reparationer är pausade till ${time}; kontakta oss om du behöver bygga tidigare.`;
}

function formatQualityGateReopenTime(reopensAt: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Europe/Stockholm",
  }).format(reopensAt);
}

/**
 * SM-200, F07 step 3 (the coordinator's decision 2026-12-13 under the owner's
 * policy B, «interna kostnads-/omförsöksskydd behålls»; not the owner's
 * words): an internal cap per version. Once this many repairs of one version
 * were stopped as `rejected` at cost 0 ({@link QualityGateRepairStop}) within
 * {@link QUALITY_GATE_BUILD_BLOCK_WINDOW_MS}, a new model-running repair of
 * that version is refused before any model call: the repair route's ordinary
 * and paid repair and the stream's autofix, with or without the customer's
 * yes to pay. It never locks the account and never counts toward the
 * account's build block; `our_fault` never counts (our fault must not use up
 * the customer's rights). The two shared free repairs of a waived version
 * are never refused, and once used they are no exemption from it. The
 * customer can still change the site and start a new build. The cap lifts
 * when the window passes or an admin reopens the account
 * ({@link reopenQualityGateBuildBlock}).
 */
export const QUALITY_GATE_VERSION_REPAIR_CAP = 3;

/** `code` of the refusal a repair of a capped version gets. */
export const QUALITY_GATE_VERSION_REPAIR_CAP_CODE = "quality_gate_version_repair_cap";

/** The customer's explanation of the per-version repair cap, with the time it lifts. */
export function qualityGateVersionRepairCapMessage(reopensAt: Date): string {
  return (
    "Den här versionen har reparerats tre gånger det senaste dygnet utan att klara den tekniska kvalitetskontrollen. " +
    "Reparationerna kostade inga credits. " +
    `Nya reparationer av versionen kan startas igen ${formatQualityGateReopenTime(reopensAt)}; ` +
    "du kan ändra själv eller kontakta oss."
  );
}

function readPriceBreakdownRecord(priceBreakdown: unknown): Record<string, unknown> | null {
  return priceBreakdown && typeof priceBreakdown === "object" && !Array.isArray(priceBreakdown)
    ? (priceBreakdown as Record<string, unknown>)
    : null;
}

/** The verdict recorded on the marker, or null when the version was never finally stopped. */
export function readQualityGateStop(priceBreakdown: unknown): QualityGateStopVerdict | null {
  const value = readPriceBreakdownRecord(priceBreakdown)?.[QUALITY_GATE_STOP_FIELD];
  return value === "rejected" || value === "our_fault" ? value : null;
}

/**
 * F07 step 2 (R2): `price_breakdown` key, the paid repair requests on this
 * version that were finally stopped after the order itself could no longer
 * be (an approved, edited, recovered or already stopped order). A paid repair
 * is its own order (point C), so one that delivered nothing costs 0 (point
 * A): the settlement leaves its usage out of the customer's charge, and a
 * `rejected` one the customer explicitly accepted to pay (`acceptedPaid`)
 * counts toward the build block (point B; fynd F1 on #2231).
 */
const QUALITY_GATE_REPAIR_STOPS_FIELD = "qualityGateRepairStops";
/** `price_breakdown` key: an admin reopened the build block; the repair stops before it no longer count. */
const QUALITY_GATE_REPAIR_STOPS_RELEASED_AT_FIELD = "qualityGateRepairStopsReleasedAt";
const QUALITY_GATE_REPAIR_STOP_FIELDS = [
  QUALITY_GATE_REPAIR_STOPS_FIELD,
  QUALITY_GATE_REPAIR_STOPS_RELEASED_AT_FIELD,
] as const;

/**
 * F07 step 2 (R2): `price_breakdown` key, the ordinary autofix requests that
 * ran on this version in place, by request claim key
 * ({@link noteOrdinaryRepairRequest}). Such a request is charged on its usage
 * by the version's own settlement, so it is a paid repair the verdict on its
 * result can stop as its own order.
 */
const QUALITY_GATE_REPAIR_REQUESTS_FIELD = "qualityGateRepairRequests";

/** The ordinary autofix requests noted on the marker (F07 step 2, R2). */
export function readQualityGateRepairRequests(priceBreakdown: unknown): string[] {
  return normalizeGenerationBillingClaimKeys(readPriceBreakdownRecord(priceBreakdown)?.[QUALITY_GATE_REPAIR_REQUESTS_FIELD]);
}

/**
 * SM-231 (PR E): `price_breakdown` key, the repairs in place the customer
 * stopped on a charged marker, by request claim key (written by the
 * conflict in {@link establishGenerationBilling}). The owner's decision
 * 2026-12-12: the customer's own stop is charged. So when a later verdict
 * stops the version's order and waives the version, such a request is
 * charged on its own usage, like a paid repair past the free ones.
 */
const QUALITY_GATE_CUSTOMER_STOPPED_REPAIRS_FIELD = "qualityGateCustomerStoppedRepairs";

/** The repairs in place the customer stopped on the marker (SM-231). */
export function readQualityGateCustomerStoppedRepairs(priceBreakdown: unknown): string[] {
  return normalizeGenerationBillingClaimKeys(
    readPriceBreakdownRecord(priceBreakdown)?.[QUALITY_GATE_CUSTOMER_STOPPED_REPAIRS_FIELD],
  );
}

/** One stopped paid repair request (F07 step 2, R2). */
export type QualityGateRepairStop = {
  claimKey: string;
  verdict: QualityGateStopVerdict;
  /** ISO 8601, UTC. */
  stoppedAt: string;
  /**
   * A paid booking the customer explicitly accepted (`acceptPaid`, past the
   * free repairs of a waived version). Only such a stop counts toward the
   * build block (the coordinator's reading of points B and C, fynd F1 on
   * #2231); an ordinary autofix or repair the client or Alina started never does.
   */
  acceptedPaid?: true;
};

/** The paid repair requests stopped on the marker; malformed entries are skipped. */
export function readQualityGateRepairStops(priceBreakdown: unknown): QualityGateRepairStop[] {
  const value = readPriceBreakdownRecord(priceBreakdown)?.[QUALITY_GATE_REPAIR_STOPS_FIELD];
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): QualityGateRepairStop[] => {
    const stop = readPriceBreakdownRecord(entry);
    const claimKey = typeof stop?.claimKey === "string" ? stop.claimKey.trim() : "";
    const verdict = stop?.verdict;
    const stoppedAt = stop?.stoppedAt;
    return claimKey && (verdict === "rejected" || verdict === "our_fault") && typeof stoppedAt === "string"
      ? [{ claimKey, verdict, stoppedAt, ...(stop?.acceptedPaid === true && { acceptedPaid: true as const }) }]
      : [];
  });
}

/**
 * The order's quality-gate keys (quality-gate-order.ts), the recorded
 * stop's keys, the noted autofix requests, the stopped repair requests and
 * the open repair (SM-198), carried through every settlement's rewrite of
 * `price_breakdown`.
 */
function carryQualityGateFields(priceBreakdown: unknown): Record<string, unknown> {
  const record = readPriceBreakdownRecord(priceBreakdown);
  if (!record) return {};
  const fields = [
    ...(readQualityGateOrder(record) ? QUALITY_GATE_ORDER_FIELDS : []),
    ...(readQualityGateStop(record) ? QUALITY_GATE_STOP_FIELDS : []),
    ...(readQualityGateRepairRequests(record).length > 0 ? [QUALITY_GATE_REPAIR_REQUESTS_FIELD] : []),
    ...(readQualityGateCustomerStoppedRepairs(record).length > 0 ? [QUALITY_GATE_CUSTOMER_STOPPED_REPAIRS_FIELD] : []),
    ...(readQualityGateRepairStops(record).length > 0 ? QUALITY_GATE_REPAIR_STOP_FIELDS : []),
    ...(readQualityGateOpenRepair(record) ? [QUALITY_GATE_OPEN_REPAIR_FIELD] : []),
  ];
  return Object.fromEntries(fields.filter((field) => record[field] !== undefined).map((field) => [field, record[field]]));
}

/**
 * A version the customer is not charged for: cut short by our fault or
 * finally stopped by the quality gate. Both share the same two free repairs
 * ({@link bookStreamInterruptionRepair}); a new verdict on the same version
 * never opens new ones.
 */
function isWaivedVersionMarker(priceBreakdown: unknown): boolean {
  return readStreamInterruptionWaived(priceBreakdown) || readQualityGateStop(priceBreakdown) !== null;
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
  // D04: an ordinary build order opens its quality-gate verdict here
  // (quality-gate-order.ts). Insert-only like the waiver: a conflict (retry,
  // a repair in place) never reopens an approved or stopped order.
  const qualityGateOrderOpen = !campaignEntitlementId && !streamInterruptionWaived && !input.usageStartsAtNow;
  // F07 (N2 on #2230): a stream stop that was not our fault closes a new
  // order at the source (the insert below), so no later verdict on any route
  // gives the charge back.
  const recoveredByCustomerStop = input.recoveredAfterStreamAbort === true && input.interruptedByOurFault !== true;
  const now = new Date();
  const recoveredAt = now.toISOString();
  const breakdown = generationBillings.price_breakdown;
  const openRepairField = sql.raw(`'${QUALITY_GATE_OPEN_REPAIR_FIELD}'`);
  const openRepairClaimKey = input.claimKey?.trim() || null;
  // A conflict is a repair in place (or a retry of the same commit): the
  // stream's result is now on the version. SM-198: its request becomes the
  // open repair a verdict without a paid request of its own stops; a free or
  // unpaid request there stops nothing, and it replaces the request whose
  // result it overwrote. Markerless post-processing (the repair route) marks
  // its own under the lease, so it never opens one here.
  const customerStoppedField = sql.raw(`'${QUALITY_GATE_CUSTOMER_STOPPED_REPAIRS_FIELD}'`);
  const conflictBreakdown: SQL | null = recoveredByCustomerStop
    // SM-196: the customer stopped a repair in place. That stop is charged
    // as before, so no verdict gives the request back: its open repair is
    // closed. The version's order is left as it is: one still open keeps its
    // right to a verdict (a repair of an open order belongs to that order),
    // and an approved, stopped, edited, campaign or keyless marker keeps its
    // order too. Only the insert writes `recovered`.
    // SM-231 (PR E): the version now carries the stopped repair's code, so a
    // later verdict that stops the order must not give that repair's own cost
    // back. The request is noted, once, so the waived settlement charges it
    // ({@link readQualityGateCustomerStoppedRepairs}); only on a marker that is
    // charged now (no free version, campaign, waiver or stop), so the note never
    // charges what was free before the verdict.
    ? openRepairClaimKey
      ? sql`CASE WHEN ${generationBillings.free_generation_applied} IS NOT TRUE
          AND ${generationBillings.campaign_entitlement_id} IS NULL
          AND (${breakdown} ->> ${sql.raw(`'${STREAM_INTERRUPTION_WAIVED_FIELD}'`)}) IS DISTINCT FROM 'true'
          AND (${breakdown} -> ${sql.raw(`'${QUALITY_GATE_STOP_FIELD}'`)}) IS NULL
          AND NOT (COALESCE(${breakdown} -> ${customerStoppedField}, '[]'::jsonb) @> jsonb_build_array(${openRepairClaimKey}::text))
        THEN (COALESCE(${breakdown}, '{}'::jsonb) - ${openRepairField}) || jsonb_build_object(
          ${customerStoppedField},
          COALESCE(${breakdown} -> ${customerStoppedField}, '[]'::jsonb) || jsonb_build_array(${openRepairClaimKey}::text)
        )
        ELSE ${breakdown} - ${openRepairField} END`
      : sql`${breakdown} - ${openRepairField}`
    : openRepairClaimKey && !input.usageStartsAtNow
      ? sql`COALESCE(${breakdown}, '{}'::jsonb) || jsonb_build_object(
          ${openRepairField}, jsonb_build_object('claimKey', ${openRepairClaimKey}::text)
        )`
      : null;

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
      ...(qualityGateOrderOpen && {
        price_breakdown: recoveredByCustomerStop
          ? { [QUALITY_GATE_ORDER_FIELD]: "recovered", [QUALITY_GATE_RECOVERED_AT_FIELD]: recoveredAt }
          : { [QUALITY_GATE_ORDER_FIELD]: "open" },
      }),
    })
    .onConflictDoUpdate({
      target: generationBillings.version_id,
      set: {
        ...(conflictBreakdown && { price_breakdown: conflictBreakdown }),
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
      usageStartedAt: generationBillings.usage_started_at,
    })
    .from(generationBillings)
    .where(eq(generationBillings.version_id, versionId))
    .for("update");
}

/**
 * Books a repair request on a version waived after our fault (ägarbeslut
 * 2026-12-12), or finally stopped by the quality gate (D04: the same two
 * shared free repairs per version, 05 §3D), whatever started the repair. One call under the marker's row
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
 *   marker free for another reason (the campaign, or the account's free
 *   versions on a version the gate did not stop: a stop gives that slot
 *   back). Those keep their rules and have no cap.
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
    const qualityGateStopped = readQualityGateStop(marker.priceBreakdown) !== null;
    if (isFreeForRepairBesidesWaiver({ ...marker, quickVerificationAttempt, qualityGateStopped })) return "not_waived";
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
 * marker; usage it may have is then waived like other late usage, for good:
 * the waiver never lapses (D04, point C), so a free booking given back after
 * a crash stays free.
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

/**
 * F07 step 2 (R2): notes an ordinary autofix request on the version it
 * overwrites in place, under the marker's row lock, before any model work.
 * The version's own settlement charges the request's usage, so a verdict on
 * its result can stop it as its own paid order
 * ({@link recordQualityGateRepairStop}) when the version's order itself can
 * no longer be stopped. Written only on an ordinary marker of the chat: a
 * waived version books its repairs with {@link bookStreamInterruptionRepair},
 * and a campaign or quick-builder slot keeps its own rules. Whether there was
 * anything to give back is decided at the stop. Never creates a marker and
 * never changes the claim keys, the usage boundary or the status. True when
 * the marker carries the request.
 */
export async function noteOrdinaryRepairRequest(input: {
  versionId: string;
  chatId: string;
  claimKey?: string | null;
}): Promise<boolean> {
  assertDbConfigured();
  const claimKey = input.claimKey?.trim();
  if (!claimKey) return false;
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker || marker.chatId !== input.chatId) return false;
    if (isWaivedVersionMarker(marker.priceBreakdown)) return false;
    if (marker.campaignEntitlementId || marker.campaignPhase || readQuickBuilderBillingEntitlementId(marker)) return false;
    const requests = readQualityGateRepairRequests(marker.priceBreakdown);
    if (requests.includes(claimKey)) return true;
    await tx
      .update(generationBillings)
      .set({
        price_breakdown: {
          ...readPriceBreakdownRecord(marker.priceBreakdown),
          [QUALITY_GATE_REPAIR_REQUESTS_FIELD]: [...requests, claimKey],
        },
        updated_at: new Date(),
      })
      .where(eq(generationBillings.id, marker.id));
    return true;
  });
}

/**
 * Whether the version's own build order is still open (it waits for the
 * quality gate's verdict), so a repair of it belongs to the original order:
 * the build block never refuses it (the coordinator's decision on fynd F5,
 * #2231). Read without a lock, only for that exemption.
 */
export async function isQualityGateOrderOpen(input: { versionId: string; chatId: string }): Promise<boolean> {
  assertDbConfigured();
  const rows = await db
    .select({ chatId: generationBillings.chat_id, priceBreakdown: generationBillings.price_breakdown })
    .from(generationBillings)
    .where(eq(generationBillings.version_id, input.versionId))
    .limit(1);
  const row = rows[0];
  return Boolean(row && row.chatId === input.chatId && readQualityGateOrder(row.priceBreakdown) === "open");
}

/** A version with a ready deployment is published: the gate did not stop its delivery. */
async function isVersionPublished(executor: Pick<typeof db, "select">, versionId: string): Promise<boolean> {
  const rows = await executor
    .select({ id: deployments.id })
    .from(deployments)
    .where(and(eq(deployments.versionId, versionId), eq(deployments.status, "ready")))
    .limit(1);
  return rows.length > 0;
}

/**
 * D04: records the verification owner's verdict on the version's marker,
 * under the marker's row lock, before any settlement runs. The verdict is
 * then durable: the marker is `pending`, so if the settlement that follows
 * fails, the next settlement of the version (late usage, a repair, the
 * admin reconciliation) gives the refund, exactly once, since every
 * settlement recomputes the charge from the marker under the same lock.
 *
 * Written once per version and never removed. Only an order that is still
 * open can be stopped (quality-gate-order.ts): an order a promotion once
 * approved is delivered, so a later rejection, after the customer's own
 * change or an in-place autofix, is refused (fynd F1 on #2210), and so is a
 * marker written before the order key existed. The approval is written
 * under this same row lock, so the first of the two to lock wins. Refused
 * (false) also when the marker belongs to another chat, carries the stream
 * waiver (that version is already free and its repairs already counted), is
 * a campaign or quick-builder slot (their own rules), or was created for
 * post-processing of a version without a marker (`usage_started_at`: no
 * build order). Refused also unless the version row is `failed` now and the
 * version was never published: a published version's delivery was not
 * stopped (the agent's choice, granskningsfynd 6 on #2210).
 */
export async function recordQualityGateStop(input: {
  chatId: string;
  versionId: string;
  verdict: QualityGateStopVerdict;
}): Promise<boolean> {
  assertDbConfigured();
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker || marker.chatId !== input.chatId) return false;
    if (readQualityGateOrder(marker.priceBreakdown) !== "open") return false;
    if (readQualityGateStop(marker.priceBreakdown) || readStreamInterruptionWaived(marker.priceBreakdown)) return false;
    if (marker.campaignEntitlementId || marker.campaignPhase || readQuickBuilderBillingEntitlementId(marker)) return false;
    if (marker.usageStartedAt) return false;
    if ((await readVersionGateState(tx, input)) !== "failed") return false;
    if (await isVersionPublished(tx, input.versionId)) return false;
    const now = new Date();
    // SM-198: the stopped order waives the version, its repairs included, so
    // no repair stays open on it.
    const { [QUALITY_GATE_OPEN_REPAIR_FIELD]: _closedRepair, ...priceBreakdown } =
      readPriceBreakdownRecord(marker.priceBreakdown) ?? {};
    await tx
      .update(generationBillings)
      .set({
        status: "pending",
        price_breakdown: {
          ...priceBreakdown,
          [QUALITY_GATE_ORDER_FIELD]: "stopped",
          [QUALITY_GATE_STOP_FIELD]: input.verdict,
          [QUALITY_GATE_STOPPED_AT_FIELD]: now.toISOString(),
        },
        updated_at: now,
      })
      .where(eq(generationBillings.id, marker.id));
    return true;
  });
}

/**
 * F07 step 2 (R2): stops one paid repair request as its own order, under the
 * marker's row lock, for a verdict the order itself can no longer take
 * ({@link recordQualityGateStop} refused it). The settlement then leaves the
 * request's usage out of the charge (points A and C), exactly once: the stop
 * is written once per request and every settlement recomputes the charge
 * from the marker under the same lock. The marker is `pending` afterwards,
 * so the catch-up gives the refund if the settlement that follows fails.
 *
 * Only a paid request is stopped: a paid booking past the free repairs of a
 * waived version, or an ordinary repair on a marker that is not free, which
 * either the caller vouches for (`ordinaryPaid`, the key is on the marker) or
 * the autofix stream noted ({@link noteOrdinaryRepairRequest}). A free repair
 * costs nothing and is part of its version's order. Refused (false) also when the
 * marker belongs to another chat, is a campaign or quick-builder slot, the
 * request was stopped before, or the version row is not `failed` now.
 */
export async function recordQualityGateRepairStop(input: {
  chatId: string;
  versionId: string;
  verdict: QualityGateStopVerdict;
  repairRequest: QualityGateRepairRequest;
}): Promise<boolean> {
  return writeQualityGateRepairStop(input, { requireFailedVersion: true });
}

/**
 * SM-180 (F07 step 2): an ordinary autofix in place that our provider or
 * infrastructure cut short is our cost. The version already had a marker, so
 * no waiver was written; the request the stream noted
 * ({@link noteOrdinaryRepairRequest}) is stopped on its own as `our_fault`
 * instead, whatever the version row says, so its usage leaves the charge and
 * the rest of the version is charged as before. `our_fault` never counts
 * toward the build block. Never throws: a failure of every attempt is logged
 * and the request is charged as before.
 */
export async function recordOurFaultRepairInterruption(input: {
  chatId: string;
  versionId: string;
  claimKey: string;
  /** As for {@link recordQualityGateRepairStop}: a route vouches the request ran as an ordinary paid repair. */
  ordinaryPaid?: true;
}): Promise<boolean> {
  const stop = { chatId: input.chatId, versionId: input.versionId, verdict: "our_fault" as const,
    repairRequest: { claimKey: input.claimKey, ...(input.ordinaryPaid && { ordinaryPaid: true as const }) } };
  try {
    return await withQualityGateStopRetries(() => writeQualityGateRepairStop(stop, { requireFailedVersion: false }));
  } catch (error) {
    console.error("[generation-billing] Interrupted repair could not be waived:", {
      versionId: input.versionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * A repair a route ran (the repair route, a deploy repair) that our fault
 * ended is our cost (SM-180's rule for a route's own request): its time
 * budget ran out or it lost its lease and the row went back to `pending`, the
 * fixer's provider failed, or the deploy repair could not show a code error
 * before its fixer ran (samordnarens beslut 2026-12-14). A paid request is
 * stopped as `our_fault` on its own, whatever the version row says, and the
 * version is settled now, so its usage leaves the customer's charge at once;
 * a free one has nothing to give back. Never throws.
 */
export async function settleRepairInterruptedByOurFault(input: {
  chatId: string;
  versionId: string;
  repairRequest: QualityGateRepairRequest;
  /** Which path ended the repair, for the log line. */
  source: string;
}): Promise<boolean> {
  const stopped = await recordOurFaultRepairInterruption({
    chatId: input.chatId,
    versionId: input.versionId,
    claimKey: input.repairRequest.claimKey,
    ...(input.repairRequest.ordinaryPaid && { ordinaryPaid: true as const }),
  });
  if (!stopped) return false;
  try {
    await settleExistingGenerationBillingIfPresent({ chatId: input.chatId, versionId: input.versionId });
  } catch (error) {
    // The stop is on the marker (`pending`): the next settlement or the
    // catch-up at the account's next build start gives the refund.
    console.error("[generation-billing] Interrupted repair could not be settled:", {
      versionId: input.versionId,
      source: input.source,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return true;
}

/**
 * PR E (the owner's decision 2026-12-14): a run at our cost on a chat, for the
 * internal guard (`our-cost-guard.ts`). The account is the chat's, as for the
 * settlement; a test account is never counted or refused. `runKey` is the
 * run's own key: a repair request's claim key, or `order-stop:<versionId>` for
 * a stop of the version's order (one per version).
 */
type OurCostChatRun = {
  chatId: string;
  versionId: string;
  runKey: string;
  reason: string;
  userId?: string | null;
  isTest?: boolean;
};

async function ourCostOwner(input: OurCostChatRun): Promise<string | null> {
  const owner = await resolveBillingOwner(input.chatId, input.userId);
  return !owner || (input.isTest ?? isTestUser(owner)) ? null : owner.id;
}

/** The run key of a stop of the version's order, shared by the chain's check and the settlement's record. */
export function ourCostOrderStopKey(versionId: string): string {
  return `order-stop:${versionId}`;
}

/** Counts a run that ended at our cost. Never throws: the guard misses a run it could not write. */
export async function recordOurCostRunForChat(input: OurCostChatRun): Promise<void> {
  try {
    const userId = await ourCostOwner(input);
    if (userId) await recordOurCostRun({ ...input, userId });
  } catch (error) {
    console.error("[generation-billing] Could not count a run at our cost; the guard misses it:", {
      versionId: input.versionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Admits a fixer run that will be at our cost (`admitOurCostRun`), counted at
 * once with `reserve`. Returns the refusal when a limit holds; null otherwise
 * and on any error (fail-open).
 */
export async function admitOurCostRunForChat(
  input: OurCostChatRun & { reserve: boolean },
): Promise<OurCostGuardRefusal | null> {
  try {
    const userId = await ourCostOwner(input);
    return userId ? await admitOurCostRun({ ...input, userId }) : null;
  } catch (error) {
    console.error("[generation-billing] Guard on our cost unavailable; the run goes ahead:", {
      versionId: input.versionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Gives back a reserved run that did not end at our cost. Never throws. */
export async function releaseOurCostRunForChat(input: Omit<OurCostChatRun, "versionId" | "reason">): Promise<void> {
  try {
    const owner = await resolveBillingOwner(input.chatId, input.userId);
    if (owner) await releaseOurCostRun({ userId: owner.id, runKey: input.runKey });
  } catch (error) {
    console.error("[generation-billing] Could not give back a reserved run at our cost:", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** SM-198: stop the marker's open repair (read under its lock) instead of a named request. */
const OPEN_REPAIR = "open_repair" as const;

async function writeQualityGateRepairStop(
  input: {
    chatId: string;
    versionId: string;
    verdict: QualityGateStopVerdict;
    repairRequest: QualityGateRepairRequest | typeof OPEN_REPAIR;
  },
  options: { requireFailedVersion: boolean },
): Promise<boolean> {
  assertDbConfigured();
  if (input.repairRequest !== OPEN_REPAIR && !input.repairRequest.claimKey.trim()) return false;
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker || marker.chatId !== input.chatId) return false;
    if (marker.campaignEntitlementId || marker.campaignPhase || readQuickBuilderBillingEntitlementId(marker)) return false;
    const openRepair = readQualityGateOpenRepair(marker.priceBreakdown);
    const repairRequest = input.repairRequest === OPEN_REPAIR ? openRepair : input.repairRequest;
    const claimKey = repairRequest?.claimKey.trim();
    if (!repairRequest || !claimKey) return false;
    const stops = readQualityGateRepairStops(marker.priceBreakdown);
    if (stops.some((stop) => stop.claimKey === claimKey)) return false;
    // A paid booking on a waived version exists only after the customer's
    // explicit yes (`acceptPaid`): the one kind of repair the block counts.
    const acceptedPaid = isWaivedVersionMarker(marker.priceBreakdown);
    const paid = acceptedPaid
      ? readStreamInterruptionRepairs(marker.priceBreakdown).paid.includes(claimKey)
      : !marker.freeGenerationApplied &&
        !marker.campaignFreeApplied &&
        ((repairRequest.ordinaryPaid === true &&
          normalizeGenerationBillingClaimKeys(marker.claimKeys).includes(claimKey)) ||
          readQualityGateRepairRequests(marker.priceBreakdown).includes(claimKey));
    if (!paid) return false;
    if (options.requireFailedVersion && (await readVersionGateState(tx, input)) !== "failed") return false;
    const now = new Date();
    // SM-198: the stopped request is no longer open.
    const { [QUALITY_GATE_OPEN_REPAIR_FIELD]: _openRepair, ...withoutOpenRepair } =
      readPriceBreakdownRecord(marker.priceBreakdown) ?? {};
    await tx
      .update(generationBillings)
      .set({
        status: "pending",
        price_breakdown: {
          ...(openRepair?.claimKey === claimKey ? withoutOpenRepair : readPriceBreakdownRecord(marker.priceBreakdown)),
          [QUALITY_GATE_REPAIR_STOPS_FIELD]: [
            ...stops,
            { claimKey, verdict: input.verdict, stoppedAt: now.toISOString(), ...(acceptedPaid && { acceptedPaid: true }) },
          ],
        },
        updated_at: now,
      })
      .where(eq(generationBillings.id, marker.id));
    return true;
  });
}

/**
 * The verdict on the order, or, when the order can no longer take one, on the
 * paid repair request the verdict is about: the one the caller names, else
 * the version's open repair (SM-198). A verdict from outside the request
 * (the watchdog, `/quality-gate`, a chain resumed under a new key, a deploy
 * repair that aborts a hung row) names none, or names a key that was never a
 * paid repair of the version, so the request whose result is on the version
 * is stopped instead, with the same checks. True when one was stopped now.
 */
async function recordOrderOrRepairStop(input: {
  chatId: string;
  versionId: string;
  verdict: QualityGateStopVerdict;
  repairRequest?: QualityGateRepairRequest;
}): Promise<boolean> {
  const { repairRequest, ...order } = input;
  if (await recordQualityGateStop(order)) return true;
  if (repairRequest && (await recordQualityGateRepairStop({ ...order, repairRequest }))) return true;
  return writeQualityGateRepairStop({ ...order, repairRequest: OPEN_REPAIR }, { requireFailedVersion: true });
}

/**
 * SM-198: marks the repair the repair route or a deploy repair now runs
 * under the version's lease as the version's open repair, replacing the
 * request whose result it is about to overwrite. `ordinaryPaid` only when the
 * route's credit gate let it in as an ordinary paid repair (as for
 * {@link recordQualityGateRepairStop}); a free repair is marked without it,
 * so a verdict on its result stops nothing. Never creates a marker; a marker
 * of another chat, a campaign or quick-builder slot is left alone. Returns the
 * open repair it replaced (`previous`, for {@link restoreQualityGateOpenRepair}
 * when the repair wrote nothing), or null when the marker does not carry it.
 */
export async function markQualityGateOpenRepair(input: {
  chatId: string;
  versionId: string;
  repairRequest: QualityGateRepairRequest;
}): Promise<{ previous: QualityGateOpenRepair | null } | null> {
  assertDbConfigured();
  const claimKey = input.repairRequest.claimKey.trim();
  if (!claimKey) return null;
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker || marker.chatId !== input.chatId) return null;
    if (marker.campaignEntitlementId || marker.campaignPhase || readQuickBuilderBillingEntitlementId(marker)) return null;
    const current = readQualityGateOpenRepair(marker.priceBreakdown);
    await tx
      .update(generationBillings)
      .set({
        price_breakdown: {
          ...readPriceBreakdownRecord(marker.priceBreakdown),
          [QUALITY_GATE_OPEN_REPAIR_FIELD]: {
            claimKey,
            ...(input.repairRequest.ordinaryPaid === true && { ordinaryPaid: true }),
          },
        },
        updated_at: new Date(),
      })
      .where(eq(generationBillings.id, marker.id));
    return { previous: current && current.claimKey !== claimKey ? current : null };
  });
}

/**
 * SM-198: a repair the repair route or a deploy repair marked open
 * ({@link markQualityGateOpenRepair}) that wrote nothing to the version gives
 * the place back to the repair it replaced, whose result is still the
 * version's (a paid autofix in place, say), so a later verdict that names no
 * request stops that one again. Under the marker's lock, and only while the
 * place is still this request's: it is the open repair now, or its own stop
 * just closed it. An approval, the customer's edit or a newer repair that
 * took the place since is left alone, and a previous request that was
 * stopped already is not restored. True when the marker was changed.
 */
export async function restoreQualityGateOpenRepair(input: {
  chatId: string;
  versionId: string;
  claimKey: string;
  previous: QualityGateOpenRepair | null;
}): Promise<boolean> {
  assertDbConfigured();
  const claimKey = input.claimKey.trim();
  if (!claimKey) return false;
  return db.transaction(async (tx) => {
    const marker = (await lockMarkerForRepairBooking(tx, input.versionId))[0];
    if (!marker || marker.chatId !== input.chatId) return false;
    const current = readQualityGateOpenRepair(marker.priceBreakdown);
    const stoppedKeys = readQualityGateRepairStops(marker.priceBreakdown).map((stop) => stop.claimKey);
    const stillOurs = current ? current.claimKey === claimKey : stoppedKeys.includes(claimKey);
    if (!stillOurs) return false;
    const previous = input.previous && !stoppedKeys.includes(input.previous.claimKey) ? input.previous : null;
    if (!current && !previous) return false;
    const { [QUALITY_GATE_OPEN_REPAIR_FIELD]: _ours, ...rest } = readPriceBreakdownRecord(marker.priceBreakdown) ?? {};
    await tx
      .update(generationBillings)
      .set({
        price_breakdown: previous ? { ...rest, [QUALITY_GATE_OPEN_REPAIR_FIELD]: previous } : rest,
        updated_at: new Date(),
      })
      .where(eq(generationBillings.id, marker.id));
    return true;
  });
}

const priceBreakdownText = (field: string) =>
  sql`${generationBillings.price_breakdown} ->> ${sql.raw(`'${field}'`)}`;

/**
 * The stops that count toward the account's build block: `rejected`,
 * recorded after `since` (ISO 8601 strings compare in time order) and not
 * reopened by an admin. Our own faults never count (point B).
 */
function countedQualityGateStops(userId: string, since: string) {
  return and(
    eq(generationBillings.user_id, userId),
    sql`${priceBreakdownText(QUALITY_GATE_STOP_FIELD)} = 'rejected'`,
    sql`${priceBreakdownText(QUALITY_GATE_STOPPED_AT_FIELD)} > ${since}`,
    sql`${priceBreakdownText(QUALITY_GATE_BLOCK_RELEASED_AT_FIELD)} IS NULL`,
  );
}

/** The account's markers that carry stopped repair requests (R2); few per account. */
function markersWithRepairStops(userId: string) {
  return and(
    eq(generationBillings.user_id, userId),
    sql`${generationBillings.price_breakdown} -> ${sql.raw(`'${QUALITY_GATE_REPAIR_STOPS_FIELD}'`)} IS NOT NULL`,
  );
}

/**
 * The stopped repair requests on one marker that count toward the build
 * block, by when they were stopped: paid repairs the customer explicitly
 * accepted, `rejected`, after `since` and after the marker's last reopening
 * by an admin. Our own faults never count (point B), and neither does an
 * autofix or ordinary repair without the customer's explicit yes to pay
 * (the coordinator's reading of points B and C, fynd F1 on #2231).
 */
function countedRepairStopTimes(priceBreakdown: unknown, since: string): string[] {
  return rejectedRepairStopTimes(priceBreakdown, since, { acceptedPaidOnly: true });
}

/**
 * The repair requests on one marker stopped as `rejected` after `since` and
 * after the marker's last reopening by an admin, by when they were stopped.
 * The build block counts only those the customer explicitly accepted to pay
 * (`acceptedPaidOnly`); the per-version repair cap counts them all (SM-200).
 */
function rejectedRepairStopTimes(
  priceBreakdown: unknown,
  since: string,
  options: { acceptedPaidOnly: boolean },
): string[] {
  const releasedAt = readPriceBreakdownRecord(priceBreakdown)?.[QUALITY_GATE_REPAIR_STOPS_RELEASED_AT_FIELD];
  return readQualityGateRepairStops(priceBreakdown)
    .filter((stop) => (!options.acceptedPaidOnly || stop.acceptedPaid === true) &&
      stop.verdict === "rejected" && stop.stoppedAt > since &&
      (typeof releasedAt !== "string" || stop.stoppedAt > releasedAt))
    .map((stop) => stop.stoppedAt);
}

export type QualityGateVersionRepairCap =
  | { capped: false }
  | { capped: true; rejections: number; reopensAt: Date };

/**
 * SM-200: whether the version's repair cap holds
 * ({@link QUALITY_GATE_VERSION_REPAIR_CAP}), counted from the repair stops on
 * its marker (`price_breakdown`, no migration). Read without a lock, before
 * any model call: a repair still running has no verdict yet, so no lock could
 * count it, and the stop it may get is written under the marker's own lock.
 * The cap lifts when enough stops leave the window (`reopensAt`) or an admin
 * reopens the account. No marker, no stops: not capped. A marker of another
 * chat is never read (fynd V2 on #2232).
 *
 * SM-202: `restoreGroupVersionIds` are the versions of the same restore group
 * (`readRestoreGroupVersionIds` in `restore-lineage.ts`); their stops count
 * together, so a restore or rollback never resets the cap.
 */
export async function getQualityGateVersionRepairCap(
  input: { versionId: string; chatId: string; restoreGroupVersionIds?: readonly string[] },
  now = new Date(),
): Promise<QualityGateVersionRepairCap> {
  assertDbConfigured();
  const since = new Date(now.getTime() - QUALITY_GATE_BUILD_BLOCK_WINDOW_MS).toISOString();
  const versionIds = [...new Set([input.versionId, ...(input.restoreGroupVersionIds ?? [])])];
  const rows = await db
    .select({ chatId: generationBillings.chat_id, priceBreakdown: generationBillings.price_breakdown })
    .from(generationBillings)
    .where(versionIds.length === 1
      ? eq(generationBillings.version_id, input.versionId)
      : or(...versionIds.map((versionId) => eq(generationBillings.version_id, versionId))))
    .limit(versionIds.length);
  const stops = rows
    .filter((marker) => marker.chatId === input.chatId)
    .flatMap((marker) => rejectedRepairStopTimes(marker.priceBreakdown, since, { acceptedPaidOnly: false }))
    .map((stoppedAt) => Date.parse(stoppedAt))
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  if (stops.length < QUALITY_GATE_VERSION_REPAIR_CAP) return { capped: false };
  // The cap lifts once fewer than the limit remain inside the window.
  const reopensAt = new Date(stops[stops.length - QUALITY_GATE_VERSION_REPAIR_CAP]! + QUALITY_GATE_BUILD_BLOCK_WINDOW_MS);
  return { capped: true, rejections: stops.length, reopensAt };
}

export type QualityGateBuildBlock =
  | { blocked: false }
  | {
      blocked: true;
      rejections: number;
      reopensAt: Date;
      /**
       * A counted stopped build order still has one of its free repairs
       * (fynd F4 on #2231): the refusal then says the stopped versions can be
       * repaired. Absent reads as none left.
       */
      freeRepairsLeft?: boolean;
    };

/**
 * Point B: with {@link QUALITY_GATE_BUILD_BLOCK_REJECTIONS} or more counted
 * stops in the last {@link QUALITY_GATE_BUILD_BLOCK_WINDOW_MS}, a new build
 * start is refused before any model call (`prepareGenerationCredits`). The
 * block lifts when enough of them leave the window (`reopensAt`) or when an
 * admin reopens it ({@link reopenQualityGateBuildBlock}). It never touches a
 * refund: every stopped version stays free, however many there are. A paid
 * repair stopped as its own order counts like an order (F07 step 2, R2).
 */
export async function getQualityGateBuildBlock(userId: string, now = new Date()): Promise<QualityGateBuildBlock> {
  assertDbConfigured();
  const since = new Date(now.getTime() - QUALITY_GATE_BUILD_BLOCK_WINDOW_MS).toISOString();
  const rows = await db
    .select({
      stoppedAt: priceBreakdownText(QUALITY_GATE_STOPPED_AT_FIELD),
      orderBreakdown: generationBillings.price_breakdown,
    })
    .from(generationBillings)
    .where(countedQualityGateStops(userId, since));
  const repairRows = await db
    .select({ id: generationBillings.id, repairStopBreakdown: generationBillings.price_breakdown })
    .from(generationBillings)
    .where(markersWithRepairStops(userId));
  const stops = [
    ...rows.map((row) => String(row.stoppedAt)),
    ...repairRows.flatMap((row) => countedRepairStopTimes(row.repairStopBreakdown, since)),
  ]
    .map((stoppedAt) => Date.parse(stoppedAt))
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  if (stops.length < QUALITY_GATE_BUILD_BLOCK_REJECTIONS) return { blocked: false };
  // The block lifts once fewer than the limit remain inside the window.
  const reopensAt = new Date(stops[stops.length - QUALITY_GATE_BUILD_BLOCK_REJECTIONS]! + QUALITY_GATE_BUILD_BLOCK_WINDOW_MS);
  // A counted paid repair was booked past its version's free repairs, so only
  // a stopped order can still have one.
  const freeRepairsLeft = rows.some((row) =>
    readStreamInterruptionRepairs(row.orderBreakdown).free.length < STREAM_INTERRUPTION_FREE_REPAIRS);
  return { blocked: true, rejections: stops.length, reopensAt, freeRepairsLeft };
}

/**
 * Point B, manual reopening: an admin marks the account's counted stops as
 * reopened (when and by whom, on each marker), so they no longer count. The
 * verdicts and the refunds stay as they are; new stops count again. A marker
 * with stopped repair requests (R2) gets the time of the reopening, and its
 * requests stopped before it no longer count, neither toward the block nor
 * toward the version's repair cap (SM-200), which the reopening lifts too.
 * `released` counts the block's stops only; `versionRepairCapsReleased` the
 * versions whose repair cap held and is lifted now (SM-206), so a reopening
 * that only lifted a cap does not read as nothing.
 */
export async function reopenQualityGateBuildBlock(input: {
  userId: string;
  actorId: string;
}): Promise<QualityGateStopsRelease> {
  assertDbConfigured();
  const now = new Date();
  return db.transaction((tx) => releaseQualityGateStops(tx, input, now));
}

/** What an admin's reopening released (D04 point B, SM-200, SM-206). */
export type QualityGateStopsRelease = {
  /** The stops the account's build block counted. */
  released: number;
  /** The versions whose own repair cap held and is lifted. */
  versionRepairCapsReleased: number;
};

/**
 * The admin's one action (POST `/api/admin/generation-billing`): the
 * quality-gate block and the cap on orders that ended without a version
 * (F07 step 5) reopen in one transaction, so a failure leaves both as they
 * were and a retry starts clean (fynd 7 on #2237).
 */
export async function reopenAccountBuildBlocks(input: {
  userId: string;
  actorId: string;
}): Promise<QualityGateStopsRelease & { unbilledOrdersReleased: number }> {
  assertDbConfigured();
  const now = new Date();
  return db.transaction(async (tx) => {
    const qualityGate = await releaseQualityGateStops(tx, input, now);
    const unbilledOrders = await reopenUnbilledOrderBuildBlock(input, now, tx);
    return {
      released: qualityGate.released,
      versionRepairCapsReleased: qualityGate.versionRepairCapsReleased,
      unbilledOrdersReleased: unbilledOrders.released,
    };
  });
}

async function releaseQualityGateStops(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  input: { userId: string; actorId: string },
  now: Date,
): Promise<QualityGateStopsRelease> {
  const since = new Date(now.getTime() - QUALITY_GATE_BUILD_BLOCK_WINDOW_MS).toISOString();
  const rows = await tx
    .select({
      id: generationBillings.id,
      priceBreakdown: generationBillings.price_breakdown,
      stoppedAt: priceBreakdownText(QUALITY_GATE_STOPPED_AT_FIELD),
    })
    .from(generationBillings)
    .where(countedQualityGateStops(input.userId, since))
    .for("update");
  const repairRows = await tx
    .select({ id: generationBillings.id, repairStopBreakdown: generationBillings.price_breakdown })
    .from(generationBillings)
    .where(markersWithRepairStops(input.userId))
    .for("update");
  // One write per marker: one with both kinds of stops gets both keys.
  const patches = new Map<string, Record<string, unknown>>();
  const patch = (id: string, priceBreakdown: unknown, fields: Record<string, unknown>) =>
    patches.set(id, { ...(patches.get(id) ?? readPriceBreakdownRecord(priceBreakdown)), ...fields });
  for (const row of rows) {
    patch(row.id, row.priceBreakdown, {
      [QUALITY_GATE_BLOCK_RELEASED_AT_FIELD]: now.toISOString(),
      [QUALITY_GATE_BLOCK_RELEASED_BY_FIELD]: input.actorId,
    });
  }
  let released = rows.length;
  let versionRepairCapsReleased = 0;
  for (const row of repairRows) {
    // Every stop the block counts is one the version's cap counts too.
    const versionCapStops = rejectedRepairStopTimes(row.repairStopBreakdown, since, { acceptedPaidOnly: false }).length;
    if (versionCapStops === 0) continue;
    released += countedRepairStopTimes(row.repairStopBreakdown, since).length;
    // SM-206: the version's cap held (`getQualityGateVersionRepairCap`, same
    // window and release mark) and lifts now.
    if (versionCapStops >= QUALITY_GATE_VERSION_REPAIR_CAP) versionRepairCapsReleased += 1;
    patch(row.id, row.repairStopBreakdown, { [QUALITY_GATE_REPAIR_STOPS_RELEASED_AT_FIELD]: now.toISOString() });
  }
  for (const [id, priceBreakdown] of patches) {
    await tx
      .update(generationBillings)
      .set({ price_breakdown: priceBreakdown, updated_at: now })
      .where(eq(generationBillings.id, id));
  }
  return { released, versionRepairCapsReleased };
}

type UsageRow = typeof llmUsage.$inferSelect;

/**
 * SM-175: the price table version a settlement used when the customer's price
 * waited only for a model's price (`price_breakdown`). The reconciliation
 * leaves such a marker alone until new usage arrives or the table changes.
 */
const UNPRICED_AT_PRICE_VERSION_FIELD = "unpricedAtPriceVersion";

/**
 * SM-208: the price table version a settlement used when our own cost waited
 * for a model's price: a failed call that is only our cost
 * (`ownCostUnpricedModels`). The customer's price never waits for it, so the
 * marker's status does not either; the reconciliation takes such a marker up
 * once when the table's content has changed since, and its settlement writes
 * the field again or drops it. Its own key, so it never holds back the
 * SM-175 retries of a customer price that is still incomplete.
 */
const OWN_COST_UNPRICED_AT_PRICE_VERSION_FIELD = "ownCostUnpricedAtPriceVersion";
/** `price_breakdown` key: the models without a price among the calls that are only our cost (SM-170, SM-175). */
const OWN_COST_UNPRICED_MODELS_FIELD = "ownCostUnpricedModels";

/**
 * SM-175 (finding F3 on #2235): the version of the price table's models, read
 * from their content. `MODEL_PRICE_VERSION` (`schemaVersion:verifiedAt`) stays
 * the same when a missing price is added, so a marker that waits for that
 * price would never be taken up again; this changes with every edit of a
 * model or its rates.
 */
export function priceTableContentVersion(models: unknown): string {
  return `models:${createHash("sha256").update(JSON.stringify(models)).digest("hex").slice(0, 16)}`;
}

export const PRICE_TABLE_CONTENT_VERSION = priceTableContentVersion(priceTable.models);

/**
 * SM-175: a model without a price leaves the customer's price incomplete (or,
 * for a failed call that is only our cost, our own cost too low), so every
 * settlement that meets one says so in the log, the way this module reports
 * its other faults.
 */
function alarmUnpricedModels(target: { chatId: string; versionId: string }, quote: GenerationQuote): void {
  if (quote.unpricedModels.length === 0 && quote.ownCostUnpricedModels.length === 0) return;
  console.error("[generation-billing] Model without a price in config/ai_models/pricing.json:", {
    versionId: target.versionId,
    chatId: target.chatId,
    unpricedModels: quote.unpricedModels,
    ownCostUnpricedModels: quote.ownCostUnpricedModels,
    priceVersion: MODEL_PRICE_VERSION,
    // SM-211: the version the marker carries (`unpricedAtPriceVersion`,
    // `ownCostUnpricedAtPriceVersion`), so the log line and the marker can be matched.
    priceTableContentVersion: PRICE_TABLE_CONTENT_VERSION,
  });
}

export type GenerationQuote = {
  llmCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  /** Our provider cost: every priced call, also a failed one that consumed tokens (SM-170). */
  providerCostMicroUsd: number;
  /** The part of {@link providerCostMicroUsd} the customer's price is built on. */
  customerCostMicroUsd: number;
  firstUsageAt: Date | null;
  lastUsageAt: Date | null;
  /** Models without a price among the customer's calls: the customer's price is incomplete. */
  unpricedModels: string[];
  /** Models without a price among failed calls that are only our cost: alarmed, never the customer's (SM-175). */
  ownCostUnpricedModels: string[];
  estimatedModels: string[];
  incompleteUsageIds: string[];
  pricingVersions: string[];
  breakdown: Array<
    ModelCost & { phase: string; usageId: string; priceVersion: string; errorCode?: string; customerBillable?: false }
  >;
};

export function buildGenerationQuote(rows: UsageRow[]): GenerationQuote {
  const breakdown: GenerationQuote["breakdown"] = [];
  const unpriced = new Set<string>();
  const ownCostUnpriced = new Set<string>();
  const estimated = new Set<string>();
  const incompleteUsageIds: string[] = [];
  const pricingVersions = new Set<string>();
  let providerCostMicroUsd = 0;
  let customerCostMicroUsd = 0;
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
    const failed = row.ok === false;
    if (!hasTokenUsage && !failed) incompleteUsageIds.push(row.id);
    // A failed call without tokens has no cost to count.
    if (failed && !hasTokenUsage) continue;
    // SM-170: a failed call with tokens is our provider cost only, also a
    // response cut at the length cap. It never touches the customer's price,
    // its completeness or its estimate flag, so the customer pays what the
    // version cost before (the coordinator's decision on finding F1 of #2235).
    const customerBillable = !failed;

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
      (customerBillable ? unpriced : ownCostUnpriced).add(row.model);
      continue;
    }
    const priceVersion =
      row.pricing_version ?? frozenBreakdown?.priceVersion ?? MODEL_PRICE_VERSION;
    const callCostMicroUsd = row.cost_microusd ?? costUsdToMicroUsd(priced.costUsd);
    providerCostMicroUsd += callCostMicroUsd;
    if (customerBillable) customerCostMicroUsd += callCostMicroUsd;
    pricingVersions.add(priceVersion);
    if (priced.estimated && customerBillable) estimated.add(row.model);
    breakdown.push({
      ...priced,
      costUsd: callCostMicroUsd / 1_000_000,
      phase: row.phase,
      usageId: row.id,
      priceVersion,
      ...(failed && row.error_code ? { errorCode: row.error_code } : {}),
      ...(!customerBillable && { customerBillable: false as const }),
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
    customerCostMicroUsd,
    firstUsageAt,
    lastUsageAt,
    unpricedModels: [...unpriced].sort(),
    ownCostUnpricedModels: [...ownCostUnpriced].sort(),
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
   * D04: the verdict recorded when the quality gate finally stopped the
   * version. It is waived for good: it takes no free version, and one it
   * already took is given back.
   */
  qualityGateStop?: QualityGateStopVerdict | null;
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
  const qualityGateStopped = input.qualityGateStop === "rejected" || input.qualityGateStop === "our_fault";
  const waived = input.streamInterruptionWaived === true || qualityGateStopped;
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
  // D04: a finally stopped version consumes no free version, so one it took
  // at finalize (while the check was still running) is given back.
  const freeGenerationApplied =
    !qualityGateStopped && (input.existingFreeGenerationApplied || shouldClaimFreeGeneration);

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
    // finally stopped, for good. Late and automated usage on the same version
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
          : input.qualityGateStop === "our_fault"
            ? VERIFICATION_FAILED_UNBILLED_STATUS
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
 * The quality gate's state on the version row, as {@link recordQualityGateStop} reads it (D04):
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

/** Attempts to record and settle a verification owner's stop when the database blinks (D04). */
const QUALITY_GATE_STOP_ATTEMPTS = 3;
const QUALITY_GATE_STOP_RETRY_MS = 250;

async function withQualityGateStopRetries<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= QUALITY_GATE_STOP_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, QUALITY_GATE_STOP_RETRY_MS * attempt));
    }
  }
}

/**
 * Räknar om versionens marker-avgränsade usage och debiterar endast positiv differens.
 * Versionsraden låses i samma DB-transaktion som användarsaldot, vilket gör
 * återförsök och parallella verifier-/repair-anrop idempotenta.
 *
 * D04: with `qualityGateVerdict` the verdict is first recorded on the marker
 * in its own transaction ({@link recordQualityGateStop}), so a settlement
 * that then fails leaves a `pending` marker that already carries the waiver.
 * Both steps are retried a few times; each is idempotent.
 */
export async function settleGenerationBilling(
  input: GenerationBillingTarget,
): Promise<SettlementResult> {
  assertDbConfigured();
  const verdict = input.qualityGateVerdict;
  if (!verdict) return settleGenerationBillingOnce(input);
  const stopped = await withQualityGateStopRetries(() =>
    recordOrderOrRepairStop({
      chatId: input.chatId,
      versionId: input.versionId,
      verdict,
      ...(input.repairRequest && { repairRequest: input.repairRequest }),
    }),
  );
  // PR E (the owner's decision 2026-12-14): an `our_fault` stop written now
  // counts in the internal guard on our cost, never in the customer's caps.
  if (stopped && verdict === "our_fault") {
    await recordOurCostRunForChat({
      chatId: input.chatId,
      versionId: input.versionId,
      runKey: input.repairRequest?.claimKey ?? ourCostOrderStopKey(input.versionId),
      reason: input.qualityGateStopCause ?? "our_fault",
      userId: input.userId,
      isTest: input.isTest,
    });
  }
  return withQualityGateStopRetries(() => settleGenerationBillingOnce(input));
}

async function settleGenerationBillingOnce(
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

    // SM-170: the customer's price is built on the customer's calls; our own
    // cost (`provider_cost_*`) on every priced call, also a failed one.
    const customerCharge = calculateCustomerCharge({
      providerCostMicroUsd: quote.customerCostMicroUsd,
      usdToSekOre: locked.usd_to_sek_ore,
      markupBasisPoints: locked.markup_basis_points,
      sekPerCreditOre: locked.sek_per_credit_ore,
    });
    const ownCost = calculateCustomerCharge({
      providerCostMicroUsd: quote.providerCostMicroUsd,
      usdToSekOre: locked.usd_to_sek_ore,
      markupBasisPoints: locked.markup_basis_points,
      sekPerCreditOre: locked.sek_per_credit_ore,
    });
    alarmUnpricedModels(input, quote);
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
    // D04: the verdict `recordQualityGateStop` wrote on this marker. It never
    // lapses: a later approval of the version (an accepted repair, automatic
    // or manual) charges nothing back and takes back no free version
    // (Jakobs preciseringar 2026-12-12, point C). Campaign and quick markers
    // never get one.
    const qualityGateStop = quick || quickEntitlementId ? null : readQualityGateStop(locked.price_breakdown);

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
    // Ägarbeslut 2026-12-12 and D04: on a waived version only the paid
    // repairs booked past the free ones are charged, each on its own request's
    // usage. Every other request on it, also a free booking given back after a
    // crash, stays free.
    const waived = streamInterruptionWaived || qualityGateStop !== null;
    const repairLedger = readStreamInterruptionRepairs(locked.price_breakdown);
    // F07 step 2 (R2): a paid repair finally stopped as its own order
    // delivered nothing, so its usage is never the customer's (points A and C).
    const stoppedRepairKeys = new Set(
      quick || quickEntitlementId ? [] : readQualityGateRepairStops(locked.price_breakdown).map((stop) => stop.claimKey),
    );
    const isStoppedRepairUsage = (row: UsageRow) => stoppedRepairKeys.has(readUsageClaimKey(row.meta) ?? "");
    // SM-231 (PR E): a repair in place the customer stopped is charged on its
    // own usage also when a later verdict waives the version.
    const paidRepairKeys = new Set(waived
      ? [...repairLedger.paid, ...readQualityGateCustomerStoppedRepairs(locked.price_breakdown)]
          .filter((key) => !stoppedRepairKeys.has(key))
      : []);
    const paidRepairQuote = paidRepairKeys.size > 0
      ? buildGenerationQuote(usageRows.filter((row) => paidRepairKeys.has(readUsageClaimKey(row.meta) ?? "")))
      : null;
    // Not waived: the stopped requests' usage leaves the customer's charge,
    // and its completeness with it: a stopped request costs 0 whether or not
    // its own usage is priced yet (fynd F3 on #2231), so an incomplete row of
    // it never holds back the refund. Their provider cost stays on the marker
    // as our own cost, and the whole quote stays its diagnostic record. When
    // all of the marker's usage is stopped requests' (a markerless version
    // the repair route gave a marker), nothing is left to charge: the charge
    // is 0, not incomplete (fynd N1 on #2231). A refund never exceeds what
    // the marker charged (`resolveSettlementBalanceChange`).
    const chargedQuote = !waived && stoppedRepairKeys.size > 0
      ? buildGenerationQuote(usageRows.filter((row) => !isStoppedRepairUsage(row)))
      : null;
    const billedQuote = chargedQuote ?? quote;
    const billedCompletePrice = chargedQuote
      ? chargedQuote.unpricedModels.length === 0 && chargedQuote.incompleteUsageIds.length === 0
      : hasCompletePrice;
    // H25: räknas efter användarens radlås, bara när versionen kan ta en plats.
    const freeGenerationsUsed =
      owner &&
      !quick &&
      qualityGateStop === null &&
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
      hasCompletePrice: billedCompletePrice,
      hasEstimatedPrice: billedQuote.estimatedModels.length > 0,
      llmCalls: billedQuote.llmCalls,
      hasIncompleteUsage: billedQuote.incompleteUsageIds.length > 0,
      calculatedCredits: chargedQuote
        ? calculateCustomerCharge({
            providerCostMicroUsd: chargedQuote.customerCostMicroUsd,
            usdToSekOre: locked.usd_to_sek_ore,
            markupBasisPoints: locked.markup_basis_points,
            sekPerCreditOre: locked.sek_per_credit_ore,
          }).credits
        : customerCharge.credits,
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
      qualityGateStop,
      ...(paidRepairQuote && {
        streamInterruptionPaidRepairs: {
          hasCompletePrice:
            paidRepairQuote.unpricedModels.length === 0 && paidRepairQuote.incompleteUsageIds.length === 0,
          hasEstimatedPrice: paidRepairQuote.estimatedModels.length > 0,
          calculatedCredits: calculateCustomerCharge({
            providerCostMicroUsd: paidRepairQuote.customerCostMicroUsd,
            usdToSekOre: locked.usd_to_sek_ore,
            markupBasisPoints: locked.markup_basis_points,
            sekPerCreditOre: locked.sek_per_credit_ore,
          }).credits,
        },
      }),
    });
    const { desiredCredits, freeGenerationApplied, campaignFreeApplied } = decision;
    // F07 (N5 on #2230): without a resolvable account (the chat's project has
    // no user, and the caller named none) a refund or a free version given back
    // has no one to go to. Writing the lower charge anyway would drop it from
    // the marker without paying it back, so the marker is left as it is: a
    // recorded stop stays `pending` for the catch-up at the account's next
    // build start (`settlePendingQualityGateStops`, which names the account)
    // or the admin reconciliation.
    if (
      !owner &&
      !ownerIsTest &&
      !quick &&
      (locked.credits_charged > desiredCredits || (locked.free_generation_applied && !freeGenerationApplied))
    ) {
      console.error("[generation-billing] No account for a settlement that gives back; marker left for the catch-up:", {
        versionId: input.versionId,
        chatId: input.chatId,
        creditsCharged: locked.credits_charged,
        desiredCredits,
        qualityGateStop,
      });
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
    // D04: a finally stopped version gives back the free version it took at
    // finalize, once (the marker no longer holds it afterwards). Under H25 a
    // closed flag was closed by the claim that filled the account's last free
    // version, so it reopens only when the other free versions are exactly one
    // fewer than the limit: the slot given back is then the account's only
    // free one. A flag closed with fewer (an account from before H25 that
    // closed after one free version, or an admin) stays closed (fynd F4 on
    // #2210): the stopped version cost nothing anyway.
    if (
      owner &&
      lockedUser &&
      locked.free_generation_applied &&
      !freeGenerationApplied &&
      !lockedUser.freeGenerationAvailable &&
      (await countFreeGenerationVersions(tx, owner.id, input.versionId)) === FREE_GENERATION_VERSIONS - 1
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
        provider_cost_ore: ownCost.providerCostOre,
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
          // SM-208: our own cost waits for a model's price; the version of the
          // table it was settled at lets the reconciliation take the marker up
          // once when that table changes.
          ...(quote.ownCostUnpricedModels.length > 0 && {
            [OWN_COST_UNPRICED_MODELS_FIELD]: quote.ownCostUnpricedModels,
            [OWN_COST_UNPRICED_AT_PRICE_VERSION_FIELD]: PRICE_TABLE_CONTENT_VERSION,
          }),
          estimatedModels: quote.estimatedModels,
          incompleteUsageIds: quote.incompleteUsageIds,
          // SM-175: the customer's price waits only for a model's price, so
          // the reconciliation leaves the marker until new usage arrives or
          // a model or its price in the table changes.
          ...(billedQuote.unpricedModels.length > 0 &&
            billedQuote.incompleteUsageIds.length === 0 && {
              [UNPRICED_AT_PRICE_VERSION_FIELD]: PRICE_TABLE_CONTENT_VERSION,
            }),
          ...(writtenOffCredits > 0 && { writtenOffCredits }),
          ...(quickEntitlementId && { quickBuilderEntitlementId: quickEntitlementId }),
          ...(quick?.revision && { quickBuilderVerifiedRevision: quick.revision }),
          ...(readQuickBuilderInterruptedByOurFault(locked.price_breakdown) && { [QUICK_BUILDER_OUR_FAULT_FIELD]: true }),
          ...(streamInterruptionWaived && { [STREAM_INTERRUPTION_WAIVED_FIELD]: true }),
          ...carryQualityGateFields(locked.price_breakdown),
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
  /** Finally stopped by the quality gate (either verdict) and waived for good (D04). */
  qualityGateStopped?: boolean;
};

/**
 * Repair preflight treats the original generation as already paid when either
 * the account's free slot or the campaign slot was reserved on this version.
 * Campaign reservation lives on the completion marker before settlement sets
 * `campaign_free_applied`, so entitlement/phase must also count as free. A
 * version waived after our fault (2026-12-12), or finally stopped by the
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
    marker.qualityGateStopped === true ||
    Boolean(marker.campaignEntitlementId && marker.campaignPhase)
  );
}

/**
 * A repair on this version must be booked (`bookStreamInterruptionRepair`):
 * it is free only through a waiver (our fault, or a final quality-gate
 * stop), not through the account's free versions or the campaign.
 */
export function isRepairBookedOnWaivedVersion(marker: GenerationBillingMarkerPolicy): boolean {
  return (
    (marker.streamInterruptionWaived === true || marker.qualityGateStopped === true) &&
    !isFreeForRepairBesidesWaiver(marker)
  );
}

/**
 * Whether a repair on the version is free for a reason other than a waiver.
 * A final quality-gate stop gives the account's free version back at
 * settlement (D04), so on a stopped marker that slot is no such reason, also
 * in the moment between the recorded verdict and its settlement: the repair
 * is booked against the shared two free repairs either way.
 */
function isFreeForRepairBesidesWaiver(marker: GenerationBillingMarkerPolicy): boolean {
  return isGenerationBillingMarkerFreeForRepair({
    ...marker,
    freeGenerationApplied: marker.qualityGateStopped === true ? false : marker.freeGenerationApplied,
    streamInterruptionWaived: false,
    qualityGateStopped: false,
  });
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
  const qualityGateStopped = readQualityGateStop(priceBreakdown) !== null;
  return {
    ...marker,
    ...(quickVerificationAttempt && { quickVerificationAttempt }),
    ...(streamInterruptionWaived && { streamInterruptionWaived }),
    ...(qualityGateStopped && { qualityGateStopped }),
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
 * Settles a version after the direct quality-gate route's run, under its
 * lease (also retries after a quick reservation was released). A
 * quick-builder marker settles its campaign slot as before D04. An ordinary
 * marker settles only when the gate finally stopped the version
 * (`qualityGateVerdict`), so the stop is recorded and waived (D04); nothing
 * else about it changes after a gate run. A classic campaign marker keeps its
 * own settlement. `ordinaryOnly` leaves quick markers alone (the route's
 * crash path, which has no campaign verdict to give).
 */
export async function settleGenerationBillingAfterVerification(
  input: GenerationBillingTarget & { ordinaryOnly?: boolean },
): Promise<void> {
  const { ordinaryOnly, qualityGateVerdict, ...target } = input;
  const marker = await getGenerationBillingMarkerPolicy(target.versionId);
  if (!marker) return;
  if (marker.quickVerificationAttempt) {
    if (!ordinaryOnly) await settleGenerationBilling(target);
    return;
  }
  if (marker.campaignEntitlementId || marker.campaignPhase) return;
  if (qualityGateVerdict) await settleGenerationBilling({ ...target, qualityGateVerdict });
}

/**
 * F07: records a verdict on the version's marker with the settlement's
 * retries, for a caller that settles later itself (finalize's commit records
 * it before the usage is attached, so a failed attachment still leaves the
 * stop for the next settlement or the catch-up). True when this call stopped
 * the order, or with `repairRequest` that paid repair (F07 step 2, R2). Never
 * throws: a refusal is false, and a failure of every attempt is logged and
 * false.
 */
export async function recordQualityGateStopWithRetries(input: {
  chatId: string;
  versionId: string;
  verdict: QualityGateStopVerdict;
  repairRequest?: QualityGateRepairRequest;
}): Promise<boolean> {
  try {
    return await withQualityGateStopRetries(() => recordOrderOrRepairStop(input));
  } catch (error) {
    console.error("[generation-billing] Quality-gate stop could not be recorded:", {
      versionId: input.versionId,
      verdict: input.verdict,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/**
 * F07: a path outside the verification chain failed the version for good and
 * knows why: the watchdog, the repair route, a deploy repair, the repair
 * route's re-verification, or a chain that crashed. Records the verdict on
 * the order's marker and settles it, the two steps the chain takes
 * ({@link settleGenerationBilling}), so an order without a delivered version
 * costs 0 and gives back its free version, exactly once. Only an open order
 * is stopped ({@link recordQualityGateStop}): an approved, edited or already
 * stopped order, and a version without a marker, are left as they are.
 * Campaign markers (quick and classic) are not touched: these paths have no
 * campaign verdict to give, so their slots follow their own rules. Never
 * throws: a failure is logged, and a recorded stop is settled by the next
 * settlement or the catch-up at the account's next build start.
 *
 * F07 step 2 (R2): with `repairRequest`, a paid repair whose order can no
 * longer be stopped is stopped on its own ({@link recordQualityGateRepairStop}).
 */
export async function settleFailedOrder(input: {
  chatId: string;
  versionId: string;
  userId?: string | null;
  verdict: QualityGateStopVerdict;
  /** SM-226: with `our_fault`, a gate that failed only on our tooling ({@link QualityGateStopCause}). */
  cause?: QualityGateStopCause;
  /** Which path failed the version, for the log line. */
  source: string;
  repairRequest?: QualityGateRepairRequest;
}): Promise<void> {
  try {
    await settleGenerationBillingAfterVerification({
      chatId: input.chatId,
      versionId: input.versionId,
      userId: input.userId ?? null,
      qualityGateVerdict: input.verdict,
      ...(input.cause && { qualityGateStopCause: input.cause }),
      ...(input.repairRequest && { repairRequest: input.repairRequest }),
      ordinaryOnly: true,
    });
  } catch (error) {
    console.error("[generation-billing] Failed order could not be settled:", {
      versionId: input.versionId,
      source: input.source,
      verdict: input.verdict,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** How many of an account's unsettled stops one build start settles at most (D04, F5a). */
const QUALITY_GATE_STOP_CATCH_UP_LIMIT = 5;

/**
 * D04, point D (fynd F5a on #2210): settles the account's recorded stops
 * whose own settlement never finished (the process died, or the three
 * attempts failed): such a marker is `pending` with a verdict. Called when
 * the account next starts a build, before its balance is read, so the refund
 * does not wait for the admin reconciliation. Idempotent like every
 * settlement: a stop already refunded is not refunded again. A failure is
 * logged and left for the next start or the admin; it never throws.
 */
export async function settlePendingQualityGateStops(userId: string): Promise<number> {
  assertDbConfigured();
  let settled = 0;
  try {
    const rows = await db
      .select({ versionId: generationBillings.version_id, chatId: generationBillings.chat_id })
      .from(generationBillings)
      .where(
        and(
          eq(generationBillings.user_id, userId),
          eq(generationBillings.status, "pending"),
          // A stopped order, or a stopped paid repair (R2).
          or(
            sql`${priceBreakdownText(QUALITY_GATE_STOP_FIELD)} IS NOT NULL`,
            sql`${generationBillings.price_breakdown} -> ${sql.raw(`'${QUALITY_GATE_REPAIR_STOPS_FIELD}'`)} IS NOT NULL`,
          ),
        ),
      )
      .limit(QUALITY_GATE_STOP_CATCH_UP_LIMIT);
    for (const row of rows) {
      try {
        await settleGenerationBilling({ chatId: row.chatId, versionId: row.versionId, userId });
        settled += 1;
      } catch (error) {
        console.error(
          "[generation-billing] Catch-up of a quality-gate stop failed:",
          error instanceof Error ? error.message : error,
        );
      }
    }
  } catch (error) {
    console.error(
      "[generation-billing] Unsettled quality-gate stops unreadable:",
      error instanceof Error ? error.message : error,
    );
  }
  return settled;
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
 * Which billing markers the reconciliation takes up (alias `gb`). Exported
 * for the Postgres lane, which runs it against chosen rows.
 *
 * SM-175: a marker whose customer price waits only for a model's price
 * (`unpricedAtPriceVersion`, written at the price table's content version) is
 * taken up again only when new usage has arrived since that settlement (a
 * count that no longer matches, or claimed usage not yet attached) or a model
 * or its price in the table has changed ({@link PRICE_TABLE_CONTENT_VERSION},
 * finding F3 on #2235); retrying it otherwise changes nothing.
 *
 * SM-208: a marker whose own cost waits for a model's price
 * (`ownCostUnpricedModels`, whatever its status) is taken up when its
 * `ownCostUnpricedAtPriceVersion` is not the table's current content version:
 * once after the table changed, and once for a marker settled before the
 * field existed. Its settlement writes the field again or drops it with the
 * models, so it is not taken up again until the next change.
 */
export function generationBillingReconciliationCandidateSql(): SQL {
  return sql`(
    gb.status IN (
      'pending',
      'no_usage',
      'usage_incomplete',
      'campaign_verification_pending'
    )
    OR (
      gb.status IN ('unpriced', 'needs_reconciliation')
      AND (gb.price_breakdown ->> ${sql.raw(`'${UNPRICED_AT_PRICE_VERSION_FIELD}'`)}) IS DISTINCT FROM ${PRICE_TABLE_CONTENT_VERSION}::text
    )
    OR (
      gb.price_breakdown -> ${sql.raw(`'${OWN_COST_UNPRICED_MODELS_FIELD}'`)} IS NOT NULL
      AND (gb.price_breakdown ->> ${sql.raw(`'${OWN_COST_UNPRICED_AT_PRICE_VERSION_FIELD}'`)}) IS DISTINCT FROM ${PRICE_TABLE_CONTENT_VERSION}::text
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
  )`;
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
    WHERE ${generationBillingReconciliationCandidateSql()}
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
 * `served.delta_microusd`. Same rows as our cost in the settlement: this
 * version, from usage_started_at, ok calls and failed calls with tokens
 * (SM-170). A row frozen at its served tier (ägarbeslut 2026-12-11) has
 * tierCostMicroUsd = cost_microusd, so its delta is 0.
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
        AND (
          lu.ok IS NOT FALSE
          OR COALESCE(lu.input_tokens, lu.cached_input_tokens, lu.cache_write_tokens, lu.output_tokens, lu.reasoning_tokens) IS NOT NULL
        )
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
