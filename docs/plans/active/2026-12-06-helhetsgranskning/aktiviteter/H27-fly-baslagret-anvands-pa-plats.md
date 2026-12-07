# H27: Fly-gästen använder baslagret på plats

Del av [masterplanen](../00-master-plan.md). Underlag: orkestratorns mätningar
2026-12-07 i engångsmaskiner i gäst-appen på Fly (shared-cpu-2x, 4096 MB,
region arn). Den snabba vägen från #1916 visade sig vara långsammare än en
vanlig installation, så hosten pekades inte om till den nya gästbilden.

| | |
|---|---|
| Våg | Efter våg 3 (drift) |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Fly-gästens installation av beroenden: baslagret, arbetsytorna `live` och `verify-*`, hostens installationsmått och ett självtest före deploy |
| Ägarbeslut | 2026-12-07, ordagrant: «JA fixa så deta abra blir idiotsäkert» och «framfrallt att fly körs». Ändringen rör inte betalning, behörighet, databas eller CI. |

## Mål

En ny chatt på Fly får baslagrets `node_modules` utan att trädet länkas eller
kopieras fil för fil. Varje väg som inte kan använda baslagret installerar från
npm-cachen, och ingen väg stämplar ett halvt baslager som komplett.

## Mätt på Fly 2026-12-07

Gästens rotfilsystem är overlayfs. Baslagret (645 MB, 43 492 filer) ligger i
lower; allt maskinen skriver hamnar i upper. En hårdlänk eller kopia av en
lower-fil tvingar fram en copy-up av hela filen. Lokala tester på Windows kan
inte se det.

| Väg | Tid |
|---|---|
| Hårdlänkning fil för fil (`seedDirectory`, #1916), första gången | 169 s |
| Samma sak en andra gång i samma maskin (filerna i upper) | 1,7 s |
| `cp -a` / `tar` / `fs.cpSync` (filerna redan lästa) | 41 / 47 / 25 s |
| `rename` av katalogen | EXDEV |
| `npm install --prefer-offline` från bildens cache (gammal bild i drift) | 46-48 s |
| `next dev --webpack` i baslagrets projektkatalog, första sidan | 17 s |
| `npm install three stripe --offline` ovanpå, sidan svarar fortsatt | 9 s |

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Baslagret på plats | `guest/lib/warm-in-place.js`: arbetsytan `live` tar över `/opt/sajtmaskin-warm/project`. Anspråksfilen `.sajtmaskin-warm-claim.json` skrivs först, baslagrets egna filer på toppnivån tas bort, projektets filer kopieras in och `/workspace/live` blir en länk dit. `seed-node-modules` i `agent.js` svarar `method: "in-place"`; reglerna i `warm-base.js`, `package-install.js` och `machine-runtime.js` är oförändrade i sak. `seedDirectory` (hårdlänkning) är borttagen. Path-jailen räknar roten med realpath och är oförändrad. `DELETE` tar bara bort länken. | `test:guest-agent` 6c-6e: länk och realpath, baslagrets `package.json` och extrafil läcker inte, manifestet har bara projektets filer, läsning och skrivning ovanför projektkatalogen och genom en länk i `node_modules` nekas, ny snapshot, `DELETE`, misslyckad länk |
| D1. En arbetsyta per maskin | Bara `live` får baslagret (`warm_reserved_for_live`), en gång (`warm_in_use`). Verify kopierar inte `live`s träd när det ligger på baslagret (`live_uses_warm_in_place`). En arbetsyta som redan har `node_modules` installerar ovanpå som förut. `SAJTMASKIN_GUEST_WARM_IN_PLACE=0` stänger av vägen (ersätter `SAJTMASKIN_GUEST_SEED_LINKS`). | `test:guest-agent` 6d-6e: verify i samma maskin blir `cold-install`, andra seed nekas, uppföljning installerar på trädet, tillbaka till exakt baslinje stämplas inte som `warm-seed`, ny `live` efter `DELETE` installerar, avstängd väg |
| D1. Hostens kontrakt | `seedMethod` får värdet `in-place` (`SEED_METHODS` i `package-install.js`; `copy` och `hardlink` godtas fortfarande). `installType`, `seededFrom`, `seedDurationMs` och fingeravtrycksstämpeln är oförändrade. Installationsloggen säger varför baslagret inte användes (`warm baseline not used: <skäl>`). Appens `preview-host-client.ts` läser inte `seedMethod` och är orörd. | `test:guest-agent` 6e (`warm-seed`/`base-seed` med `in-place`, loggraden), `installMetrics keeps the in-place seed method` |
| D2. Självtest i bilden | `guest/scripts/selftest.cjs` (kopieras in med `scripts/`): preflight, minimal Next-sajt med exakt baslinje-`package.json`, seed (bara `in-place` inom 20 s), dev, startsidan genom proxyn, ett paket ur cachelistan med hostens `npm install`, sidan igen, andra arbetsytan nekas, städning. JSON per steg, exit 0/1/2. `--detach --out <fil>` för `fly machine exec`. Tokenen läses ur miljön eller agentprocessens `/proc` och skrivs aldrig ut. | `test:guest-agent` 7: hela körningen mot en agentprocess med fejkad `next` och installerare, `--detach`, andra körningen faller på förbrukat baslager, ingen token i utdata, gränsen och paketvalet |
| D3. Tester | `test:guest-agent` täcker ovanstående. Länkar: Linux har dem alltid; på Windows blir länken en junction som inte kräver särskild rätt. Saknas båda skriver testet SKIP och CI-jobbet `preview-host-guards` (Linux, `npm run test:guards`, som kör `test:guest-agent`) kör dem. `test:isolation` startar gäster utan baslager och påverkas inte. | `npm --prefix preview-host run check`, `npm --prefix preview-host run test:guards` |
| D4. Dokumentation | `guest/README.md` (§ Drift och § Självtest före deploy) och kommentarerna i `guest/Dockerfile` beskriver vägen och mätningarna; den gamla texten om hårdlänkning är ersatt. | `docs:check`, `docs:links` |

## Vilka arbetsytor en maskin får

| Arbetsyta | När | Baslagret |
|---|---|---|
| `live` | Varje boot för chatten (`syncAndInstallInMachine`), hot patch, dev-processen | Tar det på plats vid första installationen om villkoren håller |
| `verify-<id>` | Varje verify-jobb (`runVerifyJobInMachine`); raderas när jobbet är klart | Aldrig. Försöker först kopiera `live`s `node_modules` (seed from live) när fingeravtrycken är lika; nekas när `live` ligger på baslagret och installerar då från cachen |

Agentens namnregel (`live` eller `verify-*`) tillåter inga andra arbetsytor.

## Före deploy

1. Bygg och pusha bilden (`guest/README.md` § Pilot steg 2).
2. Starta en engångsmaskin ur bilden och kör självtestet fristående
   (`guest/README.md` § Självtest före deploy). Läs resultatfilen; `ok: true`
   och `seed` med `method: "in-place"` under 20 s krävs.
3. Först därefter `PREVIEW_GUEST_IMAGE`. Efter deploy visar `/status.installMetrics`
   för en ny chatt `installType: "warm-seed"` eller `"base-seed"` med
   `seedMethod: "in-place"`.

## Risk

- Verify i en maskin där `live` ligger på baslagret installerar från cachen
  (46-48 s mätt) i stället för att kopiera `live`s träd. Kopian vore cirka 25 s,
  men den läser lower-filer, vilket uppdraget uteslöt.
- Efter `DELETE` av `live`, eller när baslagret har förbrukats av ett
  övertagande som gick sönder, installerar nästa `live` i samma maskin.
  Långsammare men rätt. En ny maskin har alltid ett oanvänt baslager.
- Faller deltainstallationen ovanpå baslagret tas `node_modules` bort i
  baslagrets projektkatalog (vitmarkeringar i overlayfs) innan full
  installation. Tiden för det är inte mätt på Fly.
- Kunden kan med egen kod (exec) skriva i baslagret, som förut: det ligger i
  kundens egen maskin och delas inte med någon annan chatt.

## Inte kört

- Ingen körning på Fly: inga `fly`-kommandon som bygger, startar eller ändrar
  något, ingen deploy. Självtestet i en riktig maskin körs av orkestratorn.
- overlayfs går inte att se lokalt; vägen är byggd efter mätningarna ovan och
  självtestet är kontrollen i en riktig maskin.
