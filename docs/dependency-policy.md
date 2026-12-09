# Dependency-policy

Kanonisk policy för hur beroende-uppdateringar (dependency updates) hanteras i Sajtmaskin. Styr både Dependabot-konfigurationen ([`.github/dependabot.yml`](../.github/dependabot.yml)) och den manuella uppgraderingsrutinen.

Kärnprincip: **uttryckligt allowlistade, innehållsvaliderade patchar får använda
GitHubs native auto-merge och väntar där på samma required checks som andra
PR:ar. Allt annat tas manuellt, en domän åt gången.**

## Riskklasser

| Klass               | Hantering                                                                                                                                      | Merge                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Patch** (`x.y.Z`) | Grupperas av Dependabot i små PR:ar. Bara paket i [`config/dependabot-automerge.json`](../config/dependabot-automerge.json) kan kvalificera. | Native auto-merge efter semantisk manifest-/lockvalidering och alla branch rules; övriga patchar är manuella. |
| **Minor** (`x.Y.z`) | Små PR:ar, review-light. Låg-risk-paket grupperas (`npm-low-risk-minor`); övriga minors kommer som individuella PR:ar.                         | Kan få snabb review men aldrig en separat auto-merge-väg.                                       |
| **Major** (`X.y.z`) | **Alltid manuellt.** Dependabot version updates ignorerar majors (`ignore` på `version-update:semver-major`).                                  | Separat branch/PR med etiketten `ci-tung`, läs migration/changelog, kör riktat lokalt och invänta tung GitHub-profil. |
| **Security**        | Security updates är undantagna från `ignore`-reglerna och kommer alltid fram, även för majors.                                                 | Samma grindar, men prioriterad handläggning.                                                    |

### protected-path-ändringar

En dependency-PR som (utöver lockfilen/`package.json`) rör runtime-kontrakt anses
inte längre vara ren och ska ha etiketten `ci-tung`, som ger tung GitHub-profil
(diffen slår inte på den själv sedan ägarbeslutet 2026-12-08). Dependabot-PR:er
kör standardprofilen (typecheck, lint, quality-core, build, schema-drift) före
native auto-merge; hela testsviten körs senast i promote-PR:en. Protected paths inkluderar
bl.a. `src/lib/db`, `src/lib/auth`, `src/lib/tenant`, `src/lib/gen`,
`src/lib/providers`, `src/lib/integrations`, `src/lib/logging`, `src/app/api`,
CI-filer, `migrations/**` och `env*`.

## Core-paket — kräver alltid manuell PR

Följande paket går aldrig i låg-riskspåret. De tas i egen domän-PR med migrationsläsning:

```
ai
@ai-sdk/*
next
react
react-dom
typescript
tailwindcss
@tailwindcss/*
eslint
@eslint/*
@types/node
stripe
openai
recharts
```

Dessa är exkluderade i `npm-low-risk-minor`-gruppen och finns inte i auto-merge-allowlisten ([`config/dependabot-automerge.json`](../config/dependabot-automerge.json)).

`ai` och `@ai-sdk/*` lyfts alltid tillsammans: Dependabot-gruppen `ai-sdk` ger en
PR för hela AI SDK-domänen, för både produktions- och utvecklingsberoenden.
`@ai-sdk/react` kräver en exakt `ai`-version, så en ensam `ai`-PR gav en andra
kopia av `ai` i trädet (stängda #1988, ersatt av det samlade lyftet #1998).
Gruppen granskas manuellt som andra corepaket. Säkerhetsuppdateringar grupperas
inte; kommer en sådan för bara `ai`, lyft `@ai-sdk/*` i samma PR för hand.

## Baseline-pinnade paket — kräver alltid manuell PR

Vissa paket är **hårt pinnade på exakt `major.minor.patch`** i scaffold-baseline (`KNOWN_PACKAGES` i [`src/lib/gen/autofix/dep-completer.ts`](../src/lib/gen/autofix/dep-completer.ts) och `PACKAGE_JSON`-mallen i `src/lib/gen/export/project-scaffold.ts`). Genererade projekt måste få exakt den version som plattformen kör, annars kan vendored kod (t.ex. `three-fiber-canvas`-dossiern eller `lucide-react`-ikonallowlisten) importera en API som runtime-pinnen saknar → trasig användarbuild.

Följande paket är exakt-pinnade:

```
three
@react-three/fiber
@react-three/drei
@react-three/rapier
lucide-react
```

Dessa kan **aldrig** klassas som låg risk — **inte ens en patch**. En version-bump kräver att pinnen i `KNOWN_PACKAGES` (och för `lucide-react` även `project-scaffold.ts` + `node scripts/dev/generate-lucide-icons.mjs`) uppdateras i **samma commit** som `package.json`. Kontraktet som skyddar detta är parity-testet [`src/lib/gen/export/project-scaffold-baseline-parity.test.ts`](../src/lib/gen/export/project-scaffold-baseline-parity.test.ts): en osynkad bump gör testet rött i CI.

Därför finns samma paket inte i auto-merge-allowlisten — en Dependabot-patch på ett baseline-pinnat paket tas manuellt. Bakgrund: PR #399 (`@react-three/fiber` 9.6.0→9.6.1, patch) föll på just detta parity-test.

Samma paket är dessutom **uteslutna ur Dependabots grupperingar** (`exclude-patterns` i `npm-production-patch` och `npm-low-risk-minor` i [`.github/dependabot.yml`](../.github/dependabot.yml)) så att deras bumpar kommer som **isolerade PR:ar** i stället för att dra en "ren" grupp-PR röd. Annars skapar Dependabot varje vecka en grupp-PR som alltid går rött på parity-testet — motsatsen till låg risk (t.ex. #401 där `lucide-react`-minorn låg i `npm-low-risk-minor`-gruppen).

## Baslinjen, warm-lagret och deploy

`PACKAGE_JSON` i `src/lib/gen/export/project-scaffold.ts` är den enda paketbasen.
Preview, guest-imagens warm-lager och deploy använder samma träd:

- `preview-host/guest/warm/package.json` genereras ur basen
  (`npm run preview-warm:write`, kontroll `npm run preview-warm:check` och
  `project-scaffold-warm-layer.test.ts`). Ändrad bas kräver ny guest-image.
  Samma kommando genererar `preview-host/guest/warm/cache-packages.json`:
  dossierpaketen utanför basen, som imagen lägger i sin npm-cache.
- Deploy (`pre-deploy-fix.ts`) publicerar versionens sparade `package.json` och
  kompletterar bara saknade importer via `completeProjectDependencies`; saknas
  manifestet används basmergen. Det finns inget eget deploylager för paket.
- En import av ett baspaket ändrar inte basens exakta pin, så ett projekt utan
  extra paket får samma bytes och samma fingeravtryck som warm-lagret.
  Även autofixens komplettering av ett tunt modellmanifest använder basens
  pin; en uttrycklig modellversion för ett icke-låst paket behålls.
- Finalize skickar valda dossierberoenden till projektets manifestmerge.
  Då följer även typ- och peer-paket utan egna kodimporter med när modellen
  utelämnar `package.json` eller skriver ogiltig JSON. Oanvänd 3D filtreras
  mot det sammanställda projektets faktiska importer.

## Baslinje och funktionsbundna paket

Regeln för genererade sajter:

- **Baslinjen** (`PACKAGE_JSON`) innehåller det varje sajt behöver. Varje nytt
  baspaket gör alla installationer tyngre och kräver ny guest-image, så
  baslinjen växer bara när i stort sett alla sajter använder paketet.
- **Allt annat är bundet till en funktion.** Paketet följer med en dossier och
  installeras först när kunden har beställt funktionen. Versionen kommer ur
  `KNOWN_PACKAGES` i `src/lib/gen/autofix/dep-completer.ts`, och
  `npm run dossiers:validate-all` kräver ett deterministiskt intervall för
  varje dossierberoende.
- Ett paket som bara en funktion använder flyttas inte in i baslinjen för att
  spara en installation; förvärmningen (`preview-prewarm`) tar i stället med de
  valda dossierernas paket.

Scaffolds kan ge olika rekommendationer genom `optionalDossierIds` i sina
manifest. Det är funktionsförslag, inte automatiska installationer. Kunden
väljer funktionen; dess dossier äger komponenter och paket. Skapa inte en
separat versionsbas per scaffold. Kartor, 3D och Markdown har redan dossierer
och behöver inte läggas in i alla projekt för att vara tillgängliga.

Fristående dossierer som tillkom den 3 december 2026:

| Dossier | Funktion | Paket | Källa för versionen |
|---|---|---|---|
| `theme-toggle` | `theme-toggle` | `next-themes` | baslinjens pin |
| `motion-reveal` | `motion` | `framer-motion` | baslinjens pin |
| `data-table` | `data-table` | `@tanstack/react-table` | baslinjens pin |
| `markdown-content` | `markdown-content` | `react-markdown`, `remark-gfm` | `KNOWN_PACKAGES` sedan tidigare |
| `before-after-slider` | `before-after-slider` | `react-compare-slider` `^3.1.0` | ny, registerkontrollerad i promote-PR #1942 |
| `qr-code` | `qr-code` | `qrcode.react` `^4.2.0` | ny, registerkontrollerad i promote-PR #1942 |

Tillkom samma dag i en andra omgång (B5):

| Dossier | Funktion | Paket | Källa för versionen |
|---|---|---|---|
| `cookie-consent` | `cookie-consent` | inga | – |
| `animated-logo-svg` | `animated-logo` (default) | `framer-motion` | baslinjens pin |
| `animated-logo-lottie` | `animated-logo` | `@lottiefiles/dotlottie-react` `^0.13.0` | ny, registerkontrollerad i promote-PR #1942 |
| `animated-logo-rive` | `animated-logo` | `@rive-app/react-canvas` `^4.18.0` | ny, registerkontrollerad i promote-PR #1942 |

`lenis` `^1` och `@number-flow/react` `^0.5` är rena paketpinnar utan dossier.
`gsap` får ingen dossier (ägarbeslut 2026-12-03);
pinnen finns kvar så att en import inte ger ett trasigt bygge. När en form ska
väljas gäller [principen i dossierkontraktet](contracts/dossier-system.md#dossier-block-eller-bara-paket).

Dossierpaketen ligger också i guest-imagens npm-cache
(`preview-host/guest/warm/cache-packages.json`, genererad av
`npm run preview-warm:write`), så att de installeras från disk ovanpå baslagret.

Dossierintervallen registerkontrollerades i promote-PR #1942 (jobbet
`dependency-registry` i Dossier acceptance). Samma jobb kör
`npm run dossiers:check-dependencies:registry` på promote-PR:er, varje vecka och
manuellt. Det kontrollerar alla dossierintervall och dessutom varje paketpinne
i `KNOWN_PACKAGES` och `RADIX_PRIMITIVE_RANGES`, också pinnar utan dossier.
Baslinjens exakta versioner kontrolleras av `npm run baseline-deps:verify`.

## Versionskontroll när en sajt genereras

`dep-version-validator.ts` kontrollerar `package.json` i autofix-passet mot
npm-registret (`npm-registry.ts`):

- Ett semver-intervall måste matcha minst en publicerad version, även för
  0.x-paket. En dist-tag (`next`, `canary`) måste finnas på paketet; `latest`
  byts alltid mot ett fast intervall.
- En spec som inte matchar ersätts med plattformens granskade intervall
  (`KNOWN_PACKAGES` eller dossierns pin) om det är publicerat, annars med senaste
  publicerade version inom modellens major, och sist med `^latest`.
- git-, URL-, file- och workspace-specar avvisas i genererade sajter. De ersätts
  som ovan (är registret nere: med det granskade intervallet); går det inte tas
  beroendet bort. En varning räcker inte för dem, eftersom reparationsvägarna
  bara behåller den rättade koden.
- Ett paket som registret svarar 404 på behålls och blir en
  `preview-blocking`-varning. Bara finalize-förfasen (`runAutofixPrePhase`)
  läser markören och stoppar förhandsvisningen, så att reparationen ser felet.
- Timeout och nätfel cachas inte; registrets svar (metadata och 404) cachas i
  24 timmar.
- Importerade repor kontrolleras inte: validatorn hoppar över anrop med
  `verbatimRepo: true`. Finalize avgör läget en gång före autofix
  (`resolveImportedRepoMode`) och skickar flaggan till förfasen,
  `validateAndFix`, partial-file-reparationen och verifieraren; server-verify
  skickar den till reparationsloopen. Baslinjens exakta pins frågas inte heller.

Byggverktygen `tailwindcss`, `@tailwindcss/postcss` och `typescript` låses till
baslinjens version i `mergePackageJsonWithBaseline`, liksom `eslint-config-next`
och runtime-paketen `next`, `react`, `react-dom`, `radix-ui` och `lucide-react`.
Övriga baspaket kan modellen fortfarande skriva över.

## Playwright — två spår

`playwright` och `@playwright/test` måste ha exakt samma version; annars laddar
CLI:t en annan Playwright-instans än testfilerna och testupptäckten kraschar.
Dependabot-gruppen `playwright-test-runner` bumpar dem tillsammans.

`playwright-core` är ett produktionsberoende som driver `@sparticuz/chromium`
och är därför exakt-pinnat. Det bumpas bara tillsammans med en Sparticuz-version
på samma Chromium-major; se kommentaren i
[`src/lib/capture/browser.ts`](../src/lib/capture/browser.ts). Dependabot kan
inte höja de två till samma major, så `playwright-core` står under `ignore` i
`.github/dependabot.yml` och höjs för hand tillsammans med Sparticuz. Två
ensamma Dependabot-höjningar bytte Chromium-major och stängdes (#750, #2046).
En `ignore` på paketnamnet stoppar även Dependabots säkerhets-PR för paketet
(GitHubs dokumentation om att ignorera beroenden). En sårbarhet i
`playwright-core` syns därför bara som larm under Security → Dependabot och
åtgärdas för hand på samma sätt, tillsammans med Sparticuz.

## Manuell månadsrutin

### Major-migrationer efter granskningen 2026-12-07

Behåll inte en äldre major enbart med argumentet att modellen känner dess API.
Bedöm den vendorerade koden, beroendenas kompatibilitet och ett materialiserat
kundprojekt. Följande migrationsarbete återstår efter uppdateringarna inom
befintliga majors:

| Paket | Varför egen migration behövs |
|---|---|
| `lucide-react` 0.577 → 1 | [Version 1 tar bort varumärkesikoner](https://lucide.dev/guide/version-1). Plattformen använder bland annat `Github`; ändra den användningen, regenerera ikonlistan och kontrollera generatorns importreparation samtidigt. |
| `recharts` 2 → 3 | Version 2 är markerad deprecated i npm. Prioritera en [v3-migration](https://github.com/recharts/recharts/wiki/3.0-migration-guide) av den vendorerade chart-komponenten och diagramdossiern, med riktiga tooltip-/legend-prov. |
| `typescript` 5.9 → 7 | [Version 7 byter compiler-implementation](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/). Sajtmaskin använder TypeScripts program- och AST-API, och aktuell ESLint-kedjas TypeScript-peer stöder inte 7. CLI-byte och programmatisk compiler måste hanteras tillsammans. |
| `@tanstack/react-table` 8 → 9 | [Version 9 ändrar React- och state-API](https://tanstack.com/table/latest/docs/framework/react/guide/migrating). Migrera datatabellens faktiska komponenter och funktionstester. |
| `react-day-picker` 9 → 10 | Kontrollera den vendorerade kalenderns komponentplatser, klassnamn och borttagna deprecated props. |
| `framer-motion` 12 → 15 | Verifiera befintliga motion-komponenter, SVG-animationer och lazy-loading mot migrationsanvisningarna. |
| `eslint` 9 → 10 | Next-konfigurationens React-/JSX-plugin-peers måste stödja den nya majorn innan lintmotorn byts. |

### Arbetsgång

En gång i månaden (eller vid behov), kör en riktad uppgraderingsomgång:

1. Inventera:
   ```bash
   npm outdated
   npm audit
   ```
2. Välj **en domän åt gången** — blanda inte domäner i samma PR:
   - **AI SDK** — `ai`, `@ai-sdk/*`, `openai`
   - **Next/React** — `next`, `react`, `react-dom`
   - **TS/ESLint** — `typescript`, `eslint`, `@eslint/*`, `@types/node`
   - **Styling** — `tailwindcss`, `@tailwindcss/*`
   - **Billing** — `stripe`
   - **Charts** — `recharts`
3. Egen branch + egen PR per domän. Läs relevant migration guide / changelog.
4. Kör planen och de lokala kontroller som träffad domän kräver; kör inte hela
   `test:ci` eller `build` lokalt slentrianmässigt:
   ```bash
   npm run verify:pr -- --plan
   npm run typecheck
   # välj relevanta validators ur planen, exempelvis:
   npm run scaffolds:validate
   npm run dossiers:validate-all
   ```
5. Sätt etiketten `ci-tung`. Före merge ska den tunga GitHub-profilen för
   aktuell head-SHA vara grön, inklusive `test:ci` i `quality` och det separata
   `build`-jobbet, följt av review. Aldrig major i samma PR som config-/annan städning.

## Auto-merge-kontrakt

[`dependabot-automerge.yml`](../.github/workflows/dependabot-automerge.yml) kör
endast betrodd default-branch-kod via `workflow_run` efter CI och mänskligt
utlösta `pull_request_target`-events. PR-head checkas
aldrig ut med skrivtoken eller produktionshemligheter. Controllern aktiverar
bara GitHubs native auto-merge när allt nedan är bevisat:

- basen är `preview`, avsändaren är Dependabot och uppdateringen är en patch;
- alla uppdaterade direkta npm-beroenden finns i den uttryckliga allowlisten;
- bara `package.json` och `package-lock.json` har ändrats;
- manifestet ändrar endast tillåtna patchversioner;
- varje ändrat lockpaket är också allowlistat och en faktisk patchökning;
  ändringen ligger i de tillåtna paketens beroendeträd, kommer från npm-
  registret och introducerar ingen install-script-markering. Tillagda eller
  borttagna lockpaket går till manuell review.

När controllern armerar auto-merge sätter den också commit-statusen
`buggranskning` till `success` med beskrivningen `dependabot patch – auto`
([buggranskning](buggranskning.md)); innehållsvalideringen ovan är granskningen.
Vid osäkerhet, draft, major/minor, core-/baselinepaket, scriptändring eller
blandad koddiff stängs eventuell auto-merge av. GitHub
väntar sedan på required checks för aktuell head. Mergepushen startar samma
`push`-CI och deployment som en manuell GitHub-merge. Själva mergebegäran
använder `DEPENDABOT_AUTOMERGE_TOKEN` (fine-grained PAT eller GitHub App-token),
inte workflowets `GITHUB_TOKEN`, eftersom GitHub annars undertrycker följande
Actions-event. Tokenvärdet lagras endast i Actions secrets. `workflow_run`
kan läsa den efter Dependabots PR-CI, även när ursprunglig PR-körning saknar
secrets. Vid start av ny CI stängs en äldre mergebegäran av före validering;
aktivering sker efter godkänd CI och en ny läsning av aktuell head/base.
Alla controller-events köas med `queue: max` så en väntande avväpning inte
ersätts av ett senare event. Dependabot använder native merge-commit, eftersom
en squash med Dependabot som författare kan begränsa följande push-CI:s secrets
och token.
Saknad secret är fail-closed och controllern gör inga skrivningar.
