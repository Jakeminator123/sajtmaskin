/**
 * Kontaktuppgifter i fri text ur bolagsregistret (beslut D3): e-post,
 * webbadress, telefon, organisations- och personnummer samt gatuadress.
 * Registrets verksamhetstext är fri text, och utkastets inledning, erbjudande
 * och Alinas svarsval görs av den. Uppgifterna tas bort där, så de varken blir
 * en tjänst i utkastet eller följer med till bygget. Årtal, belopp och
 * intervall står kvar. Personnamn känns inte igen.
 *
 * Client-safe: no imports.
 */

/** «Tel:», «E-post», «Org.nr» and the like, removed together with the detail they introduce. */
const LABEL = String.raw`(?:(?<![\p{L}\d])(?:tel(?:efon)?(?:nummer|nr)?|mobil(?:nummer|nr)?|växel|fax|e-?post(?:adress)?|e-?mail|mejl(?:adress)?|hemsida|webb(?:plats|sida|adress)?|org(?:anisations)?\.?\s?(?:nr|nummer)|personnummer|besöksadress|postadress|adress)\.?:?\s*)?`;
const NOT_IN_ADDRESS = String.raw`[^\s()<>,;]`;

/** A number after «tel», «mobil», «växel» or «fax», whatever its format: «Tel 123 45 67». */
const LABELLED_NUMBER = /(?<![\p{L}\d])(?:tel(?:efon)?(?:nummer|nr)?|mobil(?:nummer|nr)?|växel|fax)\.?:?\s*\+?\(?\d[\d\s()./-]{3,}\d/giu;
/** «info@firma.se», «info(at)firma.se». */
const E_MAIL = new RegExp(`${LABEL}[^\\s@()<>,;:]+(?:@|\\s?(?:\\(at\\)|\\[at\\])\\s?)[^\\s@()<>,;:]*[^\\s@()<>,;:.]`, "giu");
/** «https://firma.se/kontakt», «www.firma.se». */
const WEB_ADDRESS = new RegExp(`${LABEL}(?:https?:\\/\\/|www\\.)${NOT_IN_ADDRESS}*[^\\s()<>,;.]`, "giu");
/** «firma.se», «butik.firma.com/kontakt». The top-level domain is captured: only a lower-case one counts. */
const DOMAIN = new RegExp(`${LABEL}(?<![\\p{L}\\d@.-])(?:[\\p{L}\\d-]{2,}\\.)+(se|com|nu|eu|org|info|fi|no|dk)(?![\\p{L}\\d-])(?:\\/${NOT_IN_ADDRESS}*)?`, "giu");
/**
 * Swedish phone numbers: «070-123 45 67», «070 - 123 45 67», «(08) 123 45 67»,
 * «070.123.45.67», «+46 (0)70 123 45 67», «0046 70 123 45 67». At least eight
 * digits, so «Klass 07 08 09» stays.
 */
const PHONE = new RegExp(`${LABEL}(?<![\\d,])(?:(?:\\+|00)46[\\s.-]*(?:\\(0\\)[\\s.-]*)?[1-9]|\\(0[1-9]\\d{0,2}\\)|0[1-9])\\d{0,3}(?:\\s?[-/.]\\s?|\\s)?\\d{2,3}(?:[\\s.-]?\\d{2,3}){1,3}(?!\\d)`, "giu");
/** Organisation and personal identity numbers («556000-0000», «19800101-1234») and other runs of ten digits or more. */
const ID_NUMBER = new RegExp(`${LABEL}(?<!\\d)(?:(?:\\d{6}|\\d{8})[-\\s]\\d{4}|\\d{10,12})(?!\\d)`, "giu");
/** «Storgatan 12 B», with a postal code when one follows. */
const STREET = new RegExp(`${LABEL}(?<![\\p{L}])\\p{L}{2,}(?:gatan|vägen|gränd|gränden|torget|allén|stigen|backen|leden|kajen|esplanaden)\\s\\d{1,4}(?:\\s?[a-z](?![\\p{L}]))?(?:,?\\s\\d{3}\\s?\\d{2}(?!\\d))?`, "giu");

const MAX_LENGTH = 4_000;

/** The text without contact details. A text that has none comes back unchanged. */
export function withoutContacts(text: string): string {
  const source = text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text;
  const removed = source
    .replace(LABELLED_NUMBER, " ")
    .replace(E_MAIL, " ")
    .replace(WEB_ADDRESS, " ")
    .replace(DOMAIN, (match: string, topLevel: string) => (topLevel === topLevel.toLowerCase() ? " " : match))
    .replace(PHONE, (match) => ((match.match(/\d/g)?.length ?? 0) >= 8 ? " " : match))
    .replace(ID_NUMBER, " ")
    .replace(STREET, " ");
  if (removed === source) return source;
  return removed
    // What the removed detail leaves behind: «( )», «, och .», « ,».
    .replace(/\(\s*\)/g, " ")
    .replace(/(^|[,;:(])\s*(?:och|samt|eller)\s*(?=[,;:.)]|$)/giu, "$1")
    .replace(/\s+([,;:])/g, "$1")
    .replace(/\s+\.(?=\s|$)/g, ".")
    .replace(/[,;:]+(?=[,;:.])/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:.]+/, "")
    .trim();
}

/** Words a removed contact detail can leave on its own: «Ring 070…» becomes «Ring». */
const LEFTOVER = new Set([
  "tel", "telefon", "mobil", "fax", "växel", "e-post", "epost", "mejl", "mejla", "mail", "maila", "kontakt", "kontakta",
  "hemsida", "webb", "org", "nr", "ring", "samt", "och", "eller", "på", "via", "se", "oss",
]);

/**
 * The text as it may be shown and sent on: without contact details, and empty
 * when nothing but the words around a removed detail is left.
 */
export function publicText(text: string): string {
  const clean = withoutContacts(text);
  if (clean === text) return text;
  const words = clean.toLocaleLowerCase("sv-SE").split(/[^\p{L}-]+/u).filter(Boolean);
  return words.some((word) => word.length >= 2 && !LEFTOVER.has(word)) ? clean : "";
}
