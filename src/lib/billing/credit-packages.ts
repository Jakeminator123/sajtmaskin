/**
 * Publika creditpaket — kanonisk ägare av id, storlek och pris.
 *
 * 1 kr = 1 credit. Ingen env, ingen Stripe-klient, inga sidoeffekter.
 * Klientkomponenter får importera den här filen. Stripe price-id:n
 * kopplas på i `stripe.ts`.
 */

export const CREDIT_PACKAGES = [
  {
    id: "starter",
    name: "Startpaket",
    credits: 49,
    price: 49,
    popular: false,
    savings: 0,
  },
  {
    id: "popular",
    name: "Mellanpaket",
    credits: 99,
    price: 99,
    popular: true,
    savings: 0,
  },
  {
    id: "pro",
    name: "Storpaket",
    credits: 179,
    price: 179,
    popular: false,
    savings: 0,
  },
] as const;

export type CreditPackage = (typeof CREDIT_PACKAGES)[number];
export type CreditPackageId = CreditPackage["id"];

/**
 * Vad kunden som minst betalar för en credit, i öre inklusive moms.
 *
 * Avräkningens kreditvärde (`sek_per_credit_ore`) får aldrig vara högre än
 * detta: då räknas för få credits per bygge och varje bygge går med förlust
 * (ägarbeslut E1 2026-12-06, 1 kr = 1 credit). Kodens standardvärde härleds
 * härifrån och adminytan nekar högre värden.
 */
export const CREDIT_PACKAGE_SEK_PER_CREDIT_ORE = Math.min(
  ...CREDIT_PACKAGES.map((pkg) => Math.floor((pkg.price * 100) / pkg.credits)),
);

/**
 * Moms i procent som ingår i paketpriserna ovan, och därmed i avräkningens
 * kreditvärde. Admin redovisar Debiterat och Marginal netto: momsen räknas bort
 * på ett ställe i `generation-billing.ts`, som TS- och SQL-vägen delar.
 */
export const CREDIT_PACKAGE_VAT_PERCENT = 25;

/** Gamla checkout-id:n före 1 kr = 1 credit. Mappar till samma kronor/credits. */
export const LEGACY_CREDIT_PACKAGE_IDS = {
  "10_credits": "starter",
  "25_credits": "popular",
  "50_credits": "pro",
} as const satisfies Record<string, CreditPackageId>;

export function resolveCreditPackageId(id: string): CreditPackageId | undefined {
  if (CREDIT_PACKAGES.some((pkg) => pkg.id === id)) {
    return id as CreditPackageId;
  }
  return LEGACY_CREDIT_PACKAGE_IDS[id as keyof typeof LEGACY_CREDIT_PACKAGE_IDS];
}

export function getCreditPackageById(id: string): CreditPackage | undefined {
  const canonical = resolveCreditPackageId(id);
  return canonical
    ? CREDIT_PACKAGES.find((pkg) => pkg.id === canonical)
    : undefined;
}

/** Webhook ledger text for a credit checkout (`Köp: ${packageId}`). */
export function creditPackageIdFromPurchaseDescription(
  description: string | null | undefined,
): string | undefined {
  if (!description) return undefined;
  const prefix = "Köp: ";
  if (!description.startsWith(prefix)) return undefined;
  const packageId = description.slice(prefix.length).trim();
  return packageId || undefined;
}

/** Client/pixel payload: Stripe minor units (öre) and ISO currency. */
export function creditPackageMeasurement(packageId: string | undefined): {
  packageId: CreditPackageId;
  name: string;
  amount: number;
  currency: "SEK";
} | null {
  const pkg = packageId ? getCreditPackageById(packageId) : undefined;
  if (!pkg) return null;
  return {
    packageId: pkg.id,
    name: pkg.name,
    amount: pkg.price * 100,
    currency: "SEK",
  };
}
