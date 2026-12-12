# H27: Fly-gästen använder baslagret på plats

Del av [masterplanen](../00-master-plan.md). Underlag: orkestratorns mätningar
2026-12-07 i engångsmaskiner i gäst-appen på Fly (shared-cpu-2x, 4096 MB,
region arn) och H22:s deploykommando
([H22](H22-fly-gastavbilden-kan-inte-bli-gammal.md)). Den snabba vägen från
#1916 visade sig vara långsammare än en vanlig installation, så hosten
pekades inte om till den nya gästbilden.

| | |
|---|---|
| Våg | Efter våg 3 (drift) |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Fly-gästens installation av beroenden (baslagret, arbetsytorna `live` och `verify-*`), hostens installationsmått, bildens självtest och deploykommandots rökprov |
| Ägarbeslut | 2026-12-07, ordagrant: «JA fixa så deta abra blir idiotsäkert» och «framfrallt att fly körs». Ändringen rör inte betalning, behörighet, databas eller CI-behörigheter. Varje Fly-deploy görs av Jakob, på hans uttryckliga begäran eller (sedan 2026-12-08) av en agent när promoten kräver den och `--plan` är granskad ([ägarbeslut](../../../../decisions/README.md)). |

## Mål

En ny chatt på Fly får baslagrets `node_modules` utan att trädet länkas eller
kopieras fil för fil. Varje väg som inte kan använda baslagret installerar från
npm-cachen, ingen väg stämplar ett halvt baslager som komplett, och en ny
gästbild kopplas aldrig in utan att seedet har visats ske på plats i en riktig
maskin.

## Bakgrund

Gästens rotfilsystem på Fly är overlayfs. Baslagret
`/opt/sajtmaskin-warm/project/node_modules` (645 MB, 43 492 filer) ligger i
lower; allt maskinen skriver hamnar i upper. #1916 seedade arbetsytan genom
att hårdlänka baslagret fil för fil, och varje hårdlänk mot en lower-fil
tvingar fram en kopia av hela filen till upper. Lokala tester på Windows kan
inte se det.

| Väg | Tid |
|---|---|
| Hårdlänkning fil för fil (`seedDirectory`, #1916), första gången | 168,9 s |
| Samma sak en andra gång i samma maskin (filerna i upper) | 1,7 s |
| `cp -a` / `tar` | 41 / 47 s |
| `rename` av katalogen | EXDEV |
| `npm install --prefer-offline` från bildens cache (bilden i drift, varje ny maskin) | 46–48 s |
| `next dev --webpack` i baslagrets projektkatalog, första sidan, utan installation | 17 s |
| `npm install three stripe --offline` ovanpå, sidan svarar fortsatt | 9 s |

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Baslagret på plats | `guest/lib/warm-in-place.js`: arbetsytan `live` tar över `/opt/sajtmaskin-warm/project`. Anspråksfilen `.sajtmaskin-warm-claim.json` skrivs först (`wx`), baslagrets egna filer på toppnivån tas bort, projektets filer kopieras in (inte `node_modules` och `.next`), arbetsytan flyttas undan och `/workspace/live` blir en symbolisk länk dit; går länken inte att skapa flyttas arbetsytan tillbaka orörd. `seed-node-modules` i `agent.js` svarar `method: "in-place"`. `seedDirectory` (hårdlänkning) är borttagen. Reglerna i `warm-base.js`, `package-install.js` och `machine-runtime.js` är oförändrade i sak. | `test:guest-agent` 6c (övertagande utan HTTP, misslyckad länk, borttagning tar bara länken) och 6d (seed över HTTP) |
| D1(a). Path-jailen | Oförändrad: roten räknas med realpath, och för `live` på baslagret är roten baslagrets projektkatalog. Läsning och skrivning ovanför den, genom `node_modules/../..` och genom en länk i `node_modules` som pekar ut nekas. Baslagrets `package.json` och övriga toppnivåfiler försvinner vid övertagandet, manifestet listar bara projektets filer och en ny snapshot tar bort det projektet tog bort. | `test:guest-agent` 6d (läsning och skrivning ovanför, klättring genom `node_modules`, länk ut ur baslagret, `baseline-only.txt` läcker inte, manifestet, ny snapshot) |
| D1(b). En arbetsyta per maskin | Bara `live` får baslagret (`warm_reserved_for_live`), en gång (`warm_in_use`, också när `live` redan är en länk). Verify kopierar aldrig `live`s träd när det ligger på baslagret (`live_uses_warm_in_place`) utan installerar från cachen; en grind med bara typkontroll länkar sedan 2026-12-12 trädet läsbart i stället (se [Vilka arbetsytor en maskin får](#vilka-arbetsytor-en-maskin-får)). En arbetsyta som redan har `node_modules` installerar ovanpå som förut. `SAJTMASKIN_GUEST_WARM_IN_PLACE=0` stänger av vägen (ersätter `SAJTMASKIN_GUEST_SEED_LINKS`). | `test:guest-agent` 6d (verify före och efter `live`, andra seed nekas, seed från `live` nekas) och 6e (verify i samma maskin blir `cold-install`, avstängd väg) |
| D1(c). Återställning | `DELETE` av `live` tar bara bort länken; nästa `live` i samma maskin installerar. Ett övertagande som går sönder halvvägs lämnar arbetsytan orörd och anspråket kvar, så det halvändrade baslagret stämplas aldrig. Uppföljningar installerar på trädet på plats; tillbaka till exakt baslinje stämplas inte som `warm-seed`. Faller installationen ovanpå baslagret tas `node_modules` bort och en full installation körs, och baslagret erbjuds inte igen. | `test:guest-agent` 6d och 6e (`DELETE`, ny `live` efter `DELETE`, uppföljning, tillbaka till baslinjen, reserväg, misslyckad städning stoppar) |
| D1(d). Hostens kontrakt | `seedMethod` får värdet `in-place` (`SEED_METHODS` i `package-install.js`; `copy` och `hardlink` från äldre bilder godtas). `installType` (`warm-seed`, `base-seed`, `cold-install`), `seededFrom`, `seedDurationMs`, fingeravtrycksstämpeln och H22:s rad `guest-install` är oförändrade. Installationsloggen säger varför baslagret inte användes (`warm baseline not used: <skäl>`). Appen läser inte `seedMethod`. Gästens fingeravtryck (H22) ändras eftersom `agent.js`, `lib/` och `scripts/` ändrats. | `test:guest-agent` 6e (`warm-seed`/`base-seed` med `in-place`, H22:s loggrad per väg, loggraden om skälet) och `installMetrics keeps the in-place seed method` |
| D2. Självtest i bilden | `guest/scripts/selftest.cjs` (kopieras in med `scripts/`): preflight, minimal Next-sajt med exakt baslinje-`package.json`, seed (godkänt bara `in-place` inom 20 s), `next dev`, startsidan genom agentens proxy, ett paket ur cachelistan med hostens `npm install`, sidan igen, andra arbetsytan nekas, städning. JSON med tid per steg, exit 0/1/2; `--detach --out <fil>` för `fly machine exec`. Tokenen läses ur miljön eller agentprocessens `/proc` och skrivs aldrig ut. Deploykommandots rökprov (`scripts/lib/guest-deploy.cjs`) startar det i engångsmaskinen efter `/health`, läser resultatfilen var 5:e sekund (högst 72 gånger), godkänner bara en rapport där varje steg gick igenom och seedet var på plats inom 20 s, och skriver `Smoke test passed: seed in-place … s, first page … s, … added in … s`. Fallerar det stagas ingenting. | `test:guest-agent` 7 (hela körningen mot en agentprocess med fejkad `next` och installerare, `--detach`, andra körningen faller på förbrukat baslager, ingen token i utdata, rökprovets omdöme om den riktiga rapporten); `test:guest-release` (rökprovet: lyckat, väntan, fel i självtestet, seed som inte är på plats, steg som saknas, start som fallerar och inte görs om, aldrig klart, oläsbar fil, Ctrl-C under väntan, token maskerad, `--plan`) |
| D3. Tester | Symboliska länkar: Linux har dem alltid och testet fäller där om de saknas; på Windows blir länken en junction, och går inte heller den skriver testet `SKIP` med skäl. CI-jobbet `preview-host-guards` (Linux, `npm run check && npm run test:guards`, som kör `test:guest-agent`, `test:guest-release` och `test:isolation`) kör alla delar. `test:isolation` startar gäster utan baslager och påverkas inte. | `npm --prefix preview-host run check`, `npm --prefix preview-host run test:guards` |
| D4. Dokumentation | `guest/README.md` (§ Drift, § Självtest i bilden, gäststegets rökprov och listan för första körningen), kommentarerna i `guest/Dockerfile` och `preview-host/README.md` beskriver vägen och mätningarna; texten om hårdlänkning är ersatt. | `docs:check`, `docs:links` |
| D5. Fynd från H22:s granskning | P2: en hostdeploy utan gäststeg läser `fly secrets list -a <host> --json` och stannar på `Staged`/`Partial` vid `PREVIEW_GUEST_IMAGE` med två vägar (behåll bilden i drift eller byt med flit); den nya flaggan `--apply-staged-guest-image` (bara med `--host-only`) släpper igenom med flit och används i återställningen. Oläsbar lista, saknad status eller en lista i annan form (poster utan `name`) räknas aldrig som "inget stagat": `--host-only` stannar då före hostens deploy och `--allow-unknown-staged-guest-image` fortsätter med en varning och återställningen; utan `--host-only` räcker varningen, eftersom kontrollen efteråt kräver `guest.current`. P3: Ctrl-C/`kill` under stagningen och hostdeployen säger vad som är stagat och hur det återställs. P3: `--first-guest-image` nekas när `/health` inte svarar. P3: test att städningen bara rör den här körningens rökprovsmaskin. P3: arbetslistans manuella steg är ersatta med kommandot. H22:s aktivitetsfil är rättad. | `test:guest-release` (stagad, `Partial`, avsiktligt, inget stagat, inte satt, sju oläsbara svar som stoppar `--host-only` och släpps igenom av flaggan, `--plan`, avbrott under stagning och hostdeploy, `--first-guest-image` utan svar, städning efter misslyckad körning och Ctrl-C med andra rökprovsmaskiner i listan) |

## Vilka arbetsytor en maskin får

Agentens namnregel tillåter bara `live` och `verify-*`.

| Arbetsyta | När | Baslagret |
|---|---|---|
| `live` | Varje boot för chatten (`syncAndInstallInMachine`), hot patch, dev-processen | Tar det på plats vid första installationen om villkoren för warm-seed eller base-seed håller. Efter `DELETE` installerar nästa `live` från cachen. |
| `verify-<id>` | Varje verify-jobb (`runVerifyJobInMachine`); raderas när jobbet är klart | Aldrig. Kör grinden bara typkontrollen länkar verify `live`s `node_modules` läsbart (`mode: "link"`, `seededFrom: "live-link"`) när fingeravtryck, stämpel och tsconfig håller; regler och reservvägar i [`guest/README.md`](../../../../../preview-host/guest/README.md) (§ Drift, "Grindens typkontroll länkar `live`s paket"). Annars försöker verify kopiera `live`s `node_modules` (seed from live, `workspace-reuse`) när fingeravtrycken är lika; det nekas när `live` ligger på baslagret, och då installerar verify från cachen. Kopian görs fortfarande när `live` är en vanlig katalog som installerats från cachen (filer i upper). |

## Första körningen

1. H27 mergas till `preview`. Gästens fingeravtryck ändras, så nästa
   `npm --prefix preview-host run deploy -- --first-guest-image` (bilden i
   drift saknar fingeravtryck) bygger bilden, kör rökprovet med självtestet och
   stagar den först när seedet visats ske på plats inom 20 s.
2. Kontrollera för hand det som står i
   [`preview-host/guest/README.md`](../../../../../preview-host/guest/README.md#första-gästbilden),
   bland annat rökprovets rad `Smoke test passed: seed in-place …` och att
   `/status.installMetrics` för en ny chatt visar `seedMethod: "in-place"`.

## Risk

- Verify med bygge (F3) i en maskin där `live` ligger på baslagret installerar
  från cachen (46–48 s mätt) i stället för att kopiera `live`s träd: en kopia
  läser lower-filer, vilket är den långsamma vägen. En verify med bara
  typkontroll (F2) länkar `live`s träd i stället och faller tillbaka till
  installationen vid minsta tvekan; vinsten är inte mätt på Fly.
- Efter `DELETE` av `live`, eller när ett övertagande gick sönder, installerar
  nästa `live` i samma maskin. Långsammare men rätt. En ny maskin har alltid ett
  oanvänt baslager.
- Faller deltainstallationen ovanpå baslagret tas `node_modules` bort i
  baslagrets projektkatalog (vitmarkeringar i overlayfs) innan full
  installation, och en uppföljning som byter version på ett baslinjepaket får
  npm att flytta lower-kataloger (EXDEV, kopia per fil). Ingen av dem är mätt
  på Fly.
- Rökprovet tar någon minut längre (självtestet) och har fler `fly machine
  exec`-anrop. Antagandena om exec (absoluta sökvägar, en fristående process
  som överlever anropet) är inte prövade mot Fly; de står i listan för första
  körningen.
- Kunden kan med egen kod (`exec`) skriva i baslagret, som förut i sin
  arbetsyta: det ligger i kundens egen maskin och delas inte med någon annan
  chatt.
- Stoppet på en stagad `PREVIEW_GUEST_IMAGE` bygger på JSON-formatet i
  flyctls källkod (`internal/command/secrets/list.go`), inte på en körning mot
  Fly. Ett annat format räknas som oläsbart, aldrig som "inget stagat":
  `--host-only` stannar då tills läget kontrollerats för hand
  (`--allow-unknown-staged-guest-image`). En äldre flyctl som aldrig skriver
  status stoppar därför varje `--host-only` utan den flaggan.

## Inte kört

- Inga `fly`-kommandon som bygger, startar eller ändrar något, ingen deploy.
  Självtestet i en riktig maskin körs första gången av deploykommandots rökprov.
- overlayfs går inte att se lokalt; vägen är byggd efter mätningarna ovan, och
  rökprovets självtest är kontrollen i en riktig maskin.
