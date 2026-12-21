import { describe, expect, it } from "vitest";
import {
  CREDIT_PACKAGE_SEK_PER_CREDIT_ORE,
  CREDIT_PACKAGE_VAT_PERCENT,
  CREDIT_PACKAGES,
  PREVIOUS_CREDIT_PACKAGE_SIZES,
  creditPackageIdFromPurchaseDescription,
  creditPackageMeasurement,
  getCreditPackageById,
  resolvePurchasedCreditPackage,
} from "./credit-packages";
import { DEFAULT_MARKUP_BASIS_POINTS, DEFAULT_SEK_PER_CREDIT_ORE } from "./model-cost";

function orePerCredit(pkg: { price: number; credits: number }): number {
  return (pkg.price * 100) / pkg.credits;
}

describe("avräkningens kreditvärde är listpriset", () => {
  it("is the Startpaket's price per credit, 1 kr = 1 credit, and the settlement default", () => {
    const starter = getCreditPackageById("starter")!;
    expect(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE).toBe(orePerCredit(starter));
    expect(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE).toBe(100);
    expect(DEFAULT_SEK_PER_CREDIT_ORE).toBe(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE);
  });

  it("never prices a package above the list price, so a discount never makes a build cost more credits", () => {
    for (const pkg of CREDIT_PACKAGES) {
      expect(orePerCredit(pkg)).toBeLessThanOrEqual(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE);
    }
  });

  // Rabatten i de större paketen tas ur marginalen. Den får aldrig ta oss
  // under modellkostnaden: netto efter moms ska varje såld credit ge mer än
  // vad en avräknad credit kostar i modellanrop vid standardpåslaget.
  it("sells no package below model cost at the default markup", () => {
    const modelCostOrePerCredit =
      (DEFAULT_SEK_PER_CREDIT_ORE * 10_000) / DEFAULT_MARKUP_BASIS_POINTS;
    for (const pkg of CREDIT_PACKAGES) {
      const netRevenueOrePerCredit =
        (orePerCredit(pkg) * 100) / (100 + CREDIT_PACKAGE_VAT_PERCENT);
      expect(netRevenueOrePerCredit, pkg.id).toBeGreaterThan(modelCostOrePerCredit);
    }
  });
});

describe("CREDIT_PACKAGES", () => {
  it("owns the three one-time packages with a falling price per credit", () => {
    expect(
      CREDIT_PACKAGES.map((pkg) => [pkg.id, pkg.name, pkg.price, pkg.credits, pkg.savings]),
    ).toEqual([
      ["starter", "Startpaket", 180, 180, 0],
      ["popular", "Mellanpaket", 360, 400, 10],
      ["pro", "Storpaket", 720, 850, 15],
    ]);
    expect(CREDIT_PACKAGES.filter((pkg) => pkg.popular).map((pkg) => pkg.id)).toEqual(["popular"]);
    const perCredit = CREDIT_PACKAGES.map(orePerCredit);
    expect([...perCredit].sort((a, b) => b - a)).toEqual(perCredit);
  });

  it("shows a saving that matches the price per credit against the list price", () => {
    for (const pkg of CREDIT_PACKAGES) {
      const discount = 100 - (orePerCredit(pkg) * 100) / CREDIT_PACKAGE_SEK_PER_CREDIT_ORE;
      expect(pkg.savings, pkg.id).toBe(Math.round(discount));
    }
  });

  it("looks up by id", () => {
    expect(getCreditPackageById("popular")?.popular).toBe(true);
    expect(getCreditPackageById("missing")).toBeUndefined();
  });

  it("aliases retired package ids to today's packages", () => {
    expect(getCreditPackageById("10_credits")?.id).toBe("starter");
    expect(getCreditPackageById("25_credits")?.id).toBe("popular");
    expect(getCreditPackageById("50_credits")?.id).toBe("pro");
  });
});

describe("köphistorik: priset som gällde för ett köp", () => {
  it("keeps the earlier sizes at 1 kr = 1 credit, distinct from today's", () => {
    expect(PREVIOUS_CREDIT_PACKAGE_SIZES.map((size) => [size.id, size.credits, size.price])).toEqual([
      ["starter", 49, 49],
      ["popular", 99, 99],
      ["pro", 179, 179],
    ]);
    // En tidigare storlek har ett annat antal credits än i dag. Ett prisbyte
    // som behåller antalet hör inte hit utan i paketets `previousPrices`
    // (testet nedan), som webhooken också godtar.
    for (const size of PREVIOUS_CREDIT_PACKAGE_SIZES) {
      expect(getCreditPackageById(size.id)?.credits).not.toBe(size.credits);
    }
  });

  it("lists earlier prices for today's number of credits on the package, none yet", () => {
    // Inget prisbyte med samma antal credits har gjorts. Vid ett sådant läggs
    // det gamla priset här, så att en checkout som skapades före bytet (den
    // lever upp till 24 h) får sina credits (`credit-payment.test.ts`).
    expect(CREDIT_PACKAGES.map((pkg) => [pkg.id, pkg.previousPrices])).toEqual([
      ["starter", []],
      ["popular", []],
      ["pro", []],
    ]);
    for (const pkg of CREDIT_PACKAGES) {
      for (const price of pkg.previousPrices) {
        expect(Number.isInteger(price) && price > 0, `${pkg.id} ${price}`).toBe(true);
        expect(price, pkg.id).not.toBe(pkg.price);
      }
      expect(new Set(pkg.previousPrices).size, pkg.id).toBe(pkg.previousPrices.length);
    }
  });

  it("resolves today's and earlier sizes, also behind a retired id, and nothing else", () => {
    expect(resolvePurchasedCreditPackage("pro", 850)).toMatchObject({ pkg: { id: "pro" }, price: 720 });
    expect(resolvePurchasedCreditPackage("pro", 179)).toMatchObject({ pkg: { id: "pro" }, price: 179 });
    expect(resolvePurchasedCreditPackage("10_credits", 49)).toMatchObject({
      pkg: { id: "starter", name: "Startpaket" },
      price: 49,
    });
    expect(resolvePurchasedCreditPackage("10_credits", 10)).toBeNull();
    // Ett tidigare paket ger inte ett annat pakets pris.
    expect(resolvePurchasedCreditPackage("starter", 99)).toBeNull();
    expect(resolvePurchasedCreditPackage("missing", 180)).toBeNull();
    expect(resolvePurchasedCreditPackage(null, 180)).toBeNull();
  });

  it("parses webhook purchase descriptions into the amount that was paid", () => {
    expect(creditPackageIdFromPurchaseDescription("Köp: popular")).toBe("popular");
    expect(creditPackageIdFromPurchaseDescription("Köp: 10_credits")).toBe("10_credits");
    expect(creditPackageIdFromPurchaseDescription("refund")).toBeUndefined();
    expect(creditPackageMeasurement("popular", 400)).toEqual({
      packageId: "popular",
      name: "Mellanpaket",
      amount: 36000,
      currency: "SEK",
    });
    // En checkout som startades före prisändringen gav 99 credits för 99 kr.
    expect(creditPackageMeasurement("popular", 99)).toEqual({
      packageId: "popular",
      name: "Mellanpaket",
      amount: 9900,
      currency: "SEK",
    });
    expect(creditPackageMeasurement("10_credits", 49)).toMatchObject({
      packageId: "starter",
      amount: 4900,
    });
    expect(creditPackageMeasurement("popular", 25)).toBeNull();
    expect(creditPackageMeasurement("missing", 400)).toBeNull();
  });
});
