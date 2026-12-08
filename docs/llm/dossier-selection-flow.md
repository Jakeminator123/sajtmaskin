# Dossier — urvalsflöde och prompt-injection

**Källtruth:** `src/lib/gen/dossiers/select.ts`, `src/lib/gen/contract/provider-compatibility.ts` + `src/lib/gen/system-prompt/`. **Schema:** `docs/schemas/strict/dossier.schema.json`. **Operativ guide:** [`dossier-cheatsheet.md`](dossier-cheatsheet.md). **Uppdaterad:** 2026-12-03.

Den här filen visar **hur** en dossier väljs och **var** den landar i prompten — komplement till [`dossier-system.md`](../contracts/dossier-system.md) som beskriver **vad** systemet är.

## Översikt

```
Brief deklarerar requestedCapabilities: ["payments", "auth", ...]
                          │
                          ▼
                 selectDossiersForRequest({ brief })
                          │
                          ▼
            För varje capability:
                          │
                ┌─────────┴──────────┐
                ▼                    ▼
       getDossiersByCapability      0 träffar
                │                    │
                ▼                    ▼
         ≥ 1 träff              Skippa tyst
                │                (capability hoppas över;
                │                 loggas som
                │                 dossier_capability_unresolved)
                ▼
       Sortera id-deterministiskt
                │
                ▼
       Dependency-/alias-pin vinner;
       annars explicit relevanceKeyword-träff;
       annars defaultForCapability=true
       (sist första id-sorterade)
                │
                ▼
       required envVars? → kolla mot projektets sparade nycklar
                │
                ▼
       configured: true|false
                │
                ▼
      Jämför PlanContracts providerKey
      + dossierCapability mot manifest.providers
      + projektets AST-/filbevis
                │
       ┌────────┼─────────┐
       ▼        ▼         ▼
    kompatibel context-  blockerad
    dossier     only      migration/olöst
       │        │
       │        └─ ingen felaktig dossier injiceras
       ▼
       Ladda instructions.md;
       rendera enligt promptInstructionMode
                │
                ▼
       SelectedDossier {entry, reason, configured}
```

**Inga embeddings. Ingen fuzzy matching. Ingen domain-veto. Inga caps.** Det brief säger är det som injiceras.

Providerintention är ett separat, typat kontrakt. Prioritet per capability är
current explicit → inherited explicit/unresolved → entydigt aktuellt
projektbevis → entydigt `legacy-preserved` → dossier-default. Ett current explicit val ersätter syskonet; ett
negativt val utan ersättare blir `unresolved` och kan inte återuppväcka defaulten
i pending/finalize. Defaultkontrakt för övriga hard-dossiers härleds från den
valda dossierns kanoniska `providers`, inte en ny parallell tabell.
`legacy-preserved` används bara för att transportera ett äldre, entydigt valt
providerkontrakt genom plan- och codegen-vägen; det märks inte om som ett
användar-explicit val och tvetydiga etiketter gissas inte.
Kända metodval följer samma request-local beslut: Prisma får inte false-grönt
byteforkas utan faktisk Prisma-kod, och befintlig Stripe Elements-kod får inte
överlagras med hosted Checkout. Känd dossierlös provider i generisk F3 betyder
bara att byggsteget får starta; det är inte en accepted/live-status.

## Capabilitykällor före urvalet

Orkestreringen (`src/lib/gen/orchestrate/resolve-base.ts`) bygger capability-listan innan `selectDossiersForRequest` körs.

- **Katalog:** intenttolkningen och Deep Brief ser samma id-lista, renderad ur dossierregistret plus semantiska id:n utan dossier (`src/lib/builder/customer-intent-capabilities.ts`). Ny dossier syns automatiskt för LLM:en.
- **Med grundad tolkning (`intent=llm`):** tolkningens `requested` är basen och dess `excluded` vinner alltid. En entydig vokabulärträff i kundens egen text lägger till en capability som modellen missade. Träffar som modellen citerat som ämne eller bevarande, strukturella ändringar och ändringar av befintlig capability lägger inte till något. Briefens förslag utan sådan träff räknas som spekulativa.
- **Utan tolkning (`intent=fallback`):** briefens `requestedCapabilities`, bryggflaggorna och vokabulären används.
- Spekulativa/orderkrävande filter, 3D-grindar och demoläget (F2) gäller i båda lägena. Loggraden `[orchestrate] capability_intent` visar läge och vilka capabilities nyckelord lade till.

## Två klasser (path-encoded)

| Klass | Path | När |
|-------|------|-----|
| `hard` | `data/dossiers/hard/<id>/` | Deklarerar koppling till extern provider/tjänst eller integrations-/runtimekontrakt; kan vara nyckelfri. Måste deklarera `providers`. |
| `soft` | `data/dossiers/soft/<id>/` | Saknar deklarerad integrationsprovider/account; publika nyckelfria resurser är tillåtna. Måste utelämna `providers`. |

Manifestets `providers` är kanonisk provider→dossier-sanning; provider-id:n
härleds inte ur dossier-id, dependencies eller integrationskategori. Manifestet
äger även `envVars` och deras `enforcement`.

`hard`-dossiers med obligatoriska env-vars men utan sparade värden **injiceras
ändå** och markeras `configured: false`; en nyckelfri hard-dossier blir
`configured: true`. `configured` läses mot **projektets** sparade env-nycklar
(`configuredEnvKeys`, trädat från `getStoredProjectEnvVarMap`). Plattformens
`process.env` läses aldrig: en caller utan projekt-env-map får
`configured: false` för varje dossier med obligatoriska nycklar. Flaggan är en
prompt-signal, aldrig kopplad till en gate.
Codegen-LLM:n får dessutom dossierns `demoDescription` (`describeKeylessBehaviour`)
så den behåller dossierns inbyggda beteende utan nyckel i stället för att
hitta på en egen attrapp.

## Två kod-fideliteter (per-dossier default + per-fil override)

| Fidelity | När | Effekt på prompt |
|----------|-----|------------------|
| `verbatim` | Integration-glue där paraphrasering bryter integrationen: webhook-signing, OAuth-callbacks, SDK-init, middleware. | Filen renderas i system-prompten under `## Dossier Files To Emit Verbatim`. Codegen-LLM:n **måste** emit:a den byte-exakt i sin CodeProject-output. Undantag på follow-up: en server/shared-fil med kontraktsrad renderas som den raden under `## Dossier Files Installed Automatically`, och LLM:n ska inte emit:a den (se block 3 nedan). |
| `rewritable` | UI-komponenter, layout-mönster, render-glue som LLM:n ska adaptera. | Filen beskrivs i `instructions.md` och codegen-LLM:n får paraphrasera fritt. |

Per-fil `injectionMode` overrider dossier-nivåns `codeFidelity`. Så en `rewritable`-dossier kan ha en (1) fil markerad `verbatim` (eller vice versa).

## Tre prompt-block (`system-prompt/`)

När minst en dossier väljs renderar `src/lib/gen/system-prompt/` följande:

### 1. `## Available Dossiers`

Kompakt lista. Per dossier: id, label, capability, configured-status. Format:

```
## Available Dossiers

- **stripe-checkout** (capability: `payments`) [configured]
  Hosted Stripe Checkout for ONE-TIME payments.

- **clerk-auth** (capability: `auth`) [UNCONFIGURED — render placeholder UI]
  Clerk-based authentication with social providers and MFA.
```

### 2. `## Selected Dossier Instructions`

Renderingen styrs av manifestets `promptInstructionMode`:

| Läge | Vad codegen-prompten får |
|---|---|
| `compact` eller utelämnat (default) | Manifest-härledd sammanfattning av capability, `demoDescription`, env, dependencies och exports; brödtexten i `instructions.md` injiceras inte. |
| `selected-sections` | De avgränsade H1-sektionerna **When to use**, **How to integrate** och **Avoid**; kodblock tas bort. Varje sektion kapas för sig vid `SELECTED_SECTION_CHAR_CAP` (480) — **inte** en delad budget — så «Avoid» inte svälts av en lång tidigare rubrik (Codex #254 P2). För katalogens kopplade dossiers är detta normalpolicyn; `openai-chat` behåller defaultläget `compact`. Den aktuella inventeringen ägs av respektive canonical manifest, inte av antal i denna dokumentation. |
| `full` | Hela `instructions.md`; används bara när manifestet uttryckligen väljer det eller för det äldre beyond-dossier-3D-undantaget. |

Författarkontraktet kräver H1-rubrikerna **When to use** och **How to
integrate**. **UX rules**, **Avoid** och **Verification** rekommenderas och ger
varningar om de saknas, men blockerar inte pool-laddningen.

### 3. `## Dossier Files To Emit Verbatim`

Alla filer vars effektiva `injectionMode === "verbatim"`. Renderas som fenced code-blocks med fil-path som rubrik. Codegen-LLM:n måste emit:a oförändrade.

Undantag på follow-up (H13): server/shared-filer med en rad i
`src/lib/gen/dossiers/installed-file-contracts.ts` får en kontraktsrad under
`## Dossier Files Installed Automatically` i stället för brödtexten.
`applyDossierVerbatimPolicy` installerar dem byte för byte före importkontrollen.
Förstabygget behåller alla brödtexter.

## När gäller vilken dossier-yta?

| Situation | Brief | Capabilities | Dossiers |
|-----------|-------|--------------|----------|
| **Init** | Färsk Deep Brief (LLM) | Färska från brief | Capability-driven |
| **Follow-up (vanlig)** | `null` inline → **rekonstrueras från snapshot** (NY 2026-04-21) | Från `snapshot.briefSummary.requestedCapabilities` | **Fungerar nu** (var noll dossiers innan A1+A2-fix) |
| **Follow-up (`clear-redesign`)** | Färsk delta-brief LLM | Färska från delta-brief | Capability-driven (ev. nya capabilities) |
| **Repair-pass** (server-verify) | Samma som triggande generation | Samma | Samma |

Före 2026-04-21-fixen tappades capabilities tyst på follow-up — alla integrationer som användaren bett om i init-prompten försvann ur prompten på första follow-up. Symptomet syntes som FIXA.txt B5 ("Brief: applicerad visas inte för follow-ups").

## Hur disable:as systemet?

```
SAJTMASKIN_DOSSIER_PIPELINE=false  # av (explicit opt-out)
SAJTMASKIN_DOSSIER_PIPELINE=true   # på (kod-default i alla miljöer)
```

Kodens default och opt-out-kontrakt ägs av `src/lib/config.ts`. Aktuella deployvärden är driftstate och ska verifieras via env-audit, inte bevaras som ett odaterat sanningspåstående här. För att stänga av pipelinen i en specifik miljö, sätt värdet till `false` eller `0`.

Hela `## Available Dossiers`-blocket försvinner från system-prompten. Inget annat påverkas. Sätt `false` om dossier-pool blir ohälsosam (t.ex. många unconfigured-dossiers spam:ar prompten).

## Lifecycle: lägga till en dossier

Två vägar (full guide i [`dossier-cheatsheet.md`](dossier-cheatsheet.md)):

### A. Hand-skriven

1. Skapa mapp `data/dossiers/<class>/<id>/`.
2. Skriv `manifest.json` (validera mot
   [`dossier.schema.json`](../schemas/strict/dossier.schema.json)); `hard`
   deklarerar en icke-tom `providers`-lista och `soft` utelämnar fältet.
3. Skriv `instructions.md` med de två obligatoriska och helst de tre
   rekommenderade H1-sektionerna.
4. Lägg ev. komponentfiler under `<id>/components/`.
5. Kör `npm run dossiers:validate-all` (CI-blockerande; inkluderar invarianten att **varje** hard-dossier med `envVars` har en `demoDescription`, se `docs/contracts/dossier-system.md`).
6. Backoffice → Dossiers → Capability map → "Bygg om" så `_index/capability-map.json` synkar.

### B. AI-curate från upstream-repo

```bash
npm run dossiers:curate -- \
  --reference=<reference-id> \
  --class=<hard|soft> \
  --id=<dossier-id>
```

Skriptet samplar README + package.json + .env.example + ~6 source-filer från `_template_refs/dossier-references/repos/<reference-id>/` (syskonmapp till checkouten, utanför git) och kallar GPT med structured output. Drafts kräver alltid manuell review.

## Capability-map (genererad view)

`data/dossiers/_index/capability-map.json` är en read-only översikt:

```json
{
  "capabilities": {
    "payments": ["stripe-checkout"],
    "ai-chat": ["openai-chat"],
    "auth": ["clerk-auth", "supabase-auth"]
  },
  "groups": {
    "commerce": { "label": "Betalning & handel", "capabilities": ["payments"] }
  }
}
```

Read-only vid runtime — dossier-registry walkar `data/dossiers/{hard,soft}/` direkt. Filen finns för backoffice-listningar + sanity-check vid curation. `groups` är dossier-grupp-vyn (kategori-rubriker; kanonisk källa `src/lib/builder/dossier-groups.ts`) som backoffice läser. Bygg om via backoffice-tab (kör TS-scriptet).

## Nuvarande pool

Handskriven text räknar inte poolen. Aktuell katalog:

| Yta | Vad den visar |
|---|---|
| [`docs/generated/capabilities.generated.md`](../generated/capabilities.generated.md) | Capabilities + klasser + F2/F3-axlar |
| [`docs/generated/dossiers.generated.md`](../generated/dossiers.generated.md) | Per-dossier katalog |
| [`data/dossiers/_index/capability-map.json`](../../data/dossiers/_index/capability-map.json) | CI-grindad Backoffice/tooling-projektion (capability → dossier-id + `groups`); runtime läser manifests direkt |

Regenerera projektionen med `npm run dossiers:capability-map:write` (eller
backoffice-tabben) och kontraktsdocs med `npm run docs:generate`.

Klasserna: `hard` (Kopplad) = deklarerat provider-/integrationskontrakt;
`soft` (Fristående) = ingen deklarerad integrationsprovider/hemlighet
(npm, lokala filer och publika nyckelfria resurser är tillåtna).

## Felsökning

| Symptom | Möjlig orsak | Var kolla |
|---------|--------------|-----------|
| `## Available Dossiers` saknas | `SAJTMASKIN_DOSSIER_PIPELINE=false` ELLER brief har inga `requestedCapabilities` | `.env.local` + prompt-dump `generation-input-package.json` |
| Capability deklareras men ingen dossier väljs | Ingen dossier täcker capability | Logg: `dossier_capability_unresolved` |
| Hard-dossier med required env renderas som UNCONFIGURED | required env-vars saknar sparat värde för projektet | `manifest.json → envVars[].required` vs projektets `projectEnvVars` (`configuredEnvKeys`) |
| Två dossiers delar capability — fel vald | Fel dependency/alias-pin, oväntad `relevanceKeywords`-träff, saknad/dubbel default eller id-sort som sista fallback | Kontrollera i ordning: pin → `relevanceKeywords` → `defaultForCapability` → id |
| Capability-map ej uppdaterad efter ny dossier | Glömt klicka "Bygg om" i backoffice | `data/dossiers/_index/capability-map.json` |
