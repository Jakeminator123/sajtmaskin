import { createHash } from "node:crypto";

import { and, eq, gt, isNull, like, or, sql } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";
import { promptHandoffs } from "@/lib/db/schema";

/**
 * PR E, the owner's decision 2026-12-14 (Jakob, about 11:40): a verified
 * operating or tooling fault of ours costs the customer 0 and never uses up
 * the customer's caps (the five, the ten, the block of three). Repetition at
 * our cost is limited by this internal guard instead, with documented limits:
 * {@link OUR_COST_GUARD_PER_VERSION} runs per version and
 * {@link OUR_COST_GUARD_PER_ACCOUNT} runs per account in a rolling
 * {@link OUR_COST_GUARD_WINDOW_MS}.
 *
 * Counted: every run at our cost that ended or is about to run its fixer: an
 * `our_fault` stop written by the settlement (`settleGenerationBilling`), a
 * repair-route run that ended in our fault (`settleOurFaultRun`), and a deploy
 * repair that ran at our cost (`triggerBuildErrorRepair`). Refused: only a new
 * fixer run that is known to be at our cost before it starts (the deploy
 * repair's undecided path, a gate that refused only on our install tooling in
 * the repair route or the postchecks chain). Nothing else is ever refused: a
 * new build, the customer's own edit and a repair under the ordinary rules
 * run as before.
 *
 * Fail-open like the caps: a database error lets the run through and is logged.
 */
export const OUR_COST_GUARD_PER_VERSION = 3;

/** Runs at our cost per account in the window, across all its versions. */
export const OUR_COST_GUARD_PER_ACCOUNT = 10;

/** The rolling window of both limits: 24 hours. */
export const OUR_COST_GUARD_WINDOW_MS = 24 * 60 * 60 * 1000;

/** `code` of the answer when the guard refuses a run. */
export const OUR_COST_GUARD_CODE = "our_cost_retry_limit";

/**
 * Row types in `prompt_handoffs`, no migration (as `f07-unbilled-order`).
 * A counted run, and the journal of a refused run. A refused run's row has the
 * run's own id, so a later write of the same run (the stop the refusal leads
 * to) never counts it; refusals never extend the window.
 */
export const OUR_COST_RUN_SOURCE = "our-cost-run";
export const OUR_COST_REFUSED_SOURCE = "our-cost-refused";

/** Id prefix of the rows. A public handoff id (nanoid) never contains `:` (`projects.ts`). */
export const OUR_COST_PREFIX = "our-cost:";

export type OurCostGuardRefusal = {
  scope: "version" | "account";
  /** Counted runs in the window for that scope. */
  runs: number;
  /** When the oldest run that holds the limit leaves the window. */
  reopensAt: Date;
};

export type OurCostRunInput = {
  userId: string;
  chatId: string;
  versionId: string;
  /** One row per run: the request's usage claim key, or a key the caller derives. */
  runKey: string;
  /** Which path ran at our cost, for the journal. */
  reason: string;
};

/** One row per run and account: the same run reported twice is counted once. */
export function ourCostRunId(userId: string, runKey: string): string {
  return OUR_COST_PREFIX + createHash("sha256").update(JSON.stringify([userId, runKey])).digest("hex");
}

/** The customer's text: the fault is ours, nothing was charged, further automatic attempts stop. */
export function ourCostGuardMessage(refusal: OurCostGuardRefusal): string {
  const what =
    refusal.scope === "version"
      ? `Den här versionen har redan reparerats på vår bekostnad ${OUR_COST_GUARD_PER_VERSION} gånger det senaste dygnet`
      : `Vi har redan kört ${OUR_COST_GUARD_PER_ACCOUNT} reparationer på vår bekostnad på ditt konto det senaste dygnet`;
  return (
    "Felet ligger hos oss och inget har debiterats. " +
    `${what}, så fler automatiska försök är stoppade till ${formatReopenTime(refusal.reopensAt)}. ` +
    "Du kan fortfarande ändra själv, bygga en ny version eller kontakta oss."
  );
}

/** Same format as the caps' reopening time (`unbilled-order-block.ts`). */
function formatReopenTime(reopensAt: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Europe/Stockholm",
  }).format(reopensAt);
}

function payloadOf(input: OurCostRunInput, extra: Record<string, unknown> = {}) {
  return { chatId: input.chatId, versionId: input.versionId, reason: input.reason, ...extra };
}

/**
 * Records one run at our cost. Idempotent on the run's key: the primary key
 * decides, and a refused run's row keeps the run uncounted. Never throws;
 * returns whether this call wrote the row.
 */
export async function recordOurCostRun(input: OurCostRunInput): Promise<boolean> {
  try {
    if (!dbConfigured) return false;
    const inserted = await db
      .insert(promptHandoffs)
      .values({
        id: ourCostRunId(input.userId, input.runKey),
        prompt: "",
        source: OUR_COST_RUN_SOURCE,
        user_id: input.userId,
        project_id: null,
        payload: payloadOf(input),
      })
      .onConflictDoNothing({ target: promptHandoffs.id })
      .returning({ id: promptHandoffs.id });
    return inserted.length > 0;
  } catch (error) {
    console.error("[our-cost-guard] Could not record a run at our cost; the guard misses it:", {
      versionId: input.versionId,
      reason: input.reason,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** The limit's reopening time: the oldest of the last `limit` runs plus the window. */
function limitOf(times: number[], limit: number): { runs: number; reopensAt: Date } | null {
  if (times.length < limit) return null;
  const sorted = [...times].sort((a, b) => a - b);
  return { runs: sorted.length, reopensAt: new Date(sorted[sorted.length - limit]! + OUR_COST_GUARD_WINDOW_MS) };
}

/**
 * Admits a fixer run that will be at our cost, under an advisory lock per
 * account, so runs started at the same time are counted one after the other.
 * With `reserve` the admitted run is counted at once (its later
 * {@link recordOurCostRun} is the same row); a run that then does not end at
 * our cost gives it back ({@link releaseOurCostRun}). Without it the run is
 * only checked, for a caller whose runs are already one at a time per account
 * and whose stop is recorded later (the postchecks chain).
 * A run already counted is admitted again. At a limit the refusal is
 * journaled under the run's own id and returned. Fail-open: null on error.
 */
export async function admitOurCostRun(
  input: OurCostRunInput & { reserve: boolean },
  now = new Date(),
): Promise<OurCostGuardRefusal | null> {
  try {
    if (!dbConfigured) return null;
    const runId = ourCostRunId(input.userId, input.runKey);
    const since = new Date(now.getTime() - OUR_COST_GUARD_WINDOW_MS);
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${OUR_COST_PREFIX}${input.userId}`}, 0))`);
      const rows = await tx
        .select({
          id: promptHandoffs.id,
          source: promptHandoffs.source,
          createdAt: promptHandoffs.created_at,
          payload: promptHandoffs.payload,
        })
        .from(promptHandoffs)
        .where(
          and(
            eq(promptHandoffs.user_id, input.userId),
            like(promptHandoffs.id, `${OUR_COST_PREFIX}%`),
            or(
              eq(promptHandoffs.id, runId),
              and(
                eq(promptHandoffs.source, OUR_COST_RUN_SOURCE),
                gt(promptHandoffs.created_at, since),
                isNull(promptHandoffs.consumed_at),
              ),
            ),
          ),
        );
      const own = rows.find((row) => row.id === runId);
      if (own?.source === OUR_COST_RUN_SOURCE) return null;
      const counted = rows.filter((row) => row.id !== runId && row.source === OUR_COST_RUN_SOURCE);
      const timeOf = (row: { createdAt: Date | string | null }) => new Date(row.createdAt ?? 0).getTime();
      const versionTimes = counted
        .filter((row) => (row.payload as { versionId?: unknown } | null)?.versionId === input.versionId)
        .map(timeOf);
      const version = limitOf(versionTimes, OUR_COST_GUARD_PER_VERSION);
      const account = version ? null : limitOf(counted.map(timeOf), OUR_COST_GUARD_PER_ACCOUNT);
      const refusal: OurCostGuardRefusal | null = version
        ? { scope: "version", ...version }
        : account
          ? { scope: "account", ...account }
          : null;
      if (refusal) {
        await tx
          .insert(promptHandoffs)
          .values({
            id: runId,
            prompt: "",
            source: OUR_COST_REFUSED_SOURCE,
            user_id: input.userId,
            project_id: null,
            payload: payloadOf(input, { scope: refusal.scope, runs: refusal.runs }),
          })
          .onConflictDoNothing({ target: promptHandoffs.id });
        return refusal;
      }
      if (!input.reserve) return null;
      if (own) {
        // Refused before; the limit allows it now, so the same row counts it.
        await tx
          .update(promptHandoffs)
          .set({ source: OUR_COST_RUN_SOURCE, created_at: now, consumed_at: null, payload: payloadOf(input) })
          .where(eq(promptHandoffs.id, runId));
        return null;
      }
      await tx
        .insert(promptHandoffs)
        .values({
          id: runId,
          prompt: "",
          source: OUR_COST_RUN_SOURCE,
          user_id: input.userId,
          project_id: null,
          payload: payloadOf(input),
        })
        .onConflictDoNothing({ target: promptHandoffs.id });
      return null;
    });
  } catch (error) {
    console.error("[our-cost-guard] Guard unavailable; the run goes ahead (fail-open):", {
      versionId: input.versionId,
      reason: input.reason,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Gives back a reserved run that did not end at our cost (the fixer delivered
 * a repair the customer is charged for as usual, or the code was refused).
 * Never throws.
 */
export async function releaseOurCostRun(input: { userId: string; runKey: string }, now = new Date()): Promise<void> {
  try {
    if (!dbConfigured) return;
    await db
      .update(promptHandoffs)
      .set({
        consumed_at: now,
        payload: sql`coalesce(${promptHandoffs.payload}, '{}'::jsonb) || ${JSON.stringify({
          releasedAt: now.toISOString(),
        })}::jsonb`,
      })
      .where(
        and(
          eq(promptHandoffs.id, ourCostRunId(input.userId, input.runKey)),
          eq(promptHandoffs.source, OUR_COST_RUN_SOURCE),
          isNull(promptHandoffs.consumed_at),
        ),
      );
  } catch (error) {
    console.error("[our-cost-guard] Could not give back a reserved run; it counts until the window passes:", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
