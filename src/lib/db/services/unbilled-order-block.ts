import { createHash } from "node:crypto";

import { and, eq, gt, isNull, like, sql } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";
import { promptHandoffs } from "@/lib/db/schema";

/**
 * The service guard without `./shared`: this module sits under every build
 * start's admission, and `./shared` reads the app config at import.
 */
function assertDbConfigured(): void {
  if (!dbConfigured) throw new Error("Database not configured.");
}

/**
 * F07 step 5 (`SM-209`). The coordinator's limit, delegated by the owner
 * 2026-12-11 (the coordinator's decision, not the owner's words): after this
 * many accepted build or repair orders per account within
 * {@link UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS} that ended without a delivered
 * version and cost 0 under F07, new build starts and explicitly paid new
 * repairs stop before any model call. Same mechanics and exceptions as the
 * quality-gate build block (`QUALITY_GATE_BUILD_BLOCK_CODE`): it lifts when the
 * window allows or an admin reopens it, and it never refuses a repair within
 * an open order, a free repair, the plan dialog, a test account or a campaign
 * benefit. Never counted: our infrastructure fault, a provider fault, the
 * customer's own stop, a question to the customer, the text dialog and plan
 * mode. Separate from the quality-gate block's three rejections; the two are
 * never added together.
 */
export const UNBILLED_ORDER_BUILD_BLOCK_ORDERS = 5;

/** The coordinator's rolling window for the cap above: 24 hours. */
export const UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** `code` of the refusal a build start gets while the cap holds. */
export const UNBILLED_ORDER_BUILD_BLOCK_CODE = "unbilled_order_build_block";

/**
 * The row type in `prompt_handoffs`: one row per counted run, no migration.
 * Every other reader of the table filters on its own `source` or id prefix,
 * and the public handoff API refuses this prefix (`projects.ts`). Nothing
 * deletes rows of the table on a schedule.
 */
export const UNBILLED_ORDER_SOURCE = "f07-unbilled-order";

/** Id prefix of the rows. A public handoff id (nanoid) never contains `:`. */
export const UNBILLED_ORDER_PREFIX = "f07-unbilled:";

/** The customer's explanation of the cap, with the time it lifts. */
export function unbilledOrderBuildBlockMessage(reopensAt: Date): string {
  return (
    "Fem av dina beställningar har slutat utan en ny version det senaste dygnet. " +
    "De kostade inga credits. " +
    `Nya byggen och betalda reparationer är pausade till ${formatReopenTime(reopensAt)}; ` +
    "kontakta oss om du behöver bygga tidigare."
  );
}

/** Same format as the quality-gate block's time (`generation-billing.ts`). */
function formatReopenTime(reopensAt: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Europe/Stockholm",
  }).format(reopensAt);
}

/** One row per run: the same run reported twice is counted once. */
export function unbilledOrderId(userId: string, runKey: string): string {
  return UNBILLED_ORDER_PREFIX + createHash("sha256").update(JSON.stringify([userId, runKey])).digest("hex");
}

/**
 * Records one accepted order that ended without a version at cost 0 (F07).
 * Idempotent on the run's key (`runKey`, the request's usage claim key): the
 * primary key decides, so two writes of the same run leave one row. Returns
 * whether this call wrote it. Throws on a database error; the caller logs it
 * and lets the stream end (`createUnbilledOrderRecorder`).
 */
export async function recordUnbilledOrder(input: {
  userId: string;
  projectId: string | null;
  chatId: string;
  runKey: string;
  reason: string;
  buildRequestId?: string | null;
}): Promise<boolean> {
  assertDbConfigured();
  const inserted = await db
    .insert(promptHandoffs)
    .values({
      id: unbilledOrderId(input.userId, input.runKey),
      prompt: "",
      source: UNBILLED_ORDER_SOURCE,
      user_id: input.userId,
      project_id: input.projectId,
      payload: {
        chatId: input.chatId,
        reason: input.reason,
        ...(input.buildRequestId && { buildRequestId: input.buildRequestId }),
      },
    })
    .onConflictDoNothing({ target: promptHandoffs.id })
    .returning({ id: promptHandoffs.id });
  return inserted.length > 0;
}

/**
 * The account's counted rows in the window: this row type only (source and
 * id prefix), not reopened by an admin (`consumed_at`). Read through the
 * table's `user_id` index (`idx_prompt_handoffs_user`: in `schema.ts` and
 * `add-performance-indexes.mjs`, not in `db-init.mjs`); without it the
 * `created_at` index still bounds the read to the window.
 */
function countedUnbilledOrders(userId: string, since: Date) {
  return and(
    eq(promptHandoffs.user_id, userId),
    eq(promptHandoffs.source, UNBILLED_ORDER_SOURCE),
    like(promptHandoffs.id, `${UNBILLED_ORDER_PREFIX}%`),
    gt(promptHandoffs.created_at, since),
    isNull(promptHandoffs.consumed_at),
  );
}

export type UnbilledOrderBuildBlock =
  | { blocked: false }
  | { blocked: true; kind: "unbilled_orders"; orders: number; reopensAt: Date };

/**
 * Whether the cap holds ({@link UNBILLED_ORDER_BUILD_BLOCK_ORDERS} or more
 * counted rows in the last {@link UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS}). Read
 * without a lock, like the quality-gate block: the account's generation lease
 * lets one build run at a time, and a run still going has no row yet. The
 * cap lifts when enough rows leave the window (`reopensAt`) or when an admin
 * reopens it ({@link reopenUnbilledOrderBuildBlock}).
 */
export async function getUnbilledOrderBuildBlock(
  userId: string,
  now = new Date(),
): Promise<UnbilledOrderBuildBlock> {
  assertDbConfigured();
  const since = new Date(now.getTime() - UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS);
  const rows = await db
    .select({ createdAt: promptHandoffs.created_at })
    .from(promptHandoffs)
    .where(countedUnbilledOrders(userId, since));
  const times = rows
    .map((row) => new Date(row.createdAt).getTime())
    .filter((time) => Number.isFinite(time))
    .sort((a, b) => a - b);
  if (times.length < UNBILLED_ORDER_BUILD_BLOCK_ORDERS) return { blocked: false };
  // The cap lifts once fewer than the limit remain inside the window.
  const reopensAt = new Date(times[times.length - UNBILLED_ORDER_BUILD_BLOCK_ORDERS]! + UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS);
  return { blocked: true, kind: "unbilled_orders", orders: times.length, reopensAt };
}

/**
 * Manual reopening, with the quality-gate block's reopening (admin, POST
 * `/api/admin/generation-billing`, in that action's one transaction:
 * `reopenAccountBuildBlocks`): the account's counted rows get `consumed_at`
 * and who reopened them, so they no longer count. New rows count again. One
 * statement, so a row written meanwhile is either released or counted, never
 * half of each.
 */
export async function reopenUnbilledOrderBuildBlock(
  input: { userId: string; actorId: string },
  now = new Date(),
  executor: Pick<typeof db, "update"> = db,
): Promise<{ released: number }> {
  assertDbConfigured();
  const since = new Date(now.getTime() - UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS);
  const released = await executor
    .update(promptHandoffs)
    .set({
      consumed_at: now,
      payload: sql`coalesce(${promptHandoffs.payload}, '{}'::jsonb) || ${JSON.stringify({
        releasedAt: now.toISOString(),
        releasedBy: input.actorId,
      })}::jsonb`,
    })
    .where(countedUnbilledOrders(input.userId, since))
    .returning({ id: promptHandoffs.id });
  return { released: released.length };
}
