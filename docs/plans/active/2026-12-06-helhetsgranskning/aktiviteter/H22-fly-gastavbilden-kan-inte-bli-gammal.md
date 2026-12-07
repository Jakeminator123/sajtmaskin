# H22: Fly-gästavbilden kan inte bli gammal utan att det syns

Del av [masterplanen](../00-master-plan.md). Underlag: driftfyndet 2026-12-07
om gästavbilden och hostens deploygrind i
[H06](H06-fly-host-deploygrind.md).

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Gästavbilden i Fly-appen `sajtmaskin-preview-guests`, hostens deploykommando och `/health` i `vm-fly-jakem` (produktion och staging), och ett dagligt larm i GitHub Actions |
| Ägarbeslut | 2026-12-07, ordagrant: «JA fixa så deta abra blir idiotsäkert» och «framfrallt att fly körs». Workflowet är nytt i `.github/workflows/` (bara `contents: read`, inga hemligheter) och granskas av ägaren på PR:en. Varje Fly-deploy når produktionen och görs bara av Jakob eller på hans uttryckliga begäran. |

## Mål

Gästavbilden byggs, märks, provas och kopplas in av samma kommando som
deployar hosten, och det syns i `/health` och i ett dagligt larm när bilden i
drift inte är den som `master` eller `preview` bygger.

## Bakgrund

Bilden byggdes för hand, referensen lades för hand i hostens hemlighet
`PREVIEW_GUEST_IMAGE`, och stegen stod som manuella i en äldre arbetslista.
Ingen gjorde dem efter #1901 (2026-12-03) och #1916 (2026-12-05). Bilden i
drift var från 2026-11-20 med en tagg utan commit-märkning, så baslagret
träffade aldrig, delta-installationen användes inte och varje ny chatt gjorde
full `npm install` från nätet. Ingenting i repo, CI eller `/health` visade det.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Fingeravtryck | `preview-host/scripts/lib/guest-fingerprint.cjs` räknar gästens byggfiler vid en commit ur Git-objekt: blob-hasharna i `git ls-tree` för `preview-host/guest`, minus det gästens `.dockerignore` utesluter. Samma värde på Windows och Linux, oberoende av radslut i arbetskopian. Okänd `.dockerignore`-syntax fäller. | `test-guest-release.mjs` (CRLF, README, filläge, innehåll, körning från undermapp, `.dockerignore`-regler, repots riktiga `.dockerignore`) |
| D2. Märkning | Taggen är `g<fp12>-<sha9>` (`fly deploy --image-label`). Gästens Dockerfile tar `GUEST_SOURCE_SHA` och `GUEST_FINGERPRINT` som build-args efter de varma lagren och bakar in `guest-release.json`; bygget fäller utan dem. Agentens `/health` visar `release: { sourceSha, fingerprint }`, eller `null` utan filen. | `test-guest-release.mjs` (skrivaren och agentens `/health`, 401 utan token), `test-guest-agent.mjs` (`release: null` lokalt) |
| D3. Hostens `/health` | `guest: { imageTag, fingerprint, expectedFingerprint, current }`. Förväntat fingeravtryck bakas in av `write-release.cjs` (hostens bygge fäller utan det). `fingerprint` är `null` för gamla taggar (`sha-…`, `deployment-…`); `current` är `true`, `false` eller `null`. Ingen token eller hemlighet visas. | `test-release.mjs` (gammal tagg, aktuell, fel, ingen bild, token syns inte) |
| D4. Ett kommando | `npm --prefix preview-host run deploy` jämför fingeravtrycket vid käll-SHA:n med hostens `/health`. Skiljer det sig eller är det okänt: `preview-warm:check`, bygg och pusha, rökprov i en engångsmaskin med slumpad token (förstörs alltid), skriv ut bilden som används och återställningen, stagea `PREVIEW_GUEST_IMAGE`, deploya hosten och kräv `release.sourceSha` och `guest.current: true`. Fallerar något före stagingen rörs hosten inte. Flaggorna `--host-only` och `--plan`; grinden mot mergad commit är oförändrad. Token skrivs aldrig ut. Ändrade gästfiler som inte är committade stoppar. | `test-guest-release.mjs` (ordning, återställning före staging, token aldrig utskriven, fel i varje steg, maskinen förstörs, hoppar över när bilden är aktuell, okänt live-läge, `--host-only`, `--plan`), `test-release.mjs` |
| D5. Larm | `npm run preview-host:guest-status` jämför bilden i drift med fingeravtrycket på `origin/master` och `origin/preview`: exit 0 när någon matchar, 1 med en mening om vad som ska köras, 2 när utfallet är okänt (nät, Git, host utan `guest`). Workflowet `preview-guest-image.yml` kör det dagligen och manuellt på `ubuntu-slim` med `contents: read` och utan hemligheter. | `test-guest-release.mjs` (alla utfall mot ett lokalt origin), `workflow:contract` |
| D6. Mätning | Hosten skriver en rad per installation i en gäst: `[preview-host] guest-install {"installType","durationMs","deltaPackageCount","ok"}` (`failureReason` vid fel), utan chattens innehåll. | `test-guest-agent.mjs` (warm-seed, base-seed, kall install, reserväg, fel, ingen rad vid skip) |
| D7. Dokumentation | `preview-host/guest/README.md` (avsnittet Ny gästavbild: ett kommando, med återställning) och `preview-host/README.md` (Deploy till Fly) ersätter de manuella stegen. | `docs:links` |

## Första körningen

Hosten i drift saknar fältet `guest` i `/health` (den är byggd före H22).
Första `npm --prefix preview-host run deploy` ser därför bilden som okänd,
kör gäststeget och kan inte visa den gamla taggen; den varnar och skriver ut
återställningen med en platshållare. Bilden i drift före H22 är den som
byggdes för hand 2026-11-20:
`registry.fly.io/sajtmaskin-preview-guests:deployment-01M7WKWV1JHQEDFZ1MMBERSBGC`.
Det är den referensen som ska stå i återställningskommandot vid första
körningen. Tills dess visar `npm run preview-host:guest-status` och det
dagliga workflowet utfallet okänt (exit 2), inte gammal bild.

Orkestratorn byggde och pushade 2026-12-07 en ny bild med taggen
`sha-e66108eeb`, men kopplade inte in den. En mätning i en riktig gäst visade
att baslagret då länkas fil för fil genom gästens overlayfs, vilket tog 169 s
mot 46 s för en kall installation. Första körningen av kommandot ska därför
vänta tills H27 (baslagret används på plats i gästen) är mergad, annars blir
nya chattar långsammare än i dag.

## Risk

- Varje Fly-deploy når produktionen direkt; hosten saknar staging. Gäststeget
  stoppar före hosten om förprovet, bygget eller rökprovet fallerar.
- Rökprovet startar en engångsmaskin i kundstorlek (shared, 2 CPU, 2 GB) i
  gäst-appen under någon minut per deploy med ny bild. Den förstörs alltid;
  misslyckas förstörelsen skriver kommandot ut exakt kommando för hand.
- `fly machine exec` bryter efter ungefär en minut, så rökprovet läser bara
  agentens `/health` (med tio försök) och kör inga långa jobb i maskinen.
- Larmet läser hostens publika `/health`. Ett nätfel eller en äldre host blir
  rött som okänt utfall, aldrig som gammal bild.
- Bilden är byggd ur den committade gästkoden, men basbilden (`node:24-alpine`)
  är en rörlig tagg: samma fingeravtryck lovar inte identisk image-digest.
