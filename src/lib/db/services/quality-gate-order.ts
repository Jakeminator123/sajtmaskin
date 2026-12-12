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
 *
 * Only an `open` order can be stopped (point A covers a finally rejected
 * order). An approved order is delivered: a later rejection, after the
 * customer's own change or an in-place autofix, gives nothing back. A marker
 * written before this key existed has none and is never stopped either.
 */
export const QUALITY_GATE_ORDER_FIELD = "qualityGateOrder";
/** `price_breakdown` key: when the order was approved (ISO 8601, UTC). */
export const QUALITY_GATE_APPROVED_AT_FIELD = "qualityGateApprovedAt";

export type QualityGateOrderState = "open" | "approved" | "stopped";

export function readQualityGateOrder(priceBreakdown: unknown): QualityGateOrderState | null {
  if (!priceBreakdown || typeof priceBreakdown !== "object" || Array.isArray(priceBreakdown)) return null;
  const value = (priceBreakdown as Record<string, unknown>)[QUALITY_GATE_ORDER_FIELD];
  return value === "open" || value === "approved" || value === "stopped" ? value : null;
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
