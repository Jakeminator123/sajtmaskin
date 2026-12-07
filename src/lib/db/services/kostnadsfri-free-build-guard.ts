import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { isFreeGenerationModelTier } from "@/lib/credits/pricing";
import type { db } from "@/lib/db/client";
import { engineMessages, generationBillings, kostnadsfriPages } from "@/lib/db/schema";
import { QUICK_BUILDER_CAMPAIGN_PHASES } from "@/lib/kostnadsfri/quick-builder-campaign";

/**
 * Cost guards for campaign-free builds in builders opened from the mail's own
 * direct link (decision D5, 2026-12-07; the marker's `origin: "mail"`).
 * They are a backstop against runaway cost and abuse, not a limit on normal
 * use: every recipient keeps the first build plus the other free changes as
 * long as the day's total stays under the cap.
 *
 * - Only Låg, Mellan and Hög are free (`isFreeGenerationModelTier`). Since
 *   2026-12-07 that rule holds for every campaign-free build, on every path:
 *   the credit gate passes the run's tier to the policy, and the follow-up
 *   stream's `kostnadsfriQuickTierLocked` keeps a direct-link builder out of
 *   the gate above Hög.
 * - `KOSTNADSFRI_DAILY_FREE_BUILDS` caps those builds per Stockholm day across
 *   all invitations (default 150, `0` = free direct-link builds off, anything
 *   else invalid = default).
 * - At most three failed free attempts per invitation.
 *
 * Both counters count customer turns, not finalized versions: the follow-up
 * stream writes a build's user row only after the credit gate let it in, so an
 * aborted, failed or ineligible run is counted as well (it cost provider
 * tokens) and a build still running counts toward the day. Answers to an
 * integration question write their row before the gate and count too.
 *
 * The classic campaign path (password, guide, login, and the quick proposal the
 * password leads to) carries no origin and is never counted or capped; only the
 * tier rule applies there.
 */

export type QuickFreeBuildBlock = "disabled" | "tier" | "failed_attempts" | "daily_cap";

export const KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT = 150;
export const KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS = 3;

type GuardTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Read directly from the environment so the guard does not depend on config.ts. */
export function readKostnadsfriDailyFreeBuildLimit(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.KOSTNADSFRI_DAILY_FREE_BUILDS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT;
}

/** Precedence: disabled > tier > failed_attempts > daily_cap. */
export function decideQuickFreeBuildBlock(input: {
  limit: number;
  usedToday: number;
  failedAttempts: number;
  modelTier?: string | null;
}): QuickFreeBuildBlock | null {
  if (input.limit <= 0) return "disabled";
  if (input.modelTier && !isFreeGenerationModelTier({ modelId: input.modelTier })) return "tier";
  if (input.failedAttempts >= KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS) return "failed_attempts";
  if (input.usedToday >= input.limit) return "daily_cap";
  return null;
}

const STOCKHOLM_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Stockholm",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function stockholmWallClock(instant: number): { date: string; time: string } {
  const parts = Object.fromEntries(STOCKHOLM_DAY.formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/**
 * The instant Stockholm's current calendar day began. Sweden is UTC+1 or UTC+2
 * and switches at 02:00/03:00, so midnight always exists with one of the two
 * offsets.
 */
export function stockholmDayStart(now: Date = new Date()): Date {
  const { date } = stockholmWallClock(now.getTime());
  const [year, month, day] = date.split("-").map(Number);
  const utcMidnight = Date.UTC(year, month - 1, day);
  for (const offsetHours of [1, 2]) {
    const candidate = utcMidnight - offsetHours * 3_600_000;
    const wall = stockholmWallClock(candidate);
    if (wall.date === date && wall.time === "00:00") return new Date(candidate);
  }
  return new Date(utcMidnight - 3_600_000);
}

function toCount(rows: Array<{ count: number | string }>): number {
  return Number(rows[0]?.count ?? 0);
}

/** Chats of builders opened from the mail's own link (`extra_data.quickBuilder.origin = "mail"`). */
function mailQuickBuilderChatIds() {
  return sql`(select ${kostnadsfriPages.extra_data} -> 'quickBuilder' ->> 'chatId' from ${kostnadsfriPages} where ${kostnadsfriPages.extra_data} -> 'quickBuilder' ->> 'origin' = 'mail')`;
}

/**
 * Builds admitted since Stockholm midnight in direct-link builders, across all
 * invitations: one customer user row per admitted build, whatever its outcome.
 */
export async function countQuickFreeBuildsToday(tx: GuardTransaction, now: Date = new Date()): Promise<number> {
  return toCount(await tx
    .select({ count: sql<number | string>`count(*)` })
    .from(engineMessages)
    .where(and(
      eq(engineMessages.role, "user"),
      gte(engineMessages.createdAt, stockholmDayStart(now)),
      sql`${engineMessages.chatId} in ${mailQuickBuilderChatIds()}`,
    )));
}

/**
 * Turns in the invitation's marker chat that did not end in a kept free build:
 * user rows minus the quick slots the chat's versions still hold. A version
 * holds a slot while its billing row carries the entitlement and a
 * `quick_followup_*` phase, also while verification is pending. Production
 * writes `free_generation_eligible = false` for those rows, so the flag cannot
 * tell them apart. A released attempt keeps its billing row but loses the slot
 * (`campaign_entitlement_id` null), and post-processing markers never hold one,
 * so neither counts as kept.
 *
 * Conservative on purpose: a turn that never asked for a build (an answer to an
 * integration question, a plan-mode turn paid with credits) or a paid run also
 * counts as failed. All of them cost a turn; at most they end the free changes
 * early, never a paid run.
 */
export async function countFailedQuickFreeAttempts(tx: GuardTransaction, chatId: string): Promise<number> {
  const turns = toCount(await tx
    .select({ count: sql<number | string>`count(*)` })
    .from(engineMessages)
    .where(and(eq(engineMessages.chatId, chatId), eq(engineMessages.role, "user"))));
  const kept = toCount(await tx
    .select({ count: sql<number | string>`count(*)` })
    .from(generationBillings)
    .where(and(
      eq(generationBillings.chat_id, chatId),
      sql`${generationBillings.campaign_entitlement_id} is not null`,
      inArray(generationBillings.campaign_phase, [...QUICK_BUILDER_CAMPAIGN_PHASES]),
    )));
  return Math.max(0, turns - kept);
}
