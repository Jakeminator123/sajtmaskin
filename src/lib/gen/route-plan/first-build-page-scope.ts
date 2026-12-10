/**
 * When the customer's own words ask for pages (ägarbeslut 2026-12-10).
 *
 * A website's first build makes `DEFAULT_FIRST_BUILD_PAGE_COUNT` pages unless
 * the customer chose otherwise: a count (Byggval or «3 sidor» in the text, read
 * as before the default), named pages, literal `/paths`, or words that ask for
 * pages. This file is the last of those. It belongs to the page-word site in
 * the interpretation plan (docs/plans/active/2026-12-08-tolkning-i-stallet-for-ord,
 * §4 rad 26). Its topic test reads only the route plan's existing
 * `WEBSITE_ROUTE_PATTERNS`; what it adds is the sentence frames below.
 *
 * `customerAskedForPages` is read only where the route plan reads page words
 * (`promptPages`: `keyword` and `shadow`); under `matching.routePlan:
 * interpretation` it is bypassed. The customer's page wishes in free text are
 * to come from the interpreter's fields in PR-6 or PR-11, and this file is
 * then removed.
 *
 * Frames that turn the default off:
 * - more than one page: «flera sidor», «separata sidor», «flersidig», «undersidor»
 * - a page of its own: «på en egen sida», «en separat sida», «en undersida»
 * - «lägg till … sida», «add … page»
 * - a page about a route-plan topic: «en sida för priser», «sidan Om oss»,
 *   «kontaktsidan», «en kontakt sida», «a pricing page»
 *
 * A phrase the frames or the patterns miss («Sidan för priserna») keeps the
 * default: with a brief, its page is saved as a suggestion; without one it is
 * not planned, as on `preview`.
 */
import { WEBSITE_ROUTE_PATTERNS } from "./route-patterns";

const L = String.raw`[\p{L}\p{N}_]`;
const BEFORE = String.raw`(?<!${L})`;
const AFTER = String.raw`(?!${L})`;
/** One word, and up to three words: a frame never reaches past the next words, so it cannot swallow the next frame. */
const WORD = String.raw`[\p{L}\p{N}-]+`;
const UP_TO_THREE_WORDS = String.raw`${WORD}(?:[ \t]+${WORD}){0,2}`;

/** The phrase (at most three words) names a route-plan topic: `WEBSITE_ROUTE_PATTERNS`, nothing else. */
export function isPageTopic(phrase: string): boolean {
  const head = phrase.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean).slice(0, 3).join(" ");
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

/** «en sida för priser», «en sida om oss», «a page about pricing»: the preposition and the words after it. */
const PAGE_WITH_TOPIC_RE = new RegExp(
  String.raw`${BEFORE}(?:sida|page)\s+((?:för|om|med|till|about|for|with|on)[ \t]+${UP_TO_THREE_WORDS})`,
  "giu",
);
/** «sidan Om oss», «sidan för priser». */
const THE_PAGE_TOPIC_RE = new RegExp(String.raw`${BEFORE}sidan[ \t]+(${UP_TO_THREE_WORDS})`, "giu");
/** «kontaktsida», «bokningssidan»: the compound word, and its first part. */
const TOPIC_COMPOUND_RE = new RegExp(String.raw`${BEFORE}((\p{L}+?)-?(?:sidorna|sidan|sidor|sida))${AFTER}`, "giu");
/** «en kontakt sida», «the pricing page»: the word before. */
const TOPIC_BEFORE_PAGE_RE = new RegExp(String.raw`${BEFORE}(\p{L}+)[ \t]+(?:sida|sidan|pages?)${AFTER}`, "giu");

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
  return anyMatch(TOPIC_BEFORE_PAGE_RE, text, (m) => isPageTopic(m[1] ?? ""));
}
