# Testning

Repots tester körs med [Vitest](https://vitest.dev). Den fulla sviten
(`npm run test:ci`) är `vitest run` och ingår i den tunga profilen i
[`.github/workflows/ci.yml`](../.github/workflows/ci.yml): push till `master`,
`workflow_dispatch`, PR mot `master` (promote), veckokörningen och PR mot
`preview` med etiketten `ci-tung` (ägarbeslut 2026-12-08). Övriga PR:er och
push till `preview` får standardprofilen: kontrakt, quality-core (typecheck,
lint, Postgres-kontrakt, stability, preflight), produktionsbygge och
schema-drift, medan required checknamn fortfarande publiceras. Bevisat safe
docs kör bara kontrakt. Begär tung CI med etiketten `ci-tung` på PR:en (startar
om körningen direkt) eller manuellt med `gh workflow run ci.yml --ref <gren>`.
Ett träd som redan passerat full profil körs inte om:
ready/reopened/labeled med samma head, bas och träd återanvänder det gröna
kvittot (`scripts/workflow/ci-receipt.mjs`). Ovanpå den finns smalare lanes:

| Lane                      | Kommando                               | Filnamn                            | Blockerar merge?                                                  |
| ------------------------- | -------------------------------------- | ---------------------------------- | ----------------------------------------------------------------- |
| Full svit                 | `npm run test:ci`                      | `*.test.ts(x)`                     | **Ja i tung profil** (`quality-tests`, fyra shards → `quality`)   |
| E2E-kontrakt              | `npm run test:e2e:contract`            | `e2e/deploy/**/*.smoke.spec.ts`    | **Ja i standard- och tung profil** (`quality-core` → `quality`)   |
| Projektpersistens-E2E     | `npm run test:e2e:project-persistence` | `e2e/project-persistence.spec.ts`  | **Ja i tung profil** (`quality-project-persistence` → `quality`)  |
| Deterministisk stabilitet | `npm run test:stability:blocking`      | allowlist i `check-contract.mjs`   | **Ja i standard- och tung profil** (`quality-core` → `quality`)   |
| Bred stabilitets-lane     | `npm run test:stability`               | `*.stability.test.ts(x)`           | Nej — bara lokalt, inget CI-jobb                                  |
| DB-backad                 | `npm run test:postgres`                | `*.postgres.test.ts`               | **Ja i standard- och tung profil** (`quality-core` → `quality`)   |

Den fulla sviten körs **utan databas**, med flit — se `test:postgres` nedan.
E2E-kontraktet kör Playwrights `--list`: det kompilerar och discoverar sviten
utan browser eller nätverk. Själva deploy-smoken är fortsatt separat och opt-in.
Projektpersistens-E2E kör riktig UI/API/DB-persistens i Chromium mot en efemär,
nätverksisolerad Postgres, utan delad databas eller providercredentials.

Live-tester med riktiga nätverksanrop (`*.live.test.ts`) skippas om inte
`SAJTMASKIN_LIVE_TESTS=1` är satt, så `test:ci` förblir hermetisk. Kör dem uttryckligen:
`$env:SAJTMASKIN_LIVE_TESTS='1'; npx vitest run src/lib/shadcn/tailark-oss.live.test.ts`.

## Vilka CI-jobb blockerar faktiskt merge

Ett jobb som failar hårt är inte samma sak som ett jobb som **hindrar merge** — det senare
kräver att jobbnamnet står som required status check i branchens ruleset. Den
versionerade projektionen för master finns i
[`.github/rulesets/protect-master.expected.json`](../.github/rulesets/protect-master.expected.json);
GitHubs live rulesets är mergeauktoritet. Mot `master` gör strict/up-to-date en
gammal grön körning otillräcklig när integrationsbasen har flyttat sig. `preview`
är inte strict (ägarbeslut 2026-12-09); där prövas det samlade resultatet av
push-CI efter merge och av promote-PR:ns fulla CI.

| Jobb                          | Failar hårt?                                                                         | Required (blockerar merge)?                                  |
| ----------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `quality`                     | Ja                                                                                   | **Ja**                                                       |
| `quality-core`                | Ja (körs i standard- och tung profil, inte vid bevisad docs-only)                    | **Ja, via `quality`-aggregatet**                             |
| `quality-tests`, `quality-project-persistence` | Ja (körs i tung profil)                                   | **Ja i tung profil, via `quality`-aggregatet**               |
| `quality-contracts`           | Ja                                                                                   | **Ja, via `quality`-aggregatet**                             |
| `backoffice-tests`            | Ja                                                                                   | **Ja**                                                       |
| `schema-drift`                | Ja                                                                                   | **Ja**                                                       |
| `build`                       | Ja                                                                                   | **Ja** — tillagd i rulesetet 2026-07-30 (#660)               |
| `dossier-acceptance`          | Ja; mot `preview` grönt `deferred-to-promote`-kvitto utom för en PR som ändrar en dossier eller har `ci-tung`, full matris mot `master` | **Ja**                                                       |
| `preview-host-guards`         | Ja                                                                                   | **Ja, via `quality`-aggregatet**                             |
| `dead-code` (orphan-filgrind) | Ja                                                                                   | **Ja, via `quality`-aggregatet**                             |

Delstegen är transitivt blockerande eftersom den required checken `quality` inte
blir grön om något av jobben är rött; i standardprofil får `quality-tests` och
`quality-project-persistence` vara `skipped`, och bara vid bevisad docs-only även
`quality-core`. Det finns inget
separat `stability`-jobb — `workflow:contract` förbjuder att CI dubblerar den
blockerande stability-allowlisten.

`db-blob-sync` ligger inte i `ci.yml` utan i eget workflow,
[`db-blob-sync-check.yml`](../.github/workflows/db-blob-sync-check.yml). Det är en
hård men icke-required kontroll: på PR körs den bara när workflowets egna
Python-inputs ändras och då utan credentials (ren script-smoke); live-gaten mot
DB och Blob körs bara på push/dispatch till `master`.

## Build-grinden

I standard- och tung profil kör `build`-jobbet `npm run build` (som i sin tur kör
`prebuild`: `preflight:common` + `embeddings:ensure`) **utan secrets**.
Det finns för att `next build` ska köras nyckelfritt i CI även när en Vercel
Preview uteblir eller misslyckas. typecheck och lint täcker inte
build-tidsfel som route-config, RSC-gränser eller prerender-fel.

Bygget är verifierat nyckelfritt — behöver det plötsligt en secret är det en regression i
env-hanteringen, inte ett skäl att ge jobbet credentials.

## `test:stability` — stabilitets-lane

En liten, snabb lokal lane som låser **större buggar och UX-invarianter** — inte en bred
regressionssvit. Den kör två saker, i ordning:

1. `npm run db:schema-drift` — deterministisk, nyckelfri (kräver ingen DB) gate som låser att
   avsett schema (`src/lib/db/schema.ts`) matchar applicerat (`db-init` + migrations).
2. Kuraterade stabilitetstester via egen vitest-config ([`vitest.stability.config.ts`](../vitest.stability.config.ts)):
   filer som heter `*.stability.test.ts(x)`.

Lanen kör grönt även med **noll** stabilitetstester (`--passWithNoTests`). Testfallen läggs
in efter hand (t.ex. aktivitet S2/S3) och varje fall ska peka på sin källa (se
[`delivery-bias.md`](delivery-bias.md)).

## Stabilitet och DB-grindar i CI

Den breda `test:stability`-lanen har inget eget CI-jobb. Dess två delar täcks i stället
av blockerande grindar (grandmaster S4):

| Del                                                                  | CI-jobb                                                                                            | Trigger                                                                | Blockerande?                                       | Varför                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `db:schema-drift`                                                    | `schema-drift`                                                                                     | standard- och tung profil; docs-kvitto vid bevisad docs-only           | **Ja** — hård gate                                 | Deterministisk, nyckelfri, billig → trygg att blockera                                                                                                                                                                                          |
| Deterministisk `*.stability.test.*`-allowlist                        | `quality` (`quality-core`-steget `test:stability:blocking`)                                        | standard- och tung profil; hoppas bara över vid bevisad docs-only      | **Ja** — hård gate                                 | Alla nuvarande stability-filer är hermetiska (ingen nätverk/DB/väggklocka); allowlisten ägs av `scripts/workflow/check-contract.mjs`                                                                                                            |
| Stability-discovery = allowlist                                      | `quality` (`quality-contracts`-steget `test:discovery:check`)                                      | varje PR-head och push                                                 | **Ja** — hård gate                                 | En ny `*.stability.test.ts(x)` som inte finns i allowlisten fäller grinden, så ingen stability-fil kan hamna utanför den blockerande mängden                                                                                                    |
| Ordlista-check (`check:terms`)                                       | `quality` (`quality-contracts`-steget, `continue-on-error`)                                        | varje PR-head och push                                                 | **Nej** — rådgivande                               | Bred prosascanning; terminologi-ownership blockerar separat via `check:terms:contract`                                                                                                                                                          |
| Integrationsbas + checkproveniens | GitHubs required checks (strict mot `master`) | Native ruleset mot aktuell PR-head; mot `master` även bas | **Ja** | Ny head kräver nya giltiga resultat, mot `master` även flyttad bas; mot `preview` prövar push-CI det samlade resultatet efter merge. Ingen separat tidsgrind eller custom check används. |
| Prod-migrationer (`scripts/db/migrate-prod.mjs`)                     | Endast explicit CLI                                                                                | Separat ägarauktoriserad DB-plan; aldrig generell CI push/dispatch     | Ingen automatisk apply-lane                        | Preview/Development delar DEV; Production har PROD. Direkt/session-mode för DDL/lås, kompatibilitet och rollback granskas separat. Se [DB-runbook](runbooks/db-migrations.md).                                                                                               |
| Additiv-bara-grind (`scripts/db/check-additive-migrations.mjs`)      | Explicit read-only riskkontroll                                                                    | Före en separat planerad live-apply                                    | Inte ett apply-mandat                              | Granskar pending SQL; additivt är inte ett bevis på ofarligt/låsfritt beteende. Promote är inte en atomisk schema-/kodväxling.                                                                                                                  |
| Ledger-verifiering (`scripts/db/check-migrations-applied.mjs`)       | `prod-migrations-applied`                                                                          | Betrodd push/dispatch till `preview` eller `master`, aldrig PR-secrets | Read-only, hårt fel vid main-secret-/identitetsfel | Ingen apply eller självläkning; pending migrationer kräver en separat granskad DB-plan.                                                                                                                                                         |
| Live schema-paritet (`scripts/db/check-schema-parity.mjs`)           | `db-schema-parity`                                                                                 | Betrodd push/dispatch till `preview` eller `master`, aldrig PR-secrets | Read-only, hårt fel vid main-secret-/identitetsfel | Jämför dev/prod; applicerar inga migrationer eller prestandaindex. Röd drift behöver inspekteras, inte auto-repareras.                                                                                                                          |
| Schemalagd paritets-vakt (samma skript, read-only)                   | `db-schema-parity-scheduled` ([`db-schema-parity.yml`](../.github/workflows/db-schema-parity.yml)) | cron dagligen + manuell dispatch                                       | Hård gate (rött = verklig drift)                   | Fångar drift som uppstår **mellan** master-pushar, t.ex. manuell DDL i Supabase-dashboarden                                                                                                                                                     |

- Det blockerande `schema-drift`-jobbet kör enbart `npm run db:schema-drift` (utan `continue-on-error`).
  Ett rött resultat stoppar push/PR/merge → fångar t.ex. tabell/index som finns i `schema.ts`
  men saknas i `db-init.mjs` (tyst drift på nya miljöer).
- `npm run test:stability` (schema-drift + hela stability-configen) körs bara lokalt.
  `workflow:contract` förbjuder ett CI-jobb som dubblerar den blockerande allowlisten.

| Körläge | Kommando / trigger                                       | Blockerande?                           |
| ------- | -------------------------------------------------------- | -------------------------------------- |
| Lokalt  | `npm run test:stability:blocking`                        | —                                      |
| Lokalt  | `npm run test:stability` (innan commit, sekunder)        | —                                      |
| PR/push | jobbet `schema-drift` (standard- och tung profil)        | **Ja** — hård gate (bara schema-drift) |
| PR/push | `test:stability:blocking` i `quality-core` (standard- och tung profil) | **Ja** — hård gate (allowlist) |
| PR/push | `test:discovery:check` i `quality-contracts`             | **Ja** — discovery måste = allowlist   |

## Dokumentations- och kontraktsgates

Dokumentation verifieras bottom-up i samma `quality`-jobb som kodkontrakten:

| Kontroll                    | Roll                                                                                                                                                 | Kommando                       |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Genererade kontraktsdocs    | Blockerar om committed projektioner avviker från runtimeägare, schemas, registries eller policies                                                    | `npm run docs:check`           |
| Aktiva dokumentationslänkar | Blockerar brutna relativa paths i aktiva Markdown-ytor; historiska källfiler ligger utanför den blockerande mängden                                  | `npm run docs:links`           |
| Terminologi-ownership       | Blockerar parallella glossary-paths, dubletter och uttryckligen förbjudna legacyalias                                                                | `npm run check:terms:contract` |
| Generator-/guardtester      | Blockerar regressioner i docs-generatorer och kontroller                                                                                             | `npm run docs:test`            |
| Bug-backloggens format      | Blockerar avbockade `[x]`-rader kvar i Aktiv kö, rader som motsäger sin egen status, saknade/återbrukade `SM-###`-ID och saknade kanoniska sektioner | `npm run check:bug-backlog`    |
| Bred termtäckning           | Rådgivande signal; historikytor ingår inte                                                                                                           | `npm run check:terms`          |

Bug-backlog-checken låg tidigare inuti `preflight:common` och därmed även i Vercels
`prebuild` — en bokföringsmiss i en markdown-fil kunde alltså fälla **prod-bygget** (hänt:
#368). Den är blockerande på PR precis som förut, men ligger utanför build-kedjan.

Ändra först den kanoniska ägaren. Kör därefter eventuell generator och sist
kontrollerna. Redigera inte en generated-fil manuellt för att få CI grön.

## `test:postgres` — DB-backad lane (riktig databas)

En tredje lane för kontrakt som **bara** kan bevisas mot en riktig Postgres:
DB-genererade kolumner, triggers, index och SQL som en mock per definition inte
kan verifiera. Filnamn: `<namn>.postgres.test.ts`.

Första fallet är `files_revision` (`scripts/db/files-revision-contract.postgres.test.ts`):
kolumnen är `GENERATED ALWAYS AS (md5(files_json)) STORED`, så en mock kan bevisa
att Drizzle _formulerar_ en subselect men aldrig att Postgres räknar om värdet.

Andra fallet är läsarsidan av samma primitiv
(`scripts/db/content-revision-readers.postgres.test.ts`): revisionsgrinden i
kvittots UPDATE och verdikt-läsarens radval. Den bevisar också att Postgres'
`md5()` och Nodes `createHash("md5")` ger samma värde — antagandet hela
jämförelsen står på, och något en mock aldrig kan visa.

### Varför en egen lane och inte bara en env-variabel

`test:ci` körs **medvetet utan databas**, och flera tester verifierar just att
appen degraderar snyggt när den saknas. Sätter man `POSTGRES_URL` för hela
`quality`-jobbet ändras förutsättningen för dem tyst. Lanen håller den
skiljelinjen i konfigurationen i stället för i en miljövariabel.
`vitest.config.ts` exkluderar globen; `vitest.postgres.config.ts` kör bara den.

### Säkerhet — dessa tester SKRIVER rader

| Skydd                              | Mekanism                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Vägrar allt utom en dev-target     | Repots egen `scripts/db/check-db-env-target.mjs` (`expect: "dev"`). En prod-URL ger SKIP, inga skrivningar |
| Skippar rent utan databas (lokalt) | Utvecklare utan `.env.local` får inte ett rött test för en databas de inte har                             |
| Städar efter sig                   | Skriv allt under en `engine_chats`-rad och radera den i `afterAll` — resten hänger i `ON DELETE CASCADE`   |

### Två spärrar mot false-green

Vitest avslutar med **0** för skippade tester, så en försvunnen databas i CI hade
gett en grön grind utan att något bevisats. Därför:

| Spärr                                   | Vad den stoppar                                                                                                              |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `REQUIRE_POSTGRES_TESTS=1` (sätts i CI) | Ett **hopp** räknas som fel i stället för att passera tyst                                                                   |
| **Inget** `--passWithNoTests` på lanen  | En **omdöpt eller borttagen** fil faller på "No test files found". Filens egen grind kan bara larma om filen faktiskt laddas |

Stability-lanen har `--passWithNoTests` eftersom den legitimt kan vara tom. Den
här lanen får inte vara det — kopiera inte flaggan hit.

### Var databasen kommer ifrån

| Läge                  | Databas                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Lokalt                | Dev-Supabase via `.env.local` (testet laddar filen självt)                                                                   |
| CI (`quality`-jobbet) | Efemär vanilla `postgres:16` (ingen Supabase-`service_role`) + `POSTGRES_HOST_AUTH_METHOD=trust`, följd av `npm run db:init` |

`db:init` skapar `service_role` som `NOLOGIN` så `CREATE POLICY … TO postgres, service_role` kan köras; testerna ansluter fortfarande som `postgres`. Healthcheck är `pg_isready -U postgres` — utan `-U` loggar containern `FATAL: role "root" does not exist` var 10:e sekund under hela jobbet (inte bara i starten). `trust` är medvetet: efemär localhost-container, och ett inbäddat lösenord i en committad fil är det mönster GitGuardian flaggar.

Dev-Supabase används **inte** i CI: varje PR hade skrivit i en delad databas och
samtidiga PR:er kunnat kollidera.

```powershell
npm run test:postgres    # kräver en dev-POSTGRES_URL, annars skippas den
```

## Skriva en stabilitetstest

- Namnge filen `<namn>.stability.test.ts` (eller `.tsx`) så plockas den upp av lanen.
- `test:ci` exkluderar `*.stability.test.ts(x)` i [`vitest.config.ts`](../vitest.config.ts).
  Filen måste i stället läggas till i allowlisten (`BLOCKING_STABILITY_TESTS` i
  `scripts/workflow/check-contract.mjs` och `test:stability:blocking` i `package.json`) —
  annars fäller `test:discovery:check` grinden. Den blockerar därefter i `quality-core`, så
  bara hermetiska, deterministiska fall hör hemma här.
- Lägg bara till tester enligt disciplinen i [`delivery-bias.md`](delivery-bias.md).
