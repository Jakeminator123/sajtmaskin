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

**shadcn's registry directory** (`https://ui.shadcn.com/r/registries.json`,
about 650 namespaces) is not a registry here. `registry-directory.ts` reads it
from that one fixed address for Alina's `search_registries`: name,
description, item count and health, with item templates and homepages dropped
on parse. A directory registry becomes usable only by adding a descriptor
below; that is the deliberate choice of third-party code.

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
| `registry-search.ts` | Text search for explicit catalog and component proposal queries. |
| `registry-directory.ts` | Server: shadcn's registry directory from its fixed address (6 h cache), parse without URLs, search by name and description. |
| `registry-service.ts` / `registry-cache.ts` / `registry-memory-cache.ts` | Official registry index/items, DB-backed index cache (official only), shared memory cache. |
| `registry-url.ts` | Base URL and style resolution (`new-york-v4` canonical). |
| `registry-utils.ts` | Import rewrites and insert prompt text (`buildShadcnBlockPrompt`, …). |

## Build-model recipes (`src/lib/gen/data/shadcn-ui-recipes.ts`)

The generator can browse the local toolkit, official index and every enabled
resolver registry by catalog group. It sees item IDs, descriptions and declared
media in pages, compares them against the section's visitor task, and can write
its own section. The catalog loads on demand. When an upstream index fails,
local seeds and the in-process registry remain available. Registry permissions
apply to both browsing and reading source.

The generator may fetch up to two seen IDs in one source call. Source results
distinguish complete, partial and unavailable references. The normal builder
then composes the section and saves the result. Inspect the saved version to
verify what a customer actually received.

## API routes

- `api/shadcn/registry/{index,item,refresh}` — official proxy/cache. No public
  `force`/`source` bypass; only the cron refresh (`src/lib/cron-auth.ts`)
  rewrites the DB cache.
- `api/shadcn/community/index` — any browsable descriptor (bot gate, rate limit).
- `api/shadcn/community/item` — source for any descriptor with `insert`
  (logged-in non-guest, per-user rate limit, `private, no-store`).
