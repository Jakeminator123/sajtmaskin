# Glossary — Sajtmaskin

Slå upp produktord i **Kärntermer**, adresser i **Publicering och URL-nivåer** och äldre namn i **Namnskuggor och legacy**. Kod, manifest och policy beskriver beteendet.

## Kärntermer

| Term | Betydelse |
|---|---|
| own-engine | Sajtmaskins kodgenerator i buildern. |
| Init | Första genereringen i en chatt. Här väljs projektets grund. |
| Byggval | Reglage för init. Användarens låsta val har företräde framför tolkningen av prompten. |
| Företagsuppgifter | Projektets öppettider och kontaktuppgifter i `project_data.meta.business`. Kunden fyller i dem i wizardens första steg eller i projektportalen. De ger Deep Briefs bekräftade uppgifter, promptens `Business Facts` och den publicerade sajtens `lib/business-facts.ts`. Wizardens övriga svar finns i `company_profiles`. |
| Follow-up | Ändring av en befintlig version. Projektets grund följer med tills användaren ändrar den. |
| Briefing | Produktlagret som tar fram underlaget för kodgeneratorn. |
| Deep Brief | Briefingens modellsteg som strukturerar fritext inför Orkestrering. |
| Snapshot-Brief | Underlag från föregående orkestrering, återanvänt utan modellanrop vid vanlig Follow-up. |
| Orkestrering | Deterministiskt val av Scaffold, rutter, kontrakt och BuildSpec. |
| Scaffold | Registrerad startpunkt med manifest och grundfiler. |
| Scaffold Variant | Uttryck inom en Scaffold, med typsnitt, färgtokens, motiv, promptstöd och `sourceTemplateIds`. |
| Variant-Lock | Återanvänder sparad Scaffold och variant vid Follow-up. |
| `sourceTemplateIds` | Variantens ordnade lista över tillåtna v0-Blob-id:n. |
| Variant-template inspiration | Visuell referens för en Scaffold Variant, med stillbild och SHA-validerade utdrag. |
| Build profile | Produktprofil som anger förvald byggmodell. Profiler och modeller finns i modellmanifestet. |
| `phaseRouting` | Modellrutt per runtimefas i `config/ai_models/manifest.json`. |
| Prompt-assist | **Förbättra texten** bredvid **Plan** skriver om utkastet i chattfältet före sändning. |
| Klargörande frågor | Frågekort som väntar på användarens svar (`tool:awaiting-input`) för till exempel integrationsbygge eller kontraktsval. Klassificering av Follow-up styr inget eget frågekort. |
| Turn-sammanfattning | SSE-händelsen `turn-summary` avslutar svaret med byggda, ändrade eller utelämnade delar och automatiska rättningar. Sammanfattningen skapas i kod. |
| Capability | Förmåga som styr urvalet, exempelvis `auth`, `payments` eller `site-search`. |
| Capability source | Init och Follow-up för samman breda behov och namngivna dossierförmågor i `requestedDossierCapabilities`. |
| Dossier | Återanvändbar implementation av en Capability. Manifest och instruktioner kan kompletteras med filer, beroenden, miljökrav och exporter. Heter **Byggblock** i UI. |
| Kopplad / Fristående dossier | **Kopplad** deklarerar en extern tjänst eller runtimekoppling. **Fristående** saknar sådan koppling. |
| Dossier-grupp | Kategori som grupperar Byggblock i UI. |
| Kräver integrationsbygge (dossier) | Anger om Byggblocket behöver steget **Bygg integrationer**. Bedöms separat från providerkopplingen. |
| Version-presence | Versionens `files_json` innehåller dossierns serverfiler och minst en särskiljande fil. |
| F3 capability-scope | Integrationsbygget tar med behov i aktuellt meddelande, tidigare godkända förmågor (`f3ApprovedCapabilities`) och förmågor med filbevis. |
| Parkerad dossier-identitet | Designläget sparar behovet i `mutedCapabilities` och exakt dossier i `mutedDossierIds` inför integrationsbygget. |
| Capability removal | Användarens uttryckliga begäran i en Follow-up att ta bort ett Byggblock eller en integration. |
| F3 build plan | `Tier3BuildSpec` beskriver vad integrationsbygget ska generera. |
| Utan nyckel (dossier) | `demoDescription` beskriver en kopplad dossiers beteende utan nycklar. Fältet är informationstext. |
| Template (v0-mall) | Färdigt helprojekt i galleriet `/templates` och builderns flik **Mallar**. |
| Showcase-exempel | Rekonstruktioner (`noindex`) och egna liveprojekt på `/exempel`. Liveadresserna ägs av `src/lib/exempel/showcase-sites.ts`. |
| <a name="importerat-repo-läge"></a>Importerat repo-läge | Komplett Template-, ZIP- eller GitHub-import där projektets egna filer utgör grunden. Importen saknar Scaffold. |
| Variant-template-addendum | SHA-bunden cache av utdrag ur en v0-mall i variantens kandidatlista. |
| Källpaket | Valbara ingredienser för kodgeneratorn, såsom variantreferens, UI Recipes, dossiers och media. |
| Template-referens | Upstream-repo för dossier-kuration under `_template_refs/dossier-references/` utanför checkouten. |
| BuildSpec | Generationens policy för omfattning, kvalitet, preview, verifiering och budget. |
| Dynamic Context | Del av systemprompten som byggs för den aktuella förfrågan. |
| Core Rules | Statiska produktregler i `config/prompt-core/`. |
| System Prompt | Core Rules tillsammans med Dynamic Context. |
| Designläge / designversion | Byggläget **Design**, med renderbar preview som mål. Äldre namn är F2. |
| Integrationsbygge / integrationsversion | Byggläget **Integrationer**, med fungerande integration, bygge och publicerbarhet som mål. Äldre namn är F3. |
| `setupUrl` / `sourceRepoUrl` | `envVars[].setupUrl` leder till tjänsten där användaren hämtar ett värde. `sourceRepoUrl` anger dossierimplementationens ursprung. |
| Dossier-verifiering | Vid `verificationStatus: "unverified"` anger `lastVerified` källans eller importens datum. `accepted` kräver en bevispost i `data/dossiers/_evidence/<id>.json` vars innehållshash stämmer med dossiern; ändras koden efter provet räknas den som ändrad efter verifiering. |
| dossierEnvScope | Avgränsar exempelvärden och pipeline-skapad `.env.local` till de valda dossierernas miljönycklar. |
| pipeline-authored `.env.local` | Placeholderfil som scaffold-merge kan lägga i ett genererat projekt. Känns igen på `PIPELINE_ENV_LOCAL_MARKER`. |
| buildBlockingKeys | Dossiernycklar med `enforcement: "build"` som saknar godtagbart värde och därmed blockerar integrationspublicering. |
| Preview / VM / preview_host | Körmiljön där användarsajtens version förhandsvisas. |
| Preview-yta / PreviewPanel | Builderns högra panel som visar användarsajten i en iframe. |
| preview-gren | Git-grenen `preview` för staging av själva Sajtmaskin på `preview.sajtmaskin.se`. Produktens produktionsgren är `master`. |
| Preview-förvärmning | Valbar optimering som väcker preview-hosten och överlappar installation med chattens första generering. |
| Normalize | Mekanisk kodstädning, URL-expansion och importreparation före eventuell LLM-reparation. |
| RepairGate | Modellsteget som reparerar kvarstående fel efter Normalize och statiska kontroller i Finalize. |
| Verifier | Produktmodell som granskar den genererade koden. |
| RenderGate | Designlägets kontroll av att preview startar och renderar. Typfel är rådgivande utom vid risk för renderingsfel. |
| ReleaseGate | Integrationsbyggets kontroll av integrationer, bygge och publicerbarhet. |
| Advisory | Synlig varning där preview eller promovering kan fortsätta. |
| Blocker | Fel som stoppar preview, promovering eller integrationsrelease. |
| CapabilitySmoke | Riktad kontroll i renderad sajt, till exempel av navigering, formulär eller runtimefel. |
| Defektsignatur | Felklassens stabila nyckel i `engine_version_error_logs` under `meta.defect.{kind,signature}`. |
| Safe/risky autofix | `safe` är en avgränsad hygienfix. `risky` ändrar struktur, flera filer eller beroenden, eller använder en modell, och kräver fortsatt verifiering. |
| Finalize | Gör genererad kod körbar, verifierbar och klar att spara. |
| Preflight | Teknisk kontroll före preview, lagring eller promovering. |
| EngineEvent | Oföränderlig händelse i versionens livscykel. |
| VersionStatus | Status för UI och API härledd ur EngineEvents och slutläge i databasen. |
| Superseded ("Ersatt") | Neutral slutstatus när en nyare version tog över under verifieringen. |
| Fast Edit Lane | Deterministisk filändring utan modellanrop, sparad som en minor-version. |
| Minor-version | Snabbändring inom en major-version, till exempel `v3.1`. |
| Alina (sajtagenten) / OpenClaw | Alina är Sajtmaskins assistent på OpenClaw. Hon delar chatt med byggmotorn i buildern och visas annars i en bubbla. `/api/alina/config` avgör om besökaren kan aktivera talserverns scen. Gatewayen behåller sina `sajtagenten`-id:n. Vad hon får göra och besluten bakom: [Alinas register](../generated/alina.generated.md). |
| Gemensam chatt (builder) | Byggmotorn och Alina delar inmatning och tidslinje. `composer-route.ts` väljer mottagare, `agent_messages` lagrar agenthistoriken och `start_build` startar bygget. |
| Skiss / `LibrarySketch` | Den redigerbara planen för sidor, sektioner, byggblock, stil och effekter före första bygget. Alina läser planen tillsammans med företagsuppgifter, krav och Byggval. I projektet ligger den i `basis.sketch`. Kund och admin delar skissformat och redigering. |
| Mejllänkens förlaga / `kostnadsfri_draft` / `quickDemo` | Kampanjens HTML visar skissens ursprungliga utseende. Kundens val i kuben blir samma skiss i förhandsvisningen, projektunderlaget och det kostnadsfria första bygget via `mail-sketch.ts`. HTML sparas i `extra_data.quickDemo` och som version 1 i kampanjchatten. Första bygget skapas från grunden i den chatten. «Utkast» på startsidan är det riktiga bygget, och kundens oskickade chattext heter «din text». |
| Extra befogenheter (OpenClaw) | UI-opt-in ovanpå `OC_EDIT`: sköldknapp + `armed_autonomy` («Agerar direkt») / `quick_edit` / `live_review`; ny builderchatt får alla tre. |
| Armerad autonomi | Alina får göra en serie Follow-ups efter uttrycklig armering. Övriga åtgärder följer det ordinarie handlingsmedgivandet. |
| Snabbändring (OpenClaw) | Befogenhet: `apply_quick_edit` med exakta filoperationer via Fast Edit Lane till en minor-version, direkt eller efter godkännande. |
| False-green | Grön status trots ett blockerande fel eller försämrad funktion. |
| Innehållsrevision (`files_revision`) | Databasens `md5(files_json)` för aktuell version. `versionId` identifierar raden och `filesRevision` innehållet. |
| Error-log RAG | TF-IDF-sökning i historiska fel och rättningar. |
| Internt `@sajtmaskin`-register | Sajtmaskins kuraterade, självbärande register för shadcn-kompatibla block. |
| Registry Discovery | Söker i officiella och externa shadcn-register via HTTP. |
| Komponentförslag | `propose_components` eller **Föreslå** visar 1–4 verkliga registerblock. Alina söker först med `search_components` och ser träffarna. Kunden kan anpassa, välja plats eller peka på sajten; bara kundens val skapar byggordern. |
| Påslaget register | Ett register i `config/community-registries.json` med ytan `propose`, plus det officiella `@shadcn`. Bara dem kan Alina söka block i och föra vidare till bygget. |
| Registerkatalogen | shadcn:s lista över andras register (`registries.json`, cirka 650). Alina söker i den med `search_registries`. Katalogen ger namn och beskrivning, ingen kod. |
| Scout (agentroll) | `/scout` läser och föreslår ändringar. |
| Builder (agentroll) | `/builder` skriver kod och lämnar PR. |
| Steward (agentroll) | `/steward` landar färdiga PR:er och städar med `tidy`. |

## Auktoritetsordning

Högst först: användarkrav och låsta Byggval → Scaffold, befintliga filer, rutter, kontrakt och skyddade sökvägar → Briefing → Scaffold Variant och övriga Källpaket → Core Rules-defaults → modellens kompletteringar.

## Byggläge och blockstatus

**Design** och **Integrationer** beskriver sajtversionen. **Demo** och **Live** beskriver ett Byggblock. Kriterier och kodägare finns i [dossiersystemet](../contracts/dossier-system.md#byggläge-och-blockstatus).

## Publicering och URL-nivåer

| Term | Betydelse |
|---|---|
| `previewUrl` | Nivå 1. Länk till användarsajtens VM under byggandet. |
| `preview.sajtmaskin.se` | Stabil adress till Sajtmaskins egen staging från `preview`-grenen. |
| Vercel deploy-preview | Tillfällig `*.vercel.app`-deploy av en PR eller en annan gren utan fast domän. |
| `liveUrl` | Nivå 2. Den publicerade användarsajtens aktuella adress. |
| `customDomain` | Nivå 3. Kunddomän på samma hostingprojekt. Blir `liveUrl` när DNS och TLS är verifierade. |
| `providerUrl` | Hostingens tekniska adress för status, felsökning och återställning. |
| Publicera | Driftsätt aktuell version och skapa eller uppdatera `liveUrl`. |
| Domänkoppling | Koppla och verifiera kundens domän mot hostingprojektet. |
| GitHubExport | Valfri export av versionens filer till användarens eller organisationens GitHub-repo. |
| SEO (release) | **Optimera för Google** aktiverar SEO-granskning och deterministiska tillägg vid publicering. |

## Byggval: reglage → signal → mottagare

`PreviewPanelInitControls` och requestens metadata visar hur reglagen når kodgeneratorn.

### Färg och theme tokens (1:1 kod ↔ svenska)

Buildern visar UI-etiketterna. `src/lib/builder/theme-presets.ts` och variantens `themeTokens` äger paletter, kodfält och sparade id:n.

**Look** är ett sparat `look-*`-val i **Sidans utseende**. Det anger palett, typsnittspar, radie och täthet enligt Sajtmaskins tolkning av en shadcn-stil. `src/lib/builder/design-looks.ts` äger valen. Look och färgkluster delar fältet `designTheme`.

## Aktuella runtime-kataloger — läs genererat

Se [scaffolds](../generated/scaffolds.generated.md), [varianter](../generated/variants.generated.md), [modellprofiler](../generated/models.generated.md), [dossiers](../generated/dossiers.generated.md) och [capabilities](../generated/capabilities.generated.md). Dossierrelationerna visas i Backoffice **Systemkarta**.

## Namnskuggor och legacy

| Äldre eller flertydigt ord | Avsett begrepp |
|---|---|
| generatorn / v0-motorn | own-engine |
| brief / AI-brief / strukturerad brief | Briefing är lagret. Deep Brief anropar en modell. Snapshot-Brief återanvänder underlaget. |
| Ändringsbrief / saknad brief / ingen brief | Vanlig Follow-up får Snapshot-Brief. Vid uttrycklig redesign eller ändrat designval kan `delta-brief-phase.ts` ta fram ett nytt underlag. |
| `StructuredBrief` | Deep Brief. Kodschemat heter `siteBriefSchema`. |
| scaffold family | Scaffold Variant |
| kategori / grupp (för dossiers) | Dossier-grupp i UI. Capability styr urvalet. |
| mock / mockup / fallback / demoläge | Utan nyckel beskriver beteendet. Demo anger Byggblockets status. |
| hård / mjuk dossier | Kopplad / Fristående. I UI heter en dossier **Byggblock**. |
| dashboard (admin) | Backoffice i `backoffice/` och `sajtmaskin_backoffice.py`. |
| context / prompt-static | Dynamic Context / Core Rules |
| contracts | Contract Plan eller Orchestration Contract, beroende på kodägare. |
| quality gate / `serverVerify` | RenderGate för Design (`designPreview`), ReleaseGate för Integrationer (`integrationsBuild`). |
| autofix / mekanisk autofix | Normalize |
| LLM-fix / syntax-fixer / verifier-fixer | RepairGate |
| warning / soft fail / degraded | Advisory |
| blocking / hard fail | Blocker |
| product postcheck | CapabilitySmoke |
| preview / sandbox / iframe | Git-staging = preview-gren. Builderns iframe = Preview-yta. Användarsajtens VM = preview_host. Tillfällig PR-deploy = Vercel deploy-preview. |
| `demoUrl` / Vercel Sandbox (own-engine) | previewUrl för adressen, preview_host för körmiljön. |
| mall / template / template-library | Template (v0-mall) för helprojekt, Scaffold för startpunkt, Dossier för byggblock, Template-referens för kurationskällan. |
| kundcase / showcase (om `/exempel`) | Showcase-exempel. Galleriet innehåller Template (v0-mall). |
| shadcn | shadcn primitive för grundkomponenten, UI Recipe för ett recept. |
| 3D/game | `visual-3d`, `physics-3d` eller `interactive-game`. |
| publicerad | Användarsajten har en `liveUrl`. |
| Vercel i användartext | Skriv **publicera**, **hosting** eller **domän** om kundens åtgärd. |
| AI Gateway | Direkt provider eller modellregister, beroende på sammanhang. |
| F2 / F3 / `fidelity2/3` / tier 2 / tier 3 | Design / Integrationer (`stage`). `preview/tier2-config.ts` avser VM-preview. |
| `command-search` | `command-palette` |
| `supabase-auth` som capability | `auth` är förmågan. `supabase-auth` är en dossier. |
| Spec-first-kedjan / orkestrator / orkestreringsagent | Deep Brief ger underlaget till Orkestrering. |
| Directive Cascade | Core Rules, Dynamic Context och signalernas ägare. |
| Assist Model / assist-modell / `promptAssistModel` / `SAJTMASKIN_ASSIST_MODEL` | Deep Brief använder `briefing.defaults.assist`. **Prompt-assist** är knappen som förbättrar utkastet. |
| Polish / Skriv om / prompt rewrite | Äldre, borttagen väg. Nuvarande utkast redigeras med Prompt-assist. |
| `deploy-assistant` | Fas i modellmanifestet. En manifestpost visar konfiguration, en anropare visar körning. |
| `Scaffold: Av` / scaffold off / syntetisk scaffold | Webb- och app-init använder den registrerade `projekt-bas-app`. Kompletta importer har eget repo-läge. |
| addendum / variant template / template snapshot | Källpaket är samlingen. `sourceTemplateIds` väljer kandidater, Variant-template-addendum lagrar utdrag och Variant-template inspiration använder referensen. |
| fast (byggprofil) | `premium` är nuvarande profil för det sparade aliaset `fast`. |
| `hasRealBuildIntegrations` | Kostnadssignal för LLM-vägen vid integrationsbygge, exempelvis när en planerad dossier saknas i versionen. |
| `previewPending` | Aktuell previewstatus hämtas från `/preview-status`. |
| `canPin` | Äldre v0-fält. Own-engine anger `false` och svarar 409 på pin-försök. |
| `self-contained` / `instruction-selected` | **Ingår direkt** anger att separat integrationsbygge kan utelämnas. |
| `built-live` | **Live** anger uppfyllda krav i projekt och kod. Verifierat anrop till en extern provider kräver eget bevis. |
| `filesRevision` som versions-id | Innehållsrevision. `versionId` identifierar databasraden. |
| Stewart / Herde / mergare / merge-agent | Steward (agentroll) |
| Explore-agent | Scout (agentroll) |
| Builder-agent / författare (PR-agent) | Builder (agentroll). Produktens builder är användargränssnittet. |

## Agent- och modellplan

Cursor och Codex arbetar i repot med dess regler. Sajtmaskins produktmodeller routas enligt `config/ai_models/manifest.json`. GitHub/Vercel-botar rapporterar review och deploy. En extern chatt ser den kontext användaren skickar dit.

## Förvaltning av ordlistan

Uppdatera betydelsen här och beteendet hos kodägaren. `config/naming-dictionary.json` äger maskinmatchningen. Verifiera med `npm run check:terms:contract` och `npm run check:agent-context`.
