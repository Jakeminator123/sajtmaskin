/**
 * Canonical domain/site-type inference.
 *
 * Rules and shared domain keywords live in `config/domain-rules.json`.
 *
 * Consumed by:
 * - guidance-resolvers.ts (fallback when no valid model-selected profile is available)
 * - scaffold-query-context.ts (maps `domainProfile` into scaffold keyword hints)
 */

import { buildDomainKeywordPattern, domainRules } from "./domain-keywords";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import { hasFullyNegatedEcommerceIntent, isTermFullyNegated, negatedWindowRanges } from "./prompt-negation";
import { outsidePageSubject } from "./page-subject";

export const DOMAIN_PROFILES = [
  "publishing",
  "restaurant",
  "hotel",
  "spa-salon",
  "clinic",
  "event-venue",
  "ecommerce",
  "portfolio",
  "saas",
  "trades",
  "agency",
  "education",
  "real-estate",
  "general",
] as const;

export type DomainProfile = (typeof DOMAIN_PROFILES)[number];

interface DomainRule {
  domain: DomainProfile;
  pattern: RegExp;
  /** Only the specific terms: phrases and words that name the business itself. */
  specificPattern: RegExp;
  /** Every term except the generic feature words: what can open the order as the business. */
  openingPattern: RegExp;
}

/**
 * Generic words occur in many kinds of orders ("a plumber with a clear menu",
 * "car repair workshop"). They still classify a prompt on their own, but a
 * specific term or phrase from another domain outranks them (H08).
 *
 * Feature words name what the page should contain: a menu, pricing, a
 * schedule, services. A feature word never outranks a specific term, even
 * first in the order ("Hemsida med tydlig meny för en rörmokare", "Pricing
 * page for a plumber", "Workshop-sida för bilverkstad"). With no specific term
 * in the order the list order decides, so "Hemsida med tydlig meny för vårt
 * företag" gives restaurant.
 */
const GENERIC_FEATURE_TERMS = new Set([
  "meny",
  "menu",
  "pricing",
  "workshop",
  "schedule",
  "subscription",
  "tjänst",
  "services",
  "product",
]);

/**
 * Business nouns say what the company is. As the order's first business word
 * they keep their strength ("Bar och nattklubb … med kurs", "CRM platform for
 * real estate agents", "Online shop selling plumbing parts").
 */
const GENERIC_BUSINESS_TERMS = new Set([
  "bar",
  "platform",
  "företag",
  "company",
  // The scaffold-only ecommerce group; ecommerceIntent terms stay specific.
  "shop",
  "store",
]);

/**
 * A Swedish compound ends in the business it names: "Thairestaurang",
 * "Lunchrestaurang". Only the endings listed here match inside a longer word,
 * and they count as specific terms. A compound that starts with one
 * ("Restaurangbar", "restaurangutrustning") is not matched, and "bar" never
 * matches inside a word ("hållbar", "barnkläder", "barber").
 */
const COMPOUND_ENDINGS: Partial<Record<DomainProfile, RegExp>> = {
  restaurant: uWordRegex(String.raw`\p{L}+restaurang`),
};

function withCompounds(pattern: RegExp, compounds: RegExp | undefined): RegExp {
  return compounds ? new RegExp(`${pattern.source}|${compounds.source}`, "iu") : pattern;
}

const DOMAIN_RULES: DomainRule[] = domainRules.map((entry) => {
  const domain = entry.domain as DomainProfile;
  const terms = [
    ...entry.keywords_sv,
    ...entry.keywords_en,
    ...Object.values(entry.keywords_shared ?? {}).flat(),
  ];
  const isFeature = (term: string) => GENERIC_FEATURE_TERMS.has(term.toLowerCase());
  const build = (list: string[]) => withCompounds(buildDomainKeywordPattern(list), COMPOUND_ENDINGS[domain]);
  return {
    domain,
    pattern: build(terms),
    specificPattern: build(
      terms.filter((term) => !isFeature(term) && !GENERIC_BUSINESS_TERMS.has(term.toLowerCase())),
    ),
    openingPattern: build(terms.filter((term) => !isFeature(term))),
  };
});

export function isDomainProfile(value: string): value is DomainProfile {
  return (DOMAIN_PROFILES as readonly string[]).includes(value);
}

function findDomainRule(prompt: string, accepts?: (domain: DomainProfile) => boolean) {
  // Mask whole clauses using the same exclusion windows as feature inference.
  // Their industry words can never be the positive reason to pick a domain.
  let positive = prompt;
  for (const { start, end } of negatedWindowRanges(prompt).reverse()) {
    positive = positive.slice(0, start) + " ".repeat(end - start) + positive.slice(end);
  }
  const commerceText = withoutStorefrontDepictions(positive);
  const publicationText = withoutPressMentions(positive);
  const allowed = DOMAIN_RULES.filter(({ domain }) => !accepts || accepts(domain));
  const textFor = (domain: DomainProfile) =>
    domain === "ecommerce" ? commerceText : domain === "publishing" ? publicationText : positive;
  const matching = allowed.filter(({ domain, pattern }) => pattern.test(textFor(domain)));
  const first = matching[0];
  if (first?.domain !== "publishing" || matching.length < 2) {
    // Strength decides, not list position: a specific term or phrase outranks
    // a generic word ("rörmokare … med tydlig meny" is a trade, not a
    // restaurant). The order's first business word names the business even
    // when it is generic ("Bar och nattklubb … med kurs", "CRM platform for
    // real estate agents"), so it keeps its strength. A feature word gets no
    // such strength and never outranks a specific term: "Hemsida med tydlig
    // meny för en rörmokare" is still a trade. Equal strength keeps the list
    // order, and with no specific term at all the list order decides as
    // before, even for a feature word ("… meny för vårt företag" gives
    // restaurant).
    const specific = matching.filter(({ domain, specificPattern }) => specificPattern.test(textFor(domain)));
    if (!specific.length) return first;
    const openingAt = ({ domain, openingPattern }: DomainRule) => textFor(domain).search(openingPattern);
    const opening = Math.min(...matching.map(openingAt).filter((index) => index >= 0));
    return matching.find((rule) => specific.includes(rule) || openingAt(rule) === opening);
  }
  // When the opening sentence establishes a business, a later publication can be a reference.
  // Two competing subjects in the same sentence need the model's decision.
  const publicationStart = publicationText.search(first.pattern);
  const earlier = matching.slice(1).find(({ domain, pattern }) =>
    (domain === "ecommerce" ? commerceText : positive).search(pattern) < publicationStart);
  if (!earlier) return first;
  const start = (earlier.domain === "ecommerce" ? commerceText : positive).search(earlier.pattern);
  return /[.!?](?:\s|$)|\n/u.test(publicationText.slice(start, publicationStart + 1)) ? earlier : undefined;
}

export function inferDomain(prompt: string, accepts?: (domain: DomainProfile) => boolean): DomainProfile {
  return findDomainRule(prompt, accepts)?.domain ?? "general";
}

const STOREFRONT = String.raw`(?:webb?shop|webbutik|nätbutik|näthandel|e-?handel|e-?commerce(?:\s+(?:site|store|website))?|storefront|online\s+(?:store|shop))`;
const PURCHASE_SURFACE = String.raw`(?:${STOREFRONT}|cart|varukorg(?:en)?|kundvagn(?:en)?|checkout|kassa(?:n)?)`;
const IMAGE = String.raw`(?:(?:hero|header|cover|stock)[\s-]+)?(?:photos?|photographs?|pictures?|images?|screenshots?|illustrations?|(?:hero|bakgrunds|omslags)?bild(?:en|er|erna)?|foto(?:t|n|na)?|fotografi(?:et|er|erna)?)`;
const ARTICLE = String.raw`(?:(?:an?|the|our|my|en|ett|den|det|vår[at]?|min|mitt)\s+)?`;
const STOREFRONT_DEPICTION = uWordRegex(
  String.raw`${PURCHASE_SURFACE}(?:[\s-]+${IMAGE}|\s+(?:in|on|as|i|på|som)\s+${ARTICLE}${IMAGE})|${IMAGE}\s+(?:of|with|depicting|showing|av|med|på|som visar)\s+${ARTICLE}${PURCHASE_SURFACE}`,
  "giu",
);

// "Featured in a magazine about food" names where a business was seen. The
// publishing rule is first in the list, so such a mention must not classify a
// restaurant or a plumber as a publication.
const PRESS_MENTION = uWordRegex(
  String.raw`(?:featured|mentioned|reviewed|written about|covered|(?:as )?seen|appeared|omskriv\p{L}*|omnämn\p{L}*|recensera\p{L}*|uppmärksamma\p{L}*|syn(?:ts|tes|s)|varit med|medverka\p{L}*|intervjua\p{L}*|interviewed|utsedd\p{L}*)\s+(?:in|on|by|i|på|av|hos)\s+[^.,;!?\n]{0,80}`,
  "giu",
);

// A link says where something was published, not what the ordering business
// is: "https://www.nyhetssajten.se/artikel" in a builder's order, a bare
// "nyhetsmagasin.se", an e-mail address at such a domain, or a Markdown link
// whose label names a magazine.
const LINK = new RegExp(
  String.raw`\[[^\]\n]{0,200}\]\([^)\s]{1,500}\)` +
  String.raw`|(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}\p{L}{2,24}` +
  String.raw`|(?:[Hh]ttps?:\/\/|[Ww]{3}\.)[^\s<>"')\]]+` +
  String.raw`|(?<![\p{L}\p{N}@._-])(?:[\p{L}\p{N}-]{1,63}\.){1,8}(?:se|nu|com|net|org|io|eu|fi|no|dk|de|uk|info|news|media|press|app|dev|ai|tv|co)(?![\p{L}\p{N}-])(?:\/[^\s<>"')\]]*)?`,
  // Case-sensitive: "… magasin.Se bilden" is a missing space, not a domain.
  "gu",
);

/** Ignore where a business was written about, or linked from, when looking for a publication order. */
export function withoutPressMentions(prompt: string): string {
  const mask = (match: string) => " ".repeat(match.length);
  return prompt.replace(LINK, mask).replace(PRESS_MENTION, mask);
}

/** Ignore a depicted shop when looking for sales functionality elsewhere in the order. */
export function withoutStorefrontDepictions(prompt: string): string {
  return prompt.replace(STOREFRONT_DEPICTION, (match) => " ".repeat(match.length));
}

const STOREFRONT_ORDERS = [
  uWordRegex(String.raw`(?:bygg(?:a)?|skapa|starta|gör|lägg(?:\s+nu)?\s+till|behöver|vill ha|build|create|start|make|add|need|want|show|visa)\s+(?:(?:en|ett|a|an|the|my|our|vår|min|ny|new|enkel|simple|visuell|visual|fungerande|working)\s+){0,4}${PURCHASE_SURFACE}`),
  uWordRegex(String.raw`(?:inklusive|including|med|with)\s+(?:(?:en|a|the|fungerande|working)\s+){0,3}(?:${STOREFRONT}|varukorg|shopping\s+cart|checkout)`),
  new RegExp(String.raw`^\s*(?:(?:en|a|an)\s+)?${STOREFRONT}(?:\s+(?:för|for)\s+[^.!?]+)?[.!?]?\s*$`, "iu"),
];

/** Industry mentions can suggest a visual direction without authorizing sales flows. */
export function explicitlyRequestsStorefront(prompt: string): boolean {
  const order = withoutStorefrontDepictions(outsidePageSubject(prompt) ?? prompt);
  return STOREFRONT_ORDERS.some((pattern) => pattern.test(order) && !isTermFullyNegated(order, pattern));
}

export function permitsStorefrontGuidance(prompt: string, selected: boolean | undefined, exclusions: readonly string[] | undefined) {
  return !exclusions?.includes("ecommerce") && !hasFullyNegatedEcommerceIntent(prompt) &&
    Boolean(selected || explicitlyRequestsStorefront(prompt));
}
