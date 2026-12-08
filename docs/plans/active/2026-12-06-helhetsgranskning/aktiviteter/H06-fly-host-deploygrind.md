# H06: Fly-hosten: deploygrind och automatisk deploy

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 4 |
| Gäller | Fly-appen `vm-fly-jakem`, som delas av produktion och staging |
| Ägarbeslut | Automatisk deploy från GitHub Actions (åtgärd 3, egen PR) kräver hemligheten `FLY_API_TOKEN` och är en CI-behörighet: registrerat ägarbeslut på PR:en. Deploygrinden i `deploy.cjs` kräver inget beslut, men varje Fly-deploy når produktionen: en deploy görs av Jakob, på hans uttryckliga begäran eller (sedan 2026-12-08) av en agent när promoten kräver den och `--plan` är granskad ([ägarbeslut](../../../../decisions/README.md)). Omdeployen 2026-12-06 gjordes på ägarens begäran («kan du inte starta om min fly eller göra så att de startas om?»); att den togs från `origin/preview` var orkestratorns val. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1959, mergad till `preview` (`9429b4fe4`). Ingen Fly-deploy gjordes i PR:en.

**Omdeploy:** 2026-12-06 10:03Z deployades hosten om från `54423dc72` (då `origin/preview`), Fly-release v75, och `/health` visade samma SHA. Föregående release v74 var byggd från grencommiten `a2c944fc5` och saknade #1826, #1901 och #1916. Senare releaser enligt `fly releases`: v76 (2026-12-06 23:28Z, källcommit inte kontrollerad), v77 (2026-12-07 13:36Z) från `aac3a041f` vid promoten #1995 och v78 (15:11Z) från `edff23ea2` vid promoten #2002. Efter v77 och v78 visade `/health` samma SHA.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Spärra deploy utanför preview och master | Byggd | `deploy.cjs` kräver att HEAD finns i `origin/preview` eller `origin/master` (nödflagga `--allow-unmerged`) och läser `/health` efter deploy. README säger att hosten delas av produktion och staging. |
| 2. Synlighetsluckor i kort-sidesvägen | Byggd | `invisible` och `inert` räknas som dolda. Ändringen körs i hosten och finns i drift sedan senast v77 (2026-12-07). |
| 3. Automatisk deploy (H06b) | Återstår | CI-behörighet. Kräver `FLY_API_TOKEN` och registrerat ägarbeslut, egen PR. |

**Uppföljning ur granskningarna:** deploygrinden tillåter att en gammal mergad commit deployas (P2 i första granskningen). Hosten deployades om på ägarens ord vid båda promoterna 2026-12-07 från promotens källcommit, så `preview-host/` i drift är densamma som på `master`.

## Mål

Preview-hosten ska bara kunna deployas från en commit som finns i `origin/preview` eller `origin/master`, och en mergad hoständring ska inte kunna bli liggande odeployad.

## Klart när

- `deploy.cjs` vägrar en HEAD som inte är förfader till `origin/preview` eller `origin/master`, med en uttrycklig nödflagga.
- Efter deploy jämförs `release.sourceSha` i `/health` med avsedd commit.
- Automatisk deploy efter merge (åtgärd 3) finns i en egen PR med registrerat ägarbeslut, eller står kvar som öppen ägaruppgift i masterplanen.

## Åtgärder

### 1. Spärra deploy av Fly-hosten från commits utanför preview och master

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Fram till 2026-12-06 körde produktionens kunder en host från en omergad grencommit (v74, `a2c944fc5`) som saknade #1826, #1901 och #1916. Omdeployen är gjord (v75, se Läge). Vid granskningen saknade `deploy.cjs` en ancestry-kontroll, så det kunde hända igen. Hosten saknar staging, så varje deploy når produktion.
- **Hur:** 1) Utfört 2026-12-06: omdeploy från `54423dc72` (origin/preview), release v75; se Läge. 2) Lägg till en grind i preview-host/scripts/deploy.cjs: kör `git fetch origin preview master`; HEAD måste klara `git merge-base --is-ancestor HEAD origin/preview` eller `git merge-base --is-ancestor HEAD origin/master`, annars avbryts deployen om inte en uttrycklig nödflagga (t.ex. `--allow-unmerged`) anges. Testa i preview-host/scripts. 3) Lägg till en rad i preview-host/README.md (Deploy till Fly) om att hosten delas av produktion och staging.
- **Risk:** Låg för grinden. Grinden släpper igenom varje commit som finns i origin/preview, också opromotad kod. 2026-12-06 körde hosten v75 med preview-kod (`54423dc72`), inklusive #1945 före promote; den förra releasen v74 var byggd från #1945-grenen och innehöll redan samma kod. Vid promoterna 2026-12-07 deployades hosten om från promotens källcommit (v77 och v78), så den kör samma `preview-host/` som `master`.

### 2. #1945: täta synlighetsluckorna i kort-sidesvägen

- **Insats:** S. **Påverkan:** 1.
- **Varför:** En dold rubrik som råkar matcha titeln ska inte släppa readiness.
- **Hur:** preview-host/src/runtime/readiness-html.js:47-55: räkna klassen 'invisible' (utan synlig brytpunktsklass) och attributet 'inert' som dolda. Lägg till fallen i preview-host/scripts/test-runtime-guards.mjs:850-866. Låt opacity-0 vara kvar, eftersom animerade hjältar annars blir false-red.
- **Risk:** Låg. Bara den korta vägen påverkas.

### 3. Automatisk deploy av hosten efter merge (egen PR)

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Målet säger att en mergad hoständring inte ska bli liggande odeployad. I dag deployas hosten för hand.
- **Hur:** I en egen PR, inte i grind-PR:en: ett workflow som deployar `preview-host` vid push till preview och/eller master när `preview-host/**` ändrats, med samma grind som i åtgärd 1. PR:en kräver registrerat ägarbeslut (CI-behörighet, `pr-merge.mdc` punkt 3) och hemligheten `FLY_API_TOKEN`, som ägaren lägger in (ägaruppgift i masterplanen).
- **Beror på:** Åtgärd 1 (grinden).
- **Risk:** Hosten delas av produktion och staging, så varje automatisk deploy når produktion.

## Fynd och bevis

### Delad Fly-host (prod+staging) kör ommergad grencommit som saknar mergade host-fixar från master

- **Allvar:** medel efter motgranskning (delvis). **Typ:** kontraktsbrott.
- **Bevis:** GET https://vm-fly-jakem.fly.dev/health → release.sourceSha=a2c944fc5 (commit på #1945-grenen, merge-base med preview = a6e1bedfd #1820 2026-11-28). git merge-base --is-ancestor d7bf1a9e1 a2c944fc5 → NOT; git diff --stat a2c944fc5 origin/master -- preview-host/ → 24 filer (+965/-178), bl.a. preview-proxy.js (#1826 public-alias), package-install/machine-runtime (#1916 delta-install), verify-jobs/routes (installMetrics). fly.toml:31 listar både sajtmaskin.se och preview.sajtmaskin.se. deploy.cjs:20 deployar lokal HEAD utan ancestry-kontroll.
- **Scenario:** Produktionsappen (master e296d36) använder en host där #1826, #1901 och #1916 saknas. Följden: public-filer med alias-sökväg ger 404 i förhandsvisningen, delta-installationen används inte (långsammare previews) och installMetrics saknas. Varje grendeploy når kunder direkt, eftersom hosten saknar staging.
- **Motgranskning:** Alla fakta stämmer när jag kör dem själv. GET https://vm-fly-jakem.fly.dev/health (09:28Z) ger sourceSha=a2c944fc5 (2026-12-06 08:56, 'Limit responsive visibility…'). Ingen lokal branch innehåller den. merge-base med origin/preview = a6e1bedfd (#1820). `git merge-base --is-ancestor d7bf1a9e1 a2c944fc5` ger NOT, men d7bf1a9e1 finns i både origin/preview och master (e296d3602 #1942). `git diff --stat a2c944fc5 origin/master -- preview-host/` ger 24 filer, +965/-178. Diffen innehåller isDeclaredPublicFile-aliaslogiken (preview-proxy.js:690-705 på master) och installMetrics i verify-jobs.js. preview-host/README.md:319 säger 'Samma host betjänar produktion, staging och lokal dev'. fly.toml:31 listar både prod- och preview-origins. deploy.cjs:20-25 tar `rev-parse HEAD` och kontrollerar bara smutsiga build-inputs, aldrig att HEAD är förfader till origin/master eller preview. #1945:s egna filer (readiness-html.js, package*.json) är identiska med 3cfe23ccb. Allvaret är för högt satt: appen tål att installMetrics saknas (preview-host-client.test.ts:660/778 väntar sig null). Alias-404 gäller bara filnycklar med `\`, `//` eller `.`/`..`-segment (regex i diffen), och utebliven delta-install ger långsammare previews, inte fel. Ingen dataförlust och inget säkerhetsfel. Kärnan håller: deployvägen saknar ancestry-grind, och just nu kör prod en ogranskad grencommit. Det rättas med en S-insats (omdeploy från preview/master plus en ancestry-kontroll i deploy.cjs).

### #1945: stubbsidor och klientrenderade skal räknas nu som klara, och några synlighetsklasser missas

- **Allvar:** låg, inte motgranskat. **Typ:** false-green.
- **Bevis:** readiness-html.js:57-61 och 76: kort sida godkänns om en h1 i main exakt matchar <title>. Skydden finns: res.ok (process-lifecycle.js:590-599), byggoverlay före textkollen (764-777), väntande $?/$!/$~-gränser (readiness-html.js:6 och 13-21). Egen probe (scratchpad\p01-publicering\readiness-probe.cjs) gav true för '<main><h1>Titel</h1></main>', för ett CSR-skal med tom root, för class=invisible, för inert och för opacity-0. 404-sidor och $!-gränser gav false.
- **Scenario:** En generering som bara gav en stubbsida med företagsnamnet, eller en klientsida som kraschar i webbläsaren, blir readinessState=ready direkt. Tidigare föll den på empty-body efter 90 s och kunde starta reparation (process-lifecycle.js:1365-1376). Publiceringsgrinden påverkas inte, eftersom den läser verification_state.

### Readiness med lång text ignorerar Suspense-fallback och dold text (fanns före #1945, som behöll beteendet)

- **Allvar:** låg, inte motgranskat. **Typ:** false-green.
- **Bevis:** readiness-html.js:24-29: om regex-strippad text är minst 50 tecken returneras true utan att väntande eller avbrutna gränser och hidden/aria-busy räknas bort. Probe med '<!--$?-->…<p>Laddar innehållet … (≥50 tecken)</p><!--/$-->' gav true.
- **Scenario:** En sida som bailar ut till klientrendering och har en lång laddningstext märks ready, trots att innehållet aldrig renderats på servern.
