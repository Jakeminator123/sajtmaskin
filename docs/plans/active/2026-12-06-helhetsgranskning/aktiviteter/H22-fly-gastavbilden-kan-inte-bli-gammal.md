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
| Ägarbeslut | 2026-12-07, ordagrant: «JA fixa så deta abra blir idiotsäkert» och «framfrallt att fly körs». Workflowet är nytt i `.github/workflows/` (bara `contents: read`, inga hemligheter) och granskas av ägaren på PR:en. Varje Fly-deploy når produktionen och görs av Jakob, på hans uttryckliga begäran eller (sedan 2026-12-08) av en agent när promoten kräver den och `--plan` är granskad ([ägarbeslut](../../../../decisions/README.md)). |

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
| D4. Ett kommando | `npm --prefix preview-host run deploy` jämför fingeravtrycket vid käll-SHA:n med hostens `/health`. Har bilden i drift ett annat fingeravtryck: `preview-warm:check`, bygg och pusha, rökprov i en engångsmaskin med slumpad token, skriv ut bilden som används och återställningen, stagea `PREVIEW_GUEST_IMAGE`, deploya hosten och kräv `release.sourceSha` och `guest.current: true`. Fallerar något före stagingen rörs hosten inte. Flaggorna `--host-only`, `--plan` och `--guest-no-cache`; grinden mot mergad commit är oförändrad. Token skrivs aldrig ut. Ändrade gästfiler som inte är committade stoppar. | `test-guest-release.mjs` (ordning, återställning före staging, token aldrig utskriven, fel i varje steg, hoppar över när bilden är aktuell, byter utan flagga när fingeravtrycket skiljer sig, `--host-only`, `--plan`, `--guest-no-cache`), `test-release.mjs` |
| D4a. Första bytet är aldrig automatiskt | Saknar bilden i drift känt fingeravtryck (host från före H22, bild byggd för hand, ingen bild, `/health` svarar inte) stannar kommandot innan något byggs eller ändras och visar de två vägarna: `--host-only` eller `--first-guest-image`. Flaggan nekas när bilden i drift har ett fingeravtryck. | `test-guest-release.mjs` (fyra okända lägen stoppar utan Fly- eller npm-anrop, `--plan` visar stoppet, flaggan släpper igenom, flaggan nekas när den inte behövs) |
| D4b. Rökprovets maskin blir inte kvar | Maskinen förstörs också när kommandot avbryts (SIGINT, SIGTERM, SIGHUP, SIGBREAK). Den startas med `--rm` och metadata `sajtmaskin_role=smoke-test`, och förstörelsekommandot skrivs ut så fort maskinen finns. Går den inte att förstöra stannar kommandot med fel före stagingen. Rökprovets `fly`-anrop körs i en tom tempmapp, aldrig i `preview-host/`. Kvarglömda rökprovsmaskiner från en tidigare körning pekas ut. | `test-guest-release.mjs` (avbrott vid varje steg och i väntan, riktig SIGTERM mot en barnprocess på Linux, misslyckad förstörelse, maskin som redan är borta, kvarglömda maskiner, arbetsmapp) |
| D5. Larm | `npm run preview-host:guest-status` jämför bilden i drift med fingeravtrycket på `origin/master` och `origin/preview`: exit 0 när någon matchar, 1 med en mening om vad som ska köras, 2 när utfallet är okänt (`/health` svarar inte efter tre försök, ingen gästbild, Git). En host från före H22 (utan `guest`) ger en varning med exit 0, eftersom ingen kan åtgärda det före första deployen. Workflowet `preview-guest-image.yml` kör det dagligen och manuellt på `ubuntu-slim` med `contents: read` och utan hemligheter. | `test-guest-release.mjs` (alla utfall mot ett lokalt origin, omförsök, varningsutskriften), `workflow:contract` |
| D6. Mätning | Hosten skriver en rad per installation i en gäst: `[preview-host] guest-install {"installType","durationMs","deltaPackageCount","ok"}` (`failureReason` vid fel), utan chattens innehåll. | `test-guest-agent.mjs` (warm-seed, base-seed, kall install, reserväg, fel, misslyckad beroendekontroll, ingen rad vid skip) |
| D7. Dokumentation | `preview-host/guest/README.md` (avsnittet Ny gästavbild: ett kommando, med återställning) och `preview-host/README.md` (Deploy till Fly) ersätter de manuella stegen. | `docs:links` |

## Första körningen

Hosten i drift saknar fältet `guest` i `/health` (den är byggd före H22), så
bilden i drift är okänd. `npm --prefix preview-host run deploy` stannar då
innan något byggs eller ändras. En hostdeploy körs med `--host-only`; det
första bytet av gästbild kräver `--first-guest-image`. Efter en
`--host-only`-deploy visar hosten den handbyggda bildens tagg, men den saknar
fingeravtryck, så flaggan krävs fortfarande.

Orkestratorn byggde och pushade 2026-12-07 en ny bild med taggen
`sha-e66108eeb`, men kopplade inte in den. En mätning i en riktig gäst visade
att baslagret då länkas fil för fil genom gästens overlayfs, vilket tog 169 s
mot 46 s för en kall installation. `--first-guest-image` ska därför vänta
tills H27 (baslagret används på plats i gästen) är mergad, annars blir nya
chattar långsammare än i dag. Kommandot kan inte själv se om H27 är mergad;
det säger det i stoppet och lämnar beslutet till den som kör.

Vid det första bytet kan hosten inte visa den gamla taggen; kommandot varnar
och skriver ut återställningen med en platshållare. Bilden i drift före H22
är den som byggdes för hand 2026-11-20:
`registry.fly.io/sajtmaskin-preview-guests:deployment-01M7WKWV1JHQEDFZ1MMBERSBGC`.
Samma referens och listan över vad som ska kontrolleras för hand står i
[`preview-host/guest/README.md`](../../../../../preview-host/guest/README.md#första-gästbilden).

Larmet: tills hosten är deployad med H22 ger `npm run
preview-host:guest-status` och det dagliga workflowet en varning (exit 0).
Efter en `--host-only`-deploy, före det första bytet, blir det rött (exit 1,
bilden saknar fingeravtryck) tills `--first-guest-image` har körts.

## Risk

- Varje Fly-deploy når produktionen direkt; hosten saknar staging. Gäststeget
  stoppar före hosten om förprovet, bygget eller rökprovet fallerar.
- Deploykommandot är bara provat mot simulerade `fly`-anrop. Första riktiga
  körningen är första gången bygget, rökprovet och inkopplingen körs på
  riktigt; listan över vad som ska kontrolleras för hand står i gästens README.
- Rökprovet startar en engångsmaskin i kundstorlek (shared, 2 CPU, 2 GB) i
  gäst-appen under någon minut per deploy med ny bild. Den förstörs också vid
  fel och avbrott; misslyckas förstörelsen stannar kommandot med fel och
  exakt kommando för hand. Dödas processen hårt (`kill -9`, strömavbrott)
  körs ingen städning; nästa körning pekar ut maskinen.
- `fly machine exec` bryter efter ungefär en minut, så rökprovet läser
  agentens `/health` (med tio försök) och kör inga långa jobb genom exec.
  Bildens självtest från H27 startas därför fristående och läses ur en
  resultatfil.
- Larmet läser hostens publika `/health`. Ett nätfel (efter tre försök) blir
  rött som okänt utfall, aldrig som gammal bild. En host från före H22 ger
  bara en varning: deployas hosten aldrig med H22 blir larmet aldrig skarpt.
- Fingeravtrycket täcker gästens committade filer, inte det som hämtas vid
  bygget: basbilden (`node:24-alpine`) är en rörlig tagg och det varma lagret
  installeras med `npm install` utan lockfil. Samma fingeravtryck lovar inte
  identisk image-digest eller identiska paketversioner i det varma lagret.
- En stagad `PREVIEW_GUEST_IMAGE` från ett avbrutet försök följer med nästa
  hostdeploy, också med `--host-only`. Rättelse (H27): att kommandot inte
  kan se stagade hemligheter stämde inte, `fly secrets list` visar status
  `Staged` utan värdet. Sedan
  [H27](H27-fly-baslagret-anvands-pa-plats.md) stannar en hostdeploy utan
  gäststeg på en stagad hemlighet om inte `--apply-staged-guest-image` anges,
  och ett avbrott under stagningen eller hostdeployen säger vad som är stagat.
