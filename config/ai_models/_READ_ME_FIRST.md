# AI-modeller — hur du konfigurerar Sajtmaskin

Det här biblioteket är tänkt att fungera ungefär som `config/prompt-core/` + `codegen-core-manifest.json`: **innehållet i repot styr beteendet**, så du kan ändra standardmodeller och tokenbudgetar utan att leta genom hela TypeScript-trädet.

## Var börjar jag?

1. **`manifest.json`** — maskinläsbar “single source of truth” för:
   - standard **own-engine**-modell per byggprofil (`premium` … `anthropic`);
   - standard **briefing**-modeller: `assist` (klientens Deep Brief), `requestModel` (`/api/ai/brief`) och `serverAuto*` (create-chat-fallback);
   - **phase routing** för planner / generator / fixer / verifier / deploy-assistant;
   - **phase-specifik thinking / reasoning** via `phaseRouting.thinkingByTier`;
   - **repairPolicies** (deterministiska autofix-pass, maxpass i syntax-fix, manuell repair-route, server verify repair);
   - **promptOrchestration** (hard caps, soft targets och phase-trösklar för första prompten / follow-ups);
   - **postGenerationPasses** (verifier-budgetar och tidsgränser efter syntax);
   - **preGenerationContracts** (provider-regler och fallback-val för databas/auth/betalning/integrationer);
   - **tokenbudgetar** och **route-timeout**-värden (med min/max som i koden);
   - listor över **tillåtna Deep Brief-modeller** (`briefing.allowed`);
   - **`workloads`**: en post per huvudsakligt anropssteg (filvägar, auth-env, API-typ), inklusive planner/brief/repair där det är relevant.

- **`generatedSiteIntegrationPlaceholders`**: pekar på två filer — **`40-harmless-placeholders.env.txt`** (säkra även i F3) och **`41-tier3-stub-placeholders.env.txt`** (F2-stubbar, strippas i F3). Per-key-klassificering: `src/lib/integrations/placeholder-harmless.ts`. Läs med `src/lib/ai-models/load-generated-site-placeholders.ts` (endast Node). När tier-2 preview-session startas via **`startPreviewSession`** mergas innehållet in i `.env.local` av `src/lib/gen/preview/env-local.ts`. Env-kontrakt: [env-flow.md](../../docs/contracts/env-flow.md).
- **`qualityGateTiers`**: två lanes (konsoliderade 2026-04 från fyra) — `designPreview: ["typecheck"]` (F2, slimmad 2026-04-23) och `integrationsBuild: ["typecheck", "build"]` (F3; `lint` borttagen ur gate-listan 2026-07-22 — lint failade 100 % av gate-körningarna som advisory-brus och hör hemma i repo-CI, inte i ReleaseGate). Läses av `src/lib/gen/verify/quality-gate-checks.ts`. F2 `build`/`lint` flyttades till pre-VM warm-cache-passen (`warm-typecheck.ts` + `warm-eslint.ts`) i Sajtmaskin-backend så Fly-VMn slipper ~5–20 s per finalize. F3 behåller `typecheck + build` eftersom integrations-bygget måste producera en valid Next build. Sätt `designPreview` tillbaka till `["typecheck", "build"]` om du behöver VM-build-skyddsnätet igen (t.ex. vid debug).

2. **`00-overview.md`**, **`10-own-engine.md`**, **`20-briefing.md`**, **`25-pricing.md`**, **`30-embeddings-and-misc.md`** — förklaringar och tabeller för människor (`25-pricing.md` = USD-prisreferens, ej runtime-källa).
3. **`manifest.schema.json`** — JSON Schema för validering (t.ex. i editor eller CI).

### Handoff till annan agent / refaktor

- **Nav:** håll `config/ai_models/manifest.json` som nav när **provider → env-nycklar** flyttas eller struktureras om ur `PROVIDER_RULES` i `src/lib/gen/contract/pre-generation-contracts.ts`. Använd manifest + `generatedSiteIntegrationPlaceholders` (och vid behov en **generator** som läser `workloads` + den blocken) så ni inte får en **tredje osynkad lista** bredvid kod och JSON.
- **Nu:** provider-regler och fallback-val för pre-generation contracts ligger i manifestet så dashboard + runtime kan läsa samma källa. Själva inferenslogiken (hur de används) ligger fortfarande i `pre-generation-contracts.ts`.
- **Tier-2 preview runtime:** `startPreviewSession` (builder) bygger **`.env.local`** med `buildPreviewEnvLocalContents` (`src/lib/gen/preview/env-local.ts`). Merge-ordning (senare lager vinner): `harmless` → `tier3-stub` → `project-preview` → `user` → `generated`. I F3 (`lifecycleStage: "integrations"`) hoppas tier-3-stub-laget över helt så projektets stored env vars måste innehålla riktiga värden. Loaders: `readHarmlessPlaceholdersEnvText()` + `readTier3StubPlaceholdersEnvText()` i `load-generated-site-placeholders.ts`.
- **Utanför den kedjan:** Tier-1 shim och script som bara läser filen manuellt — **ingen** automatisk merge från denna pipeline.

## Viktiga regler

- **Dokumentation om modeller och prompts:** Länkar under `manifest.docLinks` med `appliesTo: "direct_provider_api"` avser **direktanrop** till OpenAI respektive Anthropic (samma tänk som officiella SDK:er mot standard endpoint). Läs även `documentationDirectApiNote` i `manifest.json` och [00-overview.md](00-overview.md).
- **Miljövariabler vinner alltid** över värden i `manifest.json`. Se `src/lib/gen/defaults.ts` och `src/lib/models/catalog.ts`.
- När du ändrar **tillåtna Deep Brief-modeller** i `briefing.allowed` ska runtime och UI läsa samma källa. `src/lib/builder/prompt-assist/` (paketet, post-Omtag 03) och builder-defaults ska inte bära en separat osynkad allowlist.
- `perTierBriefing` styr serverns auto-brief vid init och `clear-redesign` efter vald byggprofil. Explicit requestmodell och relevant `SAJTMASKIN_AUTO_BRIEF_MODEL_*` vinner; globala briefing-defaults är fallback.
- `phaseRouting.defaultByTier` använder sentinel-värdet **`selected_build_model`** för att följa vald byggprofil. Det gör att planner/generator/fixer kan fortsätta följa buildprofilen även om du byter `buildProfiles.defaults.*`.
- `phaseRouting.thinkingByTier` styr om varje fas **får** använda provider-reasoning, vilken `reasoningEffort` (`none` … `max`) och, för GPT-5.6/GPT-6, valfri `reasoningMode` (`standard` / `pro`) som skickas. Effort klampas per modell (GPT-6.2 Sol saknar `none`). Planner/generator kräver fortfarande att builderns vanliga thinking-toggle är på; fixer/verifier/server-repair använder fasinställningen direkt.
- Äldre `fast` läses som `premium` (Hög). Planering och kod följer samma trappa. Låg (`pro`) använder Sol high, Mellan (`max`, standard) Sol xhigh, Hög (`premium`) Astra xhigh, Extra hög Astra xhigh (`ultra`) eller Claude Opus 5.5 xhigh (`ultra-opus`) och Super (`super`) Claude Fable 5.2 high. Extra hög och Super verifierar och reparerar med sin byggmodell på high. Övriga OpenAI-profiler verifierar koden med Sol medium. `codex` är en dold spegling av Mellan. `anthropic` är också dold. Se [byggprofiler](10-own-engine.md).
- `workloads[].serviceTier` väljer OpenAI-nivå per arbete: saknas = `default` (standardpris), `priority` = Fast (snabbare, ungefär dubbelt pris enligt `pricing.json`), `flex` = långsammare och billigare, `auto` = OpenAI-projektets egen inställning. Ett giltigt `OPENAI_SERVICE_TIER` överstyr alla poster. Appen skickar postens nivå bara på Vercels preview- och production-deploy (`VERCEL_ENV`); lokalt går anropen på `default` (ägarbeslut 2026-12-11). Backofficens Python (`resolve_service_tier`) har ingen sådan spärr, och ingen av dess poster har en nivå satt. Fältet gäller bara poster vars kod skickar nivån (`src/lib/ai-models/workload-reasoning.ts`, i Python `resolve_service_tier`); `workload-service-tier.test.ts` stoppar fältet på andra poster. Redigeras i backoffice (AI-modeller → Nivå) och visas read-only i `/admin/miljo`.
- `repairPolicies` styr hur aggressivt systemet försöker laga fel efter generering. Höj varsamt: fler pass ger dyrare och långsammare repair-kedjor.
- `promptOrchestration` styr **inte** modellen direkt utan när prompten skickas som-is, komprimeras eller går över till tydligare phase-plan-build-polish-läge.
- `postGenerationPasses` styr **inte** generatorn, utan read-only verifier efter syntaxvalidering.
- `preGenerationContracts.providerRules` beskriver vilka providers och env-nycklar systemet letar efter när det försöker förstå auth/databas/betalning/integrationer från prompten eller briefen.
- `routeTimeouts` ligger i manifestet, men Next.js route-filer kräver fortfarande literalvärden för `maxDuration` (statiskt analyserbara per route-segment). Dessa literaler skrivs **deterministiskt av codegen** — `npm run route-timeouts:sync` (kanonisk ägare: `scripts/ai-models/sync-route-timeouts.mjs`, route→fält-map i `scripts/ai-models/route-timeout-targets.mjs`). Drift gatas i CI/preflight/devtest av `npm run route-timeouts:check` och av `src/app/api/route-timeout-manifest-parity.test.ts`. Backoffice **sparar bara manifestet** och patchar inte längre route-filer (den visar en read-only drift-status); efter en timeout-ändring i manifestet, kör `route-timeouts:sync` och committa route-filerna.
- Vercel Pro: `maxDuration` ≤ 800s är GA; värden **över 800** (vi kör 950) kräver Fluid Compute + extended max-duration (beta, upp till 1800s). `streamSafetyTimeoutMs` är klientens **tystnadsvakt** i en startad byggström: servern pingar var 15:e sekund (`BUILDER_STREAM_PING_INTERVAL_MS`), så 50 s är tre missade pingar plus 5 s marginal. Innan första byten väntar klienten i stället route-taket minus 30 s (`STREAM_RESPONSE_TIMEOUT_MS`).
- Efter ändring: kör `npm run test` eller `npm run test:ci` (minst manifest-parity + befintliga modelltester).

## Anthropic-modell-ID:n (punkt vs bindestreck)

I UI och interna strängar används formen `claude-opus-4.8`. Anthropic API förväntar sig i praktiken **`4-8`** i slutet av modellnamnet. Koden normaliserar med regex (`(\d+)\.(\d+)$` → `$1-$2`) på ett ställe: `createProviderLanguageModel` i `src/lib/gen/models.ts`, som både `getOpenAIModel` och `createDirectModel` (`src/lib/builder/direct-model.ts`) använder. (Sonnet 4.6 pensionerad 2026-06-28 → aliasas till Opus via `aliasRetiredModelId` i `catalog.ts`.) Se `10-own-engine.md`.
