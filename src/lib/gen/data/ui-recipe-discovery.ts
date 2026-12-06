import type { DesignComposition } from "@/lib/builder/design-plan";
import { REGISTRY_DESCRIPTORS } from "@/lib/shadcn/registry-descriptors";
import { contentTokens, scoreText, SECTION_SEARCH_TERMS } from "@/lib/shadcn/registry-search";
import { filterRecipesForCustomerExclusions } from "../orchestrate/customer-intent";
import {
  descriptionRespectsRecipeExclusions,
  materialFromDescription,
  type CompositionRecipeItem,
  type RecipeMaterial,
} from "./shadcn-composition-recipes";
import type { ShadcnUiRecipe } from "./shadcn-ui-recipes";

type SectionNeed = NonNullable<DesignComposition["sectionNeeds"]>[number];

const ITEMS_PER_PAGE = 16;
const GROUPS_PER_PAGE = 160;
const naturalOrder = new Intl.Collator("en", { numeric: true });

/** Site section groups (registry seeds and index categories) are listed before other catalog groups. */
const SECTION_GROUPS = new Set([
  ...Object.keys(SECTION_SEARCH_TERMS),
  ...REGISTRY_DESCRIPTORS.flatMap(({ sectionMappings }) => Object.keys(sectionMappings)),
]);

// Words that describe material rather than the visitor's task; the material fields score those.
const MATERIAL_TERMS = /^(?:image|images|bild|photo|photography|portrait|landscape|wide|square|mobile|mobil|section|sektion|long|short|compact|airy|layout|column|kolumn|stack|single|centered|left|right)$/u;

export interface RecipeDiscoveryPolicy {
  hasImages: boolean;
  excludedCapabilities: string[];
}

// Interleave providers so a large catalog cannot occupy every position on the first page.
function orderGroup(members: CompositionRecipeItem[]) {
  const providers = Map.groupBy(members, ({ name }) => name.startsWith("@") ? name.split("/")[0] : "@shadcn");
  const buckets = [...providers.values()];
  for (const bucket of buckets) bucket.sort((a, b) => naturalOrder.compare(a.name, b.name));

  const ordered: CompositionRecipeItem[] = [];
  for (let index = 0; ordered.length < members.length; index++) {
    for (const bucket of buckets) {
      if (bucket[index]) ordered.push(bucket[index]);
    }
  }
  return ordered;
}

function fit<T extends string>(need: T | null | undefined, actual: T | undefined, weight: number): number {
  return need && actual ? (need === actual ? weight : -weight) : 0;
}

/** How well an item serves a planned section: its task words, media, mobile behavior, text space and density. */
function sectionFit(need: SectionNeed) {
  const query = [need.section, need.query, need.visitorTask, need.interaction].filter(Boolean).join(" ");
  const terms = [...new Set(contentTokens(query).filter((token) => !MATERIAL_TERMS.test(token)))];
  return (item: CompositionRecipeItem, material: RecipeMaterial) => {
    const lexical = Math.min(scoreText([item.name, item.title, item.description].filter(Boolean).join(" "), terms), 12);
    const assetFree = material.media === "none" || material.media === "slot";
    const media = need.media === "none" ? (assetFree ? 9 : material.media ? -9 : 0)
      : material.media === "slot" ? 0
      : need.media && material.media === "image" ? 2
      : fit(need.media, material.media, 9);
    return lexical + media + fit(need.mobile, material.mobile, 7) + fit(need.textSpace, material.textSpace, 5) +
      fit(need.density, material.density, 4) + fit(need.material, material.kind, 5);
  };
}

/** Catalog groups are navigable even when the customer used none of their names. */
export function createUiRecipeDirectory(items: CompositionRecipeItem[], policy: RecipeDiscoveryPolicy) {
  const excluded = new Set(policy.excludedCapabilities);
  const groups = new Map<string, CompositionRecipeItem[]>();
  const seen = new Map<string, CompositionRecipeItem>();
  for (const listed of items) {
    const item = { ...listed, material: materialFromDescription(listed) };
    const media = item.material.media;
    if (!policy.hasImages && media && media !== "none" && media !== "slot") continue;
    if (excluded.size > 0) {
      const description = [item.title, item.description].filter(Boolean).join(" ");
      if (!descriptionRespectsRecipeExclusions(description, excluded)) continue;
      if (!filterRecipesForCustomerExclusions([item], excluded).length) continue;
    }
    for (const group of new Set(item.groups?.length ? item.groups : [item.itemType])) {
      const members = groups.get(group);
      if (members) members.push(item);
      else groups.set(group, [item]);
    }
  }

  const directory = [...groups].map(([group, members]) => ({ group, count: members.length }))
    .sort((a, b) => Number(SECTION_GROUPS.has(b.group)) - Number(SECTION_GROUPS.has(a.group)) ||
      naturalOrder.compare(a.group, b.group));

  // The planned section's needs order the group; the provider interleaving breaks ties.
  function orderFor(members: CompositionRecipeItem[], need: SectionNeed | undefined) {
    const ordered = orderGroup(members);
    if (!need) return ordered;
    const score = sectionFit(need);
    return ordered.map((item, index) => ({ item, index, score: score(item, item.material ?? {}) }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map(({ item }) => item);
  }

  function browse(group: string | null, offset: number, need?: SectionNeed) {
    const members = group === null ? undefined : groups.get(group);
    if (!members) {
      const start = group === null ? offset : 0;
      return {
        status: group === null ? "groups" as const : "unknown-group" as const,
        groups: directory.slice(start, start + GROUPS_PER_PAGE),
        nextOffset: start + GROUPS_PER_PAGE < directory.length ? start + GROUPS_PER_PAGE : null,
      };
    }

    const page = orderFor(members, need).slice(offset, offset + ITEMS_PER_PAGE);
    for (const item of page) seen.set(item.name, item);
    return {
      status: "items" as const,
      group,
      total: members.length,
      items: page.map(({ name, title, description, itemType, material }) => ({
        id: name,
        title: title?.slice(0, 160),
        description: description?.slice(0, 360),
        type: itemType,
        ...(material && {
          media: material.media,
          material: material.kind,
          textSpace: material.textSpace,
          density: material.density,
          mobile: material.mobile,
        }),
      })),
      nextOffset: offset + ITEMS_PER_PAGE < members.length ? offset + ITEMS_PER_PAGE : null,
    };
  }

  function inspectedItem(id: string, section: string, avoidImages: boolean): ShadcnUiRecipe | undefined {
    const item = seen.get(id);
    if (!item) return;
    return {
      ...item,
      files: [],
      reason: "Selected by the generator from registry metadata",
      selection: {
        ...item.material,
        section,
        hasImages: policy.hasImages,
        avoidImages: !policy.hasImages || avoidImages,
        ...(item.toolkit && { toolkit: true }),
      },
    };
  }

  return { browse, inspectedItem };
}
