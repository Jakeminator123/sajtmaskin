import { and, eq, gte, sql } from "drizzle-orm";
import { isFreeGenerationModelTier } from "@/lib/credits/pricing";
import type { db } from "@/lib/db/client";
import { engineMessages, generationBillings, kostnadsfriPages } from "@/lib/db/schema";

/**
 * Cost guards for campaign-free builds in builders opened from the mail's own
 * direct link (owner decision D5, 2026-12-07; the marker's `origin: "mail"`).
 * They are a backstop against runaway cost and abuse, not a limit on normal
 * use: every recipient keeps the first build plus the other free changes as
 * long as the day's total stays under the cap.
 *
 * - Only Låg, Mellan and Hög are free (`isFreeGenerationModelTier`). The tier
 *   reaches the policy through `kostnadsfriQuickTierLocked`, called by the
 *   follow-up stream before the credit gate.
 * - `KOSTNADSFRI_DAILY_FREE_BUILDS` caps those builds per Stockholm day across
 *   all invitations (default 150, `0` = free direct-link builds off, anything
 *   else invalid = default).
 * - At most three failed free attempts per invitation.
 *
 * Both counters count at admission, not at finalize: the follow-up stream
 * writes the customer's user row only after the credit gate let the build in,
 * so an aborted, failed or ineligible run is counted as well (it cost provider
 * tokens) and a build still running counts toward the day.
 *
 * The classic campaign path (password, guide, login, and the quick proposal the
 * password leads to) carries no origin and is never counted or blocked.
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
 * Admitted builds in the invitation's marker chat that did not end in a kept
 * version: user rows minus billed versions. A released quick attempt keeps its
 * billing row but loses the slot (`campaign_entitlement_id` null with the
 * entitlement id in the breakdown), so it counts as failed. Post-processing
 * markers that never had a customer turn (`free_generation_eligible = false`)
 * are left out.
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
      sql`${generationBillings.free_generation_eligible} = true`,
      sql`not (${generationBillings.campaign_entitlement_id} is null and (${generationBillings.price_breakdown} ->> 'quickBuilderEntitlementId') is not null)`,
    )));
  return Math.max(0, turns - kept);
}
