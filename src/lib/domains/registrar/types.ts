import type { Registrant } from "@/lib/domains/registrant";
import type { DomainPricingSettings, DomainPriceQuote } from "@/lib/domains/pricing";

export type RegistrarId = "vercel" | "loopia";

export interface RegistrarQuote {
  registrar: RegistrarId;
  /** `null` when the provider could not determine availability. */
  available: boolean | null;
  quote: DomainPriceQuote;
  /** Populated when the lookup failed; the caller decides whether to fall back. */
  error: string | null;
}

export interface RegisterResult {
  /** Provider-side order/reference id, when the API returns one. */
  registrarOrderId: string | null;
  pending?: boolean;
}

export interface RegistrarProvider {
  readonly id: RegistrarId;
  /** TLDs this provider claims. Empty set = "anything not claimed by others". */
  supportsTld(tld: string): boolean;
  /** Credentials present for availability/price lookups. */
  canQuote(): boolean;
  /**
   * Credentials present AND registration is both implemented and switched on.
   * A provider that can price but not buy returns `false` here.
   */
  canRegister(): boolean;
  /**
   * `settings` är den upplösta prisbilden (`pricing_settings`). Utelämnad ger
   * seed-värdena — men varje väg som visar eller fryser ett pris ska skicka
   * med den, annars kan sökningen visa ett påslag och ordern ett annat.
   */
  getQuote(domain: string, settings?: DomainPricingSettings): Promise<RegistrarQuote>;
  /**
   * Place the order. Only ever called when {@link canRegister} is true and the
   * caller holds a binding quote. Must throw on failure so the caller's refund
   * path runs — never resolve with a partial success.
   *
   * Preserve the original registrar currency/amount in the binding quote;
   * rounded display prices are never a source for expectedPrice.
   */
  register?(
    domain: string,
    binding: DomainPriceQuote,
    settings?: DomainPricingSettings,
    holder?: Registrant,
  ): Promise<RegisterResult>;
}
