# Preview guest (SM-080) — pilotrunbook

`guest/` är bilden och agenten som kör **inne i** ett kundprojekts egen Fly
Machine. Kontrollplanet (`preview-host/src/`) skapar en maskin per chat ur den
här bilden; ingenting här deployas med `fly deploy` som en tjänst.

## Vad som finns

| Fil | Roll |
| --- | --- |
| `agent.js` | HTTP-agent: token-skyddade workspace-, exec-, dev- och proxy-endpoints. Vägrar starta utan `SAJTMASKIN_GUEST_TOKEN` och `SAJTMASKIN_GUEST_CHAT_ID`. |
| `lib/workspace.js` | Path-jail och manifest-semantik (samma kontrakt som hostens `workspace-files.js`). |
| `lib/process.js` | `sh -lc`-körning med timeout/processgrupp, allowlistad barn-env, en dev-process med generation. |
| `warm/package.json` | Genererad ur scaffold-baslinjen (`npm run preview-warm:write`, kontroll `npm run preview-warm:check` och `project-scaffold-warm-layer.test.ts`). Byte-identisk med den `package.json` hosten skickar för ett projekt utan extra beroenden; bygget förvärmer npm-cachen och ett `node_modules` som kopieras vid exakt fingerprint-träff. Redigera aldrig för hand. |
| `scripts/write-warm-state.cjs` | Stämplar den varma baslinjens fingerprint (samma algoritm som hostens `dependencyFingerprint`). |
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
  preview-socket. Nästa besök skapar en ny maskin och installerar från
  bildens varma cache. Svepet körs var 60 s och täcker även gäster utan
  spårad runtime efter en host-omstart (klockan startar då vid omstarten).
- Create får upp till 4 försök med backoff och jitter vid 429, 5xx och
  kapacitetsfel, alltid i samma region.
- Verify-kön är per chat i maskinläget: två chattar verifierar parallellt i
  var sin gäst, samma chat i tur och ordning.
- Städsvepet (`cleanupPreviewHostStorage`) förstör maskiner vars chat saknar
  användbar session, och orphan-maskiner märkta med hostens
  `PREVIEW_GUEST_HOST_IDENTITY`. Maskiner från en annan host rörs aldrig.
- Ny bild: pusha, uppdatera `PREVIEW_GUEST_IMAGE`; hosten byter ut gäster med
  gammal bild vid nästa boot.
- Ändrad baslinje (`PACKAGE_JSON` i `src/lib/gen/export/project-scaffold.ts`)
  eller ändrad `DEPENDENCY_INSTALL_POLICY`: kör `npm run preview-warm:write`
  och bygg en **ny gäst-image**. Förrän den nya bilden är aktiv träffar
  warm-lagret inte och varje ny chat gör en vanlig install.
- Nödläge: `PREVIEW_HOST_ISOLATION=shared` återgår till baslinjen
  (`docs/runbooks/preview-host-shared-baseline.md`), men **först** måste
  hostens VM-storlek höjas igen (kontrollplanet kör `performance-1x`/2 GB och
  OOM-dödar installs i shared-läget). `fly machines list -a
  sajtmaskin-preview-guests` + `fly machines destroy` rensar gäster för hand.

## Lokal verifiering

```bash
cd preview-host
npm run test:guest-agent   # agentens egna kontrakt
npm run test:isolation     # host + agent + fejkat Machines-API, end to end
```
