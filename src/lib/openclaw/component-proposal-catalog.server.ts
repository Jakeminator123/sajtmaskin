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
  matchCommunityItems,
  matchOfficialIndex,
  toCommunitySearchRegistries,
  type CommunityRegistryDescriptor,
} from "@/lib/shadcn/registry-search";
import { buildAvailablePreviewImageUrl, type RegistryIndexItem } from "@/lib/shadcn/registry-service";
import type { ComponentCatalog, ComponentCatalogItem } from "./component-proposal.server";
import { componentIdSchema } from "./registry-item-id";

/** Registerytan som förslagen läser ur deskriptorn. */
export const PROPOSAL_SURFACE: RegistrySurface = "describe";

interface LoadedCatalog {
  registries: CommunityRegistryDescriptor[];
  officialBlocks: RegistryIndexItem[];
  byId: Map<string, ComponentCatalogItem>;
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
  return { registries: toCommunitySearchRegistries(catalog.items), officialBlocks, byId };
}

export function createComponentCatalog(): ComponentCatalog {
  let loaded: Promise<LoadedCatalog> | null = null;
  const catalog = () => (loaded ??= loadCatalog());
  return {
    async read(id) {
      return (await catalog()).byId.get(id) ?? null;
    },
    async search(query, { limit }) {
      const { registries, officialBlocks, byId } = await catalog();
      return [
        ...matchCommunityItems(registries, [query], limit),
        ...matchOfficialIndex(officialBlocks, [query], limit),
      ]
        .sort((a, b) => b.score - a.score)
        .flatMap((hit) => byId.get(`${hit.registry}/${hit.name}`) ?? [])
        .slice(0, limit);
    },
  };
}
