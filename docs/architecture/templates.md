# Templates (v0-mallar) — canonical flow

Samma Template kan vara ett helt startprojekt i galleriet eller en designreferens i ett fritextbygge. Användarens ingång avgör vilket material byggaren får.

| Ingång | Vad händer? |
| --- | --- |
| **Templates → Redigera** | Galleriet skickar ett `templateId`. Byggaren importerar projektfilerna från mallens ZIP och använder dess `package.json`. [Importrouten](../../src/app/api/template/route.ts) |
| **Fritext i byggaren** | Byggmotorn väljer scaffold och variant. Den kan lägga till en stillbild och avgränsade kodutdrag från en inspirationsmall. Modellen skriver sajtens egna filer. [Urvalet i byggmotorn](../../src/lib/gen/orchestrate/finalize-prompts.ts) |
| **Byggknappen på en branschsida** | Exempelvis `/hemsida-restaurang` visar ett restaurangupplägg. Knappen leder till `/builder?new=1`, en ny byggchatt utan förvalt mall-ID. [Branschsidans knapp](../../src/lib/seo-landing-pages/industry-landing.tsx) · [Knappens destination](../../src/lib/seo-landing-pages/registry.ts) |
| **Snabbförslaget i ett kostnadsfrimejl** | Företaget får ett förberett förslag utan att en modell anropas: en av tre fotomallar (café, barberare, vildmarkshotell) när undertypen är styrkt, annars ett av tretton branschteman som fylls med inbjudans egna uppgifter. Utan igenkänd bransch får företaget i mejlvägen ett neutralt tema med samma uppgifter (efter koden i den klassiska inbjudan gäller guiden); ett lagerbolag får inget förslag. Varje tema är en egen fil i [temaregistret](../../src/lib/kostnadsfri/quick-themes/registry.ts). Mottagaren öppnar förslaget och kan sedan välja att fortsätta i byggaren. [Snabbspårets mallval](../../src/lib/kostnadsfri/quick-site.ts) · [Branschteman](../../src/lib/kostnadsfri/quick-site-themes.ts) · [Mejlflödet](../contracts/kostnadsfri-mail-register.md) |

User-synlig copy säger **Template/Templates** sedan 2026-08-18 (tidigare "Mall/Mallar" — kodidentifierare, kataloggenererade kategorititlar och scripts behåller legacy-namnen per terminologiregeln).

## 1. Två dataset, länkade via `id`

| Dataset         | Fil (incheckad)                                                 | Roll                                                                           |
| --------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Galleri/katalog | `src/lib/templates/templates.json` + `template-categories.json` | Vad som **visas/klickas** på `/templates` och `/category/[type]`               |
| Körbart arkiv   | `src/lib/templates/template-blob-manifest.json`                 | Vilken **ZIP** som hämtas vid klick (id → `archiveUrl` + SHA-256 + previewFit) |

Båda länkas via mall-`id`. Alla tre filerna **genereras** — se §5. Klientkoden läser lib-modulerna direkt (`template-data.ts` → `template-catalog.ts` → `client.ts`); det finns ingen runtime-DB för mallkatalogen.

## 2. Klick-till-preview-vägen

```text
/templates → /category/[type] → klick "Redigera"
  → skapar projekt, navigerar /builder?templateId=<id>&buildIntent=template
  → useBuilderEffects auto-POSTar POST /api/template  ({ templateId, quality })
  → getLocalV0TemplateSourceById(id)      # lokal disk-override → annars Blob
  → loadLocalV0TemplateFiles(id)          # ZIP → CodeFile[] (verbatim + Normalize, se §4b)
  → createDraftVersion(..., editKind: "imported_repo")
  → startPreviewSession(files, { skipRepair: true, skipProjectScaffold: true })
  → preview-host (Fly VM): skriv filer → npm/pnpm/yarn install → npm run dev
  → server-resume (kräver separat schemaläggning, se §4c): RenderGate verbatim
    → basversionen settlar Verifierad / Verifierad-med-varningar / failed (se §4c)
```

Ägare: `src/app/api/template/route.ts`, `src/app/builder/useBuilderEffects.ts`, `src/lib/templates/local-v0-template-source.ts`, `src/lib/gen/preview/preview-session.ts`.

## 3. Källordning (lokal override → Blob)

`getLocalV0TemplateSourceById` (`local-v0-template-source.ts`):

1. **Lokal disk** — `templates_v0/out/downloaded.jsonl` → arkiv på disk. `templates_v0/` är **gitignored** → finns aldrig i prod. Endast en dev-override.
2. **Blob** — `template-blob-manifest.json` → `archiveUrl` (publik Vercel Blob).

**I prod gäller därför alltid Blob.** Saknas både lokal disk och Blob-rad → `POST /api/template` svarar `409 local_template_source_missing`.

## 4. Verbatim-import vs fritext (den viktiga skillnaden)

| Aspekt                | Template (denna väg)                              | Fritext / scaffold                    |
| --------------------- | ------------------------------------------------- | ------------------------------------- |
| Innehåll              | Färdig ZIP från Blob                              | `own-engine` genererar filer          |
| package.json          | Mallens **egna** versioner                        | Gemensamma grundpaket, kompletterade utifrån sajtens importer och valda dossiers. [Export](../../src/lib/gen/export/project-scaffold.ts) · [Paketval](../../src/lib/gen/autofix/dep-completer.ts) |
| LLM vid init          | Nej                                               | Ja                                    |
| Repair/scaffold-merge | Hoppas över (`skipRepair`, `skipProjectScaffold`) | Körs (`buildCompleteProject`)         |
| Provenance            | `editKind: "imported_repo"`                       | normal                                |
| Init-verifiering      | Server-resume **import lane** (§4c)               | Serverns efterkontroll → RenderGate  |

**Vid follow-up-redigering** av en importerad mall gäller **imported repo mode** (detekteras via `edit_kind="imported_repo"` i chattens versionshistorik, `chatHasImportedRepoVersion`):

- **Orchestration:** ingen scaffold matchas eller pinnas (`scaffoldMode: "off"`, persisted/contract-scaffoldId neutraliseras), och systemprompten renderar blocket `## Imported Template Project (verbatim repo)` som instruerar LLM:en att respektera repots struktur, versioner och `package.json`.
- **Delta-brief (`clear-redesign`):** briefen genereras fortfarande (uttrycklig ombyggnadssignal), men scaffold-/variant-pre-matchen hoppas över (2026-08-18) — utan fixen seedade keyword-`matchScaffold` briefen med en Sajtmaskin-scaffolds varianthintar, fel stack för det importerade repot (`delta-brief-phase.ts`).
- **Importerad projektkontext:** före första preview sparas ett versionsbundet importunderlag. Vid follow-up härleds aktuell struktur från den valda föregående versionens filer och är alltid auktoritativ; underlaget får aldrig återställa senare ändringar. Se [Importerat repo-läge](glossary.md#importerat-repo-läge).
- **Finalize:** `buildCompleteProject` + den mekaniska fixer-passen **hoppas över** — inga scaffold-filer injiceras, inga baseline-force-pins (`next`/`react`/`react-dom`/`lucide-react`), mallens lockfil förblir konsistent med dess `package.json`. Merged-syntax, degeneracy och home-route-gaten (render-safety) körs fortfarande; project-sanity-fel nedgraderas till varningar. Efterkontrollen är serverägd och behåller importens verbatim-kontrakt; det finns ingen separat klientbaslinje.
- **Dependency completion (undantag från verbatim, 2026-07-31):** `completeProjectDependencies` (`dep-completer.ts`) skannar hela projektets imports och pinnar saknade **kända** paket in i mallens egna `package.json` (aldrig ändrade versioner, aldrig okända paket). Bakgrund: en follow-up som introducerar en ny import (t.ex. `@clerk/nextjs`) utan att emittera `package.json` lämnade manifestet orört → preview-hostens dependency-fingerprint (package.json + lockfiler) oförändrat → install skippades → runtime-500 (prod chat `0d52e5c9`). Lockfilen blir då out-of-sync med manifestet, vilket preview-hostens `--no-frozen-lockfile`-fallback hanterar.
- **Export/nedladdning/verify/repair/quality-gate:** `buildExportableProject(..., { verbatimRepo: true })` — samma verbatim-filer överallt, så RenderGate testar exakt det projekt preview-VM:en kör.

(Före 2026-07-23 mergades follow-ups mot scaffold-baselinen med force-pins, vilket kunde bryta mallar på äldre Next/React-majors och ogiltigförklara deras lockfil — se BUG-SWARM-BACKLOG M#tmpl1.)

### 4b. Normalize vid import (enda undantaget från verbatim)

`normalizeImportedRepoFiles` (`src/lib/templates/normalize-imported-package-json.ts`) körs på både template-importen (`loadLocalV0TemplateFiles`) och ZIP/GitHub-importen (`/api/engine/chats/init`) och gör **två** deterministiska repairs på rot-`package.json`:

- **`packageManager`-strip (pnpm < 11):** ett `packageManager: "pnpm@10.x"`-pin tas bort. Corepack väljer pnpm-version från fältet, och pnpm 10 och äldre ignorerar preview-hostens build-script-approval (`PNPM_CONFIG_DANGEROUSLY_ALLOW_ALL_BUILDS`) → mallen crash-loopar med `ERR_PNPM_IGNORED_BUILDS`. Utan pin faller corepack till VM-default (pnpm 11) som honorerar flaggan. pnpm 11+/yarn/npm-pins lämnas orörda. Körs oavsett lockfil.
- **Motion lockstep-skew:** om `framer-motion` är exakt-pinnad `< 12.41.0` **utan** lockfil och utan egen `motion-dom`-deklaration injiceras `"overrides": { "motion-dom": "12.40.0" }`. Bakgrund: motion-paketen publiceras i lockstep; `motion-dom@12.41.0` tog bort interna `activeAnimations` som äldre `framer-motion` fortfarande importerar, så en färsk `npm install` ger `Export activeAnimations doesn't exist in target module` och previewn dör på boot (upstream: motiondivision/motion#3744, resend/react-email#3599). Mallar **med** lockfil lämnas orörda av denna repair (transitiva deps frysta; `npm ci` skulle avvisa en override som lockfilen inte speglar).

Allt annat innehåll är fortfarande verbatim.

### 4c. Import-verifiering (basversionens livscykel)

Före 2026-08-18 hade den importerade basversionen **ingen** verifieringslivscykel:
`POST /api/template` (och ZIP/GitHub-`/init`) skapade draft/pending-raden, bootade
previewn och stannade där — och browser-resume-lanen exkluderade `imported_repo`
uttryckligen, så raden visade "Ej verifierad" för alltid.

Nu äger **serverns importlane** i
[runVersionPostchecks](../../src/lib/gen/verify/server-verify/verify-run.ts)
basversionens verifiering:

- Kandidaten måste vara chattens verkliga senaste version och klara den
  befintliga minåldern, återstartsbudgeten och lease-kontrollen. Urval och
  bestående budget ägs av [versions.ts](../../src/lib/db/chat-repository/versions.ts)
  respektive [server-repair-budget.ts](../../src/lib/db/services/server-repair-budget.ts),
  inte av en timer i browsern.
- Kedja: previewpersistens → bekräftad versions-/revisionsbunden runtime →
  produktkontroll → RenderGate under samma versionslås. `starting` är väntan,
  inte ett produktfel. **Ingen** bildmutation eller automatisk LiveReview;
  importen är ett verbatim-kontrakt.
- Gaten kör verbatim-exporten (§4) och F2:s typecheck-lane. Utfall:
  ren typecheck → promotad ("Verifierad"); advisory-säkra typfel → promotad
  med varningar; render-risk-koder/installfel → `failed` med diagnostik.
- `quick_edit`/`restore`-rader är fortsatt exkluderade (avsiktliga utkast).

Den autentiserade [resume-routen](../../src/app/api/engine/postchecks/route.ts)
är inte schemalagd i `vercel.json`. Periodisk importverifiering/återstart kräver
separat godkänd schemaläggning och runtimeprov före leverans; en återöppnad
builder är inte längre dess motor.

Versionshistoriken markerar raden med badgen **"Importerad"**
(`version-history-view.tsx`), och välkomstmeddelandet i chatten säger att
templaten importerades som basversion med sin egen stack.

Ett lyckat import-handoff (nytt projekt/chatt/version, URL och persistens)
är inte bevis för lyckad `npm install` eller renderad importerad sajt.
GitHub-provet täcker inte ZIP-binärer eller typsnitt. Full POST-idempotens
påstås inte här.

## 5. Hur katalogen genereras (kanonisk väg)

```bash
npm run templates:blob:upload -- --upload --write-catalog --source=../mallar
npm run templates:addenda -- --write
```

`upload-mallar-blob.mjs` läser "mallar"-intaket, laddar upp ZIP:ar **och en stillbild per mall** till Blob och (med `--write-catalog`) skriver **alla tre** filerna: `template-blob-manifest.json` + `templates.json` + `template-categories.json`. Datans egna metadata bekräftar källan (`_source: template-blob-manifest.json`, `_discoveryMode: blob-manifest`).

**Kategori härleds i prioritetsordning** (fältet `categorySource` i manifestet visar vilken som vann):

1. `v0-title` — v0:s egen primärkategori ur mallsidans `ogTitle` ("… - Components Templates - v0 by Vercel") i `out/template-metadata/<id>.json`. Auktoritativ: det är mallens egen taxonomi.
2. `source-slugs` — v0-listsidor ur `downloaded.jsonl` (`sourceSlugs`, exkl. browse-all).
3. `intake-folder` — mappnamnet i intaget (legacy-beteendet). Mappen säger bara vilken listsida skrapern råkade stå på, därför sist.

**Stillbilder:** en bild per mall (listing-bild föredras, annars första detail-skärmdump) laddas till Blob under `v0-templates/images/<id>/still.<ext>` och skrivs som `preview_still_url` + `preview_image_url` i katalogen. `/api/template-image/<id>` finns kvar enbart som lokal dev-fallback (`templates_v0/` är gitignored och når aldrig prod).

**Variant-addenda:** efter att manifestet har ändrats körs `templates:addenda -- --write`. Skriptet läser de template-id:n som faktiskt citeras av scaffold-variants, hämtar varje ZIP en gång utanför användarflödet, verifierar dess SHA-256 och skriver de redan begränsade frontendutdragen till `config/variant-template-addenda.json`. Skrivningen är atomisk och sker inte om någon hämtning eller hashkontroll misslyckas. `--refresh-generated` regenererar automatiska poster; `reviewed`-poster med oförändrad ZIP bevaras.

En `reviewed`-post skrivs aldrig över automatiskt när käll-ZIP:en ändras. Generatorn stoppar då med fel så den nya källan kan granskas; den uttryckliga flaggan `--refresh-reviewed` ersätter manuella utdrag och återställer posten till `generated`.

Uploadern exkluderar mallar som överskrider preview-host-taken från galleriet (`previewFits:false`) men behåller dem i Blob.

> **Legacy borttagen (2026-07-08):** v0-auto-fetch-vägen (`sync-v0-templates.mjs`, `refresh-local-v0-catalog.mjs`, npm-scripten `templates:sync/refresh/local:refresh`, `.github/workflows/weekly-template-sync.yml`, admin-routen `/api/admin/templates/sync` och `TEMPLATE_SYNC_*`-env) är raderad. **Blob-vägen via `upload-mallar-blob.mjs` är enda sättet att generera katalogen.** Den lokala `templates_v0/`-disken finns kvar enbart som dev-override för arkivkällan (§3) och thumbnail-fallback.
>
> **Legacy borttagen (2026-07-09):** den parallella skrivvägen `sync-blob-catalog.mjs` (`templates:blob:sync`, äldre colocated-intake i `test_förslag_templates_blob/`) är raderad tillsammans med intake-mappen. Den ersatte hela manifestet utan merge, med annat nyckelformat och färre kategorier — en skrivkörning kunde kollapsa katalogen (tappa thumbnails/kategorier). `upload-mallar-blob.mjs` är nu enda skrivvägen till alla tre katalogfilerna och Blob-katalogpaths.

## 6. Preview-host-guardrails (vad en mall måste klara)

Verifierat i `preview-host/`:

| Guardrail        | Värde                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node             | 24.x                                                                                                                                               |
| Start            | `npm run dev -- --hostname 127.0.0.1 --port N` → **kräver `dev`-script**                                                                           |
| Install          | Lockfil-drivet: `pnpm-lock.yaml`→pnpm, `yarn.lock`→yarn, `package-lock.json`→`npm ci`, annars `npm install`. Timeout 10 min.                       |
| Payload-tak      | **500 filer · 2 MiB/fil · 12 MiB totalt** (`preview-host/src/validate.js`)                                                                         |
| `next.config.*`  | Patchas med `basePath` — måste tåla det                                                                                                            |
| Paket allow/deny | Finns inte — mallens `package.json` körs som den är                                                                                                |
| Env              | `.env.local` byggs om i lager (harmless + tier3-stub i F2 → project-preview → user → mallens egen). Nycklar utanför det setet är `undefined` i F2. |

## 7. Exkludering (att gömma en mall)

Två mekanismer, båda **utan** att radera Blob:

1. **Storlek** — uploadern sätter `previewFits:false` och utelämnar mallen ur galleriet.
2. **Manuellt** — `EXCLUDED_TEMPLATE_IDS` i `src/lib/templates/template-data.ts` filtreras bort vid `TEMPLATES`-bygget (överlever regenerering; reversibelt genom att ta bort id:t). Används för mallar som inte kan boota (saknar `package.json`/`dev`, ej Next, eller kraschar på okuvrad env på modultopp).

## 8. Granska mallarnas kompatibilitet

```bash
node scripts/v0-templates/audit-template-repos.mjs            # alla, från Blob (cachat)
node scripts/v0-templates/audit-template-repos.mjs --dir <mapp med zip:ar>
```

Skriptet läser bara `package.json` + struktur + `process.env`-referenser ur varje ZIP och aggregerar (dumpar aldrig repo-innehåll). Full per-mall-data skrivs till `--out` (default `scratch-template-audit.json`).

### Backoffice-kuratorn

Backoffice-vyn **Mallar (v0): kurera Blob-arkiv** samlar samma statiska
granskning i ett explicit urvalsflöde. Katalogen och filtren är lokala och
nätverksfria. Först när operatören har valt exakta mall-id:n och klickar
**Analysera valda** hämtas deras ZIP-filer.

Fem populationer kan väljas utan att skriva data: alla rader i Blob-manifestet,
de som ryms i preview, de som finns i den genererade gallerifilen, de som
faktiskt är synliga på sajten efter exkludering samt de som citeras av
scaffold-varianter. Analysen klassar bara struktur och metadata: beslut
(`qualified`, `review`, `rejected`), typ (`app`, `website`), paketkompatibilitet,
feature-kandidater och avgränsade implementationssökvägar.

Arkivet storleksbegränsas och verifieras mot manifestets SHA-256. ZIP-innehållet
behandlas som data; inget packas upp till ett körbart repo och ingen mallkod,
install eller dev-server exekveras. Rapporter sparas lokalt under den
gitignorerade `data/backoffice/template-curator/`-ytan och binds till det
ordnade urvalet, varje arkiv-SHA, aktuell extractor-SHA samt addendum-postens
status/innehåll. En gammal rapport visas därför inte som aktuell efter drift.

Kuratorn skriver inte `config/variant-template-addenda.json` under analysen.
Efter en bunden rapport visar UI:t det runner-ägda `templates:addenda --write
--ids=…`-kommandot och en explicit knapp som kör det. Att ersätta en
`reviewed`-post kräver fortfarande den separata, uttryckliga
`--refresh-reviewed`-flaggan (knappen skickar den inte).

## 9. Termer — Template ≠ Scaffold ≠ Dossier

**"Templates" och "v0-mallar" är samma sak** (historiskt skrapade från v0.dev, numera Blob-hostade). Fyra begrepp som inte får blandas:

| Begrepp                | Vad                                                                                                                 | Var                                         | Används av                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------- |
| **Template (v0-mall)** | Färdig sajt-ZIP; importeras **verbatim** när användaren väljer den, eller används som begränsad variant-inspiration | Vercel Blob (`template-blob-manifest.json`) | `/templates`, Mallar-tab, `POST /api/template`, own-engine init |
| **Scaffold**           | Runtime-startpunkt för fritext-generering                                                                           | `src/lib/gen/scaffolds/`                    | own-engine init                                                 |
| **Dossier**            | Capability-modul som injiceras i own-engine-prompten                                                                | `data/dossiers/{hard,soft}/`                | dossier-pipelinen (`select.ts`)                                 |
| **Template-referens**  | Klonat upstream-repo, input till dossier-kuration                                                                   | `_template_refs/dossier-references/` (utanför repot) | `dossiers:curate`                                       |

Dossiers har inga kategorier, inga thumbnails och syns aldrig i template-galleriet. Template-referenser hör till dossier-systemet trots namnet. `/api/v0/` = API-versionering, inte den externa v0-providern.

### Variant-inspiration från Blob

Vid första bygget och vid en uttrycklig omdesign kan byggaren välja högst en
helprojektsmall. Den prövar först variantens `sourceTemplateIds` mot kundens
text och brief. Ett uttryckligt mallnamn utanför varianten, eller konkreta
önskemål som dess kandidater inte täcker, kan öppna en bredare sökning efter
mallar med giltiga kodutdrag. Ett uttryckligt bortval respekteras. Utan
informativa ord väljer byggaren i första hand bland preview-kompatibla kandidater.
[Mallväljaren](../../src/lib/gen/scaffold-variants/template-inspiration.ts)

Scaffold och variant kan väljas med semantisk textmatchning. Den konkreta
inspirationsmallen rangordnas sedan med namn, ord och visuella motiv. Exempelvis
kan en svensk restaurangbeställning välja **Foodie wagon** (`GN3Z2rw5BZz`)
från `warm-local`, även om ZIP:ens storlek gör att mallen saknas i galleriet.
Stillbilden ger modellen en visuell referens. Fristående shadcn- och
communitykomponenter kommer via UI Recipes. [Variantens mall-ID:n](../../config/scaffold-variants/landing-page/warm-local.json) · [Restaurangprovet](../../src/lib/gen/scaffold-variants/template-inspiration.test.ts)

Kodunderlaget kommer i första hand från den SHA-bundna och versionsstyrda posten
i `config/variant-template-addenda.json`. Postens `structuralReferences` är
exakt de frontendutdrag som renderas i modellblocket `## Variant Template
Inspiration`; filen är därför den granskningsbara ytan för att se och redigera
vad modellen får. Högst tre utdrag och totalt 9 000 tecken accepteras.

Vid export kan projektets egna importer komplettera manifestet med paket som
har en känd eller dossierdeklarerad version. Dossierkrav kan också lägga till
paket. `leva` i startsidesutdraget från **Skal Ventures Template**
(`tnZGzubtsTc`) saknar en sådan version, och granskningsnoten avråder från att
kopiera importen. [Källutdragen](../../config/variant-template-addenda.json) · [Paketvalet](../../src/lib/gen/autofix/dep-completer.ts)

`reviewStatus` har tre lägen:

- `generated` — maskinextraherat och direkt användbart. Inte samma
  kvalitetsnivå som `reviewed`: utdraget kan vara generiskt, fel sorts fil
  (t.ex. stock `button.tsx`) eller bära mallens varumärke. Default tills någon
  granskat posten.
- `reviewed` — manuellt bedömda utdrag, ev. redigerade, bevarade av generatorn
  så länge ZIP-SHA:n är oförändrad.
- `disabled` — kuratorn har valt bort hela mallen som inspiration. Schemat
  kräver tom `structuralReferences`. Bortvalet gäller även vid bred katalogsökning.

Runtime behandlar `generated` och `reviewed` likadant som `hit` — skillnaden
är kvalitet, inte wiring.

Om posten saknas, är ogiltig eller inte matchar manifestets `archiveSha256`
skickas inga kodutdrag. Arkivet hämtas inte i användarflödet; stillbilden och
variantens kuraterade regler finns kvar. En varning loggas så tystnaden går
att räkna. ZIP-läsningen finns kvar i offline-kommandot `templates:addenda`.
Se `src/lib/gen/scaffold-variants/template-inspiration.ts` för urval och
`variant-template-addendum.ts` för validering.
