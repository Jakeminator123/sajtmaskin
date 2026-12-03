# Städning: död kod och överlappande LLM-vägar

Status: active (en PR, branch `cleanup/dodkod-llm-overlapp-2026-12-03`)
Ägare: Jakob. Utfört av agent 2026-12-03 från `preview` `170776c57`.

## Syfte

Ta bort död kod och slå ihop LLM-vägar som gjorde samma sak på flera ställen,
utan att ändra beteende, modell-ID:n eller effort. Modell och effort ägs av
[`config/ai_models/manifest.json`](../../../../config/ai_models/manifest.json).

## Metod

1. Baslinje: `npx knip --reporter json` (knip 5.88.1, `knip.json`).
2. Varje kandidat verifierades med `rg` mot kod, strängar, JSON/config,
   Python/backoffice, `package.json`-skript och dynamiska `import()`.
   Exportrensningen gjordes med ett TypeScript-AST-skript. En deklaration togs
   bara bort när den saknade referens i sin egen fil och ingen annan kodfil
   nämnde både symbolen och modulens sökväg. Det fångar `typeof import()` och
   dynamisk import som knip missar (t.ex. `bus.__resetForTests()` i
   `event-bus.test.ts`).
3. Varje steg verifierades med `npm run typecheck`, `eslint --max-warnings=0`
   på ändrade filer, `vitest related` för ändrade filer och de riktade
   kontrollerna som steget berör.

## Resultat per område

Siffrorna gäller hela PR:en (`git diff --stat preview...HEAD`); se
slutrapporten i PR-beskrivningen för exakta tal.

| Område | Ändring | Filer | Rader |
| --- | --- | --- | --- |
| LLM-modellfabrik | `createDirectModel` och `getOpenAIModel` delar `createProviderLanguageModel` | 2 | se PR |
| Rå OpenAI-klient | fyra routes egna `getDirectApiKey`/`ClientConfig` → `createOpenAIClient` | 5 | se PR |
| JSON-extraktion | kopian av `extractFirstJsonObject` i `analyze-presentation` → `audit-prompts` | 1 | se PR |
| Döda exporter | 64 deklarationer, 137 barrel-reexporter, 28 importbindningar | 82 | −562 |
| Beroenden | `@modelcontextprotocol/sdk`, `@radix-ui/react-use-controllable-state` | 2 | −763 (lockfil) |
| Builder | död `handleClearPreview` (`SM-161`) | 2 | −6 |
| Rotfiler | `TEMP-openai-migration-ledger.md` borttagen, beslutet i registret | 2 | −22 |

## Sammanslagna LLM-vägar

| Steg | Före | Efter | Beteende |
| --- | --- | --- | --- |
| AI SDK LanguageModel | Två fabriker med samma nyckelläsning, Anthropic-normalisering och Responses-pin: [`gen/models.ts`](../../../../src/lib/gen/models.ts) `getOpenAIModel` och [`builder/direct-model.ts`](../../../../src/lib/builder/direct-model.ts) `createDirectModel` | En kärna, `createProviderLanguageModel(provider, modelId)` i `gen/models.ts`. `createDirectModel` tolkar bara `provider/model` och delegerar. | Samma routing. Felmeddelandet för saknad nyckel är nu samma text i båda vägarna. |
| Rå OpenAI SDK-klient | Egna `getDirectApiKey` + `ClientConfig` i `inspector-ai-match`, `projects/[id]/analyze`, `text/analyze`; två `await import("openai")` i `analyze-presentation` | [`src/lib/openai/client.ts`](../../../../src/lib/openai/client.ts): `getOpenAIApiKey`, `createOpenAIClient` | Ingen |
| JSON ur modellsvar | Två balanserade `{…}`-skannrar | [`audit-prompts.ts`](../../../../src/lib/audit-prompts.ts) `extractFirstJsonObject` | Samma för balanserad JSON; vid obalanserad första `{` provas nästa |

Modell- och effortupplösning var redan samlad i
[`workload-reasoning.ts`](../../../../src/lib/ai-models/workload-reasoning.ts),
[`load-manifest.ts`](../../../../src/lib/ai-models/load-manifest.ts) och
[`phase-routing.ts`](../../../../src/lib/models/phase-routing.ts) och ändrades inte.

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
  backoffice. Bara raden `SM-161` ändrades. Den döda koden är borttagen och
  testluckan finns kvar.

## Medvetet lämnat

- **`export`-nyckelord på exporter som bara används i sin egen fil.** Det gäller
  cirka 970 poster i cirka 500 filer. Att ta bort nyckelordet ger ingen död kod
  mindre, bara churn och konfliktyta mot parallellt arbete. Kör
  `npx knip --fix --fix-type exports,types` i en egen PR när Fables brancher
  är mergade.
- **77 exporter som knip flaggar men som nås via `typeof import()`, dynamisk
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
- **Två-vägs-anropen i wizard (`competitors`, `enrich`) och `text/analyze`**
  (Responses API med JSON-schema, eller `generateText` när
  `USE_RESPONSES_API=false`). Det är en kill switch med olika promptformat, så
  sammanslagning skulle ändra beteende.
- `new OpenAI({ apiKey: SECRETS.openaiApiKey })` i `wizard/*`, `run-website-audit`
  och Responses-vägen i `text/analyze`. Testerna mockar `SECRETS` och inte
  `process.env`, så bytet till `createOpenAIClient` kräver att testerna justeras.
- Legacy som planen
  [LLM-kedja och legacy](../2026-10-11-llm-kedja-och-legacy/00-master-plan.md)
  uttryckligen behåller: legacy-URL-shim, preview-hostfunktioner,
  runtime-env-resolverns fullkatalogläge och deployroutes.

## Rört i Fable-zon

Inga filer i Fable-zonerna (`api/ai/brief`, `api/ai/prompt-assist`,
`theme-presets`, `brief-build-choices`, `useInitBrief`, `openclaw`, `demo`,
`components/builder`, `data/dossiers`, `gen/capability-*`, `gen/dossiers`)
ändrades.

## Rekommendationer för uppföljning

1. `createDirectModel` skickar `anthropic-direct/…` till OpenAI, eftersom bara
   prefixet `anthropic/` routas till Anthropic. Beteendet är oförändrat här.
   Kontrollera om manifestets `anthropicDirectModels` når den vägen
   (prompt-assist, Fable-zon).
2. Prompt-assist (`api/ai/prompt-assist`, `builder/prompt-assist-pre-send.ts`)
   och Deep Brief (`builder/site-brief-generation.ts`) bygger egna
   modellval och temperaturregler. Samla dem bakom `createDirectModel` och
   `getTemperatureConfig` när Fables brief-arbete är mergat.
3. Låt `wizard/*`, `run-website-audit` och `openclaw/read-task.ts` använda
   `createOpenAIClient`. Byt testernas `SECRETS`-mock mot `vi.stubEnv`.
4. Ta bort `envKey` för `assistRouteMaxDurationSeconds` i manifest, schema,
   `env.ts`, `env-policy.json` och backoffice i en egen kontrakts-PR.

## Rollback

Varje steg är en egen commit. Revertera den commit som orsakar problem
(`git revert <sha>`); ingen DB, env eller genererad fil ändrades. Lockfilen
ändrades bara av `npm uninstall --offline --ignore-scripts`, och revert av den
commiten återställer båda paketen.
