/**
 * Domain offer resolution — one answer per domain, with its provenance intact.
 *
 * Search and purchase used to disagree because they assembled their own
 * answers from different sources. Everything now goes through
 * {@link resolveDomainOffer}, which returns not just "available + price" but
 * where each half came from and whether the result is strong enough to charge
 * a card against.
 *
 * A purchase uses availability, price and registration from the same provider.
 */

import { referenceQuote, unknownQuote } from "@/lib/domains/pricing";
import { checkAvailabilityViaDns } from "@/lib/domains/dns-availability";
import { resolvePricingSettings } from "@/lib/db/services/pricing-settings";
import { loopiaRegistrar } from "./loopia-registrar";
import { vercelRegistrar } from "./vercel-registrar";
import type { DomainPricingSettings, DomainPriceQuote } from "@/lib/domains/pricing";
import type { RegistrarId, RegistrarProvider } from "./types";

export type { RegistrarId } from "./types";

const SPECIALISTS: readonly RegistrarProvider[] = [loopiaRegistrar];
const GENERALIST: RegistrarProvider = vercelRegistrar;

/** Why a domain that was found cannot be bought here. */
export type PurchaseBlockedReason =
  | "unknown_availability"
  | "not_available"
  | "no_binding_price"
  | "no_registrar_for_tld"
  | "purchase_disabled";

export interface DomainOffer {
  domain: string;
  tld: string;
  available: boolean | null;
  availabilitySource: RegistrarId | "dns" | "none";
  quote: DomainPriceQuote;
  /** True only when we can both charge a real price and actually deliver. */
  purchasable: boolean;
  purchaseBlockedReason: PurchaseBlockedReason | null;
  /** Which provider would fulfil the order. `null` when nobody can. */
  fulfilmentRegistrar: RegistrarId | null;
}

export function tldOf(domain: string): string {
  return domain.split(".").pop()?.toLowerCase() ?? "";
}

/**
 * Providers relevant for a TLD: specialists first, generalist last. A TLD the
 * generalist does not sell (`.se`, `.nu`) never reaches it: the specialist
 * answers alone, or the offer falls back to DNS and a reference price.
 */
export function providersForTld(tld: string): RegistrarProvider[] {
  const specialists = SPECIALISTS.filter((p) => p.supportsTld(tld));
  return GENERALIST.supportsTld(tld) ? [...specialists, GENERALIST] : specialists;
}

/**
 * `settings` är den upplösta prisbilden. Utelämnad resolvar den själv, så en
 * enskild uppslagning inte behöver bry sig. En sökning som svarar på flera
 * domäner ska däremot resolva EN gång och skicka in samma objekt: annars kan
 * en admin som ändrar påslaget mitt i sökningen ge två priser i samma lista.
 */
export async function resolveDomainOffer(
  domain: string,
  settings?: DomainPricingSettings,
): Promise<DomainOffer> {
  const normalized = domain.trim().toLowerCase();
  const tld = tldOf(normalized);
  const providers = providersForTld(tld);
  const pricing = settings ?? (await resolvePricingSettings()).domain;

  const results = await Promise.all(
    providers.filter((p) => p.canQuote()).map((p) => p.getQuote(normalized, pricing)),
  );

  // Availability: first provider (specialist order) that returned a verdict.
  const withVerdict = results.find((r) => r.available !== null);
  let available = withVerdict?.available ?? null;
  let availabilitySource: DomainOffer["availabilitySource"] = withVerdict?.registrar ?? "none";

  if (available === null) {
    const dnsVerdict = await checkAvailabilityViaDns(normalized);
    if (dnsVerdict !== null) {
      available = dnsVerdict;
      availabilitySource = "dns";
    }
  }

  // Price: the first binding quote wins; otherwise a labelled reference figure
  // so the surface can still say "ungefär" instead of showing nothing.
  const binding = results.find((r) => r.quote.binding)?.quote;
  const quote = binding ?? referenceQuote(tld, pricing);

  const fulfilment = providers.find((provider) =>
    provider.id === availabilitySource && provider.canRegister() &&
    results.some((result) => result.registrar === provider.id && result.quote === binding && result.available === true &&
      result.quote.customerSek !== null && result.quote.wholesaleSek !== null && result.quote.customerSek >= result.quote.wholesaleSek),
  ) ?? null;
  const blockedReason = resolveBlockedReason({ available, availabilitySource, quote, tld, fulfilment });

  return {
    domain: normalized,
    tld,
    available,
    availabilitySource,
    quote: quote ?? unknownQuote(),
    purchasable: blockedReason === null,
    purchaseBlockedReason: blockedReason,
    fulfilmentRegistrar: fulfilment?.id ?? null,
  };
}

function resolveBlockedReason(input: {
  available: boolean | null;
  availabilitySource: DomainOffer["availabilitySource"];
  quote: DomainPriceQuote;
  tld: string;
  fulfilment: RegistrarProvider | null;
}): PurchaseBlockedReason | null {
  if (input.available === false) return "not_available";
  if (input.available === null) return "unknown_availability";
  if (input.availabilitySource === "dns" || input.availabilitySource === "none") return "unknown_availability";
  if (!input.quote.binding) return "no_binding_price";
  if (!input.fulfilment) {
    // Distinguish "nobody serves this TLD" from "purchases are switched off",
    // so the UI can say which — they need different owner actions.
    const anyImplements = providersForTld(input.tld).some(
      (p) => Boolean(p.register) && p.canQuote(),
    );
    return anyImplements ? "purchase_disabled" : "no_registrar_for_tld";
  }
  return null;
}
