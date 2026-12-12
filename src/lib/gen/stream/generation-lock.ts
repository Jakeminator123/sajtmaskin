/**
 * Cross-instance "one codegen stream at a time" lock per chatId.
 *
 * Verify/repair already serialize per versionId via `engine_version_jobs`.
 * Codegen has no chat-level mutex — two tabs (or two serverless instances)
 * can both stream and persist versions. This lock closes that door for the
 * duration of the HTTP/SSE response, and the build renews it for as long as
 * the route may run, so a long build never loses it to its TTL.
 *
 * Account admission also serializes create/follow-up across distinct chats.
 * Account locks require Redis in production; the memory fallback is for local
 * development/tests. Legacy chat-only locks retain their existing fallback.
 */

import { randomUUID } from "node:crypto";
import { REDIS_KEY_PREFIX } from "@/lib/config";
import { getRedis } from "@/lib/data/redis";
import { ENGINE_ROUTE_BUDGET_SECONDS } from "@/lib/gen/defaults";
import { keepGenerationCleanupAlive } from "./generation-work";

/**
 * The build's chat lock lives this long without renewal. A live build renews
 * it every `CHAT_GENERATION_LOCK_RENEW_MS` (only while it still owns it), so a
 * build that runs the route's whole `maxDuration` keeps it. A process that
 * dies stops renewing, and the chat is free again within this TTL.
 */
export const CHAT_GENERATION_LOCK_TTL_SECONDS = 3 * 60;
/** A third of the TTL: two renewals in a row may fail before the lock lapses. */
export const CHAT_GENERATION_LOCK_RENEW_MS = 60_000;
/**
 * Renewal stops this long after the lock was taken: the build routes'
 * `maxDuration` (`ENGINE_ROUTE_BUDGET_SECONDS`, the manifest value that
 * `route-timeouts:sync` writes into both route files). The platform ends the
 * invocation (and its `after()` cleanup) there, counted from the request, which
 * started before the lock. A lock that is never released in a process that
 * lives on is therefore free at the latest this long plus one TTL after it was
 * taken.
 */
export const CHAT_GENERATION_LOCK_RENEW_FOR_MS = ENGINE_ROUTE_BUDGET_SECONDS * 1000;
// Admission includes pre-stream work and cleanup. This exceeds the deployed
// create/follow-up route ceiling (ENGINE_ROUTE_BUDGET_SECONDS; the test holds
// it above). Expiry is the crash-recovery backstop; ordinary cancellation
// releases after tracked billing/finalize cleanup.
export const USER_GENERATION_LOCK_TTL_SECONDS = 20 * 60;

export type ChatGenerationLock = {
  chatId: string;
  token: string;
  scope?: "user";
};

export type AcquireChatGenerationLockResult =
  | { status: "acquired"; lock: ChatGenerationLock }
  | { status: "held" }
  | { status: "unavailable" };

export function chatGenerationLockFailureResponse(
  status: "held" | "unavailable",
  extras?: { chatId?: string; scope?: "user" },
): Response {
  const chatId = extras?.chatId?.trim();
  if (status === "held") {
    return new Response(
      JSON.stringify({
        error: "generation_in_progress",
        reason: "generation_in_progress",
        message: extras?.scope === "user"
          ? "En generation pågår redan för ditt konto. Vänta tills den är klar."
          : "En generation pågår redan för den här sajten. Vänta tills den är klar.",
        ...(chatId ? { chatId } : {}),
      }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(
    JSON.stringify({
      error: "generation_lock_unavailable",
      reason: "generation_lock_unavailable",
      message: "Kunde inte starta generationen just nu. Försök igen om en stund.",
      ...(chatId ? { chatId } : {}),
    }),
    { status: 503, headers: { "content-type": "application/json" } },
  );
}

const REDIS_LOCK_PREFIX = `${REDIS_KEY_PREFIX}generation-lock:`;
// Development and Preview share DEV users/credits. The entitlement mutex must
// not inherit the runtime/cache environment prefix, so both coordinate.
// Deployment prerequisite: every deployment sharing those entitlements must
// point getRedis() at the SAME Redis instance/logical database (REDIS_URL or
// REDIS_HOST/REDIS_PASSWORD). The separate Upstash rate-limiter is not this lock
// backend. A common key cannot coordinate independently configured Redis stores.
const USER_GENERATION_LOCK_PREFIX = "sajtmaskin:shared-entitlement:user-generation-lock:";

type MemoryLock = { token: string; expiresAt: number };
const memoryLocks = new Map<string, MemoryLock>();

function redisKey(chatId: string, scope?: "user"): string {
  return scope === "user"
    ? `${USER_GENERATION_LOCK_PREFIX}${encodeURIComponent(chatId)}`
    : `${REDIS_LOCK_PREFIX}${encodeURIComponent(chatId)}`;
}

function pruneMemoryLock(chatId: string): MemoryLock | undefined {
  const current = memoryLocks.get(chatId);
  if (!current) return undefined;
  if (current.expiresAt <= Date.now()) {
    memoryLocks.delete(chatId);
    return undefined;
  }
  return current;
}

/** The build's lock: held, and renewed, until the build releases it. */
export async function acquireChatGenerationLock(
  chatId: string,
): Promise<AcquireChatGenerationLockResult> {
  const result = await acquireGenerationLock(chatId);
  if (result.status === "acquired") keepBuildLockAlive(result.lock);
  return result;
}

/** Serialize paid work across every chat belonging to the verified account. */
export async function acquireUserGenerationLock(
  userId: string,
): Promise<AcquireChatGenerationLockResult> {
  return acquireGenerationLock(userId, "user");
}

async function acquireGenerationLock(
  chatId: string,
  scope?: "user",
  ttlSeconds?: number,
): Promise<AcquireChatGenerationLockResult> {
  const trimmed = chatId.trim();
  if (!trimmed) return { status: "unavailable" };
  const token = randomUUID();
  const lock: ChatGenerationLock = { chatId: trimmed, token, ...(scope ? { scope } : {}) };
  const key = redisKey(trimmed, scope);
  const ttl = ttlSeconds ?? (scope ? USER_GENERATION_LOCK_TTL_SECONDS : CHAT_GENERATION_LOCK_TTL_SECONDS);
  const redis = getRedis();
  if (redis) {
    try {
      const ok = await redis.set(
        key,
        token,
        "EX",
        ttl,
        "NX",
      );
      if (ok === "OK") return { status: "acquired", lock };
      return { status: "held" };
    } catch {
      // Redis is the cross-instance mutex. Do not fall through to the
      // in-process map (another instance may hold the Redis lock). Do not
      // pretend a generation is already running either — callers map this
      // to 503 so the user can retry.
      return { status: "unavailable" };
    }
  }
  // Local development/tests may use memory; deployed admission must never
  // silently permit independent workers when the durable mutex is missing.
  if (scope && (process.env.NODE_ENV === "production" ||
      process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview")) {
    return { status: "unavailable" };
  }
  if (pruneMemoryLock(key)) return { status: "held" };
  memoryLocks.set(key, {
    token,
    expiresAt: Date.now() + ttl * 1000,
  });
  return { status: "acquired", lock };
}

/**
 * Read only: whether a build, or a writer's short claim, holds the chat's lock
 * right now. Takes nothing. A Redis error answers true, so a caller that must
 * not start work beside a build treats a lock it cannot read as held.
 */
export async function isChatGenerationLockHeld(chatId: string): Promise<boolean> {
  const trimmed = chatId.trim();
  if (!trimmed) return false;
  const key = redisKey(trimmed);
  const redis = getRedis();
  if (redis) {
    try {
      return (await redis.exists(key)) > 0;
    } catch {
      return true;
    }
  }
  return Boolean(pruneMemoryLock(key));
}

const RELEASE_IF_OWNER_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
const RENEW_IF_OWNER_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("expire", KEYS[1], ARGV[2]) else return 0 end';

const buildLockRenewals = new Map<string, ReturnType<typeof setInterval>>();

function stopRenewing(token: string): void {
  const timer = buildLockRenewals.get(token);
  if (!timer) return;
  clearInterval(timer);
  buildLockRenewals.delete(token);
}

/**
 * Give a build's chat lock a fresh TTL, only while `lock` still owns it.
 * Returns false when someone else holds the key or it is gone (released,
 * stopped, expired): nothing is extended then. A Redis error counts as still
 * owned, so the next renewal tries again; the TTL is the backstop.
 */
export async function renewChatGenerationLock(lock: ChatGenerationLock): Promise<boolean> {
  const key = redisKey(lock.chatId, lock.scope);
  const redis = getRedis();
  if (redis) {
    try {
      const renewed = await redis.eval(
        RENEW_IF_OWNER_SCRIPT,
        1,
        key,
        lock.token,
        String(CHAT_GENERATION_LOCK_TTL_SECONDS),
      );
      return renewed !== 0;
    } catch {
      return true;
    }
  }
  const current = pruneMemoryLock(key);
  if (current?.token !== lock.token) return false;
  current.expiresAt = Date.now() + CHAT_GENERATION_LOCK_TTL_SECONDS * 1000;
  return true;
}

/**
 * Renew the build's lock while this process runs the build, as
 * `preview-start-lock.ts` does. Stops on release, when the lock is no longer
 * ours, or after `CHAT_GENERATION_LOCK_RENEW_FOR_MS`. The timer is unref'd: it
 * never keeps a process or an invocation alive by itself.
 */
function keepBuildLockAlive(lock: ChatGenerationLock): void {
  const renewUntil = Date.now() + CHAT_GENERATION_LOCK_RENEW_FOR_MS;
  const timer = setInterval(() => {
    if (Date.now() > renewUntil) {
      stopRenewing(lock.token);
      return;
    }
    void renewChatGenerationLock(lock).then((owned) => {
      if (!owned) stopRenewing(lock.token);
    });
  }, CHAT_GENERATION_LOCK_RENEW_MS);
  (timer as { unref?: () => void }).unref?.();
  buildLockRenewals.set(lock.token, timer);
}

/**
 * How long a writer that is not a build may hold the chat lock. The save takes
 * milliseconds; this is only the backstop if the writer dies mid-save, short so
 * the chat's builds are not blocked for the build TTL.
 */
export const CHAT_WRITE_LOCK_TTL_SECONDS = 60;

export type ChatWriteLockResult<T> = { status: "written"; value: T } | { status: "held" };

/**
 * The one gate for every writer that is not a build: Alina's quick edit,
 * restoring a version, saving files in place, and finalize-design's F3 fork
 * and approval. A build saves its version from the base it read when it
 * started, so a write that lands while it runs is missing from the newest
 * version.
 *
 * The writer takes the build's own lock around its save. `SET NX` checks and
 * claims in one Redis command, so no build can start (and read its base)
 * between the check and the save. A build already holding the lock gives
 * `held` with nothing written; callers answer with the build's 409
 * `generation_in_progress` (`chatGenerationLockFailureResponse("held")`). A
 * second writer at the same moment gets the same answer, and a build that
 * starts during the save gets its usual 409. A Redis error writes without the
 * lock, as the read-only check before did: an unreachable Redis also stops
 * every new build at admission (503).
 */
export async function withChatWriteLock<T>(
  chatId: string,
  write: () => Promise<T>,
): Promise<ChatWriteLockResult<T>> {
  const claim = await acquireGenerationLock(chatId, undefined, CHAT_WRITE_LOCK_TTL_SECONDS);
  if (claim.status === "held") return { status: "held" };
  try {
    return { status: "written", value: await write() };
  } finally {
    if (claim.status === "acquired") await releaseChatGenerationLock(claim.lock);
  }
}

export async function releaseChatGenerationLock(
  lock: ChatGenerationLock,
): Promise<void> {
  stopRenewing(lock.token);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.eval(
        RELEASE_IF_OWNER_SCRIPT,
        1,
        redisKey(lock.chatId, lock.scope),
        lock.token,
      );
    } catch {
      // Best-effort; TTL is the backstop.
    }
  }
  const key = redisKey(lock.chatId, lock.scope);
  const current = memoryLocks.get(key);
  if (current?.token === lock.token) memoryLocks.delete(key);
}

/**
 * Hold the lock for as long as an SSE body is being consumed. JSON error
 * responses release immediately. Safe to call with `lock === null`.
 */
export function bindChatGenerationLockToResponse(
  response: Response,
  lock: ChatGenerationLock | null,
  options: { retainOnFailure?: boolean; signal?: AbortSignal; workComplete?: Promise<void> } = {},
): Response {
  if (!lock) return response;
  let released = false;
  let releasing: Promise<void> = Promise.resolve();
  const releaseOnce = (handlerFinished = false) => {
    if (released) return;
    // Without execution tracking, an abort is not proof that billing stopped.
    if (options.signal?.aborted && !options.workComplete && !handlerFinished) return;
    released = true;
    const release = () => releaseChatGenerationLock(lock);
    releasing = options.workComplete ? options.workComplete.then(release, release) : release();
  };
  const contentType = response.headers.get("content-type") ?? "";
  const isSse = contentType.includes("text/event-stream");
  if (!isSse || !response.body) {
    releaseOnce(true);
    keepGenerationCleanupAlive(releasing);
    return response;
  }

  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
    },
    flush() {
      releaseOnce();
    },
  });
  const delivered = response.body.pipeTo(transform.writable).catch(() => {
    // Read-side cancellation is not execution completion. A tracked engine
    // releases after cleanup; unknown streams conservatively keep the TTL.
    if (options.workComplete || !options.retainOnFailure) releaseOnce();
  });
  // The response ending, or the client leaving, must not freeze the release
  // halfway: keep the invocation alive until the lock is actually free.
  keepGenerationCleanupAlive(delivered.then(() => releasing));

  return new Response(transform.readable, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

/**
 * Admission outlives canceled response readers until the engine's complete
 * finalize/billing execution finishes. TTL covers crashes or untracked streams.
 */
export function bindUserGenerationLockToResponse(
  response: Response,
  lock: ChatGenerationLock | null,
  signal?: AbortSignal,
  workComplete?: Promise<void>,
): Response {
  return bindChatGenerationLockToResponse(response, lock, {
    retainOnFailure: true, signal, workComplete,
  });
}

/** Testhjälp. */
export function resetChatGenerationLocksForTests(): void {
  memoryLocks.clear();
  for (const timer of buildLockRenewals.values()) clearInterval(timer);
  buildLockRenewals.clear();
}
