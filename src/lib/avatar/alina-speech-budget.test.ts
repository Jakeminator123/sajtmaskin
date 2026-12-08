// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => ({ eval: vi.fn(), mget: vi.fn(), scard: vi.fn() }));
const usage = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@upstash/redis", () => ({
  Redis: class {
    eval = redis.eval;
    mget = redis.mget;
    scard = redis.scard;
  },
}));
vi.mock("@/lib/config", () => ({ REDIS_KEY_PREFIX: "test:" }));
vi.mock("@/lib/observability/llm-usage", () => ({ recordLlmUsage: usage.record }));

import {
  alinaSpeechCostCents,
  alinaWelcomeText,
  chargeAlinaCampaignSpeech,
  chargeAlinaSpeech,
  peekAlinaCampaignSpeech,
  peekAlinaSpeech,
  readAlinaSpeechDay,
  recordAlinaSpeech,
  resetAlinaSpeechBudgetForTests,
} from "./alina-speech-budget";

const NOON = new Date("2026-12-07T12:00:00Z");

function withoutUpstash() {
  for (const key of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "VERCEL"])
    vi.stubEnv(key, "");
}

function withUpstash() {
  vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://redis.example");
  vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "test-token");
}

beforeEach(() => {
  vi.resetAllMocks();
  resetAlinaSpeechBudgetForTests();
  withoutUpstash();
  vi.stubEnv("ALINA_USER_DAILY_USD", "");
  vi.stubEnv("ALINA_GLOBAL_DAILY_USD", "");
  vi.stubEnv("ALINA_CAMPAIGN_PAGE_DAILY_USD", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the cost of a reply is the talserver's own reservation", () => {
  it("keeps the talserver's formula in scripts/alina/server.py", () => {
    const server = readFileSync(path.join(process.cwd(), "scripts/alina/server.py"), "utf8");
    // If the talserver reserves differently, the web app's caps no longer match it.
    expect(server).toContain("reserve_voice(job, max(0.02, len(text) / 1000))");
    expect(server).toContain('f"Hej {first}! Jag heter Alina. Vad vill du skapa idag?"');
  });

  it.each([
    ["", 2],
    ["Hej!", 2],
    ["a".repeat(20), 2],
    ["a".repeat(21), 3],
    ["a".repeat(450), 45],
    // Python counts code points: one emoji is one character, not two.
    ["😀".repeat(21), 3],
  ])("charges max(2, ceil(chars / 10)) cents for %j", (text, cents) => {
    expect(alinaSpeechCostCents(text)).toBe(cents);
  });

  it("estimates the welcome with the visitor's first name, never below the talserver's greeting", () => {
    expect(alinaWelcomeText("")).toBe("Hej! Jag heter Alina. Vad vill du skapa idag?");
    expect(alinaWelcomeText("  Anna-Lisa Lind ")).toBe("Hej Anna-Lisa! Jag heter Alina. Vad vill du skapa idag?");
    expect(alinaSpeechCostCents(alinaWelcomeText("x".repeat(80)))).toBe(10);
  });
});

describe("daily caps per account and for all accounts (memory, local run)", () => {
  it("stops one account at 5 USD and charges nothing for the refused reply", async () => {
    for (let reply = 0; reply < 11; reply++)
      expect(await chargeAlinaSpeech("anna", 45, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaSpeech("anna", 45, NOON)).toEqual({ ok: false, reason: "user_cap" });
    expect(await chargeAlinaSpeech("anna", 5, NOON)).toEqual({ ok: true });
    expect(await peekAlinaSpeech("anna", NOON)).toEqual({ ok: false, reason: "user_cap" });
    expect(await peekAlinaSpeech("bo", NOON)).toEqual({ ok: true });
    // A new UTC day starts with a fresh bucket.
    expect(await chargeAlinaSpeech("anna", 45, new Date("2026-12-08T00:00:01Z"))).toEqual({ ok: true });
    expect(await readAlinaSpeechDay(NOON)).toMatchObject({
      usedCents: 500, capped: 1, userCents: 500, globalCents: 1000,
    });
  });

  it("stops every account at the shared cap once the account's own bucket has room", async () => {
    vi.stubEnv("ALINA_GLOBAL_DAILY_USD", "1");
    expect(await chargeAlinaSpeech("anna", 60, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaSpeech("bo", 45, NOON)).toEqual({ ok: false, reason: "global_cap" });
    expect(await chargeAlinaSpeech("bo", 40, NOON)).toEqual({ ok: true });
    expect(await peekAlinaSpeech("cecilia", NOON)).toEqual({ ok: false, reason: "global_cap" });
  });

  it.each([
    ["ALINA_USER_DAILY_USD", "user_cap"],
    ["ALINA_GLOBAL_DAILY_USD", "global_cap"],
  ])("0 in %s closes speech without touching the counter", async (key, reason) => {
    vi.stubEnv(key, "0");
    withUpstash();
    expect(await chargeAlinaSpeech("anna", 2, NOON)).toEqual({ ok: false, reason });
    expect(await peekAlinaSpeech("anna", NOON)).toEqual({ ok: false, reason });
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it("keeps the default when a cap is not a plain amount", async () => {
    vi.stubEnv("ALINA_USER_DAILY_USD", "lots");
    vi.stubEnv("ALINA_GLOBAL_DAILY_USD", "-1");
    vi.stubEnv("ALINA_CAMPAIGN_PAGE_DAILY_USD", "1,5");
    expect(await readAlinaSpeechDay(NOON)).toMatchObject({ userCents: 500, globalCents: 1000, campaignCents: 100 });
  });
});

describe("a campaign mail page's own daily cap (H30 PR B)", () => {
  it("stops one page at 1 USD, counts it as capped and keeps other pages and accounts open", async () => {
    for (let reply = 0; reply < 2; reply++)
      expect(await chargeAlinaCampaignSpeech("fika-ab", 45, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 11, NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 10, NOON)).toEqual({ ok: true });
    expect(await peekAlinaCampaignSpeech("fika-ab", NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(await peekAlinaCampaignSpeech("bageri-ab", NOON)).toEqual({ ok: true });
    // The page's bucket is not an account's: an account with the slug as id is unaffected.
    expect(await peekAlinaSpeech("fika-ab", NOON)).toEqual({ ok: true });
    expect(await readAlinaSpeechDay(NOON)).toMatchObject({ usedCents: 100, capped: 1, campaignCents: 100 });
    // A new UTC day starts with a fresh bucket.
    expect(await chargeAlinaCampaignSpeech("fika-ab", 45, new Date("2026-12-08T00:00:01Z"))).toEqual({ ok: true });
  });

  it("checks the page's bucket before the shared one, so a refused reply spends nothing", async () => {
    vi.stubEnv("ALINA_GLOBAL_DAILY_USD", "0.5");
    expect(await chargeAlinaSpeech("anna", 45, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 10, NOON)).toEqual({ ok: false, reason: "global_cap" });
    expect(await peekAlinaCampaignSpeech("fika-ab", NOON)).toEqual({ ok: true });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 5, NOON)).toEqual({ ok: true });
    expect(await peekAlinaCampaignSpeech("fika-ab", NOON)).toEqual({ ok: false, reason: "global_cap" });
    // The page's own cap answers first when both are full.
    vi.stubEnv("ALINA_CAMPAIGN_PAGE_DAILY_USD", "0.05");
    expect(await chargeAlinaCampaignSpeech("fika-ab", 2, NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(await readAlinaSpeechDay(NOON)).toMatchObject({ usedCents: 50 });
  });

  it("0 closes the campaign pages without touching the counter, and leaves accounts open", async () => {
    vi.stubEnv("ALINA_CAMPAIGN_PAGE_DAILY_USD", "0");
    withUpstash();
    expect(await chargeAlinaCampaignSpeech("fika-ab", 2, NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(await peekAlinaCampaignSpeech("fika-ab", NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(redis.eval).not.toHaveBeenCalled();
    expect(redis.mget).not.toHaveBeenCalled();
    redis.eval.mockResolvedValueOnce(0);
    expect(await chargeAlinaSpeech("anna", 2, NOON)).toEqual({ ok: true });
  });

  it("charges the page first and the shared bucket last in one Upstash script, and fails closed", async () => {
    withUpstash();
    redis.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    expect(await chargeAlinaCampaignSpeech("fika-ab", 7, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 7, NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(await chargeAlinaCampaignSpeech("fika-ab", 7, NOON)).toEqual({ ok: false, reason: "global_cap" });
    const [, keys, args] = redis.eval.mock.calls[0];
    expect(keys).toEqual([
      "sajtmaskin:test:alina-speech:2026-12-07:campaign:fika-ab",
      "sajtmaskin:test:alina-speech:2026-12-07:global",
      "sajtmaskin:test:alina-speech:2026-12-07:capped",
    ]);
    expect(args).toEqual([7, 100, 1000, "campaign:fika-ab", 172800]);
    redis.mget.mockResolvedValueOnce([99, 0]);
    expect(await peekAlinaCampaignSpeech("fika-ab", NOON)).toEqual({ ok: false, reason: "campaign_cap" });
    expect(redis.mget).toHaveBeenCalledWith("sajtmaskin:test:alina-speech:2026-12-07:campaign:fika-ab",
      "sajtmaskin:test:alina-speech:2026-12-07:global");
    redis.eval.mockRejectedValueOnce(new Error("timeout"));
    expect(await chargeAlinaCampaignSpeech("fika-ab", 2, NOON)).toEqual({ ok: false, reason: "unavailable" });
    withoutUpstash();
    vi.stubEnv("VERCEL", "1");
    expect(await chargeAlinaCampaignSpeech("fika-ab", 2, NOON)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("Upstash counter", () => {
  it("charges the account first and the shared bucket last in one script", async () => {
    withUpstash();
    redis.eval.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    expect(await chargeAlinaSpeech("anna", 7, NOON)).toEqual({ ok: true });
    expect(await chargeAlinaSpeech("anna", 7, NOON)).toEqual({ ok: false, reason: "user_cap" });
    expect(await chargeAlinaSpeech("anna", 7, NOON)).toEqual({ ok: false, reason: "global_cap" });
    const [script, keys, args] = redis.eval.mock.calls[0];
    expect(keys).toEqual([
      "sajtmaskin:test:alina-speech:2026-12-07:user:anna",
      "sajtmaskin:test:alina-speech:2026-12-07:global",
      "sajtmaskin:test:alina-speech:2026-12-07:capped",
    ]);
    expect(args).toEqual([7, 500, 1000, "anna", 172800]);
    expect(script.indexOf("KEYS[1]")).toBeLessThan(script.indexOf("KEYS[2]"));
  });

  it("fails closed when Upstash is down or missing in a deployment", async () => {
    withUpstash();
    redis.eval.mockRejectedValue(new Error("timeout"));
    redis.mget.mockRejectedValue(new Error("timeout"));
    redis.scard.mockRejectedValue(new Error("timeout"));
    expect(await chargeAlinaSpeech("anna", 2, NOON)).toEqual({ ok: false, reason: "unavailable" });
    expect(await peekAlinaSpeech("anna", NOON)).toEqual({ ok: false, reason: "unavailable" });
    expect(await readAlinaSpeechDay(NOON)).toBeNull();

    withoutUpstash();
    vi.stubEnv("VERCEL", "1");
    expect(await chargeAlinaSpeech("anna", 2, NOON)).toEqual({ ok: false, reason: "unavailable" });
    expect(await peekAlinaSpeech("anna", NOON)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("reads today's shared spend and capped accounts for the admin page", async () => {
    withUpstash();
    redis.mget.mockResolvedValue([123]);
    redis.scard.mockResolvedValue(4);
    expect(await readAlinaSpeechDay(NOON)).toEqual({
      day: "2026-12-07", usedCents: 123, capped: 4, userCents: 500, campaignCents: 100, globalCents: 1000,
    });
    expect(redis.scard).toHaveBeenCalledWith("sajtmaskin:test:alina-speech:2026-12-07:capped");
  });
});

it("logs a campaign page's reply without a user and with the page's slug (H30 PR B)", () => {
  recordAlinaSpeech({ campaign: "fika-ab", text: "a".repeat(21), kind: "reply", admin: false });
  expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({
    phase: "alina_speech",
    userId: null,
    costMicroUsd: 30_000,
    meta: expect.objectContaining({ estimated: true, kind: "reply", admin: false, campaign: "fika-ab" }),
  }));
});

it("logs a spoken reply in llm_usage as an estimate", () => {
  recordAlinaSpeech({ userId: "anna", text: "a".repeat(21), kind: "reply", admin: false });
  expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({
    phase: "alina_speech",
    userId: "anna",
    retainWithoutTokens: true,
    costMicroUsd: 30_000,
    meta: expect.objectContaining({ estimated: true, estimatedCents: 3, chars: 21, kind: "reply", admin: false }),
  }));
});
