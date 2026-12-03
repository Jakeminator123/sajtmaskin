/**
 * Network-free catalog sources: the committed fixture indexes. Default under
 * `NODE_ENV=test` (see `shadcn-ui-recipes.ts`) so the default test suite runs
 * the production resolver path without network.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parseCommunityRegistryIndex } from "@/lib/shadcn/community-registry-index";
import type { RegistryIndexItem } from "@/lib/shadcn/registry-service";
import type { RecipeCatalogSources } from "./shadcn-ui-recipes";

const FIXTURES = join(process.cwd(), "src", "lib", "gen", "data", "__fixtures__");

const REGISTRY_INDEX_FIXTURES: Readonly<Record<string, string>> = {
  "@shadcnblocks": "shadcnblocks-registry-index.fixture.json",
};

function readFixture(file: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, file), "utf-8"));
}

export const fixtureRecipeCatalogSources: RecipeCatalogSources = {
  officialIndex: async () =>
    (readFixture("shadcn-registry-index.snapshot.json") as { items: RegistryIndexItem[] }).items,
  registryIndex: async (namespace) => {
    const file = REGISTRY_INDEX_FIXTURES[namespace];
    return file ? parseCommunityRegistryIndex(readFixture(file)) : null;
  },
};
