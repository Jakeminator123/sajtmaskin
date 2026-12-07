import type { CreditPackage, CreditPackageId } from "./credit-packages";

/**
 * Pris per credit och rabatt för ett paket, till exempel «0,90 kr per credit ·
 * Spara 10 %». Talen räknas ur paketets pris och credits.
 */
export function creditPackagePriceNote(pkg: Pick<CreditPackage, "price" | "credits" | "savings">): string {
  const perCredit = (pkg.price / pkg.credits).toLocaleString("sv-SE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return pkg.savings > 0
    ? `${perCredit} kr per credit · Spara ${pkg.savings} %`
    : `${perCredit} kr per credit`;
}

/** Marknadstext per paket. Pris och storlek ägs av `credit-packages.ts`. */
export const creditPackageCopy: Record<
  CreditPackageId,
  { description: string; features: readonly string[]; cta: string }
> = {
  starter: {
    description: "För att komma igång",
    features: [
      "Används när du bygger, ändrar eller publicerar",
      "Kostnaden beror på vad du gör",
      "Engångsköp — credits går inte ut",
    ],
    cta: "Köp Startpaket",
  },
  popular: {
    description: "Bästa balans för de flesta",
    features: [
      "Används när du bygger, ändrar eller publicerar",
      "Kostnaden beror på vad du gör",
      "Engångsköp — credits går inte ut",
    ],
    cta: "Köp Mellanpaket",
  },
  pro: {
    description: "För högre tempo och fler ändringar",
    features: [
      "Används när du bygger, ändrar eller publicerar",
      "Kostnaden beror på vad du gör",
      "Engångsköp — credits går inte ut",
    ],
    cta: "Köp Storpaket",
  },
};
