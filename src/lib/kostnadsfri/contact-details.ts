/**
 * Kontaktuppgifter i fri text ur bolagsregistret (beslut D3): e-post,
 * webbadress, telefon, organisations- och personnummer samt gatu- och
 * boxadress. Registrets verksamhetstext är fri text, och utkastets inledning,
 * erbjudande och Alinas svarsval görs av den.
 *
 * Hela satsen som bär en uppgift tas bort, inte bara uppgiften: «Kontaktperson
 * Anna Svensson 070-…» lämnar annars ett namn och «Tel 070-…» ett «Tel» som
 * blir en tjänst i utkastet. En uppgift inom parentes tar bara parentesen med
 * sig. Mönstren är snäva: årtal, belopp, mått, klockslag och vägnamn står kvar.
 *
 * Client-safe: no imports.
 */

/** Stands where a contact detail was, until its clause is dropped. A private-use character no text carries. */
const MARK = "";
/** Hyphen, en dash, em dash and non-breaking hyphen, for use inside a character class (the hyphen last). */
const DASH = "–—‑-";
const ADDRESS_END = String.raw`(?=\s*(?:[,.;:)]|$))`;

/** A number after «tel», «tfn», «mobil», «växel» or «fax», whatever its format: «Tel 123 45 67». */
const LABELLED_NUMBER = new RegExp(String.raw`(?<![\p{L}\d])(?:tel(?:efon)?|tfn|mob(?:il)?(?:tel(?:efon)?)?|växel|fax)(?:\.?\s?(?:nr|nummer))?\.?:?\s*\+?\(?\d[\d\s()./${DASH}]{3,}\d`, "giu");
/** «info@firma.se», «info(at)firma.se», «info @ firma.se». The look-behind keeps the search linear. */
const E_MAIL = /(?<![^\s@()<>,;:])[^\s@()<>,;:]+\s?(?:@|\(at\)|\[at\])\s?[^\s@()<>,;:]*\.\p{L}{2,}/giu;
/** «https://firma.se/kontakt», «www.firma.se». */
const WEB_ADDRESS = /(?:https?:\/\/|www\.)[^\s()<>,;]+/giu;
/** «firma.se», «butik.firma.com/kontakt». The top-level domain is captured: only a lower-case one counts, so «ASP.NET» stays. */
const DOMAIN = new RegExp(String.raw`(?<![\p{L}\d@.${DASH}])(?:[\p{L}\d-]{2,}\.)+(se|com|nu|eu|org|net|info|io|shop|store|online|app|biz|fi|dk|de)(?![\p{L}\d-])(?:\/[^\s()<>,;]*)?`, "giu");
/**
 * Swedish phone numbers: «070-123 45 67», «070 - 123 45 67», «(08) 123 45 67»,
 * «08–12 34 56», «+46 (0)70 123 45 67», «0046 70 123 45 67». At least eight
 * digits. A full stop is no separator, so «09.00-17.00» and «01.07.2023» stay,
 * as do codes and classes («SNI 01110 01120», «klass 03 05 09 35»).
 */
const PHONE = new RegExp(String.raw`(?<![\d,])(?<!(?:sni|klass|klasser|kod|koder)[\s.:${DASH}]*)(?:(?:\+|00)46[\s${DASH}]*(?:\(0\)[\s${DASH}]*)?[1-9]|\(0[1-9]\d{0,2}\)|0[1-9])\d{0,2}(?:\s?[/${DASH}]\s?|\s)?\d{2,3}(?:[\s${DASH}]?\d{2,3}){1,3}(?!\d)`, "giu");
const PHONE_MIN_DIGITS = 8;
/** Organisation and personal identity numbers («556000-0000», «19800101-1234») and other runs of ten digits or more. */
const ID_NUMBER = /(?<!\d)(?:(?:\d{6}|\d{8})[-\s]\d{4}|\d{10,12})(?!\d)/gu;
/**
 * «Storgatan 12 B», «Storgatan 5-7, 761 30». The name starts with a capital
 * and the number ends the phrase, so «riksvägen 40», «Kungsleden 40 mil» and a
 * company called «Storgatan 12 Fastigheter AB» stay.
 */
const STREET = new RegExp(String.raw`(?<![\p{L}])\p{Lu}\p{Ll}+(?:gatan|vägen|gränd|gränden|torget|allén|stigen|backen|leden|kajen|esplanaden)\s\d{1,4}(?:[${DASH}]\d{1,4})?(?:\s?[A-Za-z](?![\p{L}]))?(?:,?\s\d{3}\s?\d{2}(?!\d)|${ADDRESS_END})`, "gu");
/** «Box 123», «Box 123, 111 22». */
const BOX = new RegExp(String.raw`(?<![\p{L}])Box\s\d{1,5}(?:,?\s\d{3}\s?\d{2}(?!\d)|${ADDRESS_END})`, "gu");

const MAX_LENGTH = 4_000;

function digits(text: string): number {
  return text.match(/\d/g)?.length ?? 0;
}

function mark(text: string): string {
  return text
    .replace(LABELLED_NUMBER, MARK)
    .replace(E_MAIL, MARK)
    .replace(WEB_ADDRESS, MARK)
    .replace(DOMAIN, (match: string, topLevel: string) => (topLevel === topLevel.toLowerCase() ? MARK : match))
    .replace(PHONE, (match) => (digits(match) >= PHONE_MIN_DIGITS ? MARK : match))
    .replace(ID_NUMBER, MARK)
    .replace(STREET, MARK)
    .replace(BOX, MARK);
}

const MARKED_PARENTHESIS = new RegExp(String.raw`\s*\([^()]*${MARK}[^()]*\)`, "g");
/** After «,», «;» or the end of a sentence, and before «samt». */
const CLAUSE_BREAK = /(?<=[,;.!?])(?=\s|$)|(?=\s+samt\s)/u;

/**
 * The text without the clauses that carry a contact detail; empty when every
 * clause does. A text without any comes back as it is (cut at 4 000 characters).
 */
export function withoutContacts(text: string): string {
  const source = text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text;
  const marked = mark(source);
  if (marked === source) return source;
  const kept = marked
    .replace(MARKED_PARENTHESIS, "")
    .split(CLAUSE_BREAK)
    .filter((clause) => !clause.includes(MARK))
    .join("")
    .replace(/\s+/g, " ")
    .replace(/^(?:\s*(?:samt|och)\s)+/iu, "")
    .replace(/[\s,;:]+$/, "")
    .trim();
  return kept && /[.!?]$/.test(source.trimEnd()) && !/[.!?]$/.test(kept) ? `${kept}.` : kept;
}
