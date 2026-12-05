/**
 * Registry descriptors — the single description of every component registry
 * ==========================================================================
 *
 * One object per registry, read from `config/community-registries.json`. The
 * resolver, the search, the item/index proxy routes, the builder catalog and
 * the customer search all read this module instead of branching on namespace
 * strings. Adding a registry = one entry in the JSON file (plus an index
 * format adapter in `community-registry-index.ts` if it publishes a new kind
 * of index).
 *
 * Client-safe: no fetch, no secrets, no Node imports. Server code reads the
 * bearer key itself (`community-registry-fetch.ts`) and only for the hosts of
 * the descriptor that declares it. The one env read here is the deployment
 * environment for the `preview-only` gate (`currentRegistryEnvironment`).
 *
 * Licence gate: a registry whose licence is unverified, or carries Commons
 * Clause, must be `availability: "preview-only"` (enforced by `validate`).
 * Such a registry is never enumerated, searched or fetched in production; the
 * enforcing checks are server-side (`readRegistryItemSource`, the item/index
 * routes and every `registryDescriptorsFor` caller).
 *
 * `components.json` keeps a copy of each `url` because the shadcn CLI and the
 * shadcn MCP read it; `registry-descriptors.test.ts` locks the two together.
 */

import rawDescriptors from "../../../config/community-registries.json";

/** Built-in official registry namespace. Never declared in components.json. */
export const OFFICIAL_REGISTRY = "@shadcn";

/** Maximum item-name length accepted by the registry item route and proposal IDs. */
export const MAX_REGISTRY_ITEM_NAME_CHARS = 200;

/** shadcn CLI version used in add commands and the pinned dev MCP wrapper. */
export const SHADCN_CLI_VERSION = "4.23.1";

/**
 * Where a registry may appear:
 * - `browse`: paginated index in the builder's Bläddra tab.
 * - `propose`: komponentförslag (Sajtagentens `propose_components` och plusknappens Föreslå).
 * - `resolver`: build-model recipe catalog.
 * - `insert`: the builder may hydrate source through the item proxy.
 */
export type RegistrySurface = "browse" | "propose" | "resolver" | "insert";

/** `verified` = deterministic installation exists; `reference` = source is design reference. */
export type RegistryInstallMode = "verified" | "reference";

export type RegistryMaterialOverride = {
  media?: "none" | "slot" | "image" | "portrait" | "landscape" | "square";
  textSpace?: "short" | "long";
  density?: "airy" | "compact";
  mobile?: "single-column" | "stack" | "horizontal-scroll";
};

export type RegistryItemOverride = {
  title?: string;
  description?: string;
  material?: RegistryMaterialOverride;
};

/**
 * How sure we are of a registry's licence:
 * - `verified`: the LICENSE file in the registry's own repository was read.
 * - `claimed`: stated by the registry itself (description/homepage), not read.
 * - `unverified`: nothing but "free" to go on.
 */
export type RegistryLicenseStatus = "verified" | "claimed" | "unverified";

export interface RegistryLicense {
  /** SPDX id when known (`MIT`), otherwise `unknown`. */
  id: string;
  status: RegistryLicenseStatus;
  /** A restriction on top of the base licence. Commons Clause forbids selling the software itself. */
  restriction?: "commons-clause";
  /** Where the claim comes from and when it was checked. */
  note?: string;
}

/** `preview-only`: usable in preview deployments and local development, never in production. */
export type RegistryAvailability = "all" | "preview-only";

/** Deployment the app is running in, as far as the licence gate is concerned. */
export type RegistryEnvironment = "production" | "preview" | "development";

export interface RegistryDescriptor {
  namespace: string;
  label: string;
  description: string;
  /** Licence marking. Absent on the registries that predate the marking (2026-12-03). */
  license?: RegistryLicense;
  /** Absent = `all`. */
  availability?: RegistryAvailability;
  /** Public item URL template with a mandatory `{name}` placeholder. */
  url: string;
  /** Published index. Absent → the seeded `sectionMappings` are the catalog. */
  index?: { url: string; format: "shadcn-registry" };
  /** Bearer key, sent only to the hosts of `url` and `index.url`. */
  auth?: { bearerEnv: string };
  /** Items readable without the key. Without a key only these are eligible. */
  publicItems?: readonly string[];
  /** `in-process`: read from `src/lib/sajtmaskin-registry`, never over HTTP. */
  source: "http" | "in-process";
  install: RegistryInstallMode;
  surfaces: readonly RegistrySurface[];
  previewImages: boolean;
  /** Most recipes one generation may take from this registry. */
  maxPerGeneration: number;
  /** Seed: section key → known item names. Section keys are per-item groups. */
  sectionMappings: Readonly<Record<string, readonly string[]>>;
  /** Small per-item overrides where the index has no usable metadata. */
  items?: Readonly<Record<string, RegistryItemOverride>>;
}

const SURFACES = new Set<RegistrySurface>(["browse", "propose", "resolver", "insert"]);
const LICENSE_STATUSES = new Set<RegistryLicenseStatus>(["verified", "claimed", "unverified"]);

/** Licences that may not reach production without an owner decision. */
export function requiresPreviewOnly(license: RegistryLicense | undefined): boolean {
  return Boolean(license && (license.status === "unverified" || license.restriction === "commons-clause"));
}

/**
 * Classify the deployment. Fails closed: a production build with no Vercel
 * signal counts as production, so a self-hosted `next start` cannot open a
 * preview-only registry by accident.
 */
export function classifyRegistryEnvironment(
  vercelEnv: string | undefined,
  nodeEnv: string | undefined,
): RegistryEnvironment {
  const vercel = vercelEnv?.trim().toLowerCase();
  if (vercel === "production" || vercel === "preview" || vercel === "development") return vercel;
  return nodeEnv === "production" ? "production" : "development";
}

/**
 * Literal `process.env.X` reads on purpose: the bundler inlines those in the
 * browser, where `VERCEL_ENV` is absent and `NODE_ENV` is `production` — so
 * the browser also fails closed unless `NEXT_PUBLIC_VERCEL_ENV` says preview.
 */
export function currentRegistryEnvironment(): RegistryEnvironment {
  return classifyRegistryEnvironment(
    process.env.VERCEL_ENV ?? process.env.NEXT_PUBLIC_VERCEL_ENV,
    process.env.NODE_ENV,
  );
}

export function isRegistryAvailable(
  descriptor: RegistryDescriptor,
  environment: RegistryEnvironment = currentRegistryEnvironment(),
): boolean {
  return descriptor.availability !== "preview-only" || environment !== "production";
}

function validate(entries: unknown): RegistryDescriptor[] {
  if (!Array.isArray(entries)) throw new Error("community-registries.json must be an array");
  const seen = new Set<string>();
  return entries.map((entry: RegistryDescriptor) => {
    if (!/^@[a-z0-9-]+$/u.test(entry.namespace) || seen.has(entry.namespace)) {
      throw new Error(`Invalid or duplicate registry namespace: ${entry.namespace}`);
    }
    seen.add(entry.namespace);
    if (!entry.url.startsWith("https://") || !entry.url.includes("{name}")) {
      throw new Error(`Registry ${entry.namespace} needs an https URL with {name}`);
    }
    if (entry.index && !entry.index.url.startsWith("https://")) {
      throw new Error(`Registry ${entry.namespace} index must be https`);
    }
    if (!entry.surfaces.every((surface) => SURFACES.has(surface))) {
      throw new Error(`Registry ${entry.namespace} declares an unknown surface`);
    }
    if (entry.availability && entry.availability !== "all" && entry.availability !== "preview-only") {
      throw new Error(`Registry ${entry.namespace} declares an unknown availability`);
    }
    if (entry.license && !LICENSE_STATUSES.has(entry.license.status)) {
      throw new Error(`Registry ${entry.namespace} declares an unknown license status`);
    }
    if (requiresPreviewOnly(entry.license) && entry.availability !== "preview-only") {
      throw new Error(
        `Registry ${entry.namespace} has an unverified or Commons Clause licence and must be preview-only`,
      );
    }
    return entry;
  });
}

export const REGISTRY_DESCRIPTORS: readonly RegistryDescriptor[] = validate(rawDescriptors);

/**
 * Structural lookup: the descriptor as declared, regardless of environment.
 * Anything that enumerates, searches or fetches must use
 * `getAvailableRegistryDescriptor` / `registryDescriptorsFor` instead.
 */
export function getRegistryDescriptor(namespace: string): RegistryDescriptor | undefined {
  return REGISTRY_DESCRIPTORS.find((descriptor) => descriptor.namespace === namespace);
}

/** The descriptor, or `undefined` when it is preview-only and this is production. */
export function getAvailableRegistryDescriptor(
  namespace: string,
  environment: RegistryEnvironment = currentRegistryEnvironment(),
): RegistryDescriptor | undefined {
  const descriptor = getRegistryDescriptor(namespace);
  return descriptor && isRegistryAvailable(descriptor, environment) ? descriptor : undefined;
}

/** Registries serving `surface` in this environment (preview-only ones drop out in production). */
export function registryDescriptorsFor(
  surface: RegistrySurface,
  environment: RegistryEnvironment = currentRegistryEnvironment(),
): RegistryDescriptor[] {
  return REGISTRY_DESCRIPTORS.filter((descriptor) =>
    descriptor.surfaces.includes(surface) && isRegistryAvailable(descriptor, environment));
}

/** Namespaces the builder can page through in Bläddra (needs a published index). */
export function browsableRegistryNamespaces(): string[] {
  return registryDescriptorsFor("browse")
    .filter((descriptor) => descriptor.index)
    .map((descriptor) => descriptor.namespace);
}

export function isBrowsableRegistry(namespace: string): boolean {
  return browsableRegistryNamespaces().includes(namespace);
}

/**
 * Can the builder hydrate full source for an item of this registry on insert?
 * The official registry goes through `/api/shadcn/registry/item`; every other
 * registry goes through `/api/shadcn/community/item`.
 */
export function canHydrateRegistrySource(namespace: string): boolean {
  return namespace === OFFICIAL_REGISTRY || Boolean(getRegistryDescriptor(namespace)?.surfaces.includes("insert"));
}

/** Item names seeded for a registry (all section keys flattened, de-duplicated). */
export function seededItemNames(descriptor: RegistryDescriptor): string[] {
  return [...new Set(Object.values(descriptor.sectionMappings).flat())];
}

/** Section keys that list this item in the seed. */
export function seededGroupsFor(descriptor: RegistryDescriptor, name: string): string[] {
  return Object.entries(descriptor.sectionMappings).flatMap(([group, names]) =>
    names.includes(name) ? [group] : []);
}

/** One searchable/rankable item of a descriptor registry. */
export interface RegistryCatalogItem {
  registry: string;
  name: string;
  title?: string;
  description?: string;
  /** Section groups (seed section keys and/or the index category). */
  groups: string[];
  material?: RegistryMaterialOverride;
}

/** Catalog from the committed seed: per-item groups plus overrides. Pure. */
export function seedRegistryCatalog(descriptor: RegistryDescriptor): RegistryCatalogItem[] {
  return seededItemNames(descriptor).map((name) => {
    const override = descriptor.items?.[name];
    return {
      registry: descriptor.namespace,
      name,
      ...(override?.title ? { title: override.title } : {}),
      ...(override?.description ? { description: override.description } : {}),
      groups: seededGroupsFor(descriptor, name),
      ...(override?.material ? { material: override.material } : {}),
    };
  });
}

export function buildRegistryItemUrl(descriptor: RegistryDescriptor, name: string): string {
  return descriptor.url.replace("{name}", encodeURIComponent(name));
}

/** `npx shadcn@<pinned> add …`; the official registry is unqualified. */
export function buildShadcnAddCommand(registry: string, name: string): string {
  const target = registry === OFFICIAL_REGISTRY ? name : `${registry}/${name}`;
  return `npx shadcn@${SHADCN_CLI_VERSION} add ${target}`;
}
