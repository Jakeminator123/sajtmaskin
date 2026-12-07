/**
 * Väg tillbaka till bygget efter ett creditköp.
 *
 * Byggaren öppnar köpvägen när credits tar slut (H25) och skickar med sin
 * egen sökväg. Bara en relativ sökväg till `/builder` på samma ursprung godtas,
 * så att parametern aldrig blir en öppen omdirigering: inga `//`, inga `\`,
 * inget schema och inga kontrolltecken. Värdet valideras där det skapas, i
 * checkout-routen innan det läggs i Stripes adresser och igen när
 * `/buy-credits` läser det. Ren modul utan beroenden: klient och server
 * använder samma regel.
 */

export const BUY_CREDITS_RETURN_TO_PARAM = "returnTo";

const MAX_RETURN_TO_LENGTH = 512;
const PARSE_ORIGIN = "https://sajtmaskin.invalid";

/** Kontrolltecken (C0, DEL, C1) och alla blanksteg, även Unicodes radbrytare. */
function hasUnsafeCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return /\s/u.test(value);
}

function isBuilderPath(pathname: string): boolean {
  return pathname === "/builder" || pathname.startsWith("/builder/");
}

export function sanitizeBuilderReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (!raw || raw.length > MAX_RETURN_TO_LENGTH) return null;
  if (!raw.startsWith("/builder")) return null;
  if (raw.includes("//") || raw.includes("\\") || hasUnsafeCharacter(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, PARSE_ORIGIN);
  } catch {
    return null;
  }
  // Kontrollera igen efter parsningen: `/builder/../x` och `%2e%2e` normaliseras
  // bort från `/builder`.
  if (url.origin !== PARSE_ORIGIN || !isBuilderPath(url.pathname)) return null;
  const path = `${url.pathname}${url.search}${url.hash}`;
  if (path.includes("//") || path.includes("\\")) return null;
  // Parsningen procentkodar tecken utanför ASCII, så sökvägen kan bli längre än
  // det som kom in. Samma gräns gäller det som lämnas ut: då godtas värdet
  // igen nästa gång det läses, och Stripes adresser håller sig korta.
  if (path.length > MAX_RETURN_TO_LENGTH) return null;
  return path;
}

/** Köpsidan, med en giltig väg tillbaka till bygget när en sådan finns. */
export function buyCreditsHref(returnTo: unknown): string {
  const safe = sanitizeBuilderReturnTo(returnTo);
  return safe
    ? `/buy-credits?${BUY_CREDITS_RETURN_TO_PARAM}=${encodeURIComponent(safe)}`
    : "/buy-credits";
}

/**
 * Stripes adresser tillbaka till köpsidan efter betalning och vid avbrutet köp.
 * En giltig väg tillbaka till bygget följer med; allt annat ignoreras.
 */
export function buyCreditsCheckoutUrls(
  baseUrl: string,
  returnTo: unknown,
): { successUrl: string; cancelUrl: string } {
  const safe = sanitizeBuilderReturnTo(returnTo);
  const suffix = safe ? `&${BUY_CREDITS_RETURN_TO_PARAM}=${encodeURIComponent(safe)}` : "";
  return {
    successUrl: `${baseUrl}/buy-credits?success=true&session_id={CHECKOUT_SESSION_ID}${suffix}`,
    cancelUrl: `${baseUrl}/buy-credits?canceled=true${suffix}`,
  };
}
