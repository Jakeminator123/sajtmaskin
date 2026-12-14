/**
 * Publika creditpaket — kanonisk ägare av id, storlek och pris.
 *
 * Listpriset är 1 kr = 1 credit (Startpaketet). De större paketen ger fler
 * credits per krona (ägarbeslut 2026-12-07). Ingen env, ingen Stripe-klient,
 * inga sidoeffekter. Klientkomponenter får importera den här filen. Stripe
 * price-id:n kopplas på i `stripe.ts`.
 */

export const CREDIT_PACKAGES = [
  {
    id: "starter",
    name: "Startpaket",
    credits: 180,
    price: 180,
    popular: false,
    /** Rabatt mot listpriset per credit, i hela procent. Visas som «Spara N %». */
    savings: 0,
    /**
     * Tidigare priser i kronor för samma antal credits som i dag. Visas aldrig
     * för kunden. En checkout lever upp till 24 h och betalar priset den
     * skapades med, så ett prisbyte som behåller antalet credits lägger det
     * gamla priset här, annars nekar webhooken köpet (`amount_mismatch`) och
     * kunden betalar utan att få credits. Ändras antalet credits flyttar den
     * gamla storleken i stället till `PREVIOUS_CREDIT_PACKAGE_SIZES`.
     */
    previousPrices: [] as readonly number[],
  },
  {
    id: "popular",
    name: "Mellanpaket",
    credits: 400,
    price: 360,
    popular: true,
    savings: 10,
    previousPrices: [] as readonly number[],
  },
  {
    id: "pro",
    name: "Storpaket",
    credits: 850,
    price: 720,
    popular: false,
    savings: 15,
    previousPrices: [] as readonly number[],
  },
] as const;

export type CreditPackage = (typeof CREDIT_PACKAGES)[number];
export type CreditPackageId = CreditPackage["id"];

/** Paketet vars pris per credit är listpriset: Startpaketet. */
const LIST_PRICE_PACKAGE = CREDIT_PACKAGES[0];

/**
 * Listpriset för en credit, i öre inklusive moms: Startpaketets pris per
 * credit (1 kr = 1 credit, ägarbeslut E1 2026-12-06).
 *
 * Avräkningens kreditvärde (`sek_per_credit_ore`) är listpriset, inte ett
 * rabatterat paketpris. Ett bygge drar därför lika många credits oavsett
 * vilket paket kunden köpte, och rabatten i de större paketen tas ur
 * marginalen (ägarbeslut 2026-12-07). Kodens standardvärde härleds härifrån
 * och adminytan nekar högre värden: ett högre kreditvärde ger för få credits
 * per bygge.
 */
export const CREDIT_PACKAGE_SEK_PER_CREDIT_ORE = Math.round(
  (LIST_PRICE_PACKAGE.price * 100) / LIST_PRICE_PACKAGE.credits,
);

/**
 * Moms i procent som ingår i paketpriserna ovan, och därmed i avräkningens
 * kreditvärde. Admin redovisar Debiterat och Marginal netto: momsen räknas bort
 * på ett ställe i `generation-billing.ts`, som TS- och SQL-vägen delar.
 */
export const CREDIT_PACKAGE_VAT_PERCENT = 25;

/**
 * Paketstorlekar som sålts tidigare, för historiken. Ett köp sparar bara
 * paket-id och credits (`transactions`), inte beloppet, så admin och
 * köpkvittot avgör ur credits vilket pris som gällde. Fram till 2026-12-07
 * kostade varje paket lika många kronor som det gav credits.
 */
export const PREVIOUS_CREDIT_PACKAGE_SIZES = [
  { id: "starter", credits: 49, price: 49 },
  { id: "popular", credits: 99, price: 99 },
  { id: "pro", credits: 179, price: 179 },
] as const satisfies ReadonlyArray<{ id: CreditPackageId; credits: number; price: number }>;

/** Gamla checkout-id:n från före 2026-09-13. Mappar till dagens paket med samma roll. */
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

/**
 * Paketet och priset i kronor bakom ett genomfört köp, ur köpets paket-id
 * (även ett äldre id) och credits. Dagens storlek går före en tidigare.
 * Credits som inte stämmer med någon av dem ger `null`: priset är då okänt.
 */
export function resolvePurchasedCreditPackage(
  packageId: string | null | undefined,
  credits: number,
): { pkg: CreditPackage; price: number } | null {
  const pkg = packageId ? getCreditPackageById(packageId) : undefined;
  if (!pkg) return null;
  if (pkg.credits === credits) return { pkg, price: pkg.price };
  const previous = PREVIOUS_CREDIT_PACKAGE_SIZES.find(
    (size) => size.id === pkg.id && size.credits === credits,
  );
  return previous ? { pkg, price: previous.price } : null;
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

/**
 * Client/pixel payload for a completed purchase: the amount that was paid, in
 * Stripe minor units (öre), and ISO currency. The purchase's credits decide
 * which price applied, so a checkout started before a price change reports
 * its own amount, not today's.
 */
export function creditPackageMeasurement(
  packageId: string | undefined,
  credits: number,
): {
  packageId: CreditPackageId;
  name: string;
  amount: number;
  currency: "SEK";
} | null {
  const purchase = resolvePurchasedCreditPackage(packageId, credits);
  if (!purchase) return null;
  return {
    packageId: purchase.pkg.id,
    name: purchase.pkg.name,
    amount: purchase.price * 100,
    currency: "SEK",
  };
}
