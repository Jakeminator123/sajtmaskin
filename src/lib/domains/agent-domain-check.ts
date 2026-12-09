/**
 * Domänkoll för Alina (B5, ägarbeslut 2026-12-08): ett namn, valfri TLD.
 *
 * Samma kedja som domänsökningen: registrarens besked först (Loopia för de
 * TLD:er den säljer, Vercel för övriga när nyckeln finns), annars DNS som
 * ledtråd och RDAP via IANA:s bootstrap (`rdap-client.ts`) som besked.
 *
 * Varför bara .se fungerade förut: Alinas ordgrind (`isDomainQuestion`) och
 * namnregexen i `alina-domain-advice.ts` kände bara igen `.se`, `.nu`,
 * `.com`, `.net`, `.io` och `.app`, och RDAP prövades bara när DNS sa ledigt.
 * Ett namn där varken registrar eller DNS gav besked blev alltid okänt.
 *
 * Ledigt sägs bara med ett verifierat besked (#2000): registrarens svar, eller
 * RDAP 404 från registrets egen server. En DNS-ledtråd räcker aldrig.
 */
import { normalizeObservedDomain } from "./domain-observation";
import { isRegistrableDomainName } from "./registrable-domain";

export interface AgentDomainCheck {
  domain: string;
  /** `true` bara när registrar eller RDAP har bekräftat. `null` = okänt. */
  available: boolean | null;
  /** Varifrån beskedet kom. `null` när inget besked kunde verifieras. */
  verifiedBy: "registrar" | "rdap" | "dns" | null;
  priceSek: number | null;
  estimated: boolean;
  renewalSek: number | null;
  purchasable: boolean;
  orderStatus: string | null;
  linked: boolean | null;
}

export type AgentDomainCheckResult = AgentDomainCheck | { domain: string; error: string };

async function rdapRegistered(domain: string): Promise<boolean | null> {
  return import("./rdap-client")
    .then(({ lookupWhois, summarizeWhois }) =>
      lookupWhois(domain).then((whois) => summarizeWhois(whois)?.registered ?? null),
    )
    .catch(() => null);
}

export async function checkDomainForAgent(
  rawDomain: string,
  scope: { chatId: string; userId: string },
): Promise<AgentDomainCheckResult> {
  const normalized = normalizeObservedDomain(rawDomain.toLowerCase().replace(/^www\./u, ""));
  if (!normalized.ok) return { domain: rawDomain.slice(0, 253), error: normalized.error };
  const domain = normalized.domain;
  // Ingen underdomän: en modellvald etikett ska inte nå en främmande namnserver
  // (exfil via DNS), och RDAP 404 för en underdomän är inget besked om ledigt.
  if (!isRegistrableDomainName(domain)) {
    return { domain, error: "Bara ett registrerbart namn (namn.toppdomän) kan kollas, utan underdomän." };
  }
  const [offer, order] = await Promise.all([
    import("./registrar").then(({ resolveDomainOffer }) => resolveDomainOffer(domain)).catch(() => null),
    import("@/lib/db/services/domain-orders")
      .then(({ getDomainOrderSummary }) => getDomainOrderSummary(scope.userId, scope.chatId, domain))
      .catch(() => null),
  ]);
  let available: boolean | null = offer?.available ?? null;
  let purchasable = offer?.purchasable ?? false;
  let verifiedBy: AgentDomainCheck["verifiedBy"] = null;
  const source = offer?.availabilitySource ?? "none";
  if (available !== null && source !== "dns" && source !== "none") {
    // En registrars eget besked rörs inte.
    verifiedBy = "registrar";
  } else if (available === false && source === "dns") {
    // Ett namn med DNS-svar är registrerat.
    verifiedBy = "dns";
  } else {
    // Ingen registrar gav besked: registret (RDAP) får sista ordet.
    const registered = await rdapRegistered(domain);
    available = registered === null ? null : !registered;
    verifiedBy = registered === null ? null : "rdap";
    // Ett köp kräver registrarens besked och pris.
    purchasable = false;
  }
  return {
    domain,
    available,
    verifiedBy,
    priceSek: offer?.quote.customerSek ?? null,
    estimated: !offer?.quote.binding,
    renewalSek: offer?.quote.renewalSek ?? null,
    purchasable: available === true && purchasable,
    orderStatus: order?.status ?? null,
    linked: order?.linked ?? null,
  };
}
