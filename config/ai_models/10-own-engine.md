# Own engine (byggprofiler)

## Profiler, etiketter och stegen Låg / Mellan / Hög / Extra hög / Super

| Byggprofil | Intern nyckel | Modell för planering och generering | Resonemang |
|---|---|---|---|
| Låg | `pro` | GPT-6.2 Sol | `high` |
| Mellan (standard) | `max` | GPT-6.2 Sol | `xhigh` |
| Hög | `premium` | GPT-6.2 Astra | `xhigh` |
| Extra hög · Opus | `ultra-opus` | Claude Opus 5.5 | `xhigh` |
| Extra hög · Astra | `ultra` | GPT-6.2 Astra | `xhigh` |
| Super | `super` | Claude Fable 5.2 | `high` |

OpenAI-profilerna använder `reasoningMode: "standard"`. Extra hög är ett steg på reglaget med två val (`MODEL_TIER_LEVELS` i `catalog.ts`): Opus 5.5 och Astra, båda `xhigh`, och båda reparerar och verifierar med sin byggmodell på high. `ultra` behåller sitt id, så sparade chattar och inställningar med `ultra` fortsätter på Astra; sedan 2026-12-08 bygger den på `xhigh` i stället för `max`. Super kör Fable 5.2 med `high` i planering, generering, reparation och verifiering, aldrig högre. Deep Brief och deploy-assistenten går på Sol på alla dessa nivåer. Extra hög och Super ingår inte i kontots kostnadsfria versioner. Den dolda kompatibilitetsprofilen `codex` speglar Mellan. Den dolda Anthropic-profilen använder Opus 5.5.

**Utan `ANTHROPIC_API_KEY`.** Claude-nivåerna (`ultra-opus`, `super`, dolda `anthropic`) går inte att köra. [`tier-availability.ts`](../../src/lib/models/tier-availability.ts) äger regeln: byggaren döljer Super och gråar ut Opus-valet med förklaring, och servern (`resolveModelSelection`, reparationsvägarna) kör och prissätter reservnivån i stället (`super` och `ultra-opus` → `ultra`, `anthropic` → Mellan).

- **Sidofaser.** På Låg, Mellan och Hög använder fixern Sol med medium, medium respektive high. Kodverifieraren använder Sol medium på dessa tre nivåer. En separat visuell granskning bedömer berättigade versioners skärmbilder med Astra high. Rekommendationer från den når användaren via Product Postcheck.
- **Effort per modell.** GPT-6.2 Sol (och Astra) saknar `none`; GPT-6 Luna och
  GPT-5.6 har det. [`openai-capabilities.ts`](../../src/lib/models/openai-capabilities.ts)
  klampar varje begärd effort till modellens intervall, och avstängt
  resonemang betyder modellens lägsta nivå (`low` på Sol, `none` på Luna) i
  stället för OpenAI:s tysta `medium`.
- **`reasoningMode: "pro"` är inte längre default.** Prod `llm_usage`
  28 jul–1 sep 2026 visade att Premiums Responses `reasoning.mode: pro` blåste
  upp fakturerad input ~6× (142k vs 22k p50, ~40 % cache-träff). OpenAI:s
  reasoning-guide säger att pro-läge «aggregates the model work performed» och
  fakturerar allt. Läget finns kvar som val i backoffice, inte som
  `thinkingByTier`-default.
- **Visa resonemang.** Builderns reglage styr beställning, visning och lagring av sammanfattningen. Den valda byggprofilen bestämmer modellens resonemang även om användaren döljer sammanfattningen. OpenAI-anropen använder Responses API.
- **Synligt resonemang:** OpenAI exponerar aldrig rå chain-of-thought.
  `reasoningSummary: "detailed"` beställer modellens omfattande sammanfattning
  (AI SDK: `auto` = kort, `detailed` = rik; mappas 1:1 till Responses
  `reasoning.summary`), som streamas som `reasoning-delta` → SSE-eventet
  `thinking` → chattens Reasoning-ruta (`MessageList.tsx`), samma väg som
  Anthropics riktiga thinking-deltas. Summary-tokens ingår i output-priset.

## Flöde

1. Användaren väljer **byggprofil** i UI (Låg / Mellan / Hög / Extra hög med Opus eller Astra / Super;
   intern nyckel `pro` / `max` / `premium` / `ultra-opus` eller `ultra` / `super`). `codex` och `anthropic`
   finns bara som dolda val. Äldre `fast` normaliseras till `premium`.
2. `canonicalModelIdToOwnModelId` i [`src/lib/models/catalog.ts`](../../src/lib/models/catalog.ts)
   mappar profilen till en **konkret modellsträng** (`gpt-6.2-sol`, `gpt-6.2-astra`,
   `claude-fable-5.2` eller `claude-opus-5.5`). Nya chattar sparar profilen vid skapande. För äldre rader utan sparad profil tolkas Sol som Mellan och Astra som Extra hög.
   Det gäller även `gpt-6.1-sol` och `gpt-5.6-sol` i äldre rader; OpenAI-deprecerade
   `gpt-5.3-codex` och `gpt-4.1` aliasas till `gpt-6.2-sol`.
3. [`src/lib/gen/engine.ts`](../../src/lib/gen/engine.ts) anropar `streamText` med modellen från [`getOpenAIModel`](../../src/lib/gen/models.ts) (namnet är historiskt — även Anthropic går här).

## Standardmodeller och env

Standardvärden per profil kommer från **`manifest.json` → `buildProfiles.defaults`**.  
Env-nycklar finns i **`buildProfiles.envKeys`** (samma som tidigare `SAJTMASKIN_MODEL_*`).

## Anthropic: `x.y` i kod → `x-y` mot API

- Intern ID är `claude-opus-5.5` (Fable 5.2 är dyrare alternativ, Opus 4.8 reserv; Sonnet 4.6 pensionerad 2026-06-28 → aliasas till Opus via `aliasRetiredModelId` i `catalog.ts`).
- [`createProviderLanguageModel`](../../src/lib/gen/models.ts) ersätter **sista** `x.y` med `x-y` innan anrop till Anthropic SDK. Både `getOpenAIModel` och [`createDirectModel`](../../src/lib/builder/direct-model.ts) går via den.

För **officiella Claude API-modell-ID** (direkt API, inte gateway), se [Models overview](https://platform.claude.com/docs/en/about-claude/models/overview) — t.ex. `claude-opus-5-5`, `claude-fable-5-2`, `claude-opus-4-8`.

Anthropic-anrop i motor, fixer och verifierare byggs av `buildAnthropicProviderOptions` i [`engine.ts`](../../src/lib/gen/engine.ts): `xhigh` skickas som `xhigh` till Claude 5-modeller och som `max` till äldre, och Fable 5.2 → Opus 5.5 → Opus 4.8 skickas som server-side `fallbacks` (Claude API kör om svaret på nästa modell om säkerhetsklassaren avböjer). Själva anropet beskrivs i [Messages API](https://docs.anthropic.com/en/api/messages).

## Tokenbudget

`maxOutputTokens` för huvudgenerering styrs av `SAJTMASKIN_ENGINE_MAX_OUTPUT_TOKENS` med default/min/max i **`manifest.json` → `tokenBudgets.engineMaxOutputTokens`**.

## Kvalitetsmappning

`qualityToOwnEngineModel` i manifestet speglas till `QUALITY_TO_OPENAI_MODEL` i `catalog.ts` (historiskt namn — gäller own engine, inte bara OpenAI).
