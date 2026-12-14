import type Stripe from "stripe";
import {
  getCreditPackageById,
  PREVIOUS_CREDIT_PACKAGE_SIZES,
  type CreditPackageId,
} from "@/lib/billing/credit-packages";

export type CreditPaymentVerdict =
  | { ok: true; packageId: CreditPackageId; credits: number; amountOre: number }
  | { ok: false; reason: "not_paid" | "not_live" | "unknown_package" | "amount_mismatch" };

/**
 * Priserna i öre som paketet har sålts för med just det antalet credits:
 * dagens storlek och tidigare storlekar (`PREVIOUS_CREDIT_PACKAGE_SIZES`).
 * En checkout som startades före en prisändring betalar sitt eget pris.
 *
 * Inte täckt: ett prisbyte som behåller antalet credits. Listan över tidigare
 * storlekar kräver ett annat antal (`credit-packages.test.ts`), så det gamla
 * priset måste då godtas här först; annars får köp som startats före bytet
 * (en checkout lever upp till 24 h) `amount_mismatch` och inga credits.
 */
function catalogPricesOre(packageId: string, credits: number): number[] {
  const pkg = getCreditPackageById(packageId);
  if (!pkg) return [];
  const prices: number[] = [];
  if (pkg.credits === credits) prices.push(pkg.price * 100);
  for (const size of PREVIOUS_CREDIT_PACKAGE_SIZES) {
    if (size.id === pkg.id && size.credits === credits) prices.push(size.price * 100);
  }
  return prices;
}

/**
 * Beloppet kunden betalade i sessionens skapelsevaluta. Med Stripes
 * Adaptive Pricing visas priset i kundens valuta (`currency`), medan
 * `currency_conversion` behåller beloppet i valutan sessionen skapades i.
 */
function paidAmounts(session: Stripe.Checkout.Session): Array<{ currency: string; amount: number }> {
  const amounts: Array<{ currency: string; amount: number }> = [];
  if (typeof session.currency === "string" && typeof session.amount_total === "number") {
    amounts.push({ currency: session.currency.toLowerCase(), amount: session.amount_total });
  }
  const conversion = session.currency_conversion;
  if (conversion && typeof conversion.source_currency === "string" && typeof conversion.amount_total === "number") {
    amounts.push({ currency: conversion.source_currency.toLowerCase(), amount: conversion.amount_total });
  }
  return amounts;
}

/**
 * Prövar en genomförd creditcheckout innan credits skrivs (bugglistan F-04,
 * 6A-09). Tidigare krediterades `metadata.diamonds` utan att betalningen,
 * läget eller beloppet lästes.
 *
 * - Betald: `payment_status` måste vara `paid` (vår checkout tar bara kort,
 *   som är betalt när sessionen blir klar).
 * - Läge: i produktion måste sessionen vara skarp (`livemode`). Development
 *   och preview kör testnycklar (beslut 2026-09-11) och prövas inte på läge.
 * - Paket: credits kommer ur paketkatalogen; metadata får bara välja bland
 *   storlekar paketet har sålts i.
 * - Belopp: exakt katalogpriset i sek. Vår checkout skickar paketets pris
 *   inklusive moms, utan rabattkoder och utan automatisk skatt, och ett
 *   konfigurerat Stripe-pris används bara när det har paketets belopp i bara
 *   sek. En riktig betalning från vår checkout har därför alltid exakt det
 *   beloppet, också efter en prisändring (tidigare storlekar räknas).
 */
export function verifyCreditCheckoutPayment(
  session: Stripe.Checkout.Session,
  options: { packageId: string; credits: number; requireLivemode: boolean },
): CreditPaymentVerdict {
  if (session.payment_status !== "paid") return { ok: false, reason: "not_paid" };
  if (options.requireLivemode && session.livemode !== true) return { ok: false, reason: "not_live" };
  const pkg = getCreditPackageById(options.packageId);
  const prices = catalogPricesOre(options.packageId, options.credits);
  if (!pkg || prices.length === 0) return { ok: false, reason: "unknown_package" };
  const paid = paidAmounts(session).find(
    ({ currency, amount }) => currency === "sek" && prices.includes(amount),
  );
  if (!paid) return { ok: false, reason: "amount_mismatch" };
  return { ok: true, packageId: pkg.id, credits: options.credits, amountOre: paid.amount };
}
