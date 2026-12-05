/**
 * Recipe search vocabulary and the official index fetch for the resolver
 * ======================================================================
 *
 * Capability signals + prompt keywords become search intents. The resolver
 * (`shadcn-ui-recipes.ts`) turns those intents into section needs and ranks ONE
 * catalog (local toolkit, official index, descriptor registries) with ONE
 * ranker (`shortlistCompositionRecipes`). Deterministic; NO LLM calls — this
 * runs in the orchestration critical path.
 */

import { escapeRegexLiteral } from "@/lib/utils/unicode-word-boundary";
import { isTermFullyNegated } from "@/lib/builder/prompt-negation";
import { SMALL_BUSINESS_SECTION_TERMS, withTimeout } from "@/lib/shadcn/registry-search";
import {
  fetchRegistryIndex,
  type RegistryIndex,
  type RegistryIndexItem,
} from "@/lib/shadcn/registry-service";
import {
  buildRegistryCacheKey,
  getRegistryMemoryCache,
} from "@/lib/shadcn/registry-memory-cache";
import { debugLog } from "@/lib/utils/debug";
import type { InferredCapabilities } from "../capability-inference";

export function promptIncludes(prompt: string, terms: readonly string[]): boolean {
  const lower = prompt.toLowerCase();
  // These are static literal keyword lists. Only a positive occurrence nominates UI.
  return terms.some((term) => lower.includes(term) && !isTermFullyNegated(lower, new RegExp(escapeRegexLiteral(term), "iu")));
}

// A price is often a field of a catalog item. Ignore just that occurrence in
// pricing UI discovery; the original brief and any independent pricing request survive.
function pricingContext(prompt: string): string {
  return prompt.replace(
    /(?<![\p{L}\p{N}])(?:bröd(?:en)?|produkt(?:er(?:na)?)?|var(?:a|or(?:na)?)|artik(?:el|lar(?:na)?)|rätt(?:er(?:na)?)?|tjänst(?:er(?:na)?)?)\s+med\s+(?:(?:sitt|sina|respektive)\s+)?(?:styck)?pris(?:er)?(?![\p{L}\p{N}])/giu,
    "",
  );
}

export function requestsPricingUi(prompt: string): boolean {
  return promptIncludes(pricingContext(prompt), ["pricing", "pris", "paket", "abonnemang"]);
}

/** Section vocabulary → community section types (Swedish + English). */
export function detectSectionTypes(prompt: string): string[] {
  const sectionPatterns: Array<{ terms: readonly string[]; sectionType: string }> = [
    // No bare "banner": a cookie banner or a campaign banner is not an opening.
    { terms: ["hero", "hjälte", "splash"], sectionType: "hero" },
    { terms: ["feature", "funktion", "förmåga"], sectionType: "features" },
    { terms: ["pricing", "pris", "kostnad", "paket"], sectionType: "pricing" },
    { terms: ["testimonial", "omdöme", "recension", "review"], sectionType: "testimonials" },
    { terms: ["cta", "call to action", "uppman"], sectionType: "cta" },
    { terms: ["faq", "frågor", "vanliga frågor"], sectionType: "faq" },
    { terms: ["footer", "sidfot"], sectionType: "footer" },
    { terms: ["navbar", "navigation", "header", "meny"], sectionType: "navbar" },
    { terms: ["contact", "kontakt", "skicka meddelande"], sectionType: "contact" },
    // Phrases only: bare "about"/"om" are ordinary words ("a site about dogs").
    { terms: ["about us", "about section", "om oss", "om företaget"], sectionType: "about" },
    { terms: ["stats", "statistik", "siffror", "metrics", "kpi"], sectionType: "stats" },
    { terms: ["team", "teamet", "medarbetare"], sectionType: "team" },
    {
      terms: ["logo cloud", "logocloud", "kundloggor", "trusted by", "partners"],
      sectionType: "logo-cloud",
    },
    {
      terms: ["integration", "integrationer", "kopplingar", "connectors"],
      sectionType: "integrations",
    },
    {
      terms: ["content section", "innehållssektion", "content block", "textblock"],
      sectionType: "content",
    },
    { terms: SMALL_BUSINESS_SECTION_TERMS["before-after"], sectionType: "before-after" },
    { terms: SMALL_BUSINESS_SECTION_TERMS.timeline, sectionType: "timeline" },
    { terms: SMALL_BUSINESS_SECTION_TERMS["cookie-banner"], sectionType: "cookie-banner" },
    { terms: SMALL_BUSINESS_SECTION_TERMS.cart, sectionType: "cart" },
  ];
  return sectionPatterns
    .filter(({ terms, sectionType }) => promptIncludes(sectionType === "pricing" ? pricingContext(prompt) : prompt, terms))
    .map(({ sectionType }) => sectionType);
}

export function hashSeed(seed: string): number {
  let hash = 5381;
  for (let i = 0; i < seed.length; i++) {
    hash = ((hash << 5) + hash) ^ seed.charCodeAt(i);
  }
  return hash >>> 0;
}

// ============================================================================
// SEARCH INTENTS (capabilities + prompt keywords → search queries)
// ============================================================================

/**
 * Intent classes: `capability` (inferred signal), `keyword` (explicit prompt
 * word) and `section` (marketing section vocabulary such as hero/pricing/faq).
 */
export type RecipeSearchIntentKind = "capability" | "keyword" | "section";

/** One search query with the resolver-priority + reason it carries. */
export interface RecipeSearchIntent {
  query: string;
  reason: string;
  priority: number;
  kind: RecipeSearchIntentKind;
}

/**
 * Translate capability signals + prompt keywords into search intents (which
 * concept matters, and how strongly). The catalog decides WHICH items
 * realize each concept.
 */
export function buildRecipeSearchIntents(
  capabilities: InferredCapabilities,
  prompt: string,
): RecipeSearchIntent[] {
  const intents: RecipeSearchIntent[] = [];
  const add = (
    query: string,
    reason: string,
    priority: number,
    kind: RecipeSearchIntentKind = "capability",
  ) => {
    intents.push({ query, reason, priority, kind });
  };

  if (capabilities.needsPayments) {
    add("dialog", "payments need a focused modal/sheet surface", 100);
    add("form", "payments need validated inputs and clear submit states", 95);
    add("card", "payments/pricing need structured summary cards", 90);
    add("input group", "payments often need amount/coupon/input addons", 70);
  }
  if (capabilities.needsAuth) {
    add("login", "auth flow detected", 96);
    add("signup", "auth/signup flow detected", 80);
  }
  if (capabilities.needsAppShell) {
    add("dashboard", "app shell/dashboard detected", 95);
    add("sidebar", "app shell/sidebar detected", 90);
  }
  if (capabilities.needsCharts) {
    add("area chart interactive", "chart/analytics UI detected", 90);
    add("bar chart", "chart/analytics UI detected", 80);
  }
  if (capabilities.needsDataUI) {
    add("data table", "data table / CRUD UI detected", 92);
    add("table", "data table / CRUD UI detected", 78);
  }
  if (capabilities.needsForms) {
    add("form", "form capability detected", 82);
    add("input", "form capability detected", 78);
    add("field", "form capability detected", 72);
  }
  if (capabilities.needsCalendar) {
    add("date picker", "calendar/date picker detected", 86);
    add("calendar", "calendar/date picker detected", 75);
  }
  if (capabilities.needsCommandSearch) {
    add("command", "command/search UI detected", 84);
    add("combobox", "command/search UI detected", 80);
  }
  if (capabilities.needsCarousel) {
    add("carousel", "carousel/gallery UI detected", 82);
  }
  if (capabilities.needsEcommerce) {
    add("sheet", "cart/checkout drawer pattern for commerce", 80);
    add("drawer", "mobile cart/checkout surface for commerce", 75);
    add("carousel", "product gallery pattern for commerce", 70);
  }

  if (promptIncludes(prompt, ["modal", "popup", "dialog", "betalningsmodal", "payment modal"])) {
    add("dialog", "prompt explicitly asks for modal/dialog UI", 98, "keyword");
  }
  if (promptIncludes(prompt, ["dashboard", "kontrollpanel", "admin", "analytics"])) {
    add("dashboard", "prompt explicitly asks for dashboard UI", 98, "keyword");
  }
  if (promptIncludes(prompt, ["login", "inloggning", "signup", "registrering"])) {
    add("login", "prompt explicitly asks for auth UI", 94, "keyword");
  }
  if (requestsPricingUi(prompt)) {
    add("card", "prompt explicitly asks for pricing/package UI", 88, "keyword");
    add("tabs", "pricing often benefits from billing-cycle tabs", 65, "keyword");
  }

  // Marketing section vocabulary (hero/pricing/faq/…).
  for (const sectionType of detectSectionTypes(prompt)) {
    add(sectionType, `${sectionType} section requested`, 55, "section");
  }

  return intents;
}

// ============================================================================
// OFFICIAL INDEX FETCH (bounded, negatively cached)
// ============================================================================

/**
 * Ceiling for the index fetch in the orchestration critical path. On timeout
 * the resolver ranks its local catalog instead of blocking the generation.
 */
const INDEX_FETCH_TIMEOUT_MS = 3_500;
/** After a failed index fetch, skip re-trying for this long (per process). */
const INDEX_FAILURE_TTL_MS = 60_000;

let indexFailureAt: number | null = null;

/** @internal Test helper. */
export function _clearShadcnRecipeSearchStateForTests(): void {
  indexFailureAt = null;
}

/**
 * Probe `registry-service`'s shared memory cache for an already-fetched
 * official index (same key `fetchRegistryIndex()` writes: default style,
 * official source) without touching the network.
 */
function probeSharedIndexCache(): RegistryIndexItem[] | null {
  const cached = getRegistryMemoryCache<RegistryIndex>(
    buildRegistryCacheKey("index", { source: "official" }),
  );
  const items = cached && Array.isArray(cached.items) ? cached.items : null;
  return items && items.length > 0 ? items : null;
}

/**
 * Fetch the official registry index for the resolver. Success is cached by
 * `registry-service`'s shared bounded memory cache (5 min TTL — same spirit
 * as the resolver's index TTL). Returns `null` on failure/timeout so the
 * caller ranks its local catalog; failures are
 * negatively cached briefly so offline environments don't pay the timeout on
 * every generation. While the failure TTL is active the shared cache is still
 * probed, so an index warmed meanwhile (e.g. by an abandoned-but-successful
 * fetch or another consumer) ends the local fallback immediately.
 */
export async function fetchOfficialIndexForResolver(): Promise<
  RegistryIndexItem[] | null
> {
  if (indexFailureAt !== null && Date.now() - indexFailureAt < INDEX_FAILURE_TTL_MS) {
    const warmed = probeSharedIndexCache();
    if (warmed) {
      indexFailureAt = null;
      return warmed;
    }
    return null;
  }
  try {
    const pending = fetchRegistryIndex();
    // The fetch keeps running if the timeout wins the race below; absorb a
    // late rejection so an abandoned fetch can't raise an unhandled promise
    // rejection inside the orchestration path.
    pending.catch(() => {});
    const index = await withTimeout(pending, INDEX_FETCH_TIMEOUT_MS, null);
    const items = index && Array.isArray(index.items) ? index.items : null;
    if (!items || items.length === 0) {
      indexFailureAt = Date.now();
      return null;
    }
    indexFailureAt = null;
    return items;
  } catch (err) {
    debugLog("shadcn-recipes", "official index fetch failed — local catalog", {
      error: err instanceof Error ? err.message : String(err),
    });
    indexFailureAt = Date.now();
    return null;
  }
}
