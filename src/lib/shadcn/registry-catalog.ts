/**
 * Registry catalog — one item list per surface, built from the descriptors
 * ========================================================================
 *
 * - Index registries (`@shadcnblocks`): the full published index (cached by
 *   `community-registry-index.ts`). With the descriptor's key every block is
 *   eligible; without it only `publicItems`. If the index cannot be read, the
 *   seed plus `publicItems` (filtered the same way) is the local fallback.
 * - Seed registries (`@tailark-oss`): the committed seed.
 * - In-process registries (`@sajtmaskin`): `src/lib/sajtmaskin-registry`,
 *   never over public HTTP.
 *
 * Per-item groups come from the index category and the seed section keys;
 * small overrides from the descriptor's `items` table win where present.
 */

import { buildRegistryIndex } from "@/lib/sajtmaskin-registry/registry";
import { hasRegistryKey } from "@/lib/shadcn/community-registry-fetch";
import type { CommunityIndexItem } from "@/lib/shadcn/community-registry-catalog";
import {
  registryDescriptorsFor,
  seedRegistryCatalog,
  seededGroupsFor,
  type RegistryCatalogItem,
  type RegistryDescriptor,
  type RegistrySurface,
} from "@/lib/shadcn/registry-descriptors";

/**
 * Index categories (`categoryFromCommunityName`) → section groups of the
 * rankers. A hyphenated item family (`cookie-banner3`) is looked up by its
 * whole base name first: its letter prefix alone (`cookie`, `book`,
 * `shopping`) says too little.
 */
const CATEGORY_TO_SECTION: Readonly<Record<string, string>> = {
  feature: "features",
  testimonial: "testimonials",
  logos: "logo-cloud",
  logo: "logo-cloud",
  integration: "integrations",
  // Services and reviews are the same sections as features and testimonials.
  service: "features",
  services: "features",
  review: "testimonials",
  reviews: "testimonials",
  "cookie-banner": "cookie-banner",
  "shopping-cart": "cart",
  "book-a-call": "book-a-call",
  product: "products",
};

function sectionGroupFor(name: string, category: string): string {
  const family = name.replace(/-?\d+$/u, "");
  return CATEGORY_TO_SECTION[family] ?? CATEGORY_TO_SECTION[category] ?? category;
}

const ITEM_NAME = /^[a-z0-9][a-z0-9-]*$/u;

export type RegistryIndexLoader = (namespace: string) => Promise<CommunityIndexItem[] | null>;

export type RegistryCatalogOrigin = "index" | "seed" | "in-process";

export interface RegistryCatalog {
  items: RegistryCatalogItem[];
  /** How each registry was read; `seed` for an index registry = local fallback. */
  origins: Record<string, RegistryCatalogOrigin>;
  /**
   * Registries with a published index that could not be read (offline,
   * timeout, empty): their items are the local fallback, so a name missing
   * from them is not the registry's answer.
   */
  unreadIndexes: string[];
}

function withOverride(descriptor: RegistryDescriptor, item: RegistryCatalogItem): RegistryCatalogItem {
  const override = descriptor.items?.[item.name];
  if (!override) return item;
  return {
    ...item,
    ...(override.title ? { title: override.title } : {}),
    ...(override.description ? { description: override.description } : {}),
    ...(override.material ? { material: { ...item.material, ...override.material } } : {}),
  };
}

function eligibility(descriptor: RegistryDescriptor): (name: string) => boolean {
  if (!descriptor.auth || hasRegistryKey(descriptor)) return () => true;
  const open = new Set(descriptor.publicItems ?? []);
  return (name) => open.has(name);
}

function fromIndex(descriptor: RegistryDescriptor, index: CommunityIndexItem[]): RegistryCatalogItem[] {
  const eligible = eligibility(descriptor);
  return index.flatMap((entry) => {
    if (entry.type !== "registry:block" || !ITEM_NAME.test(entry.name) || !eligible(entry.name)) return [];
    const category = sectionGroupFor(entry.name, entry.category);
    const groups = [...new Set([category, ...seededGroupsFor(descriptor, entry.name)])];
    return [withOverride(descriptor, {
      registry: descriptor.namespace,
      name: entry.name,
      title: entry.title,
      ...(entry.description ? { description: entry.description } : {}),
      groups,
    })];
  });
}

function fromSeed(descriptor: RegistryDescriptor): RegistryCatalogItem[] {
  const eligible = eligibility(descriptor);
  const seeded = seedRegistryCatalog(descriptor);
  const seededNames = new Set(seeded.map(({ name }) => name));
  const open = (descriptor.publicItems ?? []).filter((name) => !seededNames.has(name)).map((name) =>
    withOverride(descriptor, { registry: descriptor.namespace, name, groups: [] }));
  return [...seeded, ...open].filter(({ name }) => eligible(name));
}

function fromProcess(descriptor: RegistryDescriptor): RegistryCatalogItem[] {
  return buildRegistryIndex().items.map((item) => withOverride(descriptor, {
    registry: descriptor.namespace,
    name: item.name,
    ...(item.title ? { title: item.title } : {}),
    ...(item.description ? { description: item.description } : {}),
    groups: seededGroupsFor(descriptor, item.name),
  }));
}

/**
 * Build the catalog of every registry that serves `surface`. `loadIndex`
 * returns `null` when a published index is unavailable (offline, timeout);
 * that registry then falls back to its seed. Never throws.
 */
export async function loadRegistryCatalog(
  surface: RegistrySurface,
  loadIndex: RegistryIndexLoader,
): Promise<RegistryCatalog> {
  const descriptors = registryDescriptorsFor(surface);
  const indexes = await Promise.all(descriptors.map((descriptor) =>
    descriptor.index && descriptor.source === "http"
      ? loadIndex(descriptor.namespace).catch(() => null)
      : Promise.resolve(null)));
  const items: RegistryCatalogItem[] = [];
  const origins: Record<string, RegistryCatalogOrigin> = {};
  const unreadIndexes: string[] = [];
  descriptors.forEach((descriptor, position) => {
    const index = indexes[position];
    if (descriptor.source === "in-process") {
      items.push(...fromProcess(descriptor));
      origins[descriptor.namespace] = "in-process";
    } else if (index?.length) {
      items.push(...fromIndex(descriptor, index));
      origins[descriptor.namespace] = "index";
    } else {
      items.push(...fromSeed(descriptor));
      origins[descriptor.namespace] = "seed";
      if (descriptor.index && descriptor.source === "http") unreadIndexes.push(descriptor.namespace);
    }
  });
  return { items, origins, unreadIndexes };
}
