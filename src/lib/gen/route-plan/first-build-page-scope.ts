/**
 * When the customer's own words choose the pages (ägarbeslut 2026-12-10).
 *
 * A website's first build makes `DEFAULT_FIRST_BUILD_PAGE_COUNT` pages unless
 * the customer chose otherwise. This file belongs to the page-word site in the
 * interpretation plan (docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord,
 * §4 rad 26) and brings no word list of its own: the topic test reads only the
 * route plan's existing `WEBSITE_ROUTE_PATTERNS`. What it adds is sentence
 * frames around them, the counterpart of the existing one-page words.
 *
 * `customerAskedForPages` is read only where the route plan reads page words
 * (`promptPages`, `keyword` and `shadow`); under `matching.routePlan:
 * interpretation` the brief, Byggval's count and literal `/paths` decide. The
 * customer's page wishes in free text are to come from the interpreter's fields
 * in PR-6 or PR-11, and this file is then removed.
 *
 * Turns the default off:
 * - more than one page: «flera sidor», «separata sidor», «flersidig», «undersidor»
 * - a page of its own: «på en egen sida», «en separat sida», «en undersida»
 * - «lägg till … sida», «add … page»
 * - a page about a route-plan topic: «en sida för priser», «sidan Om oss»,
 *   «kontaktsidan», «bokningssida», «a pricing page»
 *
 * A phrase the frames or the patterns miss («Sidan för priserna») is not lost:
 * the default holds and the brief's page is saved as a suggestion.
 *
 * `isSitePageCount` sharpens the existing explicit count in the text («tre
 * sidor»): it counts only when the number is the site's.
 */
import { WEBSITE_ROUTE_PATTERNS } from "./route-patterns";

const L = String.raw`[\p{L}\p{N}_]`;
const BEFORE = String.raw`(?<!${L})`;
const AFTER = String.raw`(?!${L})`;

/** The first one or two words name a route-plan topic (`WEBSITE_ROUTE_PATTERNS`). */
function isPageTopic(phrase: string): boolean {
  const head = phrase.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean).slice(0, 2).join(" ");
  return head.length > 0 && WEBSITE_ROUTE_PATTERNS.some((entry) => entry.match.test(head));
}

/** «flera sidor», «separata sidor», «flersidig», «undersidor», «egen sida», «lägg till en sida», «add a page». */
const MULTI_PAGE_RE = new RegExp(
  [
    String.raw`${BEFORE}(?:flera|fler|många|separata|egna|några|several|multiple|separate)\s+(?:under)?(?:sidor|sidorna|pages)${AFTER}`,
    String.raw`${BEFORE}flersidig\p{L}*`,
    String.raw`${BEFORE}multi-?page${AFTER}`,
    String.raw`${BEFORE}undersid(?:a|an|or|orna)${AFTER}`,
    String.raw`${BEFORE}subpages?${AFTER}`,
    String.raw`${BEFORE}(?:egen|eget|separat|särskild|enskild)\s+(?:under)?sida${AFTER}`,
    String.raw`${BEFORE}(?:own|separate|dedicated)\s+page${AFTER}`,
    String.raw`${BEFORE}(?:lägg|lägga|lägger)\s+(?:gärna\s+|också\s+|även\s+)?till${AFTER}[\s\S]{0,32}?${BEFORE}(?:sida|sidor)${AFTER}`,
    String.raw`${BEFORE}add${AFTER}[\s\S]{0,32}?${BEFORE}pages?${AFTER}`,
  ].join("|"),
  "iu",
);

/** «en sida för priser», «a page about pricing»: the topic follows the preposition. */
const PAGE_WITH_TOPIC_RE = new RegExp(
  String.raw`${BEFORE}(?:sida|page)\s+(?:för|om|med|till|about|for|with|on)\s+([\p{L}\p{N} -]{1,40})`,
  "giu",
);
/** «sidan Om oss», «sidan för priser»: the words after «sidan», preposition included. */
const THE_PAGE_TOPIC_RE = new RegExp(String.raw`${BEFORE}sidan\s+([\p{L}\p{N} -]{1,40})`, "giu");
/** «kontaktsida», «bokningssidan»: the compound word, and its first part. */
const TOPIC_COMPOUND_RE = new RegExp(String.raw`${BEFORE}((\p{L}+?)-?(?:sidorna|sidan|sidor|sida))${AFTER}`, "giu");
/** «the pricing page», «a contact page». */
const ENGLISH_TOPIC_PAGE_RE = new RegExp(String.raw`${BEFORE}(\p{L}+)\s+pages?${AFTER}`, "giu");

function anyMatch(re: RegExp, text: string, test: (match: RegExpMatchArray) => boolean): boolean {
  re.lastIndex = 0;
  for (const match of text.matchAll(re)) {
    if (test(match)) return true;
  }
  return false;
}

/** The customer's own words ask for pages beyond the start page. */
export function customerAskedForPages(text: string): boolean {
  if (!text) return false;
  if (MULTI_PAGE_RE.test(text)) return true;
  if (anyMatch(PAGE_WITH_TOPIC_RE, text, (m) => isPageTopic(m[1] ?? ""))) return true;
  if (anyMatch(THE_PAGE_TOPIC_RE, text, (m) => isPageTopic(m[1] ?? ""))) return true;
  if (anyMatch(TOPIC_COMPOUND_RE, text, (m) => isPageTopic(m[1] ?? "") || isPageTopic(m[2] ?? ""))) return true;
  return anyMatch(ENGLISH_TOPIC_PAGE_RE, text, (m) => isPageTopic(m[1] ?? ""));
}

const COUNT_WORD = String.raw`(?:\d{1,2}|två|tre|fyra|fem|sex|sju|åtta|nio|tio|two|three|four|five|six|seven|eight|nine|ten)`;
const PAGE_COUNT_RE = new RegExp(
  String.raw`${BEFORE}${COUNT_WORD}\s+(?:under)?(?:sidor|sidorna|pages|views|vyer)${AFTER}`,
  "giu",
);
/** A count of a document's pages, not the site's: «en meny på två sidor». */
const DOCUMENT_BEFORE_RE = /(?<![\p{L}])(?:meny|menyn|broschyr|broschyren|pdf|pdf:en|dokument|dokumentet|katalog|katalogen|rapport|rapporten|folder|cv|tidning|bok|boken|menu|brochure|document|report|book)(?![\p{L}])/iu;
/** What may follow a page count of the site: punctuation, the end or a linking word. */
const SITE_COUNT_FOLLOW_RE = /^\s*(?:$|[,.;:!?)\-–]|(?:med|för|och|där|som|plus|i|på|totalt|inklusive|samt|om|till|with|for|and|in|total|including|that|where)(?![\p{L}]))/iu;

/**
 * A page count in the text that reads as the site's structure: «fyra sidor»,
 * «en sajt med 3 sidor: …». Not «vi har 5 sidor erfarenhet» (the count
 * describes a following noun) or «en meny på två sidor» (a document's pages).
 */
export function isSitePageCount(text: string): boolean {
  PAGE_COUNT_RE.lastIndex = 0;
  for (const match of text.matchAll(PAGE_COUNT_RE)) {
    const index = match.index ?? 0;
    const before = text.slice(Math.max(0, index - 30), index);
    const after = text.slice(index + match[0].length);
    if (DOCUMENT_BEFORE_RE.test(before)) continue;
    if (!SITE_COUNT_FOLLOW_RE.test(after)) continue;
    return true;
  }
  return false;
}
