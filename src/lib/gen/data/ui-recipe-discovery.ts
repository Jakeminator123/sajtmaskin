import { filterRecipesForCustomerExclusions } from "../orchestrate/customer-intent";
import { descriptionRespectsRecipeExclusions, type CompositionRecipeItem } from "./shadcn-composition-recipes";
import type { ShadcnUiRecipe } from "./shadcn-ui-recipes";

const ITEMS_PER_PAGE = 16;
const GROUPS_PER_PAGE = 160;
const naturalOrder = new Intl.Collator("en", { numeric: true });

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

/** Catalog groups are navigable even when the customer used none of their names. */
export function createUiRecipeDirectory(items: CompositionRecipeItem[], policy: RecipeDiscoveryPolicy) {
  const excluded = new Set(policy.excludedCapabilities);
  const groups = new Map<string, CompositionRecipeItem[]>();
  const seen = new Map<string, CompositionRecipeItem>();
  for (const item of items) {
    const media = item.material?.media;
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
    .sort((a, b) => naturalOrder.compare(a.group, b.group));

  function browse(group: string | null, offset: number) {
    const members = group === null ? undefined : groups.get(group);
    if (!members) {
      const start = group === null ? offset : 0;
      return {
        status: group === null ? "groups" as const : "unknown-group" as const,
        groups: directory.slice(start, start + GROUPS_PER_PAGE),
        nextOffset: start + GROUPS_PER_PAGE < directory.length ? start + GROUPS_PER_PAGE : null,
      };
    }

    const page = orderGroup(members).slice(offset, offset + ITEMS_PER_PAGE);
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
