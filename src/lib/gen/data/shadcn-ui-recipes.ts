import type { InferredCapabilities } from "../capability-inference";
import { buildRegistryIndex, buildRegistryItem } from "@/lib/sajtmaskin-registry/registry";
import { getCommunityRegistryIndexItems } from "@/lib/shadcn/community-registry-index";
import { buildAvailablePreviewImageUrl } from "@/lib/shadcn/registry-service";
import { withTimeout } from "@/lib/shadcn/registry-search";
import { buildCommunityRegistryRequest } from "@/lib/shadcn/community-registry-fetch";
import { rewriteRegistryImports } from "@/lib/shadcn/registry-utils";
import {
  getRegistryBaseUrl,
  getStyleFallbackChain,
} from "@/lib/shadcn/registry-url";
import {
  buildCommunitySearchPlans,
  buildOfficialSearchCandidates,
  buildRecipeSearchIntents,
  detectSectionTypes,
  fetchOfficialIndexForResolver,
  isShadcnResolverSearchEnabled,
  loadCommunitySeedEntries,
  loadDescribeCommunityRegistries,
  pickDeterministic,
  promptIncludes,
  pushCandidate,
  requestsPricingUi,
  type CommunitySearchPlan,
  type ShadcnUiRecipeCandidate,
} from "./shadcn-recipe-search";
import {
  descriptionRespectsRecipeExclusions,
  shortlistCompositionRecipes,
  type CompositionRecipeItem,
  type RecipeMaterial,
  type RecipeSectionRequest,
  type RecipeSelection,
} from "./shadcn-composition-recipes";
import { filterRecipesForCustomerExclusions } from "../orchestrate/customer-intent";
import { buildToolkitRecipeCatalog, SHADCN_TASK_PRIMITIVES } from "./shadcn-task-primitives";
import { readLocalUiSubpaths } from "./shadcn-toolkit-summary";
import { MAX_UI_RECIPES_PER_GENERATION } from "./shadcn-ui-recipe-limits";

const FETCH_TIMEOUT_MS = 2_000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_REMOTE_CANDIDATES = 8;

export interface ShadcnUiRecipeFile {
  path: string;
  target?: string;
  type?: string;
  content: string;
}

export type ShadcnUiRecipeSource = "official" | "community";

export interface ShadcnUiRecipe {
  name: string;
  source: ShadcnUiRecipeSource;
  itemType: "component" | "block" | "example" | "community";
  title?: string;
  description?: string;
  dependencies?: string[];
  registryDependencies?: string[];
  files: ShadcnUiRecipeFile[];
  reason: string;
  /** A description-only candidate that the generator can inspect with its tool. */
  selection?: RecipeSelection;
}

interface RegistryFile {
  path: string;
  target?: string;
  type?: string;
  content?: string;
}

interface RegistryItemResponse {
  name: string;
  type?: string;
  title?: string;
  description?: string;
  dependencies?: string[];
  registryDependencies?: string[];
  files?: RegistryFile[];
}

interface CommunityRegistry {
  namespace: string;
  url: string;
  maxPerGeneration: number;
  sectionMappings: Record<string, string[]>;
}

interface CacheEntry {
  recipe: ShadcnUiRecipe | null;
  ts: number;
}

const remoteCache = new Map<string, CacheEntry>();
const MAX_REMOTE_CACHE_ENTRIES = 256;
let communityRegistriesCache: CommunityRegistry[] | null = null;

/** @internal Test helper. */
export function _clearShadcnUiRecipeCachesForTests(): void {
  remoteCache.clear();
  communityRegistriesCache = null;
}

function getCached(key: string): ShadcnUiRecipe | null | undefined {
  const entry = remoteCache.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.ts > CACHE_TTL_MS) {
    remoteCache.delete(key);
    return undefined;
  }
  return entry.recipe;
}

function setCached(key: string, recipe: ShadcnUiRecipe | null): void {
  const now = Date.now();
  for (const [cachedKey, entry] of remoteCache) {
    if (now - entry.ts > CACHE_TTL_MS) remoteCache.delete(cachedKey);
  }
  remoteCache.delete(key);
  remoteCache.set(key, { recipe, ts: now });
  while (remoteCache.size > MAX_REMOTE_CACHE_ENTRIES) {
    const oldestKey = remoteCache.keys().next().value;
    if (typeof oldestKey !== "string") break;
    remoteCache.delete(oldestKey);
  }
}

/** @internal Test helper for the bounded negative-cache path. */
export function _setShadcnUiRecipeCacheEntryForTests(key: string): void {
  setCached(key, null);
}

/** @internal Test helper. */
export function _shadcnUiRecipeCacheSizeForTests(): number {
  return remoteCache.size;
}

function registryItemType(rawType: string | undefined, source: ShadcnUiRecipeSource): ShadcnUiRecipe["itemType"] {
  const type = (rawType ?? "").toLowerCase();
  if (source === "community") return "community";
  if (type.includes("block")) return "block";
  if (type.includes("example")) return "example";
  return "component";
}

function selectUsefulFiles(files: RegistryFile[] | undefined, style: string): ShadcnUiRecipeFile[] {
  if (!Array.isArray(files)) return [];
  const useful = files
    .filter((file) => file.content && /\.(tsx?|jsx?|json)$/.test(file.path))
    .sort((a, b) => {
      const score = (file: RegistryFile) =>
        (file.target?.includes("page.tsx") ? 80 : 0) +
        (file.path.includes("/page.") ? 60 : 0) +
        (file.type?.includes("component") ? 30 : 0) +
        (file.path.endsWith(".json") ? -10 : 0);
      return score(b) - score(a);
    })
    .slice(0, 3);

  return useful.map((file) => ({
    path: file.path,
    target: file.target,
    type: file.type,
    content: rewriteRegistryImports(file.content ?? "", style),
  }));
}

function selectUsefulCommunityFiles(files: RegistryFile[] | undefined): ShadcnUiRecipeFile[] {
  const selected = selectUsefulFiles(files, "");
  return selected.map((file) => ({
    ...file,
    content: file.content
      .replace(/@\/registry\/[^/]+\/lib\/utils/g, "@/lib/utils")
      .replace(/@\/registry\/[^/]+\/hooks\//g, "@/lib/hooks/")
      .replace(/@\/registry\/[^/]+\//g, "@/components/"),
  }));
}

async function readOfficialRecipe<T>(
  name: string,
  read: (data: RegistryItemResponse, style: string) => T | null,
  options?: RequestInit,
): Promise<T | null> {
  const base = getRegistryBaseUrl();
  for (const style of getStyleFallbackChain()) {
    if (options?.signal?.aborted) break;
    const url = `${base}/r/styles/${encodeURIComponent(style)}/${encodeURIComponent(name)}.json`;
    try {
      const response = await fetch(url, {
        ...options,
        signal: options?.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const data = (await response.json()) as RegistryItemResponse;
      const result = read(data, style);
      if (result !== null) return result;
    } catch {
      continue;
    }
  }
  return null;
}

async function fetchOfficialRecipe(
  name: string,
  reason: string,
): Promise<ShadcnUiRecipe | null> {
  const cached = getCached(`official/${name}`);
  if (cached !== undefined) return cached;

  const recipe = await readOfficialRecipe<ShadcnUiRecipe>(name, (data, style) => {
    const files = selectUsefulFiles(data.files, style);
    if (files.length === 0) return null;
    return {
      name: data.name || name,
      title: data.title,
      description: data.description,
      source: "official",
      itemType: registryItemType(data.type, "official"),
      dependencies: data.dependencies,
      registryDependencies: data.registryDependencies,
      files,
      reason,
    };
  });
  setCached(`official/${name}`, recipe);
  return recipe;
}

/**
 * Legacy per-section fetch path: item catalog + caps from
 * `config/community-registries.json`, URL templates from canonical
 * `components.json` (via `loadDescribeCommunityRegistries`) so runtime and
 * CLI never drift on host/path (e.g. Tailark OSS Radix URL).
 */
function loadCommunityRegistries(): CommunityRegistry[] {
  if (communityRegistriesCache) return communityRegistriesCache;
  const seeds = loadCommunitySeedEntries();
  const urlByNamespace = new Map(
    loadDescribeCommunityRegistries().map((entry) => [entry.namespace, entry.urlTemplate]),
  );
  const loaded: CommunityRegistry[] = [];
  for (const entry of seeds) {
    if (!entry?.namespace || typeof entry.maxPerGeneration !== "number" || !entry.sectionMappings) {
      continue;
    }
    const url = urlByNamespace.get(entry.namespace) || entry.url;
    if (!url?.includes("{name}")) continue;
    loaded.push({
      namespace: entry.namespace,
      url,
      maxPerGeneration: entry.maxPerGeneration,
      sectionMappings: entry.sectionMappings,
    });
  }
  communityRegistriesCache = loaded;
  return communityRegistriesCache;
}

async function fetchCommunityRecipe(
  registry: { namespace: string; url: string },
  itemName: string,
  reason: string,
): Promise<ShadcnUiRecipe | null> {
  const cacheKey = `${registry.namespace}/${itemName}`;
  const cached = getCached(cacheKey);
  if (cached !== undefined) return cached;

  const url = registry.url.replace("{name}", encodeURIComponent(itemName));
  try {
    const request = buildCommunityRegistryRequest(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const response = await fetch(request.url, request.init);
    if (!response.ok) {
      setCached(cacheKey, null);
      return null;
    }
    const data = (await response.json()) as RegistryItemResponse;
    const files = selectUsefulCommunityFiles(data.files);
    if (files.length === 0) {
      setCached(cacheKey, null);
      return null;
    }
    const recipe: ShadcnUiRecipe = {
      name: `${registry.namespace}/${data.name || itemName}`,
      title: data.title,
      description: data.description,
      source: "community",
      itemType: "community",
      dependencies: data.dependencies,
      registryDependencies: data.registryDependencies,
      files,
      reason,
    };
    setCached(cacheKey, recipe);
    return recipe;
  } catch {
    setCached(cacheKey, null);
    return null;
  }
}

async function fetchCommunityRecipes(
  capabilities: InferredCapabilities,
  prompt: string,
  remainingSlots: number,
): Promise<ShadcnUiRecipe[]> {
  if (remainingSlots <= 0) return [];
  const registries = loadCommunityRegistries();
  if (registries.length === 0) return [];

  const sectionTypes = detectSectionTypes(prompt);
  const effectTypes = [
    capabilities.needsPremiumVisuals ? "premium" : null,
    capabilities.needsMotion ? "animation" : null,
  ].filter((type): type is string => Boolean(type));

  const recipes: ShadcnUiRecipe[] = [];
  for (const registry of registries) {
    const relevantTypes = registry.namespace === "@magicui" ? effectTypes : sectionTypes;
    let perRegistryCount = 0;
    for (const sectionType of relevantTypes) {
      if (recipes.length >= remainingSlots || perRegistryCount >= registry.maxPerGeneration) break;
      const items = registry.sectionMappings[sectionType];
      if (!items?.length) continue;
      const itemName = pickDeterministic(items, `${prompt}::${sectionType}::${registry.namespace}`);
      const recipe = await fetchCommunityRecipe(
        registry,
        itemName,
        `community ${sectionType} match from ${registry.namespace}`,
      );
      if (recipe && !recipes.some((existing) => existing.name === recipe.name)) {
        recipes.push(recipe);
        perRegistryCount++;
      }
    }
  }
  return recipes.slice(0, remainingSlots);
}

/**
 * Legacy hardcoded candidate lists — the pre-Fas 4 behavior. Kept as the
 * exact fallback when `SAJTMASKIN_SHADCN_RESOLVER_SEARCH` is off AND as the
 * automatic degradation when the registry-index fetch fails (offline/timeout
 * must never empty the candidate set). Exported for regression tests.
 */
export function buildLegacyCandidates(
  capabilities: InferredCapabilities,
  prompt: string,
): ShadcnUiRecipeCandidate[] {
  const candidates: ShadcnUiRecipeCandidate[] = [];

  if (capabilities.needsPayments) {
    pushCandidate(candidates, "dialog", "payments need a focused modal/sheet surface", 100);
    pushCandidate(candidates, "form", "payments need validated inputs and clear submit states", 95);
    pushCandidate(candidates, "card", "payments/pricing need structured summary cards", 90);
    pushCandidate(candidates, "input-group", "payments often need amount/coupon/input addons", 70);
  }
  if (capabilities.needsAuth) {
    pushCandidate(candidates, "login-03", "auth flow detected", 96);
    pushCandidate(candidates, "login-04", "auth flow detected", 92);
    pushCandidate(candidates, "signup-01", "auth/signup flow detected", 80);
  }
  if (capabilities.needsAppShell) {
    pushCandidate(candidates, "dashboard-01", "app shell/dashboard detected", 95);
    pushCandidate(candidates, "sidebar-07", "app shell/sidebar detected", 90);
  }
  if (capabilities.needsCharts) {
    pushCandidate(candidates, "chart-area-interactive", "chart/analytics UI detected", 90);
    pushCandidate(candidates, "chart-bar-default", "chart/analytics UI detected", 80);
  }
  if (capabilities.needsDataUI) {
    pushCandidate(candidates, "data-table-demo", "data table / CRUD UI detected", 92);
    pushCandidate(candidates, "table", "data table / CRUD UI detected", 78);
  }
  if (capabilities.needsForms) {
    pushCandidate(candidates, "form", "form capability detected", 82);
    pushCandidate(candidates, "input-form", "form capability detected", 78);
    pushCandidate(candidates, "field", "form capability detected", 72);
  }
  if (capabilities.needsCalendar) {
    pushCandidate(candidates, "date-picker-demo", "calendar/date picker detected", 86);
    pushCandidate(candidates, "calendar", "calendar/date picker detected", 75);
  }
  if (capabilities.needsCommandSearch) {
    pushCandidate(candidates, "command", "command/search UI detected", 84);
    pushCandidate(candidates, "combobox-demo", "command/search UI detected", 80);
  }
  if (capabilities.needsCarousel) {
    pushCandidate(candidates, "carousel-demo", "carousel/gallery UI detected", 82);
  }
  if (capabilities.needsEcommerce) {
    pushCandidate(candidates, "sheet", "cart/checkout drawer pattern for commerce", 80);
    pushCandidate(candidates, "drawer", "mobile cart/checkout surface for commerce", 75);
    pushCandidate(candidates, "carousel-demo", "product gallery pattern for commerce", 70);
  }

  if (promptIncludes(prompt, ["modal", "popup", "dialog", "betalningsmodal", "payment modal"])) {
    pushCandidate(candidates, "dialog", "prompt explicitly asks for modal/dialog UI", 98);
  }
  if (promptIncludes(prompt, ["dashboard", "kontrollpanel", "admin", "analytics"])) {
    pushCandidate(candidates, "dashboard-01", "prompt explicitly asks for dashboard UI", 98);
  }
  if (promptIncludes(prompt, ["login", "inloggning", "signup", "registrering"])) {
    pushCandidate(candidates, "login-03", "prompt explicitly asks for auth UI", 94);
  }
  if (requestsPricingUi(prompt)) {
    pushCandidate(candidates, "card", "prompt explicitly asks for pricing/package UI", 88);
    pushCandidate(candidates, "tabs", "pricing often benefits from billing-cycle tabs", 65);
  }

  return candidates.sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name));
}

/**
 * Fas 4: search-driven candidate generation. Returns `null` when the search
 * path cannot produce official candidates (flag off is handled by the caller;
 * here: index fetch failed OR search matched nothing) — the caller then runs
 * the exact legacy path so network errors never shrink the candidate set.
 */
async function buildSearchCandidates(
  capabilities: InferredCapabilities,
  prompt: string,
): Promise<{
  candidates: ShadcnUiRecipeCandidate[];
  communityPlans: CommunitySearchPlan[] | null;
} | null> {
  const intents = buildRecipeSearchIntents(capabilities, prompt);
  if (intents.length === 0) return null;

  const indexItems = await fetchOfficialIndexForResolver();
  if (!indexItems) return null;

  const candidates = buildOfficialSearchCandidates(indexItems, intents);
  if (candidates.length === 0) return null;

  const plans = buildCommunitySearchPlans(
    loadDescribeCommunityRegistries(),
    intents,
    prompt,
    loadCommunitySeedEntries(),
  );
  // Empty plans → the caller uses the legacy community flow for the fill so
  // community coverage never regresses below the pre-search behavior.
  return { candidates, communityPlans: plans.length > 0 ? plans : null };
}

async function fetchCommunityRecipesFromPlans(
  plans: CommunitySearchPlan[],
  remainingSlots: number,
): Promise<ShadcnUiRecipe[]> {
  if (remainingSlots <= 0) return [];
  const recipes: ShadcnUiRecipe[] = [];
  for (const plan of plans) {
    if (recipes.length >= remainingSlots) break;
    const recipe = await fetchCommunityRecipe(
      { namespace: plan.namespace, url: plan.urlTemplate },
      plan.itemName,
      plan.reason,
    );
    if (recipe && !recipes.some((existing) => existing.name === recipe.name)) {
      recipes.push(recipe);
    }
  }
  return recipes;
}

// Observed public code. The full Shadcnblocks index also names Pro items.
const PUBLIC_SHADCNBLOCKS = new Set(["hero1", "hero3", "hero7", "feature1", "faq1", "gallery6"]);

// Source-reviewed section attributes. A preview's aspect ratio describes its canvas,
// not the shape of the images inside the block.
const REVIEWED_RECIPE_MATERIAL: Record<string, RecipeMaterial> = {
  "dashboard-01": { media: "none", density: "compact" },
  "@sajtmaskin/saas-hero": { media: "none", textSpace: "long", density: "airy", mobile: "stack" },
  "@sajtmaskin/pricing-section": { media: "none", mobile: "single-column" },
  "@sajtmaskin/faq-accordion": { media: "none", textSpace: "long", mobile: "single-column" },
  "@sajtmaskin/restaurant-menu-list": { media: "none", density: "compact", mobile: "single-column" },
  "@tailark-oss/mist-hero-section-1": { media: "image", mobile: "stack" },
  "@tailark-oss/mist-hero-section-2": { media: "image", textSpace: "long", mobile: "stack" },
  "@tailark-oss/mist-hero-section-3": { media: "image", textSpace: "long", mobile: "stack" },
  "@tailark-oss/mist-pricing-1": { media: "none", mobile: "single-column" },
  "@tailark-oss/mist-faqs-1": { media: "none", textSpace: "long", mobile: "single-column" },
  "@tailark-oss/mist-stats-1": { media: "none", mobile: "single-column" },
  "@shadcnblocks/hero1": { media: "image", textSpace: "long", mobile: "stack" },
  "@shadcnblocks/hero3": { media: "portrait", mobile: "stack" },
  "@shadcnblocks/feature1": { media: "square", mobile: "stack" },
  "@shadcnblocks/faq1": { media: "none", mobile: "single-column" },
};

const TAILARK_DESCRIPTIONS: Record<string, string> = {
  "mist-hero-section-1": "Left aligned heading beside a product screenshot with company marks below.",
  "mist-hero-section-2": "Wide centered heading and actions above a framed product screenshot.",
  "mist-hero-section-3": "Centered headline and supporting copy, stacked actions on mobile, then a framed product screenshot.",
  "mist-pricing-1": "Plan comparison with a divider and stacked sections on narrow screens.",
  "mist-faqs-1": "Single-column FAQ with an expandable answer list.",
  "mist-stats-1": "Three metrics in a divided card that stacks on mobile.",
};

async function resolveCompositionUiRecipes(
  request: RecipeSectionRequest, prompt: string, limit: number,
): Promise<ShadcnUiRecipe[]> {
  if (request.sectionNeeds.length === 0) return [];
  const registries = loadDescribeCommunityRegistries();
  const liveSearch = isShadcnResolverSearchEnabled();
  const [official, community] = await Promise.all([
    liveSearch ? fetchOfficialIndexForResolver() : null,
    liveSearch && registries.some(({ namespace }) => namespace === "@shadcnblocks")
      ? withTimeout(getCommunityRegistryIndexItems().catch(() => []), 3_000, [])
      : [],
  ]);
  const allowPro = Boolean(process.env.SHADCNBLOCKS_API_KEY?.trim());
  const seeds = new Map(loadCommunitySeedEntries().map((entry) => [entry.namespace, entry]));
  const toolkit = buildToolkitRecipeCatalog(readLocalUiSubpaths());
  const localNames = new Set(toolkit.map(({ name }) => name));
  const remote: CompositionRecipeItem[] = (official ?? []).flatMap((item) => {
    if (localNames.has(item.name) || !/^[a-z0-9][a-z0-9-]*$/u.test(item.name) ||
        !["registry:block", "registry:ui", "registry:example"].includes(item.type)) return [];
    return [{
      name: item.name, title: item.title, description: item.description,
      source: "official", itemType: registryItemType(item.type, "official"), groups: item.categories,
      material: { ...REVIEWED_RECIPE_MATERIAL[item.name], previewUrl: buildAvailablePreviewImageUrl(item.name, "light") },
    }];
  });

  const pool = [...toolkit, ...remote];
  for (const { namespace, itemNames } of registries) {
    const mappedSections = seeds.get(namespace)?.sectionMappings ?? {};
    const groupsFor = (name: string) => Object.keys(mappedSections).filter((key) => mappedSections[key].includes(name));
    if (namespace === "@sajtmaskin") {
      for (const item of buildRegistryIndex().items) {
        const name = `${namespace}/${item.name}`;
        pool.push({
          ...item, name, source: "community", itemType: "block",
          groups: groupsFor(item.name), material: REVIEWED_RECIPE_MATERIAL[name],
        });
      }
    } else if (namespace === "@shadcnblocks") {
      for (const item of community) {
        if (!/^[a-z0-9][a-z0-9-]*$/u.test(item.name) || (!allowPro && !PUBLIC_SHADCNBLOCKS.has(item.name))) continue;
        const name = `${namespace}/${item.name}`;
        pool.push({
          name, title: item.title, description: item.description, source: "community", itemType: "block",
          groups: [item.category, ...groupsFor(item.name)], material: REVIEWED_RECIPE_MATERIAL[name],
        });
      }
    } else if (namespace === "@tailark-oss") {
      for (const itemName of itemNames) {
        const name = `${namespace}/${itemName}`;
        const groups = groupsFor(itemName);
        pool.push({
          name, source: "community", itemType: "block", groups,
          description: TAILARK_DESCRIPTIONS[itemName] ?? `Tailark Mist ${groups.join("/")} section.`,
          material: REVIEWED_RECIPE_MATERIAL[name],
        });
      }
    }
  }
  return shortlistCompositionRecipes(pool, request, prompt, limit);
}

export async function resolveShadcnUiRecipes(params: {
  capabilities: InferredCapabilities;
  prompt: string;
  maxRecipes?: number;
  composition?: RecipeSectionRequest;
}): Promise<ShadcnUiRecipe[]> {
  const maxRecipes = params.maxRecipes ?? MAX_UI_RECIPES_PER_GENERATION;
  if (maxRecipes <= 0) return [];
  if (params.composition?.sectionNeeds.length) {
    return resolveCompositionUiRecipes(params.composition, params.prompt, maxRecipes);
  }

  let candidates: ShadcnUiRecipeCandidate[] | null = null;
  let communityPlans: CommunitySearchPlan[] | null = null;

  if (isShadcnResolverSearchEnabled()) {
    const searched = await buildSearchCandidates(params.capabilities, params.prompt);
    if (searched) {
      candidates = searched.candidates;
      communityPlans = searched.communityPlans;
    }
  }

  // Flag off, index unreachable or zero search hits → exact legacy behavior.
  if (!candidates) {
    candidates = buildLegacyCandidates(params.capabilities, params.prompt);
  }

  const recipes: ShadcnUiRecipe[] = [];
  const officialCandidates = candidates.slice(0, MAX_REMOTE_CANDIDATES);
  let nextOfficialCandidate = 0;

  const fillOfficialUntil = async (limit: number): Promise<void> => {
    while (recipes.length < limit && nextOfficialCandidate < officialCandidates.length) {
      const candidate = officialCandidates[nextOfficialCandidate++]!;
      const recipe = await fetchOfficialRecipe(candidate.name, candidate.reason);
      if (!recipe) continue;
      if (!recipes.some((existing) => existing.name === recipe.name)) {
        recipes.push(recipe);
      }
    }
  };

  // Search-driven section/effect plans are richer, purpose-built community
  // blocks. Reserve up to half of the recipe slots (never more than there are
  // plans) so generic official hits (e.g. card/card-demo/tabs for "pricing")
  // cannot crowd them out: one slot of three, two of five. Keep official
  // recipes first in the returned prompt order, and preserve the historical
  // official-first behavior when maxRecipes=1.
  const reservedCommunitySlots = communityPlans
    ? Math.min(communityPlans.length, Math.floor(maxRecipes / 2))
    : 0;
  await fillOfficialUntil(maxRecipes - reservedCommunitySlots);

  if (recipes.length < maxRecipes) {
    const community = communityPlans
      ? await fetchCommunityRecipesFromPlans(
          communityPlans,
          maxRecipes - recipes.length,
        )
      : await fetchCommunityRecipes(
          params.capabilities,
          params.prompt,
          maxRecipes - recipes.length,
        );
    for (const recipe of community) {
      if (!recipes.some((existing) => existing.name === recipe.name)) {
        recipes.push(recipe);
      }
    }
  }

  // A planned community item may be unreachable. In that case, use the
  // remaining already-ranked official candidates so reservation never reduces
  // the resolver's output count.
  if (recipes.length < maxRecipes && reservedCommunitySlots > 0) {
    await fillOfficialUntil(maxRecipes);
  }

  return recipes.slice(0, maxRecipes);
}


const MAX_RECIPE_SOURCE_CHARS = 12_000;
const RELATIVE_SOURCE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[a-z0-9._-]+(?:\/[a-z0-9._-]+)*$/iu;
const SOURCE_EXTENSION = /\.(?:tsx?|jsx?|css|json)$/iu;
const IMAGE_MARKUP = /<(?:Image|AvatarImage|img|picture)\b|\bbackgroundImage\s*:|url\([^)]*\.(?:jpe?g|png|webp|avif)/iu;

async function readToolkitRecipe(itemName: string): Promise<RegistryItemResponse | null> {
  if (!Object.hasOwn(SHADCN_TASK_PRIMITIVES, itemName)) return null;
  const { collectRequiredUiComponents } = await import("../export/project-scaffold-ui-reader");
  const files = collectRequiredUiComponents([{
    path: "recipe.tsx", language: "tsx", content: `import "@/components/ui/${itemName}";`,
  }]);
  if (!files.some(({ filename }) => filename === `${itemName}.tsx`)) return null;
  const metadata = SHADCN_TASK_PRIMITIVES[itemName];
  return {
    name: itemName,
    title: metadata.title,
    description: metadata.description,
    dependencies: metadata.dependencies,
    registryDependencies: files.flatMap(({ filename }) => filename === `${itemName}.tsx` ? [] : [filename.replace(/\.tsx$/u, "")]),
    files: files.map(({ filename, content }) => ({
      path: `components/ui/${filename}`, type: "registry:ui", content,
    })),
  };
}

async function fetchCompositionRecipeSource(
  candidate: ShadcnUiRecipe, signal: AbortSignal,
): Promise<RegistryItemResponse | null> {
  const match = candidate.name.match(/^(?:(@[a-z0-9-]+)\/)?([a-z0-9-]+)$/u);
  if (!match) return null;
  const [, namespace, itemName] = match;
  signal.throwIfAborted();
  if (!namespace && candidate.selection?.toolkit) {
    const local = await readToolkitRecipe(itemName);
    if (local) return local;
  }
  if (namespace === "@sajtmaskin") return buildRegistryItem(itemName);

  const registry = namespace
    ? loadDescribeCommunityRegistries().find((entry) => entry.namespace === namespace)
    : null;
  if (namespace && (!registry || !["@tailark-oss", "@shadcnblocks"].includes(namespace))) return null;
  if (namespace === "@tailark-oss" && !registry?.itemNames.includes(itemName)) return null;
  const init: RequestInit = { signal, redirect: "error" };
  if (!registry) return readOfficialRecipe(itemName, (data) =>
    (!data.name || data.name === itemName) && data.files?.some(({ content }) => typeof content === "string" && content.length)
      ? data : null, init);

  const communityUrl = registry.urlTemplate.replace("{name}", encodeURIComponent(itemName));
  const request = buildCommunityRegistryRequest(communityUrl, init);
  const response = await fetch(request.url, request.init);
  return response.ok ? response.json() as Promise<RegistryItemResponse> : null;
}

/** Called only for a candidate id from the current generation's prompted shortlist. */
export async function readCompositionRecipeSource(
  candidate: ShadcnUiRecipe,
  excluded: ReadonlySet<string>,
  abortSignal?: AbortSignal,
) {
  const unavailable = { id: candidate.name, status: "unavailable" as const };
  if (!candidate.selection) return unavailable;
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  try {
    const source = await fetchCompositionRecipeSource(candidate, abortSignal
      ? AbortSignal.any([timeout, abortSignal])
      : timeout);
    if (!source || (source.name && source.name !== candidate.name.split("/").at(-1))) return unavailable;
    const described = { ...candidate, dependencies: source.dependencies, registryDependencies: source.registryDependencies };
    if (!descriptionRespectsRecipeExclusions([source.title, source.description].join(" "), excluded) ||
        filterRecipesForCustomerExclusions([described], excluded).length === 0) return unavailable;

    const sourceFiles = (source.files ?? []).filter(({ path, target, content }) =>
      typeof content === "string" && content.length > 0 && typeof path === "string" &&
      RELATIVE_SOURCE_PATH.test(path) && SOURCE_EXTENSION.test(path) &&
      (!target || RELATIVE_SOURCE_PATH.test(target)));
    const files: ShadcnUiRecipeFile[] = [];
    let remainingChars = MAX_RECIPE_SOURCE_CHARS;
    for (const { path, target, type, content } of sourceFiles) {
      if (!content || content.length > remainingChars ||
          (candidate.selection.avoidImages && IMAGE_MARKUP.test(content))) continue;
      files.push({ path, target, type, content });
      remainingChars -= content.length;
    }
    if (files.length === 0) return unavailable;
    return {
      id: candidate.name,
      status: files.length === source.files?.length ? "complete" as const : "section-files" as const,
      files,
      dependencies: described.dependencies,
      registryDependencies: described.registryDependencies,
    };
  } catch {
    return unavailable;
  }
}
