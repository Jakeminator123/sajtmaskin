import { afterEach, describe, expect, it, vi } from "vitest";

const distributedLimit = vi.hoisted(() => vi.fn());
const ratelimitConstructor = vi.hoisted(() => vi.fn());
const ratelimitControl = vi.hoisted(() => ({ throwOnConstruct: false }));

vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class MockRatelimit {
    static fixedWindow(maxRequests: number, window: string) {
      return { maxRequests, window };
    }

    limiter = { limit: distributedLimit };

    constructor(options: unknown) {
      ratelimitConstructor(options);
      if (ratelimitControl.throwOnConstruct) throw new Error("invalid limiter configuration");
    }

    limit(clientId: string) {
      return this.limiter.limit(clientId);
    }
  },
}));

vi.mock("@upstash/redis", () => ({
  Redis: class MockRedis {},
}));

import {
  RATE_LIMITS,
  checkRateLimit,
  consumeRateLimit,
  getClientId,
  memoryRateLimitEntryCountForTests,
  resetMemoryRateLimitStoreForTests,
  withRateLimit,
} from "./rate-limit";
import {
  REDIS_QUOTA_BREAKER_MS,
  redisBreakerOpen,
  resetRedisQuotaBreakerForTests,
} from "./redis-quota-breaker";

// The production log line of 2026-12-10 23:01:43 UTC, as @upstash/redis throws it.
const quotaError = () =>
  new Error("Command failed: ERR max requests limit exceeded. Limit: 500000, Usage: 500000");

const originalUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
const originalUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
const originalKvUrl = process.env.KV_REST_API_URL;
const originalKvToken = process.env.KV_REST_API_TOKEN;
const originalAllowMemoryProd = process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD;
const originalTrustForwardedFor = process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR;

afterEach(() => {
  resetMemoryRateLimitStoreForTests();
  resetRedisQuotaBreakerForTests();
  ratelimitControl.throwOnConstruct = false;
  vi.restoreAllMocks();
  vi.clearAllMocks();
  distributedLimit.mockReset();
  vi.unstubAllEnvs();
  if (originalUpstashUrl) process.env.UPSTASH_REDIS_REST_URL = originalUpstashUrl;
  else delete process.env.UPSTASH_REDIS_REST_URL;
  if (originalUpstashToken) process.env.UPSTASH_REDIS_REST_TOKEN = originalUpstashToken;
  else delete process.env.UPSTASH_REDIS_REST_TOKEN;
  if (originalKvUrl) process.env.KV_REST_API_URL = originalKvUrl;
  else delete process.env.KV_REST_API_URL;
  if (originalKvToken) process.env.KV_REST_API_TOKEN = originalKvToken;
  else delete process.env.KV_REST_API_TOKEN;
  if (originalAllowMemoryProd)
    process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD = originalAllowMemoryProd;
  else delete process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD;
  if (originalTrustForwardedFor)
    process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR = originalTrustForwardedFor;
  else delete process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR;
});

describe("rateLimit", () => {
  it("preserves the inner bucket headers for nested success and rejection", async () => {
    vi.stubEnv("NODE_ENV", "test");
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    const id = `nested-postchecks:${Date.now()}`;
    const request = new Request("https://example.com", { headers: { "x-real-ip": id } });
    const run = () => withRateLimit(request, "engine:postchecks:request", () =>
      withRateLimit(request, "engine:postchecks", async () => new Response("ok"), {
        verifiedResourceId: id, failClosedOnTimeout: true,
      }), { failClosedOnTimeout: true });
    const first = await run();
    expect(first.status).toBe(200);
    expect(first.headers.get("X-RateLimit-Remaining")).toBe("1");
    const reset = first.headers.get("X-RateLimit-Reset");
    await run();
    const blocked = await run();
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(blocked.headers.get("X-RateLimit-Reset")).toBe(reset);
    expect(blocked.headers.get("X-RateLimit-Mode")).toBe("memory");
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("isolates authorized postcheck resources behind the same IP while preserving the two-per-minute cap", async () => {
    vi.stubEnv("NODE_ENV", "test");
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    const request = new Request("https://example.com", { headers: { "x-real-ip": "203.0.113.40" } });
    const handler = async () => new Response("ok");
    const resource = `postcheck-test:${Date.now()}`;
    const run = (id: string) => withRateLimit(request, "engine:postchecks", handler, {
      verifiedResourceId: id, failClosedOnTimeout: true,
    });
    expect((await run(resource)).status).toBe(200);
    expect((await run(resource)).status).toBe(200);
    expect((await run(resource)).status).toBe(429);
    expect((await run(`${resource}:other`)).status).toBe(200);
  });

  it("passes the authorized resource key to the distributed limiter", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    distributedLimit.mockResolvedValue({ success: true, remaining: 1, reset: Date.now() + 60_000 });
    await withRateLimit(new Request("https://example.com"), "engine:postchecks", async () => new Response("ok"), {
      verifiedResourceId: "verified-chat-version", failClosedOnTimeout: true,
    });
    expect(distributedLimit).toHaveBeenCalledWith("resource:verified-chat-version");
  });

  it("configures the public attempt bucket at three requests per ten minutes", () => {
    expect(RATE_LIMITS["analys:public:attempt"]).toEqual({
      maxRequests: 3,
      windowMs: 10 * 60 * 1000,
    });
  });

  it("caps Alina in the preparation at 30 questions per project and day (L5c PR N)", () => {
    expect(RATE_LIMITS["alina:preparation:project-day"]).toEqual({
      maxRequests: 30,
      windowMs: 24 * 60 * 60 * 1000,
    });
  });

  it("gives public Unsplash operations explicit provider budgets", () => {
    expect(RATE_LIMITS["unsplash:search"]).toEqual({
      maxRequests: 30,
      windowMs: 60 * 1000,
    });
    expect(RATE_LIMITS["unsplash:download"]).toEqual({
      maxRequests: 60,
      windowMs: 60 * 1000,
    });
  });

  it("uses verified userId when provided", () => {
    const req = new Request("https://example.com", {
      headers: { "x-forwarded-for": "1.2.3.4" },
    });
    expect(getClientId(req, { userId: "user_123" })).toBe("user:user_123");
  });

  // Codex P2 (PR #435): the guest session id is client-controlled (cookie /
  // x-session-id header) — rotating it must not mint a fresh rate-limit
  // bucket. Guests are keyed on IP.
  it("keys guests on IP and ignores client-supplied session headers", () => {
    const req = new Request("https://example.com", {
      headers: {
        "x-session-id": "rotated-session-1",
        "x-forwarded-for": "1.2.3.4",
      },
    });
    expect(getClientId(req)).toBe("ip:1.2.3.4");

    const rotated = new Request("https://example.com", {
      headers: {
        "x-session-id": "rotated-session-2",
        "x-forwarded-for": "1.2.3.4",
      },
    });
    expect(getClientId(rotated)).toBe(getClientId(req));
  });

  it("ignores x-user-id header from request", () => {
    const req = new Request("https://example.com", {
      headers: {
        "x-user-id": "spoofed_id",
        "x-forwarded-for": "1.2.3.4",
      },
    });
    expect(getClientId(req)).toBe("ip:1.2.3.4");
  });

  it("prefers x-real-ip over x-forwarded-for", () => {
    const req = new Request("https://example.com", {
      headers: {
        "x-real-ip": "5.5.5.5",
        "x-forwarded-for": "9.9.9.9, 10.0.0.1",
      },
    });
    expect(getClientId(req)).toBe("ip:5.5.5.5");
  });

  it("falls back to first forwarded IP", () => {
    const req = new Request("https://example.com", {
      headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
    });
    expect(getClientId(req)).toBe("ip:9.9.9.9");
  });

  it("does not trust x-forwarded-for in production unless explicitly enabled", () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR;

    const req = new Request("https://example.com", {
      headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
    });

    expect(getClientId(req)).toBe("ip:unknown");
  });

  it("can explicitly trust x-forwarded-for in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR = "true";

    const req = new Request("https://example.com", {
      headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1" },
    });

    expect(getClientId(req)).toBe("ip:9.9.9.9");
  });

  it("returns ip:unknown when no IP headers present", () => {
    const req = new Request("https://example.com");
    expect(getClientId(req)).toBe("ip:unknown");
  });

  it("enforces limits in memory mode", () => {
    const endpoint = `unit:memory:${Date.now()}`;
    const client = `client_${Math.random()}`;
    const cfg = { maxRequests: 2, windowMs: 10_000 };

    const first = checkRateLimit(client, endpoint, cfg);
    const second = checkRateLimit(client, endpoint, cfg);
    const third = checkRateLimit(client, endpoint, cfg);

    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
  });

  it("resets memory window after expiry", async () => {
    const endpoint = `unit:reset:${Date.now()}`;
    const client = `client_${Math.random()}`;
    const cfg = { maxRequests: 1, windowMs: 20 };

    const first = checkRateLimit(client, endpoint, cfg);
    expect(first.allowed).toBe(true);

    const blocked = checkRateLimit(client, endpoint, cfg);
    expect(blocked.allowed).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const allowedAgain = checkRateLimit(client, endpoint, cfg);
    expect(allowedAgain.allowed).toBe(true);
  });

  it("cleans expired memory buckets on a deterministic interval", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    checkRateLimit("expired", "unit:cleanup", { maxRequests: 1, windowMs: 1 });

    vi.mocked(Date.now).mockReturnValue(2_000);
    for (let index = 1; index < 128; index += 1) {
      checkRateLimit(`active-${index}`, "unit:cleanup", {
        maxRequests: 1,
        windowMs: 10_000,
      });
    }

    expect(memoryRateLimitEntryCountForTests()).toBe(127);
  });

  it("returns 429 and rate limit headers in withRateLimit", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;

    const endpoint = `unit:withRateLimit:${Date.now()}`;
    RATE_LIMITS[endpoint] = { maxRequests: 1, windowMs: 60_000 };

    const req1 = new Request("https://example.com", {
      headers: { "x-forwarded-for": "7.7.7.7" },
    });
    const ok = await withRateLimit(req1, endpoint, async () => new Response("ok", { status: 200 }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("X-RateLimit-Mode")).toBe("memory");

    const req2 = new Request("https://example.com", {
      headers: { "x-forwarded-for": "7.7.7.7" },
    });
    const blocked = await withRateLimit(
      req2,
      endpoint,
      async () => new Response("should-not-run", { status: 200 }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBeTruthy();
    expect(blocked.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(await blocked.json()).not.toHaveProperty("code");
  });

  it("adds a caller-owned error code to 429 responses only when opted in", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;

    const endpoint = `unit:withRateLimit-code:${Date.now()}`;
    RATE_LIMITS[endpoint] = { maxRequests: 1, windowMs: 60_000 };
    const request = new Request("https://example.com", {
      headers: { "x-forwarded-for": "7.7.7.8" },
    });
    const options = { rateLimitErrorCode: "public_analys_attempt_rate_limited" };

    expect(
      (await withRateLimit(request, endpoint, async () => new Response("ok"), options)).status,
    ).toBe(200);
    const blocked = await withRateLimit(
      request,
      endpoint,
      async () => new Response("should-not-run"),
      options,
    );

    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual(
      expect.objectContaining({ code: "public_analys_attempt_rate_limited" }),
    );
  });

  it("keys withRateLimit on verified userId across different IPs", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;

    const endpoint = `unit:withRateLimit-user:${Date.now()}`;
    RATE_LIMITS[endpoint] = { maxRequests: 1, windowMs: 60_000 };

    const req1 = new Request("https://example.com", {
      headers: { "x-forwarded-for": "1.1.1.1" },
    });
    const ok = await withRateLimit(
      req1,
      endpoint,
      async () => new Response("ok", { status: 200 }),
      { userId: "user_abc" },
    );
    expect(ok.status).toBe(200);

    const req2 = new Request("https://example.com", {
      headers: { "x-forwarded-for": "9.9.9.9" },
    });
    const blocked = await withRateLimit(
      req2,
      endpoint,
      async () => new Response("should-not-run", { status: 200 }),
      { userId: "user_abc" },
    );
    expect(blocked.status).toBe(429);
  });

  it("fails closed in production when distributed rate limiting is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    delete process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD;

    const res = await withRateLimit(
      new Request("https://example.com"),
      `unit:prod-missing-redis:${Date.now()}`,
      async () => new Response("should-not-run", { status: 200 }),
    );

    expect(res.status).toBe(503);
    expect(res.headers.get("X-RateLimit-Mode")).toBe("unconfigured");
  });

  it("allows explicit production memory fallback for emergency/dev-like deployments", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD = "1";

    const res = await withRateLimit(
      new Request("https://example.com"),
      `unit:prod-memory-opt-in:${Date.now()}`,
      async () => new Response("ok", { status: 200 }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("X-RateLimit-Mode")).toBe("memory");
  });

  it("keeps the default distributed-timeout behavior fail-open", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    distributedLimit.mockResolvedValue({
      success: true,
      remaining: 0,
      reset: Date.now() + 60_000,
      reason: "timeout",
    });
    const handler = vi.fn(async () => new Response("ok"));

    const response = await withRateLimit(
      new Request("https://example.com", { headers: { "x-real-ip": "203.0.113.1" } }),
      `unit:timeout-default:${Date.now()}`,
      handler,
    );

    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("fails closed on a distributed timeout only when opted in", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    distributedLimit.mockResolvedValue({
      success: true,
      remaining: 0,
      reset: Date.now() + 60_000,
      reason: "timeout",
    });
    const handler = vi.fn(async () => new Response("should-not-run"));

    const response = await withRateLimit(
      new Request("https://example.com", { headers: { "x-real-ip": "203.0.113.2" } }),
      `unit:timeout-closed:${Date.now()}`,
      handler,
      { failClosedOnTimeout: true },
    );

    expect(response.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    expect(ratelimitConstructor).toHaveBeenCalledWith(expect.objectContaining({ timeout: 2_000 }));
  });

  it("fails closed on a limiter exception when opted in", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    distributedLimit.mockRejectedValue(new Error("redis unavailable"));
    const handler = vi.fn(async () => new Response("should-not-run"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await withRateLimit(
      new Request("https://example.com", { headers: { "x-real-ip": "203.0.113.3" } }),
      `unit:exception-closed:${Date.now()}`,
      handler,
      { failClosedOnTimeout: true },
    );

    expect(response.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
  });

  it("fails closed when the opted-in limiter cannot be constructed", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    ratelimitControl.throwOnConstruct = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await withRateLimit(
      new Request("https://example.com", { headers: { "x-real-ip": "203.0.113.5" } }),
      `unit:constructor-closed:${Date.now()}`,
      async () => new Response("should-not-run"),
      { failClosedOnTimeout: true },
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("X-RateLimit-Mode")).toBe("unavailable");
  });

});

// REDISTÅL 2026-12-11: Upstash's monthly quota ran out and every limiter
// without failClosedOnTimeout threw, so the mail link's routes answered 500.
describe("rateLimit when Upstash refuses (quota exceeded)", () => {
  function useUpstash() {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
  }
  const request = (ip: string) => new Request("https://example.com", { headers: { "x-real-ip": ip } });

  it("admits through this instance's memory counter, marked degraded, instead of a 500", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(quotaError());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const handler = vi.fn(async () => new Response("ok"));

    const response = await withRateLimit(request("203.0.113.4"), `unit:degraded:${Date.now()}`, handler);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(handler).toHaveBeenCalledOnce();
    expect(response.headers.get("X-RateLimit-Mode")).toBe("degraded");
    expect(response.headers.get("X-RateLimit-Remaining")).not.toBeNull();
  });

  it("still limits in memory while degraded: the bucket's own cap answers 429", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(quotaError());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const endpoint = `unit:degraded-cap:${Date.now()}`;
    RATE_LIMITS[endpoint] = { maxRequests: 2, windowMs: 60_000 };
    const handler = vi.fn(async () => new Response("ok"));

    expect((await withRateLimit(request("203.0.113.6"), endpoint, handler)).status).toBe(200);
    expect((await withRateLimit(request("203.0.113.6"), endpoint, handler)).status).toBe(200);
    const blocked = await withRateLimit(request("203.0.113.6"), endpoint, handler);

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("X-RateLimit-Mode")).toBe("degraded");
    expect(handler).toHaveBeenCalledTimes(2);
    // Another client keeps its own bucket.
    expect((await withRateLimit(request("203.0.113.7"), endpoint, handler)).status).toBe(200);
  });

  it("degrades on any limiter error, not only the quota error", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(new Error("fetch failed"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await withRateLimit(request("203.0.113.8"), `unit:degraded-any:${Date.now()}`,
      async () => new Response("ok"));

    expect(response.status).toBe(200);
    expect(response.headers.get("X-RateLimit-Mode")).toBe("degraded");
    // Only the quota error opens the breaker.
    expect(redisBreakerOpen("rest")).toBe(false);
  });

  it("degrades when the limiter cannot be built", async () => {
    useUpstash();
    ratelimitControl.throwOnConstruct = true;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await withRateLimit(request("203.0.113.9"), `unit:degraded-construct:${Date.now()}`,
      async () => new Response("ok"));

    expect(response.status).toBe(200);
    expect(response.headers.get("X-RateLimit-Mode")).toBe("degraded");
  });

  it("keeps failClosedOnTimeout closed on the quota error: 503 and the handler never runs", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(quotaError());
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handler = vi.fn(async () => new Response("should-not-run"));

    const response = await withRateLimit(request("203.0.113.10"), `unit:closed-quota:${Date.now()}`, handler, {
      failClosedOnTimeout: true,
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("X-RateLimit-Mode")).toBe("upstash");
    expect(handler).not.toHaveBeenCalled();
  });

  it("opens the breaker on the quota error and skips Upstash until it closes", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(quotaError());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const endpoint = `unit:breaker:${Date.now()}`;
    const handler = async () => new Response("ok");

    await withRateLimit(request("203.0.113.11"), endpoint, handler);
    expect(distributedLimit).toHaveBeenCalledTimes(1);
    expect(redisBreakerOpen("rest")).toBe(true);

    // Open: neither the admitting nor the closing limiter asks Upstash.
    expect((await withRateLimit(request("203.0.113.11"), endpoint, handler)).status).toBe(200);
    const closed = await withRateLimit(request("203.0.113.11"), `${endpoint}:closed`, handler, {
      failClosedOnTimeout: true,
    });
    expect(closed.status).toBe(503);
    expect(distributedLimit).toHaveBeenCalledTimes(1);

    // After the window the next request asks Upstash again.
    distributedLimit.mockResolvedValue({ success: true, remaining: 5, reset: 1_060_000 });
    now.mockReturnValue(1_000_000 + REDIS_QUOTA_BREAKER_MS + 1);
    const recovered = await withRateLimit(request("203.0.113.11"), endpoint, handler);
    expect(distributedLimit).toHaveBeenCalledTimes(2);
    expect(recovered.headers.get("X-RateLimit-Mode")).toBe("upstash");
    expect(redisBreakerOpen("rest")).toBe(false);
  });

  it("logs one line per breaker window, not one per request", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(new Error("fetch failed"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const endpoint = `unit:log-once:${Date.now()}`;

    for (let index = 0; index < 5; index += 1) {
      await withRateLimit(request(`203.0.113.${20 + index}`), endpoint, async () => new Response("ok"));
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("fetch failed");
  });

  it("consumeRateLimit keeps its decisions: failClosed is unavailable, the rest admits", async () => {
    useUpstash();
    distributedLimit.mockRejectedValue(quotaError());
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await consumeRateLimit(`unit:consume-closed:${Date.now()}`, "ip:1", { failClosed: true }))
      .toBe("unavailable");
    expect(redisBreakerOpen("rest")).toBe(true);
    // Open breaker: same answers, without asking Upstash.
    expect(await consumeRateLimit(`unit:consume-open:${Date.now()}`, "ip:1")).toBe("allowed");
    expect(await consumeRateLimit(`unit:consume-closed2:${Date.now()}`, "ip:1", { failClosed: true }))
      .toBe("unavailable");
    expect(distributedLimit).toHaveBeenCalledTimes(1);
  });
});
