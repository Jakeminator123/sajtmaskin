import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const distributedLimit = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => ({ guestDailyTurnCap: 1500 }));

vi.mock("@upstash/ratelimit", () => ({
  Ratelimit: class MockRatelimit {
    static fixedWindow(maxRequests: number, window: string) {
      return { maxRequests, window };
    }
    limit(clientId: string) {
      return distributedLimit(clientId);
    }
  },
}));
vi.mock("@upstash/redis", () => ({ Redis: class MockRedis {} }));
vi.mock("@/lib/config", () => ({ OPENCLAW: config, REDIS_KEY_PREFIX: "test:" }));

import { resetMemoryRateLimitStoreForTests } from "@/lib/rate-limit";
import {
  admitOpenClawChatTurn,
  OPENCLAW_ACCOUNT_DAY_COPY,
  OPENCLAW_GUEST_DAY_COPY,
  OPENCLAW_GUEST_GLOBAL_COPY,
  OPENCLAW_GUEST_UNAVAILABLE_COPY,
  openClawGuestClientId,
} from "./chat-quota";

const STORAGE_ENV = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD",
] as const;
const originalEnv = Object.fromEntries(STORAGE_ENV.map((name) => [name, process.env[name]]));

function fromIp(ip: string): Request {
  return new Request("https://sajtmaskin.test/api/openclaw/chat", { headers: { "x-real-ip": ip } });
}

async function admitTimes(times: number, request: Request, userId: string | null) {
  for (let turn = 0; turn < times; turn += 1) {
    expect(await admitOpenClawChatTurn(request, userId)).toEqual({ ok: true });
  }
}

beforeEach(() => {
  resetMemoryRateLimitStoreForTests();
  config.guestDailyTurnCap = 1500;
  for (const name of STORAGE_ENV) delete process.env[name];
  vi.stubEnv("NODE_ENV", "test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  distributedLimit.mockReset();
  for (const name of STORAGE_ENV) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
});

describe("Alinas dygnstak (H04, ägarbeslut 2026-12-06)", () => {
  it("H04: refuses guest turn 31 from one IP and asks the visitor to sign in", async () => {
    const visitor = fromIp("203.0.113.31");
    await admitTimes(30, visitor, null);

    expect(await admitOpenClawChatTurn(visitor, null)).toEqual({
      ok: false, status: 429, message: OPENCLAW_GUEST_DAY_COPY,
    });
    expect(OPENCLAW_GUEST_DAY_COPY).toContain("Logga in för att fortsätta");
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.32"), null)).toEqual({ ok: true });
  });

  it("H04: counts an IPv6 guest per /64, so new addresses in the same /64 do not reset the cap", async () => {
    for (let turn = 1; turn <= 30; turn += 1) {
      const rotated = fromIp(`2001:db8:abcd:12::${turn.toString(16)}`);
      expect(await admitOpenClawChatTurn(rotated, null)).toEqual({ ok: true });
    }

    expect(await admitOpenClawChatTurn(fromIp("2001:0db8:abcd:0012:ffff:1:2:3"), null)).toEqual({
      ok: false, status: 429, message: OPENCLAW_GUEST_DAY_COPY,
    });
    expect(await admitOpenClawChatTurn(fromIp("2001:db8:abcd:13::1"), null)).toEqual({ ok: true });
  });

  it("H04: keys IPv6 on its /64 and mapped IPv4 on the IPv4; IPv4 and unknown stay as before", () => {
    expect(openClawGuestClientId(fromIp("2001:DB8:abcd:12::1"))).toBe("ip:2001:db8:abcd:12::/64");
    expect(openClawGuestClientId(fromIp("2001:db8::1"))).toBe("ip:2001:db8:0:0::/64");
    expect(openClawGuestClientId(fromIp("::ffff:203.0.113.7"))).toBe("ip:203.0.113.7");
    expect(openClawGuestClientId(fromIp("203.0.113.7"))).toBe("ip:203.0.113.7");
    expect(
      openClawGuestClientId(new Request("https://sajtmaskin.test/api/openclaw/chat")),
    ).toBe("ip:unknown");
  });

  it("H04: refuses signed-in turn 301 per account, whatever the IP", async () => {
    await admitTimes(300, fromIp("203.0.113.41"), "user-1");

    expect(await admitOpenClawChatTurn(fromIp("198.51.100.9"), "user-1")).toEqual({
      ok: false, status: 429, message: OPENCLAW_ACCOUNT_DAY_COPY,
    });
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.41"), "user-2")).toEqual({ ok: true });
  });

  it("H04: asks every guest to sign in once the shared daily cap is spent", async () => {
    config.guestDailyTurnCap = 2;
    await admitOpenClawChatTurn(fromIp("203.0.113.51"), null);
    await admitOpenClawChatTurn(fromIp("203.0.113.52"), null);

    expect(await admitOpenClawChatTurn(fromIp("203.0.113.53"), null)).toEqual({
      ok: false, status: 429, message: OPENCLAW_GUEST_GLOBAL_COPY,
    });
    expect(OPENCLAW_GUEST_GLOBAL_COPY).toContain("Logga in för att fortsätta");
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.53"), "user-3")).toEqual({ ok: true });
  });

  it("H04: a shared cap of 0 closes guest chat without counting", async () => {
    config.guestDailyTurnCap = 0;
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.61"), null)).toMatchObject({
      ok: false, message: OPENCLAW_GUEST_GLOBAL_COPY,
    });
  });

  it("H04: guest caps fail closed in production on a per-instance memory counter; accounts stay open", async () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD = "1";

    expect(await admitOpenClawChatTurn(fromIp("203.0.113.71"), null)).toEqual({
      ok: false, status: 503, message: OPENCLAW_GUEST_UNAVAILABLE_COPY,
    });
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.71"), "user-4")).toEqual({ ok: true });
  });

  it("H04: guest caps fail closed when Upstash errors or times out", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";

    distributedLimit.mockRejectedValueOnce(new Error("redis down"));
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.81"), null)).toMatchObject({
      ok: false, status: 503,
    });

    distributedLimit.mockResolvedValueOnce({ success: true, reason: "timeout" });
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.81"), null)).toMatchObject({
      ok: false, status: 503,
    });

    distributedLimit.mockRejectedValueOnce(new Error("redis down"));
    expect(await admitOpenClawChatTurn(fromIp("203.0.113.81"), "user-5")).toEqual({ ok: true });
  });

  it("H04: counts guests per IP and all guests together in Upstash", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret";
    distributedLimit.mockResolvedValue({ success: true });

    expect(await admitOpenClawChatTurn(fromIp("203.0.113.91"), null)).toEqual({ ok: true });
    expect(distributedLimit.mock.calls).toEqual([["ip:203.0.113.91"], ["guests"]]);
  });
});
