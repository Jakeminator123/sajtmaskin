import { detectFollowUpCapabilities } from "@/lib/builder/follow-up-capability-detection";
import { stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import { outsidePageSubject, splitPageSubject } from "@/lib/builder/page-subject";
import { isTermFullyNegated } from "@/lib/builder/prompt-negation";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { escapeRegexLiteral, uWord, uWordRegex } from "@/lib/utils/unicode-word-boundary";
import type { ScaffoldContractRoute, ScaffoldManifest } from "../scaffolds/types";
import { APP_ROUTE_PATTERNS, type RoutePatternEntry, WEBSITE_ROUTE_PATTERNS } from "./route-patterns";
import { normalizeRoutePath } from "./path-utils";

type BriefPageLike = {
  path?: unknown;
  name?: unknown;
  purpose?: unknown;
};

type RouteLike = {
  path: string;
  name: string;
  intent: string;
  required: boolean;
};

// Keep removal language explicit so "utan ..." copy/layout phrasing
// does not silently delete routes during follow-ups.
const ROUTE_REMOVAL_VERB_RE =
  /\b(remove|delete|drop|ta bort|plocka bort|radera)\b/i;
const ROUTE_REMOVAL_CONTEXT_RE =
  /\b(page|pages|route|routes|sida|sidor|sidan|sidorna)\b|[a-zåäö]+sida(?:n|rna)?\b/i;
const ROUTE_PATH_MENTION_RE = /\/[a-z0-9/_-]*/gi;
// A location preposition directly before a path mention ("remove the hero from
// /about", "ta bort knappen på /priser") means the removal targets content ON
// that page, not the page/route itself — so it must NOT delete the route.
const LOCATION_PREPOSITION_BEFORE_PATH_RE =
  /\b(?:from|on|in|into|inside|within|at|på|i|från|ur|inuti|hos)\s+$/i;

const EXPLICIT_ADD_ROUTE_PATTERNS = [
  /\b(?:add|create|make)\b[\s\S]{0,32}\b(?:new\s+)?(?:page|route)\b/i,
  /\b(?:new\s+)(?:page|route)\b/i,
  /\b(?:lägg till|skapa)\b[\s\S]{0,32}\b(?:en\s+ny\s+|ny\s+)?(?:sida|route)\b/i,
  /\b(?:ny\s+)(?:sida|route)\b/i,
];

const SUBJECT_COORDINATOR = uWord(String.raw`(?:and|och|samt|plus|then|sedan)`);
const SUBJECT_CLAUSE_BOUNDARY = String.raw`(?:[,.;!?\n]|(?<=\s)[&+](?=\s)|${SUBJECT_COORDINATOR})`;
const SUBJECT_EDIT_CLAUSE_RE = new RegExp(
  String.raw`(?:^|${SUBJECT_CLAUSE_BOUNDARY})\s*(?:(?:please|also)\s+)?` +
  uWord(String.raw`(?:polish|edit|update|improve|rewrite|redesign|adjust|change|putsa|redigera|ändra|uppdatera|förbättra)`),
  "giu",
);
const SUBJECT_ADDITION_LIST_TAIL_RE = new RegExp(
  String.raw`(?:,\s*(?:${SUBJECT_COORDINATOR}\s+)?|${SUBJECT_COORDINATOR}\s+|[&+]\s*)(?:(?:an?|en|ett)\s+)?$`,
  "iu",
);

/** Retain dots inside names and abbreviations while scoping imperative intent. */
function lastSubjectSentencePrefix(text: string): string {
  let start = 0;
  for (const separator of text.matchAll(/[;!?\n]|\.(?=\s|$)/gu)) {
    if (separator[0] === ".") {
      const token = text.slice(0, separator.index).match(/[\p{L}.]+$/u)?.[0] ?? "";
      if (
        /^(?:dr|mr|mrs|ms|prof|sr|jr|st|vs|e\.g|i\.e|t\.ex|bl\.a)$/iu.test(token) ||
        /^(?:\p{L}\.)+\p{L}$/u.test(token)
      ) continue;
    }
    start = separator.index + 1;
  }
  return text.slice(start);
}

const PAGE_NOUN = String.raw`(?:sidor|sida|pages?|routes?|vyer?|views?)`;
const PAGE_NOUN_PLURAL = String.raw`(?:sidor|pages|routes|vyer|views)`;
const PAGE_NOUN_SINGULAR = String.raw`(?:sidan?|pages?|routes?|vyer?|views?)`;

const EXPLICIT_PAGE_COUNT_RE = new RegExp(uWord(String.raw`(\d{1,2})\s*${PAGE_NOUN}`), "iu");

const WORD_NUMBER_COUNTS: Readonly<Record<string, number>> = {
  två: 2,
  tre: 3,
  fyra: 4,
  fem: 5,
  sex: 6,
  sju: 7,
  åtta: 8,
  nio: 9,
  tio: 10,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const WORD_PAGE_COUNT_RE = new RegExp(
  uWord(
    String.raw`(två|tre|fyra|fem|sex|sju|åtta|nio|tio|two|three|four|five|six|seven|eight|nine|ten)\s+${PAGE_NOUN_PLURAL}`,
  ),
  "iu",
);

/**
 * "en sida" / "one page" is an article or add-intent far more often than a
 * cap. Require a restrictive marker (bara/endast/enda/only/single/…).
 * Marker and page noun may be a few words apart for "den enda sida".
 */
const RESTRICTIVE_ONE_PAGE_RE = new RegExp(
  uWord(
    String.raw`(?:` +
      String.raw`(?:bara|endast|enbart)\s+(?:på\s+)?en\s+${PAGE_NOUN_SINGULAR}(?!\s+till(?![\p{L}\p{N}_]))` +
      String.raw`|(?:en|den)\s+enda\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|(?:max|högst)\s+en\s+${PAGE_NOUN_SINGULAR}(?!\s+till(?![\p{L}\p{N}_]))` +
      String.raw`|en\s*\(\s*1\s*\)\s*${PAGE_NOUN_SINGULAR}` +
      String.raw`|en\s+${PAGE_NOUN_SINGULAR}\s+totalt` +
      String.raw`|allt(?:\s+\p{L}+){0,3}\s+på\s+en\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|(?:only|just)\s+one\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|a\s+single\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|(?:single|one)-${PAGE_NOUN_SINGULAR}` +
      String.raw`|ensides(?:sajt|webbsajt|webbplats|hemsida)` +
      String.raw`|one\s+${PAGE_NOUN_SINGULAR}\s+only` +
      // Bare "on one page" is location ("put X on one page and Y on another"),
      // not a site cap — require all/just/only/everything.
      String.raw`|(?:all|everything|just|only)\s+on\s+one\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`)`,
  ),
  "iu",
);

/**
 * A restrictive phrase can describe content placement instead of site scope:
 * "Put the form only on one page". Keep those clauses from becoming a cap,
 * while still accepting standalone/site-wide phrasing such as "only on one
 * page". Site-wide objects are recognized separately below.
 */
const LOCATIVE_CONTENT_ONE_PAGE_RE = new RegExp(
  String.raw`(?:` +
    String.raw`(?:please\s+)?(?:put|place|show|display|include|render|keep|have)\s+[\s\S]{1,80}(?:(?:only|just)\s+on\s+(?:one|1)|on\s+1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:^|[,;]\s*|(?:and|but|och|men)\s+)(?:[\p{L}\p{N}_-]+\s+){1,8}(?:appears?|is\s+(?:shown|displayed|kept|included|rendered)|exists?|lives?|stays?)\s+(?:(?:only|just)\s+on\s+(?:one|1)|on\s+1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:visa|placera|lägg|håll|ha)\s+[\s\S]{1,80}(?:(?:bara|endast|enbart)\s+på\s+(?:en|1)|på\s+1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:^|[,;]\s*|(?:and|but|och|men)\s+)(?:[\p{L}\p{N}_-]+\s+){1,8}(?:ska\s+)?(?:visas|synas|finnas|ligga|förekomma|syns|finns|ligger|förekommer)\s+(?:(?:bara|endast|enbart)\s+på\s+(?:en|1)|på\s+1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`)`,
  "iu",
);

/** Whole-site/content objects make a locative phrase a real page-count cap. */
const GLOBAL_ONE_PAGE_SCOPE_RE = new RegExp(
  uWord(
    String.raw`(?:` +
      String.raw`(?:everything|all(?:\s+the)?\s+content|(?:the\s+)?(?:whole|entire)\s+(?:site|website))(?:[\s\S]{0,32})?(?:only\s+|just\s+)?on\s+(?:one|1)\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|(?:allt|allt\s+innehåll|hela\s+(?:sajten|webbplatsen))(?:[\s\S]{0,32})?(?:bara\s+|endast\s+|enbart\s+)?på\s+(?:en|1)\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`)`,
  ),
  "iu",
);

/** Negation attached to the one-page placement always vetoes a cap. */
const NEGATED_ONE_PAGE_SCOPE_RE = new RegExp(
  `${uWord(String.raw`(?:don['’]?t|do\s+not|not|never|inte|aldrig|ska\s+inte|bör\s+inte|får\s+inte)`)}(?:(?!(?:and|but|och|men)\\s)[^,;.!?\\n]){0,80}${uWord(String.raw`(?:` +
    String.raw`(?:on|be)\s+(?:a\s+)?(?:one|1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:a\s+)?(?:one|single)-${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:a\s+)?1\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`|(?:på|ha|vara)\s+(?:en|1)\s+${PAGE_NOUN_SINGULAR}` +
    String.raw`)`)}`,
  "iu",
);

const INDEFINITE_PAGE_MENTION_RE = new RegExp(
  uWord(String.raw`(?:en|ett|one|a)\s+${PAGE_NOUN_SINGULAR}`),
  "giu",
);

/** Add-page candidates require page/route to be the object, not a later locator. */
const FOLLOW_UP_ADD_PAGE_PATTERNS = [
  new RegExp(
    `${uWord(String.raw`lägg\s+till`)}\\s+(?:(?:bara|endast|enbart)\\s+)?(?:(?:ytterligare\\s+en|en|ett|1)\\s+)?(?:ny\\s+)?${uWord(String.raw`(?:sida|route)`)}(?=$|[,.;!?]|\\s+till(?=$|[,.;!?])|\\s+(?:för|om|som|med)(?![\\p{L}\\p{N}_]))`,
    "giu",
  ),
  new RegExp(
    `${uWord(String.raw`add`)}\\s+(?:(?:just|only)\\s+)?(?:(?:one\\s+more|a|an|one|1|another)\\s+)?(?:new\\s+)?${uWord(String.raw`(?:page|route)`)}(?=$|[,.;!?]|\\s+(?:for|about|called|named|with)(?![\\p{L}\\p{N}_]))`,
    "giu",
  ),
] as const;

const NEGATED_ADD_PREFIX_RE = new RegExp(
  `(?:${uWord(String.raw`(?:don['’]?t|do\s+not|never|inte|aldrig)`)}(?:\\s+${uWord(String.raw`(?:add|create)`)})?|${uWord(String.raw`lägg\s+inte\s+till`)})\\s*$`,
  "iu",
);

/** Extra named pages besides a one-page marker ("another page", "fler sidor"). */
const ADDITIONAL_NAMED_PAGE_RE = new RegExp(
  uWord(
    String.raw`(?:` +
      String.raw`another\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|on\s+another` +
      String.raw`|other\s+${PAGE_NOUN_PLURAL}` +
      String.raw`|en\s+annan\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|på\s+en\s+annan` +
      String.raw`|fler(?:a)?\s+${PAGE_NOUN_PLURAL}` +
      String.raw`)`,
  ),
  "giu",
);

const LOCATIVE_INDEFINITE_NAMED_PAGE_RE =
  /\s+(?:on|på)\s+(?:pages?|routes?|views?|sidan?|vyer?)$/iu;

/**
 * "a landing page" / "an about page". A single match right after a comma is
 * apposition (same page: "Only one page, a landing page for the product").
 * Two matches, or one after and/plus, name extra routes.
 */
const INDEFINITE_NAMED_PAGE_RE = new RegExp(
  uWord(
    String.raw`(?:a|an)\s+(?!single|only|just)[\p{L}]+(?:\s+[\p{L}]+){0,2}\s+${PAGE_NOUN_SINGULAR}`,
  ),
  "giu",
);

/** "the one page" / "den enda sidan" restates a page already counted. */
const ANAPHORIC_ONE_PAGE_RE = new RegExp(
  uWord(
    String.raw`(?:the|this|that)\s+one\s+${PAGE_NOUN_SINGULAR}` +
      String.raw`|(?:den|det|denna|dette)\s+(?:enda|ena)\s+${PAGE_NOUN_SINGULAR}`,
  ),
  "giu",
);

/**
 * "and the one page" / "and also the one page" is a second conjunct.
 * Only discourse fillers count — locative "and on/på the one page" restates
 * the same page and must keep the cap (F-9e37c784ddd6).
 */
const COORDINATED_ANAPHORA_PREFIX_RE = new RegExp(
  `${uWord(String.raw`(?:and|och|plus|or|eller)`)}(?:\\s+(?:also|then|even|too|även|också|sen|sedan)){0,2}\\s+$`,
  "iu",
);

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function inferPathFromPageName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "/";
  if (/^(home|hem|start|startsida|homepage)$/i.test(trimmed)) return "/";
  const normalized = trimmed
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) return "/";
  return normalizeRoutePath(`/${normalized}`);
}

export function upsertRoute(routes: RouteLike[], route: RouteLike): void {
  const normalizedPath = normalizeRoutePath(route.path);
  const existing = routes.find((item) => item.path === normalizedPath);
  if (existing) {
    if (!existing.intent && route.intent) existing.intent = route.intent;
    existing.required = existing.required || route.required;
    return;
  }
  routes.push({
    ...route,
    path: normalizedPath,
  });
}

export function collectExplicitRouteRemovals(
  prompt: string,
  buildIntent: BuildIntent,
  existingPaths: string[],
): Set<string> {
  const removals = new Set<string>();
  const normalizedExisting = new Set(existingPaths.map((path) => normalizeRoutePath(path)));
  if (!ROUTE_REMOVAL_VERB_RE.test(prompt)) return removals;

  for (const match of prompt.matchAll(ROUTE_PATH_MENTION_RE)) {
    const normalized = normalizeRoutePath(match[0]);
    if (normalized === "/" || !normalizedExisting.has(normalized)) continue;
    // Skip "remove <content> from/på <path>" — the removal targets something ON
    // the page, not the page itself. Deleting the route here would silently drop
    // a page the user only asked to edit (the failure the removal-verb gate and
    // the line-19 comment exist to prevent). Bias toward keeping the route.
    const preceding = prompt.slice(0, match.index ?? 0);
    if (LOCATION_PREPOSITION_BEFORE_PATH_RE.test(preceding)) continue;
    removals.add(normalized);
  }

  // Keep keyword-based removals conservative: require route/page wording in the same prompt.
  if (!ROUTE_REMOVAL_CONTEXT_RE.test(prompt)) return removals;

  const candidatePatterns =
    buildIntent === "app"
      ? [...APP_ROUTE_PATTERNS, ...WEBSITE_ROUTE_PATTERNS]
      : [...WEBSITE_ROUTE_PATTERNS, ...APP_ROUTE_PATTERNS];

  for (const candidate of candidatePatterns) {
    if (candidate.path === "/") continue;
    if (!normalizedExisting.has(candidate.path)) continue;
    if (candidate.match.test(prompt)) {
      removals.add(candidate.path);
    }
  }

  return removals;
}

export function hasExplicitAddRouteIntent(prompt: string): boolean {
  return EXPLICIT_ADD_ROUTE_PATTERNS.some((pattern) => pattern.test(prompt));
}

/**
 * Explicit named-page intents where the user states a PAGE title, e.g.
 * `en ny sida som ska heta "Bilder"` / `a new page called Gallery`.
 * Bare copy edits (`Rubriken ska heta "…"`, `login page called from…`)
 * must NOT match — English requires create/new intent before called/named.
 *
 * Each pattern exposes exactly two capture groups, in this order:
 *   1. the QUOTED name — everything between the quotes, verbatim
 *   2. the BARE name — the unquoted tail, which still has to be trimmed
 *
 * The split matters. A quoted name states explicitly where the title ends, so a
 * multi-word one ("Bilder och video") is kept whole. An unquoted one has no such
 * marker: `Skapa en sida som ska heta Bilder och länka den i headern` contains
 * no comma or period, so a greedy tail swallowed the whole instruction and
 * produced `/bilder-och-lanka-den-i-headern`. Bare names are therefore cut at
 * the first conjunction/preposition ({@link PAGE_NAME_STOP_WORDS}) and bounded
 * to a handful of words.
 */
const NAME_CAPTURE = String.raw`(?:["'«»“”]([^"'«»“”\n]{1,60})["'«»“”]|([^"'«»“”.\n,;]+))`;

const EXPLICIT_NAMED_PAGE_PATTERNS: RegExp[] = [
  new RegExp(String.raw`(?:ny\s+)?(?:sida|page|route)\s+som\s+ska\s+heta\s+${NAME_CAPTURE}`, "giu"),
  // Other Swedish phrasings need an add/new marker before the noun: "sidan som
  // heter Om oss" points at an existing page and must not plan a second route.
  // "med namnet" is left out on purpose: it usually describes a form field
  // ("en sida med namnet och e-post"), not a page title.
  new RegExp(
    String.raw`(?:(?:lägga?\s+till|skapa|göra?|bygga?)\s+(?:(?:en|ytterligare\s+en)\s+)?(?:ny\s+)?|ny\s+)` +
      String.raw`(?:sida|route)\s+(?:som\s+heter|som\s+(?:skall|får|bör)\s+heta|kallad|döpt\s+till)\s+${NAME_CAPTURE}`,
    "giu",
  ),
  new RegExp(
    String.raw`(?:create|add|make)\s+(?:a\s+)?(?:new\s+)?(?:page|route)\s+(?:called|named)\s+${NAME_CAPTURE}`,
    "giu",
  ),
  new RegExp(String.raw`new\s+(?:page|route)\s+(?:called|named)\s+${NAME_CAPTURE}`, "giu"),
  new RegExp(
    String.raw`(?:page|route)\s+that\s+should\s+be\s+(?:called|named)\s+${NAME_CAPTURE}`,
    "giu",
  ),
];

/**
 * Words that end an unquoted page name. Everything from here on belongs to the
 * rest of the instruction ("…och länka den i headern", "…and link it in the
 * header"), never to the title.
 *
 * A stop word in FIRST position is kept — `a page called The Team` is a real
 * title that happens to start with an article.
 */
const PAGE_NAME_STOP_WORDS = new Set([
  // svenska
  "och", "samt", "eller", "men", "som", "så", "sedan", "därefter", "med", "utan",
  "i", "på", "till", "från", "för", "under", "över", "vid", "av", "genom", "mot",
  "den", "det", "de", "dem", "denna", "detta", "dessa", "där", "när", "innan",
  "efter", "plus", "ovanför", "nedanför", "bredvid",
  // engelska
  "and", "or", "but", "then", "with", "without", "in", "on", "to", "from", "for",
  "under", "over", "at", "of", "by", "that", "which", "it", "them", "this",
  "these", "after", "before", "plus", "above", "below", "next",
]);

/** Bare names are titles, not sentences. */
const EXPLICIT_PAGE_NAME_MAX_WORDS = 4;

/**
 * Cut an unquoted name at the first clause boundary and bound its length.
 */
function trimBarePageName(raw: string): string {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  for (const token of tokens) {
    const word = token.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
    if (kept.length > 0 && PAGE_NAME_STOP_WORDS.has(word)) break;
    kept.push(token);
    if (kept.length >= EXPLICIT_PAGE_NAME_MAX_WORDS) break;
  }
  return kept.join(" ");
}

export type ExplicitNamedPage = {
  name: string;
  path: string;
};

function cleanExplicitPageName(raw: string): string {
  return raw
    .trim()
    .replace(/^["'«»“”]+|["'«»“”]+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 48);
}

/** Labeled lists like `Sidor: start, projekt, om oss, kontakt`. */
const LABELED_PAGE_LIST_RE = /\b(?:sidor|pages|routes)\s*:\s*([^\n]+)/giu;
const PAGE_LIST_CONJ_SPLIT_RE = /\s+och\s+|\s+and\s+/iu;
const PAGE_LIST_OXFORD_PREFIX_RE = /^(?:och|and)\s+/iu;
const MAX_NAMED_PAGES_FROM_LIST = 20;
/** After list `och`/`and`, only short intact titles count (`kontakt`, `om oss`). */
const MAX_WORDS_AFTER_LIST_CONJUNCTION = 2;

/**
 * Exact longer page titles that are safe after a list conjunction. Keep this
 * separate from conjunction-bearing titles: these entries do not affect how
 * the list is split, they only opt a known title out of the two-word cap.
 */
const KNOWN_LONG_PAGE_TITLES_AFTER_LIST_CONJUNCTION = new Set<string>([
  "data protection policy",
]);

const EXACT_LIST_TITLE_EDGE_QUOTES_RE = /^["'«»“”]+|["'«»“”]+$/gu;
const EXACT_LIST_TITLE_TRAILING_PUNCTUATION_RE = /[.;:!?]+$/u;

/**
 * Real page titles that contain `and`/`och` as part of the name, not as a
 * list separator (SM-040, ägarbeslut 2026-08-14). Keep this small: unknown
 * conjunctions still split, because dropping a page the user asked for is
 * worse than creating a nonsense route. Do not add pairs that are two
 * real pages (`om och kontakt`, `about and contact`).
 */
const KNOWN_CONJUNCTION_PAGE_TITLES = [
  "terms and conditions",
  "frågor och svar",
  "privacy and cookies",
  "cookies and privacy",
  "privacy and terms",
  "terms and privacy",
  "shipping and returns",
  "returns and refunds",
  "integritet och cookies",
  "cookies och integritet",
] as const;

const KNOWN_CONJUNCTION_TITLE_SET = new Set<string>(KNOWN_CONJUNCTION_PAGE_TITLES);

const KNOWN_CONJUNCTION_TITLE_RE = new RegExp(
  uWord(
    [...KNOWN_CONJUNCTION_PAGE_TITLES]
      .sort((a, b) => b.length - a.length)
      .map((title) =>
        title
          .split(/\s+/)
          .map((word) => escapeRegexLiteral(word))
          .join(String.raw`\s+`),
      )
      .join("|"),
  ),
  "giu",
);

function normalizeExactListPageTitle(raw: string): string {
  let normalized = raw.trim().replace(/\s+/g, " ");
  normalized = normalized.replace(EXACT_LIST_TITLE_TRAILING_PUNCTUATION_RE, "");
  normalized = normalized.replace(EXACT_LIST_TITLE_EDGE_QUOTES_RE, "").trim();
  return normalized.replace(EXACT_LIST_TITLE_TRAILING_PUNCTUATION_RE, "").trim();
}

function isKnownConjunctionTitle(raw: string): boolean {
  return KNOWN_CONJUNCTION_TITLE_SET.has(normalizeExactListPageTitle(raw).toLowerCase());
}

function splitPageListOnConjunctions(text: string): string[] {
  KNOWN_CONJUNCTION_TITLE_RE.lastIndex = 0;
  const protectedRanges: Array<{ start: number; end: number }> = [];
  for (const match of text.matchAll(KNOWN_CONJUNCTION_TITLE_RE)) {
    const start = match.index ?? 0;
    protectedRanges.push({ start, end: start + match[0].length });
  }
  if (protectedRanges.length === 0) {
    return text.split(PAGE_LIST_CONJ_SPLIT_RE);
  }
  const splitRe = new RegExp(PAGE_LIST_CONJ_SPLIT_RE.source, "giu");
  const parts: string[] = [];
  let last = 0;
  for (const match of text.matchAll(splitRe)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (protectedRanges.some((range) => start >= range.start && end <= range.end)) {
      continue;
    }
    parts.push(text.slice(last, start));
    last = end;
  }
  parts.push(text.slice(last));
  return parts;
}

/**
 * Conjunction tails must be real page titles. Instruction clauses after
 * `och`/`and` (`…och länka den i footern`, `…och gör knapparna gröna`) either
 * hit stop-word truncation or exceed the short-title budget — reject both.
 */
function acceptConjunctionListItem(raw: string): string | null {
  const stripped = raw.replace(PAGE_LIST_OXFORD_PREFIX_RE, "").trim();
  if (!stripped) return null;
  const normalized = stripped.replace(/\s+/g, " ");
  const exactTitle = normalizeExactListPageTitle(normalized);
  if (isKnownConjunctionTitle(exactTitle)) return exactTitle;
  if (KNOWN_LONG_PAGE_TITLES_AFTER_LIST_CONJUNCTION.has(exactTitle.toLowerCase())) {
    return exactTitle;
  }
  const trimmed = trimBarePageName(normalized);
  if (!trimmed) return null;
  if (trimmed !== normalized) return null;
  if (trimmed.split(/\s+/).length > MAX_WORDS_AFTER_LIST_CONJUNCTION) return null;
  return trimmed;
}

function acceptLabeledListItem(raw: string, afterConjunction: boolean): string | null {
  const stripped = raw.replace(PAGE_LIST_OXFORD_PREFIX_RE, "").trim();
  if (!stripped) return null;
  if (isKnownConjunctionTitle(stripped)) return normalizeExactListPageTitle(stripped);
  if (!afterConjunction) {
    const name = trimBarePageName(stripped);
    return name || null;
  }
  return acceptConjunctionListItem(stripped);
}

/**
 * Split a labeled page list and stop at the first item that contains a
 * sentence boundary followed by more text (`Contact. Style: minimal`).
 * Leading Oxford `and`/`och` after a comma is stripped so it never becomes
 * part of the path (`and Contact` → `Contact`). Bare names go through
 * `trimBarePageName`; `och`/`and` tails that are instructions stop the list.
 */
function consumeLabeledPageList(rawList: string): string[] {
  const items: string[] = [];
  for (const commaPart of rawList.split(/\s*,\s*/)) {
    const conjParts = splitPageListOnConjunctions(commaPart);
    for (let i = 0; i < conjParts.length; i++) {
      const afterConjunction = i > 0;
      const stripped = conjParts[i]!.replace(PAGE_LIST_OXFORD_PREFIX_RE, "").trim();
      if (!stripped) continue;
      const punct = stripped.search(/[.;!?]/);
      if (punct >= 0 && stripped.slice(punct + 1).trim().length > 0) {
        const before = stripped.slice(0, punct).trim();
        if (before) {
          const name = acceptLabeledListItem(before, afterConjunction);
          if (name) items.push(name);
        }
        return items;
      }
      const name = acceptLabeledListItem(stripped, afterConjunction);
      if (!name) {
        if (afterConjunction) return items;
        continue;
      }
      items.push(name);
    }
  }
  return items;
}

function parseExplicitPageName(raw: string, patterns?: RoutePatternEntry[]): ExplicitNamedPage | null {
  const name = cleanExplicitPageName(raw.replace(/[.;:]+$/g, ""));
  if (!name || name.length < 2) return null;
  const canonical = patterns?.find((pattern) => {
    if (!pattern.match.test(name)) return false;
    const matchedWords = new RegExp(pattern.match.source, `${pattern.match.flags.replace(/g/g, "")}g`);
    const modifiers = uWordRegex("our|my|the|a|an|account|vår|vårt|våra|min|mitt|mina", "giu");
    return name.replace(matchedWords, " ").replace(modifiers, " ").trim().length === 0;
  });
  return canonical ? { name: canonical.name, path: canonical.path } : { name, path: inferPathFromPageName(name) };
}

function pushExplicitNamedPage(
  raw: string,
  seenPaths: Set<string>,
  out: ExplicitNamedPage[],
): void {
  const page = parseExplicitPageName(raw);
  if (!page) return;
  if (page.path === "/" || seenPaths.has(page.path)) return;
  seenPaths.add(page.path);
  out.push(page);
}

export function extractExplicitNamedPages(
  prompt: string,
  options?: { includeSubjects?: boolean; buildIntent?: BuildIntent },
): ExplicitNamedPage[] {
  if (!prompt) return [];
  const seenPaths = new Set<string>();
  const out: ExplicitNamedPage[] = [];
  if (options?.includeSubjects) {
    const patterns = options.buildIntent === "app" ? APP_ROUTE_PATTERNS : WEBSITE_ROUTE_PATTERNS;
    let subject = splitPageSubject(prompt);
    let previousSubjectWasAddition = false;
    while (subject && out.length < MAX_NAMED_PAGES_FROM_LIST) {
      // An edit target elsewhere in the prompt is not a new route. A bare
      // coordinated page can inherit the immediately preceding addition.
      const sentencePrefix = lastSubjectSentencePrefix(subject.before);
      const lastEditClause = [...sentencePrefix.matchAll(SUBJECT_EDIT_CLAUSE_RE)].at(-1);
      const clausePrefix = lastEditClause
        ? sentencePrefix.slice(lastEditClause.index + lastEditClause[0].length)
        : sentencePrefix;
      const continuesAdditionList: boolean = previousSubjectWasAddition &&
        SUBJECT_ADDITION_LIST_TAIL_RE.test(subject.before) &&
        !lastEditClause;
      const isAddition: boolean = hasExplicitAddRouteIntent(clausePrefix + subject.intro) || continuesAdditionList;
      if (isAddition) {
        const page = parseExplicitPageName(trimBarePageName(subject.subject), patterns);
        if (page && page.path !== "/" && !seenPaths.has(page.path)) {
          seenPaths.add(page.path);
          out.push(page);
        }
      }
      previousSubjectWasAddition = isAddition;
      subject = splitPageSubject(subject.after);
    }
  }
  for (const pattern of EXPLICIT_NAMED_PAGE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of prompt.matchAll(pattern)) {
      const quoted = match[1];
      const raw =
        typeof quoted === "string" ? quoted : trimBarePageName(match[2] ?? "");
      pushExplicitNamedPage(raw, seenPaths, out);
    }
  }
  LABELED_PAGE_LIST_RE.lastIndex = 0;
  for (const match of prompt.matchAll(LABELED_PAGE_LIST_RE)) {
    const rawList = (match[1] ?? "").trim();
    if (!rawList) continue;
    // Parsa listan isolerat och acceptera den bara vid ≥2 giltiga poster.
    // En ensam träff är oftast prosa ("routes: se nedan") — utan spärren
    // blir löptexten en riktig skräpsida i planen (granskningsfynd).
    // Egen seen-mängd så en sida som redan fångats av de smala mönstren
    // ovan fortfarande räknas mot listans två.
    const listSeen = new Set<string>();
    const listPages: ExplicitNamedPage[] = [];
    let validListItems = 0;
    for (const raw of consumeLabeledPageList(rawList)) {
      if (listPages.length >= MAX_NAMED_PAGES_FROM_LIST) break;
      const page = parseExplicitPageName(raw);
      if (!page) continue;
      // Home-mapped names still count toward the ≥2 gate (`Sidor: start,
      // kontakt`) so a real two-item list is not rejected as prose.
      validListItems += 1;
      if (page.path === "/" || listSeen.has(page.path)) continue;
      listSeen.add(page.path);
      listPages.push(page);
    }
    if (validListItems < 2) continue;
    for (const page of listPages) {
      if (seenPaths.has(page.path)) continue;
      seenPaths.add(page.path);
      out.push(page);
    }
  }
  return out;
}

/** Capture URL paths that are directly ordered, not paths mentioned as link targets. */
export function extractExplicitPathPages(prompt: string): ExplicitNamedPage[] {
  const pattern = new RegExp(
    uWord(String.raw`(?:add|create|build|plus|lägg\s+till|skapa|bygg)`) +
    String.raw`\s+(?:(?:(?:an?|en|ett)\s+)?(?:[\p{L}-]+\s+){0,3}(?:page|route|sida|rutt)\s+(?:at|på|under)\s+)?` +
    String.raw`[\x60"']?(\/[a-z0-9][a-z0-9/_-]*)(?=$|[\s\x60"'.,;!?)])`,
    "giu",
  );
  const pages = new Map<string, ExplicitNamedPage>();
  for (const match of prompt.matchAll(pattern)) {
    if (NEGATED_ADD_PREFIX_RE.test(prompt.slice(0, match.index))) continue;
    const path = normalizeRoutePath(match[1]!);
    if (path === "/api" || path.startsWith("/api/")) continue;
    const segment = path.split("/").at(-1)?.replace(/[-_]/g, " ") ?? "";
    pages.set(path, { path, name: segment.charAt(0).toUpperCase() + segment.slice(1) });
  }
  return [...pages.values()];
}

/** Remove already-resolved explicit page-name literals before keyword matching. */
export function neutralizeExplicitPageNameLiterals(
  prompt: string,
  names: string[],
): string {
  let out = prompt;
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed.length < 2) continue;
    // Unicode word boundaries so short names like "Art" do not match inside "part".
    out = out.replace(uWordRegex(escapeRegexLiteral(trimmed), "giu"), " ");
  }
  return out;
}

function countIndefinitePageMentions(prompt: string): number {
  ANAPHORIC_ONE_PAGE_RE.lastIndex = 0;
  const withoutAnaphora = prompt.replace(ANAPHORIC_ONE_PAGE_RE, (match, offset: number) => {
    const before = prompt.slice(0, offset);
    if (COORDINATED_ANAPHORA_PREFIX_RE.test(before)) return match;
    return " ";
  });
  INDEFINITE_PAGE_MENTION_RE.lastIndex = 0;
  return withoutAnaphora.match(INDEFINITE_PAGE_MENTION_RE)?.length ?? 0;
}

const APPOSITIONAL_NAMED_PAGE_PREFIX_RE = new RegExp(
  String.raw`(?:,\s*|;\s*(?:` +
    String.raw`(?:it|this|that|the(?:\s+one)?\s+page)\s+(?:is|'s|is\s+meant\s+to\s+be|becomes?|(?:(?:should|must|will|can)|needs?\s+to)\s+be|(?:(?:(?:should|must|will|can)|needs?\s+to)\s+)?serves?\s+as)` +
    String.raw`|make\s+it(?:\s+into)?` +
    String.raw`|turn\s+it\s+into` +
    String.raw`)\s*)$`,
  "iu",
);

function isAppositionalNamedPage(prompt: string, matchIndex: number): boolean {
  return APPOSITIONAL_NAMED_PAGE_PREFIX_RE.test(prompt.slice(0, matchIndex));
}

type PageCountClauseEvent = {
  kind: "count" | "negated" | "locative";
  count: number;
  index: number;
};

type PageCountCandidate = {
  count: number;
  index: number;
  end: number;
};

type MatchRange = { index: number; end: number };

const PAGE_COUNT_EVENT_BOUNDARY_RE = new RegExp(
  String.raw`[,;.!?\n]|${uWord(String.raw`(?:and|but|och|men)`)}`,
  "iu",
);

const LOCAL_PAGE_COUNT_NEGATION_RE = new RegExp(
  uWord(String.raw`(?:don['’]?t|do\s+not|not|never|inte|aldrig|ska\s+inte|bör\s+inte|får\s+inte)`),
  "iu",
);

function allMatches(value: string, pattern: RegExp): RegExpMatchArray[] {
  const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
  return [...value.matchAll(new RegExp(pattern.source, flags))];
}

function toMatchRanges(matches: RegExpMatchArray[]): MatchRange[] {
  return matches.map((match) => {
    const index = match.index ?? 0;
    return { index, end: index + match[0].length };
  });
}

function rangesOverlap(candidate: PageCountCandidate, range: MatchRange): boolean {
  return candidate.index < range.end && range.index < candidate.end;
}

function hasLocalPageCountNegation(clause: string, eventIndex: number): boolean {
  const prefix = clause.slice(0, eventIndex);
  const localSegment = prefix.split(PAGE_COUNT_EVENT_BOUNDARY_RE).at(-1) ?? "";
  return LOCAL_PAGE_COUNT_NEGATION_RE.test(localSegment);
}

function collectPageCountClauseEvents(clause: string): PageCountClauseEvent[] {
  const candidates: PageCountCandidate[] = [];
  for (const match of allMatches(clause, EXPLICIT_PAGE_COUNT_RE)) {
    const count = parseInt(match[1]!, 10);
    if (count >= 1 && count <= 20) {
      const index = match.index ?? 0;
      candidates.push({ count, index, end: index + match[0].length });
    }
  }
  for (const match of allMatches(clause, WORD_PAGE_COUNT_RE)) {
    const count = WORD_NUMBER_COUNTS[match[1]!.toLowerCase()];
    if (count !== undefined) {
      const index = match.index ?? 0;
      candidates.push({ count, index, end: index + match[0].length });
    }
  }

  const restrictiveMatches = allMatches(clause, RESTRICTIVE_ONE_PAGE_RE);
  const globalMatches = allMatches(clause, GLOBAL_ONE_PAGE_SCOPE_RE);
  for (const match of [...restrictiveMatches, ...globalMatches]) {
    const index = match.index ?? 0;
    candidates.push({ count: 1, index, end: index + match[0].length });
  }

  const globalRanges = toMatchRanges(globalMatches);
  const locativeRanges = toMatchRanges(allMatches(clause, LOCATIVE_CONTENT_ONE_PAGE_RE));
  const negatedOnePageRanges = toMatchRanges(allMatches(clause, NEGATED_ONE_PAGE_SCOPE_RE));

  return candidates
    .sort((a, b) => a.index - b.index || a.end - b.end)
    .map((candidate) => {
      const isGlobal = globalRanges.some((range) => rangesOverlap(candidate, range));
      const isLocative =
        candidate.count === 1 &&
        !isGlobal &&
        locativeRanges.some((range) => rangesOverlap(candidate, range));
      if (isLocative) return { kind: "locative", count: candidate.count, index: candidate.index };

      const isNegated =
        hasLocalPageCountNegation(clause, candidate.index) ||
        negatedOnePageRanges.some((range) => rangesOverlap(candidate, range));
      return {
        kind: isNegated ? "negated" : "count",
        count: candidate.count,
        index: candidate.index,
      };
    });
}

function findFinalExplicitPageCount(
  prompt: string,
): { count: number; clause: string; fromIndex: number } | null {
  let active: { count: number; clause: string; fromIndex: number } | null = null;
  let searchFrom = 0;
  for (const rawClause of prompt.split(/[.!?;\n]+/u)) {
    const clauseStart = prompt.indexOf(rawClause, searchFrom);
    searchFrom = clauseStart >= 0 ? clauseStart + rawClause.length : searchFrom;
    const clause = rawClause.trim();
    if (!clause || clauseStart < 0) continue;
    const fromIndex = clauseStart + rawClause.indexOf(clause);
    for (const event of collectPageCountClauseEvents(clause)) {
      if (event.kind === "negated") {
        if (active?.count === event.count) active = null;
      } else if (event.kind === "count") {
        active = { count: event.count, clause, fromIndex };
      }
    }
  }
  return active;
}

function hasFollowUpAddPageIntent(prompt: string): boolean {
  for (const pattern of FOLLOW_UP_ADD_PAGE_PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of prompt.matchAll(pattern)) {
      const prefix = prompt.slice(0, match.index ?? 0);
      if (!NEGATED_ADD_PREFIX_RE.test(prefix)) return true;
    }
  }
  return false;
}

/**
 * True when the prompt names an extra route besides a one-page cap.
 * A lone apposition (", a landing page" / "; it should be a landing page")
 * is the same page.
 * Two "a/an … page" mentions, or one after and/plus, still veto the cap.
 */
function hasAdditionalNamedPage(prompt: string): boolean {
  ADDITIONAL_NAMED_PAGE_RE.lastIndex = 0;
  for (const match of prompt.matchAll(ADDITIONAL_NAMED_PAGE_RE)) {
    const prefix = prompt.slice(0, match.index ?? 0);
    if (!NEGATED_ADD_PREFIX_RE.test(prefix)) return true;
  }
  INDEFINITE_NAMED_PAGE_RE.lastIndex = 0;
  const named = [...prompt.matchAll(INDEFINITE_NAMED_PAGE_RE)].filter((match) => {
    if (LOCATIVE_INDEFINITE_NAMED_PAGE_RE.test(match[0])) return false;
    const prefix = prompt.slice(0, match.index ?? 0);
    return !NEGATED_ADD_PREFIX_RE.test(prefix);
  });
  if (named.length >= 2) return true;
  if (named.length === 0) return false;
  const index = named[0]!.index ?? 0;
  if (isAppositionalNamedPage(prompt, index)) return false;
  return true;
}

/**
 * Detect when the user explicitly states a page count ("3 sidor", "två sidor",
 * "bara en sida"). Returns the count or null when no match is found.
 *
 * Bare "en sida" / "one page" is not a count: it is often an article
 * ("en sida med priser och en sida med kontakt") or an add-intent
 * ("lägg till en sida"). One-page phrasing requires a restrictive marker.
 */
export function detectExplicitPageCount(prompt: string): number | null {
  if (!prompt) return null;

  // Two "en sida" / "one page" mentions are a list of pages, not a cap of 1.
  // Anaphoric restatements ("the one page", "den enda sidan") are the same
  // page, not a second mention — unless coordinated ("and the one page"),
  // which is a parallel list and must not become a false cap of 1.
  // A comma-apposition right after the cap (", a landing page for …")
  // restates the same page; a later named page still vetoes the cap.
  // Follow-up "lägg till bara en sida" is an add, not a site-wide cap.
  // "single-page plus an about page" names extra routes, so it is not a cap either.
  // Add-page / extra-route vetoes only look from the winning clause onward, so
  // an earlier "add another page" cannot veto a later "only one page".
  const explicitCount = findFinalExplicitPageCount(prompt);
  if (explicitCount === null) return null;
  if (explicitCount.count >= 2) return explicitCount.count;
  const fromWinningClause = prompt.slice(explicitCount.fromIndex);
  if (
    countIndefinitePageMentions(fromWinningClause) < 2 &&
    !hasFollowUpAddPageIntent(fromWinningClause) &&
    !hasAdditionalNamedPage(fromWinningClause)
  ) {
    return 1;
  }

  return null;
}

function briefPagePath(page?: BriefPageLike | null) {
  return normalizeRoutePath(asString(page?.path) || inferPathFromPageName(asString(page?.name)));
}

type BriefSectionLike = { type?: string; heading?: string; bullets?: unknown[] };

/** Include an order that describes its homepage as one page and asks for a companion separately. */
export function hasOnePageWording(prompt: string): boolean {
  return findFinalExplicitPageCount(stripFocusPointAppendix(prompt))?.count === 1;
}

export function hasExplicitOnePageWebsite(prompt: string, buildIntent: BuildIntent, mode?: "init" | "followUp"): boolean {
  const request = stripFocusPointAppendix(prompt);
  return mode !== "followUp" && buildIntent === "website" && detectExplicitPageCount(request) === 1 &&
    extractExplicitNamedPages(request, { includeSubjects: true, buildIntent }).length === 0 &&
    extractExplicitPathPages(request).length === 0;
}

/** Preserve requested content when a speculative Deep Brief splits it into pages. */
export function scopeOnePageBrief(brief: Record<string, unknown> | null) {
  if (!brief || !Array.isArray(brief.pages) || brief.pages.length === 0) return brief;
  const pages = brief.pages.filter(
    (page): page is BriefPageLike & { sections?: BriefSectionLike[] } =>
      Boolean(page && typeof page === "object" && !Array.isArray(page)),
  );
  if (pages.length === 0 || (pages.length === 1 && briefPagePath(pages[0]) === "/")) return brief;
  const home = pages.find((page) => briefPagePath(page) === "/");
  const sections = new Map<string, BriefSectionLike>();
  for (const page of [home, ...pages.filter((page) => page !== home)]) {
    if (!page) continue;
    const entries = Array.isArray(page.sections) && page.sections.length > 0
      ? page.sections
      : page !== home && asString(page.name)
        ? [{ type: "custom", heading: asString(page.name), bullets: [asString(page.purpose)].filter(Boolean) }]
        : [];
    for (const section of entries) {
      if (!section || typeof section !== "object") continue;
      const key = `${asString(section.type)}:${asString(section.heading).toLowerCase()}`;
      const previous = sections.get(key);
      sections.set(key, previous ? {
        ...previous,
        bullets: [...new Set([
          ...(Array.isArray(previous.bullets) ? previous.bullets : []),
          ...(Array.isArray(section.bullets) ? section.bullets : []),
        ])],
      } : section);
    }
  }
  return { ...brief, pages: [{ ...(home ?? { name: "Home", purpose: "Main website" }), path: "/", sections: [...sections.values()] }] };
}

export function isHostedBookingSection(section: BriefSectionLike | null) {
  if (section?.type !== "custom") return false;
  // Deep Brief has no booking section type. Require the hosted scheduler in
  // the custom block, so a contact section about phone bookings stays intact.
  const bullets = Array.isArray(section.bullets) ? section.bullets.filter((line) => typeof line === "string") : [];
  return /\bcal\.com\b|@calcom\/embed-react/i.test([section.heading, ...bullets].join(" ")) &&
    /\b(?:boka|bokning|bokningskalender|booking|schedule|appointment|kalender|calendar|embed)\b/i.test(asString(section.heading));
}

function isExcludedFeatureSection(section: BriefSectionLike | null, excludeGallery: boolean, excludeBooking: boolean) {
  return (excludeGallery && section?.type === "gallery") || (excludeBooking && isHostedBookingSection(section));
}

/** Reuse the route vocabulary only to recognize a feature-specific purpose.
 * Preserve independent or ambiguous purpose text even when the last widget is removed. */
function hasIndependentPageText(text: unknown, featurePatterns: RoutePatternEntry[], excluded: ReadonlySet<string | undefined>) {
  const clauses = asString(text).split(/\s+(?:och|samt|and)\s+|[;\n]|[.!?](?=\s|$)/iu);
  return clauses.some((clause) => clause.trim() &&
    !featurePatterns.some((pattern) => pattern.match.test(clause)) &&
    !detectFollowUpCapabilities(clause, { mode: "init" }).capabilityIds.some((id) => excluded.has(id)));
}

/** Resolve against the original brief, before removing sections or applying the route ceiling. */
export function getEffectiveFeatureRouteExclusions(
  brief: Record<string, unknown> | null | undefined,
  paths: ReadonlySet<string> | undefined,
) {
  const result = new Set(paths);
  if (!paths?.size || !Array.isArray(brief?.pages)) return result;
  const featurePatterns = WEBSITE_ROUTE_PATTERNS.filter((pattern) => pattern.requiresCapability && paths.has(pattern.path));
  const excludedCapabilities = new Set(featurePatterns.map((pattern) => pattern.requiresCapability));
  const excludeGallery = excludedCapabilities.has("gallery-lightbox");
  const excludeBooking = excludedCapabilities.has("booking");
  const preserved = new Set(["/"]);
  for (const page of brief.pages) {
    const path = briefPagePath(page);
    const sections: BriefSectionLike[] = Array.isArray(page?.sections) ? page.sections : [];
    const kept = sections.filter((section) => !isExcludedFeatureSection(section, excludeGallery, excludeBooking));
    const removedSection = kept.length < sections.length;
    if (!paths.has(path) && !removedSection) continue;

    // A named portfolio/contact page can still serve its stated purpose even
    // if the rejected widget was the only section a speculative brief supplied.
    const independentlyNamed = WEBSITE_ROUTE_PATTERNS.some((pattern) =>
      !featurePatterns.includes(pattern) && pattern.match.test(asString(page?.name) + " " + path));
    const independentContent = kept.some((section) => {
      if (!removedSection || !section?.type) return true;
      if (section.type === "footer") return false;
      if (section.type !== "hero") return true;
      // A title repeating the page name can frame a feature-only page. Preserve
      // any additional hero copy that has its own purpose.
      return [section.heading, ...(Array.isArray(section.bullets) ? section.bullets : [])]
        .some((line) => asString(line) !== asString(page.name) && hasIndependentPageText(line, featurePatterns, excludedCapabilities));
    });
    if (independentlyNamed || independentContent || hasIndependentPageText(page?.purpose, featurePatterns, excludedCapabilities)) preserved.add(path);
    else result.add(path);
  }
  for (const path of preserved) result.delete(path);
  return result;
}

export function scopeExcludedFeaturePages(
  brief: Record<string, unknown> | null,
  paths: ReadonlySet<string>,
  excludedCapabilities: readonly string[],
) {
  const excludedRoutePaths = getEffectiveFeatureRouteExclusions(brief, paths);
  if (!paths.size || !Array.isArray(brief?.pages)) return { brief, excludedRoutePaths };
  const excludeGallery = excludedCapabilities.includes("gallery-lightbox");
  const excludeBooking = excludedCapabilities.includes("booking");
  const keepPages = brief.pages.filter((page) => !excludedRoutePaths.has(briefPagePath(page)));
  const pages = keepPages.map((page) => Array.isArray(page?.sections)
    ? { ...page, sections: page.sections.filter((section: BriefSectionLike | null) => !isExcludedFeatureSection(section, excludeGallery, excludeBooking)) }
    : page);
  return { brief: { ...brief, pages }, excludedRoutePaths };
}

export function filterExcludedFeaturePages(
  brief: Record<string, unknown> | null,
  paths: ReadonlySet<string>,
  excludedCapabilities: readonly string[],
) {
  return scopeExcludedFeaturePages(brief, paths, excludedCapabilities).brief;
}

export function buildRoutesFromBrief(
  brief: Record<string, unknown> | null | undefined,
): RouteLike[] {
  const pages = Array.isArray((brief as { pages?: unknown })?.pages)
    ? ((brief as { pages?: BriefPageLike[] }).pages ?? [])
    : [];
  if (pages.length === 0) return [];

  const routes: RouteLike[] = [];
  for (const page of pages.slice(0, 10)) {
    const path = briefPagePath(page);
    const name = asString(page?.name) || (path === "/" ? "Home" : "Page");
    const purpose = asString(page?.purpose);
    const intent = purpose
      ? `Route purpose: ${purpose}`
      : `Implement the ${name} route.`;
    upsertRoute(routes, {
      path,
      name,
      intent,
      required: true,
    });
  }
  return routes;
}

export function applyPromptPatterns(
  message: string,
  patterns: RoutePatternEntry[],
  routes: RouteLike[],
): boolean {
  const prompt = outsidePageSubject(message) ?? message;
  const before = new Set(routes.map((route) => normalizeRoutePath(route.path)));
  for (const pattern of patterns) {
    if (pattern.match.test(prompt) && !isTermFullyNegated(prompt, pattern.match)) {
      upsertRoute(routes, {
        path: pattern.path,
        name: pattern.name,
        intent: pattern.intent,
        required: true,
      });
    }
  }
  return routes.some((route) => !before.has(normalizeRoutePath(route.path)));
}

/**
 * Derive the scaffold's default plan contribution from its manifest route
 * contract (`ScaffoldManifest.routeContract`). The contract replaced the
 * former hardcoded per-scaffold switch here, so the truth about a
 * scaffold's routes lives next to its files. Categories:
 *
 *  - `requiredRoutes` are planned as required (unless the entry limits
 *    required-ness to specific build intents, in which case other intents
 *    still plan the route but as optional — blog's `/blog` under "app").
 *  - `optionalRoutes` are planned as non-required (trimmable).
 *  - `declaredRoutePaths` and `dynamicRoutePatterns` are never planned;
 *    they exist for the link-vs-contract gate in
 *    `scaffold-manifest-validation.test.ts`.
 */
function getScaffoldDefaultRoutes(
  buildIntent: BuildIntent,
  resolvedScaffold: ScaffoldManifest | null,
): RouteLike[] {
  const contract = resolvedScaffold?.routeContract;
  if (!contract) return [];
  const plannedForIntent = (route: ScaffoldContractRoute): boolean =>
    !route.planOnlyForBuildIntents || route.planOnlyForBuildIntents.includes(buildIntent);
  const routes: RouteLike[] = [];
  for (const route of contract.requiredRoutes) {
    if (!plannedForIntent(route)) continue;
    routes.push({
      path: route.path,
      name: route.name,
      intent: route.planIntent,
      required:
        !route.requiredOnlyForBuildIntents ||
        route.requiredOnlyForBuildIntents.includes(buildIntent),
    });
  }
  for (const route of contract.optionalRoutes) {
    if (!plannedForIntent(route)) continue;
    routes.push({
      path: route.path,
      name: route.name,
      intent: route.planIntent,
      required: false,
    });
  }
  return routes;
}

export function collectScaffoldRequiredPaths(
  buildIntent: BuildIntent,
  resolvedScaffold: ScaffoldManifest | null,
): Set<string> {
  return new Set(
    getScaffoldDefaultRoutes(buildIntent, resolvedScaffold)
      .filter((route) => route.required)
      .map((route) => normalizeRoutePath(route.path)),
  );
}

export function applyScaffoldDefaults(
  buildIntent: BuildIntent,
  resolvedScaffold: ScaffoldManifest | null,
  routes: RouteLike[],
  excludedPaths?: ReadonlySet<string>,
  includeOptional = true,
): void {
  for (const route of getScaffoldDefaultRoutes(buildIntent, resolvedScaffold)) {
    if (!includeOptional && !route.required) continue;
    if (excludedPaths?.has(normalizeRoutePath(route.path))) continue;
    upsertRoute(routes, route);
  }
}
