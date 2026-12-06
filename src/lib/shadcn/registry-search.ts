/**
 * Registry Discovery — pure search/match helpers over shadcn registries
 * =====================================================================
 *
 * Deterministic, network-free fuzzy matching over registry data. Shared by
 * the component proposal catalog
 * (`src/lib/openclaw/component-proposal-catalog.server.ts`) and the
 * generation-path resolver (`src/lib/gen/data/shadcn-ui-recipes.ts`).
 *
 * Design constraints:
 * - Pure over provided data: callers fetch the index/items themselves.
 * - Deterministic: same input → same output (stable sorts, no randomness).
 * - Unicode-aware tokenization so Swedish prompts match correctly.
 */

import {
  OFFICIAL_REGISTRY,
  registryDescriptorsFor,
  seedRegistryCatalog,
  seededItemNames,
  type RegistryCatalogItem,
} from "@/lib/shadcn/registry-descriptors";

// ============================================================================
// TYPES
// ============================================================================

export { OFFICIAL_REGISTRY };

/** Minimal shape of an official registry index entry used for matching. */
export interface SearchableIndexItem {
  name: string;
  type?: string;
  title?: string;
  description?: string;
  categories?: string[];
}

/** Searchable metadata of one community item (per item, never per registry). */
export type CommunitySearchItem = Pick<RegistryCatalogItem, "name" | "title" | "description" | "groups">;

/** A community registry the search layer can match + hydrate from. */
export interface CommunityRegistryDescriptor {
  namespace: string;
  /** URL template with a mandatory `{name}` placeholder. */
  urlTemplate: string;
  description?: string;
  /** Known item names. */
  itemNames: string[];
  /** Per-item search metadata. Without it only the item name is searched. */
  items?: CommunitySearchItem[];
}

export interface MatchedRef {
  registry: string;
  name: string;
  title?: string;
  description?: string;
  score: number;
}

/** Max official index hits considered per search (before hydration). */
export const MAX_OFFICIAL_MATCHES = 12;
/** Max community hits considered per search (before hydration). */
export const MAX_COMMUNITY_MATCHES = 8;

/**
 * Section groups for common small-business sections, shared by this search
 * and the build ranker (`SECTION_TERMS` in `shadcn-composition-recipes.ts`),
 * so a new group is added once. Phrases, not loose words: the build ranker
 * also runs them over the whole prompt, where "cookies" is a pastry, "butik"
 * a kind of company, "betyg" a school grade and "process" any routine. Each
 * key is one of its own terms: a need derived from a prompt carries the key
 * as its section name. No word may also sit in an older group: a prompt keeps
 * four needs, and one word must not take two of them. Services and reviews
 * therefore stay in `features` and `testimonials`.
 */
export const SMALL_BUSINESS_SECTION_TERMS: Readonly<Record<string, readonly string[]>> = {
  timeline: [
    "timeline", "tidslinje", "tidslinjen", "milstolpar", "processteg", "process steps",
    "vår process", "our process", "arbetsprocess", "how it works", "så funkar det",
    "så fungerar det", "så går det till", "steg för steg", "step by step",
  ],
  "cookie-banner": [
    "cookie banner", "cookie-banner", "cookiebanner", "cookie consent", "cookie notice",
    "cookie-samtycke", "cookiesamtycke", "kakbanner",
  ],
  banner: [
    "banner", "bannern", "announcement bar", "announcement banner", "promo banner",
    "kampanj", "kampanjen", "kampanjer", "kampanjbanner",
  ],
  blog: [
    "blog", "blogg", "bloggen", "blogginlägg", "nyheter", "nyhetssida", "news", "articles", "artiklar", "aktuellt",
    "nyhetsmagasin", "senaste nytt", "latest news", "artikellista", "nyhetsflöde",
  ],
  newsletter: ["newsletter", "newsletter signup", "nyhetsbrev", "nyhetsbrevet"],
  products: [
    "products", "product grid", "product list", "product card", "produkter", "produkterna",
    "produktlista", "produktkort", "sortiment", "webshop", "webbutik", "nätbutik",
  ],
  cart: ["shopping cart", "cart", "varukorg", "varukorgen", "kundvagn", "kundvagnen"],
  "book-a-call": [
    "book-a-call", "book a call", "book a demo", "book a meeting", "boka samtal", "boka ett samtal",
    "boka möte", "boka ett möte", "boka demo", "boka en demo", "boka konsultation",
  ],
  "before-after": ["before-after", "before and after", "before/after", "före och efter", "före/efter", "före-efter"],
};

/**
 * Swedish and English words per section group. An item's groups bring these
 * words into ITS search text only, so "prislista" ranks pricing blocks and
 * never lifts the rest of the registry.
 */
export const SECTION_SEARCH_TERMS: Readonly<Record<string, readonly string[]>> = {
  ...SMALL_BUSINESS_SECTION_TERMS,
  hero: ["hero", "banner", "opening", "intro", "inledning", "introduktion", "toppsektion"],
  features: ["features", "feature", "funktioner", "funktion", "tjänster", "tjänsterna", "services", "förmågor"],
  pricing: ["pricing", "prices", "plans", "prislista", "priser", "prissättning", "pris", "paket", "abonnemang"],
  testimonials: [
    "testimonials", "testimonial", "reviews", "omdömen", "omdöme", "recensioner", "recension",
    "kundrecensioner", "kundomdömen", "kundröster",
  ],
  cta: ["cta", "call to action", "uppmaning"],
  faq: ["faq", "questions", "answers", "vanliga frågor", "frågor", "svar"],
  footer: ["footer", "sidfot"],
  navbar: ["navbar", "navigation", "header", "sidhuvud", "navigering"],
  contact: [
    "contact", "kontakt", "kontaktformulär", "kontakta oss",
    "hitta hit", "hitta till oss", "öppettider", "opening hours", "karta", "map",
    "serviceområde", "service area", "jourtelefon", "offertförfrågan",
  ],
  about: ["about", "about us", "om oss", "om företaget"],
  stats: ["stats", "statistics", "metrics", "statistik", "siffror", "nyckeltal"],
  team: ["team", "teamet", "medarbetare", "personal"],
  "logo-cloud": ["logos", "logo cloud", "logotyper", "kundlogotyper", "kundloggor", "partners", "trusted by"],
  integrations: ["integrations", "integrationer", "kopplingar", "connectors"],
  content: ["content", "innehåll", "textblock"],
  menu: ["menu", "meny", "matmeny", "restaurangmeny", "rätter", "dishes"],
  gallery: ["gallery", "galleri", "portfolio", "bildgalleri"],
  booking: ["booking", "bokning", "boka", "boka tid", "tidsbokning", "appointment", "reservation"],
};

// ============================================================================
// TEXT HELPERS (pure)
// ============================================================================

// Unicode-aware so Swedish words (ändra, försäljning …) tokenize correctly.
const TOKEN_SPLIT_RE = /[^\p{L}\p{N}]+/u;

/** Swedish + English function words to drop from queries. */
const STOPWORDS = new Set<string>([
  // Swedish
  "en", "ett", "och", "eller", "med", "som", "för", "till", "av", "den", "det",
  "de", "på", "i", "är", "att", "samt", "ska", "vill", "jag", "vi", "min",
  "mina", "har", "vid", "om", "ett", "ur", "per", "mot", "utan", "hos",
  // English
  "a", "an", "the", "and", "or", "with", "that", "for", "to", "of", "in", "is",
  "are", "my", "we", "i", "want", "need", "on", "as", "at", "by", "it", "this",
  "some", "using", "use",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(TOKEN_SPLIT_RE)
    .filter(Boolean);
}

export function contentTokens(text: string): string[] {
  return tokenize(text).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

export function scoreText(searchText: string, queryTokens: string[]): number {
  const lower = searchText.toLowerCase();
  const textTokens = new Set(tokenize(lower));
  let score = 0;
  for (const q of queryTokens) {
    if (!q) continue;
    if (textTokens.has(q)) score += 2;
    else if (lower.includes(q)) score += 1;
  }
  return score;
}

// ============================================================================
// SEARCH (pure over provided data)
// ============================================================================

function officialSearchText(item: SearchableIndexItem): string {
  return [item.name, item.title, item.description, ...(item.categories ?? [])]
    .filter(Boolean)
    .join(" ");
}

/**
 * Fuzzy-match the official registry index against the queries. Returns the
 * highest-scoring items (name/title/description/category token overlap).
 */
export function matchOfficialIndex(
  items: SearchableIndexItem[],
  queries: string[],
  max: number = MAX_OFFICIAL_MATCHES,
): MatchedRef[] {
  const queryTokenSets = queries.map((q) => tokenize(q));
  const scored: MatchedRef[] = [];
  for (const item of items) {
    if (!item?.name) continue;
    const searchText = officialSearchText(item);
    let score = 0;
    for (const tokens of queryTokenSets) score += scoreText(searchText, tokens);
    if (score > 0) {
      scored.push({
        registry: OFFICIAL_REGISTRY,
        name: item.name,
        title: item.title,
        description: item.description,
        score,
      });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, max));
}

function communitySearchText(item: CommunitySearchItem): string {
  const groups = item.groups ?? [];
  return [
    item.name, item.title, item.description, ...groups,
    ...groups.flatMap((group) => SECTION_SEARCH_TERMS[group] ?? []),
  ].filter(Boolean).join(" ");
}

/**
 * Match community registries against the queries. Every item is scored on its
 * OWN name, title, description and section groups (+ their Swedish/English
 * synonyms). Registry-level text never contributes, so a query for one
 * section cannot give every item of a registry the same score.
 */
export function matchCommunityItems(
  registries: CommunityRegistryDescriptor[],
  queries: string[],
  max: number = MAX_COMMUNITY_MATCHES,
): MatchedRef[] {
  const queryTokenSets = queries.map((q) => tokenize(q));
  const scored: MatchedRef[] = [];
  for (const registry of registries) {
    const items: CommunitySearchItem[] =
      registry.items ?? registry.itemNames.map((name) => ({ name, groups: [] }));
    for (const item of items) {
      const searchText = communitySearchText(item);
      let score = 0;
      for (const tokens of queryTokenSets) score += scoreText(searchText, tokens);
      if (score > 0) {
        scored.push({
          registry: registry.namespace,
          name: item.name,
          ...(item.title ? { title: item.title } : {}),
          ...(item.description ? { description: item.description } : {}),
          score,
        });
      }
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, undefined, { numeric: true }))
    .slice(0, Math.max(0, max));
}

/** Search descriptors for a list of catalog items (one per registry). */
export function toCommunitySearchRegistries(
  catalog: readonly RegistryCatalogItem[],
): CommunityRegistryDescriptor[] {
  return registryDescriptorsFor("propose").flatMap((descriptor) => {
    const items = catalog.filter(({ registry }) => registry === descriptor.namespace);
    return items.length ? [{
      namespace: descriptor.namespace,
      urlTemplate: descriptor.url,
      description: descriptor.description,
      itemNames: items.map(({ name }) => name),
      items,
    }] : [];
  });
}

/**
 * The proposal registries from the committed seed (synchronous, network-free).
 * Registry list, URL templates and per-item metadata come from the
 * descriptors (`registry-descriptors.ts`).
 */
export function loadSeededCommunityRegistries(): CommunityRegistryDescriptor[] {
  return registryDescriptorsFor("propose").map((descriptor) => ({
    namespace: descriptor.namespace,
    urlTemplate: descriptor.url,
    description: descriptor.description,
    itemNames: seededItemNames(descriptor),
    items: seedRegistryCatalog(descriptor),
  }));
}

// ============================================================================
// TIMEOUT BOUNDING
// ============================================================================

/**
 * Race a promise against a timeout, resolving to `fallback` if the budget
 * elapses first. Bounds calls whose underlying transport takes no abort signal
 * (the dangling work is abandoned, not awaited). Never rejects on timeout.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
