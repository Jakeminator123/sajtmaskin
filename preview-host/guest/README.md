# Preview guest (SM-080) — pilotrunbook

`guest/` är bilden och agenten som kör **inne i** ett kundprojekts egen Fly
Machine. Kontrollplanet (`preview-host/src/`) skapar en maskin per chat ur den
här bilden; ingenting här deployas med `fly deploy` som en tjänst.

## Vad som finns

| Fil | Roll |
| --- | --- |
| `agent.js` | HTTP-agent: token-skyddade workspace-, exec-, dev- och proxy-endpoints. Vägrar starta utan `SAJTMASKIN_GUEST_TOKEN` och `SAJTMASKIN_GUEST_CHAT_ID`. |
| `lib/workspace.js` | Path-jail och manifest-semantik (samma kontrakt som hostens `workspace-files.js`). |
| `lib/warm-base.js` | Regeln för delta-seed: baslagret får användas som grund när projektet har varje baslinjepaket i exakt samma version och bara lägger till paket (npm, ingen låsfil, inga `overrides`). |
| `lib/warm-in-place.js` | Baslagret på plats (H27): arbetsytan `live` tar över baslagrets projektkatalog en gång per maskin, och allt annat installerar. Se § Drift. |
| `lib/linked-tree.js` | Grindens typkontroll läser `live`s installerade `node_modules` genom en länk i stället för att installera kallt, bara när trädet är det `live` stämplade efter sin senaste kontrollerade installation. Se § Drift, «Grindens typkontroll länkar `live`s paket». |
| `lib/process.js` | `sh -lc`-körning med timeout/processgrupp, allowlistad barn-env, en dev-process med generation. |
| `warm/package.json` | Genererad ur scaffold-baslinjen (`npm run preview-warm:write`, kontroll `npm run preview-warm:check` och `project-scaffold-warm-layer.test.ts`). Byte-identisk med den `package.json` hosten skickar för ett projekt utan extra beroenden; bygget förvärmer npm-cachen och ett `node_modules` som `live` använder på plats, helt vid exakt fingerprint-träff (`warm-seed`) och som grund när projektet är baslinjen plus extra paket (`base-seed`). Redigera aldrig för hand. |
| `warm/cache-packages.json` | Genererad lista (`npm run preview-warm:write`) över dossierpaket utanför baslinjen. Bygget lägger dem och deras beroenden i npm-cachen, så att deltat ovanpå baslagret installeras från disk. Redigera aldrig för hand. |
| `scripts/fill-warm-cache.cjs` | Byggsteg som fyller npm-cachen från listan: en tillfällig installation av baslinjen plus listan, som sedan tas bort. Fäller aldrig bygget; utfallet skrivs till `.sajtmaskin-warm-cache.json` och syns i `/health` (`warm.cache`). |
| `scripts/write-warm-state.cjs` | Stämplar den varma baslinjens fingerprint (samma algoritm som hostens `dependencyFingerprint`). |
| `scripts/write-guest-release.cjs`, `lib/release.js` | Bakar in bildens identitet (`guest-release.json`: käll-SHA och gästens fingeravtryck) från deploykommandots build-args. Bygget fäller utan dem. Agentens `/health` visar dem som `release`, och `null` när filen saknas (lokalt och i bilder från före H22). |
| `scripts/selftest.cjs` | Självtest inne i en ny maskin: samma steg som hosten tar för en ny chatt, mot agentens eget API. Deploykommandots rökprov kör det. Se [Självtest i bilden](#självtest-i-bilden). |
| `Dockerfile`, `fly.toml` | Bild (node:24-alpine, egen användare `sajtguest`) och gäst-appens hem. |

Agentens miljö är **bara** token, chatId och portar. Hostens API-nyckel,
Fly-token eller andra projekts filer finns inte i maskinen. Dev-servern
binder `127.0.0.1`; syskonmaskiner kommer inte åt den utan token.

## Ny gästavbild: ett kommando

Bilden byggs aldrig för hand. Kör samma kommando som för hosten, från en
uppdaterad checkout av `preview` eller `master`:

```powershell
npm --prefix preview-host run deploy -- --plan   # visar jämförelsen och stegen, ändrar inget
npm --prefix preview-host run deploy
```

Kommandot räknar gästens fingeravtryck vid käll-SHA:n
(`scripts/lib/guest-fingerprint.cjs`: blob-hasharna i Git för allt under
`guest/` som `.dockerignore` släpper in, så README-ändringar räknas inte och
radslut i arbetskopian spelar ingen roll) och jämför det med bilden som
hostens `/health` visar (`guest.fingerprint`):

| Bilden i drift | Vad kommandot gör |
|---|---|
| Samma fingeravtryck | Deployar bara hosten. |
| Annat fingeravtryck (en bild som kommandot byggt tidigare) | Kör gäststeget nedan och sedan hosten, utan flagga. |
| Okänt fingeravtryck: host från före H22, bild byggd för hand, ingen bild, eller `/health` svarar inte | Stannar innan något byggs eller ändras och säger varför. Se [Första gästbilden](#första-gästbilden). Svarar `/health` inte nekas också `--first-guest-image`: bilden i drift kan ha ett fingeravtryck. |

Gäststeget:

1. `npm run preview-warm:check` i reporoten.
2. Bygg och pusha bilden ur commitens gästfiler med taggen
   `g<fingeravtryck12>-<sha9>` och build-args `GUEST_SOURCE_SHA` och
   `GUEST_FINGERPRINT` (`fly deploy --build-only --push --image-label …`).
3. Rökprov: en engångsmaskin ur den nya bilden i gäst-appen, med slumpad
   token som aldrig skrivs ut. Agentens `/health` (via `fly machine exec`)
   ska visa rätt `release.fingerprint` och `release.sourceSha`,
   `warm.fingerprint` och `warm.cache.failed: 0`. Sedan körs bildens
   [självtest](#självtest-i-bilden) i maskinen (H27): seed på plats inom 20 s,
   `next dev`, första sidan, ett paket ur cachen och grindens länkade
   typkontroll (rätt fil godkänd, typfel underkänt). Kommandot skriver ut tiden
   per steg, till exempel `Smoke test passed: seed in-place 0.0 s (limit 20.0 s),
   first page 17.0 s, three added in 9.0 s, linked typecheck 3.1 s, total 61.2 s.`,
   och stannar när självtestet fallerar, hoppar över en kontroll (`skipped`)
   eller inte är klart efter 72 läsningar av resultatfilen
   med 5 s mellanrum (drygt sex minuter). Maskinen förstörs alltid:
   också när provet fallerar och när kommandot avbryts (Ctrl-C, `kill`,
   stängt terminalfönster). Går den inte att förstöra stannar kommandot med
   fel och skriver ut exakt `fly machine destroy …`; inget stageas då.
4. Kommandot skriver ut bilden som används nu och exakt
   återställningskommando, och sätter sedan
   `fly secrets set --stage -a vm-fly-jakem PREVIEW_GUEST_IMAGE=<ny bild>`.

Fallerar 1–3 avbryts allt innan hosten rörs. Därefter kommer hostens
vanliga deploy (med grinden mot `preview`/`master`) och kontrollen att
`/health` visar rätt `release.sourceSha` och `guest.current: true`. Avbryts
kommandot (Ctrl-C, `kill`, stängt fönster) medan bilden stageas eller hosten
deployas, säger det att `PREVIEW_GUEST_IMAGE` kan vara stagad och skriver ut
återställningen.

**En stagad `PREVIEW_GUEST_IMAGE`.** En stagad hemlighet följer med nästa
hostdeploy, också med `--host-only`. När gäststeget inte körs (`--host-only`,
eller bilden i drift har redan rätt fingeravtryck) läser kommandot därför
`fly secrets list -a vm-fly-jakem --json` före hostens deploy. Visar den
`Staged` eller `Partial` vid hemligheten stannar det innan något deployas och
visar två vägar: behåll bilden i drift (stagea den igen och kör
`--host-only --apply-staged-guest-image`) eller byt med flit (samma flagga
för den stagade bilden, eller en deploy som bygger, röktestar och stagear
bilden källan väntar sig). `--apply-staged-guest-image` går bara med
`--host-only` och säger att den stagade bilden ska i drift; återställningen
använder den. Går listan inte att läsa, saknar den status eller har den en
annan form än väntat, påstår kommandot aldrig att inget är stagat. Med
`--host-only`, som finns för att behålla bilden i drift, stannar det då före
hostens deploy och säger hur läget kontrolleras för hand;
`--host-only --allow-unknown-staged-guest-image` fortsätter ändå, med en
varning och återställningen. Utan `--host-only` (bilden i drift har redan rätt
fingeravtryck) räcker varningen, eftersom kontrollen efteråt kräver
`guest.current: true`.

**Rökprovets maskin.** Den heter `smoke-<sha9>-<slump>`, har metadata
`sajtmaskin_role=smoke-test` (hostens städning rör bara `preview-guest`) och
startas med `--rm`, så Fly tar bort den om den avslutas av sig själv.
Kommandot skriver ut maskinens id och förstörelsekommandot direkt när den
finns, och varnar om rökprovsmaskiner från en tidigare körning ligger kvar.
Dödas processen hårt (`kill -9`, strömavbrott) hinner ingen städning köras:
kontrollera då `fly machines list -a sajtmaskin-preview-guests`.

**`warm.cache.failed` är inte 0.** Bildbygget fäller aldrig på ett paket som
inte gick att lägga i npm-cachen, och Flys byggcache sparar det lagret, så
samma bygge ger samma bild igen. Kör om med `--guest-no-cache` (bygger om
alla lager). Fallerar det igen går ett paket i `warm/cache-packages.json`
inte att installera: rätta listan med `npm run preview-warm:write`, eller
deploya bara hosten med `--host-only`.

**Vad fingeravtrycket inte täcker.** Det täcker gästens committade filer,
inte det som hämtas när bilden byggs: basbilden `node:24-alpine` är en
rörlig tagg, och det varma lagret installeras med `npm install` utan lockfil,
så npm kan välja nyare versioner inom samma intervall vid ett senare bygge
(eller efter `--guest-no-cache`). Samma fingeravtryck lovar därför inte
identisk image-digest eller identiskt `node_modules` i det varma lagret.

### Första gästbilden

Så länge bilden i drift saknar fingeravtryck byter kommandot aldrig gästbild
av sig självt: annars skulle en vanlig hostdeploy, också en orelaterad
hostfix, byta den bild varje ny förhandsvisning startar ur. Utan flagga
stannar det och visar de två vägarna:

```powershell
npm --prefix preview-host run deploy -- --host-only           # bara hosten, gästbilden behålls
npm --prefix preview-host run deploy -- --first-guest-image   # bygg och koppla in den första bilden med fingeravtryck
```

Före `--first-guest-image`:

- **H27 ska vara mergad** i commiten som deployas (baslagret används på plats
  i gästen). En mätning 2026-12-07 visade att gästkoden före H27 länkar
  baslagret fil för fil genom overlayfs: 169 s mot 46 s för en kall
  installation, så nya chattar skulle bli långsammare än i dag.
- Kör `--plan --first-guest-image` och läs stegen.
- Bilden i drift före H22 byggdes för hand 2026-11-20:
  `registry.fly.io/sajtmaskin-preview-guests:deployment-01M7WKWV1JHQEDFZ1MMBERSBGC`.
  En host från före H22 kan inte visa den, så det är den referensen som ska
  in i återställningskommandot vid första bytet.

Kontrollera för hand vid den första riktiga körningen (kommandot är bara
provat mot simulerade `fly`-anrop):

- Den pushade bilden heter `registry.fly.io/sajtmaskin-preview-guests:g<fingeravtryck12>-<sha9>`,
  alltså att `--image-label` gav den tagg kommandot räknade ut.
- Rökprovet skriver `Smoke test passed: seed in-place …` med en seedtid under
  1 s och en första sida inom ungefär 20 s (mätt 17 s i en maskin med 4 GB;
  rökprovets maskin har kundstorleken 2 GB). Stannar det på `the image
  self-test did not start` eller `did not finish`, är det `fly machine exec`
  som inte beter sig som antaget (absoluta sökvägar `/usr/bin/env` och
  `/usr/local/bin/node`, en fristående process som överlever exec): kör
  självtestet för hand enligt [Självtest i bilden](#självtest-i-bilden) i en
  egen engångsmaskin innan något annat ändras.
- `fly machines list -a sajtmaskin-preview-guests` visar inga `smoke-*`-maskiner efteråt.
- `fly logs -a vm-fly-jakem --no-tail | Select-String guest-install` visar
  `warm-seed` eller `base-seed` för nya chattar, och tiderna är inte sämre än före bytet
  (en kall installation från cachen mättes till 46–48 s). Hostens
  `/status.installMetrics` för en sådan chatt visar `seedMethod: "in-place"`.
- Första hostdeployen utan gäststeg (till exempel `--host-only`) läser
  `fly secrets list -a vm-fly-jakem --json` och stannar om
  `PREVIEW_GUEST_IMAGE` är stagad (värdet visas aldrig). Formatet är taget ur
  flyctls källkod (`internal/command/secrets/list.go`), inte provat mot Fly:
  stannar `--host-only` med `Could not tell whether PREVIEW_GUEST_IMAGE is
  staged`, kontrollera för hand att `fly secrets list -a vm-fly-jakem` inte
  visar `Staged` eller `Partial` vid hemligheten och kör sedan om med
  `--host-only --allow-unknown-staged-guest-image`.
- Efter en återställning: `/health` visar den gamla taggen i `guest.imageTag`.

När en bild med fingeravtryck väl är i drift nekas `--first-guest-image`, och
bytet sker utan flagga varje gång gästens filer ändrats.

**Återställning.** Kommandot skriver ut raderna före steg 4, till exempel:

```powershell
fly secrets set --stage -a vm-fly-jakem PREVIEW_GUEST_IMAGE=registry.fly.io/sajtmaskin-preview-guests:<gammal tagg>
npm --prefix preview-host run deploy -- --host-only --apply-staged-guest-image
```

`--host-only` hoppar över gäststeget och kräver inte `guest.current`; det
varnar i stället. `--apply-staged-guest-image` säger att den stagade gamla
bilden ska i drift (utan flaggan stannar kommandot på den stagade
hemligheten). Kan hosten inte visa den gamla taggen (en host från före
H22) säger kommandot det, och då måste den förra referensen tas ur förra
deployens utskrift eller, för bilden från före H22, ur avsnittet ovan: Fly
visar inte hemliga värden.

**Kontroll i drift.** `curl.exe -s https://vm-fly-jakem.fly.dev/health` visar
`guest: { imageTag, fingerprint, expectedFingerprint, current }`, där
`current` är `null` när någon sida är okänd. `npm run
preview-host:guest-status` jämför bilden i drift med `origin/master` och
`origin/preview`:

| Utfall | Exit | Betyder |
|---|---|---|
| OK | 0 | Bilden i drift matchar `origin/master` eller `origin/preview`. |
| Varning | 0 | Hosten är från före H22 och saknar fältet `guest`. Larmet är inte skarpt förrän hosten deployats; ingen kan åtgärda det innan dess. |
| Gammal bild | 1 | Bilden matchar ingen av grenarna, eller saknar fingeravtryck (byggd för hand). Meddelandet säger vad som ska köras. |
| Okänt | 2 | `/health` svarar inte efter tre försök, hosten har ingen gästbild, eller Git fallerar. Aldrig rapporterat som gammal bild. |

Workflowet
[`preview-guest-image.yml`](../../.github/workflows/preview-guest-image.yml)
kör det en gång per dygn: grönt med en varningsruta för varningen, rött för
gammal bild och okänt.

## Pilot steg för steg

1. Skapa gäst-appen i samma organisation som hosten (namnet ska matcha
   `fly.toml` eller sättas i `PREVIEW_GUEST_FLY_APP`):

   ```powershell
   fly apps create sajtmaskin-preview-guests --org <org>
   ```

2. Bilden byggs, märks och röktestas av deploykommandot (avsnittet Ny
   gästavbild ovan), aldrig med `fly deploy --build-only` för hand. Bilden
   heter `registry.fly.io/sajtmaskin-preview-guests:g<fingeravtryck12>-<sha9>`;
   `npm --prefix preview-host run deploy -- --plan` visar taggen.

3. Skapa en Fly-token som **bara** får hantera maskiner i gäst-appen
   (`fly tokens create deploy -a sajtmaskin-preview-guests`), aldrig en
   org-/personlig token. Sätt den på **pilothosten**, inte på `vm-fly-jakem`:

   ```powershell
   fly secrets set --stage -a vm-fly-pilot PREVIEW_GUEST_FLY_API_TOKEN=<gäst-app-token> PREVIEW_GUEST_FLY_APP=sajtmaskin-preview-guests PREVIEW_GUEST_IMAGE=registry.fly.io/sajtmaskin-preview-guests:g<fingeravtryck12>-<sha9> PREVIEW_GUEST_MACHINES_API_BASE=http://_api.internal:4280
   ```

   `--stage` är avgörande: utan flaggan startar `fly secrets set` själv om
   appens maskiner med den nya miljön, det vill säga tokenen landar på en
   host som fortfarande kör delat läge. Med `--stage` ligger den vilande tills
   nästa deploy, som ska vara den som slår på maskinläget (steg 4 respektive 6).
   Hosten läser bara `PREVIEW_GUEST_FLY_API_TOKEN`; en generisk
   `FLY_API_TOKEN` ignoreras avsiktligt.

   **Varför inte på `vm-fly-jakem` nu:** så länge den kör delat läge kan
   kundkod läsa hostprocessens miljö via `/proc`. En Fly-token där skulle ge
   en kund rätt att skapa maskiner och läsa alla gästers tokens ur
   maskinkonfigurationerna. Tokenen får bli aktiv på den riktiga hosten först
   i samma deploy som slår på `PREVIEW_HOST_ISOLATION=machine` (steg 6), då
   ingen kundkod längre kör där. Kontrollera efteråt med `fly machines list`
   att ingen maskin kör en äldre version med delat läge. Piloten körs på en separat kontrollplans-app
   (klona `vm-fly-jakem` som `vm-fly-pilot` med egen volym) eller lokalt mot
   riktiga Machines med `PREVIEW_GUEST_MACHINES_API_BASE=https://api.machines.dev`.

4. Aktivera läget på pilothosten och verifiera:

   ```powershell
   fly secrets set -a vm-fly-pilot PREVIEW_HOST_ISOLATION=machine
   curl.exe -s https://vm-fly-pilot.fly.dev/health      # isolation.mode = machine, configured = true
   ```

5. Kör acceptansproven i `../README.md` § Öppen lanseringsblocker (två
   syntetiska projekt A och B, sentinel-filer, försök att nå varandra och
   kontrollplanet). Spara käll-SHA, image-id, maskinkonfiguration och de
   faktiska nekandena.

6. Besluta driftvärden: `PREVIEW_GUEST_CPU_KIND`, `PREVIEW_GUEST_CPUS`,
   `PREVIEW_GUEST_MEMORY_MB`, idle-policy (`PREVIEW_GUEST_IDLE_DESTROY_MS`,
   default 25 min), region. Först därefter, i **en** och
   samma deploy av `vm-fly-jakem`: `fly secrets set --stage` med
   gäst-app-token och gästkonfig, `PREVIEW_HOST_ISOLATION=machine` i
   `fly.toml`, sedan `npm --prefix preview-host run deploy`. Verifiera
   `/health` (`isolation.mode = machine`, `configured = true`) och
   `fly machines list -a vm-fly-jakem` (en maskin, ny version) innan nästa
   kundpreview startas.

## Drift

- `GET /admin/machines` på hosten listar poster (utan token) och läget.
- Livscykel: en gäst skapas vid första boot eller verify för chatten och
  återanvänds så länge den lever. Hibernate och idle-reapern stoppar bara
  `next dev`; själva maskinen **förstörs** (stoppas aldrig, en stoppad Fly
  Machine tappar ändå sin rootfs) efter `PREVIEW_GUEST_IDLE_DESTROY_MS`
  (default 25 min) utan boot, verify, levande dev-process eller öppen
  preview-socket. Nästa besök skapar en ny maskin med ett eget, oanvänt
  baslager. Svepet körs var 60 s och täcker även gäster utan
  spårad runtime efter en host-omstart (klockan startar då vid omstarten).
- Create får upp till 4 försök med backoff och jitter vid 429, 5xx och
  kapacitetsfel, alltid i samma region.
- Verify-kön är per chat i maskinläget: två chattar verifierar parallellt i
  var sin gäst, samma chat i tur och ordning.
- Städsvepet (`cleanupPreviewHostStorage`) förstör maskiner vars chat saknar
  användbar session, och orphan-maskiner märkta med hostens
  `PREVIEW_GUEST_HOST_IDENTITY`. Maskiner från en annan host rörs aldrig.
- Installationen i en ny gäst har tre vägar, och hostens `/status.installMetrics`
  visar vilken som togs (`installType`, `durationMs`, `seededFrom` samt
  `seedMethod`, `seedDurationMs` och `deltaPackageCount` när de finns).
  Hosten skriver dessutom en rad per installation i Fly-loggen, utan chattens
  innehåll: `[preview-host] guest-install {"installType":…,"durationMs":…,"deltaPackageCount":…,"ok":…}`
  (`failureReason` när `ok` är `false`). Se raderna med
  `fly logs -a vm-fly-jakem --no-tail | Select-String guest-install`.
  - `warm-seed`: fingeravtrycket är baslinjens. `live` tar baslagret på plats,
    ingen pakethanterare körs.
  - `base-seed`: projektet är baslinjen plus extra paket. `live` tar baslagret
    på plats som grund och `npm install` lägger bara till deltat från bildens
    npm-cache. Håller inte installationen (fel eller saknat paket i
    efterkontrollen) tas `node_modules` bort och en full installation körs i
    stället.
  - `cold-install`: allt annat (ändrad baslinjeversion, borttaget baslinjepaket,
    låsfil, pnpm/yarn, `overrides`, en verify-arbetsyta, ett baslager som redan
    används, avstängd väg), och uppföljningar i en gäst som redan har
    `node_modules`. Hostens installationslogg säger varför baslagret inte
    användes (`warm baseline not used: <skäl>`).
- **Baslagret används på plats, aldrig fil för fil (H27).** Gästens rotfilsystem
  på Fly är overlayfs: bildens `node_modules` (645 MB, 43 492 filer) ligger i
  det skrivskyddade lower-lagret, och allt maskinen skriver hamnar i upper. En
  hårdlänk eller kopia av en lower-fil tvingar fram en copy-up av hela filen.
  Mätt 2026-12-07 (shared-cpu-2x, 4096 MB, arn):

  | Väg | Tid |
  | --- | --- |
  | Hårdlänka baslagret fil för fil (#1916) | 169 s |
  | `cp -a` / `tar` / `fs.cpSync` (filerna redan lästa) | 41 / 47 / 25 s |
  | `rename` av katalogen | EXDEV |
  | `npm install --prefer-offline` från bildens cache | 46-48 s |
  | `next dev` direkt i baslagrets projektkatalog, första sidan | 17 s |
  | `npm install three stripe --offline` ovanpå baslagret | 9 s |

  Därför tar arbetsytan `live` över `/opt/sajtmaskin-warm/project`: baslagrets
  egna filer på toppnivån (`package.json`) tas bort, projektets filer kopieras
  in och `/workspace/live` blir en symbolisk länk dit (`seedMethod: "in-place"`).
  Path-jailen räknar roten med realpath, så filanropen når inget ovanför
  projektkatalogen. Lokala tester på Windows ser inte overlayfs; där blir
  länken en junction.
- En maskin har ett baslager och det används en gång. Anspråksfilen
  `/opt/sajtmaskin-warm/.sajtmaskin-warm-claim.json` skrivs innan något ändras,
  och därefter nekas varje warm-seed i maskinen (`warm_in_use`). Bara `live` får
  baslagret (`warm_reserved_for_live`): en verify-arbetsyta raderas när jobbet
  är klart och skulle annars lämna förhandsvisningen på den långsamma vägen.
  Verify kopierar inte heller `live`s träd när det ligger på baslagret
  (`live_uses_warm_in_place`). En verify med bygge eller lint installerar då
  från cachen (46–59 s mätt); en verify som bara typkontrollerar länkar i
  stället `live`s träd (nästa punkt). Verify före första boot lämnar baslagret
  orört åt `live`. En arbetsyta som redan har `node_modules` installerar ovanpå
  sitt träd som förut.
- **Grindens typkontroll länkar `live`s paket (`lib/linked-tree.js`).**
  Kvalitetsgrinden i F2 kör bara `tsc --noEmit`, och den kalla installationen
  var 46–59 s av grindens ungefär 60 s (mätt i databasen 2026-12-12). När
  jobbets kontroller är exakt `typecheck` ber hosten (`runVerifyChecksInGuest`
  i `src/runtime/verify-jobs.js`) om `seed-node-modules` med
  `from: "live", mode: "link"`, och verify-arbetsytans `node_modules` blir en
  länk till `live`s installerade träd (realpath, alltså baslagret när `live`
  ligger på plats). Före H27 kopierade verify samma träd vid lika
  fingeravtryck (`workspace-reuse`); länken ger tsc samma filer utan kopian.
  Verifyns rader får `installType: "workspace-reuse"` och
  `seededFrom: "live-link"` (en kopia har `"live"`).

  Så skriver tsc inte i förhandsvisningens paket: agenten kör ett enda
  kommando i en länkad arbetsyta, hostens typkontroll
  (`node ./node_modules/typescript/bin/tsc --noEmit`); allt annat, till
  exempel `npm install`, nekas med 409 `command_not_allowed`. Kommandot läser
  arbetsytans egen `tsconfig.json` och ingen annan (`tsconfig.*.json` läses
  aldrig; `extends` och `references` nekas). tsc läser, och det enda den
  skriver är byggfilen för `incremental` (projektmallens tsconfig har det),
  som hamnar bredvid `tsconfig.json` i verify-arbetsytan. `tsconfig.json`
  måste vara ren JSON (tsc läser också kommentarer, avslutande kommatecken och
  `\x`-escapes, som en textkontroll inte kan följa) med bara nycklar och värden
  på en vitlista: projektmallens alternativ (`TSCONFIG` och
  `mergeTsconfigWithBaseline` i `src/lib/gen/export/project-scaffold.ts`) och
  rena kontrollalternativ som en modell brukar lägga till. Allt annat, till
  exempel `tsBuildInfoFile`, `outDir`, `generateTrace` eller en sökväg i
  `paths`, `baseUrl`, `include` eller `files` som pekar in i `node_modules`
  eller ut ur arbetsytan, ger ingen länk. Path-jailen nekar filanrop genom
  länken, en kopia ersätter aldrig länken, och `DELETE` tar bort länken för
  sig innan arbetsytan raderas. Nyare TypeScript lägger sin
  kompileringscache i systemets temp-katalog.

  Vad länken lovar, och inte: länken görs bara mot ett träd som `live`
  stämplat efter sin senaste kontrollerade installation (hostens
  `deps-state`, eller exakt warm-seed) för samma fingeravtryck, när inget
  kommando körs i `live` och pakethanterarens markörfiler
  (`.package-lock.json`, `.modules.yaml`, `.yarn-integrity`,
  `.yarn-state.yml`) är oförändrade sedan stämpeln. Versionens
  installationsinställningar (`.npmrc`, `.yarnrc`, `.yarnrc.yml`,
  `.pnpmfile.cjs`, `pnpm-workspace.yaml`), som inte ingår i fingeravtrycket,
  måste vara desamma som när `live` stämplades. Behövde `live`s installation
  reservkommandot (till exempel `--legacy-peer-deps`) säger hosten det i
  `deps-state`, och grinden installerar själv och rapporterar
  `install-peer-fallback` som förut. Agenten släpper stämpeln vid varje
  ändring som går genom den: kommando i `live`, seed till `live`, `DELETE` av
  `live` och skrivning under `node_modules` (en vanlig hot patch av källfiler
  gör det inte). Stämpeln finns bara i minnet, så en omstartad agent länkar
  ingenting. Svaret på typkontrollen säger `linkedTree.stable`; har stämpeln
  eller markörerna ändrats under körningen slänger hosten resultatet och kör
  om jobbet i en ny arbetsyta med egen installation. Saknar `live`s träd
  typescript avgör en installation, inte länken.

  Det som inte upptäcks: stämpeln bevakar bara markörfilerna. En vanlig
  skrivning i `live`s träd som inte går genom pakethanteraren (projektets egen
  kod i `live` kan redan skriva där, och `next dev` kan installera saknade
  typpaket mitt under grinden) ändrar inte markörerna och syns inte. Den kalla
  vägen är inte heller helt fri från projektets kod: den kör redan versionens
  egna installationsskript.

  Varje skäl att inte länka ger samma kalla installation som förut, och en rad
  i Fly-loggen per verify-jobb:
  `[preview-host] guest-verify-deps {"path":"link"|"copy"|"install","linkReason":…,"rerun":…,"durationMs":…}`
  (`fly logs -a vm-fly-jakem --no-tail | Select-String guest-verify-deps`).

  | `linkReason` | Betyder |
  | --- | --- |
  | `checks_not_typecheck_only` | Jobbet har bygge eller lint (F3/integrationer); vägen är oförändrad |
  | `link_disabled` | `PREVIEW_GUEST_VERIFY_LINK=0` på hosten |
  | `lockfile_stale` | Låsfilen ska förnyas; ingen återanvändning alls |
  | `fingerprint_mismatch` | Versionens beroenden är inte `live`s (eller `live` saknar stämpel för dem) |
  | `live_busy` | Ett kommando, till exempel en installation, körs i `live` |
  | `live_tree_unstamped` | Trädet har ändrats sedan senaste kontrollerade installation, eller agenten har startat om |
  | `live_tree_changed` | Markören eller trädets plats har ändrats sedan stämpeln (till exempel en installation som gästen inte körde) |
  | `live_tree_unverifiable` | Trädet saknar pakethanterarens markör |
  | `source_node_modules_missing`, `workspace_has_node_modules` | Inget träd att länka, eller arbetsytan har redan ett |
  | `live_install_used_fallback` | `live`s installation behövde reservkommandot; grinden installerar själv och rapporterar det |
  | `install_config_differs` | Versionens `.npmrc` (eller annan installationsinställning) skiljer sig från den `live` installerades med |
  | `tsconfig_missing`, `tsconfig_not_json`, `tsconfig_duplicate_key` | Ingen `tsconfig.json`, eller en som inte är ren JSON eller har en nyckel två gånger |
  | `tsconfig_not_allowed:<nyckel>`, `tsconfig_value_not_allowed:<nyckel>` | En nyckel utanför vitlistan, eller ett värde av fel slag eller en sökväg in i `node_modules` eller ut ur arbetsytan |
  | `link_failed:<kod>` | Länken gick inte att skapa (plattformen) |
  | `live_uses_warm_in_place` och andra kopieringsskäl | Gästbild från före länken: den bortser från `mode` och svarar som förut |
  | `live_changed_during_run`, `live_tree_unstamped` med `rerun: true` | Typkontrollen kördes eller skulle köras på ett träd som ändrades; resultatet slängdes och jobbet kördes om |
  | `linked_tree_missing_tool` | `live`s träd saknar typescript; jobbet kördes om med installation |

  Vägen är byggd för typkontroll. Lint och bygge kör fler verktyg än tsc
  (insticksmoduler, cacher), och vad de skriver är inte genomgånget; de
  installerar därför alltid själva. En `next dev` som själv installerar
  saknade typpaket i `live` syns som `live_tree_changed` först när npm har
  skrivit om sin markörfil; sker det mitt under grinden täcks det inte (se
  ovan).
- Uppföljningar i `live` (nya paket, ändrade versioner, tillbaka till exakt
  baslinje) kör `npm install` ovanpå trädet på plats; bara filer som ändras
  hamnar i upper. Faller installationen ovanpå baslagret vid en `base-seed`
  tas `node_modules` bort i baslagrets projektkatalog (overlayfs lägger då
  vitmarkeringar i upper) och en full installation körs. Ett baslinjepaket i
  annan version och den borttagningen är inte mätta på Fly.
- `DELETE` av `live` tar bara bort länken. Baslagret ligger kvar men är
  förbrukat, så nästa `live` i samma maskin gör en vanlig installation:
  långsammare men rätt. Går övertagandet sönder halvvägs ligger arbetsytan kvar
  orörd och installerar, och anspråksfilen gör att det halvändrade baslagret
  aldrig stämplas som komplett.
- `SAJTMASKIN_GUEST_WARM_IN_PLACE=0` i bilden stänger av vägen; då installerar
  varje projekt (`warm_in_place_disabled`). Bilder byggda mellan #1916 och H27
  rapporterar `seedMethod: "hardlink"` och äldre `"copy"`; hosten godtar alla tre.
- Ny bild: `npm --prefix preview-host run deploy` (avsnittet Ny gästavbild);
  hosten byter ut gäster med gammal bild vid nästa boot.
- Ändrad baslinje (`PACKAGE_JSON` i `src/lib/gen/export/project-scaffold.ts`),
  ändrade dossierberoenden eller ändrad `DEPENDENCY_INSTALL_POLICY`: kör
  `npm run preview-warm:write`, committa och merga. Fingeravtrycket ändras då,
  så nästa `npm --prefix preview-host run deploy` bygger en ny gästavbild, och
  det dagliga larmet blir rött tills den är i drift. Förrän den nya bilden är
  aktiv träffar warm-lagret inte och varje ny chat gör en vanlig install.
- Nödläge: `PREVIEW_HOST_ISOLATION=shared` återgår till baslinjen
  (`docs/runbooks/preview-host-shared-baseline.md`), men **först** måste
  hostens VM-storlek höjas igen (kontrollplanet kör `performance-1x`/2 GB och
  OOM-dödar installs i shared-läget). `fly machines list -a
  sajtmaskin-preview-guests` + `fly machines destroy` rensar gäster för hand.

## Självtest i bilden

`scripts/selftest.cjs` ligger i bilden (`/opt/sajtmaskin-guest/scripts/`) och
tar samma steg som hosten för en ny chatt. Deploykommandots rökprov kör det i
sin engångsmaskin innan något stageas (avsnittet Ny gästavbild, steg 3), så det
behöver inte köras för hand före en deploy. Det förbrukar maskinens baslager
och vägrar därför köra när `live` finns, en dev-process kör eller baslagret
redan används (`--force` hoppar över kontrollen av `live` och dev): kör det
aldrig i en kunds maskin. Det talar bara med maskinens egen agent på loopback.
Tokenen läses ur `SAJTMASKIN_GUEST_TOKEN` eller, på Linux, ur agentprocessens
miljö, och skrivs aldrig ut.

| Steg | Vad |
| --- | --- |
| `preflight` | `/health` svarar, baslagret finns och är oanvänt |
| `write` | `live` får en minimal Next-sajt med bildens exakta baslinje-`package.json` |
| `seed` | warm-seed; godkänt bara som `in-place` inom `--max-seed-ms` (20 000) |
| `dev-start` | `/dev/start` med hostens argument |
| `first-page` | startsidan genom agentens proxy |
| `add-package` | ett paket ur bildens cachelista (`three` om det finns) med hostens `npm install` ovanpå baslagret, samma installation som en `base-seed` |
| `page-after-add` | startsidan svarar fortfarande |
| `second-workspace` | en verify-arbetsyta får varken baslagret eller en kopia av `live`, men en länk till `live`s träd för typkontrollen. Bildens tsc genom länken ska godkänna en felfri fil (exit 0), underkänna samma fil med ett typfel (`TS2322`) och skriva sin byggfil bredvid verify-arbetsytans `tsconfig.json`; agenten svarar `linkedTree.stable` för båda körningarna, en installation där nekas, och `live`s `node_modules` har oförändrad markör och samma `.tsbuildinfo`-filer som före. Saknas typescript i `live`s träd fallerar steget |
| `cleanup` | dev stoppas och `live` raderas; baslagrets `node_modules` finns kvar |

`fly machine exec` bryter efter ungefär en minut, så testet startas fristående
och resultatet läses efteråt. Rökprovet gör så, och samma sak för hand i en
egen engångsmaskin ur bilden:

```powershell
fly machine exec <id> -a sajtmaskin-preview-guests "/usr/local/bin/node /opt/sajtmaskin-guest/scripts/selftest.cjs --detach --out /tmp/selftest.json"
fly machine exec <id> -a sajtmaskin-preview-guests "cat /tmp/selftest.json"
```

Filen har `"running": true` tills testet är klart. Därefter: `ok`, `exitCode`
(0 när alla steg gick igenom, 1 när ett steg fallerade, 3 när en kontroll
hoppades över), `skipped`, `error` och tid per steg. Ett steg som fallerar
stoppar resten. Bara lokala tester får hoppa över grindens typkontroll, med
`--allow-missing-typescript` när deras baslager saknar typescript; rapporten
säger det då i `skipped` och på stegets rad. Rökprovet godkänner bara en
rapport där varje steg gick igenom utan överhoppad kontroll, seedet var
`in-place` inom 20 s och den länkade typkontrollen gav båda svaren.

## Lokal verifiering

```bash
cd preview-host
npm run test:guest-agent   # agentens egna kontrakt, baslagret på plats och självtestet
npm run test:isolation     # host + agent + fejkat Machines-API, end to end
npm run test:guest-release # fingeravtryck, /health, guest-status och deployens gäststeg utan Fly
```
