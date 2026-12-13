# MVP-säkerhet — kvarvarande lanseringskrav

Status: active
Ägare: Jakob för produkt-/driftbeslut; tilldelad agent för avgränsat arbete.
Ursprung: 2026-09-09. Konsoliderad 2026-11-05.

## Levererat

Google-koppling SM-079, wizard-RLS/ACL SM-078, kontolås före betalt arbete
och hostens releaseidentitet är byggda; raderna finns i git (bugglistan före
2026-12-12). Beställ inte om dessa implementationer eller återställ publika
wizardgrants. Historiskt felkopplade Googlekonton repareras inte automatiskt
av kodfixen.

ID:na `SM-007`, `SM-070`, `SM-072`, `SM-073`, `SM-078`–`SM-081` är historiska
beteckningar: de pensionerades ur bugglistan 2026-12-12, och det som är kvar
av dem står i den här planen.

Aktuell DB-identitet ägs av
[config/db-targets.json](../../../../config/db-targets.json):
Development/Preview → DEV, Production → PROD. Äldre planpåståenden om delad
preview/prod-DB är ersatta. Ingen DB-split, migration eller aktuell live-ACL/
ledgerstatus intygas av konsolideringen. CI/push är inte ett DB-apply-mandat.

## SM-080 är fortsatt lanseringsspärr

[Beslut 2026-09-18](../../../decisions/README.md) ger varje kundprojekt en
egen Fly Machine för install, verify och runtime. Kontrollplanet kan vara
delat; gästen får inte dela syskonfilsystem/processauktoritet, kontrollplans-
hemligheter eller den delade skrivbara cachen. Path-jail, filtrerad env eller
en gemensam non-root-användare är inte isolering. Ingen ny jail-omtagning.

Maskinläget är kod, och ett driftbevis 2026-11-03 visade
`machine/configured:true`. Det är inte aktuell livekontroll eller
E2E-isoleringsacceptans. Gästerna är 2 vCPU/4 GB. Levererat 2026-11-11 och
2026-11-20: gästen förstörs efter 25 min inaktivitet och kontrollplanet är
mindre (#1729), och varje chatt kan få en egen origin bakom
`PREVIEW_HOST_ORIGIN_MODE=subdomain` (#1727, M03), som slogs på i produktion
2026-11-20 (tvåchattsprov: olika `p-…`-adresser, `localStorage` delas inte,
fel värd ger 404; hostens läge är inte omkontrollerat 2026-12-12). Återgång: `PREVIEW_HOST_ORIGIN_MODE=path` och
hostdeploy. Beslutsrader i [registret](../../../decisions/README.md).
Volymtopologi, pooling/återanvändning och kostnad kräver fortfarande
pilotbevis.

### Kvar av SM-080

- **Cookies delas mellan förhandsvisningar.** Egen origin per chatt isolerar
  `localStorage`, service workers och host-only-cookies
  ([`preview-origin.js`](../../../../preview-host/src/runtime/preview-origin.js),
  rad 7–9), men en cookie som en förhandsvisning sätter med `Domain=` på den
  gemensamma föräldradomänen når alla förhandsvisningar tills föräldradomänen
  har en PSL-post eller förhandsvisningarna får en egen domän.
- **Ingen isoleringsacceptans är gjord.** Proven nedan är inte körda; bevara
  spärren tills nät- och tenantacceptansen är dokumenterad.

Owners: [hostacceptans](../../../../preview-host/README.md),
[gästpilot](../../../../preview-host/guest/README.md),
[machine-runtime](../../../../preview-host/src/runtime/machine-runtime.js) och
[maskinägare](../../../../preview-host/src/machines/project-machines.js).
Samma Fly-volym kan inte bara delas mellan gäster; separera workspace,
paketcache, store och proxy enligt isoleringsägaren.

### Nödvändiga acceptansprov

I disponibel avsedd plattform med syntetiska data, A och B genom riktig
install/verify/dev samtidigt:

- Läs-/skrivförsök mot B och hoststore via absoluta/relativa paths, symlänkar
  och /proc nekas; B förblir oförändrat. A får inte läsa syntetisk hosthemlighet
  eller signalera B:s process.
- Skilj TCP-nåbarhet från behörighet: maskiner kan nå varandra över 6PN.
  Utan B:s token ska agenten neka fil/kommando/dev/proxyåtkomst; B:s dev-port
  lyssnar bara på loopback. Kontrollplanets preview, Machines-API och eventuell
  /.fly/api får inte vara åtkomliga utan avsedd nyckel. Full nätseparation
  utöver token kräver egen verifierad policy/arkitektur.
- Timeout, resursöverlast, restart, hibernate och destroy för A påverkar inte B
  eller lämnar processer/mounts/data åt nästa tenant. Godkänd proxy och
  paketinstallation fungerar; obevisad gästidentitet fail-closar utan shared-
  fallback. Spara faktisk käll-SHA, image, policy och nekanden.
- Browser-origin: egen origin per chatt är byggd och på (se ovan). Kvar att
  bevisa är cookiegränsen mot föräldradomänen och att WebSocket-anslutningar
  binds till rätt chatt (tvåchattsprovet 2026-11-20 gällde HTTP och
  `localStorage`).
  Separata Machines eller iframe-rendering ersätter inte detta.

## Övriga uttryckliga releasekrav

| Rest | Mottagare och kvarvarande bevis |
|---|---|
| Kostnadstak (tidigare SM-081) | Parallella genereringar på samma konto kan inte passera samma kreditförkontroll, men det finns ingen reservation av leverantörskostnad och inget kostnadstak per körning: [`generation-admission.ts`](../../../../src/lib/credits/generation-admission.ts) säger själv att den är «concurrency admission, not an actual-provider-cost reservation». Saldot får gå högst 10 credits under noll efter ett levererat bygge (`GENERATION_OVERDRAFT_CREDITS` i [`pricing.ts`](../../../../src/lib/credits/pricing.ts)); det skyddar saldot, inte vår leverantörskostnad. Kvar: reservation eller tak, även för andra betalda körvägar (reparation, verifiering) och uppskjuten avräkning. Utan Redis i production/preview nekas starten med 503. Beställ inte kontolåset igen. Ägare: denna plan. |
| Kontolås i drift | Verifiera rätt ioredis-backend för de miljöer som faktiskt delar saldo. Upstash REST-rate-limit är separat; saknat Redis ska fail-closa. Aktuell DB-/miljömappning kommer först, gamla shared-DB-antaganden följer inte med. |
| Historiska Googlekonton | Bedöm kontohistorik och beslutad återställningsväg; ingen automatisk massnollning av legitima lösenord utifrån email_verified. |
| Vanlig kundresa | Registrering → gratisgenerering → ändring → creditköp → publicering, avbrott och retry med vanligt konto. Tidigare krav på minst 20 kontrollerade resor före liten pilot består tills ägaren uttryckligen ändrar det. Ett initprov är inte en hel resa. |
| Återställning/support | Verifierad väg för förlorat lösenord/konto. |
| Bolag/integritet | Ägaren bekräftar juridiskt namn/orgnr/postadress/support, avtal, lagringstider och överföringsmekanismer; inga uppfunna företag eller garantier. |
| Previewstabilitet | Verklig release-SHA, klassificerade blockers och kontrollerad samtidighet. Ägare: denna plan (verifieringsplanen avklarad 2026-11-11). |
| Capture under tryck (tidigare SM-072) | Under tryck på `/tmp` sveps Chromium-profiler äldre än 2 min, men en profil yngre än 300 s lämnas kvar eftersom den kan tillhöra en levande capture ([`browser.ts`](../../../../src/lib/capture/browser.ts), `PLAYWRIGHT_PROFILE_PRESSURE_AGE_MS`). Kvar: ett burstprov i produkt (init och minst två följdordrar på varm captureväg) utan `playwright_unavailable`, med `/tmp`, RSS och exitkod mätta. Last över flera isolates samtidigt är obevisad. |
| Inspector (tidigare SM-073) | Bryggan stämplar meddelanden bara när `previewSessionId` finns, annars nekar föräldern ([`inspect-bridge-src.js`](../../../../preview-host/src/runtime/inspect-bridge-src.js)). Kvar: stickprov i produktion (hover inom cirka 1 s på färsk sajt) och ett prov mot en vilande VM efter mer än 10 min (ny session tas över, ingen evig `preview_ready_timeout`). |
| Domänköp (tidigare SM-007) | `SAJTMASKIN_DOMAIN_PURCHASE` är på i produktion sedan 2026-12-12 ([ägarbeslut](../../../decisions/README.md)), men köp är spärrat tills `LOOPIA_SE_RESELLER_TARIFF` finns ([`env-policy.json`](../../../../config/env-policy.json)). Kvar att pröva innan tariffen läggs in, enligt bugglistan 2026-12-12 och inte omprövat mot koden: registrarkontrakt och registrantdata, pengar och avstämning, återhämtning efter krasch, konsekvent provider, pris och tillstånd samt färdig retur-, relink- och köpvy. [.se-piloten](../../../runbooks/domanpilot.md) kräver återförsäljaravtal, verifierat provköp, återbetalning och DNS/HTTPS. |
| Live review (tidigare SM-070) | Kvar enligt [beslutsraden 2026-08-27](../../../decisions/README.md): beständig betald försöksbudget över persistfel och avbrott, Blob-retry som inte skriver över samma revision, och schemalagd sjudagarsrensning med borttagning när chatten tas bort. Flaggans läge per miljö är inte kontrollerat 2026-12-12. |

## Driftgräns och avslut

Nya migrationer går via befintlig runner, rätt verifierat mål och separat
mandat; tillämpade filnamn ändras inte och rollback återinför inte publika
ACL-grants. App-/hostrollback kan återinföra kodrisk och är separat driftbeslut.
En grön app-preview visar inte vilken Fly-image eller DB-schema som används.

Denna plan äger resterna ovan. Ett nytt fel som är belagt i koden hör till
[BUG-SWARM-BACKLOG.md](../../../../BUG-SWARM-BACKLOG.md); planen är en
releasechecklista, inte en parallell buggkö. Ingen automatisk stängning av
isoleringen (SM-080) eller annan runtimeacceptans följer av Gitmerge,
unit/guard-tester eller lyckad F2-init.
