# Component library policy

How scaffolds, UI component libraries, and capability-gated dependencies interact in the generation pipeline.

## Ownership split

| Layer | Owns | Examples |
|---|---|---|
| **Scaffolds** | App structure, routes, base layout, core files | `app/layout.tsx`, `app/page.tsx`, route pages, `globals.css`, `package.json` |
| **shadcn/ui** | On-demand UI widgets via registry | carousel, chart, sheet/drawer, tabs, datatable, sidebar, calendar, toast, command, form fields |
| **Capability-gated deps** | Heavy libraries injected only when prompt signals require them | `framer-motion`, `@react-three/fiber`, `@react-three/drei`, `@react-three/rapier`, `@tanstack/react-table`, `recharts` |

## shadcn/ui as primary component source

shadcn is the default source for UI components that go beyond what scaffolds provide. It is not a replacement for scaffolds but a composable layer on top.

Components like `carousel`, `chart`, `sidebar`, `calendar`, `command`, and `datatable` should be sourced from shadcn registry when the prompt or capabilities indicate they are needed.

`@/components/ui/` imports are already whitelisted in `project-sanity.ts` and do not trigger unresolved-import errors.

`## Your Toolkit` is the prompt-facing summary of that layer. It is built from the registry-synced `SHADCN_COMPONENTS` map, which is synced against components that actually exist locally under `src/components/ui`, so the model sees a grouped summary of the safe local runtime surface rather than a stale manual shortlist.

## Capability-gated dependencies

`capability-inference.ts` detects prompt signals and sets boolean flags. These flags currently drive prompt hints via `buildCapabilityHints()`. The policy for each:

| Capability flag | Library | Gate policy |
|---|---|---|
| `needsMotion` | `framer-motion` (Motion for React) | Install only when prompt clearly requires reveal animations, scroll motion, drag/gesture, or micro-interactions. Not default. |
| `needs3D` | `three` + `@react-three/fiber` + `@react-three/drei` | Strong feature gate for decorative WebGL/Three.js/R3F. Hovering, floating and product-orbit motion stay here without physics. |
| `needsPhysics` | `@react-three/rapier` via `physics-3d` | Only when explicit gravity, bouncing, falling, collisions, rigid bodies or physics simulation are requested. |
| `needsCharts` | `recharts` (via shadcn `ChartContainer`) | Install when chart/graph/analytics signal is present. |
| `needsCarousel` | `embla-carousel-react` (via shadcn `Carousel`) | Install when carousel/slider/gallery signal is present. |
| `needsForms` | `react-hook-form` + `zod` (via shadcn `Form`) | Install when form/booking/contact-form signal is present. |
| `needsDataUI` | `@tanstack/react-table` (via shadcn `Table`) | Install when data table/CRUD/sorting/filtering signal is present. |

### 3D stack enforcement (baseline vs gated)

The React-Three stack (`three`, `@react-three/fiber`, `@react-three/drei`, `@react-three/rapier`) is **not** in the always-installed generated baseline. `applyThreeStackPolicy()` in `src/lib/gen/export/project-scaffold.ts` runs during `mergePackageJsonWithBaseline` and treats the stack as one group: if any member is imported by the generated code it pins every present member to the canonical version from `KNOWN_PACKAGES` (and ensures `three`, the shared peer dependency, is present even when only the React wrappers are imported); if nothing in the stack is imported it strips any members that leaked into the model `package.json` (capability false-positive bloat, e.g. a brief that tagged `visual-3d` on a prompt that never rendered a Canvas). Finalize filters the stack already at the capability-injection point (`withoutUnusedThreeStack()` in `single-pass.ts`), so the merge policy is a backstop rather than an inject-then-strip step. The gated pins are kept in lockstep with the platform by `project-scaffold-baseline-parity.test.ts`.

## Dynamic UI Recipes

The build model chooses its references itself. For init, and for follow-ups that redesign, add a page or capability, or ask for something new in the planner's interpretation (a catalog capability, a named component or library, a replacement with a destination, or a request outside the catalog unless the edit is local layout; the add-verb "lägg till" decides only when no interpretation exists), orchestration sets `uiRecipeDiscovery` (`hasImages` and the customer's exclusions); copy edits, small local-layout edits and a turn carrying a customer-chosen registry block get no catalog tools. The tools live in `src/lib/gen/data/shadcn-composition-recipe-tools.ts`. `browseUiRecipes` pages through ONE catalog (the local shadcn toolkit, the official registry index and every registry descriptor with the `resolver` surface) built by `src/lib/gen/data/ui-recipe-discovery.ts`: site section groups are listed first, a group shows 16 items per page ordered by the named planned section's task, media, mobile behavior, text space and density with the providers interleaved as tiebreak, and items whose metadata or description shows images are hidden from image-free builds (at most four browse calls). `readUiRecipeSource` reads source for at most two seen ids (12 000 characters total); returned code is design reference material. An id the model never saw costs no read, and a second read is allowed only when the first returned nothing readable. Sources it read join the source receipt (`kind: "ui-recipe"`, `authority: "mönster"`) with registry, licence marking and sha256 per file.

Registries are described once in `config/community-registries.json` (read by `src/lib/shadcn/registry-descriptors.ts`): URL, published index, bearer key, no-key `publicItems`, surfaces, install mode, `maxPerGeneration`, seed sections and small per-item overrides. `maxPerGeneration` is not applied: no runtime code reads it, so the catalog path puts no per-registry cap on a build. `@shadcnblocks` is the primary market source and contributes its full published index to the catalog when `SHADCNBLOCKS_API_KEY` is set (only `publicItems` without it); `@tailark-oss` is the free fallback from its seed (`oss.tailark.com/r/radix/{name}.json`); `@sajtmaskin` is the verified installation and is always read in-process. Building the catalog makes no LLM calls; it loads on the first `browseUiRecipes` call of a build, not in orchestration. When an index cannot be read, that registry falls back to its seed and the catalog keeps the toolkit and `@sajtmaskin`; `loadRecipeCatalog` (`src/lib/gen/data/shadcn-ui-recipes.ts`) returns each registry's origin (`index`, `seed` or `in-process`; `@shadcn` `index` or `offline`). Tests run this path by default against committed fixture indexes (`src/lib/gen/data/__fixtures__/`).

**Licence marking and preview-only registries (2026-12-03).** A descriptor may carry `license` (`id`, `status`: `verified` = the LICENSE file was read, `claimed` = the registry says so itself, `unverified`; optional `restriction: "commons-clause"`) and `availability` (`all` or `preview-only`). `validate` refuses to load a registry whose licence is `unverified` or carries Commons Clause unless it is `preview-only`. A preview-only registry is never enumerated (`registryDescriptorsFor`), ranked, proposed or fetched (`readRegistryItemSource`, the community item and index routes) when the deployment is production. The environment comes from `VERCEL_ENV`; a production build without that signal counts as production (fails closed). `@klarhimmel` (licence unverified) and `@weinc` (MIT claimed, not read) are both preview-only. Opening one for production is an owner decision: read the LICENSE, set `status` to `verified` and `availability` to `all` in the same change. Their published indexes (`…/r/registry.json`) and item names come from the 2026-12-03 gap analysis and were not fetched when the descriptors were added; without a readable index the ranker uses the committed seed.

UI Recipes replace the old local `data/shadcn-examples/` cache and the old `## Component References` path. Static component patterns in `config/prompt-core/02-component-contract.md` still serve as always-present baseline; The catalog tools add request-specific depth for blocks/components without giving the codegen LLM live MCP, registries outside the descriptors or arbitrary web access.

### Registry thumbnails

Registry metadata and preview images are separate contracts. The official
`new-york-v4` JSON index is complete enough for discovery, while the legacy
`new-york/{name}-{theme}.png` path only exposes a sparse verified subset.
`registry-service.ts` owns that availability set; it must not synthesize an
image URL for every block. A block without a verified preview renders the
layout/component icon, not a broken-image state. Community/Marknadsblock index
metadata has no thumbnail field and therefore follows the same icon fallback;
image URLs embedded inside downloadable source files are not gallery metadata.

## Libraries evaluated but not default

| Library | Status | Rationale |
|---|---|---|
| **DaisyUI** | Evaluate as optional mode | Adds a parallel styling paradigm (CSS component classes + 35 themes). Not compatible with current `@theme inline` strategy without migration. Good for prototyping or alternative style tracks. |
| **Flowbite** | Inspiration/fallback only | Overlaps heavily with shadcn. Not first choice given existing shadcn/radix/tailwind stack. |
| **`shadcn/registry` program API** | Evaluated 2026-07-22, not adopted | The `./registry` subpath is not isolated from the CLI: it re-exports a shared chunk that statically imports `@babel/core`, `ts-morph`, `execa`, `prompts`, `ora` and icon packages that are not installed — tens of MB of CLI toolchain plus `Module not found` risk inside a serverless route. Registry index/item fetching, style fallback and caching already work over plain HTTP in `src/lib/shadcn/registry-service.ts`, so no `shadcn` runtime dependency is added. Revisit only if shadcn publishes a lighter, CLI-free registry subpath; taking it in would require a runtime `dependency`, a `serverExternalPackages` entry with a verified `next build`, the missing icon peers, and a function bundle-size measurement. |

## Unresolved import severity

Unresolved local imports default to **error** severity in `project-sanity.ts`. During rollout, `SAJTMASKIN_SANITY_ALLOW_UNRESOLVED_IMPORT_WARNINGS=true` downgrades them to warnings. Usage of this fallback is tracked in telemetry (`preflight.unresolvedImportFallbackUsed`) to measure how often it fires before locking to strict permanently.

## Missing package.json

A missing `package.json` is treated as a hard **error** in sanity checks. Without it, dependency readiness cannot be verified and the project cannot be installed or built.
