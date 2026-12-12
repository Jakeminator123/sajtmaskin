# Städning: död kod och överlappande LLM-vägar

Status: active (en PR, branch `cleanup/dodkod-llm-overlapp-2026-12-03`)
Ägare: Jakob. Utfört av agent 2026-12-03 från `preview` `170776c57`.

## Syfte

Ta bort död kod och slå ihop LLM-vägar och hjälpfunktioner som fanns på
flera ställen, utan att ändra beteende, modell-ID:n eller effort. Modell och
effort ägs av
[`config/ai_models/manifest.json`](../../../../config/ai_models/manifest.json).

## Metod

1. Baslinje: `npx knip --reporter json` (knip 5.88.1, `knip.json`).
2. Varje kandidat verifierades med `rg` mot kod, strängar, JSON/config,
   Python/backoffice, `package.json`-skript och dynamiska `import()`.
   Exportrensningen gjordes med ett TypeScript-AST-skript. En deklaration togs
   bara bort när den saknade referens i sin egen fil och ingen annan kodfil
   (ts/js/py/json) nämnde både symbolen och modulens sökväg. Det fångar
   `typeof import()`, dynamisk import och `vi.mock` som knip missar (t.ex.
   `bus.__resetForTests()` i `event-bus.test.ts`).
3. Dubbletter hittades genom att jämföra normaliserade funktionskroppar. En
   kopia ersattes bara när den var identisk med den kvarvarande (bortsett från
   blanktecken och funktionsnamn).
4. Varje steg verifierades med `npm run typecheck`, `eslint --max-warnings=0`
   på ändrade filer, `vitest related` för ändrade filer och de riktade
   kontrollerna som steget berör.

## Resultat

Hela PR:en: 164 filer, +589 / −2 641 rader (`git diff --shortstat
preview...HEAD` från `170776c57`), varav −761 i `package-lock.json`.

| Område | Ändring | Filer | +/− |
| --- | --- | --- | --- |
| LLM: modellfabrik | `createDirectModel` och `getOpenAIModel` delar `createProviderLanguageModel` | 2 | +30 / −35 |
| LLM: rå OpenAI-klient | fyra routes egna `getDirectApiKey`/`ClientConfig` → `createOpenAIClient`; kopian av `extractFirstJsonObject` borta | 5 | +46 / −122 |
| LLM: nyckel och embedding | `getOpenAIApiKey` i fyra filer; `template-search` läser embeddingmodellen från indexets ägare | 5 | +15 / −18 |
| LLM: wizard | `competitors` + `enrich` → `runWizardJsonCall` | 3 | +122 / −122 |
| Döda exporter, omgång 1 | 64 deklarationer, 137 barrel-reexporter, 28 importbindningar | 82 | +13 / −562 |
| Döda exporter, omgång 2 | 9 deklarationer som bara barrels höll vid liv | 9 | +2 / −91 |
| Beroenden | `@modelcontextprotocol/sdk`, `@radix-ui/react-use-controllable-state` | 2 | +23 / −763 |
| Dubbletter | 15 editorers `isPageFile`/`replaceRanges`, mönsterläsare, låsfel, OAuth-headers, cachesegment, kommentar-/strängblankning, sökvägsnormalisering, `uniquePreservingOrder`, SEO-sidornas `CtaButton`/`RelatedLink` (inkl. källtexttestet) | 47 | +154 / −891 |
| Builder | död `handleClearPreview` (`SM-161`) | 3 | +1 / −7 |
| Docs och kontrakt | README, beslutsrad, `TEMP`-loggen borttagen, modelldocs, manifestets `codeEntry`, backoffice-test | 10 | +148 / −30 |

Knip före → efter: exporter 496 → 390, typer 965 → 863, beroenden 17 → 15,
filer 0 → 0. De kvarvarande posterna beskrivs under "Medvetet lämnat".

## Sammanslagna LLM-vägar

| Steg | Före | Efter (enda vägen) | Beteende |
| --- | --- | --- | --- |
| AI SDK LanguageModel | `getOpenAIModel` i [`gen/models.ts`](../../../../src/lib/gen/models.ts) och `createDirectModel` i [`builder/direct-model.ts`](../../../../src/lib/builder/direct-model.ts) använde samma nyckelläsning, Anthropic-normalisering och Responses-pin. | `createDirectModel` tolkar `provider/model` och anropar `createProviderLanguageModel(provider, modelId)` i `gen/models.ts`. | Prefixen `anthropic/` och `anthropic-direct/` väljer Anthropic. Rättningen av direktprefixet täcks av [modelltestet](../../../../src/lib/gen/models.payload.test.ts). Felmeddelandet för saknad nyckel har samma text i båda vägarna. |
| Rå OpenAI SDK-klient | Egna `getDirectApiKey` + `ClientConfig` i `inspector-ai-match`, `projects/[id]/analyze`, `text/analyze`; två `await import("openai")` i `analyze-presentation` | `createOpenAIClient` i [`src/lib/openai/client.ts`](../../../../src/lib/openai/client.ts) | Ingen |
| OpenAI-nyckelkontroll | Identiska `hasOpenAIApiKey()` i `domain-suggestions` och `analyze-website`, inline i `seo/llm-copy` och `deployments/seo-publish` | `getOpenAIApiKey` i samma modul | Ingen |
| Wizard-JSON (Responses + kill switch) | Samma tvåvägsanrop i `wizard/competitors` och `wizard/enrich` | `runWizardJsonCall` i [`src/lib/wizard/structured-llm.ts`](../../../../src/lib/wizard/structured-llm.ts) | Samma modeller, effort, tak, schema och prompter. Debugtexten vid misslyckad parse i reservvägen är nu densamma för båda. |
| Embeddingmodell för mallsökning | Egen literal `"text-embedding-3-small"` och `1536` i `template-search.ts` | `TEMPLATE_EMBEDDING_MODEL`/`_DIMENSIONS` i `template-embeddings-core.ts` (manifestets `embeddingModels.templateIndex.codeEntry`) | Samma värden |
| JSON ur modellsvar | Två balanserade `{…}`-skannrar | `extractFirstJsonObject` i [`audit-prompts.ts`](../../../../src/lib/audit-prompts.ts) | Samma för balanserad JSON; vid obalanserad första `{` provas nästa |
| Återkommande fixmönster | `readRecurringPatternsForChat` på två ställen | [`recurring-patterns-reader.ts`](../../../../src/lib/logging/recurring-patterns-reader.ts) | Ingen |

Modell- och effortupplösning var redan samlad i
[`workload-reasoning.ts`](../../../../src/lib/ai-models/workload-reasoning.ts),
[`load-manifest.ts`](../../../../src/lib/ai-models/load-manifest.ts) och
[`phase-routing.ts`](../../../../src/lib/models/phase-routing.ts). Den
ändrades inte. Token- och kostnadsmätning går redan via
[`observability/llm-usage.ts`](../../../../src/lib/observability/llm-usage.ts).

## Rotfiler

- **`TEMP-openai-migration-ledger.md` togs bort.** Filen var en logg över ett
  avslutat modellbyte (#1794, #1810, 27 november) och saknade referenser.
  [Livscykelregeln](../../../documentation-lifecycle.md) säger att historik
  utanför planer bor i git och att nya historikkataloger inte ska skapas, så
  filen flyttades inte till någon `docs/archive/`. Beslutet och de två öppna
  punkterna (Zero Data Retention inte verifierad, produktionseffekt inte mätt)
  står nu som rad 2026-11-27 i
  [`docs/decisions/README.md`](../../../decisions/README.md).
- **`BUG-SWARM-BACKLOG.md` ligger kvar.** Det är den levande buggkön: den
  uppdaterades senast 2026-11-30 och läses av `check:bug-backlog`, canvas-
  generatorn, `path-impact.mjs`, `check-agent-context-budget.mjs` och
  backoffice. Bara raden `SM-161` ändrades. Den döda koden är borttagen.
  Testluckan finns kvar, men raden togs bort 2026-12-12 när bugglistan
  bantades till visade fel (`SM-161` är pensionerad).

## Medvetet lämnat

- **`export`-nyckelord på exporter som bara används i sin egen fil.** Det gäller
  cirka 970 poster i cirka 500 filer. Att ta bort nyckelordet ger ingen död kod
  mindre, bara churn och konfliktyta mot parallellt arbete. Kör
  `npx knip --fix --fix-type exports,types` i en egen PR när Fables brancher
  är mergade.
- **Exporter som knip flaggar men som nås via `typeof import()`, dynamisk
  import, `vi.mock` eller backoffice.** Spärren ovan stoppade dem. Exempel:
  `event-bus.ts`-konstanter, `claimUnclaimedSessionProjects` (postgres-test),
  `renameProjectIfNameIs` (lat import i `project-naming.ts`).
- **15 beroenden som knip flaggar** (`@radix-ui/react-*`, `canvas-confetti`,
  `react-error-boundary`, `react-intersection-observer`, `@tanstack/react-virtual`,
  `@hookform/resolvers`). De namnges som strängar i tabellerna för genererade
  sajter (`project-scaffold.ts`, `dep-completer.ts`, `import-validator.ts`,
  `suspense/default-rules.ts`). Ägaren avgör om rotappen ska bära dem.
- **`SAJTMASKIN_ASSIST_ROUTE_MAX_DURATION_SECONDS`.** Konstanten som läste
  nyckeln saknade läsare och är borttagen. Nyckeln ligger kvar i `env.ts`,
  `env-policy.json` och manifestets `routeTimeouts`, eftersom schemat och
  backoffice (`ai_models.py`) kräver `envKey`. Route-`maxDuration` skrivs från
  `default`, inte från env.
- **`BLOG_HAS_PUBLISHED_POSTS = true`.** Flaggan är alltid på, men den är en
  medveten klientsäker spegel av `hasPublishedBlogPosts()` och låst av
  `posts.test.ts`. Den döljer footerlänken om inläggen tas bort.
- **`TODO(after-wave-5): drop after deadline 2026-Q3 if no inbound payloads`**
  i `project-client.ts`, `hooks/chat/types.ts` och `gen/plan/schema.ts`.
  Deadlinen har passerat, men villkoret kräver produktionsbevis.
- `new OpenAI({ apiKey: SECRETS.openaiApiKey })` i `run-website-audit`,
  `structured-llm.ts` och Responses-vägen i `text/analyze`. Testerna mockar
  `SECRETS` och inte `process.env`, så bytet till `createOpenAIClient` kräver
  att testerna justeras.
- Små dubbletter som skulle kräva nya moduler eller passerar Fable-zonen:
  `isUploadedFile` (3 routes), `resolveRelativeImport` (2), `toSafeSegment`
  (2), `Section` i två sidor, `formatDate` i bloggsidorna,
  `getSpeechRecognitionCtor`/`sanitizePublicEnv`/`clip` (openclaw/avatar).
  Dit hör också `shouldTreatAsText`, där `TEXT_BASENAMES` skiljer sig.
- **ZIP-hjälparna** (`looksBinary`, `declaredUncompressedSize`,
  `stripCommonArchiveRoot`) i `extract-imported-archive.ts` och
  `local-v0-template-source.ts` är identiska. En sammanslagning provades och
  backades: `local-v0-template-source.ts` ingår i extraktorns fingeravtryck
  (`EXTRACTOR_SOURCE_RELATIVE_PATHS`), och ändrad källtext gör 41 committade
  addenda inaktuella (`variant-integrity.test.ts`). Gör sammanslagningen
  tillsammans med `npm run templates:addenda -- --write`.
- Legacy som planen
  [LLM-kedja och legacy](../2026-10-11-llm-kedja-och-legacy/00-master-plan.md)
  uttryckligen behåller: legacy-URL-shim, preview-hostfunktioner,
  runtime-env-resolverns fullkatalogläge och deployroutes.

## Rört i Fable-zon

Inga filer i de uppräknade Fable-zonerna (`api/ai/brief`, `api/ai/prompt-assist`,
`theme-presets`, `brief-build-choices`, `useInitBrief`, `openclaw`, `demo`,
`components/builder`, `data/dossiers`, `gen/capability-*`) ändrades. Fyra
angränsande filer fick bara kirurgiska borttag (noll referenser, rg + knip):

| Fil | Ändring |
| --- | --- |
| `src/lib/hooks/prompt-assist-utils.ts` | döda `readStreamText`, `computeOverlapRatio`, `hasSwedishChars`, `extractTokens`, `STOPWORDS` |
| `src/lib/builder/dossier-staging.ts` | död typ `DossierStagingKind` |
| `src/lib/atlas/init-catalog.ts` | död typ `InitCatalog` |
| `src/lib/builder/follow-up-capability-detection.ts` / `-removal.ts` | `uniquePreservingOrder` exporteras från detection; kopian i removal borta |

## Rekommendationer för uppföljning

1. Kontrollera vilka anrop från prompt-assist och Fable-zonen som använder
   manifestets `anthropicDirectModels` vid körning.
2. Prompt-assist (`api/ai/prompt-assist`, `builder/prompt-assist-pre-send.ts`)
   och Deep Brief (`builder/site-brief-generation.ts`) bygger egna modellval
   och temperaturregler. Samla dem bakom `createDirectModel` och
   `getTemperatureConfig` när Fables brief-arbete är mergat.
3. Låt `structured-llm.ts`, `run-website-audit`, `text/analyze` och
   `openclaw/read-task.ts` använda `createOpenAIClient`. Byt testernas
   `SECRETS`-mock mot `vi.stubEnv`.
4. Ta bort `envKey` för `assistRouteMaxDurationSeconds` i manifest, schema,
   `env.ts`, `env-policy.json` och backoffice i en egen kontrakts-PR.
5. Kör `knip --fix --fix-type exports,types` efter Fables merge.

## Rollback

Varje steg är en egen commit. Revertera den commit som orsakar problem
(`git revert <sha>`). Ingen DB eller env ändrades. Genererad fil:
`docs/generated/models.generated.md` (bara manifestets fingeravtryck). Den
följer med commiten som ändrade manifestet. Lockfilen ändrades bara av
`npm uninstall --offline --ignore-scripts`, och revert av den commiten
återställer båda paketen.
