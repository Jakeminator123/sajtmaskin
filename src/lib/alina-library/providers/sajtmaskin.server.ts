/**
 * Sajtmaskin's own catalogue as two library tools: the registries the app
 * already has switched on (`@shadcnblocks`, `@tailark-oss`, `@sajtmaskin`, on
 * preview also `@klarhimmel` and `@weinc`, plus the official `@shadcn` blocks).
 * That is where the marketing sections live (hero, pricing, FAQ …); the
 * library's official `@shadcn` registry has none.
 *
 * Read-only use of the existing catalogue: `createComponentCatalog` (the same
 * search the builder's `search_components` runs) and `readComponentForAgent`
 * (the same read as `view_component`). Both work without a chat or an owner;
 * a licensed registry's source never leaves the server here either.
 */
import {
  libraryItemId,
  type LibraryItemFacts,
  type LibraryItemRef,
  type LibraryItemSource,
} from "../contract";
import type { LibraryFunctionTool, LibraryToolProvider, LibraryToolResult } from "../tool-provider";
import { createComponentCatalog } from "@/lib/openclaw/component-proposal-catalog.server";
import type { ComponentCatalog, ComponentCatalogItem } from "@/lib/openclaw/component-proposal.server";
import { readComponentForAgent, type AgentComponentRead } from "@/lib/openclaw/component-source.server";
import { REGISTRY_CHOICES } from "@/lib/openclaw/registry-choice";
import { componentIdSchema, componentNamespaceOf } from "@/lib/openclaw/registry-item-id";
import {
  OFFICIAL_REGISTRY,
  getRegistryDescriptor,
  type RegistryLicenseStatus,
} from "@/lib/shadcn/registry-descriptors";

export const SAJTMASKIN_SEARCH_TOOL = "sajtmaskin_search_components";
export const SAJTMASKIN_VIEW_TOOL = "sajtmaskin_view_component";
export const SAJTMASKIN_SEARCH_MAX_HITS = 12;

const LICENSE_STATUS_LABEL: Record<RegistryLicenseStatus, string> = {
  verified: "licensfilen läst",
  claimed: "enligt registret",
  unverified: "inte verifierad",
};

const TOOLS: LibraryFunctionTool[] = [
  {
    type: "function",
    function: {
      name: SAJTMASKIN_SEARCH_TOOL,
      description:
        "Search the registries switched on in Sajtmaskin (marketing sections such as hero, features, pricing, FAQ, " +
        "testimonials, contact, gallery, CTA, navbar and footer, plus the official shadcn blocks and charts). " +
        `Returns up to ${SAJTMASKIN_SEARCH_MAX_HITS} hits with exact id, title, registry, install mode and licence note.`,
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            minLength: 2,
            maxLength: 80,
            description: 'Short English search phrase for the block type, 1–4 words, e.g. "pricing table".',
          },
          section: {
            type: "string",
            maxLength: 40,
            description: 'Optional English section word to rank by, e.g. "hero", "pricing", "faq", "footer".',
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: SAJTMASKIN_VIEW_TOOL,
      description:
        "Read one block from Sajtmaskin's registries by exact id from sajtmaskin_search_components: files with source, " +
        "npm and registry dependencies. A licensed registry shows only its structure.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Exact id, e.g. @tailark-oss/pricing-1." },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
  },
];

function clip(value: string | undefined, max: number): string | undefined {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** True for a namespace from `config/community-registries.json` (any environment). */
export function isCatalogueRegistry(registry: string): boolean {
  return Boolean(getRegistryDescriptor(registry));
}

/**
 * True when the registry's own entry in `config/community-registries.json`
 * marks a licence that is not `verified` (today `@klarhimmel`, `@weinc`).
 * Read from the field, never from names: a registry marked verified later
 * passes by itself, a new unverified one is held out. A registry without the
 * field, our own and the official one pass. The name is compared in lower case,
 * as the library read and the confirmation normalise it (`@KlarHimmel` is
 * `@klarhimmel`).
 */
export function catalogueLicenceUnverified(namespace: string): boolean {
  const license = getRegistryDescriptor(namespace.trim().toLowerCase())?.license;
  return Boolean(license && license.status !== "verified");
}

/** One line about a registry's licence, from its descriptor. */
export function catalogueLicenceNote(namespace: string): string {
  if (namespace === OFFICIAL_REGISTRY) return "MIT (shadcn/ui)";
  const descriptor = getRegistryDescriptor(namespace);
  if (!descriptor) return "Okänt register";
  const parts: string[] = [];
  if (descriptor.source === "in-process") parts.push("Sajtmaskins egna block");
  if (descriptor.license) {
    const id = descriptor.license.id === "unknown" ? "okänd licens" : descriptor.license.id;
    parts.push(`${id} (${LICENSE_STATUS_LABEL[descriptor.license.status]})`);
  } else if (!descriptor.auth && descriptor.source !== "in-process") {
    parts.push("licensen är inte märkt");
  }
  if (descriptor.auth) parts.push("licensierat register: källan stannar på servern");
  if (descriptor.availability === "preview-only") parts.push("bara i förhandsmiljö, inte i produktion");
  return parts.join("; ");
}

function isVerified(id: string): boolean {
  return Object.hasOwn(REGISTRY_CHOICES, id);
}

function searchHit(item: ComponentCatalogItem) {
  const registry = componentNamespaceOf(item.id) ?? item.id.split("/")[0];
  const description = clip(item.description, 240);
  return {
    id: item.id,
    title: clip(item.title, 120) ?? item.id,
    ...(description && { description }),
    ...(item.category && { category: item.category.slice(0, 60) }),
    registry,
    installMode: isVerified(item.id) ? "verified" : "reference",
    licence: catalogueLicenceNote(registry),
  };
}

function missingFacts(reason: string): LibraryItemFacts {
  return {
    exists: false,
    type: null,
    description: null,
    fileCount: 0,
    files: [],
    dependencies: [],
    registryDependencies: [],
    license: null,
    sourceUrl: null,
    compatibility: "unknown",
    compatibilityReasons: [reason],
  };
}

interface CatalogueReadOptions {
  signal?: AbortSignal;
  catalog?: ComponentCatalog;
}

type CatalogueItemRead =
  | { found: false; id: string; missing: string }
  | { found: true; id: string; known: ComponentCatalogItem | null; read: AgentComponentRead };

async function readCatalogueItem(ref: LibraryItemRef, options: CatalogueReadOptions): Promise<CatalogueItemRead> {
  const id = libraryItemId(ref);
  if (!componentIdSchema.safeParse(id).success) {
    return { found: false, id, missing: "Registret är inte påslaget i den här miljön, eller namnet är ogiltigt." };
  }
  const catalog = options.catalog ?? createComponentCatalog();
  const [known, read] = await Promise.all([
    catalog.read(id).catch(() => null),
    readComponentForAgent(id, { signal: options.signal, catalog }).catch(() => null),
  ]);
  if (!read) return { found: false, id, missing: "Finns inte i Sajtmaskins katalog, eller källan gick inte att läsa." };
  return { found: true, id, known, read };
}

function catalogueFacts(
  ref: LibraryItemRef,
  id: string,
  known: ComponentCatalogItem | null,
  read: AgentComponentRead,
): LibraryItemFacts {
  const descriptor = getRegistryDescriptor(ref.registry);
  const verified = isVerified(id);
  return {
    exists: true,
    type: null,
    description: known?.description?.trim() || null,
    fileCount: read.overview.files.length,
    files: read.overview.files.map((file) => file.path),
    dependencies: read.overview.dependencies,
    registryDependencies: read.overview.registryDependencies,
    license: catalogueLicenceNote(ref.registry),
    sourceUrl: descriptor ? descriptor.url.replace("{name}", ref.name) : null,
    compatibility: verified ? "candidate" : "needs-adaptation",
    compatibilityReasons: [
      verified
        ? "Sajtmaskins eget block med exakt installation."
        : "Förlaga ur Sajtmaskins register: byggmotorn bygger om den i sajtens typografi och färger.",
      ...(read.overview.licensed ? ["Licensierat register: källan stannar på servern."] : []),
    ],
  };
}

/** Facts for an item in Sajtmaskin's own catalogue. Never throws. */
export async function readCatalogueItemFacts(
  ref: LibraryItemRef,
  options: CatalogueReadOptions = {},
): Promise<LibraryItemFacts> {
  const item = await readCatalogueItem(ref, options);
  if (!item.found) return missingFacts(item.missing);
  return catalogueFacts(ref, item.id, item.known, item.read);
}

/** Said about a catalogue item's registry dependencies until someone adds their files (`library-facts.server.ts`). */
export const CATALOGUE_DEPENDENCY_NOTE = "Registerberoendena löses av byggmotorn och ingår inte här.";

/** Source of an item in Sajtmaskin's own catalogue. A licensed item has no files. */
export async function readCatalogueItemSource(
  ref: LibraryItemRef,
  options: CatalogueReadOptions = {},
): Promise<LibraryItemSource> {
  const item = await readCatalogueItem(ref, options);
  if (!item.found) {
    return { ref, facts: missingFacts(item.missing), files: [], dependencyFiles: [], npm: [], warnings: [] };
  }
  const facts = catalogueFacts(ref, item.id, item.known, item.read);
  return {
    ref,
    facts,
    files: item.read.files.map((file) => ({ path: file.path, content: file.content, type: null })),
    dependencyFiles: [],
    npm: facts.dependencies,
    warnings: [
      ...(item.read.overview.licensed ? ["Licensierat register: källan visas inte, bara uppbyggnaden."] : []),
      ...(facts.registryDependencies.length ? [CATALOGUE_DEPENDENCY_NOTE] : []),
    ],
  };
}

function error(message: string, summary: string): LibraryToolResult {
  return { ok: false, value: { error: message }, summary };
}

export interface SajtmaskinToolOptions {
  catalog?: ComponentCatalog;
  /**
   * Registries this caller never shows (the customer's preparation passes
   * `catalogueLicenceUnverified`). Absent: every switched-on registry, as before.
   */
  excludeRegistry?: (namespace: string) => boolean;
}

export function createSajtmaskinToolProvider(options: SajtmaskinToolOptions = {}): LibraryToolProvider {
  const catalog = options.catalog ?? createComponentCatalog();
  const exclude = options.excludeRegistry;
  const excluded = (id: string) => Boolean(exclude?.(componentNamespaceOf(id) ?? ""));
  // With an exclusion the search reads more hits, so the ones kept still fill the list.
  const searchLimit = exclude ? SAJTMASKIN_SEARCH_MAX_HITS * 2 : SAJTMASKIN_SEARCH_MAX_HITS;
  return {
    id: "sajtmaskin",
    async tools() {
      return TOOLS;
    },
    async run(name, args, context) {
      if (name === SAJTMASKIN_SEARCH_TOOL) {
        const query = typeof args.query === "string" ? args.query.replace(/\s+/g, " ").trim() : "";
        const section = typeof args.section === "string" ? args.section.replace(/\s+/g, " ").trim().slice(0, 40) : "";
        if (query.length < 2 || query.length > 80) {
          return error("query behöver vara en sökfras på 2–80 tecken.", "Ogiltig sökning");
        }
        const phrases = [...new Set([section ? `${section} ${query}` : query, ...(section ? [query, section] : [])])];
        const found = new Map<string, ComponentCatalogItem>();
        for (const phrase of phrases) {
          if (found.size >= SAJTMASKIN_SEARCH_MAX_HITS) break;
          context.signal.throwIfAborted();
          const hits = await catalog.search(phrase, { limit: searchLimit }).catch(() => []);
          for (const hit of hits) {
            if (!found.has(hit.id) && found.size < SAJTMASKIN_SEARCH_MAX_HITS && !excluded(hit.id)) found.set(hit.id, hit);
          }
        }
        const hits = [...found.values()].map(searchHit);
        const registries = [...new Set(hits.map((hit) => hit.registry))];
        return {
          ok: true,
          value: { query, ...(section && { section }), hits },
          summary: hits.length
            ? `${hits.length} träffar i Sajtmaskins register (${registries.join(", ")})`
            : "Inga träffar i Sajtmaskins register",
        };
      }
      if (name === SAJTMASKIN_VIEW_TOOL) {
        const id = typeof args.id === "string" ? args.id.trim() : "";
        if (!componentIdSchema.safeParse(id).success) {
          return error("Okänt id. Använd ett exakt id ur sajtmaskin_search_components.", `Okänt id ${id.slice(0, 80)}`);
        }
        if (excluded(id)) {
          return error("Registret används inte här: användningsrätten är inte verifierad.", `${id}: registret används inte här`);
        }
        const read = await readComponentForAgent(id, { signal: context.signal, catalog }).catch(() => null);
        if (!read) return error(`Källan för ${id} gick inte att läsa.`, `${id}: gick inte att läsa`);
        const { overview, files } = read;
        return {
          ok: true,
          value: {
            id,
            title: overview.title,
            licensed: overview.licensed,
            licence: catalogueLicenceNote(componentNamespaceOf(id) ?? ""),
            installMode: isVerified(id) ? "verified" : "reference",
            dependencies: overview.dependencies,
            registryDependencies: overview.registryDependencies,
            files: overview.licensed ? overview.files : files,
            ...(overview.licensed && {
              note: "Licensierat register: källan visas inte. Skriv aldrig ut den för kunden; beskriv bara uppbyggnaden.",
            }),
          },
          summary: `${id}: ${overview.files.length} filer${overview.licensed ? " (licensierat, bara uppbyggnad)" : ""}`,
        };
      }
      return error(`Okänt verktyg: ${name}`, `Okänt verktyg ${name}`);
    },
  };
}
