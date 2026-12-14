import { sql, type SQL } from "drizzle-orm";

/**
 * D04 (fynd F1 on #2210): where a build order stands with the quality gate,
 * kept on its billing marker (`generation_billings.price_breakdown`). The
 * version row cannot hold it: the customer's own file save, an in-place
 * autofix and a repair set the same row back to pending.
 *
 * - `open`: the marker's insert at finalize; the order awaits its verdict.
 * - `approved`: a promotion approved the version
 *   ({@link markQualityGateOrderApproved}, in the promotion's transaction).
 * - `stopped`: the quality gate finally stopped the order
 *   (`recordQualityGateStop` in generation-billing).
 * - `edited`: the customer saved their own change to the files of an open
 *   order that had not failed ({@link markQualityGateOrderEdited}, F07 R1).
 * - `recovered`: the stream saved a partial version after a stop that was not
 *   our fault (Avbryt, a client that left, a cut answer, an unknown error) and
 *   failed it (`establishGenerationBilling`, F07 N2 on #2230). Such an order
 *   is charged as before (ägarbeslut 2026-12-12), so no later verdict, from
 *   the repair route, the quality-gate route or the chain, gives it back.
 *   Written only when that marker is created: a repair in place the customer
 *   stopped closes its own request, never the version's order (SM-196).
 *
 * Only an `open` order can be stopped (point A covers a finally rejected
 * order). An approved order is delivered: a later rejection, after the
 * customer's own change or an in-place autofix, gives nothing back, and an
 * edited or recovered order is treated the same way (samordnarbeslut
 * 2026-12-12). A marker written before this key existed has none and is never
 * stopped either.
 */
export const QUALITY_GATE_ORDER_FIELD = "qualityGateOrder";
/** `price_breakdown` key: when the order was approved (ISO 8601, UTC). */
export const QUALITY_GATE_APPROVED_AT_FIELD = "qualityGateApprovedAt";
/** `price_breakdown` key: when the customer's own change closed the open order (ISO 8601, UTC). */
export const QUALITY_GATE_EDITED_AT_FIELD = "qualityGateEditedAt";
/** `price_breakdown` key: when a stream stop that was not our fault closed the order (ISO 8601, UTC). */
export const QUALITY_GATE_RECOVERED_AT_FIELD = "qualityGateRecoveredAt";
/** The order's keys, carried through every settlement's rewrite of `price_breakdown`. */
export const QUALITY_GATE_ORDER_FIELDS = [
  QUALITY_GATE_ORDER_FIELD,
  QUALITY_GATE_APPROVED_AT_FIELD,
  QUALITY_GATE_EDITED_AT_FIELD,
  QUALITY_GATE_RECOVERED_AT_FIELD,
] as const;

export type QualityGateOrderState = "open" | "approved" | "stopped" | "edited" | "recovered";

const QUALITY_GATE_ORDER_STATES: readonly QualityGateOrderState[] = ["open", "approved", "stopped", "edited", "recovered"];

export function readQualityGateOrder(priceBreakdown: unknown): QualityGateOrderState | null {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) return null;
  const value = (priceBreakdown as Record<string, unknown>)[QUALITY_GATE_ORDER_FIELD];
  return QUALITY_GATE_ORDER_STATES.find((state) => state === value) ?? null;
}

/**
 * SM-198: `price_breakdown` key, the repair request whose result is on the
 * version now and still waits for its verdict: the last autofix in place that
 * the stream committed (`establishGenerationBilling`), or the repair the
 * repair route or a deploy repair runs under the version's lease
 * (`markQualityGateOpenRepair`). A verdict that names no paid request of the
 * version (the watchdog, `/quality-gate`, a chain resumed under a new key, a
 * deploy repair that aborts a hung row) stops this one instead
 * (`recordOrderOrRepairStop`), with the same check that it was paid.
 *
 * Closed by an approval and by the customer's own change (below), by a stop
 * of the order or of this request, by the customer's stop of a repair in
 * place (SM-196), and replaced by the next repair that writes the version.
 * Every settlement carries it, since each usage row settles the version long
 * before any verdict.
 */
export const QUALITY_GATE_OPEN_REPAIR_FIELD = "qualityGateOpenRepair";

/** The open repair request: its usage key, and whether its route vouched that it ran as an ordinary paid repair. */
export type QualityGateOpenRepair = { claimKey: string; ordinaryPaid?: true };

export function readQualityGateOpenRepair(priceBreakdown: unknown): QualityGateOpenRepair | null {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) return null;
  const value = (priceBreakdown as Record<string, unknown>)[QUALITY_GATE_OPEN_REPAIR_FIELD];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { claimKey, ordinaryPaid } = value as { claimKey?: unknown; ordinaryPaid?: unknown };
  const key = typeof claimKey === "string" ? claimKey.trim() : "";
  return key ? { claimKey: key, ...(ordinaryPaid === true && { ordinaryPaid: true as const }) } : null;
}

type OrderCloseExecutor = { execute: (query: SQL) => PromiseLike<unknown> };

/**
 * One UPDATE that closes an open order as `state`, with its time, and closes
 * the open repair (SM-198) on the same row: the version's current result is
 * delivered or the customer's own. It takes the marker's row lock, the lock a
 * stop takes, and reads the row again once it has it. A marker with neither
 * an open order nor an open repair, or no marker, is left as it is.
 */
async function closeOrderAndOpenRepair(
  executor: OrderCloseExecutor,
  versionId: string,
  state: "approved" | "edited",
  atField: string,
  at: Date,
): Promise<void> {
  const orderField = sql.raw(`'${QUALITY_GATE_ORDER_FIELD}'`);
  const openRepairField = sql.raw(`'${QUALITY_GATE_OPEN_REPAIR_FIELD}'`);
  await executor.execute(sql`
    UPDATE generation_billings
    SET price_breakdown = (CASE
          WHEN price_breakdown ->> ${orderField} = 'open'
          THEN price_breakdown || jsonb_build_object(
            ${orderField}, ${sql.raw(`'${state}'`)},
            ${sql.raw(`'${atField}'`)}, ${at.toISOString()}::text
          )
          ELSE price_breakdown
        END) - ${openRepairField},
        updated_at = NOW()
    WHERE version_id = ${versionId}
      AND (price_breakdown ->> ${orderField} = 'open' OR price_breakdown -> ${openRepairField} IS NOT NULL)
  `);
}

/**
 * Records the approval on the version's marker while the order is open, and
 * closes the open repair (SM-198). Run it in the promotion's transaction,
 * after the version row is promoted, so the two commit together. Against a
 * stop at the same moment the first to lock wins: a stop that committed first
 * stays (point C, nothing lapses), and an approval that committed first makes
 * the stop refuse.
 */
export async function markQualityGateOrderApproved(
  executor: OrderCloseExecutor,
  versionId: string,
  approvedAt: Date,
): Promise<void> {
  await closeOrderAndOpenRepair(executor, versionId, "approved", QUALITY_GATE_APPROVED_AT_FIELD, approvedAt);
}

/**
 * F07 (R1): the customer saved their own change to the version's files, so
 * an open order is closed as `edited`: a later rejection of the changed files
 * gives nothing back, as for an approved order. The open repair is closed
 * the same way (SM-198). Run it in the save's transaction, after the version
 * row is locked and written, so the two commit together (lock order version →
 * marker, as for an approval). The caller skips it when the row had failed
 * before the save: that order or repair failed before the customer's change,
 * so it stays open and its verdict still counts.
 */
export async function markQualityGateOrderEdited(
  executor: OrderCloseExecutor,
  versionId: string,
  editedAt: Date,
): Promise<void> {
  await closeOrderAndOpenRepair(executor, versionId, "edited", QUALITY_GATE_EDITED_AT_FIELD, editedAt);
}
