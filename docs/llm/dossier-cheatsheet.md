# Dossier cheatsheet

Kort användarguide. Full sanningsmodell:
[`docs/contracts/dossier-system.md`](../contracts/dossier-system.md).
Aktuell katalog: [`docs/generated/capabilities.generated.md`](../generated/capabilities.generated.md)
/ [`docs/generated/dossiers.generated.md`](../generated/dossiers.generated.md).

| Behöver du… | Läs |
|---|---|
| Urval + prompt-injection | [`dossier-selection-flow.md`](dossier-selection-flow.md) |
| Skriva ny dossier | [`dossier-author-template.md`](dossier-author-template.md) |
| Axlar / design–integration / utan nyckel | [`dossier-system.md` § Tre oberoende axlar](../contracts/dossier-system.md#tre-oberoende-axlar-läs-denna-innan-du-drar-en-slutsats-om-en-dossier) |

## Tre axlar (kort)

Ingen följer av någon annan. Vanligaste felslutet: "Kopplad ⇒ kräver integrationsbygge".

| Axel | Fråga | Källa |
|---|---|---|
| Kopplad / Fristående | Deklarerad provider-/integrationskoppling? | mappen `hard/` vs `soft/` |
| Utan nyckel (`demoDescription`) | Vad gör blockets kod utan nycklar? | `manifest.demoDescription` (svensk fritext) |
| Kräver integrationsbygge | Eget integrationssteg? | `dossierRequiresF3()` (intern kodterm F3) |

Exempel: `calcom-booking` är Kopplad men byggs direkt i Design: ingen serverfil
och ingen build-nyckel. `resend-contact-form` kräver integrationsbygge för
serverfilen, inte för build-nycklar. `vercel-analytics` är Kopplad, har
`envVars: []` och kräver inget integrationsbygge enligt `dossierRequiresF3()`,
men skjuts ändå upp i Design: hela capabilityn `analytics` är mutad av policy
(`F2_MUTE_POLICY_ONLY_CAPABILITIES`).

Design-muten gäller per capability och har inget undantag: varken att prompten
namnger tjänsten eller att nycklarna redan är sparade bygger integrationen i
Design. Den byggs när kunden väljer ”Bygg integrationer”.

## Toggle

```text
SAJTMASKIN_DOSSIER_PIPELINE=true   # på (kod-default)
SAJTMASKIN_DOSSIER_PIPELINE=false  # av (explicit opt-out)
```

## Lägg till dossier (minimum)

1. Mapp `data/dossiers/<hard|soft>/<id>/` + `manifest.json` + `instructions.md`.
2. `hard` → icke-tom `providers`; `soft` → utelämna fältet. Hard med `envVars`:
   en svensk `demoDescription` om beteendet utan nyckel.
3. Sätt `$schema` till `../../../../docs/schemas/strict/dossier.schema.json` för
   editorstöd och samma maskinläsbara kontrakt som runtime/backoffice använder.
4. `npm run dossiers:validate-all` (CI-blockerande).
5. Bygg om capability-map (`npm run dossiers:capability-map:write` eller backoffice).

Ny leverantör under befintlig capability, AI-kuration och borttagningschecklista:
[`dossier-system.md`](../contracts/dossier-system.md).

## Schemat är körbart, inte bara dokumentation

`docs/schemas/strict/dossier.schema.json` importeras av
`src/lib/gen/dossiers/validate-manifest.ts` och kompileras med AJV. Ogiltiga
manifest utesluts ur runtime-poolen. Backoffice validerar mot samma fil före
skrivning och läser enumvärden därifrån. JSON Schema äger formen; TypeScript,
validatorns korsregler och runtimekod äger den fulla semantiken.

## Konfiguration och projektspecifik kod

- `envVars` äger fortfarande projektets externa konfiguration och befintlig
  configured/readiness-semantik. Kopiera inte nyckelkrav till andra fält.
- `configInputs` beskriver enbart icke-env kodvärden, exempelvis
  `CheckoutButton`-propen `priceId`. Generatorn ska använda ägarens värde, inte
  hitta på ett provider-id. Metadata lagrar inte värdet eller dess status.
- `providerSetup` är ordnade instruktioner till ägaren hos leverantören. Stegen
  kan referera befintliga env-nycklar och kodinputs, men kvitterar aldrig att
  setup eller ett liveprov har gjorts.
- [`projectDossierIntegration()`](../../src/lib/gen/dossiers/integration.ts)
  projicerar samma filvägar/kodtrohet och konfigurationsvägledning för prompt
  och filåterställning. Ingen ny agent, lagrad owner eller pipelinefas.

Instruktioner och katalogförvaltning följer dossierkontraktet och författarmallen ovan.
”Bygg integrationer” och 480-teckengränsen per vald instruktionssektion behålls.

## Verifiera generering

Logg efter prompt som behöver en capability:

```text
[orchestrate] dossiers_selected { count: 1, byCapability: { payments: ["stripe-checkout"] } }
```

Oupplöst capability → `dossier_capability_unresolved`. Saknad required env →
`[UNCONFIGURED …]` i `## Available Dossiers`. Detaljer i
[`dossier-selection-flow.md`](dossier-selection-flow.md).

## Vanliga filändringar

| Vad | Var |
|---|---|
| Capability LLM kan deklarera | `src/lib/builder/site-brief-generation.ts` |
| Urval | `src/lib/gen/dossiers/select.ts` |
| Prompt-render | `src/lib/gen/system-prompt/sections/dossiers.ts` |
| Schema + runtimevalidering | `docs/schemas/strict/dossier.schema.json` + `src/lib/gen/dossiers/validate-manifest.ts` + `types.ts` |
| Backoffice | `backoffice/pages/dossiers.py` (+ `dossiers_lib/`) |
| Statusord | `src/lib/builder/dossier-overview.ts` |

**Inga embeddings** i dossier-urvalet (deterministiskt). Scaffold-pick använder
fortfarande embeddings — separat system.
