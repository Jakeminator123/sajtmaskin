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
 * Records the approval on the version's marker while the order is open. Run
 * it in the promotion's transaction, after the version row is promoted, so
 * the two commit together. One UPDATE: it takes the marker's row lock, the
 * lock a stop takes, and reads the row again once it has it. Against a stop
 * at the same moment the first to lock wins: a stop that committed first
 * stays (point C, nothing lapses), and an approval that committed first makes
 * the stop refuse. No marker, or one that is not open, is left as it is.
 */
export async function markQualityGateOrderApproved(
  executor: { execute: (query: SQL) => PromiseLike<unknown> },
  versionId: string,
  approvedAt: Date,
): Promise<void> {
  const orderField = sql.raw(`'${QUALITY_GATE_ORDER_FIELD}'`);
  const approvedAtField = sql.raw(`'${QUALITY_GATE_APPROVED_AT_FIELD}'`);
  await executor.execute(sql`
    UPDATE generation_billings
    SET price_breakdown = price_breakdown || jsonb_build_object(
          ${orderField}, 'approved',
          ${approvedAtField}, ${approvedAt.toISOString()}::text
        ),
        updated_at = NOW()
    WHERE version_id = ${versionId}
      AND price_breakdown ->> ${orderField} = 'open'
  `);
}

/**
 * F07 (R1): the customer saved their own change to the version's files, so
 * an open order is closed as `edited`: a later rejection of the changed files
 * gives nothing back, as for an approved order. Run it in the save's
 * transaction, after the version row is locked and written, so the two commit
 * together (lock order version → marker, as for an approval). The caller
 * skips it when the row had failed before the save: that order failed before
 * the customer's change, so it stays open and its verdict still counts. No
 * marker, or one that is not open, is left as it is.
 */
export async function markQualityGateOrderEdited(
  executor: { execute: (query: SQL) => PromiseLike<unknown> },
  versionId: string,
  editedAt: Date,
): Promise<void> {
  const orderField = sql.raw(`'${QUALITY_GATE_ORDER_FIELD}'`);
  const editedAtField = sql.raw(`'${QUALITY_GATE_EDITED_AT_FIELD}'`);
  await executor.execute(sql`
    UPDATE generation_billings
    SET price_breakdown = price_breakdown || jsonb_build_object(
          ${orderField}, 'edited',
          ${editedAtField}, ${editedAt.toISOString()}::text
        ),
        updated_at = NOW()
    WHERE version_id = ${versionId}
      AND price_breakdown ->> ${orderField} = 'open'
  `);
}
