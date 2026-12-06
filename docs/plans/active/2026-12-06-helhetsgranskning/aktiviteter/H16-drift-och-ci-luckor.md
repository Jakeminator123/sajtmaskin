# H16: Drift och CI: fastnade byggordrar, lätt CI-profil och larm

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 3 |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | Produktion och CI |
| Ägarbeslut | Ändring av CI-profilen ändrar beslutet 2026-11-18 (CI / Actions-minuter) i `docs/decisions/README.md` och är en CI-behörighet: registrerat ägarbeslut på PR:en och uppdaterad registerrad. Larmet (åtgärd 4) är en ny yta som väntar på ägarens uttryckliga OK (beslut N1 i masterplanen). Omstartsövningen (åtgärd 5) är ett produktionsavbrott och körs bara av Jakob eller med hans mandat för exakt tidpunkt. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1962, mergad till `preview` (`62c98a9c4`). #1963 (H16b), mergad till `preview` (`c6a07ba62`); ägarbeslutet är registrerat som PR-kommentar, eftersom PR:en ändrar en grind.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Tidsgräns för byggorder | Återstår | Byggdes inte: en utgången order kan ge en andra version och en andra debitering (se åtgärd 1). En säkrare variant kräver egen PR, granskning och registrerat ägarbeslut (masterplanens ägaruppgift; rör debiteringen, `pr-merge.mdc` punkt 3). |
| 2. False-green i preview-mandatet | Återstår | CI-behörighet; kräver registrerat ägarbeslut (ändrar beslutet 2026-11-18). |
| 3. Ingen Vercel-prisfråga för `.se` och `.nu` | Byggd | Loopia svarar ensam, annars DNS och referenspris. Köpbarheten är oförändrad. |
| 4. Driftlarm | Återstår | Ny yta; väntar på ägarens OK (N1) och en kanal som ägaren väljer. |
| 5. Omstartsövning | Återstår | Produktionsavbrott; görs av Jakob eller på hans mandat. |
| 6. Mindre och tätare promote | Delvis | Checkpunkten för Fly-hosten finns i promote-utskriften. Takten är ägarens beslut; ingen promote har körts. |
| H16b. Commit-skyddet läser policyn från sitt eget repo | Mergad (#1963) | Granskningen gav MERGE på `f082aead2` och på merge-deltat `bd6471ba5`. |

**Uppföljning ur granskningarna:**

- Promote-stegets andra git-kommando gav falskt larm när Fly-hosten deployats från master-squashen (#1962, P2, påverkan 1). Rättningen finns i [H18](H18-uppfoljningar-ur-granskningarna.md) (#1968, U4).
- Arbetsflödet `PR base guard` (`.github/workflows/pr-base-guard.yml`) gav `startup_failure` på alla 365 körningar från 2026-12-02 23:11Z till 2026-12-06 16:32Z (före det `skipped`). Det är ingen obligatorisk kontroll på `preview`. Utredningen (read-only):

  | Fråga | Svar |
  |---|---|
  | Är filen trasig? | Nej. Den är oförändrad sedan #1752 (2026-11-18). |
  | Orsak | Körningarnas annotation säger att GitHub som standard stoppar `pull_request_target` i publika repon, och att eventet kräver en Actions-policy. Repot är publikt. |
  | Fler drabbade | `pull_request_target`-körningarna i `dependabot-automerge.yml` föll på samma sätt. Dess `workflow_run`-körningar startade som vanligt. |
  | Läge 2026-12-06 | Repopolicyn 24882 skapades 16:33Z. Den släpper `pull_request_target` och `workflow_run` bara för de två filerna. Sedan 16:35Z startar `pull_request_target`-körningarna i båda filerna igen; jobben hoppas över när villkoren inte träffar. Vem som skapade policyn syns inte i API:t. |
  | Kvar | Ägaren behåller policyn, eller tar bort basvakten och uppdaterar då `.github/README.md` och kontraktet i `scripts/workflow/check-contract.mjs` (masterplanens ägaruppgift). |
- #1963: fail-closed-testet (c) godtog vilket nekande som helst (P2, påverkan 1). Rättningen finns i [H18](H18-uppfoljningar-ur-granskningarna.md) (#1968, U5).
- #1963 redovisar tre äldre fynd som inte rättas där: `git -C "<sökväg>"` tappas när sökvägen innehåller ordet `commit`; git-alias läses från hookens katalog; `shell-guard.mjs` faller tillbaka på `process.cwd()` om `CLAUDE_PROJECT_DIR` saknas.

## Mål

En byggorder ska inte kunna stå som pågående för alltid, och en grön obligatorisk kontroll ska betyda att build och tester kördes.

## Klart när

- En byggorder utan avslut får en tidsgräns och markeras som misslyckad.
- Lätt profil kan inte ge gröna obligatoriska kontroller på en preview-push utan att build körts.

## Åtgärder

### 1. Tidsgräns för byggorder som aldrig avslutas

- **Insats:** S. **Påverkan:** 3.
- **Varför:** En dödad Vercel-funktion lämnar ordern 'pending' för alltid, och samma text följer samma döda order.
- **Hur:** src/lib/db/services/build-request.ts readBuildRequestOutcome: läs prompt_handoffs.created_at; pending, inte avslutad och äldre än 950 s plus marginal utan versionId → returnera 'failed' (eller nytt tillstånd 'expired') så att klienten startar en ny order. Klienten hanterar redan ConfirmedBuildFailure (useSendMessage.ts:796). Test i scripts/db/build-request.postgres.test.ts. Bygg bara den säkrare varianten under Risk.
- **Risk:** Marginalen måste överstiga maxDuration (950 s) så att en levande körning inte dubbleras. Debiteringen sker före avslutet, inte efteråt (läst på `279d8321a`):
  1. `src/lib/gen/stream/finalize-version/runner.ts:720-735` sparar versionen.
  2. `src/lib/providers/own-engine/generation-stream-post-finalize.ts:152` debiterar (`commitCredits`).
  3. Först därefter markeras ordern klar: `:279` (`onDoneEmitted`) → `src/lib/providers/own-engine/generation-stream.ts:803-806` → `completeBuildRequest` (`src/lib/api/engine/chats/chat-message-stream/handler.ts:1044`, `src/lib/api/engine/chats/create-chat-stream-post.ts:1208`).
  4. Avbryts körningen mellan steg 1 och 3 och ordern sedan räknas som misslyckad, ger klienten upp (`src/lib/hooks/chat/build-request.ts:265`) och nästa sändning får ett nytt order-id (`:74`). Det ger en andra version och en andra debitering.

  Säkrare variant (förslag i #1962): skriv en hållbar markör "artefakt kan finnas" på ordern före sparandet och debiteringen. En utgången order blir `failed` bara när markören saknas, annars `unknown`. Tröskeln bör vara kontolåsets 20 minuter, inte 950 s plus en godtycklig marginal.

### 2. Stäng false-green-luckan i preview-mandatet

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Lätt profil ger gröna obligatoriska kontroller utan build eller tester, och det stående mergemandatet läser bara 'gröna kontroller'.
- **Hur:** Antingen: aggregatet quality i .github/workflows/ci.yml ska bli rött när scope=pr-light och diffen innehåller runtimekod på en PR som inte är draft. Eller: lägg till i .cursor/rules/pr-merge.mdc punkt 4 att fullt kvitto (run-full-ci eller ready_for_review) krävs, och kör `npm run claude:sync` och workflow:contract.
- **Risk:** Den lätta profilen är ett ratificerat ägarbeslut ([docs/decisions/README.md](../../../../decisions/README.md), raden 2026-11-18 CI / Actions-minuter: "Övriga PR-headar publicerar light-kvitto … så required checks förblir gröna"). Båda alternativen är förslag om att ändra det beslutet. Alternativ 1 vänder beslutet, och då uppdateras registerraden i samma PR. Alternativ 2 lägger till ett krav på mergemandatet. Ändringen rör CI-behörighet och grindar och kräver därför registrerat ägarbeslut enligt pr-merge.mdc punkt 3. Fler fulla körningar ger fler betalda minuter.

### 3. Hoppa över Vercel-prisfrågan för TLD:er som inte stöds (.se)

- **Insats:** S. **Påverkan:** 1.
- **Varför:** Felbrus i runtimefelen, och .se är huvud-TLD:n för målgruppen.
- **Hur:** src/lib/domains (resolveDomainOffer/getQuote): fråga inte Vercel om .se och .nu; gå direkt till Loopia eller extern köplänk och logga på info-nivå. Test i domains/check/route.test.ts.
- **Risk:** Låg.

### 4. Larm för gateway, Fly-host och OOM

- **Insats:** S. **Påverkan:** 3. **Ny yta; väntar på ägarens OK (beslut N1).**
- **Varför:** I dag finns bara en operatörslokal Render-webhook. Ingen märker automatiskt att readiness faller, att Fly-hosten avviker från regeln i H06 eller att minnet tar slut (OOM).
- **Hur:** En liten schemalagd kontroll (Vercel cron eller ett GitHub Actions-schema) som läser /api/openclaw/health (readiness=ready) och Fly /health (sourceSha är förfader till origin/preview eller origin/master och inte äldre än senaste hoständring där, enligt regeln i H06) och skickar ett ping till Jakob vid avvikelse. Kanalen och dess hemlighet väljs och läggs in av ägaren (ägaruppgift i masterplanen). Peka Render-webhookens OOM-/server-händelser till samma kanal. Dokumentera i docs/runbooks/openclaw-gateway.md.
- **Risk:** Health-anropet får inte göra betalda modellanrop (det gör det inte i dag enligt DEPLOY_INFO.txt:192).

### 5. Omstartsövning för gatewayn utanför kundtid

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Rapportens punkt 13. Vi vet inte vad OpenClaws omstartsåterställning gör med stateless HTTP-turer (kostnad eller fel), eller hur lång tid omstarten tar med doctor.
- **Hur:** Starta en Alina-tur och ett bygge och gör sedan Manual Restart i Render. Mät tiden till /health=200, läs loggen efter restart-recovery och restart-unrecoverable, och kontrollera att bygget blir klart och att kunden får ett begripligt fel. Skriv in utfallet i docs/runbooks/openclaw-gateway.md. Spela inte upp HTTP-turer om övningen visar att de körs om.
- **Beror på:** Kostnads- och kapacitetsskydd för Alina före trafik
- **Risk:** Render-tjänsten är produktionens gateway; några minuters avbrott för Alina. Stopp: agenten gör inte omstarten själv utan Jakobs uttryckliga mandat för exakt tidpunkt (ägaruppgift i masterplanen).

### 6. Mindre och tätare promote, med gateway-ändringar separat

- **Insats:** S. **Påverkan:** 2.
- **Varför:** 1848 sökvägar på nio dagar gör både felsökning och återställning dyr, och en promote som rör infra/openclaw startar om Alina.
- **Hur:** Föreslå ägaren en takt med mindre promotes (`npm run promote` körs bara med Jakobs mandat för varje promote; M1 gäller fram till dess). Lägg infra/openclaw-ändringar i en egen promote utanför kundtid. Lägg till en checkpunkt i promote-utskriften om att Fly /health.release.sourceSha följer regeln i H06 (byggd i #1962: `buildPromoteRemainingSteps` i `scripts/workflow/promote.mjs`).
- **Risk:** Fler produktionssläpp kräver Jakobs uttryckliga mandat varje gång.

### H16b. Commit-skyddet läser policyn från sitt eget repo

- **Insats:** S. Hittades under helhetsgranskningen 2026-12-06.
- **Varför:** Claude kör hooken från sessionens katalog. En agent som startade utanför en checkout fick varje `git commit` nekad (fyra agenter stoppades 2026-12-06), och config-filer i sessionens katalog styrde grinden.
- **Hur:** `scripts/workflow/commit-guard.mjs` läser policyn från det repo där skriptet ligger (`import.meta.url`) i stället för `process.cwd()`. Grinden nekar fortfarande när policyn inte går att läsa. Mergad i #1963 (`c6a07ba62`).
- **Risk:** Ändrar en grind och mergades därför inte på det stående mandatet: ägarbeslutet är registrerat som PR-kommentar på #1963 (`pr-merge.mdc` punkt 3). Rättningen når hookarna när huvudcheckouten har koden; den är uppdaterad till aktuell preview.

## Fynd och bevis

### #1935 täcker inte en dödad Vercel-funktion: byggordern blir 'pending' för alltid och samma text återanvänder samma order

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** build-request.ts:52 ger 'pending' så länge pending=true och settled≠true, utan tidsgräns; handler.ts:1119-1125 och create-chat-stream-post.ts:1291-1296 sätter settled bara i processen (void work.then); hooks/chat/build-request.ts:73 + :135-136 återanvänder order-id vid samma text och val; :255/:275 ger upp efter 20 min med 'Samma order behålls'.
- **Scenario:** Ett bygge slår i maxDuration 950 s eller kraschar. Kunden ser 'Beställningen följs fortfarande av servern' efter 20 minuters väntan. Skickar kunden samma text igen följer klienten samma döda order i stället för att starta ett nytt bygge. Kunden sitter fast tills texten ändras eller fliken stängs. Kom avbrottet efter att versionen sparats kan bygget redan vara debiterat (se åtgärd 1).

### Light CI-profil publicerar gröna obligatoriska kontroller utan att build eller tester körts

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** ci.yml:492-494 (build), 540-542 (backoffice-tests), 608-610 (schema-drift) ekar 'deferred … required check remains successful'; ci-scope.mjs:203-208 ger lätt profil för PR mot preview som inte är ready_for_review och saknar run-full-ci; gh api rules/branches/preview kräver just dessa kontroller; pr-merge.mdc:30-36 ger stående mergemandat när kontrollerna är gröna.
- **Scenario:** En agent öppnar en icke-draft-PR med runtimekod utan etiketten run-full-ci. Alla obligatoriska kontroller blir gröna efter bara typecheck och lint, och PR:n squash-mergas enligt mandatet. Felet syns först i push-CI på preview (staging). I dag mildrat: alla sju senaste PR:er hade etiketten.

### Stora releasepaket: 1848 sökvägar i en promote, nio dagar mellan produktionssläpp

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** e296d3602 '1848 ändrade sökvägar' (#1942); förra produktionsdeployen dpl_2ppQ… på e92cd606 2026-11-27 (Vercel list_deployments); git rev-list --count origin/master..origin/preview = 129 är en squash-artefakt (merge-base = e296d36, promote.mjs:316 och 335-336 jämför träd)
- **Scenario:** Ett fel i en enskild ändring blir svårt att isolera och återställa i ett paket på 1848 sökvägar. En återställning tar också med orelaterade fixar. Gatewayn startar om vid samma promote.

### .se-domäner loggas som runtimefel vid varje domänsökning

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** Vercel get_runtime_errors 24h: 'TLD .se is not currently supported' på /api/domains/check; domains/check/route.ts:132-139 provar alltid .se först
- **Scenario:** Varje domänsökning ger en felgrupp som drunknar riktiga fel i övervakningen, och .se kan inte köpas via Vercel-vägen i appen.
