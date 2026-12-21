import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getServerEnv,
  resetServerEnvCacheForTests,
  stripeLiveKeysOutsideProduction,
  stripeProductionKeyIssues,
} from "./env";

afterEach(() => {
  resetServerEnvCacheForTests();
  vi.unstubAllEnvs();
});

describe("stripeProductionKeyIssues", () => {
  it("allows test keys outside Vercel production", () => {
    expect(
      stripeProductionKeyIssues({
        VERCEL_ENV: "preview",
        STRIPE_SECRET_KEY: "sk_test_x",
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      }),
    ).toEqual([]);
  });

  it("allows unset Stripe keys in production", () => {
    expect(stripeProductionKeyIssues({ VERCEL_ENV: "production" })).toEqual([]);
  });

  it("rejects test prefixes in production at runtime", () => {
    expect(
      stripeProductionKeyIssues({
        VERCEL_ENV: "production",
        STRIPE_SECRET_KEY: "sk_test_x",
        NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x",
      }),
    ).toEqual([
      "STRIPE_SECRET_KEY must start with sk_live_ when VERCEL_ENV=production",
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must start with pk_live_ when VERCEL_ENV=production",
    ]);
  });

  it("does not fail Next's production-build phase", () => {
    expect(
      stripeProductionKeyIssues({
        VERCEL_ENV: "production",
        NEXT_PHASE: "phase-production-build",
        STRIPE_SECRET_KEY: "sk_test_x",
      }),
    ).toEqual([]);
  });
});

describe("getServerEnv Stripe production guard", () => {
  beforeEach(() => vi.stubEnv("JWT_SECRET", "test-runtime-secret"));
  it("throws when production is given a test secret", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_should_not_charge");
    expect(() => getServerEnv()).toThrow("Invalid server environment variables");
  });

  it("accepts a live secret in production", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_ok");
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_live_ok");
    expect(getServerEnv().STRIPE_SECRET_KEY).toBe("sk_live_ok");
  });
});

// F-05: live-nycklar hör bara hemma i produktion.
describe("live Stripe keys outside production", () => {
  const live = { STRIPE_SECRET_KEY: "sk_live_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_x" };
  const test = { STRIPE_SECRET_KEY: "sk_test_x", NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x" };

  it.each([
    ["preview", live, ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]],
    ["development", live, ["STRIPE_SECRET_KEY", "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]],
    ["preview", { STRIPE_SECRET_KEY: " sk_live_x" }, ["STRIPE_SECRET_KEY"]],
    ["development", { NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_live_x" }, ["NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"]],
    ["production", live, []],
    [undefined, live, []],
    ["preview", test, []],
    ["development", test, []],
    ["preview", {}, []],
    ["development", {}, []],
    [undefined, {}, []],
  ] as const)("VERCEL_ENV=%s refuses %o → %o", (vercelEnv, keys, refused) => {
    expect(stripeLiveKeysOutsideProduction({ VERCEL_ENV: vercelEnv, ...keys })).toEqual(refused);
  });

  it.each(["preview", "development"])(
    "drops live keys on %s without failing the deploy",
    (vercelEnv) => {
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_must_not_charge");
      vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_live_must_not_charge");
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const env = getServerEnv();
        expect(env.STRIPE_SECRET_KEY).toBeUndefined();
        expect(env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).toBeUndefined();
        expect(errors.mock.calls.flat().join(" ")).not.toContain("must_not_charge");
      } finally {
        errors.mockRestore();
      }
    },
  );

  it("keeps test keys on preview and starts without any Stripe key", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_ok");
    expect(getServerEnv().STRIPE_SECRET_KEY).toBe("sk_test_ok");

    resetServerEnvCacheForTests();
    vi.stubEnv("VERCEL_ENV", "development");
    vi.stubEnv("STRIPE_SECRET_KEY", undefined);
    vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", undefined);
    expect(getServerEnv().STRIPE_SECRET_KEY).toBeUndefined();
  });
});

describe("production JWT configuration", () => {
  it.each([undefined, "", "   "])("rejects missing or blank JWT_SECRET (%s)", (value) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("JWT_SECRET", value);
    expect(() => getServerEnv()).toThrow("JWT_SECRET is required");
  });

  it("permits secret-free production builds without enabling runtime auth", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    vi.stubEnv("JWT_SECRET", "");
    expect(getServerEnv().JWT_SECRET).toBeFalsy();
  });
});
