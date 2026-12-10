import { afterEach, describe, expect, it } from "vitest";
import {
  isRedisQuotaError,
  noteRedisFailure,
  REDIS_QUOTA_BREAKER_MS,
  redisBreakerOpen,
  redisFailureReason,
  resetRedisQuotaBreakerForTests,
  shouldLogRedisFailure,
} from "./redis-quota-breaker";

const PRODUCTION_ERROR =
  "Command failed: ERR max requests limit exceeded. Limit: 500000, Usage: 500000";

afterEach(() => resetRedisQuotaBreakerForTests());

describe("redis-quota-breaker", () => {
  it("recognises Upstash's quota refusal, also as a cause, and nothing else", () => {
    expect(isRedisQuotaError(new Error(PRODUCTION_ERROR))).toBe(true);
    expect(isRedisQuotaError(new Error("ERR max daily request limit exceeded"))).toBe(true);
    expect(isRedisQuotaError(new Error("wrapped", { cause: new Error(PRODUCTION_ERROR) }))).toBe(true);
    expect(isRedisQuotaError(new Error("fetch failed"))).toBe(false);
    expect(isRedisQuotaError(new Error("ERR max concurrent connections exceeded"))).toBe(false);
    expect(isRedisQuotaError(undefined)).toBe(false);
  });

  it("opens only on the quota error, per client, and closes after the window", () => {
    expect(noteRedisFailure("rest", new Error("fetch failed"), 1_000)).toBe(false);
    expect(redisBreakerOpen("rest", 1_000)).toBe(false);

    expect(noteRedisFailure("rest", new Error(PRODUCTION_ERROR), 1_000)).toBe(true);
    expect(redisBreakerOpen("rest", 1_000 + REDIS_QUOTA_BREAKER_MS - 1)).toBe(true);
    expect(redisBreakerOpen("tcp", 1_000)).toBe(false);
    expect(redisBreakerOpen("rest", 1_000 + REDIS_QUOTA_BREAKER_MS)).toBe(false);
  });

  it("lets one log line through per key and window", () => {
    expect(shouldLogRedisFailure("a", 0)).toBe(true);
    expect(shouldLogRedisFailure("a", 1)).toBe(false);
    expect(shouldLogRedisFailure("b", 1)).toBe(true);
    expect(shouldLogRedisFailure("a", REDIS_QUOTA_BREAKER_MS)).toBe(true);
  });

  it("logs the reason without the command Upstash echoes (keys hold client ids)", () => {
    const reason = redisFailureReason(
      new Error(`${PRODUCTION_ERROR}, command was: ["evalsha","x","sajtmaskin:prod:ratelimit:ip:203.0.113.1"]`),
    );
    expect(reason).toContain("max requests limit exceeded");
    expect(reason).not.toContain("203.0.113.1");
  });
});
