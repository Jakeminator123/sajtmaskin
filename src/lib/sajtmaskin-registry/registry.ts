import fs from "node:fs";
import path from "node:path";
import type {
  ShadcnRegistryFile,
  ShadcnRegistryItem,
} from "@/lib/shadcn/registry-types";

/**
 * @sajtmaskin — internal shadcn-compatible registry (Fas 6 proof).
 *
 * Serves curated, proven blocks from the scaffold library as shadcn
 * registry items so the shadcn CLI/MCP and the insert lane can consume them
 * via `@sajtmaskin/<name>` (see `components.json` `registries`).
 *
 * Source of truth is this module (item metadata) plus the real, typechecked
 * TSX files under `src/lib/sajtmaskin-registry/blocks/` (read at request
 * time, same fs pattern as `loadScaffoldFiles`). Served by
 * `src/app/r/[name]/route.ts` as `/r/registry.json` + `/r/{name}.json`.
 *
 * Every item must be self-contained: all imports are covered by
 * `dependencies`/`registryDependencies` or included in the item's files.
 */

const SAJTMASKIN_REGISTRY_NAME = "sajtmaskin";
const SAJTMASKIN_REGISTRY_HOMEPAGE = "https://sajtmaskin.vercel.app";

const REGISTRY_SCHEMA_URL = "https://ui.shadcn.com/schema/registry.json";
const REGISTRY_ITEM_SCHEMA_URL = "https://ui.shadcn.com/schema/registry-item.json";

const REGISTRY_ROOT = path.join(process.cwd(), "src", "lib", "sajtmaskin-registry");

interface RegistryItemDefinition {
  name: string;
  type: "registry:block";
  title: string;
  description: string;
  dependencies?: string[];
  registryDependencies: string[];
  /** `path` is registry-root-relative and doubles as the repo path under REGISTRY_ROOT. */
  files: Array<{ path: string; type: "registry:component" | "registry:file"; target: string }>;
}

/**
 * Curated items. Keep each entry's `registryDependencies` in sync with the
 * `@/components/ui/*` imports of its files — the schema test asserts the
 * files exist and the route test asserts the served payload, but the import
 * coverage is reviewed manually per item (small, curated set by design).
 */
const ITEM_DEFINITIONS: RegistryItemDefinition[] = [
  {
    name: "saas-hero",
    type: "registry:block",
    title: "SaaS Hero",
    description:
      "Hero section with customer headline, optional CTA links, highlights and a dashboard-shaped product preview. Stacks content before the preview on mobile.",
    dependencies: ["lucide-react"],
    registryDependencies: ["badge", "button", "card"],
    files: [
      {
        path: "blocks/saas-hero.tsx",
        type: "registry:component",
        target: "components/blocks/saas-hero.tsx",
      },
    ],
  },
  {
    name: "pricing-section",
    type: "registry:block",
    title: "Pricing Section",
    description:
      "Pricing section with customer plans, prices, feature lists and optional CTA links. Cards stack on mobile and can highlight a featured plan.",
    dependencies: ["lucide-react"],
    registryDependencies: ["badge", "button", "card"],
    files: [
      {
        path: "blocks/pricing-section.tsx",
        type: "registry:component",
        target: "components/blocks/pricing-section.tsx",
      },
    ],
  },
  {
    name: "faq-accordion",
    type: "registry:block",
    title: "FAQ Accordion",
    description:
      "Two-column FAQ section with a keyboard-operable accordion inside a soft card. Customer questions appear below the heading on mobile.",
    registryDependencies: ["accordion", "badge", "card"],
    files: [
      {
        path: "blocks/faq-accordion.tsx",
        type: "registry:component",
        target: "components/blocks/faq-accordion.tsx",
      },
    ],
  },
  {
    name: "restaurant-menu-list",
    type: "registry:block",
    title: "Restaurangmeny som lista",
    description: "Grupperad restaurangmeny med synliga rätter och priser. Visar hela menyn i en kolumn på mobil och två på dator. Restaurant food menu with a compact, printable list.",
    registryDependencies: [],
    files: [{
      path: "blocks/restaurant-menu-list.tsx",
      type: "registry:component",
      target: "components/blocks/restaurant-menu-list.tsx",
    }],
  },
  {
    name: "restaurant-menu-tabs",
    type: "registry:block",
    title: "Restaurangmeny med flikar",
    description: "Restaurangmeny med tangentbordsstyrda flikar och kort för rätter. Flikarna radbryts på mobil. Restaurant food menu with category tabs for a longer menu.",
    dependencies: ["radix-ui"],
    registryDependencies: [],
    files: [
      {
        path: "blocks/restaurant-menu-tabs.tsx",
        type: "registry:component",
        target: "components/blocks/restaurant-menu-tabs.tsx",
      },
      {
        path: "blocks/restaurant-menu-dish.tsx",
        type: "registry:component",
        target: "components/blocks/restaurant-menu-dish.tsx",
      },
      {
        path: "blocks/restaurant-menu-tabs.module.css",
        type: "registry:file",
        target: "components/blocks/restaurant-menu-tabs.module.css",
      },
    ],
  },
];

export function listRegistryItemNames(): string[] {
  return ITEM_DEFINITIONS.map((item) => item.name);
}

function toItem(definition: RegistryItemDefinition, options: { withContent: boolean }): ShadcnRegistryItem {
  const files: ShadcnRegistryFile[] = definition.files.map((file) => ({
    path: file.path,
    type: file.type,
    target: file.target,
    ...(options.withContent
      ? { content: fs.readFileSync(path.join(REGISTRY_ROOT, file.path), "utf-8") }
      : {}),
  }));
  return {
    name: definition.name,
    type: definition.type,
    title: definition.title,
    description: definition.description,
    ...(definition.dependencies ? { dependencies: definition.dependencies } : {}),
    registryDependencies: definition.registryDependencies,
    files,
  };
}

/** `/r/registry.json` payload — the index required by the shadcn CLI/MCP. */
export function buildRegistryIndex() {
  return {
    $schema: REGISTRY_SCHEMA_URL,
    name: SAJTMASKIN_REGISTRY_NAME,
    homepage: SAJTMASKIN_REGISTRY_HOMEPAGE,
    items: ITEM_DEFINITIONS.map((definition) => toItem(definition, { withContent: false })),
  };
}

/** `/r/{name}.json` payload with inlined file content, or null when unknown. */
export function buildRegistryItem(name: string): (ShadcnRegistryItem & { $schema: string }) | null {
  const definition = ITEM_DEFINITIONS.find((item) => item.name === name);
  if (!definition) return null;
  return {
    $schema: REGISTRY_ITEM_SCHEMA_URL,
    ...toItem(definition, { withContent: true }),
  };
}
