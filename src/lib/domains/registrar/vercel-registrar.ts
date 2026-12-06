/** Search and pricing for domains outside the Loopia purchase pilot. */
import {
  checkDomainAvailability,
  getDomainPrice,
  isVercelConfigured,
} from "@/lib/vercel/vercel-client";
import { bindingQuoteFromUsd, unknownQuote } from "@/lib/domains/pricing";
import type { DomainPricingSettings } from "@/lib/domains/pricing";
import type { RegistrarProvider, RegistrarQuote } from "./types";

// Vercel's registrar sells neither ccTLD (its supported-TLD list has `se.net`,
// not `se` or `nu`). Asking anyway only produced a "TLD .se is not currently
// supported" error log on every domain search (H16).
const VERCEL_UNSUPPORTED_TLDS = new Set(["se", "nu"]);

export const vercelRegistrar: RegistrarProvider = {
  id: "vercel",

  // Claims nothing exclusively: the resolver treats Vercel as the generalist
  // and asks it for any TLD no specialist answered for, except the TLDs Vercel
  // does not sell at all.
  supportsTld(tld) {
    return !VERCEL_UNSUPPORTED_TLDS.has(tld);
  },

  canQuote() {
    return isVercelConfigured();
  },

  canRegister() {
    return false;
  },

  async getQuote(domain: string, settings?: DomainPricingSettings): Promise<RegistrarQuote> {
    if (!isVercelConfigured()) {
      return {
        registrar: "vercel",
        available: null,
        quote: unknownQuote(),
        error: "vercel_not_configured",
      };
    }
    // Price and availability are independent failures: a name can be priceable
    // but unavailable, and an availability blip should not erase a good price.
    const [priceResult, availabilityResult] = await Promise.allSettled([
      getDomainPrice(domain),
      checkDomainAvailability(domain),
    ]);

    const price = priceResult.status === "fulfilled" ? priceResult.value : null;
    const availability =
      availabilityResult.status === "fulfilled" ? availabilityResult.value : null;

    const quote = price
      ? bindingQuoteFromUsd(price.price, price.period ?? 1, settings)
      : unknownQuote();

    const failed = priceResult.status === "rejected" && availabilityResult.status === "rejected";

    return {
      registrar: "vercel",
      available: availability?.available ?? null,
      quote,
      error: failed ? "vercel_lookup_failed" : null,
    };
  },

};
