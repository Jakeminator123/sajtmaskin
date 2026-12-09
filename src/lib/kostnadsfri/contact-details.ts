/**
 * Kontaktuppgifter i fri text ur bolagsregistret (beslut D3): e-post,
 * webbadress, telefon, organisations- och personnummer samt gatu- och
 * boxadress. Registrets verksamhetstext är fri text, och utkastets inledning,
 * erbjudande och Alinas svarsval görs av den.
 *
 * Hela meningen som bär en uppgift tas bort, inte bara uppgiften. Då blir
 * varken en etikett («Tel», «Org.nr.»), ett namn («Kontaktperson Anna
 * Svensson, 070-…») eller en halv parentes kvar och görs till en tjänst i
 * utkastet. Uppgifterna är sällsynta i registertext, så mönstren är snäva:
 * årtal, belopp, mått, klockslag, koder och vägnamn står kvar.
 *
 * Client-safe: no imports.
 */

/** Stands where a contact detail was, until its sentence is dropped. A private-use character no text carries. */
const MARK = "";
/** Hyphen, en dash, em dash and non-breaking hyphen, for use inside a character class (the hyphen last). */
const DASH = "–—‑-";
const POSTAL_CODE = String.raw`,?\s\d{3}\s?\d{2}(?!\d)`;
const PHRASE_END = String.raw`(?=\s*(?:[,.;:!?)]|$))`;

/** A number after «tel», «tfn», «mobil», «växel» or «fax», whatever its format: «Tel 123 45 67». */
const LABELLED_NUMBER = new RegExp(String.raw`(?<![\p{L}\d])(?:tel(?:efon)?|tfn|mob(?:il)?(?:tel(?:efon)?)?|växel|fax)(?:\.?\s?(?:nr|nummer))?\.?:?\s*\+?\(?\d[\d\s()./${DASH}]{3,}\d`, "giu");
/** «info@firma.se», «info(at)firma.se», «info @ firma.se». The look-behind keeps the search linear. */
const E_MAIL = /(?<![^\s@()<>,;:])[^\s@()<>,;:]+\s?(?:@|\(at\)|\[at\])\s?[^\s@()<>,;:]*\.\p{L}{2,}/giu;
/** «https://firma.se/kontakt», «www.firma.se». */
const WEB_ADDRESS = /(?:https?:\/\/|www\.)[^\s()<>,;]+/giu;
/**
 * «firma.se», «butik.firma.com/kontakt». The top-level domain is captured:
 * only a lower-case one counts, so «ASP.NET» and «möbler.Se även» stay.
 */
const DOMAIN = new RegExp(String.raw`(?<![\p{L}\d@.${DASH}])(?:[\p{L}\d-]{2,}\.)+(se|com|nu|eu|org|net|info|io|shop|store|online|app|biz|no|fi|dk)(?![\p{L}\d-])(?:\/[^\s()<>,;]*)?`, "giu");
/**
 * Swedish phone numbers: «070-123 45 67», «070 - 123 45 67», «(08) 123 45 67»,
 * «08–12 34 56», «+46 (0)70 123 45 67», «0046 70 123 45 67». At least eight
 * digits. Left alone: numbers after «SNI», «klass» and «kod», opening hours
 * («0900-1700») and, as a full stop is no separator, «09.00-17.00».
 */
const PHONE = new RegExp(
  String.raw`(?<!\d)(?<!\d,)(?<!(?<![\p{L}])(?:sni|klass|klasser|kod|koder)[\s.:,\d${DASH}]*)` +
    String.raw`(?!\d{4}\s?[${DASH}]\s?\d{4}(?![\s${DASH}]?\d))` +
    String.raw`(?:(?:\+|00)46[\s${DASH}]*(?:\(0\)[\s${DASH}]*)?[1-9]|\(0[1-9]\d{0,2}\)|0[1-9])\d{0,2}(?:\s?[/${DASH}]\s?|\s)?\d{2,3}(?:[\s${DASH}]?\d{2,3}){1,3}(?!\d)`,
  "giu",
);
const PHONE_MIN_DIGITS = 8;
/** «070.123.45.67»: four groups, which neither a time («09.00») nor a date («01.07.2023») has. */
const DOTTED_PHONE = /(?<![\d.,])0[1-9]\d{0,2}\.\d{2,3}\.\d{2}\.\d{2}(?![\d.])/gu;
/**
 * Organisation and personal identity numbers («556000-0000», «556000–0000»,
 * «19800101-1234») and other runs of ten to twelve digits, but not a round
 * amount («1000000000»).
 */
const ID_NUMBER = new RegExp(String.raw`(?<!\d)(?:(?:\d{6}|\d{8})[\s${DASH}]\d{4}|\d{10,12})(?!\d)`, "gu");
/** «Storgatan 12», in any case and wherever it stands: these endings are street names. */
const STREET = /(?<![\p{L}])\p{L}{2,}(?:gatan|gränd|gränden|allén|esplanaden)\s\d{1,4}(?!\d)/giu;
/**
 * «Industrivägen 7, Norrtälje», «Industrivägen 7 i Norrtälje», «HÖGNÄSVÄGEN 4,
 * 196 34». These endings are also ordinary words, so the name must start with
 * a capital and the number must end the phrase: «riksvägen 40.», «Kungsleden
 * 40 mil» and «Stortorget 2 dagar» stay.
 */
const NAMED_ROAD = new RegExp(String.raw`(?<![\p{L}])\p{L}{2,}(?:vägen|leden|stigen|backen|torget|kajen)\s\d{1,4}(?:[${DASH}]\d{1,4})?(?:\s?[a-z](?![\p{L}]))?(?:${POSTAL_CODE}|${PHRASE_END}|(?=\s+i\s+\p{Lu}))`, "giu");
/** «Box 123», «Box 123, 111 22». */
const BOX = new RegExp(String.raw`(?<![\p{L}])Box\s\d{1,5}(?:${POSTAL_CODE}|${PHRASE_END})`, "gu");

const MAX_LENGTH = 4_000;

function digits(text: string): number {
  return text.match(/\d/g)?.length ?? 0;
}

function startsWithCapital(text: string): boolean {
  const first = text.charAt(0);
  return first !== first.toLocaleLowerCase("sv-SE");
}

function mark(text: string): string {
  return text
    .replace(LABELLED_NUMBER, MARK)
    .replace(E_MAIL, MARK)
    .replace(WEB_ADDRESS, MARK)
    // «Art.no 1234» is an article number, not a Norwegian domain.
    .replace(DOMAIN, (match: string, topLevel: string) => (topLevel === topLevel.toLowerCase() && !/^art\.no$/i.test(match) ? MARK : match))
    .replace(PHONE, (match) => (digits(match) >= PHONE_MIN_DIGITS ? MARK : match))
    .replace(DOTTED_PHONE, MARK)
    .replace(ID_NUMBER, (match) => (/^[1-9]\d?0{8,}$/.test(match) ? match : MARK))
    .replace(STREET, MARK)
    .replace(NAMED_ROAD, (match) => (startsWithCapital(match) ? MARK : match))
    .replace(BOX, MARK);
}

/** After a full stop, «!» or «?» when a capital follows, so «Org.nr. 556…» and «t.ex. på» stay in one sentence. */
const SENTENCE_BREAK = /(?<=[.!?])\s+(?=\p{Lu})/u;

/**
 * The text without the sentences that carry a contact detail; empty when every
 * sentence does. A text without any comes back as it is (cut at 4 000 characters).
 */
export function withoutContacts(text: string): string {
  const source = text.length > MAX_LENGTH ? text.slice(0, MAX_LENGTH) : text;
  const marked = mark(source);
  if (marked === source) return source;
  return marked
    .split(SENTENCE_BREAK)
    .filter((sentence) => !sentence.includes(MARK))
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .join(" ");
}
