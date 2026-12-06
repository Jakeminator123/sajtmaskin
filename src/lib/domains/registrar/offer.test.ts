/**
 * Offer resolution: the rules that decide whether a domain may be sold.
 *
 * The single most important assertion here is that an ESTIMATED price can
 * never make a domain purchasable. That is the difference between showing a
 * customer "ungefär 198 kr" and charging their card 198 kr for a number no
 * registrar ever quoted.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { customerPriceFromUsd, fallbackCustomerPriceSek } from "@/lib/domains/pricing";

const loopiaState = { configured: true, status: "OK" as string };
const vercelState = {
  configured: true,
  priceUsd: 10 as number | null,
  available: true as boolean | null,
  purchaseEnabled: true,
  throwOnPrice: false,
  dnsAvailable: null as boolean | null,
  lookups: [] as string[],
};
const tariff = { agreement: "fixture", validThrough: "2099-01-01", registrationOre: 9900, renewalOre: 15900 };

vi.mock("@/lib/loopia/loopia-client", () => ({
  isLoopiaConfigured: () => loopiaState.configured,
  domainIsFree: async () => loopiaState.status,
}));

vi.mock("@/lib/vercel/vercel-client", () => ({
  isVercelConfigured: () => vercelState.configured,
  getDomainPrice: async (domain: string) => {
    vercelState.lookups.push(`price:${domain}`);
    if (vercelState.throwOnPrice || vercelState.priceUsd === null) {
      throw new Error("no price");
    }
    return { name: "x", price: vercelState.priceUsd, period: 1 };
  },
  checkDomainAvailability: async (domain: string) => {
    vercelState.lookups.push(`availability:${domain}`);
    if (vercelState.available === null) throw new Error("no availability");
    return { name: "x", available: vercelState.available };
  },
  addDomainToProject: async () => ({ name: "x", apexName: "x", verified: true }),
}));

vi.mock("@/lib/config", () => ({
  get FEATURES() {
    return { useDomainPurchase: vercelState.purchaseEnabled };
  },
  SECRETS: { stripeSecretKey: "sk_live_fixture", stripeWebhookSecret: "whsec_fixture", envVarEncryptionKey: "fixture" },
  URLS: { baseUrl: "https://example.test" },
}));

vi.mock("@/lib/domains/dns-availability", () => ({
  checkAvailabilityViaDns: async () => vercelState.dnsAvailable,
}));

const pricingState = { markup: 2, usdToSek: 11 };

vi.mock("@/lib/db/services/pricing-settings", () => ({
  resolvePricingSettings: async () => ({ domain: { ...pricingState } }),
}));

const { resolveDomainOffer } = await import("./index");
const { vercelRegistrar } = await import("./vercel-registrar");

beforeEach(() => {
  loopiaState.configured = true;
  loopiaState.status = "OK";
  vercelState.configured = true;
  vercelState.priceUsd = 10;
  vercelState.available = true;
  vercelState.purchaseEnabled = true;
  vercelState.throwOnPrice = false;
  vercelState.dnsAvailable = null;
  vercelState.lookups = [];
  vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", undefined);
  vi.stubEnv("CRON_SECRET", "fixture");
  pricingState.markup = 2;
  pricingState.usdToSek = 11;
});

describe("resolveDomainOffer", () => {
  it("keeps DNS NXDOMAIN displayable but never sells without a registrar verdict", async () => {
    vercelState.available = null;
    vercelState.dnsAvailable = true;
    const offer = await resolveDomainOffer("unconfirmed.com");
    expect(offer).toMatchObject({ available: true, availabilitySource: "dns", purchasable: false,
      purchaseBlockedReason: "unknown_availability", quote: { binding: true } });
  });

  it("keeps the exact original USD price for search while Vercel registration is unavailable", async () => {
    vercelState.priceUsd = 12.99;
    const offer = await resolveDomainOffer("precise.com");
    expect(offer.quote.registrarPrice).toEqual({ amount: 12.99, currency: "USD" });
    expect(offer.quote.wholesaleSek).toBe(143);
    expect(offer.purchasable).toBe(false);
    expect(vercelRegistrar.register).toBeUndefined();
  });

  it("prices the first year and renewal from the current Loopia reseller tariff", async () => {
    vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", JSON.stringify(tariff));
    const offer = await resolveDomainOffer("ledig.se");
    expect(offer).toMatchObject({ purchasable: true, fulfilmentRegistrar: "loopia",
      quote: { customerSek: 198, renewalSek: 318, registrarPrice: { amount: 99, currency: "SEK" } } });
    expect((await resolveDomainOffer("ledig.nu")).purchasable).toBe(false);
    vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", JSON.stringify({ ...tariff, validThrough: "2000-01-01" }));
    expect((await resolveDomainOffer("ledig.se")).purchasable).toBe(false);
  });

  it("refuses to sell on an estimated price", async () => {
    vercelState.throwOnPrice = true;
    const offer = await resolveDomainOffer("mitt-bygge.com");
    // Availability still resolved, so the domain looks free — but the price is
    // a per-TLD reference figure and must not become a charge.
    expect(offer.available).toBe(true);
    expect(offer.quote.binding).toBe(false);
    expect(offer.quote.customerSek).not.toBeNull();
    expect(offer.purchasable).toBe(false);
    expect(offer.purchaseBlockedReason).toBe("no_binding_price");
    expect(offer.fulfilmentRegistrar).toBeNull();
  });

  it("prefers the TLD specialist for availability on .se", async () => {
    loopiaState.status = "DOMAIN_OCCUPIED";
    vercelState.available = true;
    const offer = await resolveDomainOffer("upptagen.se");
    expect(offer.availabilitySource).toBe("loopia");
    expect(offer.available).toBe(false);
    expect(offer.purchasable).toBe(false);
    expect(offer.purchaseBlockedReason).toBe("not_available");
  });

  it("never sells Loopia availability on another registrar's price", async () => {
    loopiaState.status = "OK";
    vercelState.priceUsd = 12;
    const offer = await resolveDomainOffer("ledig.se");
    expect(offer.availabilitySource).toBe("loopia");
    // H16: Vercel is no longer asked for .se, so its USD price cannot attach.
    expect(offer.quote).toMatchObject({ binding: false, source: "reference" });
    expect(offer.purchasable).toBe(false);
    expect(offer.purchaseBlockedReason).toBe("no_binding_price");
  });

  it.each(["ledig.se", "ledig.nu"])("H16: never asks Vercel about %s, a TLD it does not sell", async (domain) => {
    const offer = await resolveDomainOffer(domain);
    expect(vercelState.lookups).toEqual([]);
    expect(offer).toMatchObject({ availabilitySource: "loopia", available: true, purchasable: false });
  });

  it("H16: .se without Loopia takes the DNS and reference-price path, still without Vercel", async () => {
    loopiaState.configured = false;
    vercelState.dnsAvailable = true;
    const offer = await resolveDomainOffer("ledig.se");
    expect(vercelState.lookups).toEqual([]);
    expect(offer).toMatchObject({ available: true, availabilitySource: "dns", purchasable: false,
      purchaseBlockedReason: "unknown_availability", quote: { binding: false, source: "reference" } });
  });

  it("H16: still asks Vercel for TLDs it sells", async () => {
    await resolveDomainOffer("ledig.com");
    expect(vercelState.lookups).toEqual(["price:ledig.com", "availability:ledig.com"]);
  });

  it("blocks the sale when purchases are switched off, and says so", async () => {
    vercelState.purchaseEnabled = false;
    vi.stubEnv("LOOPIA_SE_RESELLER_TARIFF", JSON.stringify(tariff));
    const offer = await resolveDomainOffer("mitt-bygge.se");
    expect(offer.quote.binding).toBe(true);
    expect(offer.purchasable).toBe(false);
    expect(offer.purchaseBlockedReason).toBe("purchase_disabled");
  });

  it("does not guess when availability is unknown", async () => {
    loopiaState.configured = false;
    vercelState.available = null;
    const offer = await resolveDomainOffer("okant.com");
    expect(offer.available).toBeNull();
    expect(offer.purchasable).toBe(false);
    expect(offer.purchaseBlockedReason).toBe("unknown_availability");
  });

  it("normalises the domain before answering", async () => {
    const offer = await resolveDomainOffer("  MittBygge.COM  ");
    expect(offer.domain).toBe("mittbygge.com");
    expect(offer.tld).toBe("com");
  });
});

describe("the offer path prices from pricing_settings, like /api/vercel/domains/price", () => {
  it("gives a binding quote the same customer price as the price API", async () => {
    // Both surfaces must agree the moment an admin moves the markup off the
    // seeded x2 — a search showing x3 while the order freezes x2 is the exact
    // failure this wiring exists to prevent.
    pricingState.markup = 3;
    pricingState.usdToSek = 9;
    vercelState.priceUsd = 10;

    const offer = await resolveDomainOffer("mitt-bygge.com");

    expect(offer.quote.binding).toBe(true);
    expect(offer.quote.wholesaleSek).toBe(90);
    expect(offer.quote.customerSek).toBe(customerPriceFromUsd(10, pricingState));
    expect(offer.quote.customerSek).toBe(270);
  });

  it("applies the admin markup to an estimated reference price too", async () => {
    pricingState.markup = 3;
    vercelState.throwOnPrice = true;

    const offer = await resolveDomainOffer("mitt-bygge.com");

    expect(offer.quote.binding).toBe(false);
    expect(offer.quote.customerSek).toBe(fallbackCustomerPriceSek("com", pricingState));
  });

  it("moves the customer price when the admin markup moves", async () => {
    pricingState.markup = 2;
    const atTwo = (await resolveDomainOffer("mitt-bygge.com")).quote.customerSek;
    pricingState.markup = 7;
    const atSeven = (await resolveDomainOffer("mitt-bygge.com")).quote.customerSek;

    expect(atTwo).toBe(220);
    expect(atSeven).toBe(770);
  });

  it("uses settings passed by the caller instead of resolving again", async () => {
    // One search answers several TLDs; they must share one snapshot rather
    // than each reading the row separately.
    pricingState.markup = 2;

    const offer = await resolveDomainOffer("mitt-bygge.com", { markup: 3, usdToSek: 10 });

    expect(offer.quote.wholesaleSek).toBe(100);
    expect(offer.quote.customerSek).toBe(300);
  });
});
