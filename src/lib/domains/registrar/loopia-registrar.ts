import { z } from "zod/v4";
import { domainIsFree, isLoopiaConfigured, LoopiaOrderRejected, submitLoopiaOrder } from "@/lib/loopia/loopia-client";
import { bindingQuoteFromSek, unknownQuote } from "@/lib/domains/pricing";
import { FEATURES, SECRETS } from "@/lib/config";
import { hasEnvVarEncryptionKey } from "@/lib/crypto/env-var-cipher";
import { resolveServerBillingMode } from "@/lib/billing/site-subscription-offer";
import type { RegistrarProvider } from "./types";

// Loopia's XML-RPC API returns availability but has no price endpoint. Only an
// operator-supplied, time-limited reseller agreement covering all free .se
// names and its DNS account can provide a binding tariff for this pilot.
const tariffSchema = z.object({
  agreement: z.string().trim().min(1),
  validThrough: z.iso.date(),
  registrationOre: z.number().int().positive().max(10_000_000),
  renewalOre: z.number().int().positive().max(10_000_000),
});

export type LoopiaTariffStatus =
  | { state: "missing" }
  | { state: "invalid" }
  | {
      state: "valid" | "expired";
      agreement: string;
      validThrough: string;
      registrationOre: number;
      renewalOre: number;
    };

/** Why the agreed tariff does or does not price a purchase right now. */
export function loopiaTariffStatus(): LoopiaTariffStatus {
  const raw = process.env.LOOPIA_SE_RESELLER_TARIFF?.trim();
  if (!raw) return { state: "missing" };
  try {
    const tariff = tariffSchema.parse(JSON.parse(raw));
    const state = Date.now() <= Date.parse(tariff.validThrough + "T23:59:59.999Z") ? "valid" : "expired";
    return { state, ...tariff };
  } catch {
    return { state: "invalid" };
  }
}

function contractTariff() {
  const tariff = loopiaTariffStatus();
  return tariff.state === "valid" ? tariff : null;
}

export const loopiaRegistrar: RegistrarProvider = {
  id: "loopia",
  supportsTld: (tld) => tld === "se" || tld === "nu",
  canQuote: isLoopiaConfigured,
  canRegister() {
    return (
      FEATURES.useDomainPurchase &&
      isLoopiaConfigured() &&
      Boolean(contractTariff()) &&
      hasEnvVarEncryptionKey() &&
      Boolean(process.env.CRON_SECRET?.trim()) &&
      Boolean(SECRETS.stripeWebhookSecret) &&
      resolveServerBillingMode(SECRETS.stripeSecretKey) === "live"
    );
  },
  async getQuote(domain, settings) {
    const status = await domainIsFree(domain);
    const available = status === "OK" ? true : status === "DOMAIN_OCCUPIED" ? false : null;
    const tariff = available && /^[a-z0-9-]+\.se$/.test(domain) ? contractTariff() : null;
    const quote = tariff
      ? bindingQuoteFromSek(tariff.registrationOre / 100, 1, settings)
      : unknownQuote();
    if (tariff)
      quote.renewalSek = bindingQuoteFromSek(tariff.renewalOre / 100, 1, settings).customerSek;
    return {
      registrar: "loopia",
      available,
      quote,
      error: available === null ? "loopia_lookup_failed" : null,
    };
  },
  async register(domain, binding, _settings, holder) {
    const tariff = contractTariff();
    if (
      !holder ||
      !this.canRegister() ||
      !/^[a-z0-9-]+\.se$/.test(domain) ||
      !tariff ||
      !binding.binding ||
      binding.registrarPrice?.currency !== "SEK" ||
      binding.registrarPrice.amount !== tariff.registrationOre / 100
    ) {
      throw new LoopiaOrderRejected("Registration terms expired before dispatch");
    }
    return { registrarOrderId: await submitLoopiaOrder(domain, holder), pending: true };
  },
};
