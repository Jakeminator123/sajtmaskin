/**
 * Är namnet en registrerbar domän (namn.toppdomän), utan underdomän?
 *
 * Alinas `check_domain` kräver inget klick. Med en underdomän kunde en
 * modellvald etikett (`<samtalsdata>.angripare.example`) nå angriparens egen
 * namnserver via DNS. Ett registrerbart namn slås bara upp hos toppdomänens
 * register, registraren och RDAP, som ingen angripare styr.
 *
 * Avsiktligt utan publik suffixlista: två etiketter, eller tre under ett av de
 * vanliga andranivåsuffixen nedan. Allt annat avvisas.
 */
const SECOND_LEVEL_SUFFIXES: ReadonlySet<string> = new Set([
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au",
  "co.nz", "org.nz", "net.nz",
  "co.za", "co.jp", "co.in", "com.br", "com.mx", "com.tr", "com.cn", "com.ar",
]);

export function isRegistrableDomainName(domain: string): boolean {
  const labels = domain.toLowerCase().split(".");
  if (labels.some((label) => !label)) return false;
  if (labels.length === 2) return !SECOND_LEVEL_SUFFIXES.has(labels.join("."));
  return labels.length === 3 && SECOND_LEVEL_SUFFIXES.has(labels.slice(1).join("."));
}
