/**
 * When the customer's own words choose the pages (ägarbeslut 2026-12-10).
 *
 * A website's first build makes `DEFAULT_FIRST_BUILD_PAGE_COUNT` pages unless
 * the customer chose otherwise. A choice the customer made in words is never
 * dropped: then the order is planned as before the default. The rule reads the
 * customer's own words only, and two ways:
 *
 * Turns the default off (`customerAskedForPages`):
 * - more than one page: «flera sidor», «separata sidor», «flersidig», «undersidor»
 * - a page of its own: «på en egen sida», «en separat sida», «en undersida»
 * - a page about a topic: «en sida för priser», «en ny sida med galleri»,
 *   «en sida där besökare kan boka», «sidan Om oss», «sidan för priser»
 * - a topic page as one word: «kontaktsida», «prissidan», «Om oss-sidan»
 * - «lägg till … sida», «add … page»
 * - a page count that reads as the site's structure (`isSitePageCount`)
 *
 * Leaves the default on: «Skapa en sida för Kalles VVS», «Gör en ny sida för
 * Bageriet», «en hemsida», «startsidan», «sidan ska vara modern», «vi har 5
 * sidor erfarenhet», «en meny på två sidor». In Swedish «en sida för X» is as
 * often the whole site as a page, so it counts only when X is a page topic.
 */
import { WEBSITE_ROUTE_PATTERNS } from "./route-patterns";

const L = String.raw`[\p{L}\p{N}_]`;
const BEFORE = String.raw`(?<!${L})`;
const AFTER = String.raw`(?!${L})`;

/**
 * Word starts that name a page topic. Words that as often name the whole
 * business («butik», «projekt», «företag», «kunder») are left out.
 */
const TOPIC_STEMS = [
  "kontakt", "pris", "boka", "bokning", "galleri", "bild", "tjänst", "meny", "team", "personal",
  "medarbetare", "faq", "vanliga frågor", "frågor", "nyhet", "blogg", "jobb", "karriär", "event",
  "evenemang", "kurs", "utbildning", "referens", "produkt", "sortiment", "recension", "omdöme",
  "portfolio", "öppettid", "hitta hit", "offert", "statistik", "inloggning", "medlem", "oss",
  "historik", "historia", "erbjudande", "behandling", "nyhetsbrev", "villkor", "integritet",
  "kategori", "anmälan", "lediga", "arbetssätt",
  "pricing", "prices", "contact", "about", "booking", "gallery", "services", "menu", "news",
  "blog", "careers", "jobs", "products", "reviews", "testimonials", "login",
];

/** Possessives and determiners skipped before the topic word. */
const DETERMINERS = new Set([
  "vår", "våra", "vårt", "er", "era", "ert", "min", "mina", "mitt", "din", "dina", "ditt",
  "de", "den", "det", "vad", "hur", "alla", "our", "the", "your", "my",
]);

/** The first page compounds name the site or a place on it, not a topic. */
const NON_TOPIC_COMPOUND = /^(?:hem|start|webb|landnings|fram|en|in|ut|bak|sajt|mitt|sist|bak|insid|bok|för)$/iu;

function isPageTopic(phrase: string): boolean {
  const words = phrase.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  while (words.length > 0 && DETERMINERS.has(words[0]!)) words.shift();
  const head = words.slice(0, 2).join(" ");
  if (!head) return false;
  if (TOPIC_STEMS.some((stem) => head.startsWith(stem))) return true;
  // The route plan's own topic words, for what the stems miss.
  return WEBSITE_ROUTE_PATTERNS.some((entry) => entry.match.test(head) && !/\b(company|story|work|projekt)\b/i.test(head));
}

/** «flera sidor», «separata sidor», «flersidig», «undersidor», «egen sida», «add a page». */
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

/** «en sida för priser», «a page about the team»: a page with a topic after the preposition. */
const PAGE_WITH_TOPIC_RE = new RegExp(
  String.raw`${BEFORE}(?:sida|page)\s+(?:för|om|med|till|about|for|with|on)\s+([\p{L}\p{N} -]{1,40})`,
  "giu",
);
/** «en sida där besökare kan boka tid»: a page for something the visitor does. */
const PAGE_WHERE_RE = new RegExp(
  String.raw`${BEFORE}(?:sida|page)\s+(?:där|where)\s+([^.!?\n]{1,60})`,
  "giu",
);
/** «sidan Om oss», «Sidan för priser», «sidan med kontaktuppgifter». */
const THE_PAGE_TOPIC_RE = new RegExp(
  String.raw`${BEFORE}sidan\s+(?:om\s+|för\s+|med\s+)?([\p{L}\p{N} -]{1,40})`,
  "giu",
);
/** «kontaktsida», «prissidan», «Om oss-sidan», «FAQ-sida». */
const TOPIC_COMPOUND_RE = new RegExp(
  String.raw`${BEFORE}(\p{L}+?)-?(?:sidorna|sidan|sidor|sida)${AFTER}`,
  "giu",
);
/** «the pricing page», «a contact page». */
const ENGLISH_TOPIC_PAGE_RE = new RegExp(String.raw`${BEFORE}(\p{L}+)\s+pages?${AFTER}`, "giu");

/** Words a visitor action names in «en sida där …». */
const VISITOR_ACTION_RE = /(?<![\p{L}])(?:boka|bokar|beställa|beställer|köpa|köper|handla|anmäla|logga in|läsa|se|hitta|kontakta|ladda ner|book|buy|order|sign up|log in|read)(?![\p{L}])/iu;

function anyMatch(re: RegExp, text: string, test: (group: string) => boolean): boolean {
  re.lastIndex = 0;
  for (const match of text.matchAll(re)) {
    if (test(match[1] ?? "")) return true;
  }
  return false;
}

/** The customer's own words ask for pages beyond the start page. */
export function customerAskedForPages(text: string): boolean {
  if (!text) return false;
  if (MULTI_PAGE_RE.test(text)) return true;
  if (anyMatch(PAGE_WITH_TOPIC_RE, text, isPageTopic)) return true;
  if (anyMatch(PAGE_WHERE_RE, text, (rest) => VISITOR_ACTION_RE.test(rest))) return true;
  if (anyMatch(THE_PAGE_TOPIC_RE, text, isPageTopic)) return true;
  if (anyMatch(TOPIC_COMPOUND_RE, text, (stem) => !NON_TOPIC_COMPOUND.test(stem) && isPageTopic(stem))) return true;
  return anyMatch(ENGLISH_TOPIC_PAGE_RE, text, (word) => /^(?:pricing|contact|about|booking|gallery|services|menu|team|faq|news|blog|careers|jobs|products|reviews|testimonials)$/i.test(word));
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
