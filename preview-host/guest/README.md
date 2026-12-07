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
| `lib/process.js` | `sh -lc`-körning med timeout/processgrupp, allowlistad barn-env, en dev-process med generation. |
| `warm/package.json` | Genererad ur scaffold-baslinjen (`npm run preview-warm:write`, kontroll `npm run preview-warm:check` och `project-scaffold-warm-layer.test.ts`). Byte-identisk med den `package.json` hosten skickar för ett projekt utan extra beroenden; bygget förvärmer npm-cachen och ett `node_modules` som `live` använder på plats, helt vid exakt fingerprint-träff (`warm-seed`) och som grund när projektet är baslinjen plus extra paket (`base-seed`). Redigera aldrig för hand. |
| `warm/cache-packages.json` | Genererad lista (`npm run preview-warm:write`) över dossierpaket utanför baslinjen. Bygget lägger dem och deras beroenden i npm-cachen, så att deltat ovanpå baslagret installeras från disk. Redigera aldrig för hand. |
| `scripts/fill-warm-cache.cjs` | Byggsteg som fyller npm-cachen från listan: en tillfällig installation av baslinjen plus listan, som sedan tas bort. Fäller aldrig bygget; utfallet skrivs till `.sajtmaskin-warm-cache.json` och syns i `/health` (`warm.cache`). |
| `scripts/write-warm-state.cjs` | Stämplar den varma baslinjens fingerprint (samma algoritm som hostens `dependencyFingerprint`). |
| `scripts/selftest.cjs` | Självtest inne i en ny maskin före deploy: samma steg som hosten tar för en ny chatt, mot agentens eget API. Se § Självtest före deploy. |
| `Dockerfile`, `fly.toml` | Bild (node:24-alpine, egen användare `guest`) och gäst-appens hem. |

Agentens miljö är **bara** token, chatId och portar. Hostens API-nyckel,
Fly-token eller andra projekts filer finns inte i maskinen. Dev-servern
binder `127.0.0.1`; syskonmaskiner kommer inte åt den utan token.

## Pilot steg för steg

1. Skapa gäst-appen i samma organisation som hosten (namnet ska matcha
   `fly.toml` eller sättas i `PREVIEW_GUEST_FLY_APP`):

   ```powershell
   fly apps create sajtmaskin-preview-guests --org <org>
   ```

2. Bygg och pusha bilden utan att starta någon maskin:

   ```powershell
   cd preview-host/guest
   fly deploy --build-only --push -a sajtmaskin-preview-guests
   ```

   Anteckna bildreferensen (`registry.fly.io/sajtmaskin-preview-guests:deployment-…`).

3. Skapa en Fly-token som **bara** får hantera maskiner i gäst-appen
   (`fly tokens create deploy -a sajtmaskin-preview-guests`), aldrig en
   org-/personlig token. Sätt den på **pilothosten**, inte på `vm-fly-jakem`:

   ```powershell
   fly secrets set --stage -a vm-fly-pilot PREVIEW_GUEST_FLY_API_TOKEN=<gäst-app-token> PREVIEW_GUEST_FLY_APP=sajtmaskin-preview-guests PREVIEW_GUEST_IMAGE=registry.fly.io/sajtmaskin-preview-guests:deployment-XXXX PREVIEW_GUEST_MACHINES_API_BASE=http://_api.internal:4280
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
  `seedMethod`, `seedDurationMs` och `deltaPackageCount` när de finns):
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
  (`live_uses_warm_in_place`); den installerar från cachen. En arbetsyta som
  redan har `node_modules` installerar ovanpå sitt träd som förut.
- `DELETE` av `live` tar bara bort länken. Baslagret ligger kvar men är
  förbrukat, så nästa `live` i samma maskin gör en vanlig installation:
  långsammare men rätt. Går övertagandet sönder halvvägs ligger arbetsytan kvar
  orörd och installerar, och anspråksfilen gör att det halvändrade baslagret
  aldrig stämplas som komplett.
- `SAJTMASKIN_GUEST_WARM_IN_PLACE=0` i bilden stänger av vägen; då installerar
  varje projekt (`warm_in_place_disabled`). Bilder byggda mellan #1916 och H27
  rapporterar `seedMethod: "hardlink"` och äldre `"copy"`; hosten godtar alla tre.
- Ny bild: pusha, kör självtestet i en engångsmaskin (nedan), uppdatera
  `PREVIEW_GUEST_IMAGE`; hosten byter ut gäster med gammal bild vid nästa boot.
- Ändrad baslinje (`PACKAGE_JSON` i `src/lib/gen/export/project-scaffold.ts`),
  ändrade dossierberoenden eller ändrad `DEPENDENCY_INSTALL_POLICY`: kör
  `npm run preview-warm:write` och bygg en **ny gäst-image**. Förrän den nya bilden är aktiv träffar
  warm-lagret inte och varje ny chat gör en vanlig install.
- Nödläge: `PREVIEW_HOST_ISOLATION=shared` återgår till baslinjen
  (`docs/runbooks/preview-host-shared-baseline.md`), men **först** måste
  hostens VM-storlek höjas igen (kontrollplanet kör `performance-1x`/2 GB och
  OOM-dödar installs i shared-läget). `fly machines list -a
  sajtmaskin-preview-guests` + `fly machines destroy` rensar gäster för hand.

## Självtest före deploy

`scripts/selftest.cjs` ligger i bilden (`/opt/sajtmaskin-guest/scripts/`). Kör
det i en **engångsmaskin** ur den nya bilden innan hosten pekas om: det förbrukar
maskinens baslager och vägrar därför köra när `live` finns, en dev-process kör
eller baslagret redan används (`--force` hoppar över kontrollen av `live` och
dev). Det talar bara med maskinens egen agent på loopback. Tokenen läses ur
`SAJTMASKIN_GUEST_TOKEN` eller, på Linux, ur agentprocessens miljö, och skrivs
aldrig ut.

| Steg | Vad |
| --- | --- |
| `preflight` | `/health` svarar, baslagret finns och är oanvänt |
| `write` | `live` får en minimal Next-sajt med bildens exakta baslinje-`package.json` |
| `seed` | warm-seed; godkänt bara som `in-place` inom `--max-seed-ms` (20 000) |
| `dev-start` | `/dev/start` med hostens argument |
| `first-page` | startsidan genom agentens proxy |
| `add-package` | ett paket ur bildens cachelista (`three` om det finns) med hostens `npm install` ovanpå baslagret, samma installation som en `base-seed` |
| `page-after-add` | startsidan svarar fortfarande |
| `second-workspace` | en verify-arbetsyta får varken baslagret eller en kopia av `live` |
| `cleanup` | dev stoppas och `live` raderas; baslagrets `node_modules` finns kvar |

`fly machine exec` bryter efter ungefär en minut, så starta testet fristående och
läs resultatet efteråt:

```powershell
fly machine exec <id> -a sajtmaskin-preview-guests "node /opt/sajtmaskin-guest/scripts/selftest.cjs --detach --out /tmp/selftest.json"
fly machine exec <id> -a sajtmaskin-preview-guests "cat /tmp/selftest.json"
```

Filen har `"running": true` tills testet är klart. Därefter: `ok`, `exitCode`
(0 när alla steg gick igenom, 1 annars), `error` och tid per steg. Ett steg
som fallerar stoppar resten.

## Lokal verifiering

```bash
cd preview-host
npm run test:guest-agent   # agentens egna kontrakt, baslagret på plats och självtestet
npm run test:isolation     # host + agent + fejkat Machines-API, end to end
```
