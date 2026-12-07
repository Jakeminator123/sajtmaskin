import { normalizeObservedDomain } from "./domain-observation";

export function isDomainQuestion(question: string): boolean {
  return /(?:domän|dom[aä]nnamn|domain|DNS|CNAME|AAAA|registrera.{0,40}\.se\b|(?:ledig|köp|sök).{0,50}\.se\b|\.se\b.{0,40}(?:ledig|köp))/i.test(
    question,
  );
}

export async function domainAdvice(
  question: string,
  chatId: string,
  userId: string,
): Promise<string> {
  const instruction =
    "Kundens sajt publiceras på Vercel. För domänköp eller koppling, hänvisa till knappen Sök eller koppla domän. Kunden lämnar innehavaruppgifter och godkänner priset i byggaren. Föreslå gärna namn. Ange tillgänglighet och pris endast med belagd uppgift.";
  const name = question.match(
    /(?:^|[\s"'(])([\p{L}\d-]+(?:\.[\p{L}\d-]+)*\.(?:se|nu|com|net|io|app))(?=[\s.,!?;:)"']|$)/iu,
  )?.[1];
  const normalized = name && normalizeObservedDomain(name.toLowerCase());
  if (!normalized || !normalized.ok) return instruction;
  const [offer, order] = await Promise.all([
    import("./registrar")
      .then(({ resolveDomainOffer }) => resolveDomainOffer(normalized.domain))
      .catch(() => null),
    import("@/lib/db/services/domain-orders")
      .then(({ getDomainOrderSummary }) => getDomainOrderSummary(userId, chatId, normalized.domain))
      .catch(() => null),
  ]);
  let available = offer?.available ?? null;
  let purchasable = offer?.purchasable ?? false;
  /**
   * DNS-beskedet är bara en ledtråd: ett registrerat namn utan DNS svarar
   * NXDOMAIN och ser ledigt ut. Samma kontroll som domänsökningen
   * (`api/domains/check`): registret får sista ordet, och utan registrets
   * besked är ledigt ingen bekräftad uppgift. En registrars eget besked rörs inte.
   */
  if (offer?.availabilitySource === "dns" && available === true) {
    const registered = await import("./rdap-client")
      .then(({ lookupWhois, summarizeWhois }) =>
        lookupWhois(normalized.domain).then((whois) => summarizeWhois(whois)?.registered ?? null),
      )
      .catch(() => null);
    if (registered !== false) {
      available = registered === true ? false : null;
      purchasable = false;
    }
  }
  return (
    instruction +
    "\nBekräftade uppgifter för detta namn och denna kunds chatt:\n" +
    JSON.stringify({
      domain: normalized.domain,
      available,
      priceSek: offer?.quote.customerSek ?? null,
      estimated: !offer?.quote.binding,
      renewalSek: offer?.quote.renewalSek ?? null,
      purchasable,
      orderStatus: order?.status ?? null,
      linked: order?.linked ?? null,
    })
  );
}
