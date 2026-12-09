import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  evaluateProviderLiveWorkflow,
  PROVIDER_LIVE_WORKFLOW,
} from "../workflow/check-contract.mjs";
import {
  ALL_PROVIDER_SECRET_NAMES,
  assertStripeTestMode,
  envForDossier,
  envWithoutSecrets,
  missingSecrets,
  normalizeCalLink,
  PROVIDER_LIVE_DOSSIERS,
  PROVIDER_LIVE_SECRETS,
  provenLevels,
  stripeSessionIdFromUrl,
  WRONG_KEY_ENV,
} from "./provider-live.mjs";

const ENV_SECRETS = [
  "STRIPE_SECRET_KEY",
  "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
  "STRIPE_TEST_PRICE_ID",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "CONTACT_EMAIL_TO",
  "NEXT_PUBLIC_CALCOM_LINK",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];

const fullEnv = Object.fromEntries(ENV_SECRETS.map((name) => [name, `värde-${name}`]));

describe("provider-live: hemligheter och grindar", () => {
  it("täcker exakt de nio hemligheterna i miljön provider-live och de fyra blocken i grupp I", () => {
    expect([...ALL_PROVIDER_SECRET_NAMES].sort()).toEqual([...ENV_SECRETS].sort());
    expect(PROVIDER_LIVE_DOSSIERS).toEqual([
      "stripe-checkout",
      "resend-contact-form",
      "calcom-booking",
      "visitor-counter",
    ]);
    for (const [dossierId, fake] of Object.entries(WRONG_KEY_ENV)) {
      expect(PROVIDER_LIVE_DOSSIERS).toContain(dossierId);
      // Låg entropi: prefix plus nollor, så att ingen skanner tar dem för nycklar.
      for (const value of Object.values(fake)) expect(value).toMatch(/^[a-z_]*0{32}$/u);
    }
  });

  it("vägrar allt utom en Stripe-testnyckel utan att skriva ut värdet", () => {
    expect(() => assertStripeTestMode("sk_test_abc")).not.toThrow();
    for (const key of ["sk_live_hemlig", "rk_test_abc", "", undefined, " sk_test_abc"]) {
      let message = "";
      try {
        assertStripeTestMode(key);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("sk_test_");
      expect(message).not.toContain("hemlig");
    }
  });

  it("ger varje block bara sina egna hemligheter och demoläget inga", () => {
    const clean = envWithoutSecrets({ ...fullEnv, PATH: "/bin" });
    expect(clean).toEqual({ PATH: "/bin" });
    for (const dossierId of PROVIDER_LIVE_DOSSIERS) {
      const scoped = envForDossier({ ...fullEnv, PATH: "/bin" }, dossierId);
      const secretKeys = Object.keys(scoped).filter((key) => key !== "PATH").sort();
      const expected: readonly string[] = (PROVIDER_LIVE_SECRETS as Record<string, readonly string[]>)[dossierId];
      expect(secretKeys).toEqual([...expected].sort());
    }
    expect(missingSecrets("visitor-counter", { UPSTASH_REDIS_REST_URL: "https://x", UPSTASH_REDIS_REST_TOKEN: " " }))
      .toEqual(["UPSTASH_REDIS_REST_TOKEN"]);
  });

  it("läser Cal.com-länk och Stripe-session strikt", () => {
    expect(normalizeCalLink("https://cal.com/anna/30min/")).toBe("anna/30min");
    expect(normalizeCalLink("anna/30min")).toBe("anna/30min");
    expect(normalizeCalLink("anna")).toBeNull();
    expect(normalizeCalLink("https://evil.example/anna/30min")).toBeNull();
    expect(stripeSessionIdFromUrl("https://checkout.stripe.com/c/pay/cs_test_a1B2#fragment")).toBe("cs_test_a1B2");
    expect(stripeSessionIdFromUrl("https://checkout.stripe.com/c/pay/cs_live_a1B2")).toBeNull();
    expect(stripeSessionIdFromUrl("https://checkout.stripe.evil/c/pay/cs_test_a1B2")).toBeNull();
    expect(stripeSessionIdFromUrl(undefined)).toBeNull();
  });

  it("räknar en nivå bara när alla dess kontroller är gröna, och live kräver felnyckelprovet", () => {
    const ok = (mode: string) => ({ mode, name: mode, ok: true, detail: "" });
    const bad = (mode: string) => ({ mode, name: mode, ok: false, detail: "" });
    expect(provenLevels([ok("build"), ok("demo"), ok("live"), ok("wrong-key")])).toEqual(["build", "demo", "live"]);
    expect(provenLevels([ok("build"), ok("demo"), ok("live"), bad("wrong-key")])).toEqual(["build", "demo"]);
    expect(provenLevels([ok("build"), ok("live"), bad("live")])).toEqual(["build"]);
    expect(provenLevels([bad("setup")])).toEqual([]);
    // Ett avbrutet prov bevisar inget, och live utan felnyckelprov räknas inte.
    expect(provenLevels([ok("build"), ok("live"), ok("wrong-key"), bad("setup")])).toEqual([]);
    expect(provenLevels([ok("build"), ok("live")])).toEqual(["build"]);
  });
});

describe("provider-live.yml: arbetsflödets kontrakt", () => {
  const source = readFileSync(`.github/workflows/${PROVIDER_LIVE_WORKFLOW}`, "utf8");
  const evaluate = (candidate: string, others: { name: string; source: string }[] = []) =>
    evaluateProviderLiveWorkflow([{ name: PROVIDER_LIVE_WORKFLOW, source: candidate }, ...others], PROVIDER_LIVE_SECRETS);
  const mutate = (from: string, to: string) => {
    expect(source).toContain(from);
    return source.replace(from, to);
  };

  it("godkänner arbetsflödet som det ligger i repot", () => {
    expect(evaluate(source)).toEqual([]);
  });

  it.each([
    ["en PR-händelse", "on:\n  workflow_dispatch: {}", "on:\n  workflow_dispatch: {}\n  pull_request: {}"],
    ["skrivrätt", "permissions:\n  contents: read\n\njobs:", "permissions:\n  contents: write\n\njobs:"],
    ["ingen miljö", "    environment: provider-live\n", ""],
    ["en gren utanför preview och master", "github.ref == 'refs/heads/preview' || github.ref == 'refs/heads/master' }}\n    runs-on", "true }}\n    runs-on"],
    ["ingen Stripe-testgrind", "sk_test_*)", "sk_*)"],
    ["hemligheter i bygget", "run: node scripts/dossiers/provider-live.mjs prepare", "env:\n          RESEND_API_KEY: ${{ secrets.RESEND_API_KEY }}\n        run: node scripts/dossiers/provider-live.mjs prepare"],
    ["fel blocks hemlighet", "          STRIPE_TEST_PRICE_ID: ${{ secrets.STRIPE_TEST_PRICE_ID }}\n", "          STRIPE_TEST_PRICE_ID: ${{ secrets.STRIPE_TEST_PRICE_ID }}\n          RESEND_API_KEY: ${{ secrets.RESEND_API_KEY }}\n"],
    ["en sparad git-token", "persist-credentials: false", "persist-credentials: true"],
    ["en rapport som kan hoppas över", "if: ${{ always() }}\n        run: node scripts/dossiers/provider-live.mjs report", "run: node scripts/dossiers/provider-live.mjs report"],
  ])("nekar %s", (_label, from, to) => {
    expect(evaluate(mutate(from, to)).length).toBeGreaterThan(0);
  });

  it("nekar ett annat arbetsflöde som använder miljön provider-live", () => {
    const other = "on: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    environment:\n      name: provider-live\n    steps:\n      - run: echo hej\n";
    expect(evaluate(source, [{ name: "annat.yml", source: other }])).toEqual([
      "annat.yml job x may not use the provider-live environment",
    ]);
  });
});
