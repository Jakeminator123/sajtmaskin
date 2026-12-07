import { Redis } from "@upstash/redis";
import { REDIS_KEY_PREFIX } from "@/lib/config";
import { recordLlmUsage } from "@/lib/observability/llm-usage";

/**
 * Daily cost caps for Alina's spoken replies (H30, owner decision 2026-12-07:
 * «motsvarande typ 5 USD som kostnadstak eller liknande för respektive
 * användare och dag»).
 *
 * Each reply is charged in cents with the talserver's own reservation formula
 * (`scripts/alina/server.py`, `prepare_render`: at least 0.02 USD, 1 USD per 1,000
 * characters). Two Upstash buckets per UTC day: the account's own
 * (`ALINA_USER_DAILY_USD`, default 5) and one for all accounts together
 * (`ALINA_GLOBAL_DAILY_USD`, default 10). The account's bucket is checked
 * first, the shared one last, and both are charged in one atomic script, so a
 * refused reply spends nothing. 0 closes a bucket. Administrators are never
 * charged; the route logs their speech all the same.
 *
 * The campaign mail's page (H30 PR B) has its own bucket per page and UTC day
 * (`ALINA_CAMPAIGN_PAGE_DAILY_USD`, default 1) in place of the account's, in
 * the same script and before the shared one.
 *
 * Like H04's guest caps this fails closed: when the counter cannot be read the
 * customer gets text. A local run without Upstash counts in memory.
 */

export const ALINA_SPEECH_MAX_CHARS = 450;
export const ALINA_SPEECH_DEFAULT_USER_USD = 5;
export const ALINA_SPEECH_DEFAULT_GLOBAL_USD = 10;
export const ALINA_SPEECH_DEFAULT_CAMPAIGN_USD = 1;

const MIN_CENTS = 2;
const TTL_SECONDS = 2 * 24 * 60 * 60;
const REDIS_TIMEOUT_MS = 2_000;

export type AlinaSpeechRefusal = "user_cap" | "campaign_cap" | "global_cap" | "unavailable";
export type AlinaSpeechDecision = { ok: true } | { ok: false; reason: AlinaSpeechRefusal };

/** Characters as the talserver counts them (Python `len`: code points). */
export function alinaSpeechChars(text: string): number {
  return Array.from(text).length;
}

/** The talserver's voice reservation for one reply, in whole cents (rounded up). */
export function alinaSpeechCostCents(text: string): number {
  return Math.max(MIN_CENTS, Math.ceil(alinaSpeechChars(text) / 10));
}

/**
 * The name a customer's welcome sends: the first word, at most 45 code
 * points. `welcome()` in server.py keeps at most this word (Python splits on
 * more whitespace), or falls back to the shorter neutral greeting.
 */
export function alinaWelcomeName(name: string): string {
  return Array.from(name.trim().split(/\s+/)[0] ?? "").slice(0, 45).join("");
}

/** The welcome charged for `alinaWelcomeName(name)`: never shorter than the talserver's. */
export function alinaWelcomeText(name: string): string {
  const first = alinaWelcomeName(name);
  return `Hej${first ? " " + first : ""}! Jag heter Alina. Vad vill du skapa idag?`;
}

function capCents(raw: string | undefined, fallbackUsd: number): number {
  const value = raw?.trim();
  // A value that is not a plain amount keeps the default rather than lifting the cap.
  return Math.round((value && /^\d+(\.\d{1,2})?$/.test(value) ? Number(value) : fallbackUsd) * 100);
}

export function alinaSpeechCaps(): { userCents: number; campaignCents: number; globalCents: number } {
  return {
    userCents: capCents(process.env.ALINA_USER_DAILY_USD, ALINA_SPEECH_DEFAULT_USER_USD),
    campaignCents: capCents(process.env.ALINA_CAMPAIGN_PAGE_DAILY_USD, ALINA_SPEECH_DEFAULT_CAMPAIGN_USD),
    globalCents: capCents(process.env.ALINA_GLOBAL_DAILY_USD, ALINA_SPEECH_DEFAULT_GLOBAL_USD),
  };
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function keys(day: string) {
  const base = `sajtmaskin:${REDIS_KEY_PREFIX.replace(/:$/, "")}:alina-speech:${day}`;
  return { base, global: `${base}:global`, capped: `${base}:capped` };
}

/**
 * The own bucket a reply is charged to before the shared one: an account's
 * (`user:<id>`) or a campaign page's (`campaign:<slug>`). `member` is what the
 * day's capped set counts for `/admin/alina`.
 */
type OwnBucket = { key: string; member: string; capCents: number; refusal: "user_cap" | "campaign_cap" };

function userBucket(day: string, userId: string): OwnBucket {
  return { key: `${keys(day).base}:user:${userId}`, member: userId, capCents: alinaSpeechCaps().userCents, refusal: "user_cap" };
}

function campaignBucket(day: string, slug: string): OwnBucket {
  return { key: `${keys(day).base}:campaign:${slug}`, member: `campaign:${slug}`,
    capCents: alinaSpeechCaps().campaignCents, refusal: "campaign_cap" };
}

// 1 = the own bucket's cap (account or campaign page), 2 = the shared cap, 0 = charged to both.
const CHARGE_SCRIPT = `
local cost = tonumber(ARGV[1])
if tonumber(redis.call("GET", KEYS[1]) or "0") + cost > tonumber(ARGV[2]) then
  redis.call("SADD", KEYS[3], ARGV[4])
  redis.call("EXPIRE", KEYS[3], ARGV[5])
  return 1
end
if tonumber(redis.call("GET", KEYS[2]) or "0") + cost > tonumber(ARGV[3]) then
  return 2
end
redis.call("INCRBY", KEYS[1], cost)
redis.call("EXPIRE", KEYS[1], ARGV[5])
redis.call("INCRBY", KEYS[2], cost)
redis.call("EXPIRE", KEYS[2], ARGV[5])
return 0
`;

type Backend = {
  eval<TArgs extends unknown[], TData = unknown>(
    script: string,
    keys: string[],
    args: TArgs,
  ): Promise<TData>;
  mget<TData extends unknown[]>(...keys: string[]): Promise<TData>;
  scard(key: string): Promise<number>;
};

let cachedRedis: Backend | null = null;
let cachedRedisKey: string | null = null;
const memoryCents = new Map<string, number>();
const memoryCapped = new Map<string, Set<string>>();

function isDeployedRuntime(): boolean {
  return process.env.NODE_ENV === "production" || process.env.VERCEL === "1";
}

/** Redis, `"memory"` for a local run without Upstash, or null when deployed without it. */
function backend(): Backend | "memory" | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) return isDeployedRuntime() ? null : "memory";
  if (cachedRedis && cachedRedisKey === `${url}:${token}`) return cachedRedis;
  cachedRedis = new Redis({
    url,
    token,
    retry: false,
    signal: () => AbortSignal.timeout(REDIS_TIMEOUT_MS),
  }) as unknown as Backend;
  cachedRedisKey = `${url}:${token}`;
  return cachedRedis;
}

function memoryCharge(day: string, own: OwnBucket, cost: number, globalCap: number) {
  const key = keys(day);
  if ((memoryCents.get(own.key) ?? 0) + cost > own.capCents) {
    memoryCapped.set(day, (memoryCapped.get(day) ?? new Set()).add(own.member));
    return 1;
  }
  if ((memoryCents.get(key.global) ?? 0) + cost > globalCap) return 2;
  memoryCents.set(own.key, (memoryCents.get(own.key) ?? 0) + cost);
  memoryCents.set(key.global, (memoryCents.get(key.global) ?? 0) + cost);
  return 0;
}

function decision(code: number, own: OwnBucket): AlinaSpeechDecision {
  if (code === 0) return { ok: true };
  return { ok: false, reason: code === 1 ? own.refusal : "global_cap" };
}

async function charge(own: OwnBucket, cents: number, day: string): Promise<AlinaSpeechDecision> {
  const caps = alinaSpeechCaps();
  if (own.capCents <= 0) return { ok: false, reason: own.refusal };
  if (caps.globalCents <= 0) return { ok: false, reason: "global_cap" };
  try {
    const store = backend();
    if (!store) return { ok: false, reason: "unavailable" };
    if (store === "memory") return decision(memoryCharge(day, own, cents, caps.globalCents), own);
    const key = keys(day);
    const code = await store.eval(CHARGE_SCRIPT, [own.key, key.global, key.capped],
      [cents, own.capCents, caps.globalCents, own.member, TTL_SECONDS]);
    return decision(Number(code), own);
  } catch (error) {
    console.error("[alina-speech] Kunde inte räkna repliken:", error instanceof Error ? error.message : error);
    return { ok: false, reason: "unavailable" };
  }
}

async function peek(own: OwnBucket, day: string): Promise<AlinaSpeechDecision> {
  const caps = alinaSpeechCaps();
  if (own.capCents <= 0) return { ok: false, reason: own.refusal };
  if (caps.globalCents <= 0) return { ok: false, reason: "global_cap" };
  const key = keys(day);
  try {
    const store = backend();
    if (!store) return { ok: false, reason: "unavailable" };
    const [spent, global] = store === "memory"
      ? [memoryCents.get(own.key), memoryCents.get(key.global)]
      : await store.mget<[unknown, unknown]>(own.key, key.global);
    if (Number(spent ?? 0) + MIN_CENTS > own.capCents) return { ok: false, reason: own.refusal };
    if (Number(global ?? 0) + MIN_CENTS > caps.globalCents) return { ok: false, reason: "global_cap" };
    return { ok: true };
  } catch (error) {
    console.error("[alina-speech] Kunde inte läsa taket:", error instanceof Error ? error.message : error);
    return { ok: false, reason: "unavailable" };
  }
}

/** Charge one reply to the account and to all accounts together. */
export async function chargeAlinaSpeech(
  userId: string,
  cents: number,
  now = new Date(),
): Promise<AlinaSpeechDecision> {
  const day = utcDay(now);
  return charge(userBucket(day, userId), cents, day);
}

/** Charge one scripted reply to the campaign page's bucket, then the shared one (H30 PR B). */
export async function chargeAlinaCampaignSpeech(
  slug: string,
  cents: number,
  now = new Date(),
): Promise<AlinaSpeechDecision> {
  const day = utcDay(now);
  return charge(campaignBucket(day, slug), cents, day);
}

/** Whether the smallest reply still fits both caps; `/api/alina/config` asks this. */
export async function peekAlinaSpeech(userId: string, now = new Date()): Promise<AlinaSpeechDecision> {
  const day = utcDay(now);
  return peek(userBucket(day, userId), day);
}

/** The same for a campaign page's pass (H30 PR B). */
export async function peekAlinaCampaignSpeech(slug: string, now = new Date()): Promise<AlinaSpeechDecision> {
  const day = utcDay(now);
  return peek(campaignBucket(day, slug), day);
}

export type AlinaSpeechDay = {
  day: string;
  usedCents: number;
  userCents: number;
  campaignCents: number;
  globalCents: number;
  /** Accounts and campaign pages that reached their own cap today. */
  capped: number;
};

/** Today's shared spend and how many accounts and campaign pages hit their cap, for `/admin/alina`. Null when unreadable. */
export async function readAlinaSpeechDay(now = new Date()): Promise<AlinaSpeechDay | null> {
  const day = utcDay(now);
  const key = keys(day);
  try {
    const store = backend();
    if (!store) return null;
    const [used, capped] = store === "memory"
      ? [memoryCents.get(key.global), memoryCapped.get(day)?.size]
      : await Promise.all([store.mget<[unknown]>(key.global).then(([value]) => value), store.scard(key.capped)]);
    return { day, usedCents: Number(used ?? 0), capped: Number(capped ?? 0), ...alinaSpeechCaps() };
  } catch (error) {
    console.error("[alina-speech] Kunde inte läsa dagens förbrukning:", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * One `llm_usage` row per spoken reply, at the talserver's estimate. A
 * campaign page's reply (H30 PR B) has no user: the page's slug is in `meta.campaign`.
 */
export function recordAlinaSpeech(input: {
  text: string;
  kind: "welcome" | "reply";
  admin: boolean;
} & ({ userId: string; campaign?: never } | { campaign: string; userId?: never })): void {
  const cents = alinaSpeechCostCents(input.text);
  recordLlmUsage({
    phase: "alina_speech",
    workload: "alina_speech",
    model: "elevenlabs/eleven_multilingual_v2",
    retainWithoutTokens: true,
    userId: input.userId ?? null,
    costMicroUsd: cents * 10_000,
    meta: {
      estimated: true,
      estimatedCents: cents,
      chars: alinaSpeechChars(input.text),
      kind: input.kind,
      admin: input.admin,
      ...(input.campaign ? { campaign: input.campaign } : {}),
    },
  });
}

/** @internal Test-only reset of the in-memory counters. */
export function resetAlinaSpeechBudgetForTests(): void {
  memoryCents.clear();
  memoryCapped.clear();
  cachedRedis = null;
  cachedRedisKey = null;
}
