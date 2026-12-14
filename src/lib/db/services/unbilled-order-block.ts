import { createHash } from "node:crypto";

import { and, eq, gt, inArray, isNull, like, sql } from "drizzle-orm";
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

/**
 * `SM-214` (the coordinator's decision 2026-12-14, not the owner's words):
 * the cap of ten for orders that ended without a version at cost 0, stay out
 * of the five, and that the customer can repeat himself: a follow-up the
 * guards reverted whole (`change_not_applied`, fynd 3 on #2237) and a request
 * the provider refused as too long or too large (`isRequestTooLarge` in
 * `provider-error-messages.ts`). F2 on #2254 (the coordinator's decision,
 * the owner is asked afterwards): also an `our_fault` stop on our install
 * tooling, which the customer's code can bring about (`QualityGateStopCause`
 * in `generation-billing.ts`). They cost the customer nothing; without a
 * cap the model cost could repeat at cost 0. Never counted here: our
 * infrastructure fault, a provider fault, the customer's stop, a question,
 * a system autofix the server verified, and an ending after any other thrown
 * error or pipeline error (written to the journal only, {@link JOURNAL_ORDER_SOURCE}).
 * Same window, rows, exceptions and admin reopening as the five; the two are
 * never added together.
 */
export const REPEATED_ORDER_BUILD_BLOCK_ORDERS = 10;

/** `code` of the refusal while the cap of ten holds. */
export const REPEATED_ORDER_BUILD_BLOCK_CODE = "repeated_order_build_block";

/** Row type of the cap of ten: same table, id prefix and key per run. */
export const REPEATED_ORDER_SOURCE = "f07-repeated-order";

/**
 * The journal (the coordinator's decision 2026-12-14): an order that ended
 * without a version at cost 0 after a thrown error or a pipeline error that is
 * not the model's own outcome. Never read by a cap, so our own error never
 * blocks the customer; the rows are there to count and alert on. Same table,
 * id prefix and key per run; an admin reopening does not touch them.
 */
export const JOURNAL_ORDER_SOURCE = "f07-unbilled-journal";

/**
 * Where a run that ended without a version is recorded: the five
 * (`counted`), the cap of ten (`repeated`), or the journal only (`journal`).
 */
export type UnbilledOrderKind = "counted" | "repeated" | "journal";

const SOURCE_BY_KIND: Record<UnbilledOrderKind, string> = {
  counted: UNBILLED_ORDER_SOURCE,
  repeated: REPEATED_ORDER_SOURCE,
  journal: JOURNAL_ORDER_SOURCE,
};

/** The customer's explanation of the cap, with the time it lifts. */
export function unbilledOrderBuildBlockMessage(reopensAt: Date): string {
  return (
    "Fem av dina beställningar har slutat utan en ny version det senaste dygnet. " +
    "De kostade inga credits. " +
    `Nya byggen och betalda reparationer är pausade till ${formatReopenTime(reopensAt)}; ` +
    "kontakta oss om du behöver bygga tidigare."
  );
}

/**
 * The cap of ten: says what happened without saying the customer failed (a
 * reverted change is our guards' verdict).
 */
export function repeatedOrderBuildBlockMessage(reopensAt: Date): string {
  return (
    "Tio av dina beställningar har slutat utan en ny version det senaste dygnet, " +
    "för att ändringen inte gick att genomföra eller underlaget blev för långt. De kostade inga credits. " +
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
 * Records one accepted order that ended without a version at cost 0 (F07),
 * toward the five (`counted`, the default), the cap of ten (`repeated`,
 * `SM-214`) or the journal only (`journal`). Idempotent on the run's key
 * (`runKey`, the request's usage claim key): the primary key decides, so two
 * writes of the same run leave one row, whichever kind. Returns whether this
 * call wrote it.
 * Throws on a database error; the caller logs it and lets the stream end
 * (`createUnbilledOrderRecorder`).
 */
export async function recordUnbilledOrder(input: {
  userId: string;
  projectId: string | null;
  chatId: string;
  runKey: string;
  reason: string;
  buildRequestId?: string | null;
  kind?: UnbilledOrderKind;
}): Promise<boolean> {
  assertDbConfigured();
  const inserted = await db
    .insert(promptHandoffs)
    .values({
      id: unbilledOrderId(input.userId, input.runKey),
      prompt: "",
      source: SOURCE_BY_KIND[input.kind ?? "counted"],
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
 * The account's rows of both caps in the window: these row types only
 * (source and id prefix; never the journal), not reopened by an admin
 * (`consumed_at`). Read
 * through the table's `user_id` index (`idx_prompt_handoffs_user`: in
 * `schema.ts` and `add-performance-indexes.mjs`, not in `db-init.mjs`);
 * without it the `created_at` index still bounds the read to the window.
 */
function unbilledOrderRows(userId: string, since: Date) {
  return and(
    eq(promptHandoffs.user_id, userId),
    inArray(promptHandoffs.source, [UNBILLED_ORDER_SOURCE, REPEATED_ORDER_SOURCE]),
    like(promptHandoffs.id, `${UNBILLED_ORDER_PREFIX}%`),
    gt(promptHandoffs.created_at, since),
    isNull(promptHandoffs.consumed_at),
  );
}

export type UnbilledOrderBuildBlock =
  | { blocked: false }
  | { blocked: true; kind: "unbilled_orders" | "repeated_orders"; orders: number; reopensAt: Date };

/** The cap lifts once fewer than the limit remain inside the window. */
function capOf(times: number[], limit: number): { orders: number; reopensAt: Date } | null {
  if (times.length < limit) return null;
  const sorted = [...times].sort((a, b) => a - b);
  return {
    orders: sorted.length,
    reopensAt: new Date(sorted[sorted.length - limit]! + UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS),
  };
}

/**
 * Whether either cap holds: {@link UNBILLED_ORDER_BUILD_BLOCK_ORDERS} or
 * more counted rows, or {@link REPEATED_ORDER_BUILD_BLOCK_ORDERS} or more
 * rows of the cap of ten, in the last
 * {@link UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS}. One read for both; the five
 * wins when both hold. Read without a lock, like the quality-gate block: the
 * account's generation lease lets one build run at a time, and a run still
 * going has no row yet. A cap lifts when enough rows leave the window
 * (`reopensAt`) or when an admin reopens it ({@link reopenUnbilledOrderBuildBlock}).
 */
export async function getUnbilledOrderBuildBlock(
  userId: string,
  now = new Date(),
): Promise<UnbilledOrderBuildBlock> {
  assertDbConfigured();
  const since = new Date(now.getTime() - UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS);
  const rows = await db
    .select({ createdAt: promptHandoffs.created_at, source: promptHandoffs.source })
    .from(promptHandoffs)
    .where(unbilledOrderRows(userId, since));
  const counted: number[] = [];
  const repeated: number[] = [];
  for (const row of rows) {
    const time = new Date(row.createdAt).getTime();
    if (!Number.isFinite(time)) continue;
    if (row.source === UNBILLED_ORDER_SOURCE) counted.push(time);
    else if (row.source === REPEATED_ORDER_SOURCE) repeated.push(time);
  }
  const five = capOf(counted, UNBILLED_ORDER_BUILD_BLOCK_ORDERS);
  if (five) return { blocked: true, kind: "unbilled_orders", ...five };
  const ten = capOf(repeated, REPEATED_ORDER_BUILD_BLOCK_ORDERS);
  if (ten) return { blocked: true, kind: "repeated_orders", ...ten };
  return { blocked: false };
}

/**
 * Manual reopening, with the quality-gate block's reopening (admin, POST
 * `/api/admin/generation-billing`, in that action's one transaction:
 * `reopenAccountBuildBlocks`): the account's rows of both caps get
 * `consumed_at` and who reopened them, so they no longer count. New rows
 * count again. One statement, so a row written meanwhile is either released
 * or counted, never half of each.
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
    .where(unbilledOrderRows(input.userId, since))
    .returning({ id: promptHandoffs.id });
  return { released: released.length };
}
