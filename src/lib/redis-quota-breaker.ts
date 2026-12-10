/**
 * In-process breaker for Upstash's request quota (REDISTÅL, 2026-12-11).
 *
 * When the database has spent its request quota, every command fails with
 * `ERR max requests limit exceeded` until the period turns or the plan is
 * raised. Asking again on every request only waits for the same refusal and
 * logs it once more. After that error this process skips the client for
 * `REDIS_QUOTA_BREAKER_MS`, and each caller takes the path it already takes
 * when Redis fails: a closed path stays closed, an open path falls back as
 * before. The first call after the pause asks Redis again.
 *
 * One breaker per client, because the REST client (`UPSTASH_REDIS_REST_URL`)
 * and the TCP client (`REDIS_URL`) may point at different databases. Nothing
 * is persisted and no other service is involved. Only the quota error opens
 * it; any other Redis error is handled by the caller exactly as before.
 */

export type RedisClientKind = "rest" | "tcp";

export const REDIS_QUOTA_BREAKER_MS = 60_000;

// Upstash: "ERR max requests limit exceeded. Limit: 500000, Usage: 500000"
// (older plans: "max daily request limit exceeded").
const QUOTA_ERROR = /max (?:daily |monthly )?requests? limit exceeded/i;

const openUntil = new Map<RedisClientKind, number>();
const lastLogAt = new Map<string, number>();

function errorText(error: unknown, depth = 0): string {
  if (depth > 2 || error === null || error === undefined) return "";
  if (typeof error === "string") return error;
  if (error instanceof Error) return `${error.message} ${errorText(error.cause, depth + 1)}`;
  return "";
}

export function isRedisQuotaError(error: unknown): boolean {
  return QUOTA_ERROR.test(errorText(error));
}

/** Opens the breaker for `kind` when `error` is the quota refusal. Returns whether it did. */
export function noteRedisFailure(kind: RedisClientKind, error: unknown, now = Date.now()): boolean {
  if (!isRedisQuotaError(error)) return false;
  openUntil.set(kind, now + REDIS_QUOTA_BREAKER_MS);
  return true;
}

export function redisBreakerOpen(kind: RedisClientKind, now = Date.now()): boolean {
  const until = openUntil.get(kind);
  if (until === undefined) return false;
  if (until > now) return true;
  openUntil.delete(kind);
  return false;
}

/** At most one log line per `key` and breaker window, so an outage does not flood the log. */
export function shouldLogRedisFailure(key: string, now = Date.now()): boolean {
  const last = lastLogAt.get(key);
  if (last !== undefined && now - last < REDIS_QUOTA_BREAKER_MS) return false;
  lastLogAt.set(key, now);
  return true;
}

/** A short, single-line reason for the log. Upstash echoes the command (keys included) after it. */
export function redisFailureReason(error: unknown): string {
  return errorText(error).split(/, command was:/i)[0].replace(/\s+/g, " ").trim().slice(0, 160);
}

/** @internal Test-only reset. */
export function resetRedisQuotaBreakerForTests(): void {
  openUntil.clear();
  lastLogAt.clear();
}
