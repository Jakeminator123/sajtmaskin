# Data Layer Overview

> **Skriven för icke-tekniska läsare.** Hur Sajtmaskin lagrar data, var saker
> ligger, vad det kostar, och hur du själv kan kolla att allt är OK.
>
> Långbänk 2026-04-24. De gamla lineage-loggarna finns inte längre som filer i
> trädet; använd git-historiken om du behöver den exakta körloggen.

## ⚠️ Läs detta först (om du är osäker på databaser)

Den här filen + backoffice-sidorna **Databashälsa** och **Redis-hälsa** är
skrivna för dig som **inte** är expert på Postgres/Redis. Tre saker att veta:

1. **Hälsokontrollerna är read-only.** "Applicera index" är däremot en
   uttrycklig DB-skrivning och ska inte blandas ihop med en kontroll.
2. **Indexkommandot är idempotent, men det är fortfarande DDL.** Kör alltid
   `npm run db:perf-indexes:dry` först, verifiera mål-DB och ange en tydlig
   `--reason` vid apply. Idempotens betyder inte att körningen saknar lock- eller
   trafikpåverkan.
3. **Explicita indexkörningar loggas.** Kvittot hamnar i
   `data/observability/db-perf-indexes-runs.ndjson` med tidsstämpel, orsak och
   utfall. `npm run dev` kör inte längre indexkommandot automatiskt.

Om något känns konstigt: tryck **inget**, läs den här filen, fråga.
Det är aldrig brådskande att applicera index — appen funkar utan dem,
bara långsammare.

## TL;DR — vad ligger var?

| Vad                                                               | Var                                                       | Klient                                        | Varför                                        |
| ----------------------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------- | --------------------------------------------- |
| Användare, projekt, chats, versioner, telemetri, allt "permanent" | **Postgres hos Supabase** (`*.pooler.supabase.com`)       | `pg` + Drizzle ORM                            | Strukturerad data med relationer              |
| Sessioner, cache, rate-limits, preview-state, kortlivade jobb     | **Redis hos Upstash** (`alert-silkworm-17000.upstash.io`) | `ioredis` (TCP) **+** `@upstash/redis` (HTTP) | Snabb nyckel/värde-lookup, TTL-baserad utgång |
| Användarbilder & filuppladdningar                                 | Lokalt FS (`data/uploads/`) i dev, **Vercel Blob** i prod | `@vercel/blob`                                | Fil-storlek, CDN-leverans                     |
| Generationsmetrics-tidsserie                                      | Prometheus expo via `/api/metrics`                        | `prom-client`                                 | Backofficens Observability-sida               |

Vi använder **inte** Supabase Auth, Storage, Realtime eller PostgREST — bara
Postgres-protokollet rakt av. Det är därför Supabase-dashboardens räknare
("Database Requests: 0") ser tomma ut även när allt fungerar.

## Postgres — strikta scheman & migrationer

### Source of truth

`src/lib/db/schema.ts` är källan för Drizzle-typerna (TypeScript) och
`scripts/db/db-init.mjs` är källan för faktiska CREATE TABLE-satser. De ska
hållas i synk; **Databashälsa-sidan i backofficen flaggar drift**.

### Explicita DB-skrivningar

Git-operationer, `npm run dev`, Cursor Cloud-start och CI på push/dispatch får
inte applicera migrationer eller perf-index. Vercel-deployen kör inte heller
DB-DDL. CI får fortfarande initiera sin egen kortlivade testdatabas; det är inte
en skrivning mot en managed dev-/preview-/produktionsdatabas.

Vercel Preview och Development delar DEV; Production använder PROD enligt
`config/db-targets.json`. Databaserna är skilda, men Preview/Development är
gemensamt tillstånd och automatisk apply är inte riskfri. Varje managed
DB-apply kräver separat uttryckligt ägarmandat. Apply är inte atomisk med deploy, och en
kodrevert återställer inte redan genomförda DB-ändringar. Se
[`db-migrations.md`](../runbooks/db-migrations.md) för aktuell körordning.

De manuella ingångarna har olika scope:

- `npm run db:init` är för en ny, engångs-/throwaway-databas eller uttrycklig
  setup. Det är **inte** en ofarlig data-no-op: reparationssteg i
  [`db-init.mjs`](../../scripts/db/db-init.mjs) kan köra `UPDATE` och `DELETE`.
- `npm run db:ensure` applicerar väntande migrationsfiler på en redan
  initialiserad och verifierad **DEV**-databas.
- `npm run db:perf-indexes:dry` visar planen. Faktisk apply körs därefter
  uttryckligt med verifierat mål och `--reason`, exempelvis
  `npm run db:perf-indexes -- --reason "manual: <ärende>"`.

**Predev-kedjans struktur (medvetet):**

```
predev = preflight:common
      && shadcn:sync:soft         ← failar tyst, dev startar ändå
      && hooks:install:soft
      && doctor:soft
```

[`predev.mjs`](../../scripts/dev/predev.mjs) gör bara setup och kontroller. De
tre tidigare DB-posthookarna (`post-merge`, `post-checkout`, `post-rewrite`) är
pensionerade; en Git-operation är inget migrationsmandat. `pre-push` finns kvar
för `verify:pr -- --plan`, inte för DB-apply.

### Lokal schema-vakt (`ensure-schema.mjs`)

`npm run dev` muterar inte databasen. I stället startar
[`next-runner.mjs`](../../scripts/dev/next-runner.mjs) en read-only vakt som
rapporterar schema-drift. En varning är en instruktion att stoppa och välja en
explicit DEV-åtgärd, inte ett automatiskt tillstånd att skriva.

| Läge                             | Vem kör                                 | Beteende                                                                                                                                                        |
| -------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--check-only --soft --quiet-ok` | `next-runner.mjs` vid varje `dev`-start | Read-only ledger-SELECT i bakgrunden. Helt tyst när allt är rätt, ramad varning som listar saknade migrationer när DB:n ligger efter. Blockerar aldrig starten. |
| `npm run db:ensure`              | du, manuellt på verifierad DEV          | Kollar → applicerar saknade via `npm run db:migrate` → verifierar om. Används för en redan initialiserad DEV-databas.                                           |

`pretest:postgres` kör samma kontroll med `--check-only --quiet-ok`, men utan
`--soft`: drift stoppar Postgres-testlanen och triggar aldrig en reparation. En
helt ny, isolerad testdatabas initieras därför uttryckligt före testen med
`npm run db:init`; därefter får `npm run test:postgres` bara kontrollera och
testa den.

Vakten kör **aldrig** DDL själv: den delegerar till `run-migrations.ts`, som
förblir enda ägaren av apply-loopen och prod-skrivskyddet
(`assertSafeWriteTarget`). Det håller kvar designvalet ovan — DDL sker bara
från explicita ingångar, inte från en bakgrundsprocess.

**SSL-ägare:** `scripts/db/db-ssl.mjs` (`resolveSslConfig`) avgör hur alla
db-skript översätter en connection-sträng till `pg`:s `ssl`-option, så
`sslmode=disable` (lokal Postgres utan TLS) betyder samma sak i `db-init.mjs`,
`run-migrations.ts` och `ensure-schema.mjs`. Tidigare ignorerade
`run-migrations.ts` `sslmode` helt, så `db:migrate` failade på SSL mot exakt den
URL `db:init` anslöt till utan problem. Runtime-motsvarigheten är
`resolvePoolSslConfig` i `src/lib/db/client.ts`.

**Schema-drift fångas av automatisk test:**
`src/lib/db/schema-drift.test.ts` fångar när Drizzle-schemat deklarerar
ett index/tabell som inte motsvaras av någon runtime-källa (`db-init.mjs`,
`add-performance-indexes.mjs`, eller `src/lib/db/migrations/*.sql`).
Förhindrar att deklarerade index aldrig faktiskt skapas i DB:n. Den
blockerar via CI-jobbet `schema-drift` (`npm run db:schema-drift`) i
standard- och tung profil, och ingår dessutom i `test:ci` (tung profil)
och i den lokala `test:stability`. Den jämför tabeller och index, inte
kolumner; kolumnjämförelsen står kvar under «Framtida arbete».

**Live-paritet fångas av `db:schema-parity`:** den statiska testen ser
bara repo-filer — `scripts/db/check-schema-parity.mjs` jämför i stället
de två LEVANDE databaserna (dev↔prod: tabeller, kolumner, index,
constraints) read-only.
Fångar dashboard-DDL och tabeller födda under äldre CREATE TABLE-
definitioner (`CREATE TABLE IF NOT EXISTS` uppdaterar aldrig en
befintlig tabell).

### Hot-path-tabeller (de som måste vara snabba)

| Tabell                 | Hot path                                                                       | Krav                                                                           |
| ---------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `engine_chats`         | Builder-laddning                                                               | PK-lookup                                                                      |
| `engine_messages`      | `getChat()` läser ALLA meddelanden per chat                                    | **Index på `(chat_id, created_at)`**                                           |
| `engine_versions`      | Versionshistorik per chat (repair-flöden)                                      | **Index på `(chat_id, created_at)`** + unique `(chat_id, version_number)`      |
| `generation_telemetry` | Eval, observability                                                            | Index på `chat_id`, `version_id`, `created_at`                                 |
| `llm_usage`            | Tokenförbrukning per LLM-anrop (skrivs av varje fas, läses av kostnadsrollups) | Index på `chat_id`, `version_id`, `(user_id, created_at)`, `created_at`        |
| `generation_billings`  | Kostnads- och debiteringssnapshot per version                                  | Unique `version_id`, index på `chat_id`, `(user_id, created_at)`, `created_at` |
| `deployments`          | SSE-events under deploy (`GET /api/v0/deployments/[id]/events`)                | Index på `chat_id`, `version_id`, `vercel_deployment_id`                       |
| `kostnadsfri_mail_events` | Ett beständigt kvitto per schemalagt mejl, läst per slug eller komplett cursor | PK `message_id`, index på `(slug, created_at)` och `flow_id`                    |
| `kostnadsfri_mail_suppressions` | Spärrlistan per mejladress för kostnadsfri-utskicken: en rad per avregistrerad adress, aldrig uppdaterad eller raderad av koden; läst vid varje registerläsning och före varje mejlkvitto | PK `email` (normaliserad); bara `service_role` får `SELECT`/`INSERT` |
| `kostnadsfri_funnel_events` | Trattloggen för direktlänken: korta rader från `/q`, förslagssidan och byggaren, aldrig uppdaterade, läst grupperad per period i admin. Rader äldre än två år raderas dagligen (`pruneKostnadsfriFunnelEvents`, cron i produktion) | Index på `created_at` och `(message_id, created_at)`; bara `service_role` får `SELECT`/`INSERT`, raderingen körs som tabellägaren |

Långbänk 2026-04-24 lade till de saknade index ovan via
`scripts/db/add-performance-indexes.mjs` (idempotent — kör om-och-om-igen).

`kostnadsfri_pages.sent_at/source` är en bakåtkompatibel företagsvy, inte
fullständig mejlhistorik. Första accepterade utskicket kan fylla de fälten;
uppföljningar skriver en ny rad i `kostnadsfri_mail_events` och får aldrig
skriva över företagets ursprungliga registerpost. `message_id` är idempotens-
och korrelationsnyckel, inte leveransbevis eller behörighet. Genereringsstatus
härleds via den serverägda kedjan
`kostnadsfri_campaign_entitlements → engine_chats → engine_versions`.

`users.free_generation_available` är den kontoägda gratisrätten: kontots tre
första färdiga versioner (`FREE_GENERATION_VERSIONS`, ägarbeslut 2026-12-07,
H25). Avräkningen räknar kontots rader med
`generation_billings.free_generation_applied = true` under användarens radlås,
i samma transaktion som `generation_billings` och `transactions`, och stänger
flaggan först när den tredje är avräknad. `free_generation_claimed_version_id`
och `free_generation_claimed_at` pekar på den senast gratisavräknade versionen,
efter stängningen alltså den som tog sista platsen. Ett konto med flaggan
`false` får inga nya gratisversioner, och en anonym sessionscookie får aldrig
motsvarande rättighet. Ingen kolumn håller antalet. Vid migreringen räknas
historiska own-engine-genereringar från den durabla persistenssignalen: en
`engine_versions`-rad med tillhörande assistant-rad i `engine_messages` och
`edit_kind IS NULL`. Därmed får äldre persisterade genereringar utan best-effort
`llm_usage` inte en ny gratisrunda, medan importer, restore/quick-edit och
deterministiska F3-forkar inte felaktigt förbrukar entitlementen.

`generation_billings.claim_keys` är en append-only JSON-lista med de unika
requestnycklar som hör till versionens slutförda generering. Den ekonomiska
pris-snapshoten ändras inte när en ny nyckel läggs till. Admin-omstämning
markerar raden `pending`, attribuerar fortfarande ospärrade `llm_usage`-rader
exakt via nycklarna och settlement körs först därefter.

`generation_billings.free_generation_eligible` skiljer en lyckad own-engine-
generering från en ekonomisk marker som skapats enbart för senare
post-processing. Historiska/importerade markerlösa versioner får värdet
`false` innan manuell LLM-repair, så deras nya usage kan debiteras och stämmas
av utan att ta någon av kontots kostnadsfria versioner.

`generation_billings.price_breakdown.streamInterruptionWaived = true` markerar
en version som återställts efter att vår leverantör eller infrastruktur bröt
strömmen, eller som sparats efter att leverantörens ström slutade före sitt
sista besked (`provider_stream_incomplete`; ägarbeslut 2026-12-12). Flaggan
skrivs bara när markören skapas, aldrig för en kampanjmarkör, tillsammans med
`free_generation_eligible = false`; `establishGenerationBilling` svarar
`streamInterruptionWaived: true` bara när just det anropet skrev den. Varje settlement bevarar den och avräknar
versionen till 0 credits. Status blir `stream_interrupted_unbilled` när priset
är komplett; annars står den diagnostiska statusen kvar, fortfarande på 0
credits, så avstämningen körs. `provider_cost_*` och `billable_ore` står kvar.

`generation_billings.price_breakdown.qualityGateStop` är verifieringens ägares
utslag när den obligatoriska kvalitetsgrinden slutligt stoppat en vanlig
version (D04): `rejected` (koden underkänd) eller `our_fault` (vår kontroll
föll). `recordQualityGateStop` skriver det en gång under markörens radlås,
tillsammans med `qualityGateStoppedAt` (ISO 8601, UTC), `qualityGateOrder =
'stopped'` och status `pending`, bara när beställningen är öppen
(`qualityGateOrder = 'open'`), `engine_versions.verification_state` är
`failed`, versionen saknar en `deployments`-rad med `status = 'ready'` och
markören inte är en kampanj-, snabbstarts- eller efterbearbetningsmarkör
(`usage_started_at`) eller redan har `streamInterruptionWaived`. Utslaget tas
aldrig bort, och varje settlement bevarar nycklarna.

`generation_billings.price_breakdown.qualityGateOrder` är beställningens läge
mot kvalitetsgrinden (D04, fynd F1 på #2210;
[quality-gate-order.ts](../../src/lib/db/services/quality-gate-order.ts)):
`open` skrivs bara av markörens insert för en vanlig beställning (inte kampanj,
undantag för vårt fel eller efterbearbetning), aldrig av konfliktgrenen.
`approved` och `qualityGateApprovedAt` (ISO 8601, UTC) skrivs i promotionens
transaktion (`promoteVersion`, `promoteVersionIfUnleased`, `acceptRepair`) av en
UPDATE som bara träffar en öppen beställning. `edited` och
`qualityGateEditedAt` (ISO 8601, UTC) skrivs i kundens eget sparande (`/files`,
F07) av `markQualityGateOrderEdited`, efter att versionsraden låsts och filerna
skrivits, bara när beställningen är öppen, raden inte redan var `failed` och
sparandet ändrar någon fils sökväg eller innehåll (N3 på #2230).
`recovered` och `qualityGateRecoveredAt` (ISO 8601, UTC) skrivs av
`establishGenerationBilling` med `recoveredAfterStreamAbort` för en delversion
som strömmen sparade och fällde efter ett stopp som inte var vårt fel (N2 på
#2230): bara av insert, i stället för `open`. Konfliktgrenen (en reparation på
plats som kunden avbröt) tar bort `qualityGateOpenRepair` och lämnar
beställningens läge orört (`SM-196`). På en markör som debiteras just då
(`free_generation_applied` inte sant, ingen kampanj, inget
`streamInterruptionWaived` och inget `qualityGateStop`) lägger den dessutom
begärans nyckel, en gång, i `qualityGateCustomerStoppedRepairs`; settlement
debiterar den nyckelns usage också när ett senare utslag ger versionen
undantaget (`SM-231`, #2290).
En markör utan nyckeln är från före införandet och får aldrig ett utslag
(`SM-193`). Settlement avräknar markören till 0 credits, sätter
`free_generation_applied = false` och status `quality_gate_rejected_unbilled`
respektive `verification_failed_unbilled` när priset är komplett;
`provider_cost_*` står kvar. Ett senare godkännande ändrar inget (Jakobs
preciseringar 2026-12-12, punkt C): bara betalda reparationer i bokningslistan
nedan debiteras. `qualityGateBlockReleasedAt` och `qualityGateBlockReleasedBy`
(admin-id) skrivs när en admin öppnar kontots spärr för nya byggstarter;
spärren räknar bara `rejected` med `qualityGateStoppedAt` inom det senaste
dygnet och utan släppmarkering. Regler och gränser står i
[LLM-pipelinen](../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse).

`generation_billings.price_breakdown.streamInterruptionRepairs = { free, paid }`
finns bara på en markör med någon av flaggorna ovan och listar reparationernas
requestnycklar (`llm_usage.meta.claimKey`), vem som än startade dem: den
manuella reparationsrutten och autofix-strömmen (Fixa-knappen, Alinas
`request_repair`, automatisk autofix) bokar på samma lista.
`bookStreamInterruptionRepair` tar markörens radlås, samma lås som settlement
tar, och svarar i ett anrop `free`, `paid`, `cap_reached` eller `not_waived`:
högst två i `free` (ägarbeslut 2026-12-12, «ja 2»); därefter `paid` bara när
begäran bär kundens val (`acceptPaidRepair`), annars `cap_reached` utan
skrivning. `not_waived` gäller utan markör, för en annan chatts markör, utan
flaggan och för en markör som är gratis av annat skäl; den bokar inget.
`releaseStreamInterruptionRepair` tar bort nyckeln ur `free`, och ur `paid`
bara med `includePaid`; requestnyckeln står kvar i `claim_keys`. Settlement
debiterar bara usage vars `claimKey` står i `paid` och bevarar listorna;
resten av versionen står kvar på 0 credits. När bokningar lämnas tillbaka:
[LLM-pipelinen](../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse).

`generation_billings.price_breakdown.qualityGateRepairRequests` (F07 steg 2,
R2) listar requestnycklarna för de vanliga autofixar som skrivit över
versionen på plats. `noteOrdinaryRepairRequest` skriver nyckeln under
markörens radlås när autofix-strömmen släpps in, före arbetet, bara på en
vanlig markör i chatten (utan undantag, inte kampanj eller snabbstart); den
skapar ingen markör och ändrar varken `claim_keys`, status eller
usage-gränsen. `qualityGateRepairStops` är en lista med
`{ claimKey, verdict, stoppedAt, acceptedPaid? }` (`verdict` som
`qualityGateStop`, `stoppedAt` ISO 8601, UTC, `acceptedPaid: true` bara på en
betald bokning på en markör med undantag, alltså en reparation som kunden
uttryckligen godkänt att betala): betalda reparationsbegäranden som grinden
slutligt fällt när versionens beställning inte längre kunde stoppas.
`recordQualityGateRepairStop` skriver en post per nyckel, en gång, under
markörens radlås och med status `pending`, bara när
`engine_versions.verification_state` är `failed`, markören inte är kampanj
eller snabbstart och begäran var betald: nyckeln står i
`streamInterruptionRepairs.paid` på en markör med undantag, eller, på en
markör utan `free_generation_applied` och `campaign_free_applied`, i
`qualityGateRepairRequests` eller i `claim_keys` när reparationsrutten säger
att begäran var en vanlig betald reparation. `recordOurFaultRepairInterruption`
(`SM-180`) skriver en post med `our_fault` på samma villkor men utan kravet på
`failed`, när vårt fel bröt en autofix på plats av en version som redan hade
en markör. Settlement lämnar usage vars
`claimKey` står i listan utanför kundens debitering och bevarar båda
listorna. Om debiteringen är komplett avgörs på usage utanför listan, så en
stoppad begärans ofullständiga rad håller inte tillbaka återbetalningen.
`qualityGateRepairStopsReleasedAt` skrivs när en admin öppnar spärren, på
varje markör med en `rejected`-post i fönstret (svaret räknar de markörer vars
versionstak höll som `versionRepairCapsReleased`, `SM-206`);
spärren räknar poster med `acceptedPaid: true` och `rejected` vars
`stoppedAt` ligger inom det senaste dygnet och efter släppmarkeringen. En
post utan `acceptedPaid` (också en skriven före fältet) räknas aldrig i
spärren. Versionens tak (`SM-200`, `getQualityGateVersionRepairCap`) räknar
alla `rejected`-poster på markören med samma fönster och släppmarkering, med
eller utan `acceptedPaid`; tre eller fler nekar nya reparationer av versionen
som inte är en av dess gratis reparationer.

`generation_billings.price_breakdown.quickBuilderInterruptedByOurFault = true`
står på en snabbkampanjs markör (`quick_followup_*`) för en version som sparats
efter att leverantörens ström slutade före sitt sista besked. En kampanjmarkör
får inget undantag, så märket är det som håller kampanjförsöket utanför de
misslyckade när verifieringen senare släpper platsen
(`countFailedQuickFreeAttempts`; granskarbeslut 2026-12-12 på Jakobs
uttryckliga delegation). Det skrivs bara när markören skapas, och varje
settlement bevarar det, också när platsen släpps.

`generation_billings.provider_cost_microusd` och `provider_cost_ore` är vår
kostnad för markörens usage: lyckade anrop och misslyckade (`ok = false`) som
förbrukat tokens (`SM-170`). `billable_ore` och kundens credits byggs bara på
de lyckade anropen, som förut. De misslyckade, också de som klipptes vid
längdtaket (`error_code = 'output_truncated'`), står i `price_breakdown.calls`
med `errorCode` och `customerBillable: false`, och en modell utan pris bland dem
i `price_breakdown.ownCostUnpricedModels`, som aldrig gör kundens pris
ofullständigt. `price_breakdown.unpricedAtPriceVersion` är pristabellens
innehållsversion (`PRICE_TABLE_CONTENT_VERSION`, en hash av `models` i
`config/ai_models/pricing.json`) när kundens pris bara väntar på en modells pris
(`SM-175`). Avstämningen (`generationBillingReconciliationCandidateSql`) tar då
upp en markör med status `unpriced` eller `needs_reconciliation` igen först när
ny usage kommit eller fältet skiljer sig från den aktuella innehållsversionen,
alltså när en modell eller ett pris lagts till eller ändrats, också utan ny
`schemaVersion` eller `verifiedAt`. Nästa settlement skriver om eller tar bort
fältet, så markören tas upp en gång per ändring.
`price_breakdown.ownCostUnpricedAtPriceVersion` (`SM-208`) är samma
innehållsversion, skriven tillsammans med `ownCostUnpricedModels` och bara då.
Avstämningen tar upp en markör med `ownCostUnpricedModels`, oavsett status, när
fältet saknas eller skiljer sig från den aktuella innehållsversionen, så att
vår kostnad räknas om när modellen fått pris; settlement skriver om fältet
eller tar bort båda nycklarna. Egen nyckel, så den håller aldrig tillbaka en
markör vars kundpris ännu väntar (`unpricedAtPriceVersion`).

`generation_billings.usage_started_at` är en nullable, inklusiv nedre gräns
för markerens debiterbara `llm_usage`. Normal finalize lämnar den `NULL` och
inkluderar därmed brief/codegen-usage som skrevs före markern. En marker som
skapas precis före LLM-post-processing på en äldre/importerad version får
databasens `NOW()` och exkluderar versionens historiska usage. Efterföljande
repair-upserts bevarar både gränsen och den frysta pris-snapshoten, men lägger
till requestens claim-nyckel.

`prompt_handoffs` med `source = 'f07-unbilled-order'` (F07 steg 5,
[unbilled-order-block.ts](../../src/lib/db/services/unbilled-order-block.ts))
är en rad per accepterad bygg- eller reparationsorder som slutat utan version
och kostat 0 enligt F07, för kontots tak på fem. `source =
'f07-repeated-order'` är samma rad för ett slut som kunden själv kan upprepa,
för taket på tio (`SM-214`), och `source = 'f07-unbilled-journal'` för ett
slut efter vårt kastade fel och för varje slut i en systemstartad autofix som
servern verifierat, som bara journalförs och som inget tak läser.
Raden kräver ingen migrering: `id` är `f07-unbilled:` plus sha256 av
`[user_id, körningens claimKey]` för alla tre källorna, så primärnyckeln
skriver en körning en gång och under en källa. `prompt` är tom, och `payload`
är `{ chatId, reason, buildRequestId? }`. Taken läser kontots rader med de två
takkällorna och prefixet, `created_at` inom det senaste dygnet och
`consumed_at IS NULL`, i en fråga, och räknar källorna var för sig. En admin
som öppnar spärren sätter `consumed_at` och `payload.releasedAt` och
`releasedBy` på de två takkällornas rader i en sats, i samma transaktion som
kvalitetsspärrens öppning
(`reopenAccountBuildBlocks`). Läsningen går via `idx_prompt_handoffs_user`, som
finns i `schema.ts` och `add-performance-indexes.mjs` men inte i `db-init.mjs`;
utan det avgränsar `idx_prompt_handoffs_created_at` läsningen till dygnet.
Ingen städning eller TTL tar bort tabellens rader:
ingen kod i `src` raderar ur den och inget schema rör den.
`scripts/db/wipe-generated-sites.mjs` är en manuell rensning av dev. De
andra läsarna filtrerar på sin egen källa eller sitt eget id (`build-request.ts`,
`guided-chat-order.ts`, `guided-chat-start.ts`, `audit-build-handoff.ts`), och
den publika handoff-API:n (`getPromptHandoffByIdForOwner`,
`consumePromptHandoffForOwner` i `projects.ts`) vägrar varje id med `:`. Alla
privata radtyper har ett sådant prefix (`build_request:`, `f07-unbilled:`,
`our-cost:`, `prep_draft:`, `prep:`), och API:n delar bara ut id utan kolon
(nanoid, `guided_`/`audit_` plus hex), så en kund kan aldrig sätta
`consumed_at` på en privat rad. En kontosammanslagning
(`kostnadsfri-account.ts`) flyttar raderna med kontot. Skrivningen är
fail-open: ett fel loggas och strömmen slutar som förut, och taket missar då
den ordern.

`prompt_handoffs` med `source = 'our-cost-run'` och `'our-cost-refused'` är
skyddet mot omtag på vår bekostnad (#2290, ägarbeslutet 2026-12-14,
[our-cost-guard.ts](../../src/lib/db/services/our-cost-guard.ts)), utan
migrering. `id` är `our-cost:` plus sha256 av `[user_id, körningens nyckel]`
(begärans claimKey, `order-stop:<version>` för ett stopp av versionens
beställning, annars en nyckel per körning), `prompt` är tom och `payload` är
`{ chatId, versionId, reason }`. `our-cost-run` är en körning på vår bekostnad;
skyddet räknar kontots rader med `created_at` inom det senaste dygnet och
`consumed_at IS NULL`, per version (`payload.versionId`, högst 3) och per
konto (högst 10), under `pg_advisory_xact_lock` per konto. Byggstarten
(B1 och B1b på #2290, `admitOurCostBuildStart`) läser samma rader utan lås och
räknar bara grindstopp på vårt verktyg, `payload.reason` `install_tooling`
eller `gate_tooling`; vid 10 nekas starten. `gate_tooling` täcker också våra
egna konfigurationsfel i grinden och vakthundens fällning av en väntande rad i
integrationsläget som är chattens senaste version, oavsett sammanfattning och
om grinden startade (R7, T1, T1b). Admin öppnar spärren genom att sätta
`consumed_at` på kontots `our-cost-run`-rader.
`our-cost-refused` är journalen för en körning eller byggstart som skyddet
nekade, med `scope` (`version`, `account` eller `build`) och `runs` i
`payload`; en nekad byggstart har `reason = 'build_start'` och
`versionId = null`. Raden bär körningens eller startens eget id (startens
claimKey), så en senare skrivning av samma körning räknar den aldrig, och
inget läser den som räknad. En reserverad körning som inte slutade på vår
bekostnad får `consumed_at` och `payload.releasedAt`. Adminöppningen av
kundens spärrar rör inte raderna.

`prompt_handoffs` med `source = 'build-preparation-draft'` och
`'build-preparation'` är byggunderlaget
([build-preparation.ts](../../src/lib/db/services/build-preparation.ts)), utan
migrering. Utkastet är en rad per projekt: `id` är `prep_draft:` plus sha256
av `[project_id]`, `prompt` är kundens ordertext och `payload` är
`{ v, revision, digest, basis, lastSaveId, updatedBy, updatedAt, confirmed }`.
En sparning är en villkorlig `UPDATE` på `payload.revision`, så ett sent svar
från en äldre revision ändrar inget. `confirmed` pekar på den senaste
bekräftelsen och bär `startedBy`, byggorderns nyckel. En bekräftelse är en
oföränderlig rad: `id` är `prep:` plus sha256 av
`[project_id, revision, confirmationDigest]`, där `confirmationDigest` täcker
underlaget och faktasnapshoten ur `project_data.meta.business`, och `payload`
bär också kapacitetsbeskedet. Har skissen delar ur biblioteket bär `payload`
också `sources` (L4 PR E, `sources.server.ts`): per post digests per fil,
`contentDigest`, licens, användning (`reference`, `structure`, `none`) och
skäl, aldrig källkod. Då täcker `confirmationDigest` även källornas digest, så
ändrade källor ger en ny bekräftelse; utan källor är formeln oförändrad och
nyckeln saknas, som i äldre rader. En källa som inte går att läsa nekar
bekräftelsen innan något skrivs. Starten jämför bara innehållet: en
licensändring mellan bekräftelse och start upptäcks inte. En revision som
har en levande order eller ett kvitto med version bekräftas inte igen under
nytt id (409 `preparation_already_started`). Båda läses och skrivs på primärnyckeln med
konto, projekt och källa, och projektet måste fortfarande vara kontots. En ny
rad skrivs med `INSERT … SELECT` ur projektets rad `FOR SHARE`, så en
kontoflytt antingen hinner först (ingen rad skrivs) eller väntar och flyttar
raden med de andra. `consumed_at` används inte. Startens anspråk
(`claimPreparationStart`) vägras varje nyckel så länge en annan order lever på
bekräftelsen: ett byggkvitto (`source = 'engine-build-request'`, samma konto
och projekt, annat `id` än nyckelns eget) där
`payload->'preparation'->>'id'` är bekräftelsens id och `failed` inte är
`true`. Ett stoppat kvitto (`stopRequested`) låser så länge bygget kan köra
(`pending`, inte `settled`, och kvittoaliasets `created_at` yngre än
`BUILD_REQUEST_DEAD_AFTER_SECONDS`) och när det fått ett `versionId`, eftersom
det stoppade bygget sparar det som finns och debiteras.
`acceptBuildRequest` skriver `preparation: { id, revision, digest }` vid
antagningen (PR C), både vid första `INSERT` och när ett dött kvitto väcks
under samma nyckel. Ett kvitto som misslyckades, en gravsten och ett stopp
som slutat utan version låser inte, och ett anspråk som aldrig blev en order
tas över.
Anspråk och antagning är två satser, så efter sin egen antagning letar
starten efter en annan levande order på bekräftelsen
(`findOtherLivePreparationOrder`); hittar den en markeras det egna kvittot
`failed` och svaret är 409. Ett dött, omarkerat kvitto låser andra nycklar
tills samma nyckel startar om eller kunden sparar och bekräftar på nytt.
Mellan anspråk och kvitto lever ingen order, så en ny bekräftelse av samma
revision (ändrade fakta eller källor) kan flytta pekaren. Därför håller
starten bekräftelsen efter antagningen (`holdPreparationAfterAdmission`, L4
PR F): en villkorlig `UPDATE` på utkastet som skriver nyckeln i `startedBy`
bara medan `confirmed.id` är den som starten tog. Flyttades pekaren markeras det
egna kvittot `failed` och svaret är 409 `preparation_not_latest`. En
bekräftelse vars sats började före kvittot och når raden efter hållet kan
fortfarande flytta pekaren (en sats fönster, skattning).

`engine_version_error_logs` med `id = 'customer-files-edit:' || version_id`
(`category = 'customer-edit:files'`, `SM-201`,
[customer-files-edit.ts](../../src/lib/db/services/customer-files-edit.ts)) är
serverns post om att kunden sparat en egen ändring av versionens kod genom
`/files`. Den skrivs i sparningens transaktion efter versionsraden
(`updateVersionFiles` med `customerEdit`), en gång per version (`ON CONFLICT
(id) DO NOTHING`), när sparningen ändrar `files_json` (och därmed
`files_revision`). En version med kundens egen kod får posten i samma
transaktion som versionsraden (`insertDraftVersionRow`): kundens ZIP- eller
GitHub-import (`createDraftVersion` med `customerFiles`) och kundens snabbändring
(`customerFiles` från snabbändringsrutten); mallens och kampanjens import och
site-effects-ruttens effektbrytare får ingen (F5 på #2254). En ny version vars bas (`sourceVersionId` eller
`parentVersionId`) har posten får en egen i samma transaktion som
versionsraden (`carryCustomerFilesEdit` i `insertDraftVersionRow`), så posten
följer kedjan i varje led. Id:t avgör, aldrig kategorin: en diagnostik genom
`/error-log` får ett nanoid utan `:`. Repair-passens städning undantar
kategorin. En systemstartad autofix verifieras bara på en version utan posten,
och för en gaffling bara när föräldern inte heller har den. Ingen migrering.

### Säkerhets-strikthet (constraints i DB:n)

DB:n vägrar dålig data oavsett vad koden försöker spara:

- **NOT NULL** på alla nyckelkolumner (id, created_at, foreign keys vi alltid
  fyller). Ingen "tom" rad kan smyga sig in.
- **UNIQUE-index** för idempotens där det räknas:
  - `transactions(stripe_session_id)` → dubbla Stripe-webhookar slår mot
    constraint istället för att skapa dubbla saldotransaktioner
  - `versions(chat_id, v0_version_id)` → samma version kan inte registreras två gånger
  - `engine_versions(chat_id, version_number)` → samma idé för own-engine
  - `users(email)`, `guest_usage(session_id)`, etc.
- **Foreign keys med `ON DELETE CASCADE`** — radera ett `engine_chats` och
  alla relaterade meddelanden + versioner + telemetri försvinner automatiskt.
  Inget orphan-data.
- **`defaultNow()`** på alla `created_at`/`updated_at`. Koden kan inte glömma.
- **`default(0)` / `default(false)`** på flag-kolumner som måste vara satta.

Vad som **inte** finns idag (känt gap, dokumenterat):

- Zod-validering på inkommande API-payloads — finns sporadiskt men inte
  systematiskt. Nästa runda. (Se §"Framtida arbete" nedan.)

### Connection-poolen

`src/lib/db/client.ts` cachar en `pg.Pool` på `globalThis` så Next.js HMR i
dev inte skapar en ny pool per Fast Refresh (det skulle uttömma Supabase
pgbouncer). Pool-storleken anpassas efter typ av connection:

- Mot pgbouncer/pooler-host → `max: 3` (pgbouncer cap:ar aggressivt)
- Direkt Postgres → `max: 10`

Override via `POSTGRES_POOL_MAX` om du vet vad du gör.

#### Mät innan du vrider `POSTGRES_POOL_MAX`

Poolstorlek är **samtidighet, inte hastighet**, och de två felen som drabbar
oss kräver **motsatta** fixar. Att gissa gör alltså aktivt skada. Mät båda
sidorna först:

| Sida                                          | Fel det ger                               | Var siffran finns                                                                                                                                   | Vad den säger                                                                                                                                                    |
| --------------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Appens egen pool** (per serverless-instans) | `timeout exceeded when trying to connect` | appens loggar: 503-raden från [`transient-db-response.ts`](../../src/lib/api/transient-db-response.ts) bär `[pool=3/3 idle=0 waiting=7 at-ceiling]` | `at-ceiling` ⇒ instansen kunde inte lämna ut en klient ur sitt eget `max` ⇒ riktningen är att **höja**                                                           |
| **Server/pooler**                             | `EMAXCONNSESSION: max clients reached`    | `npm run db:health` → `connections` (`total`, `usable_connections`, `headroom`, `used_pct`)                                                         | lite `headroom` ⇒ fler instanser × högre max slår i taket i stället ⇒ **höj inte**, gå på `POSTGRES_URL_NON_POOLING` för långlivade vägar eller höj poolerns tak |

Två fällor i läsningen av dessa siffror, båda funna av bugbot-passet på diffen:

- **`waiting` under-rapporterar.** `pg` plockar bort den timeoutade requesten ur
  kön innan felet når loggen, så ködjupet kan vara `0` exakt när vi skriver
  raden. Läs därför `at-ceiling` som signalen och `waiting` som bekräftande
  bevis (andra väntade också) — en tom kö motbevisar ingenting.
- **`headroom` räknas mot hela instansen.** `max_connections` är ett servertak,
  så andra databaser och bakgrundsprocesser äter av samma budget;
  `usable_connections` drar dessutom av `superuser_reserved_connections`.
  `this_database` visas separat. Räknade man bara vår databas blev utrymmet för
  generöst (mätt på dev: 7 mot 13 faktiska sessioner, `headroom` 53 i stället
  för 44) — och för generöst är den riktning som gör skada här.

Den vanliga felslutsatsen: `pg_stat_activity` kan se **helt frisk** ut samtidigt
som appen kastar connect-timeouts. Felet uppstår i `pg.Pool` på klientsidan,
innan Postgres ens tillfrågas — serversidan har inget att visa. Mät därför
aldrig bara serversidan. (Bakgrund: prod-incidenten 2026-07-13 hade **0×**
`EMAXCONNSESSION`, vilket är just det som pekar på den lokala poolen.)

Siffrorna i appens pool existerar bara medan requesten lever, så de kan inte
hämtas i efterhand — de måste ha loggats när det hände. Det är hela skälet att
503-raden bär dem.

### Transienta DB-fel på pollade läs-routes

Blir poolen tom (t.ex. under en redeploy när instanser byts ut) kastar
`pg` `timeout exceeded when trying to connect`. De fyra pollade läs-routerna
— `version-status`, `readiness`, `versions`, `dossiers` — svarar då
**`503` + `Retry-After: 3`** med `{ ok: false, code: "db_unavailable",
retryable: true }` i stället för `500`:

- `src/lib/db/transient-error.ts` (`isTransientDbError`) avgör vad som är
  transient: connection-klassade SQLSTATE-koder, socket-errno, poolerns
  kapacitetsfel och lås-/serialiseringskonflikter. Konfigurationsfel,
  schemafel och vanliga query-buggar är **inte** transienta och fortsätter ge
  `500` — annars förvandlas ett hårt fel till en oändlig klient-retry.
- `src/lib/api/transient-db-response.ts` gör översättningen; routerna anropar
  den först i sin `catch`.
- Klienten backar av: `src/lib/hooks/poll-backoff.ts` (exponentiell backoff
  med jitter + respekt för `Retry-After`) används av `useVersionStatus`,
  `useChatReadiness` och `useVersions`. `useVersionStatus` pausar dessutom
  pollningen medan fliken är dold.
- **Obs för SWR-hookarna:** SWR hoppar över intervall-pollning så länge cachen
  håller ett fel och sköter återhämtningen i sin `onErrorRetry`-bana. Därför
  ersätter `useChatReadiness`/`useVersions` den banan med
  `createPollErrorRetry` — annars skulle backoffen och `Retry-After` inte ha
  någon effekt alls efter en 503, utan SWR:s default-kadens gälla.
- **Dold flik gäller även retry-banan.** Varken SWR:s default-`onErrorRetry`
  eller dess retry-event har någon visibility-spärr, och båda hookarna kör
  `revalidateOnFocus: false` — att bara hoppa över en retry hade därför låst
  hooken i felläge. `runWhenVisible` parkerar i stället retryn på
  `visibilitychange`, så en bakgrundsflik slutar belasta den svältande poolen
  utan att tappa uppvakningen.

Bakgrund: prod-incidenten 2026-07-13 (29× `500` på just dessa routes under en
redeploy med hård polling).

## Redis — vad cachas och varför

### Två klienter, var sin konfiguration

| Klient                       | Path                                               | Användning                                                                        |
| ---------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ioredis` (TCP)              | `src/lib/data/redis.ts`, `src/lib/redis-pubsub.ts` | Ad-hoc cache, prompt-handoff, audit-cache, preview-session, deploy-status pub/sub, bygglåsen |
| `@upstash/redis` (HTTP/REST) | `src/lib/rate-limit.ts`                             | Rate-limiting (cold-start-vänligt i serverless)                                   |

Klienterna konfigureras var för sig: TCP-klienten läser `REDIS_URL` (eller
`KV_URL`), HTTP-klienten `UPSTASH_REDIS_REST_URL` (eller `KV_REST_API_URL`).
Koden kräver inte att de pekar på samma databas; bygglåsen i
`src/lib/gen/stream/generation-lock.ts` går bara via TCP-klienten och
samordnas inte med rate-limitern. Enligt driftbeslutet D05 (2026-12-12) delar
dev, preview och produktion i dag en Upstash-databas på gratisnivån; mappningen
är inte kontrollerad i den här filen. Två klienter är teknisk skuld vi
medvetet bär — full migration till HTTP-klienten lever på P2-listan.
Till dess krymper båda klienternas connection-overhead via:

- `lazyConnect: true` (TCP öppnas först vid första anropet)
- `maxRetriesPerRequest: 1–3` (kort fail-fast)

### Nyckel-namnrymd

Nycklarna prefixas per miljö (`dev:`, `preview:` eller `prod:`, se
`REDIS_KEY_PREFIX` i `src/lib/config.ts`) så miljöerna inte kolliderar även om
de delar databas (vilket de gör idag). Undantaget är kontots bygglås, som
medvetet saknar miljöprefix eftersom Development och Preview delar DEV-konton
och credits:

```
dev:cache:{key}                      → ad-hoc cache, TTL 1h
dev:prompt_handoff:{id}              → prompt-handoff, TTL 7 dagar
dev:audit:{auditId}                  → audit-resultat, TTL 24h
dev:preview-session:session:{chatId} → Tier-2 VM-session, TTL 2h
dev:brief:v1:{model}:{chat}:{hash}   → /api/ai/brief cache, TTL 24h
dev:generation-lock:{chatId}         → chattens bygglås, TTL 3 min (förnyas), skrivlås 60 s
sajtmaskin:shared-entitlement:user-generation-lock:{userId} → kontots bygglås, TTL 20 min, utan miljöprefix
sajtmaskin:dev:ratelimit:{endpoint}:{client}  → rate-limit räknare
prod:health:probe:*                  → backoffice self-test, TTL 30s
```

Källa: `src/lib/data/redis.ts` toppkommentar, `src/lib/api/ai/brief-cache.ts`,
`src/lib/gen/stream/generation-lock.ts`, `src/lib/rate-limit.ts`.

### Best-practices vi följer

Mappade mot Redis-skill-reglerna:

- **`data-key-naming`** ✅ — strikta prefix per kategori + miljö
- **`ram-ttl`** ✅ — TTL satt på alla cache-nycklar (ingen "för alltid")
- **`conn-pooling`** ✅ — singleton-klient per process
- **`conn-blocking`** ✅ — inga `KEYS`-anrop; kvarvarande SCAN sitter i
  `flushRedisCache` (batchad, hård cap) och i diagnos-scripten
- **`security-auth`** ✅ — credentials i `.env.local`, aldrig committat
- **`observe-commands`** ✅ — `DBSIZE` + `INFO` exponerat via Redis-hälsa-sidan

## Observability — backoffice-sidor

### "Databashälsa" (`backoffice/pages/database_health.py`)

- Lista över alla förväntade tabeller + faktiska som finns
- Rad-antal (estimate via `pg_class.reltuples`, exakt via `COUNT(*)` om man kryssar i)
- Index-status per tabell — saknade index markeras rött
- "Testa allt nu"-knapp → kör `npm run db:health` och visar JSON-svaret
- Snapshot-historik (ND-JSON) → linjegrafer över tid
- Foreigner: visar varning om DB:n matchar `.env.vercel.production.pulled`

### "Redis-hälsa" (`backoffice/pages/redis_health.py`)

- PING + INFO (version, uptime, memory)
- Per-prefix nyckel-counts (SCAN-baserat, max 50k samples)
- Probe: write → read → del på `<env>:health:probe:<ts>` (TTL 30s safe-net)
- Snapshot-historik → grafer över total_keys, latens, probe round-trip

### Alternativa diagnostikvägar

| Verktyg                        | Var            | Använd när                                                                                   |
| ------------------------------ | -------------- | -------------------------------------------------------------------------------------------- |
| `npm run db:health`            | CLI            | Samma som backofficen, JSON-svar i terminal                                                  |
| `npm run db:perf-indexes:dry`  | CLI            | Read-only plan: se vilka index som skulle skapas                                              |
| `npm run db:perf-indexes -- --reason "manual: …"` | CLI | Explicit DDL efter dry-run och verifierat mål; idempotens gör inte prod automatiskt säkert   |
| `npm run db:init`              | CLI            | Explicit setup av ny throwaway-/engångs-DB; kan även köra datamutationer i reparationssteg    |
| `npm run db:ensure`            | CLI            | Applicera väntande migrationsfiler på en redan initialiserad, verifierad DEV-DB och verifiera om |
| `npm run db:migrate:check`     | CLI            | Read-only: ligger den lokala DB:n efter?                                                      |
| `npm run redis:health`         | CLI            | Redis-statusen i JSON                                                                        |
| `/api/health`                  | HTTP           | Snabb live-check (Redis via ioredis + features). `ok` är false när Redis är påslaget men inte svarar; vanligt anrop svarar ändå 200 (byggaren läser `features`), `?probe=1` svarar 503 |
| `/api/metrics`                 | HTTP           | Prometheus-expo (renderas i Observability-sidan)                                             |

## Kostnads­bild — vad kostar vad?

| Tjänst                 | Plan idag   | Pris/månad | Vad du faktiskt använder                                                     |
| ---------------------- | ----------- | ---------- | ---------------------------------------------------------------------------- |
| **Supabase**           | Pro         | ~$25       | BARA Postgres + connection pooler. Ingen Auth, Storage, Realtime, PostgREST. |
| **Upstash Redis**      | Free        | $0         | En databas för dev, preview och produktion, tak 500 000 kommandon per månad. Taket nåddes 2026-12-10; byte till PAYG är beslutat men inte genomfört (D05) |
| **Vercel**             | Pro         | $20        | Hosting + Functions + Blob                                                   |
| **Anthropic + OpenAI** | Pay-per-use | varierar   | LLM-anrop                                                                    |

**Supabase Pro motiveras av**:

- Längre query-loggar (7 dagar vs 1 dag på Free)
- Point-in-time recovery
- Större compute (du kör Micro idag)
- Inga inaktivitets-pauseringar (Free pausar efter 7 dagars idle)

Din **`jakembase_dev`-databas** ligger på samma Pro-plan men har 0 trafik
i dashboard-räknarna eftersom direkta Postgres-connections inte räknas där
(de mäter bara PostgREST-trafik). Verklig query-trafik syns under
**Database → Reports**.

### Optimerings­scenarier (icke-bindande)

- **A. Status quo.** Supabase Pro kvarstår. Redis Free räcker inte längre (taket
  nåddes 2026-12-10); se D05 för betalplanen.
  Lägsta arbetsinsats; dagens kostnad är hanterbar.
- **B. Konsolidera dev till en Supabase-branch.** Branching ingår i Pro;
  spara $25/mån genom att inte ha ett separat dev-projekt. Kräver
  re-pointing av `.env.local` POSTGRES_URL.
- **C. Migrera dev-databasen till Vercel-managed Neon.** Free tier räcker
  för dev-trafik; auto-pausar vid inaktivitet. Kräver Drizzle-driver-byte
  (`drizzle-orm/node-postgres` → `drizzle-orm/neon-http`). Mest jobb,
  potentiellt största besparing.

Långbänken **bestämde inget** här — bara dokumentation. Frågan om
leverantörsbyte ligger på dig.

## Hur du säkrar dig mot framtida problem

1. **Kör Databashälsa-sidan en gång i veckan** (eller efter större
   schema-ändringar). Saknade index? → klicka knappen, kör `npm run db:perf-indexes`.
2. **Kör Redis-hälsa-sidan när du noterar slö rate-limit-respons** eller
   när memory-användningen i Upstash-dashboarden går upp.
3. **Spara snapshots** under båda sidorna efter varje större release →
   över tid får du grafer som visar trender (rader, latens, key-counts).

## Framtida arbete (känt, ej i denna runda)

- **P2: Konsolidera Redis-klienter.** Migrera `src/lib/data/redis.ts` från
  `ioredis` till `@upstash/redis` (HTTP). Pub/sub i `redis-pubsub.ts` får
  bytas mot DB-polling eller en webhook (REST stödjer inte pub/sub).
  Vinst: mindre cold-start, mindre bundle-size.
- **Zod-validering på alla API-routes.** Strikt input-validering. Stort
  arbete (40+ routes), men gör API:et idiotsäkert mot LLM-inducerad skräp-payload.
- **Drift-flag mellan `schema.ts` och `db-init.mjs`.** Idag är de två
  separata sources-of-truth som måste hållas synkade manuellt. Ett
  CI-test borde verifiera att Drizzle-schemat → CREATE TABLE matchar
  `db-init.mjs`. (Backoffice-sidan visar drift, men fångar inte alla
  former.)

## FK-cascade-graf

Visuell karta över FK-cascade-kedjan i Postgres efter migrationerna
`add-cascade-to-engine-fks.sql` och `add-cascade-engine-chats-project.sql`.

En `DELETE FROM app_projects WHERE id = $1` kaskaderar via FK:erna nedan och
rensar det mesta som hänger under projektet. Undantag (ingen FK) raderas
explicit i `deleteProject()` eller orphan:ar — se tabellen längst ned.

```mermaid
flowchart TD
  appProjects[app_projects]
  engineChats[engine_chats]
  engineMessages[engine_messages]
  engineVersions[engine_versions]
  engineGenLogs[engine_generation_logs]
  engineVerErr[engine_version_error_logs]
  genTelemetry[generation_telemetry]
  versionComments[version_comments]
  versionApprovals[version_approvals]
  projectData[project_data]
  projectFiles[project_files]
  imagesT[images]

  appProjects -->|CASCADE| projectData
  appProjects -->|CASCADE| projectFiles
  appProjects -->|CASCADE| imagesT
  appProjects -->|"CASCADE (NY)"| engineChats
  engineChats -->|CASCADE| engineMessages
  engineChats -->|CASCADE| engineVersions
  engineChats -->|CASCADE| engineGenLogs
  engineChats -->|CASCADE| engineVerErr
  engineChats -->|"CASCADE (NY)"| genTelemetry
  engineChats -->|"CASCADE (NY)"| versionComments
  engineChats -->|"CASCADE (NY)"| versionApprovals
  engineVersions -->|CASCADE| engineVerErr
  engineVersions -->|"CASCADE (NY)"| genTelemetry
  engineVersions -->|CASCADE| versionComments
  engineVersions -->|CASCADE| versionApprovals
```

### Tabeller utanför cascade-kedjan (medvetet)

| Tabell                                                | Varför ingen cascade                                                                                                                                                                                                                                                          |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media_library`                                       | Ägs av användaren, kan delas mellan projekt — ska överleva projekt-radering                                                                                                                                                                                                   |
| `domain_orders`                                       | Finansiella records. Behålls av `deleteProject()` och av städningen av anonyma projekt (betalningen och kundens domän överlever sajten); raderas bara av testprojektskriptet `cleanup-test-projects.mjs`                                                                                                                                                                                                |
| `company_profiles`                                    | `project_id` är `TEXT` **utan FK** → kaskaderar INTE. Raderas därför explicit, i samma transaktion som projektet, i alla tre raderingsvägarna: `deleteProject()`, städningen av gäst- och utkastprojekt (`deleteProjectAndData` i `src/lib/projects/project-cleanup.ts`) och `scripts/db/cleanup-test-projects.mjs`. |
| `prompt_logs`                                         | Telemetri, ska överleva projekt-radering så analytics inte tappas                                                                                                                                                                                                             |
| `llm_usage`                                           | Förbrukning är en ekonomisk händelse: `chat_id`/`version_id`/`user_id` är `TEXT` **utan FK** så kostnadshistoriken överlever att chatten städas bort, och anrop kan loggas innan en version finns (brief, scaffold-val). `run_id` är körningens requestnyckel (`claimKey`, plus `:repair-N` för en reparation); äldre rader har `root`/`repair-N`. `user_id` är `users.id` eller `guest:<sessionId>`. Alinas turer (fas `openclaw`) har `chat_id` och `session_id` men aldrig `version_id`, eftersom varje rad med versionens id ingår i dess avräkning; projekt och öppen version står i `meta`. Samma gäller gatewayanropen i tipsrutten och demons `chat`/`advice` (fas `openclaw`, `workload` `openclaw_tips`, `openclaw_demo_chat`, `openclaw_demo_advice`; F30): en rad per gjort anrop, också ett misslyckat, och tipsets eget pris är oförändrat. Shadow-anropen (fas `shadow`, `workload` `customer_interpretation_shadow` och `brief_starter_shadow`) är Sajtmaskins egenkostnad (F30): en rad per anrop, också ett misslyckat, med `run_id`, session och ägare men aldrig `version_id` och utan `meta.claimKey`, så varken efterstämplingen eller avräkningens återställning kan lägga dem i en version. `chat_id` finns bara när turen redan har en chatt (uppföljning); vid första bygget och i `/api/ai/brief` saknas den, och raden knyts till körningen bara via `run_id`. Alla rader i fas `openclaw` och `shadow` har `meta.customerBillable` `false`, och utan tokenantal eller pris står `meta.costStatus` `unknown` och `cost_microusd` `NULL`. Märkningen kommer från fasen själv (`OWN_COST_PHASES` i `src/lib/observability/llm-usage.ts`), inte från anroparen, så också Alinas källanalys (`read-task.ts`) och webbsökning (`agent-web-search.server.ts`) har den. En körning som schemat startar (F07 steg 2, `customerBillable: false` i usage-sammanhanget) skriver sina rader på samma sätt: `meta.customerBillable` `false`, aldrig `version_id` och utan `meta.claimKey`. `wipe-generated-sites.mjs` rensar den vid dev-reset. |
| `generation_billing_settings` / `generation_billings` | Prisregeln och de ekonomiska snapshotsen saknar innehålls-FK. Historiska debiteringar ska kunna revideras även efter att en chat/version har städats bort.                                                                                                                    |
| `pricing_settings`                                    | Singleton (`id = 'default'`) med operatörsstyrt domänpåslag och de fasta creditpriserna. Egen tabell, inte kolumner på `generation_billing_settings`: den ägs av LLM-avräkningen och fryses per generering. Ingen FK — raden beskriver produkten, inte ett projekt.          |
| Externa Supabase/Neon hos genererade sajter           | Ägs av användarens egna konto, helt utanför sajtmaskins DB                                                                                                                                                                                                                    |
| Vercel Blob/S3-payloads                               | Lever utanför Postgres, separat städ-flöde                                                                                                                                                                                                                                    |

## Referenser

- `src/lib/db/schema.ts` — Drizzle-schemat
- Migrationer: `src/lib/db/migrations/add-cascade-to-engine-fks.sql`, `add-cascade-engine-chats-project.sql`
- Cleanup-script: `scripts/db/cleanup-test-projects.mjs`
- Schema-form: [`docs/schemas/integrations-and-data.md`](../schemas/integrations-and-data.md) (tabeller och validatorer). Den här filen äger drift och översikt.
- `scripts/db/db-init.mjs` — CREATE TABLE-satser
- `scripts/db/add-performance-indexes.mjs` — perf-index-migration (denna runda)
- `scripts/db/db-health-check.mjs` — DB-diagnos-script
- `scripts/db/redis-health-check.mjs` — Redis-diagnos-script
- `src/lib/data/redis.ts` — ioredis-klient + cache-funktioner
- `src/lib/rate-limit.ts` — `@upstash/redis` HTTP-klient
- `src/lib/redis-pubsub.ts` — pub/sub för deploy-status
- Git-historik för tidigare lineage-loggar från 2026-04-24
