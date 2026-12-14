# Dossier system (v2)

**Status:** Active. Replaces `dossier-format.md`, `dossier-promotion-flow.md`, and `dossier-pipeline-roadmap.md` (archived 2026-04-20). Schema: `docs/schemas/strict/dossier.schema.json`. Runtime: `src/lib/gen/dossiers/`.

## TL;DR

A dossier is a **reusable building block** the codegen LLM can drop into a generated site. The pipeline is **deterministic and capability-driven**: the brief declares which capabilities the site needs (`payments`, `auth`, `ai-chat`, `pricing-section`, …), and each capability resolves to exactly one dossier (or none).

**Dossiers are NOT templates.** "Templates" (= v0-mallar, the Blob-backed gallery on `/templates` / the Mallar tab) are complete sites imported verbatim — a separate system with its own categories and thumbnails (see `docs/architecture/templates.md`). Dossiers have neither. The similarly-named `_template_refs/dossier-references/` — a sibling folder outside the checkout — is dossier-curation input, not gallery content.

No embeddings. No fuzzy matching. No category boost. No domain veto. What the brief asks for is what gets injected.

## Two classes (path-encoded)

```
data/dossiers/
  hard/<id>/manifest.json   # declared provider/integration coupling (Stripe, OpenAI, Postgres, analytics)
  soft/<id>/manifest.json   # no declared integration provider/secret; npm + public keyless resources allowed
  _index/capability-map.json   # generated view: capability → [ids] + groups (dossier-grupp)
```

| Class  | When to use                                                                                                                                                            | Behavior                                                                                                                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hard` | Declares a coupling to an external provider/service or its integration-runtime contract. It may have secrets, public config, SDK/server files, or a client-only provider integration. | Selection marks `configured: true\|false` per project (see the selection algorithm below). Missing values follow the dossier's enforcement contract; `demoDescription` says what its code does without them. `hard` does **not** by itself mean "requires F3". |
| `soft` | No declared integration provider/account/secret. npm dependencies, local files, and public keyless resources are allowed.                                                              | Always considered configured.                                                                                                                                                                                 |

### Provider identity and ownership

Every `hard` manifest must declare a non-empty `providers` array; `soft`
manifests must omit it. The values are canonical provider identities such as
`stripe`, `openai` or `postgres`.

The ownership hierarchy is strict:

1. `manifest.json` owns provider → exact dossier ids/capabilities, env
   enforcement, files, exports and verification status.
2. `src/lib/gen/dossiers/registry.ts` exposes the generated runtime projection.
   Exactly one matching dossier is `unique`; more than one is `ambiguous` and
   must not be selected implicitly.
3. `src/lib/integrations/registry.ts` supplies generic provider metadata only
   when no unique dossier contract exists.
4. `agent-tools.ts` derives its provider enum from that registry plus the
   manifest provider catalog; it is never a separately maintained owner.

Do not infer provider ownership from dossier ids, npm dependencies,
capabilities or integration categories. Thus `stripe` resolves uniquely to
`stripe-checkout`, while a bare `openai` approval remains generic until an
exact capability/dossier is known.

Hard dossiers whose runtime crashes on missing/placeholder keys should additionally **key-gate themselves in the shipped files** — e.g. `clerk-auth/components/middleware.ts` only constructs `clerkMiddleware` when the keys are structurally valid and otherwise degrades to `NextResponse.next()` (placeholder keys must never 500 the whole preview). The `configured` flag from selection is a prompt signal, not a runtime guard — it is never wired to any gate.

## Grupper (presentations-lager)

Grupper är UI-rubriker för backoffice och builderns Byggblock-panel — inte en
ny schemadimension. Trenivåmodellen: **Grupp** (UI-rubrik, styr aldrig
selektion) → **Capability** (exakt funktion, styr dossier-val enligt
selektionsalgoritmen ovan) → **Dossier/provider** (implementation; flera per
capability, en är default via `defaultForCapability`). Grupp härleds från
capability via kanonisk mappning i
[`src/lib/builder/dossier-groups.ts`](../../src/lib/builder/dossier-groups.ts)
(`resolveDossierGroup`) — inget nytt manifestfält, ingen runtime-/selektionspåverkan.
Aktuell capability→grupp-vy:
[`docs/generated/capabilities.generated.md`](../generated/capabilities.generated.md).

| #   | Grupp-id       | Svensk label        | Capabilities                                                                 |
| --- | -------------- | ------------------- | ---------------------------------------------------------------------------- |
| 1   | `data-content` | Data & innehåll     | `database`, `reading-progress`, `content-comparison`, `record-csv-export`, `local-text-draft`, `data-table`, `markdown-content` |
| 2   | `auth`         | Inloggning & konton | `auth` (clerk-auth default, supabase-auth leverantörssyskon), `password-requirements` |
| 3   | `commerce`     | Betalning & handel  | `payments`, `product-comparison` |
| 4   | `contact`      | Kontakt & utskick   | `contact-form`, `newsletter-subscribe`, `booking`, `qr-code`                            |
| 5   | `ai`           | AI                  | `ai-chat`                                                                    |
| 6   | `search-maps`  | Sök & karta         | `site-search`, `map-display`, `command-palette`                              |
| 7   | `media`        | Media & galleri     | `gallery-lightbox`, `carousel`, `media-storage`, `video-embed`, `before-after-slider`                              |
| 8   | `interactive`  | Interaktivt & 3D    | `visual-3d`, `physics-3d`, `physics-2d`, `scroll-story`, `spatial-canvas`, `interactive-game`, `dashboard-charts`, `theme-toggle`, `motion`, `animated-logo` (SVG default, Lottie och Rive som syskon) |
| 9   | `ops`          | Drift & mätning     | `analytics`, `cookie-consent`                                                |
| 10  | `other`        | Övrigt              | (fångstnät för omappade capabilities)                                        |

**Fallback-principen:** garantin gäller **per dossier**. Runtime använder
alltid den _valda_ dossierns egen kod — väljs en icke-default provider via
`relevanceKeywords` (t.ex. "logga in med supabase" → `supabase-auth`) är det
den dossierns beteende utan nyckel som gäller. Därför ska **varje** hard-dossier
som deklarerar env-nycklar beskriva det beteendet i fältet `demoDescription`
(svensk fritext som kunden ser och modellen får).

**CI-invariant:** varje hard-dossier med minst en `envVars`-post har en
icke-tom `demoDescription`, och varje hard-capability har exakt en upplösbar
default-dossier. Kontrollen är CI-blockerande via `npm run dossiers:validate-all`
och implementeras av `findMissingDemoDescriptions()` i
[`validate-manifest.ts`](../../src/lib/gen/dossiers/validate-manifest.ts).
En nyckelfri hard-dossier (t.ex. `vercel-analytics`, `envVars: []`) behöver
ingen beskrivning, så den tidigare capability-breda undantagslistan behövs inte.
Default-upplösningen är avsiktligt **strängare än runtime-selektionen**: CI
godkänner den enda dossiern med `defaultForCapability: true`, eller — om ingen
är flaggad — capabilityns _enda_ dossier. Flera hard-dossiers utan flaggad
default är ett CI-fel här, medan `select.ts` i det läget tyst väljer första
dossiern i id-ordning; flera _flaggade_ defaults ägs av
`defaultForCapability`-unikhetskontrollen. **Obs:** detta är en
metadata-invariant — beteendegarantin (monterar utan krasch, känner igen
placeholders, gör inga riktiga provider-anrop, visar ärlig notis) är ett
acceptanskriterium som ägs av detta kontrakt och bevisas med tester (t.ex.
`dossier-config-fallback.test.tsx`), inte med manifestfält. Nya behov blir nya
capabilities i en befintlig grupp, inte en ny grupp.

## Tre oberoende axlar (läs denna innan du drar en slutsats om en dossier)

Systemets vanligaste feltolkning är att de tre fakta nedan svarar på
varandra. Det gör de inte — **inget av dem kan härledas ur något av de andra.**

| Axel                                     | Frågan den svarar på                                         | Kanonisk ägare                                                                                                   | Var användaren ser den                                                          |
| ---------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| **Kopplad / Fristående** (`hard`/`soft`) | Har manifestet en deklarerad provider-/integrationskoppling, eller saknar det sådan provider och konfiguration? | mappen `data/dossiers/{hard,soft}/`                                                                              | Badge på varje rad i Byggblock-panelen + `Klass`-kolumnen i backoffice          |
| **Utan nyckel** (`demoDescription`)      | Vad gör blockets egen kod _utan livekonfiguration_?          | svensk fritext i manifestet på den **valda** dossiern                                                            | Rad i den expanderade raden ("Utan nyckel: …") + kolumn i backoffice            |
| **Byggs i integrationssteget**           | Måste den riktiga integrationen byggas i ett eget steg?      | [`dossierRequiresF3()`](../../src/lib/gen/dossiers/types.ts) — `enforcement: "build"` **eller** `role: "server"`; Design-muten avgör nästa steg i katalogen | Badge "Kräver integrationsbygge" i panelens båda flikar + kolumn i backoffice  |

Konkreta kombinationer som visar oberoendet:

| Dossier            | Kopplad? | Utan nyckel | Integrationssteget? | Varför                                                                                       |
| ------------------ | -------- | ----------- | ------------------- | -------------------------------------------------------------------------------------------- |
| `stripe-checkout`  | Ja       | ärlig demonotis | Ja         | Serverfil (`/api/checkout-session`) — inte nyckeln; `STRIPE_SECRET_KEY` är `feature-runtime` |
| `clerk-auth`       | Ja       | ärlig demonotis | Ja         | Serverfil (middleware) — inte nycklarna; båda Clerk-nycklarna är `feature-runtime`          |
| `vercel-analytics` | Ja       | — (inga nycklar) | **Nej** (men uppskjuten i Design)   | Inga egna env-nycklar (`envVars: []`) + bara klientfil; F2-policyn mutar ändå analytics (`F2_MUTE_POLICY_ONLY_CAPABILITIES`) så den inte injiceras i designläget; self-disable utan hosting-token |
| `calcom-booking`   | Ja       | ärlig demonotis | **Nej**    | Publik event-path med `feature-runtime` + bara klientfil; riktig kalender körs direkt medan saknad config ger ärligt demoläge |
| `embla-carousel`   | Nej      | —        | Nej        | Fristående; npm-paket + lokal komponentfil                                                    |

Följden av detta: **läs aldrig av "Kopplad" som "kräver integrationsbygge"**,
och läs aldrig av `demoDescription` som en fas-signal. Vokabulären ägs av
[`src/lib/builder/dossier-axes.ts`](../../src/lib/builder/dossier-axes.ts)
(produkt-UI). Kurator-UI speglar orden via
[`backoffice/pages/dossiers_lib/`](../../backoffice/pages/dossiers_lib/)
(`constants.py` / `labels.py` — fasaden `dossiers.py` är bara re-export).
F3-kravet speglas också som `buildServerRequirement` i
[`capability-map.json`](../../data/dossiers/_index/capability-map.json).

### Härledd livscykelvy för Byggblock-panelen

[`resolveDossierLifecycle()`](../../src/lib/gen/dossiers/lifecycle.ts) är den
rena ägaren av panelens sex interna statusar: `instruction-selected`,
`planned`, `self-contained`, `blocked-build`, `built-demo` och `built-live`. Routens adapter laddar och
normaliserar bevisen; resolvern gör ingen DB-, registry- eller filläsning.

Detta är **inte** en ordnad state machine. Följande bevis förblir separata:

| Bevis                     | Betydelse                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `pending`                 | Exakt dossier-id är uppskjutet från F2 och saknar ännu leveransbevis.                                                                      |
| `configured`              | Alla `required`-nycklar har riktiga projektvärden. Detta är fortfarande bara selectionens promptsignal.                                    |
| `detected`                | En filhärledd Tier3-requirement överlappar dossierns env-yta; `null` betyder att specen inte kunde härledas.                               |
| `serverEvidenceSatisfied` | Alla manifest-serverfiler finns, en modellbyggd API-route bevisar kopplingen, **eller** dossiern saknar en server-yta som behöver bevisas. |

Statusprecedensen är beteendebevarande:
`pending → planned`; ingen F3-yta → `self-contained`; ingen matchad requirement
→ `planned`; readiness saknar build-nyckel → `blocked-build`; annars avgör
riktiga build-/feature-runtime-värden och serverfilbevis `built-demo` kontra
`built-live`.

`overviewStatus` är endast panelens reporting-projektion. Modellbyggd kod kan
ge `built-live` utan exakt manifestbaserad dossieridentitet; statusen får därför
aldrig återanvändas som readiness-, deploy-, installations- eller
versionsverifieringsbevis.
Exakt filnärvaro ägs fortsatt av `resolveDossierIdsPresentInVersion` och används
uppströms av pending-/modellbyggd-logiken; den skickas inte genom
`resolveDossierLifecycle()` som ett oanvänt echo-fält. Produkt-UI visar de sex
utfallen genom `DOSSIER_CUSTOMER_LEVEL`
([`dossier-overview.ts`](../../src/lib/builder/dossier-overview.ts)):
`instruction-selected`/`self-contained` → **Ingår direkt**, `planned` →
**Planerad**, `built-demo` → **Demo**, `built-live` → **Live** (konfigurerad:
nycklar och kodevidens) och `blocked-build` → **Nyckel krävs** som eget besked.
Inget av orden är ett kvitto på ett lyckat externt provideranrop.

Versionsverifiering hör **inte** till denna per-dossierprojektion. RenderGate/
ReleaseGate och revisionsmatchning kvitterar hela versionssnapshoten; att
projicera det som `verified: boolean` på varje dossier skulle skapa falsk
precision. Katalogfältet `lastVerified` är acceptansdatum när `verificationStatus` är
`accepted`. För `unverified` är samma obligatoriska datum endast import-/
kureringsdatum och ska aldrig visas som acceptans- eller versionskvitto.

### F2/F3-gräns: dossier-kontraktet är signalen (kanonisk)

Samma dossier kan spänna över F2 och F3 — det är inte två separata dossiers och det finns ingen extra `hard/soft/visual`-taxonomi som styr fasen:

- **F2 (design)** renderar en klient-/demo-/placeholder-safe version (visuell mockup).
- **F3 (integrations)** installerar den riktiga provider-/serverkoden; env-enforcement avgör om ett riktigt värde krävs före build eller om demo/self-disable får leva vidare.

**Kanonisk signal i dagens kod** för "kräver F3" är dossierns eget kontrakt, via helpern [`dossierRequiresF3()`](../../src/lib/gen/dossiers/types.ts) (enda källan). Två regler:

1. **Env-kontrakt:** en `envVars`-post med `enforcement: "build"` (default när `enforcement` utelämnas). Ingen levererad dossier har i dag `build`-enforcement: alla (Clerk, Stripe, OpenAI, DB, e-post …) är `feature-runtime`/`warn-only` och degraderar via sitt beteende utan nyckel (`demoDescription`) i stället för att blockera. Utan Clerk-nycklar är skyddade routes öppna i demoläget. En `build`-nyckel skulle göra dossiern F3-relevant via env-vägen, och readiness blockerar bara om både ett riktigt projektvärde och en katalog-godkänd placeholder saknas. Regeln finns kvar för framtida dossiers och testas med en testmockad dossier.
2. **Server-yta:** en `files[]`-post med `role: "server"` — dossiers som skeppar backend-wiring (API-route, middleware, server-config) hör till F3 även utan build-secret. Exempel: `resend-contact-form` (alla nycklar `feature-runtime`, men `/api/contact`-routen importerar `resend` som F2:s SDK-deny-lista strippar) och `mailchimp-newsletter`. I F2 renderas formuläret som visuell mockup enligt F2-kontraktet i `session-contracts.ts`; mejl/prenumeration aktiveras först i F3 ("Bygg integrationer").

[`getF3RequiredCapabilities()`](../../src/lib/gen/dossiers/registry.ts) räknar upp de capability-nycklar vars dossier kräver F3. [`getF2MutedIntegrationCapabilities()`](../../src/lib/gen/dossiers/f2-mute.ts) äger F2-mute-listan: samma mängd i union med policy-residualen `{analytics}` (icke-secret, server-fri integration som ändå ska F2-mutas, per [`env-flow-f2-mute`](../../.cursor/rules/env-flow-f2-mute.mdc)). Capability-filtret (`orchestrate/capability-prompt-filter.ts`) läser den listan. Design-kontraktets SDK-spärr (`tier3-sdk-deny.ts`) härleder mängden på egen hand ur samma två byggstenar (`dossierRequiresF3` och policy-residualen); ett test (`tier3-sdk-deny.schema.test.ts`) låser att spärren täcker varje paket i den mutade mängden och att `calcom-booking` inte spärras. Ingen av dem har något undantag för att prompten ber om integrationen, och Build Intent-blocket (`resolveBuildIntentRules` i `src/lib/gen/intent-guidance.ts`) följer samma steg: i Design lovar det varken «unless explicitly requested» eller API-routes. Gränsen dras per capability: kräver **en** dossier i en capability integrationsbygge mutas hela capabilityn, även för syskon som inte gör det. En dossier utan `build`-nyckel och utan serverfil (t.ex. `calcom-booking`: en `feature-runtime`-nyckel och bara en klientfil) är alltså **fullt F2-användbar**, så länge dess capability inte står i policy-residualen och ingen syskondossier i samma capability kräver integrationsbygge. Utöka gränsen i helpern om ett framtida fall behöver det — inte via en ny per-dossier-flagga eller separat hårdkodad lista.

### Utan nyckel (`demoDescription`) — vad en hard-dossier gör utan livekonfiguration

`demoDescription` är svensk fritext i manifestet: vad dossierns egen kod gör när
en nyckel saknas eller är en preview-stub (t.ex. "Chatten strömmar ett
förberett demosvar tills OpenAI-nyckeln är sparad."). Fältet styr ingen
runtime-logik. Det visas i Byggblock-panelen ("Utan nyckel: …") och blir en
promptrad till codegen-modellen så att den behåller den inbyggda fallbacken i
stället för att hitta på en egen. Det ersätter det tidigare `mock`-enumet
(`canned`/`seed`/`success`/`visual`/`none`), som bara gav prompttext, en
UI-etikett och en valideringsregel (beslut 2026-12-03).

Fallbackkoden följer med dossiern och kan fortsatt visa demo/setup i
Integrationer eller en publicerad sajt när enforcement tillåter och riktig
konfiguration saknas. Designlägets deterministiska env-stubbar är
**preview-only**: de persisteras aldrig till `projectEnvVars` och når aldrig
deploy. Kataloggodkända placeholders kan hålla build/preview körbar men är
aldrig livebevis. En dossier som fått en _riktig_ primärnyckel men saknar en
riktig sekundärkonfiguration tar den ärliga setup-vägen (t.ex.
`resend-contact-form`: riktig `RESEND_API_KEY` men saknad/placeholder
`EMAIL_FROM`/`CONTACT_EMAIL_TO` → `503 email-not-configured` +
`IntegrationConfigNotice`), aldrig ett riktigt anrop med fejkad config.
Export/deploy strippar den pipeline-ägda `.env.local`; riktiga `projectEnvVars`
hanteras separat av runtime/deploy. Aktuell katalog:
[`docs/generated/dossiers.generated.md`](../generated/dossiers.generated.md).

## Byggläge och blockstatus

Beslut 2026-12-03. Kund, Sajtagent och ny prompt- och UI-text använder ett
ordförråd. F2/F3, `fidelity2/3`, tier 2/3, `designPreview`/`integrationsBuild`
och `f2Disposition` är kodidentifierare eller legacy-alias, inte ord i ny text.

| Axel | Ord | Kod |
|---|---|---|
| Byggläge | **Design** · **Integrationer** | `stage: "design" \| "integrations"` i BuildSpec, `lifecycle_stage` på versionen |
| Blockstatus | **Planerad** · **Demo** · **Live**, plus **Ingår direkt** för block utan leverantörsbygge och **Nyckel krävs** som eget blockerat besked | `DOSSIER_CUSTOMER_LEVEL` i `src/lib/builder/dossier-overview.ts` över de sex interna utfallen i `src/lib/gen/dossiers/lifecycle.ts` |
| Byggs | **direkt** eller **i integrationssteget** | `dossierRequiresF3()` och Design-muten (`getF2MutedIntegrationCapabilities()`), aldrig Kopplad/Fristående |

### Vad demo betyder

Ordet ”demo” används om fem olika saker. Skriv ut vilken som avses:

| Betydelse | Term |
|---|---|
| Produktytan `/demo` (Byggdemon) | `/demo`-ytan |
| Förhandsvisning av kundens sajt (`previewUrl`, fältet `demoUrl`) | Preview-yta / förhandsvisning |
| Dossierkodens eget beteende utan nyckel (manifestfältet `demoDescription`) | leverantörssimulering |
| Designlägets attrapp (`data-demo-only`) för ett block som byggs i integrationssteget | attrapp |
| Blockstatusen `built-demo` | blockstatus **Demo** |

Blockstatusen **Live** betyder konfigurerad: de nycklar som krävs är sparade och
integrationskoden finns i versionen. Att ett anrop till leverantören fungerar
kräver separat bevis.

## Two code-fidelities (per-dossier default + per-file override)

| Fidelity     | When                                                                                                                | Effect on prompt                                                                                                                                              |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verbatim`   | Integration glue where paraphrasing breaks the integration: webhook signing, OAuth callbacks, SDK init, middleware. | The file is rendered into the system prompt under `## Dossier Files To Emit Verbatim`. The codegen LLM **must** emit it byte-exact in its CodeProject output. On follow-ups, a server/shared file with a contract line renders as that line under `## Dossier Files Installed Automatically` instead, and the LLM must not emit it (see the prompt blocks below). |
| `rewritable` | UI components, layout patterns, render glue the LLM should adapt to the project.                                    | The file is described via compact manifest-derived guidance in the prompt (see `promptInstructionMode` below) and the codegen LLM may paraphrase freely.      |

The dossier-level `codeFidelity` is the default. Individual files can override via `files[].injectionMode`.

**Verbatim enforcement is two-layered.** The prompt block is layer 1; layer 2 is post-merge in [`verbatim-policy.ts`](../../src/lib/gen/dossiers/verbatim-policy.ts), called from `finalize-merge.ts`. Selected installations use canonical source bytes. Existing hard/provider-coupled core uses a request-local snapshot of its actual previous, exact-path effective-verbatim files, including readable empty files. Positive SDK evidence or exact canonical protected bytes support preservation; canonical bytes are not installed/live-provider evidence. An occupied divergent protected core without either proof is also preserved, but requires migration review rather than a guessed replacement. Existing foreign-/multiple-provider holds remain in force, and explicit removal wins before preservation. Rewritable and missing files are not captured or seeded. Selected and preserved output claims are checked together before mutation. Previous bytes are restored before the first cross-file checker and asserted after fixers, repair passes and preflight; preserved drift fails closed instead of being hidden by a later restore. On follow-ups, already-present verbatim files render as pointers under `## Dossier Verbatim Files Already in Project`.

### Version promotion, restore and repair

The migration guard must run before promotion and repair acceptance, even when
cached quality evidence is green. Explicit removal is evaluated against the
candidate files: canonical dossier presence and direct dependency plus production
AST evidence must not still prove a removed capability. The current pre-repair
files may contain that removed integration when the candidate has removed it.
Absent legacy removal fields mean no removals; present malformed fields are
unavailable evidence, not an empty set. Capability identity remains exact:
Supabase authentication is not Supabase database access.

Provider comparison uses exact dossier capability, falling back to the existing
integration-kind capability for positively detected non-dossier methods.
Adding the first positive dependency/runtime proof is evidence recovery, not
a provider migration. Replacing or erasing an already proven provider, or
introducing multiple candidate providers for one capability, remains a hold.
Core-preservation and explicit-removal guards still apply independently;
canonical protected bytes never become installed/live-provider proof.

Normal promotion and repair compare-and-set bind the exact files, `edit_kind`
and full chat orchestration snapshot, including removal fields. An immutable
`edit_kind="restore"` instead scopes immediate readiness/promotion to that
version's actual files, not a later chat provider choice; its CAS still binds
the files and edit kind. Conflicting actual provider cores remain a hold.
Restore does not rewind the chat's provider plan or approval/removal history.
Later F3/follow-up retains the current conversation's explicit choices; a
provider change needs an explicit migration decision, not silent replacement.

An inspected migration/removal hold returns `integration_migration_required`.
Manual repair acceptance reports HTTP 409 with that code, pending repair intact
and `retryable: false`; it must not report "no pending repair" or add
`Retry-After`. Timeout autoaccept does not accept the held repair. A successful
fresh read is authoritative, even at the same file revision. Only a proven
typed hold may use an exact blocked projection when readback is unavailable;
an ordinary no-op with unavailable readback keeps the original row unchanged.
Lease unavailability remains retryable HTTP 503; genuine write,
schema and security errors are not converted into a migration hold.

A deterministic hold must be authorized under the same locked row, lease and
compare-and-set authority as its inspected decision, including the exact
files, edit provenance and applicable raw chat context. A lease/CAS miss stays
a retryable no-op, not a non-retryable migration result. Applied holds persist
draft/pending with a current-revision marker in the existing verification
summary and leave repair payload/availability untouched. No new lifecycle
state or installation ledger is introduced. The stale watchdog must not fail
an active current-revision hold by age alone.

An applied hold or decision-context no-op stops the old repair loop immediately,
without another paid repair pass or a stale failure/clear. Context retry is
bounded and requires an authoritative current, nonterminal, unheld version.
An exhausted retry may settle a still-current verifying/repairing row to
retryable pending only under its exact row-state/files/summary CAS and lease;
existing repair payload and availability must remain untouched. Terminal,
held or newly changed rows are no-ops. After a proven settlement write,
optional readback failure must not turn pending into verifier failure;
write/schema/security errors retain their error contract. Manual deploy repair maps the stopped
hold through the existing readiness-unavailable outcome, not an ordinary
failed-repair result.

Both status and version history project the durable hold as the existing
blocked status, overriding an empty or older terminal bus. The status read is
HTTP 200 with a typed blocked reason, never fabricated done/failed; quality-gate
and manual repair keep their actionable HTTP 409 contract. Client polling and
resume stop only for that explicit non-retryable hold. Ordinary blocked states,
transient failures and busy leases keep their existing retry behavior.

### Canonical file paths and collision policy

[`resolveDossierFilePath()`](../../src/lib/gen/dossiers/output-path.ts) owns the portable dossier source path, its mapped generated-project output path and its NFC-normalized, lower-case ownership identity. Manifest validation, registry reads, prompt rendering, restoration and acceptance materialization use this same contract. Paths must be relative and portable; traversal segments, reserved device names, unsafe separators and scaffold-reserved output paths are rejected. Every manifest path segment must already equal its JavaScript `trim()` result: leading or trailing whitespace, including NBSP and BOM/FEFF, is rejected before mapping rather than silently trimmed. After mapping, the output must pass the existing [`validateFilePath()`](../../src/lib/gen/security/path-validator.ts) owner: at most 200 characters, an allowed root and supported ASCII path characters, without blocked segments. Internal spaces and Unicode names are therefore rejected rather than admitted and silently sanitized by the parser. This does not change the general generated-project parser or its security policy. Accepted source and output paths are stable under the generated-project normalizer, so reconciliation cannot lose canonical ownership and seed duplicate files. Reservation includes the canonical [`SCAFFOLD_PROTECTED_PATHS`](../../src/lib/gen/scaffolds/protected-paths.ts) owner and rejects both exact aliases and file/directory ancestors or descendants of a reserved file. Exact `CONIN$` and `CONOUT$` are also reserved [Windows console device names](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-createfilea#consoles); unlike the standard DOS device names, that rule does not classify their extension variants as console devices. Literal Next.js catch-all segments, route groups and parallel-route slots remain valid. The strict schema enforces the path's basic format; the TypeScript validator additionally enforces mapping and cross-file semantics. Capability-map freshness fingerprints both the dossier path owner and the reused generated-project path validator.

Aliases and file-versus-directory ancestor conflicts within one manifest are invalid in both source paths and mapped outputs. Source checks are per dossier root, not across physically separate dossier directories, and do not impose a global case restriction. Dossiers actually selected together cannot claim divergent contents, different literal output paths under one ownership identity, or conflicting file/directory ancestors; exact-output, byte-identical shared helpers are allowed. Prompt rendering and verbatim restoration reject conflicts before producing a partial prompt or mutating the supplied file list. Acceptance materialization permits a dossier to overlay an exact literal scaffold path, but rejects different spellings under the same portable identity and file/directory conflicts with the scaffold or already-materialized files before inserting them. The same generated-project path normalizer identifies leading-slash, separator and `./` aliases without resolving traversal. Multiple generated aliases of a selected dossier path are rejected before restoration. A single generated alias is restored to the canonical output spelling, without overwriting rewritable content.

Before cross-file import repair, dossier-owned renames update only AST-verified local module-specifier literals, including string-literal `declare module` augmentations. The importer path is normalized before extension gating, parser selection and parse validation, so accepted spelling repairs cannot skip their imports. Existing exact module resolution takes precedence over portable alias matching; package imports and augmentations, wildcard declarations, ordinary strings and comments are untouched. Relative imports and local augmentations also preserve their target when the importing file moves. Ambiguous targets or unsafe rewrites fail before mutation. Selected installations retain canonical restoration; preserved previous cores are asserted without post-fixer restoration. If the post-removal import pass would mutate readable verbatim code, finalization fails closed instead of shipping a rewritten integration or silently restoring a dangling canonical import.

Ownership identity is not functional presence evidence: a dossier's server files must still exist at the exact canonical path on Linux. Persisted version paths are compared literally, without trimming or normalizing separators, prefixes, case or Unicode composition. Lifecycle server evidence uses the same literal comparison; its alternative model-built API-route heuristic also rejects noncanonical path spellings and dot/traversal segments. Declaration uniqueness, scaffold ownership and explicit dossier removal use portable identity so case/Unicode aliases cannot falsely identify a provider or evade cleanup. A readable zero-byte source is valid: its path is canonicalized, an omitted file is seeded, and verbatim drift is restored to zero bytes; present rewritable content is still preserved. The existing fallback for a single unreadable canonical source (`null`, not an empty string) remains unchanged; it is not new provider-acceptance evidence.

## Capability surface ownership (one owner per capability)

A dossier that `exposes` a UI component owns that capability's surface. When a follow-up adds such a dossier to a project whose previous version does **not** contain the exposed component, `renderDossierBlocks` emits `## Capability Surface Ownership` (`src/lib/gen/system-prompt/sections/dossiers.ts`): the dossier's component, its import specifier and its server route are named, and the model must pick **adapt** (point the existing surface at the dossier's route) or **replace** (make the dossier component the owner) — never leave two live.

The block is emit-time prevention, which is the part the pipeline can guarantee: follow-up merge (`mergeVersionFilesWithWarnings`) carries previous files forward, and the only deterministic deletion path is `removeExplicitlyRemovedDossierFiles`, which drops dossier-owned paths for dossiers the user explicitly removed. So the contract tells the model to stop _calling_ the competing endpoint rather than to delete it, and `runProjectSanityChecks` flags any component still pointing at an API path no route handler serves (Advisory).

## Manifest schema (7 common required + class rule)

```json
{
  "$schema": "../../../../docs/schemas/strict/dossier.schema.json",
  "id": "stripe-checkout",
  "demoDescription": "Betalknappen visas. Utan Stripe-nyckel öppnar den en ärlig demonotis och ingen betalning görs.",
  "label": "Betalning — Stripe",
  "capability": "payments",
  "providers": ["stripe"],
  "codeFidelity": "verbatim",
  "complexity": "medium",
  "defaultForCapability": true,
  "summary": "Hosted Stripe Checkout for ONE-TIME payments. …",
  "envVars": [
    {
      "key": "STRIPE_SECRET_KEY",
      "required": true,
      "enforcement": "feature-runtime",
      "purpose": "API auth",
      "setupUrl": "https://docs.stripe.com/keys"
    }
  ],
  "dependencies": ["stripe"],
  "files": [
    { "path": "components/checkout-button.tsx", "role": "client", "injectionMode": "verbatim" },
    {
      "path": "components/integration-config-notice.tsx",
      "role": "shared",
      "injectionMode": "verbatim"
    },
    {
      "path": "components/api/checkout-session/route.ts",
      "role": "server",
      "injectionMode": "verbatim"
    }
  ],
  "exposes": [
    { "name": "CheckoutButton", "type": "component", "import": "@/components/checkout-button" }
  ],
  "lastVerified": "2026-04-20",
  "sourceRepoUrl": "https://github.com/..."
}
```

| Field                   | Required                   | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | ✓                          | Kebab-case, must match the directory name.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `label`                 | ✓                          | Human label for backoffice.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `capability`            | ✓                          | Single kebab-case capability (matched against `brief.requestedCapabilities`).                                                                                                                                                                                                                                                                                                                                                                                           |
| `providers`             | hard: ✓ · soft: forbidden  | Canonical provider identities this dossier implements. One or more for `hard`; omit for `soft`. Multiple matches for the same provider are intentionally ambiguous and require an exact capability/dossier selection.                                                                                                                                                                                                                                                   |
| `codeFidelity`          | ✓                          | `verbatim` or `rewritable` (default for files).                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `complexity`            | ✓                          | `simple` / `medium` / `advanced`.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `summary`               | ✓                          | 1-3 sentences. Used in prompt + backoffice.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `lastVerified`          | ✓                          | ISO date YYYY-MM-DD for the latest completed human acceptance pass; for an explicitly `unverified` draft it remains only the imported source date. Cadence is owned by `config/dossier-verification-policy.json`.                                                                                                                                                                                                                                                       |
| `verificationStatus`    | ✓ (`dossiers:validate-all`) | `"accepted"` or `"unverified"`. `accepted` requires an evidence record in `data/dossiers/_evidence/<id>.json` (see **Re-verification and acceptance evidence**); everything else is `unverified`, which always fails the dedicated evidence/freshness gate regardless of date. The runtime registry still loads a manifest without the field; CI rejects it. All new AI/backoffice drafts are written as `unverified`. |
| `defaultForCapability`  | optional (default `false`) | Tie-breaker when two dossiers share the same capability.                                                                                                                                                                                                                                                                                                                                                                                                                |
| `relevanceKeywords`     | optional                   | Provider-specific keywords/phrases (max 12) marking an EXPLICIT ask for this dossier when several share one capability — e.g. `"supabase"` on `supabase-auth` under `auth`. A prompt hit overrides the `defaultForCapability` pick (Unicode word-boundary match, hyphen counts as part of the word). Keep high-precision; generic nouns belong in the follow-up capability vocabulary.                                                                                     |
| `envVars`               | hard: optional · soft: empty/omit | External configuration needed at runtime. Each entry takes optional `enforcement` (P31): `"build"` (default — requires a real value or catalog-approved placeholder for F3), `"feature-runtime"` (UI shows banner / popup at runtime, F3 reports as warning not blocker), or `"warn-only"` (component self-disables on empty value), plus optional `setupUrl` to an official provider page for obtaining that exact value. See [glossary](../architecture/glossary.md). |
| `dependencies`          | optional                   | npm packages added to `package.json`.                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `files`                 | optional                   | Files injected into the project. Per-file `injectionMode` overrides dossier `codeFidelity`.                                                                                                                                                                                                                                                                                                                                                                             |
| `exposes`               | optional                   | Symbols the codegen LLM may import.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `sourceRepoUrl`         | optional                   | Provenance pointer to the upstream implementation/reference. Never use it as the user's provider-setup link; that belongs on `envVars[].setupUrl`.                                                                                                                                                                                                                                                                                                                      |
| `notes`                 | optional                   | Curator-only free text (drafts from `dossiers:curate`); never reaches the prompt. Remove once validated.                                                                                                                                                                                                                                                                                                                                                                |
| `promptInstructionMode` | optional                   | How much of `instructions.md` reaches the prompt: `compact` (default — manifest-derived summary), `selected-sections`, or `full`.                                                                                                                                                                                                                                                                                                                                       |
| `demoDescription`       | optional (required for hard dossiers with `envVars`) | Swedish free text: what the dossier's own code does without live configuration. Shown in the Byggblock panel ("Utan nyckel: …") and given to the codegen model; drives no runtime logic. See **Utan nyckel** above. |
| `summarySv`             | optional                   | Swedish catalog description shown to END USERS (builder Byggblock panel + backoffice). Never reaches the codegen prompt — the English `summary` owns that surface. UI falls back to `summary` when omitted.                                                                                                                                                                                                                                                             |

## `instructions.md` template

Every dossier ships with a Markdown file. Five standard sections — CI (`dossiers:validate-all` via `validate-manifest.ts`) **requires** the first two (`When to use`, `How to integrate`) and treats the other three (`UX rules`, `Avoid`, `Verification`) as recommended warnings:

```markdown
# When to use

[1-3 bullets where this dossier is the right pick]

# How to integrate

[Numbered steps: import, env, mount-point]

# UX rules

[Feedback, validation, mobile, accessibility]

# Avoid

[Concrete don'ts that the LLM might naively try]

# Verification

[Manual smoke checks the developer can run]
```

Keep it **scaffold-agnostic** when the rule applies regardless of layout, and **scaffold-aware** when the integration depends on it (e.g. "if the scaffold has a sidebar, mount X there"). Avoid vague hedges.

## Selection algorithm

`selectDossiersForRequest(opts)` lives in `src/lib/gen/dossiers/select.ts`:

1. Read `requestedCapabilities` (from explicit option or `brief.requestedCapabilities`). When the caller COMPUTED the list (the F3 capability-scope in orchestrate passes `disableBriefFallback: true`), an empty list is authoritative — the brief fallback never resurrects speculative capabilities in F3.
2. Normalize and dedupe capability ids through `normalizeDossierCapabilityIds`. Legacy aliases remain: `supabase-auth` → `auth` (with a dossier PIN on `supabase-auth`, so the persisted id still means “Supabase specifically”) and `command-search` → `command-palette`. The helper does not inject implicit companion capabilities. It runs in both selection and `filterDossierCapabilitiesForPrompt`, keeping prompt and selection in lockstep.
3. For each capability, find dossiers via `getDossiersByCapability(cap)`.
4. If multiple match: a legacy alias PIN wins first (the persisted reason remains `dependency-pin` for compatibility); otherwise an explicit `relevanceKeywords` hit in `promptText` (when the caller supplies it — orchestrate passes the raw prompt) overrides the default, e.g. "logga in med supabase" → `supabase-auth` even though `clerk-auth` is the `auth` default. Otherwise pick the one with `defaultForCapability=true`, else the first by id-sort. Callers without a prompt (dep-completer backstop, snapshot re-selection) always get the capability default.
5. For hard dossiers, mark `configured: true|false` from the **current project's** stored env keys (`SelectDossiersOptions.configuredEnvKeys`, threaded from `getStoredProjectEnvVarMap`) — a hard dossier is `configured` only when all its required keys have a real stored value for that project. A caller that cannot supply a project env map (e.g. the dep-completer backstop) gets `configured: false` for every dossier with required keys; the platform `process.env` is never read, because Sajtmaskin's own keys would leak into user projects. The flag is a prompt-only signal, never wired to a gate.
6. Eagerly load `instructions.md` for selected dossiers.

### Providerkontrakt före injektion

`PlanContracts.integrations` är den enda beständiga ägaren av ett valt
providerbeslut. Ett kontrakt binder maskin-id (`providerKey`) till capability
(`dossierCapability`) och anger om valet är explicit, ett dossier-default eller
ett entydigt äldre val som bevarats som `legacy-preserved`.
Ett olöst val har `status: "unresolved"` och saknar `providerKey`; det hindrar
defaulten från att återkomma i en neutral uppföljning tills användaren gör ett
positivt val. Projektbevis härleds på nytt varje runda och märks därför inte som
användar-explicit. Äldre val utan provenance normaliseras bara när provider och
capability kan härledas entydigt (t.ex. NextAuth/Auth.js eller SQLite); ett
tvetydigt Supabase-label gissas aldrig som auth.

Före injektion jämförs provider och capability som ett par. Ett explicit
MongoDB-, Auth0- eller Swish-val får alltså aldrig dra in Postgres-, Clerk- eller
Stripe-dossiern. MongoDB/Auth0 går via den befintliga generiska F3/LLM-vägen;
en okänd provider utan säkert byggkontrakt stannar med 409. Dossierlösa metoder
som Prisma/Drizzle äger inte databasprovidern: Prisma-bevis stoppar den
konkurrerande Drizzle-dossiern, medan Postgres + Drizzle är kompatibelt. Samma
gräns gäller Stripe Elements mot den hosted, one-time Checkout-dossiern: ett
explicit Elements-val eller exakt paket + runtime-AST-bevis gör Checkout
context-only i stället för att installera en konkurrerande betalmetod.

Existerande projektkod räknas som positivt providerbevis bara när ett direkt
`package.json`-beroende sammanfaller med en parse-ren runtime-import/export,
global `require()` eller dynamisk import. Type-only-importer, kommentarer,
strängar, lokalt skuggad `require`, trasig syntax, test-/spec-/fixturematerial,
`.stories`-filer och segmenten `__mocks__`, `e2e` och `test-utils` samt bara
paketdeklaration är
okänt — aldrig acceptansbevis. Om flera providers bevisas för samma capability
blir valet olöst i stället för manifestordningsstyrt. Explicit providerbyte
tolkar riktningen även i `instead of`/`istället för`/`i stället för`; en separat
`and keep`/`och behåll`-instruktion ingår inte i källans borttagning.
Durabla F3-godkännanden filtreras mot befintliga provider-/capability-kontrakt:
en borttagen Supabase-databas får inte återkomma via ett tvetydigt provider-hint,
medan ett självständigt auth-kontrakt och dess capability/dossier bevaras.
Ingen ny separat godkännandeledger införs.

Lagrade filposter valideras atomiskt av `stored-code-files.ts` före inspektion:
en feltypad post gör hela underlaget otillgängligt, inte en filtrerad och
skenbart konfliktfri delmängd. Ett pending provider-id får capability från
sin exakta backing dossier först; utan backing används bara en entydig
providerregel. Flera kandidater väljs inte genom manifestordning.

Providerreglerna måste omfatta det SDK som katalogens kod faktiskt importerar,
inte bara providerns ursprungliga paket. Samma krav på direkt paketberoende
och positiv produktions-AST-import gäller varje deklarerad paketrot.

På filnivå blir en divergent befintlig kärna `context-only` när exakt
manifestbaserad filnärvaro och positiva provider-/capability-bevis visar att
den redan tillhör samma provider. Befintliga bytes bevaras utan kataloguppgradering
eller nya hjälpfiler. Även bevisade äldre kärnor under en capability som dagens
uppföljning inte nämner bevaras. En obevisad upptagen server-/verbatim-yta
blockerar; en byte-exakt kanonisk del får kompletteras med saknade filer och
rewritable UI förblir adapterbar. Bevisad annan provider eller flera providers
för samma capability ger migrationsspärr, aldrig automatisk source-radering.
Det gäller även dossierlösa mål. En redan känd Product Postcheck-/L6-hold
behåller sitt precisa besked utan en extra filläsning som kan maskera det.
Ett frisläppande verdict går däremot alltid vidare genom fil-, migrations-
och env-grindarna. Promotion, repair-acceptance inklusive timeout-autoaccept
och stale-green-återhämtning använder samma migrationsspärr vid den faktiska
statusövergången. Den låsta nuvarande filytan och eventuell repair-kandidat
prövas; UPDATE binds dessutom till samma fil- och providerkontraktsunderlag.
Oläsbara eller tomma versionsfiler är otillgängligt bevis, inte ett bevis på
att ingen migration behövs. Migrationshold och transienta kontextläsfel är
retrybara; verkliga skriv-/schemafel får inte döljas som vanliga väntetillstånd.
Bedömningen återhärleds från tidigare filer och befintliga kontrakt varje
runda; ingen ny beständig installationsledger. Explicit borttagning fortsätter
vinna, medan faktiskt delade aktiva claims skyddas. Detta är
kompatibilitets-/migrationsskydd, inte live provideracceptans. Känd dossierlös
MongoDB/Auth0 kan starta den befintliga generiska F3/LLM-vägen, men det är ett
startvillkor — inte bevis på full-stack-funktion eller liveacceptans. Bedömningen
är avsiktligt begränsad till katalogen, kända provider-/metodregler, exakta
paket + AST-importer och kanoniska kärnbytes; den är inte en allmän
kompatibilitetsanalys för godtyckliga stacks.

### Låsta filer i block utan paketbevis

En redan byggd sajt behåller de låsta (verbatim) filer den byggdes med; en
rättning i katalogen når den inte. För de flesta kopplade block bevisar ett
paket i `package.json` plus en runtime-import leverantören, så en äldre kopia
känns igen och bevaras. Ett block som anropar leverantören med `fetch` har inget
sådant paket (i dag `mailchimp-newsletter` och `visitor-counter`). Dess äldre
kopia känns bara igen så länge den är byte för byte katalogens nuvarande fil.
Ändras en av blockets låsta filer blir varje sajt som redan har blocket en
obevisad, avvikande kärna: versionsbyte, reparation och «Bygg integrationer»
stannar med `integration_migration_required`, som inte går att försöka igen
(`resolveExistingDossierCorePlan`).

**Regel:** ändra inte de låsta filerna i ett sådant block utan en
migreringsplan i samma PR, det vill säga ett sätt för redan byggda sajter att
känna igen eller uppgradera sin äldre kopia. `dossiers:validate-all` håller
fingeravtryck av filerna
([`unproven-provider-cores.ts`](../../scripts/dossiers/unproven-provider-cores.ts))
och fäller en ändring; vilka block som omfattas härleds ur manifesten och
`providerRules`, och ett test låser att härledningen och runtime ger samma svar.
Fingeravtrycket uppdateras bara i den PR som bär planen. Nya rewritable filer
och block med paketbevis omfattas inte. Den varaktiga lösningen, att katalogen
minns tidigare godkända versioner av varje låst fil, står i
[H13](../plans/active/2026-12-06-helhetsgranskning/aktiviteter/H13-dossier-inkoppling.md)
under «Uppföljning ur granskningarna».

### Version-presence union (reporting + gates)

Selection answers "what should THIS round wire"; the separate question "what is
IN this chat/version" is owned by `resolveSelectedDossiersWithVersionPresence`
(`version-presence.ts`): snapshot-derived selection ∪ dossiers whose files are
actually present in the version (all `role: "server"` files + at least one
distinctive, non-shared file; client-only dossiers need one distinctive file).
A **baseline path is never distinctive.** The scaffold fills in `lib/utils.ts`,
`app/layout.tsx` and the rest of `SCAFFOLD_FILES` for every project regardless of
selection, so a manifest that declares one of them would make its dossier look
built in every single site. The baseline set is
derived from `SCAFFOLD_FILES` plus every scaffold manifest's files in
`src/lib/gen/scaffolds/baseline-paths.ts` — derived, not hand-listed, so a new
scaffold cannot reopen the hole. Locked by `version-presence.test.ts`.

The dossiers panel route, the readiness route, `finalize-design`, the stream
route's F3 gate and the deploy env gate all read that union — never their own.
This matters because the snapshot's top-level `requestedCapabilities` is the
floor of the MOST RECENT round and legitimately SHRINKS after an F3 build (the
next design round re-mutes integration capabilities): that shrink is intended,
and file presence is what keeps a built integration visible/enforced through it.

**F3 pending-dossier contract + deterministic backstop (BB#f3det1).**
F2 persists both deferred capability ids (`mutedCapabilities`) and exact
provider-specific dossier ids (`mutedDossierIds`). `finalize-design` resolves
those ids, subtracts dossiers with actual version presence, and treats every
remaining id as real F3 work. It persists capability + exact dossier id as a
durable approval and starts the LLM/dossier round even when the dossier has no
required real build key. The generic button message therefore cannot swap a
provider sibling back to the capability default.

`selectedDossierIds` records generation intent, not delivery. After the merged
version has been saved, finalize derives `fileEvidenceDossierIds` and
`fileEvidenceCapabilities` from that final `files_json`; only this evidence (or
explicit removal) clears the corresponding pending entries.

An own `selectedDossierIds` array in stream metadata is authoritative, including
`[]`, unknown ids and partial matches. Finalize subtracts explicit removals and
uses the same resolved set for autofix dependencies and the actual file merge;
it never fills the remainder from capability defaults. Only an absent property
may replay older persisted requested capabilities. A present malformed value fails
closed before autofix or merge, rather than silently changing provider choice.

An exact-file integrations fork + ReleaseGate without codegen is allowed only
when **no pending dossier remains** and the existing file-derived build spec has
no reason to run a general LLM build. An APPROVE-continuation remains exempted
from the deterministic backstop in three cases:

1. **Uniquely dossier-backed provider, DOSSIER-ID granularity:** an approved
   provider maps via explicit `manifest.providers` to exactly one dossier whose
   files are not present in the parent (`resolveDossierIdsPresentInVersion`).
   Capability granularity is deliberately not used — a present sibling
   (`clerk-auth` under `auth`) must not satisfy an approved exact sibling id
   (`supabase-auth`). Persisted approval values that already contain an exact
   dossier id (for example `stripe-checkout`) remain accepted as explicit
   identities. `mongodb` is dossierless and takes the generic path (case 2).
2. **Dossierless or ambiguous / forced-generic provider:** a known provider with
   zero manifest matches (`posthog`, `google-analytics`) or forced-generic keys
   (`openai`, `supabase` via `FORCED_GENERIC_PROVIDER_KEYS` — intent-ambiguity
   even when registry-unique after parkings) is reported by
   `providerKeysWithoutBackingDossier` and goes through the GENERIC LLM path.
   It must never pick an arbitrary dossier sibling or take a deterministic
   exact-file fork that would ship the wrong/zero code. `postgres` injects
   `postgres-drizzle` deterministically.
3. **Durable snapshot capability**: a persisted `f3ApprovedCapabilities` entry
   (no provider identity to sharpen with) lacking file presence, compared at
   capability level.

Approvals resolve as marker `suggestedProviders` (else persisted snapshot
providers). On the exemption path the marker is consumed at the normal Phase B
persistence boundary; the consume-before-persist ordering (BB#f3det2) applies
specifically to the deterministic backstop branch — Phase B keeps its
pre-existing persist-then-consume semantics (lost race downgrades the round to
non-approval instead of 409, tracked as a P3 backlog note).

### Explicit capability removal

A follow-up such as "ta bort Stripe" is an explicit exception to the
can-only-grow floor. `detectCapabilityRemoval` emits the removed capability;
orchestrate then subtracts it from inferred flags, Deep Brief capability lists,
contracts, durable F3 approvals and dossier selection before codegen. The stream
meta carries both `removedCapabilities` and the file-evidenced
`removedDossierIds`, so finalize cannot resurrect the capability from a stale
`briefSummary`. Both `f3ApprovedCapabilities` and `f3ApprovedProviders` are
overwritten with the filtered sets in the next snapshot.

After the normal follow-up merge and verbatim restoration,
`removeExplicitlyRemovedDossierFiles` deletes paths owned by those removed
dossiers. A path is preserved when a still-selected dossier also declares it;
this protects shared helpers such as config notices. The removal hint still
requires the model to remove imports, navigation and provider usage, while the
deterministic post-merge deletion guarantees that omitted legacy dossier files
do not survive by union-merge. Cross-file import checking runs once more after
deletion so a missed importer is rewired/stubbed and surfaced as degraded
instead of becoming a dangling module import.

Output: `DossierSelectionResult` consumed by `src/lib/gen/system-prompt/` to render three blocks:

- `## Available Dossiers` — compact list of selected dossiers.
- `## Confirmed Functions To Mount` — only on an init build with confirmed choices (`initBuildChoices.dossierIds`): each chosen soft dossier with a `component` in `exposes` gets one line naming that component, rendered once where the build order places it, else on the start page, from the shipped file unchanged (a rewritable file the model leaves out is seeded by `applyDossierVerbatimPolicy`; the rewritable permission in `## Selected Dossier Instructions` excepts these files). Only a function with an explicit content rule (`CONFIRMED_FUNCTION_CONTENT` in `sections/dossiers.ts`; `gallery-lightbox`: props, never empty, example images from `/placeholder.svg?…` marked «Exempelbild») gets example content; every other function keeps the no-invented-facts rule. Brief or model picks get no line; hard dossiers keep their own rules. Required budget block (`budget.ts`). A sketch build's order places a clicked page block (`PAGE_BLOCK_DOSSIERS` in `sketch-build-plan.ts`) in the built sketch section that names it: a title naming it (`PLACEMENT_PATTERNS` title words such as «Tidigare arbeten» or «Bilder» for the gallery, else the capability vocabulary) beats a note naming it with a narrow gallery word, the sketch order decides between equals, a page's opening part is taken last, a part with its own library item never, and no named part means a part of its own under `CONFIRMED FUNCTIONS IN A SKETCH PART`, and that part becomes the function's evidence. Any other click is named under `CONFIRMED FUNCTIONS OUTSIDE THE SKETCH`: a page block with an expected part of its own on the start page, anything else (a banner, header control or site-wide behaviour) without one. The rendered check (`customer-render-evidence.ts`, `SKETCH_PART_CONTENT`) reads a clicked gallery's part without an openable image as `present_empty`, never as delivered.
- `## Selected Dossier Instructions` — per-dossier runtime instructions, rendered per `promptInstructionMode`: `compact` (default; manifest-derived summary plus class, build step, `demoDescription`, env enforcement and compact env purpose), `selected-sections`, or `full` (the whole `instructions.md`). The full file is thus NOT injected by default. Instructions-only behavioral dossiers should use `selected-sections`; otherwise their actual rules never reach codegen.
- `## Dossier Files To Emit Verbatim` — files whose effective injection mode is `verbatim`. Resolution: per-file `files[].injectionMode` overrides the dossier-level `codeFidelity`. So a `rewritable` dossier can still mark one file as `verbatim` (or vice-versa). On follow-ups, verbatim files already in the project render as pointers under `## Dossier Verbatim Files Already in Project`, and server/shared verbatim files with a line in `src/lib/gen/dossiers/installed-file-contracts.ts` render as one contract line under `## Dossier Files Installed Automatically` instead of their body: `applyDossierVerbatimPolicy` installs them before the follow-up import check. First builds keep every body.

## Dossier, block eller bara paket

Avgör formen innan något läggs till. En funktion får exakt en av de tre formerna.

| Form | När | Exempel |
| --- | --- | --- |
| **Capability + dossier** | Minst ett av: (a) tillstånd, persistens eller sidoeffekt (nät, lagring, server-route, env); (b) ett paket utanför baslinjen vars API modellen ofta gör fel på och som behöver ett säkerhetsomslag (SSR, reduced motion, felgräns, fast storlek); (c) tvärgående koppling (provider i layouten, samtyckesgrind, skriptladdning); (d) funktionen ska kunna läggas till, tas bort och verifieras som en enhet. `hard` vid extern leverantör eller hemlighet, annars `soft`. Bara på uttrycklig beställning. | `visual-3d`, `map-display`, `payments`, `cookie-consent`, `animated-logo` |
| **Block** (register, `propose_components`, rankaren) | Ren presentation: markup, Tailwind och baslinjens primitiver. Byggs om i sajtens stil och har inget kontrakt utöver att den renderar. Får ha många varianter. | tidslinje, öppettider, tjänster, recensioner, logotyprad, kampanjbanner, prislista |
| **Bara paket** (pin i `KNOWN_PACKAGES`) | Små verktyg som modellen använder rätt utan kontrakt, eller paket som bara används inuti en dossier. | `date-fns`, `clsx`, `lenis`, `@number-flow/react` |

Tillämpning:

- **Cookie-ruta är en dossier** (`cookie-consent`, soft): den har persistens (a) och grindar annat innehåll i layouten (c). Utseendet får hämtas från ett registerblock; kontraktet (`ConsentGate`, `useConsent`, lika tunga ja- och nej-knappar) är dossierns.
- **Animerad logotyp är en capability med syskon** (`animated-logo`): `animated-logo-svg` är default och kräver inga paket; `animated-logo-lottie` och `animated-logo-rive` väljs bara via `relevanceKeywords` och drar då in var sin WASM-spelare (b).
- **Parallax är fritt skriven kod**, inte en dossier (beslut 2026-07-22, se `capability-dossier-bridge.ts`).
- **Ett paket blir inte en dossier för att det är stort eller snyggt.** Saknas alla fyra kriterierna räcker en pin. Ett paket hamnar aldrig i baslinjen för att slippa en dossier; se [dependency-policy](../dependency-policy.md#baslinje-och-funktionsbundna-paket).
- **En sektion blir inte en dossier för att den är vanlig.** Vanliga sektioner är block.

## Adding a new dossier

### Manually

1. Decide class: `hard` (declared provider/integration coupling) or `soft` (no declared integration provider/secret; npm dependencies and public keyless resources are allowed).
2. Create `data/dossiers/<class>/<id>/manifest.json` matching the schema;
   declare canonical `providers` for `hard`, and omit it for `soft`.
3. Write `data/dossiers/<class>/<id>/instructions.md` with the two required
   headings and preferably the three recommended headings from the author
   template.
4. Place files under `data/dossiers/<class>/<id>/components/...` matching `files[].path`.
5. Run `npm run dossiers:validate-all` (canonical AJV validation + invariants; `typecheck` alone does not validate manifest JSON).
6. Open the backoffice "Dossiers" page → "Capability map" tab → "Bygg om" to refresh `_index/capability-map.json`.

### AI-assisted from a template-reference repo

1. Clone the upstream repo into `_template_refs/dossier-references/repos/<reference-id>/` (or pick one already there). That folder is a **sibling of the checkout**, not part of it: the clones are ~2 GB and each carries its own `tsconfig.json`, which made the editor's TypeScript server start an inferred project per clone. Never clone them back under `data/`.
2. Run:
   ```bash
   npm run dossiers:curate -- --reference=<reference-id> --class=hard --id=<dossier-id>
   ```
3. The script samples README, `package.json`, `.env.example`, and ~6 source files, then calls GPT to produce a draft `manifest.json` + `instructions.md`.
4. Review the draft in the backoffice Dossiers page (Redigera tab) and fix anything wrong before relying on it.
5. Complete the acceptance checklist below. Only then bump `lastVerified`, remove the `notes` field, set `verificationStatus: "accepted"` and write the evidence record.

The script is intentionally one-at-a-time.

### Configuration guidance and the internal integration projection

`envVars` remains the sole dossier owner of external env requirements.
Optional hard-only `configInputs` describes non-env project code values using
an identifier `binding`, a `component-prop` or `code-config` target and purpose.
It does not contain values, requiredness or status. Optional `providerSetup`
contains ordered owner instructions; references must resolve to existing env
keys or code-input ids. These instructions are not executed by the generator
and never establish setup completion or provider acceptance.

[`projectDossierIntegration()`](../../src/lib/gen/dossiers/integration.ts)
is an internal, request-local projection used by prompt composition and dossier
restoration. Paths, per-file fidelity, F3 requirements and guidance references
come from existing canonical owners. It is not a persistent dossier model or
a new generation/readiness phase. The shared prompt renderer surfaces guidance
also when older instruction text is unavailable; omitted metadata adds no
empty prompt section. Guidance must not change configured, lifecycle or
`lastVerified` semantics.

### Re-verification and acceptance evidence

`config/dossier-verification-policy.json` is the canonical cadence policy.
`npm run dossiers:check-freshness` warns inside the configured warning window and fails
when a dossier is stale, has an invalid date, or claims a future verification.
It also fails every dossier marked `verificationStatus: "unverified"`, even if
its imported source date is recent. The dedicated scheduled maintenance
workflow runs this as a blocking evidence check; ordinary schema validation
does not pretend the current unverified backlog is accepted.
Provider-coupled (`hard`) dossiers expire sooner than provider-free (`soft`)
dossiers because provider APIs, SDKs and webhook contracts drift faster.

**Evidence is bound to the dossier's content** (H14, 2026-12-06). `accepted`
requires `data/dossiers/_evidence/<id>.json`, owned by
[`verification-evidence.mjs`](../../src/lib/gen/dossiers/verification-evidence.mjs)
(shared by the CI scripts and `/admin/byggblock`; code under `src/` never
imports from `scripts/`, `src/import-boundary.test.ts`):

```json
{
  "id": "stripe-checkout",
  "date": "<same as manifest lastVerified>",
  "commit": "<git SHA the pass ran on>",
  "contentHash": "sha256:<npm run dossiers:check-freshness -- --content-hash stripe-checkout>",
  "levels": ["build", "demo", "config"],
  "runUrl": "https://<link to the run or the recorded pass>"
}
```

`contentHash` is a sha256 over the manifest without `lastVerified` and
`verificationStatus`, plus `instructions.md` and every `files[]` file (key
order and CRLF/LF do not count). `levels` names what the pass proved: `build`
(checklist point 1), `demo` (point 2), `config` (point 3, without a provider
account) and `live` (points 4-5, against a test account; it includes the
wrong-key check of point 3). Owner decision 2026-12-10: a `hard` dossier with
`envVars` needs `build`, `demo` and `config` or `live`, so it is accepted
without a provider account; `live` is a separate badge on top, added when a
test account exists. Records with `build, demo, live` stay valid. A `hard`
dossier without `envVars` and a `soft` dossier need `build` and `demo`
(`requiredEvidenceLevels` in `verification-evidence.mjs`). `dossiers:validate-all` (blocking on every PR)
requires an explicit `verificationStatus` and rejects `accepted` without a
well-formed record. A later change to the manifest, `instructions.md` or a
shipped file makes the hash differ: validate-all only warns, and the freshness check reports the
dossier as `changed-after-verification` until the pass is repeated or the
status is set back to `unverified`. Write a record only after a real pass with
a link to it; never create one to make a check green.

Do **not** bump `lastVerified` just to make CI green. A completed pass means:

1. the dossier materializes and production-builds without provider secrets;
2. its key-less path (`demoDescription`) remains usable and honest with missing or
   placeholder values;
3. for a hard dossier, made-up but well-formed values (a wrong key, an address
   that answers nothing, a made-up but accepted Cal.com link) take the
   documented calm error, degraded or configured path, the page still answers
   without a 5xx, and no provider response or secret leaks (level `config`);
   the same check must reject the demo-mode answer, so a green check shows
   that the value was read;
4. only for the `live` badge: the primary F3 flow works with credentials from
   a dedicated provider sandbox/test account;
5. only for the `live` badge: if the dossier ships a webhook route, signature
   rejection and one valid sandbox event have both been exercised;
6. official `envVars[].setupUrl` links still lead to the page where each value
   can be obtained, and dependency/API usage still matches current official
   provider documentation.

The [dossier-acceptance workflow](../../.github/workflows/dossier-acceptance.yml)
automates the first, keyless layer for **every dossier that ships files —
hard AND soft** (instructions-only dossiers have nothing to build and are
skipped). It installs, typechecks and production-builds the full catalog on
every PR to `master` (promote), weekly and on manual runs. Pushes and merges
to `preview` never run the matrix (owner decisions 2026-10-22, 2026-12-08 and
2026-12-10): they still classify the diff against the materialization
contract (`scripts/dossiers/acceptance-paths.mjs`), log which dossiers
promote will build, and publish the required `dossier-acceptance` aggregate as
green with reason `deferred-to-promote`. A `preview` PR that edits files under
`data/dossiers/<class>/<id>/` (the manifest included) builds exactly those
dossiers without a label (`dossier-edit-affected`); more than eight edited
dossiers are left to promote with a notice, and shared materializer inputs in
the same diff are still proven first in promote. A `preview` PR with the
`ci-tung` label builds the dossiers its diff touches (the full catalog when the
diff touches shared materializer inputs). A `preview` PR without either is
first proven in the promote PR. The same workflow materializes
the exact dossier files on the selected existing acceptance scaffold
(`landing-page` by default; `ecommerce` for Stripe, `dashboard` for Postgres,
and `blog` for Mailchimp), mounts the dossier's components on a real page
(`app/dossier-acceptance/page.tsx`, owned by
[`acceptance-mounts.ts`](../../src/lib/gen/dossiers/acceptance-mounts.ts); hard
dossiers in their demo mode), merges the canonical export baseline and manifest
dependency ranges, then runs `tsc --noEmit`
and a production build with only the pipeline's harmless preview placeholders.
Every file-shipping dossier has a page there or an entry with its reason in
`ACCEPTANCE_UNMOUNTED_DOSSIERS`; `acceptance-project.test.ts` enforces it.
Right after the build, every hard dossier runs the keyless config probe
(`node scripts/dossiers/provider-live.mjs keyless <id> <project>`): the
built site is started without keys and its own route or acceptance page must
answer in demo mode, then with the made-up values in `KEYLESS_CONFIG_ENV`
(rebuilt first when a value is `NEXT_PUBLIC_*`, since those are baked in at
build) it must give the answer in `KEYLESS_PROBES`, keep the page on the
site without a 5xx, and echo no made-up server key. Every config check must
also reject the demo-mode answer (`configDistinctFromDemo`), so it cannot
turn green without the value being read, and the level `config` counts only
when at least one such check ran for the block (`provenLevels`; a block with
values but no runnable check is a setup failure); Cal.com uses a made-up link that the
block accepts and that must appear in the rendered page. A demo notice on the
page carries `data-demo-notice="<id>"`, which is how the probe recognises
demo mode; its text is plain for the visitor and names no env var (the demo
check fails if one shows), while the owner sees what to connect in the
builder panel and the block's instructions. `vercel-analytics`
has no values, and its demo check requires that the page's own Next scripts
inject both analytics scripts. The step reads no secret
and uses no GitHub environment. Build and demo failures are red for every hard
dossier; a red config probe is red only for an `accepted` dossier and a
warning for an `unverified` one, which stays unconfirmed. The run uploads the
result and an evidence-record draft per hard dossier
(`keyless-evidence-<id>-<attempt>`; in a PR its `commit` is the PR head, not
GitHub's temporary merge commit); a record is committed by hand after
review. The same workflow checks every
resolved dependency range against npm and runs the evidence/freshness gate.

This is build and configuration acceptance, not proof that Clerk login,
Stripe checkout or a provider webhook actually completed. That credentialed
layer is the separate `live` badge and stays explicit until the repository
has isolated sandbox accounts and narrowly scoped secrets for that provider;
a skipped or unavailable live test is never treated as green evidence. For group I (`stripe-checkout`,
`resend-contact-form`, `calcom-booking`, `visitor-counter`) the manual
`.github/workflows/provider-live.yml` runs that layer against Sajtmaskin's own
test accounts in the GitHub environment `provider-live`
(`scripts/dossiers/provider-live.mjs`): each block is materialized and built
without secrets, then its own API routes are called in demo, live and
wrong-key mode (a green wrong-key check also proves `config`). Cal.com has no route in the block, so only the event link is
checked against cal.com, not that the embed shows times. The run uploads
evidence-record drafts; a record is committed by hand after review. Materialize one case locally with
`npm run dossiers:acceptance:materialize -- --id=<id> --out=<empty-dir>`.

### Ny LEVERANTÖR under en befintlig capability (den billiga vägen)

Att lägga Klarna bredvid Stripe, eller MySQL bredvid Postgres, kräver **ingen
kodändring i urvalet**: `select.ts` hittar syskonet via capabilityn, och
`relevanceKeywords` är hela mekanismen för "användaren bad uttryckligen om
Klarna". Checklista:

1. `data/dossiers/hard/<provider-id>/manifest.json` med **samma `capability`**
   som syskonet, `defaultForCapability: false` (befintlig default behåller
   tie-breaken) och `relevanceKeywords: ["klarna", …]` — högprecisa ord, max 12.
2. `demoDescription` när dossiern har env-nycklar — garantin gäller **per
   dossier**, inte per capability. Väljs din leverantör via ett nyckelord är
   det _din_ fallback besökaren ser.
3. `instructions.md` (minst `When to use` + `How to integrate`) och
   komponentfilerna under `components/`.
4. `npm run dossiers:validate-all` (CI-blockerande) och backoffice → Capability
   map → "Bygg om".

**Hur svårt är det?** Metadata-delen är liten — manifest + instruktioner tar
under en timme och rör ingen delad kod. Arbetet ligger i två andra saker:

| Del                           | Varför den kostar                                                                                                                                                                                                                                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Degraderingskoden (demoläget) | Komponenten måste montera **utan** nyckel, känna igen placeholders, aldrig göra ett riktigt provider-anrop och visa en ärlig notis. Det är kontraktets acceptanskriterium, inte ett manifestfält.                                                                  |
| Monteringstestet              | Varje renderbar `client`/`shared`-`.tsx` i en hard-dossier måste stå i `MOUNTED` eller `UNMOUNTABLE` i [`dossier-client-mount.test.tsx`](../../src/lib/gen/dossiers/dossier-client-mount.test.tsx) — annars fäller täckningsgrinden med sökvägen i felmeddelandet. |
| Delade notis-filer            | Kopior som `integration-config-notice.tsx` måste vara byte-identiska per familj (en dossier får aldrig importera ur en annan). Kopie-vakten i samma testfil håller dem lika.                                                                                       |

En **ny capability** (inte bara en ny leverantör) kostar tre saker till:
en rad i [`dossier-groups.ts`](../../src/lib/builder/dossier-groups.ts) (annars
fäller `dossier-groups.test.ts` — den läser capabilities ur manifesten, inte ur
den genererade capability-mapen), ett ord i brief-promptens capability-lista
(`src/lib/builder/site-brief-generation.ts`) och, om dossiern har nycklar, en
`demoDescription`.

## Validation (canonical validator + capability-map status)

The **canonical** manifest validator is the Node/AJV `validateDossierManifest()`
in [`src/lib/gen/dossiers/validate-manifest.ts`](../../src/lib/gen/dossiers/validate-manifest.ts)
(strict `docs/schemas/strict/dossier.schema.json`). It runs in three places:

- **Runtime** — `registry.ts` excludes any manifest that fails it from the pool.
- **CI** — `npm run dossiers:validate-all` (blocking) plus exposes/import-closure,
  `defaultForCapability` uniqueness, the hard-dossier key-less invariant
  (`findMissingDemoDescriptions`; see the grupp-section's **Fallback-principen**),
  instructions headings, deterministic dependency ranges, explicit SDK
  `apiVersion` pins and the module-level SDK-init rule (below). The dependency
  check covers every manifest package even when there are zero explicit
  `apiVersion` literals, so "0 pins checked" is no longer the only drift signal.
  It also fails a changed locked file in a connected block without package
  evidence (see **Låsta filer i block utan paketbevis**).
  Verification evidence/freshness is a separate blocking maintenance
  lane because explicitly unverified dossiers must stay visible as debt,
  never be laundered into a green manifest-validation result.
- **Curation** — `dossiers:curate` validates the AI draft with the same function.

**Module-level SDK-init rule:** dossier code must not
construct env-dependent SDK clients at module scope (`const stripe = new
Stripe(process.env.KEY ?? "")`) — the constructor throws at import time when the
key is missing, which makes the handler's env guard (503 `*-not-configured`)
unreachable and kills the graceful-degradation contract. Construct clients
inside the handler, **after** the env guard (lazy init). Enforced by
`findModuleLevelSdkConstructions()` in `dossiers:validate-all` (heuristic:
column-0 declarations whose statement references `process.env`; env-free
factories like Clerk's `createRouteMatcher` are allowed). Dossiers whose
instructions declare a not-configured contract should also ship component
tests exercising the 503 → notice path (see
`src/lib/gen/dossiers/dossier-config-fallback.test.tsx`).

**Backoffice validation:** every class-aware write path in
`backoffice/pages/dossiers.py` (safe edit, raw JSON, capability override
and skeleton creation) applies the hard/soft `providers`
rule and the strict JSON schema before backup/write. The lightweight
`_validate_manifest` still supplies immediate field-level feedback, while the
strict-schema pass prevents the raw editor from bypassing canonical shape
rules. Node/AJV remains the full source of truth because
`dossiers:validate-all` additionally checks cross-manifest defaults,
instructions, files/import closure, key-less descriptions, and SDK construction; run
it after backoffice edits.

**Capability map:** `data/dossiers/_index/capability-map.json` is a **generated
view only** (backoffice + curation tooling); the runtime registry walks
`data/dossiers/{hard,soft}/` directly and never reads it. Its freshness is
CI-enforced by the blocking `npm run dossiers:capability-map:check` step because
Backoffice/Systemkarta consumes the committed projection. Regenerate it with
`npm run dossiers:capability-map:write` or the backoffice "Capability map" tab's
"Bygg om" button after changing an owning source.

The freshness gate does **not** make the projection a capability owner. Dossier
manifests, read through the runtime registry, own the available capability set;
`dossier-groups.ts` owns the capability→group mapping and the other sources named
by the generator own their respective projected facts. The group-coverage test
(`dossier-groups.test.ts`) and follow-up vocabulary test therefore read the live
pool through `getAllDossiers()`, so runtime guarantees remain tied to manifests
rather than to a derived file. The capability-map owns only its generated shape
and serves Backoffice/tooling as a CI-fresh projection.

The generated file also carries a top-level **`groups`** field:
`{ "<group-id>": { "label": "<svensk label>", "capabilities":
["..."] } }`, in `DOSSIER_GROUP_ORDER` order, built by
[`regenerate-capability-map.ts`](../../scripts/dossiers/regenerate-capability-map.ts)
from `resolveDossierGroup`/`DOSSIER_GROUP_ORDER` (`dossier-groups.ts` stays the
one canonical mapping — no Python copy). The backoffice Dossiers page reads this
field to render dossiers grouped by dossier-grupp in the "Lista" tab (checkbox
toggle) and to let a curator pick a group → capability before running AI-kuration
on a new dossier ("AI-kuration" tab); its own "Bygg om" button shells out to
`npm run dossiers:capability-map:write` rather than re-implementing the mapping.

## Disabling the pipeline

Set `SAJTMASKIN_DOSSIER_PIPELINE=false` (or `0`) in any environment to skip dossier selection entirely. With no selection there is no `DossierSelectionResult`, so **all** dossier blocks (`## Available Dossiers`, `## Selected Dossier Instructions`, `## Dossier Files To Emit Verbatim`) disappear from the system prompt; the rest of the pipeline is unaffected.

**Code default (if env is unset):** on in dev/preview/prod, **off under `NODE_ENV=test`** (`useDossierPipeline` in `src/lib/config.ts`). Per-environment opt-out via the env var on that Vercel target.

## Files at a glance

| Path                                                                                                                       | Role                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data/dossiers/hard/<id>/`, `data/dossiers/soft/<id>/`                                                                     | Manifests + instructions + components                                                                                                                                                                                                                                                                                           |
| `data/dossiers/_index/capability-map.json`                                                                                 | Generated view: `capabilities` + `groups` (backoffice + tooling)                                                                                                                                                                                                                                                                |
| `_template_refs/dossier-references/repos/<reference>/`                                                                     | Cloned upstream repos (input to AI curation). Sibling of the checkout, outside git — see § AI-assisted from a template-reference repo                                                                                                                                                                                            |
| `_template_refs/dossier-references/_metadata/<reference>.github.json`                                                      | GitHub stars + last-pushed metadata for ranking                                                                                                                                                                                                                                                                                 |
| `src/lib/gen/dossiers/registry.ts`                                                                                         | Disk reader + mtime cache                                                                                                                                                                                                                                                                                                       |
| `src/lib/gen/dossiers/select.ts`                                                                                           | Deterministic capability-driven selection                                                                                                                                                                                                                                                                                       |
| `src/lib/gen/dossiers/version-presence.ts`                                                                                 | Canonical "which dossiers are IN this version" resolver (server files + ≥1 distinctive file; se § Version-presence union) + `resolveSelectedDossiersWithVersionPresence` — the snapshot ∪ presence union shared by panel, readiness, finalize-design, F3-gate and deploy.                                                       |
| `src/lib/gen/dossiers/lifecycle.ts`                                                                                        | Pure evidence/status projection for the builder overview; preserves independent pending/configured/detected/server-evidence axes and the six internal statuses. Exact manifest presence stays upstream in `version-presence.ts`, not as a lifecycle echo.                                                                 |
| `src/lib/gen/dossiers/types.ts`                                                                                            | `DossierEntry`, `SelectedDossier`, `DossierSelectionResult`                                                                                                                                                                                                                                                                     |
| `src/lib/gen/system-prompt/`                                                                                               | Renders the three dossier blocks into the system prompt                                                                                                                                                                                                                                                                         |
| `scripts/dossiers/curate-from-reference.ts`                                                                                | AI-curation script (single dossier from a cloned reference repo). The model comes from `config/ai_models/manifest.json` → workload `backoffice_dossier_curation`; `--model=<id>` picks another id from that entry and an unlisted id is rejected before the LLM call                                                            |
| `scripts/dossiers/validate-all.ts`, `regenerate-capability-map.ts`                                                         | Validate the whole pool (`dossiers:validate-all`) and rebuild the capability-map view (`dossiers:capability-map:write`).                                                                                                                                                                                                        |
| `backoffice/pages/dossiers.py`                                                                                             | Backoffice UI: browse (incl. grupperad kategorivy), edit, delete (checklista + id-bekräftelse), curate (inom vald kategori), rebuild capability-map via TS-scriptet                                                                                                                                                             |
