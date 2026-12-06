import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ encryption: false, writes: false }));
const domainIsFree = vi.hoisted(() => vi.fn());

// FEATURES and SECRETS are the real config module. `load()` reads it again
// after each test has set its env, so `canRegister()` below is the production
// gate and not a copy of it. The two mocks here are functions both sides call.
vi.mock("@/lib/crypto/env-var-cipher", () => ({ hasEnvVarEncryptionKey: () => state.encryption }));
vi.mock("@/lib/domains/customer-domain-flow", () => ({
  customerDomainWritesEnabled: () => state.writes,
}));
vi.mock("@/lib/loopia/loopia-client", async (original) => ({
  ...(await original<typeof import("@/lib/loopia/loopia-client")>()),
  domainIsFree,
}));

async function load() {
  vi.resetModules();
  const { resolveDomainPurchaseReadiness } = await import("./purchase-readiness");
  const { loopiaRegistrar } = await import("./registrar/loopia-registrar");
  return { resolveDomainPurchaseReadiness, loopiaRegistrar };
}

const TARIFF = JSON.stringify({
  agreement: "fixture-agreement",
  validThrough: "2999-12-31",
  registrationOre: 9900,
  renewalOre: 12900,
});
const LOOPIA_SECRET = "fixture-loopia-secret";

function openEverything() {
  vi.stubEnv("LOOPIA_API_USER", "fixture@loopiaapi");
  vi.stubEnv("LOOPIA_API_PASSWORD", LOOPIA_SECRET);
  vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", TARIFF);
  vi.stubEnv("SAJTMASKIN_DOMAIN_PURCHASE", "true");
  vi.stubEnv("CRON_SECRET", "fixture-cron");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_fixture");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture");
  state.encryption = true;
  state.writes = true;
}

beforeEach(() => {
  for (const key of [
    "LOOPIA_API_USER",
    "LOOPIA_API_PASSWORD",
    "LOOPIA_USER",
    "LOOPIA_API",
    "LOOPIA_SE_RESELLER_TARIFF",
    "SAJTMASKIN_DOMAIN_PURCHASE",
    "CRON_SECRET",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
  ])
    vi.stubEnv(key, "");
  Object.assign(state, { encryption: false, writes: false });
  domainIsFree.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

const missingIds = (readiness: Awaited<ReturnType<Awaited<ReturnType<typeof load>>["resolveDomainPurchaseReadiness"]>>) =>
  readiness.checks.filter((check) => check.state === "missing").map((check) => check.id);

describe("domain purchase readiness", () => {
  it("lists every missing prerequisite in an empty environment without calling Loopia", async () => {
    const { resolveDomainPurchaseReadiness, loopiaRegistrar } = await load();
    const readiness = await resolveDomainPurchaseReadiness({ probe: true });
    expect(readiness.stages).toEqual({ search: false, purchase: false, connect: false });
    expect(missingIds(readiness)).toEqual([
      "loopia_credentials",
      "loopia_login",
      "loopia_tariff",
      "purchase_flag",
      "stripe_live",
      "stripe_webhook",
      "holder_encryption",
      "order_worker",
      "dns_writes",
    ]);
    expect(domainIsFree).not.toHaveBeenCalled();
    expect(loopiaRegistrar.canRegister()).toBe(false);
  });

  it("opens search with the older local env spelling while purchase stays closed", async () => {
    vi.stubEnv("LOOPIA_USER", "fixture@loopiaapi");
    vi.stubEnv("LOOPIA_API", LOOPIA_SECRET);
    const { resolveDomainPurchaseReadiness } = await load();
    const readiness = await resolveDomainPurchaseReadiness();
    expect(readiness.stages).toEqual({ search: true, purchase: false, connect: false });
    expect(readiness.checks.find((check) => check.id === "loopia_login")?.state).toBe("unknown");
  });

  it("agrees with the registrar gate once everything is in place", async () => {
    openEverything();
    domainIsFree.mockResolvedValue("DOMAIN_OCCUPIED");
    const { resolveDomainPurchaseReadiness, loopiaRegistrar } = await load();
    const readiness = await resolveDomainPurchaseReadiness({ probe: true });
    expect(readiness.stages).toEqual({ search: true, purchase: true, connect: true });
    expect(domainIsFree).toHaveBeenCalledWith("loopia.se");
    expect(loopiaRegistrar.canRegister()).toBe(true);
    expect(JSON.stringify(readiness)).not.toContain(LOOPIA_SECRET);
  });

  it.each([
    ["an expired tariff", () => vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", TARIFF.replace("2999", "2020")), "loopia_tariff"],
    ["an unreadable tariff", () => vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", "{"), "loopia_tariff"],
    ["a Stripe test key", () => vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fixture"), "stripe_live"],
    ["a missing webhook secret", () => vi.stubEnv("STRIPE_WEBHOOK_SECRET", ""), "stripe_webhook"],
    ["a missing order worker secret", () => vi.stubEnv("CRON_SECRET", ""), "order_worker"],
    ["a missing encryption key", () => void (state.encryption = false), "holder_encryption"],
    ["a closed purchase flag", () => vi.stubEnv("SAJTMASKIN_DOMAIN_PURCHASE", ""), "purchase_flag"],
  ])("names %s and closes purchase exactly when the registrar does", async (_name, close, id) => {
    openEverything();
    close();
    const { resolveDomainPurchaseReadiness, loopiaRegistrar } = await load();
    const readiness = await resolveDomainPurchaseReadiness();
    expect(missingIds(readiness)).toEqual([id]);
    expect(readiness.stages.purchase).toBe(false);
    expect(loopiaRegistrar.canRegister()).toBe(false);
  });

  it.each(["1", "yes", "On", "false", "nej"])(
    "reads SAJTMASKIN_DOMAIN_PURCHASE=%s the way the registrar gate does",
    async (value) => {
      openEverything();
      vi.stubEnv("SAJTMASKIN_DOMAIN_PURCHASE", value);
      const { resolveDomainPurchaseReadiness, loopiaRegistrar } = await load();
      const readiness = await resolveDomainPurchaseReadiness();
      expect(readiness.stages.purchase).toBe(loopiaRegistrar.canRegister());
    },
  );

  it("reports a refused Loopia login as missing and a silent Loopia as unknown", async () => {
    openEverything();
    domainIsFree.mockResolvedValueOnce("AUTH_ERROR").mockResolvedValueOnce("UNKNOWN_ERROR");
    const { resolveDomainPurchaseReadiness } = await load();
    expect(missingIds(await resolveDomainPurchaseReadiness({ probe: true }))).toEqual(["loopia_login"]);
    const silent = await resolveDomainPurchaseReadiness({ probe: true });
    expect(silent.checks.find((check) => check.id === "loopia_login")?.state).toBe("unknown");
    expect(silent.stages.search).toBe(true);
  });

  it("keeps a registered domain usable when only the connection is off", async () => {
    openEverything();
    state.writes = false;
    const { resolveDomainPurchaseReadiness } = await load();
    expect((await resolveDomainPurchaseReadiness()).stages).toEqual({
      search: true,
      purchase: true,
      connect: false,
    });
  });

  it("opens connecting on its own gate, because own domains connect while purchase is closed", async () => {
    state.writes = true;
    const { resolveDomainPurchaseReadiness } = await load();
    const readiness = await resolveDomainPurchaseReadiness();
    expect(readiness.stages).toEqual({ search: false, purchase: false, connect: true });
    expect(readiness.checks.find((check) => check.id === "dns_writes")?.state).toBe("ok");
  });
});
