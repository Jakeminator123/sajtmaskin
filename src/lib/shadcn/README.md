# `src/lib/shadcn` — component registries for builder, search and resolver

**Purpose:** describe every component registry once, read its catalog and item
source, and serve the builder (Föreslå, Bläddra, insert), the Alina and
the build model's UI Recipes from that one description. Active runtime code.

## Registries

| Namespace | Role | Catalog | Source read |
|---|---|---|---|
| `@shadcn` (official, implicit) | Primitive base; `src/components/ui/` is the local copy | Official index (`registry-service.ts`) | `/r/styles/{style}/{name}.json` |
| `@shadcnblocks` | Primary market source (Pro with `SHADCNBLOCKS_API_KEY`) | Full published index; without key only `publicItems` | HTTP, Bearer only to its own hosts |
| `@tailark-oss` | Free market fallback | Committed seed (no verified index yet) | HTTP |
| `@sajtmaskin` | Verified installation | `src/lib/sajtmaskin-registry` | In-process, never public HTTP |

`@magicui` was removed (2026-12-03): it never reached the init path and its
animated items are not section recipes.

## Registry descriptor

`config/community-registries.json` holds one object per registry; it is the
single source for URL template, published index (`index.url` + `format`),
bearer env (`auth.bearerEnv`), `publicItems` (no-key fallback, not a cap),
`source` (`http` | `in-process`), `install` (`verified` | `reference`),
`surfaces` (`browse`, `propose`, `resolver`, `insert`),
`previewImages`, `maxPerGeneration`, the seed `sectionMappings` (per-item
groups) and small per-item `items` overrides (description/material where the
index has none). `components.json` keeps a copy of each URL for the shadcn
CLI/MCP; `registry-descriptors.test.ts` locks the two together.

**Add a registry:** add one descriptor entry (and the same URL to
`components.json`). If it publishes a standard shadcn `registry.json`, set
`index` and it is searched in full; a new index format needs one parser in
`community-registry-index.ts`. No namespace branches elsewhere.

## Modules

| File | Role |
|---|---|
| `registry-descriptors.ts` | Client-safe descriptor reader and helpers: `getRegistryDescriptor`, `registryDescriptorsFor(surface)`, `browsableRegistryNamespaces()`, `isBrowsableRegistry(ns)`, `canHydrateRegistrySource(ns)`, `seedRegistryCatalog`, `buildShadcnAddCommand(registry, name)` (pinned `SHADCN_CLI_VERSION`). |
| `registry-catalog.ts` | Server: `loadRegistryCatalog(surface, loadIndex)` → per-item catalog (index / seed fallback / in-process) with origins. |
| `community-registry-fetch.ts` | Server: the single community item fetcher `readRegistryItemSource(ns, name)` and the host-bound key guard (`buildCommunityRegistryRequest`). |
| `community-registry-index.ts` | Server: cached (2 h) published index per descriptor, strip `files`, search/category/cursor. |
| `community-registry-catalog.ts` | Client-safe browse types and category labels. |
| `community-registry-client.ts` | Browser helpers for the community proxy routes. |
| `registry-search.ts` | Pure ranking for component proposals and the build-model recipes: official index + community items scored per item (name, title, description, section groups and their Swedish/English synonyms). Owns `SMALL_BUSINESS_SECTION_TERMS`, the section groups shared with the build ranker (`SECTION_TERMS` in `src/lib/gen/data/shadcn-composition-recipes.ts`): add a new group there, with its key among its terms, and map its index family in `registry-catalog.ts`. |
| `registry-service.ts` / `registry-cache.ts` / `registry-memory-cache.ts` | Official registry index/items, DB-backed index cache (official only), shared memory cache. |
| `registry-url.ts` | Base URL and style resolution (`new-york-v4` canonical). |
| `registry-utils.ts` | Import rewrites and insert prompt text (`buildShadcnBlockPrompt`, …). |

## Build-model recipes (`src/lib/gen/data/shadcn-ui-recipes.ts`)

One path for init and "lägg till"-follow-ups: section needs (composition, or
derived from capabilities and prompt) → one catalog (local toolkit, official
index, every `resolver` descriptor) → one ranker
(`shortlistCompositionRecipes`, capped per registry by `maxPerGeneration`).
The model gets a description-only shortlist (max 5) and may read source for at
most two of them in ONE `readUiRecipeSource` call. If an index is unreachable,
the same ranker runs over the local catalog (toolkit, seeds, `@sajtmaskin`);
the debug log records each registry's origin. Tests use the committed fixture
indexes by default (`__fixtures__/`), so no test needs the network.

A need is matched to items by section group. When its own words name no group
("Kontakta Lasse"), `deriveCompositionRecipeNeeds` takes the group from the
brief's typed page section with the same heading. For an image-free need the
ranker drops items with known image media, ranks verified asset-free items
first and keeps items with unknown media: most index descriptions state no
media, and the source reader skips image markup for an image-free request.

## API routes

- `api/shadcn/registry/{index,item,refresh}` — official proxy/cache. No public
  `force`/`source` bypass; only the cron refresh (`src/lib/cron-auth.ts`)
  rewrites the DB cache.
- `api/shadcn/community/index` — any browsable descriptor (bot gate, rate limit).
- `api/shadcn/community/item` — source for any descriptor with `insert`
  (logged-in non-guest, per-user rate limit, `private, no-store`).
