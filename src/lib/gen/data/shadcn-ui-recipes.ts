/**
 * UI Recipe resolver — one catalog, one ranker
 * ============================================
 *
 * Every generation that asks for recipes (init with a design composition,
 * "lägg till"-follow-ups without one) runs the same path:
 *
 * 1. Section needs: the composition's `sectionNeeds`, or needs derived from
 *    capability signals + prompt keywords (`deriveFeatureRecipeNeeds`).
 * 2. Catalog: local shadcn toolkit + official registry index + every
 *    descriptor registry with the `resolver` surface (`registry-catalog.ts`:
 *    full shadcnblocks index, Tailark seed, `@sajtmaskin` in-process).
 * 3. Ranker: `shortlistCompositionRecipes`, capped per registry by the
 *    descriptor's `maxPerGeneration`.
 *
 * The result is a description-only shortlist. The build model may read source
 * for up to two of them with ONE `readUiRecipeSource` call
 * (`shadcn-composition-recipe-tools.ts`). If the official or community index
 * cannot be read, the same ranker runs over the local catalog (toolkit,
 * `@sajtmaskin`, seeds) — deterministic, and logged with its origins.
 *
 * Tests: the default catalog sources under `NODE_ENV=test` are the committed
 * fixture indexes (`__fixtures__/`), so the default suite runs this path
 * without network. `_setRecipeCatalogSourcesForTests` injects others.
 */

import type { InferredCapabilities } from "../capability-inference";
import { getRegistryIndexItems, type CommunityIndexItem } from "@/lib/shadcn/community-registry-index";
import { readRegistryItemSource } from "@/lib/shadcn/community-registry-fetch";
import { loadRegistryCatalog, type RegistryCatalog } from "@/lib/shadcn/registry-catalog";
import {
  getAvailableRegistryDescriptor,
  registryDescriptorsFor,
  seededItemNames,
} from "@/lib/shadcn/registry-descriptors";
import { buildAvailablePreviewImageUrl, type RegistryIndexItem } from "@/lib/shadcn/registry-service";
import { withTimeout } from "@/lib/shadcn/registry-search";
import {
  getRegistryBaseUrl,
  getStyleFallbackChain,
} from "@/lib/shadcn/registry-url";
import { debugLog } from "@/lib/utils/debug";
import { fetchOfficialIndexForResolver } from "./shadcn-recipe-search";
import {
  deriveFeatureRecipeNeeds,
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
const COMMUNITY_INDEX_TIMEOUT_MS = 3_000;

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

// ============================================================================
// CATALOG SOURCES (injectable; fixture indexes under NODE_ENV=test)
// ============================================================================

export interface RecipeCatalogSources {
  /** Official registry index, or `null` when unavailable. */
  officialIndex(): Promise<RegistryIndexItem[] | null>;
  /** A descriptor registry's published index, or `null` when unavailable. */
  registryIndex(namespace: string): Promise<CommunityIndexItem[] | null>;
}

const networkSources: RecipeCatalogSources = {
  officialIndex: fetchOfficialIndexForResolver,
  registryIndex: (namespace) => {
    const pending = getRegistryIndexItems(namespace).catch(() => null);
    return withTimeout(pending, COMMUNITY_INDEX_TIMEOUT_MS, null);
  },
};

let injectedSources: RecipeCatalogSources | null = null;

/** @internal Test helper: inject catalog sources; `null` restores the default. */
export function _setRecipeCatalogSourcesForTests(sources: RecipeCatalogSources | null): void {
  injectedSources = sources;
}

/** Catalog sources of this process: injected, committed fixtures under test, otherwise the network. */
export async function recipeCatalogSources(): Promise<RecipeCatalogSources> {
  if (injectedSources) return injectedSources;
  if (process.env.NODE_ENV === "test") {
    const { fixtureRecipeCatalogSources } = await import("./shadcn-recipe-catalog-fixtures");
    return fixtureRecipeCatalogSources;
  }
  return networkSources;
}

function registryItemType(rawType: string | undefined, source: ShadcnUiRecipeSource): ShadcnUiRecipe["itemType"] {
  const type = (rawType ?? "").toLowerCase();
  if (source === "community") return "community";
  if (type.includes("block")) return "block";
  if (type.includes("example")) return "example";
  return "component";
}

// Source-reviewed attributes of official items without usable index metadata.
// Community overrides live in the descriptor (`config/community-registries.json`).
const OFFICIAL_MATERIAL: Readonly<Record<string, RecipeMaterial>> = {
  "dashboard-01": { media: "none", density: "compact" },
};

const OFFICIAL_ITEM_TYPES = new Set(["registry:block", "registry:ui", "registry:example"]);
const ITEM_NAME = /^[a-z0-9][a-z0-9-]*$/u;

export interface RecipeCatalog {
  items: CompositionRecipeItem[];
  /** Per registry: `index`, `seed` (local fallback), `in-process`; `@shadcn`: `index`/`offline`. */
  origins: Record<string, RegistryCatalog["origins"][string] | "offline">;
}

/** The single recipe catalog: local toolkit, official index, descriptor registries. */
export async function loadRecipeCatalog(): Promise<RecipeCatalog> {
  const sources = await recipeCatalogSources();
  const [official, registries] = await Promise.all([
    sources.officialIndex().catch(() => null),
    loadRegistryCatalog("resolver", (namespace) => sources.registryIndex(namespace)),
  ]);
  const toolkit = buildToolkitRecipeCatalog(readLocalUiSubpaths());
  const localNames = new Set(toolkit.map(({ name }) => name));
  const officialItems: CompositionRecipeItem[] = (official ?? []).flatMap((item) => {
    const type = item.type ?? "";
    if (localNames.has(item.name) || !ITEM_NAME.test(item.name) || !OFFICIAL_ITEM_TYPES.has(type)) return [];
    return [{
      name: item.name, title: item.title, description: item.description,
      source: "official", itemType: registryItemType(type, "official"), groups: item.categories,
      material: { ...OFFICIAL_MATERIAL[item.name], previewUrl: buildAvailablePreviewImageUrl(item.name, "light") },
    }];
  });
  const communityItems: CompositionRecipeItem[] = registries.items.map((item) => ({
    name: `${item.registry}/${item.name}`,
    ...(item.title ? { title: item.title } : {}),
    ...(item.description ? { description: item.description } : {}),
    source: "community", itemType: "block", groups: item.groups,
    ...(item.material ? { material: item.material } : {}),
  }));
  return {
    items: [...toolkit, ...officialItems, ...communityItems],
    origins: { ...registries.origins, "@shadcn": official ? "index" : "offline" },
  };
}

function maxPerRegistry(): Record<string, number> {
  return Object.fromEntries(registryDescriptorsFor("resolver").map(({ namespace, maxPerGeneration }) =>
    [namespace, maxPerGeneration]));
}

/**
 * Resolve the UI Recipe shortlist for one generation. Same catalog and ranker
 * for init (composition needs) and follow-ups (capability/keyword needs).
 */
export async function resolveShadcnUiRecipes(params: {
  capabilities: InferredCapabilities;
  prompt: string;
  maxRecipes?: number;
  composition?: RecipeSectionRequest;
}): Promise<ShadcnUiRecipe[]> {
  const maxRecipes = params.maxRecipes ?? MAX_UI_RECIPES_PER_GENERATION;
  if (maxRecipes <= 0) return [];
  const request: RecipeSectionRequest = params.composition?.sectionNeeds.length
    ? params.composition
    : {
        sectionNeeds: deriveFeatureRecipeNeeds(params.capabilities, params.prompt),
        hasImages: true,
        excluded: params.composition?.excluded ?? new Set(),
      };
  if (request.sectionNeeds.length === 0) return [];

  const catalog = await loadRecipeCatalog();
  const recipes = shortlistCompositionRecipes(catalog.items, request, params.prompt, maxRecipes, {
    maxPerRegistry: maxPerRegistry(),
  });
  debugLog("shadcn-recipes", "recipe catalog ranked", {
    origins: catalog.origins,
    catalogSize: catalog.items.length,
    needs: request.sectionNeeds.length,
    selected: recipes.map(({ name }) => name),
  });
  return recipes;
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
  const init: RequestInit = { signal, redirect: "error" };
  if (!namespace) return readOfficialRecipe(itemName, (data) =>
    (!data.name || data.name === itemName) && data.files?.some(({ content }) => typeof content === "string" && content.length)
      ? data : null, init);

  const descriptor = getAvailableRegistryDescriptor(namespace);
  if (!descriptor?.surfaces.includes("resolver")) return null;
  // Seed-only registries publish no index: only seeded names are known items.
  if (!descriptor.index && descriptor.source === "http" && !seededItemNames(descriptor).includes(itemName)) {
    return null;
  }
  return readRegistryItemSource(namespace, itemName, init);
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
