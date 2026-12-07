# H12: Beroenden: riktig semver-validering och låst baslinje

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | Produktion och preview |
| Ägarbeslut | Standardval: basen vinner för byggverktygen (tailwindcss, @tailwindcss/postcss, typescript); git-, URL- och file-specar avvisas i genererade sajter. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1955, mergad till `preview` (`6ef4bbfae`). Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Semver och 404 skilt från nätfel | Byggd | 404 cachas i 24 h; nätfel cachas inte. |
| 2. Granskat intervall före ny major | Byggd | `"ai": "^8"` ger plattformens intervall, inte `^7.x`. |
| 3. Ta bort `visx` | Byggd | |
| 4. Registerkontroll för alla pinnar | Delvis | 115 rader i stället för 41. Varningen för pinnar vars major ligger efter `latest` är inte byggd (valfri i åtgärden). |
| 5. Lås byggverktygen | Delvis | `tailwindcss`, `@tailwindcss/postcss` och `typescript` låses. Att låsa alla baspaket kräver ägarbeslut. |

**Uppföljning ur granskningarna:** inga kvarstående fynd. Ingen körning mot ett riktigt importerat repo eller en riktig LLM-reparation; låst med enhets- och integrationstester.

## Mål

Versionsvalidatorn ska kontrollera hela versionen, skilja saknat paket från nätfel och aldrig byta till en ogranskad major.

## Klart när

- `2.999.999` avvisas när bara `2.0.0` och `2.1.0` finns; 0.x-paket kontrolleras.
- 404 ger "paketet finns inte"; nätfel cachas inte i 24 timmar.
- `visx` är borta ur `KNOWN_PACKAGES`.

## Åtgärder

### 1. Rätta isVersionSpecValid med semver och skilj 404 från nätfel

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Fynd D och 404-hålet ger röda förhandsvisningar och onödiga reparationsrundor. Nätfel som cachas i 24 h stänger av kontrollen.
- **Hur:** src/lib/gen/autofix/npm-registry.ts: importera validRange och maxSatisfying från "semver" (redan runtimeberoende, package.json:254). En spec ska räknas som giltig bara om maxSatisfying(versions, validRange(spec)) !== null. Lägg till notFound:true vid res.status===404 och cacha det, men cacha inte timeout/nätfel (eller ge dem kort TTL, ca 5 min). Spec som inte är semver eller dist-tag (github:, git+, http(s):, file:, link:) ska ge false. Tester i dep-version-validator.test.ts (befintlig mockNpmFetch): 2.999.999 och ^0.9.0 ska rättas, 404 ska flaggas, nätfel följt av lyckat anrop ska ge två fetch-anrop och github:-spec ska rättas eller flaggas. Kör en riktad vitest och typecheck.
- **Risk:** Fler korrigeringar i finalize. Ett 404-paket bör ge en varning till reparationsprompten, inte tas bort tyst (då flyttas felet till Module not found).

### 2. Vid rättning: använd kuraterat eller dossiergranskat intervall före registrets senaste major

- **Insats:** S. **Påverkan:** 3.
- **Varför:** I dag byter autofixen till latest (ai 7, stripe 23, clerk 7) och bryter mot dossierkontraktet och promptens krav om att behålla majors.
- **Hur:** dep-version-validator.ts:54: välj resolveExportableVersion(pkg) från dep-completer om det intervallet har en publicerad version. Annars ta maxSatisfying inom modellens major, och först sist ^latest. Ta bort kommentaren "Aldrig downgrade" (rad 14) eller gör den sann. Test: "ai": "^8" med mockad registerlista ska ge plattformens ai-intervall, inte ^7.x.
- **Beror på:** Rätta isVersionSpecValid med semver
- **Risk:** Låg; påverkar bara specar som redan är ogiltiga.

### 3. Ta bort den trasiga pinnen "visx" ur KNOWN_PACKAGES

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Paketet finns inte på npm, och pinnen gör att TS2307 före VM:en döljs (falskt grönt) tills VM-installationen ger E404.
- **Hur:** src/lib/gen/autofix/dep-completer.ts:289: ta bort raden (eller byt till "@visx/visx": "^3" efter registerkontroll). En import av "visx" blir då ett okänt paket, och TS2307 behålls så att reparationen rättar importen. Kör dep-completer.test.ts riktat.
- **Risk:** Ingen känd.

### 4. Utöka registerkontrollen till hela KNOWN_PACKAGES och Radix-intervallen

- **Insats:** S. **Påverkan:** 3.
- **Varför:** 64 av 105 pinnar kontrolleras aldrig mot npm, och kontrollen hade fångat visx. Kör den veckovis och vid promote som i dag.
- **Hur:** scripts/dossiers/check-dependency-versions.ts: i --registry-läget, lägg till rader för alla KNOWN_PACKAGES-poster (exportera listan eller använd resolveKnownVersion) och RADIX_PRIMITIVE_RANGES som inte redan finns i contract.checked. Behåll den befintliga hanteringen av tomt svar. Lägg gärna en varning (inte fel) för pinnar vars major ligger efter latest. Uppdatera check-dependency-versions.test.ts.
- **Risk:** Fler npm-anrop i det schemalagda jobbet (cirka 100 GET), vilket är försumbart.

### 5. Lås byggverktygspaketen i basmergen (tailwindcss, @tailwindcss/postcss, typescript)

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Modellen kan i dag skriva över tailwind 4 med v3 och liknande. Det bryter sannolikt CSS-bygget och slår alltid ut warm-lagret.
- **Hur:** src/lib/gen/export/project-scaffold.ts:505: lägg till tailwindcss, @tailwindcss/postcss och typescript i BASELINE_PINNED_DEV_DEPS. Överväg att låta basen vinna för alla 37 baspaket (det stödjer promptens "Never re-list"). Test i project-scaffold.test.ts: en modell-package.json med tailwindcss ^3.4.1 ska ge 4.1.18.
- **Risk:** Ändrar persisterad package.json för versioner där modellen återlistat baspaket. Importerade repor påverkas inte (de hoppar över buildCompleteProject). Ägarbeslut behövs om alla baspaket ska låsas.

### 6. Avvisa git-, URL- och file-specar i genererade package.json

- **Insats:** S. **Påverkan:** 2.
- **Varför:** De passerar i dag okontrollerat och kör lifecycle-skript i VM:en och i kundens Vercel-bygge. Det är billigt att stänga.
- **Hur:** Täcks i praktiken av första åtgärden: en spec som varken är validRange eller en ren dist-tag räknas som ogiltig och ersätts med kuraterat intervall eller flaggas. Lägg till ett testfall för github:, https-tarball och file:. Rör inte importerade repor (verbatim-policy).
- **Beror på:** Rätta isVersionSpecValid med semver
- **Risk:** Låg; own-engine-prompten skapar aldrig sådana specar avsiktligt.

### 7. Synka beroendedokumentationen med verkligheten

- **Insats:** S. **Påverkan:** 1.
- **Varför:** Inaktuell status leder agenter fel (dossierintervallen är verifierade, lucide 1.x finns, och påståendet om att aldrig nedgradera stämmer inte).
- **Hur:** docs/dependency-policy.md:109-133: ange att dossierintervallen registerkontrollerades i promote-PR #1942 och att bara paketpinnar utan dossier saknar kontroll (tills fjärde åtgärden är klar). npm-registry.ts:4-8 och dep-completer.ts:199-203: rätta lucide-exemplet och beskriv vad validatorn faktiskt kontrollerar. Kör docs:check och docs:links.
- **Risk:** Ingen.

## Fynd och bevis

### Fynd D: versionsvalidatorn kontrollerar bara major och för 0.x-paket ingenting

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** npm-registry.ts:126-129 (startsWith `${major}.`). Kommentaren på npm-registry.ts:104-114 lovar kontroll av "publicerad" version. Repro repro.mts: ^2.999.999, 2.0.7, ^0.9.0 och 0.4.9 gav alla true. dep-version-validator.test.ts:53-147 testar bara fall på majornivå.
- **Scenario:** Modellen skriver "@number-flow/react": "^0.9.0" eller "embla-carousel-autoplay": "^8.9.9". Validatorn godkänner, och npm install i Fly-VM:en ger ETARGET (package-install.js:466). Förhandsvisningen blir röd och en reparationsrunda kostar tid och LLM-pengar. Deploy stoppas av verifieringen.

### Påhittat paket (404) räknas som giltigt och nätfel cachas i 24 h

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** npm-registry.ts:73-74 och 83-84 gör om både 404 och timeout/nätfel till {versions: []}. getEntry skriver ändå cachen (npm-registry.ts:90-95, TTL 24 h på rad 29). isVersionSpecValid returnerar true vid tom lista (rad 121-124). Repro: fake-hallucinated@^1.0.0 gav true. fake-flaky gav 1 fetch, och andra anropet med registret uppe igen gav true utan nytt anrop.
- **Scenario:** (a) Modellen deklarerar "react-smooth-carousel": "^2", som inte finns. Paketet behålls tyst och npm install ger E404 i VM:en. (b) En enda timeout på 1,5 s vid kallstart stänger av kontrollen för paketet på den instansen i ett dygn.

### KNOWN_PACKAGES pinnar "visx": "^3", som inte finns på npm, och felet döljs före VM:en

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** dep-completer.ts:289. GET registry.npmjs.org/visx gav HTTP 404, och `npm view visx@^3` gav E404 (det riktiga paketet heter @visx/visx; scripts/template_curator/runner.py:71). generated-only-modules.ts:72-74 och 105-107 släpper TS2307 för paket som resolveExportableVersion känner till, med motiveringen att det aldrig kan betyda att ingen installerar paketet (rad 19-23).
- **Scenario:** Modellen skriver `import { ... } from "visx"`. TS2307 före VM:en undertrycks, dep-completer pinnar visx ^3 och validatorn får 404 och svarar true. npm install i VM:en ger E404, så felet kommer först efter hela bygget i stället för i den billiga typkontrollen före VM:en.

### 64 av 105 paketpinnar kontrolleras aldrig mot npm-registret

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** check-dependency-versions.ts:149-187 kontrollerar bara dossierrader (contract.checked = 41 paket). validate-baseline-npm-versions.ts:19-37 tar bara PACKAGE_JSON-basen. Skriptet check-known.mts gav KNOWN_PACKAGES 105, dossiertäckta 41 och otäckta 64. dependency-policy.md:121-122 medger att lenis och @number-flow/react inte är kontrollerade.
- **Scenario:** Paketpinnar utan dossier (visx, framtida "från minnet"-pinnar) kan peka på icke-existerande paket eller versioner utan att någon CI-grind märker det. Felet syns först som rött kundbygge.

### Autofixen byter till registrets senaste major i stället för den granskade dossierversionen

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** dep-version-validator.ts:54-56 väljer alltid `^latest`. Registret i dag jämfört med granskade intervall (check-dossier.mts): ai ^6.0.333 mot latest 7.1.1, stripe ^20 mot 23.2.0, @clerk/nextjs ^6 mot 7.12.0, recharts ^2 mot 3.11.3, framer-motion ^12 mot 15.0.1, @tanstack/react-table ^8 mot 9.3.1. Systemprompten kräver "Keep those majors; do NOT upgrade ... to ai@^7" (system-prompt/sections/dossiers.ts:37). Kommentaren "Aldrig downgrade" (dep-version-validator.ts:14) motsägs av testet som väntar ^1 → ^0.469.0 (dep-version-validator.test.ts:53-63).
- **Scenario:** Modellen skriver "ai": "^8" eller "stripe": "^30". Validatorn byter till ai ^7.1.1 eller stripe ^23.2.0. Dossierkoden är skriven och keyless-byggd mot v6 respektive v20, så API:t bryts i VM-bygget och kräver reparation eller ger fel i en integration.

### Modellen kan skriva över baslinjens versioner (t.ex. tailwindcss ^3) och validatorn godkänner

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** project-scaffold.ts:595-596 låter modellen vinna ({...bDep, ...mDep}). Bara react, react-dom, next, radix-ui, lucide-react och eslint-config-next låses (rad 496-505). Repro repro-merge.mts gav tailwindcss "^3.4.1" (basen har 4.1.18), @tailwindcss/postcss "^4", zod "^3.23.8" och recharts "^3.0.0". Basens globals.css har `@import "tailwindcss"` (rad 204) och postcss-konfigurationen använder @tailwindcss/postcss (rad 150). Prompten säger "Never re-list deps the scaffold already pins" (01-behavioral-contract.md:32), men inget tvingar fram det.
- **Scenario:** Modellen skriver en hel package.json med "tailwindcss": "^3.4.1". Rot-tailwind blir v3 medan v4-pluginet läser `@import "tailwindcss"`, vilket sannolikt ger ett trasigt CSS-bygge (antagande, ej kört). Dessutom bryts warm-lagrets fingeravtryck, så varje sådan förhandsvisning får kall installation och blir långsammare.

### git-, URL- och file-beroenden passerar validatorn och installeras med lifecycle-skript

- **Allvar:** låg, inte motgranskat. **Typ:** säkerhet.
- **Bevis:** Repro: fake-two@github:evil/repo gav true (majorregexen träffar inte och då returneras true, npm-registry.ts:127). Inget specfilter finns i src/lib/gen (grep på git+|github:|tarball gav inga träffar i dep-logiken). preview-host/src saknar --ignore-scripts. pre-deploy-fix.ts:206-210 skriver aldrig om deklarerade versioner.
- **Scenario:** Antagande om exploaterbarhet: inläst webbsidetext (jfr #1939) med promptinjektion får modellen att lägga till "x": "https://.../x.tgz" med postinstall. Skriptet körs i guest-VM:en och i kundens Vercel-bygge, där projektets miljövariabler finns.

### Inaktuella påståenden i beroendedokumentation och kodkommentarer

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** dependency-policy.md:109-133 säger att react-compare-slider, qrcode.react, dotlottie och rive "inte kontrollerade mot npm" och att kontrollen ska köras före produktion. Promote-PR #1942 (run 47612804911) hade dependency-registry=success, och de ligger redan på master. npm-registry.ts:6 och dep-completer.ts:199-203 säger att lucide-react ^1 aldrig publicerats, men latest är i dag 1.88.0.
- **Scenario:** Agenter och ägaren läser fel status, gör onödiga kontroller eller drar fel slutsats om vad registerkontrollen täcker.
