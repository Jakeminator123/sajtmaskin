/**
 * Produktionsbindningen av förslagskatalogen mot registren.
 *
 * Samma katalog och samma källor som byggmodellens receptresolver
 * (`loadRegistryCatalog` + `recipeCatalogSources`): hela det publicerade
 * indexet där deskriptorn har ett, seeden annars och `@sajtmaskin` i
 * processen. Rankningen är registersökningens, per item. Ett nytt register i
 * `config/community-registries.json` med ytan nedan blir sökbart här utan
 * kodändring.
 */
import { recipeCatalogSources } from "@/lib/gen/data/shadcn-ui-recipes";
import { loadRegistryCatalog } from "@/lib/shadcn/registry-catalog";
import { OFFICIAL_REGISTRY, type RegistryCatalogItem, type RegistrySurface } from "@/lib/shadcn/registry-descriptors";
import {
  contentTokens,
  matchCommunityItems,
  matchOfficialIndex,
  toCommunitySearchRegistries,
  type CommunityRegistryDescriptor,
  type SearchableIndexItem,
} from "@/lib/shadcn/registry-search";
import { buildAvailablePreviewImageUrl, type RegistryIndexItem } from "@/lib/shadcn/registry-service";
import type { ComponentCatalog, ComponentCatalogItem } from "./component-proposal.server";
import { componentIdSchema } from "./registry-item-id";

/** Registerytan som förslagen läser ur deskriptorn. */
export const PROPOSAL_SURFACE: RegistrySurface = "propose";

interface LoadedCatalog {
  registries: CommunityRegistryDescriptor[];
  /** Officiella block med svenska sökord i kategorierna (`officialSearchItem`). */
  officialBlocks: SearchableIndexItem[];
  byId: Map<string, ComponentCatalogItem>;
  /** Namnrymder vars publicerade index inte lästes (registrens reservlista, eller inget officiellt index). */
  unreadIndexes: Set<string>;
}

/**
 * Det officiella indexet är engelskt och saknar beskrivningar för diagrammen.
 * Kategorin och diagramsorten i namnet (`chart-bar-default`) ger därför
 * svenska och engelska sökord till just den posten, på samma sätt som
 * `SECTION_SEARCH_TERMS` gör för registrens sektionsgrupper.
 */
const OFFICIAL_CATEGORY_TERMS: Readonly<Record<string, readonly string[]>> = {
  charts: ["chart", "graph", "diagram", "diagrammet", "graf", "grafen", "grafer"],
  "charts-bar": ["bar", "bars", "column", "columns", "stapel", "staplar", "stapeldiagram", "kolumner"],
  "charts-line": ["line", "lines", "linje", "linjer", "linjediagram", "kurva", "kurvor"],
  "charts-area": ["area", "yta", "ytdiagram", "områdesdiagram"],
  "charts-pie": ["pie", "donut", "cirkel", "cirkeldiagram", "tårtdiagram", "munkdiagram"],
  "charts-radar": ["radar", "radardiagram", "spindeldiagram"],
  "charts-radial": ["radial", "gauge", "ringdiagram", "mätare"],
  dashboard: ["dashboard", "översikt", "instrumentpanel", "kontrollpanel"],
  sidebar: ["sidebar", "sidomeny", "sidopanel"],
  login: ["login", "sign in", "inloggning", "logga in"],
  signup: ["signup", "sign up", "registrering", "skapa konto"],
  authentication: ["authentication", "autentisering"],
};

function officialSearchItem(item: RegistryIndexItem): SearchableIndexItem {
  const categories = item.categories ?? [];
  return {
    name: item.name,
    ...(item.title && { title: item.title }),
    ...(item.description && { description: item.description }),
    categories: [...categories, ...categories.flatMap((category) => OFFICIAL_CATEGORY_TERMS[category] ?? [])],
  };
}

/**
 * Sökfrasen så som rankaren ska se den: utan funktionsord ("med", "with"),
 * och med singularformen av engelska plural ("bars" → "bar"; inte "pris"
 * eller "class"), så en mening som "chart with three bars" rankar
 * stapeldiagram i stället för allt som råkar innehålla ett småord.
 */
export function proposalSearchQuery(query: string): string {
  const tokens = contentTokens(query);
  const singular = tokens.flatMap((token) =>
    /^[a-z]{3,}s$/u.test(token) && !/(?:ss|is|us|as|os)$/u.test(token) ? [token.slice(0, -1)] : []);
  return [...new Set([...tokens, ...singular])].join(" ");
}

function readableName(name: string): string {
  const words = name.replace(/-/gu, " ").replace(/([a-z])(\d)/gu, "$1 $2");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function fromRegistry(item: RegistryCatalogItem): ComponentCatalogItem {
  return {
    id: `${item.registry}/${item.name}`,
    title: item.title?.trim() || readableName(item.name),
    ...(item.description && { description: item.description }),
    ...(item.groups[0] && { category: item.groups[0] }),
  };
}

function fromOfficial(item: RegistryIndexItem): ComponentCatalogItem {
  const imageUrl = buildAvailablePreviewImageUrl(item.name, "light");
  return {
    id: `${OFFICIAL_REGISTRY}/${item.name}`,
    title: item.title?.trim() || readableName(item.name),
    ...(item.description && { description: item.description }),
    ...(item.categories?.[0] && { category: item.categories[0] }),
    ...(imageUrl && { imageUrl }),
  };
}

async function loadCatalog(): Promise<LoadedCatalog> {
  const sources = await recipeCatalogSources();
  const [catalog, official] = await Promise.all([
    loadRegistryCatalog(PROPOSAL_SURFACE, (namespace) => sources.registryIndex(namespace)),
    sources.officialIndex().catch(() => null),
  ]);
  // Förslagen gäller sektioner; officiella primitiver (button, card …) är
  // byggstenar och föreslås inte som block.
  const officialBlocks = (official ?? []).filter((item) => (item.type ?? "").includes("block"));
  const byId = new Map<string, ComponentCatalogItem>();
  for (const item of [...catalog.items.map(fromRegistry), ...officialBlocks.map(fromOfficial)]) {
    if (componentIdSchema.safeParse(item.id).success) byId.set(item.id, item);
  }
  return {
    registries: toCommunitySearchRegistries(catalog.items),
    officialBlocks: officialBlocks.map(officialSearchItem),
    byId,
    unreadIndexes: new Set([...catalog.unreadIndexes, ...(official ? [] : [OFFICIAL_REGISTRY])]),
  };
}

export function createComponentCatalog(): ComponentCatalog {
  let loaded: Promise<LoadedCatalog> | null = null;
  const catalog = () => (loaded ??= loadCatalog());
  return {
    async read(id) {
      return (await catalog()).byId.get(id) ?? null;
    },
    async search(rawQuery, { limit, registries: only }) {
      const query = proposalSearchQuery(rawQuery);
      if (!query) return [];
      const { registries, officialBlocks, byId } = await catalog();
      const within = only ? new Set(only) : null;
      return [
        ...matchCommunityItems(within ? registries.filter(({ namespace }) => within.has(namespace)) : registries, [query], limit),
        ...(!within || within.has(OFFICIAL_REGISTRY) ? matchOfficialIndex(officialBlocks, [query], limit) : []),
      ]
        .sort((a, b) => b.score - a.score)
        .flatMap((hit) => byId.get(`${hit.registry}/${hit.name}`) ?? [])
        .slice(0, limit);
    },
    async indexRead(namespace) {
      return !(await catalog()).unreadIndexes.has(namespace);
    },
  };
}
