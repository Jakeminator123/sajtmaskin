// @vitest-environment node
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALINA_CAMPAIGN_PASS_COOKIE,
  ALINA_CAMPAIGN_PASS_MAX_AGE,
  alinaCampaignVisitor,
  createAlinaCampaignPass,
  readAlinaCampaignPass,
} from "./alina-campaign-pass";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const SECRET = "pass-test-secret";

/** A pass signed outside the module, to forge or alter the payload. */
function signed(payload: object, secret = SECRET) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update("alina-campaign-pass-v1:" + encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

beforeEach(() => {
  vi.stubEnv("JWT_SECRET", SECRET);
  vi.stubEnv("NODE_ENV", "test");
});
afterEach(() => vi.unstubAllEnvs());

describe("the campaign page's pass for Alina's voice (H30 PR B)", () => {
  it("reads back the page's slug for two hours", async () => {
    const pass = await createAlinaCampaignPass("fika-ab", NOW);
    expect(pass).toBe(signed({ slug: "fika-ab", exp: NOW / 1000 + ALINA_CAMPAIGN_PASS_MAX_AGE }));
    expect(await readAlinaCampaignPass(pass, NOW)).toEqual({ slug: "fika-ab" });
    expect(await readAlinaCampaignPass(pass, NOW + (ALINA_CAMPAIGN_PASS_MAX_AGE - 1) * 1000)).toEqual({ slug: "fika-ab" });
  });

  it("refuses an expired pass", async () => {
    const pass = await createAlinaCampaignPass("fika-ab", NOW);
    expect(await readAlinaCampaignPass(pass, NOW + ALINA_CAMPAIGN_PASS_MAX_AGE * 1000)).toBeNull();
  });

  it("refuses a changed slug, expiry or signature", async () => {
    const pass = (await createAlinaCampaignPass("fika-ab", NOW))!;
    const [, signature] = pass.split(".");
    const encode = (payload: object) => Buffer.from(JSON.stringify(payload)).toString("base64url");
    expect(await readAlinaCampaignPass(`${encode({ slug: "annat-ab", exp: NOW / 1000 + 7200 })}.${signature}`, NOW)).toBeNull();
    expect(await readAlinaCampaignPass(`${encode({ slug: "fika-ab", exp: NOW / 1000 + 999_999 })}.${signature}`, NOW)).toBeNull();
    const flipped = signature.slice(0, -2) + (signature.at(-2) === "A" ? "B" : "A") + signature.at(-1);
    expect(await readAlinaCampaignPass(`${pass.split(".")[0]}.${flipped}`, NOW)).toBeNull();
    expect(await readAlinaCampaignPass(pass + ".extra", NOW)).toBeNull();
  });

  it("refuses a pass signed with another secret", async () => {
    expect(await readAlinaCampaignPass(signed({ slug: "fika-ab", exp: NOW / 1000 + 60 }, "other-secret"), NOW)).toBeNull();
    const pass = await createAlinaCampaignPass("fika-ab", NOW);
    vi.stubEnv("JWT_SECRET", "rotated-secret");
    expect(await readAlinaCampaignPass(pass, NOW)).toBeNull();
  });

  it.each([
    ["nothing", undefined],
    ["an empty value", ""],
    ["no signature", "abc"],
    ["garbage", "!!!.???"],
    ["a huge value", "a".repeat(600) + ".b"],
    ["JSON that is not an object", signed(["fika-ab"])],
    ["a slug that is no invite slug", signed({ slug: "Fika AB", exp: NOW / 1000 + 60 })],
    ["a slug with a path", signed({ slug: "../admin", exp: NOW / 1000 + 60 })],
    ["an expiry that is no whole number", signed({ slug: "fika-ab", exp: "never" })],
  ])("refuses %s", async (_label, value) => {
    expect(await readAlinaCampaignPass(value, NOW)).toBeNull();
  });

  it("issues and accepts nothing in production without a secret", async () => {
    const pass = await createAlinaCampaignPass("fika-ab", NOW);
    vi.stubEnv("JWT_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(await createAlinaCampaignPass("fika-ab", NOW)).toBeNull();
    expect(await readAlinaCampaignPass(pass, NOW)).toBeNull();
    expect(await readAlinaCampaignPass(signed({ slug: "fika-ab", exp: NOW / 1000 + 60 }, "dev-secret-do-not-use-in-prod"), NOW))
      .toBeNull();
  });

  it("issues no pass for a slug that is no invite slug", async () => {
    expect(await createAlinaCampaignPass("Fika AB", NOW)).toBeNull();
  });

  it("names a campaign visitor only when the audience includes campaign", async () => {
    const pass = (await createAlinaCampaignPass("fika-ab"))!;
    const request = { cookies: { get: (name: string) => (name === ALINA_CAMPAIGN_PASS_COOKIE ? { value: pass } : undefined) } };
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts");
    expect(await alinaCampaignVisitor(request)).toBeNull();
    vi.stubEnv("ALINA_AVATAR_AUDIENCE", "accounts,campaign");
    expect(await alinaCampaignVisitor(request)).toEqual({ kind: "campaign", slug: "fika-ab" });
    expect(await alinaCampaignVisitor({ cookies: { get: () => undefined } })).toBeNull();
  });
});
