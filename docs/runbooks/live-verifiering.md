# Live-verifiering i prod

Status ägs av [`BUG-SWARM-BACKLOG.md`](../../BUG-SWARM-BACKLOG.md). Den här
runbooken anger bara vilken körning som kan avgöra en rad; kopiera inte
premisser eller historik hit. De flesta `SM-###` nedan pensionerades
2026-12-12, när bugglistan bantades till fel som är visade i koden; en körning
som visar felet ger en ny rad med nytt ID.

Default är `/logg-internet` mot
[sajtmaskin.vercel.app](https://sajtmaskin.vercel.app/): Fritext, preview och
cirka två uppföljningar. Spara observationen i `.cursor/logg-internet/runs/`.
En observation flyttas inte direkt till `Aktiv kö`: använd `/buggrapport` när
defekten är reproducerad och kodägaren är känd.

## 1. Default Fritext-session

<!-- prettier-ignore -->
| Signal | Steg | Godkänt utfall |
| --- | --- | --- |
| Föreslå/Bläddra | Efter preview: öppna ”Lägg till”, välj Föreslå → Hero och välj ett block; infoga `hero1` via Bläddra. | Föreslå och Bläddra syns, förslagsytan öppnas utan ny version och previewn använder hämtad Pro-källa, inte metadata-fallback. |
| `SM-025` Product Postcheck | Skapa v1 och en follow-up v2+. | Postcheck körs utan `browser-closed`/skip; korrelera annars samma `chatId` mot `/logg`. |
| Chromium `/tmp` | Läs capture-logg bara om thumbnail/capture failar. | Free/total MB och profilkataloger visar inte en växande instansläcka. |
| Fast Edit Lane | Gör en riktig quick edit på Fly. | Previewn kör den nya chunken; utan mismatch lämnas lanen orörd. |
| Socket loss | Ha Network/HAR öppet under generationen. | Vid tapp: exakt endpoint och transport kan namnges. |
| OpenClaw health | Kontrollera bara om `/api/openclaw/health` ger 5xx. | Bestående fel skiljs från en engångs-cold-start via samma tidsfönster i runtime-loggen. |
| Analytics/consent | Kontrollera en genererad sajt före och efter consent. | Ingen analytics-init före uttryckligt medgivande. |

En bra defaultprompt är ett konkret svenskt SMB-one-page med bokning eller
kontakt på samma sida. Uppföljning 1 lägger till en synlig pris-/paketsektion;
uppföljning 2 är antingen quick edit eller annan liten innehållsändring.

## 2. Riktad browserkörning

<!-- prettier-ignore -->
| Rad | Kräver |
| --- | --- |
| `SM-071` | Prompt med tydlig app/dashboard-intent så `app-shell` väljs på nuvarande master efter variantändringarna 21–23 aug. Fånga första build-/previewfel och jämför med en webbscaffold i samma miljö. |
| `SM-033` | Landingläget **Analyserad**. Korrelera `wizard.route.terminal` (route, dominantStage, durationMs, requestId, outcome) mot 504/deadline. Telemetrin finns på preview via #1434, inte på `master` `2566eec511`. Taket 25/30s ändras inte förrän p95/p99 finns. |
| `SM-013` | Landingläget **Template** och ett kontrollerat misslyckat `POST /api/template`. Bekräfta om spinnern saknar felläge/retry. |
| `SM-035` | Nästa Fly-installfel. Kräv manager/mode/duration, OOM-, disk-, machine- och regiondata innan rotorsak påstås. Installtyp (`skip`/`warm-seed`/`base-seed`/`workspace-reuse`/`cold-install`), `durationMs` och `seededFrom` (plus `seedMethod`, `seedDurationMs` och `deltaPackageCount` vid seed) finns i hostens `/status.installMetrics`, verifyns `install`-check och `installDiagnostics`. En verify med `workspace-reuse` och `seededFrom: "live-link"` installerade inget: typkontrollen läste `live`s paket genom en länk. |
| `SM-037` | Patch-lane på, HMR av, skilda SSR-/clientsentinels i v1/v2 samt full-update-kontroll. Bind served och selected version till sessionen. |
| Hydration → RepairGate | Samma version/revision måste ha både `preview:client-error` och hydration-advisory. Annars kopplas inget till repair. |
| OpenAI E2E | Spara riktig projektägd `OPENAI_API_KEY`, bygg integrationen exakt en gång, få riktigt providersvar och reloada buildern. |
| Template-galleri | Kör catalog-/Blob-audit och click-smoke på endast dagens synliga mallar. |
| DB-pool | Fånga pool `x/3`, idle, waiting och server-headroom under samma prodgenerering. |
| Domänköp (tidigare `SM-007`) | Flaggan är på i produktion sedan 2026-12-12 ([ägarbeslut](../decisions/README.md)); slå inte av den som avvikelse. Köp är spärrat tills avtalspriset finns. Kör inget köp utan ägarens ja: det lägger en riktig order. Ett godkänt provköp följer [domänpiloten](domanpilot.md) och kraven i [MVP-säkerhetsplanen](../plans/active/2026-09-09-mvp-sakerhet/00-master-plan.md). |

## 3. Script eller operatörsyta

<!-- prettier-ignore -->
| Signal | Körning |
| --- | --- |
| Scaffold-kohort | `node scripts/db/control-stats.mjs --json --env=.env.vercel.production.pulled --days=14 --allow-insecure-ssl`; jämför `auto_matched`, `explicit_off`, `template_import` och `unknown_null` per ready/failed/pending. |
| Eval-syntax | `npm run eval -- --prompts=arcade-with-klarna --dump-files` endast när nycklar, nät och kostnad är godkända. Ett gammalt evalfynd är inte en aktiv buggrad. |
| OpenClaw skills | Inspektera gatewayns faktiska `tools`, inte dashboardens installerat-antal. |
| `T3` före första version | Kräver schemaändring och efterföljande prodvalidering; kan inte avgöras i en browsersession. |
| `T9b` frånkoppling | Avgjort av beslutsraden 2026-12-07 «bygget går klart när kunden lämnar (H24)» i [registret](../decisions/README.md): ett bygge med order-id körs klart på servern. Samla bevis bara om en generation ändå dör. |
| `T11` Log Drain | Ägaren kör den separata, loop-säkra drain-runbooken. Skapa aldrig en drain som del av verifieringen. |

## 4. Resultatdisciplin

För en layout- eller bildkontroll efter en preview-hoständring, öppna den
aktuella previewn i webbläsaren och ta nya skärmbilder i de viewportar som
granskas. Anteckna preview-hostrelease, chatt, `versionId` och
`filesRevision`. En ändring i enbart hosten kan ändra renderingen med samma
sajtversion och filrevision. Live Review kan då visa desktop- och mobilbilder
och ett resultat som sparades före hoständringen. Använd de nya bilderna och
webbläsarens nätverkssvar som bevis för renderingen efter ändringen.
Se [felsökning av rotabsoluta resurser](../../preview-host/README.md#webbläsar-origin-per-chatt-preview_host_origin_mode),
[skärmbildsnyckeln](../../src/lib/gen/verify/live-review.ts) och
[Live Review-cachen](../../src/lib/gen/verify/live-review-session.ts).

- Reproducerad defekt: skapa/uppdatera en stabil `SM-###`-rad med kodägare och
  minsta nästa steg.
- Ingen träff: ingen rad; bugglistan tar bara fel som är visade i koden.
  Skriv inte ”fixad” efter en enda grön körning.
- Avfärdad eller kodfixad rad: ta bort raden och pensionera ID:t enligt
  bugglistans regler.
- Hämta drain, capture- eller pooldata bara när browserutfallet kräver det.

## 5. Avgränsade kvitton 2026-09-17

Inte en dagsstatus. Bara namngivna proven från arbetsomgången, med den
avgränsning rapporten faktiskt bär. Coachens granskning upprepade inte
browserproven. En git-ref ensam bevisar inte vilken deployment browsern körde.

| Prov | Miljö / revision | Utfall | Avgränsning |
| --- | --- | --- | --- |
| Import A — handoff | Preview, befintlig chat → `mdn/beginner-html-site-styled` | **PASS** för nytt projekt/chatt/version, URL behåller nya chatten, gammalt transkript återkommer inte, spara/lämna/återöppna samma identitet | Inte PASS för installation eller renderad importerad sajt. `npm install` föll med exit 254. ZIP-/binär-/fontstöd täcktes inte. Nästa punkt: kompatibel Next-fixture + läs loggen före rotorsak. Inte automatisk återöppning av #1433. |
| Nordlunden A6 — `auth-pages` | Testad previewmiljö | **PARTIAL** — `boot_grace_period` → `running`, `preview_success=true`, `preview_blocking_reason=null`, live-review pass | Testat fall fungerar; ingen aktuell repro i just det fallet. Historisk rotorsak obestämd. Null blockerorsak är inte failed→recovered. Stänger inte alla scaffolds och inte `SM-071`. |
| Google OAuth — utkast över login | — | **NOT RUN** | Inloggning som bara autentiserar räcker inte. Krävs: långt utkast → login krävs → Google tur/retur → samma builder/project/chat → text kvar → explicit skicka exakt en gång. File-bilaga utlovas inte över redirect. Manuell blockering ska inte stoppa oberoende docs-städ. |
| Fly-host live efter #1445 | `GET https://vm-fly-jakem.fly.dev/health` 2026-10-19 00:49 UTC, Fly release v66 | **PARTIAL** — `ok:true`, `release.sourceSha` `c3f62b636` (promote #1546) innehåller #1445 `a90d9da43`; imagens OCI-label matchar; `fly machines list`/`fly scale show`: en maskin, `performance-4x:16384MB` | Jailen är live: koden fanns redan i v65 (`0fc9a6a`, 2026-09-17 13:15 UTC); mätningen 02:56 UTC samma dag såg `d37011919`. `test:guards` inkl. `test-workspace-path-jail.mjs` grön lokalt på `c3f62b636` före deploy. SHA och `ok:true` bevisar varken funktion eller isolering; `SM-080` kvarstår. |
| Delad databas (2026-09-17, före #1587 skilde preview och produktion åt) | CI på `5eb6145c` och `2d437147` | **Kört** `prod-migrations-apply` + schema-paritet (idempotent) | Master orörd betyder inte att CI inte rörde den delade databasen. Success bevisar inte att en ny migration applicerades. |

CI-namn är inte körbevis. På docs-mergen #1442 var `preview-host-guards` grön
därför att runtime-teststeget hoppades över. #1445 behöver sina riktiga
hostprov (traversal/write/rm, normalfall, binärmaterialisering) på den SHA
som faktiskt innehåller jailen. Post-merge-CI för `a90d9da43` ska läsas på
exakt den revisionen, inte återanvända det gröna kvittot från `5eb6145c`.
Preview flyttade därefter till `25438d0fe` via #1443; det är ett separat
SEO-spår, inte nytt host- eller importbevis.
