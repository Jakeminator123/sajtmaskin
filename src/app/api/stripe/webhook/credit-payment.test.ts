import { describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";

/**
 * Ett prisbyte som behåller antalet credits. En checkout lever upp till 24 h
 * och betalar priset den skapades med. Före rättningen gav ett sådant köp
 * `amount_mismatch` (409) och inga credits, fast kunden hade betalat: det gamla
 * priset fanns ingenstans. Nu bär paketet sina tidigare priser
 * (`previousPrices`), och webhooken godtar dagens pris eller ett tidigare pris
 * för just det paketet och antalet.
 *
 * Katalogen nedan är dagens, med ett påhittat prisbyte på Mellanpaketet (360 kr
 * blir 380 kr, fortfarande 400 credits). Inga riktiga priser ändras.
 */
vi.mock("@/lib/billing/credit-packages", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/credit-packages")>();
  const packages = actual.CREDIT_PACKAGES.map((pkg) =>
    pkg.id === "popular" ? { ...pkg, price: 380, previousPrices: [360] } : pkg,
  );
  return {
    ...actual,
    CREDIT_PACKAGES: packages,
    getCreditPackageById: (id: string) => {
      const canonical = actual.resolveCreditPackageId(id);
      return packages.find((pkg) => pkg.id === canonical);
    },
  };
});

const { verifyCreditCheckoutPayment } = await import("./credit-payment");

function paidSession(amountOre: number, overrides: Partial<Stripe.Checkout.Session> = {}) {
  return {
    payment_status: "paid",
    livemode: true,
    currency: "sek",
    amount_total: amountOre,
    currency_conversion: null,
    ...overrides,
  } as Stripe.Checkout.Session;
}

const popular400 = { packageId: "popular", credits: 400, requireLivemode: true };

describe("verifyCreditCheckoutPayment efter ett prisbyte med samma antal credits", () => {
  it("credits a checkout started before the price change at its old price", () => {
    expect(verifyCreditCheckoutPayment(paidSession(36000), popular400)).toEqual({
      ok: true,
      packageId: "popular",
      credits: 400,
      amountOre: 36000,
    });
  });

  it("credits a checkout at the new price", () => {
    expect(verifyCreditCheckoutPayment(paidSession(38000), popular400)).toMatchObject({
      ok: true,
      amountOre: 38000,
    });
  });

  it("credits the old price also when Stripe localised it, by the creation currency", () => {
    const session = paidSession(3150, {
      currency: "eur",
      currency_conversion: {
        source_currency: "sek",
        amount_total: 36000,
        amount_subtotal: 36000,
        fx_rate: "0.0875",
      } as Stripe.Checkout.Session.CurrencyConversion,
    });
    expect(verifyCreditCheckoutPayment(session, popular400)).toMatchObject({ ok: true, amountOre: 36000 });
  });

  it.each([
    ["an amount that was never a price of the package", 37000],
    ["another package's price", 18000],
    ["less than any price", 100],
  ])("still refuses %s", (_label, amountOre) => {
    expect(verifyCreditCheckoutPayment(paidSession(amountOre), popular400)).toEqual({
      ok: false,
      reason: "amount_mismatch",
    });
  });

  it("does not lend the old price to another number of credits", () => {
    // 360 kr gällde 400 credits; 99 credits var en tidigare storlek för 99 kr.
    expect(
      verifyCreditCheckoutPayment(paidSession(36000), { ...popular400, credits: 99 }),
    ).toEqual({ ok: false, reason: "amount_mismatch" });
    expect(verifyCreditCheckoutPayment(paidSession(9900), { ...popular400, credits: 99 })).toMatchObject({
      ok: true,
    });
  });

  it("does not lend the old price to another package", () => {
    expect(
      verifyCreditCheckoutPayment(paidSession(36000), { packageId: "starter", credits: 180, requireLivemode: true }),
    ).toEqual({ ok: false, reason: "amount_mismatch" });
  });
});
