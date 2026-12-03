# Genomförande av Fables fyra granskningar

Migrations- och ändringsdokument för grenen `fable/rapporter-genomforande-2026-12-03`,
skapad från [preview på cf7206fee](https://github.com/Jakeminator123/sajtmaskin/commit/cf7206fee).
[Arbetslistan](01-fable-register-paket-och-lagen.md) beskriver målbilden och
acceptansproven. Det här dokumentet beskriver vad som faktiskt ändrades, vilka
beslut som fattades, vad den som driftar behöver göra och vad som återstår.

Allt är verifierat med typkontroll, lint och enhetstester. Inget är kört mot
riktig modell, riktig preview-VM eller riktig deploy; se [Återstår](#återstår).

## Beslut

| Fråga | Beslut |
|---|---|
| Marknadskälla | `@shadcnblocks` (Pro-nyckeln finns i alla Vercel-miljöer) är huvudkälla för marknadssektioner, `@tailark-oss` är gratisreserv och `@sajtmaskin` är den verifierade installationen. `@magicui` är borttaget: dess animerade poster är inte sektionsrecept och nådde aldrig ett nybygge. |
| Byggmodellens registeråtkomst | Urvalet förblir deterministiskt. Receptbudgeten är ett verktygsanrop med upp till två separata källäsningar, en per valt recept. |
| Sajtagentens verktyg | `propose_components` är ett åtgärdsblock, inte ett MCP-verktyg. Att visa eller avvisa ett förslag ger noll ändrade projektfiler och noll nya sajtversioner. Samtalet med åtgärdsblocket sparas i chatthistoriken; ett avgjort förslag visas som en skrivskyddad rad. |
| Verifierad installation och förlaga | Ett eget block (`@sajtmaskin`) installeras exakt och binds med signerad kvittens till chatt, version och filrevision. Övriga register är förlagor: motorn läser källan på servern och bygger om blocket med sajtens typografi och färger. Går källan inte att läsa byggs ingenting. |
| Diagramstack | Recharts, som redan ligger i paketbasen och bakom shadcn-primitiven `chart`. |
| Kundtolkning | Den grundade modelltolkningen äger bortval. En entydig ordträff i kundens egen text får lägga till en funktion som tolkningen missade. |
| Lägesord | Design och Integrationer för bygglägen. Planerad, Demo, Live och Ingår direkt för blockstatus. De sex interna utfallen finns kvar och mappas till orden i presentationen. |
| Byggnyckelgrinden | Rapportens påstående att grinden aldrig kan nås stämde inte: deployens 409 för saknad egen projektnyckel och 412 är nåbara. Bara den oanvända fasaden togs bort. |
| Paketbas | Baslinjen innehåller det varje sajt behöver. Allt annat är bundet till en funktion och kommer med en dossier. Deploy återanvänder previewens beroendemerge. |

## Ändringar per rapport

### 1. Register, sökning och recept

| Rapportens påstående | Utfall |
|---|---|
| Sökningen ger varje post registrets gemensamma sektionsnycklar, så `pricing` rankar about-block | Bekräftat och rättat. Varje post poängsätts på eget namn, titel, beskrivning och egna sektionsgrupper med svenska och engelska synonymer. Nätfritt test på den verkliga seeden. |
| Testet var falskt grönt och sökvägen var av under test | Bekräftat. Testmiljön läser committade fixturindex genom produktionsvägen. |
| Tre resolvervägar, en äldre reserv och en flagga | Bekräftat. En väg återstår: behov → en katalog (`loadRecipeCatalog`) → en rankare med tak per register. |
| Register-URL på fyra ställen, sex ställen att handkoda för ett nytt register | Bekräftat. Ett register är nu en post i `config/community-registries.json`; `src/lib/shadcn/registry-descriptors.ts` är den enda läsaren. `components.json` behåller en kopia åt shadcn-CLI:t och ett test låser dem mot varandra. |
| 61 av cirka 1 800 shadcnblocks-block användes, åtta hårdkodade i panelen | Bekräftat. Med serverns nyckel är hela det publicerade indexet valbart i resolvern, i förslagen och i Bläddra. Utan nyckel gäller bara deskriptorns `publicItems`. Seeden är lokal reserv när indexet inte går att läsa. |
| `@sajtmaskin` lästes över publik HTTP | Bekräftat. En hämtare (`readRegistryItemSource`) läser egna block i processen och övriga över HTTP. Nyckeln skickas bara till deskriptorns egna värdar. |
| Insättning hydrerade källa bara för två register | Bekräftat. Varje register med ytan `insert` hydreras. |
| Död kod, äldre cache, cron-värmning, mirror-audit, öppen `force`-parameter | Bekräftat och borttaget. `mapRegistryFilePath` används internt och finns kvar. |

### 2. Plusknappen, Sajtagenten och förslagsytan

| Rapportens påstående | Utfall |
|---|---|
| Förslagen byggde på tolkning av numrerad modelltext och en egen MCP-läsning | Bekräftat. Ersatt av åtgärdsblocket `propose_components`: agenten anger behov, sektion, sida, placering och eventuella kandidater; servern löser det till ett till fyra block (`POST /api/engine/chats/[chatId]/component-proposals`, ren läsning). |
| De utvalda korten saknade bild | Bekräftat. Egna block visas levande genom `/registry-preview/[name]` med exempelinnehåll; block utan bild får en kategoritrogen wireframe (`BlockWireframe`) i stället för en tom ruta. |
| En iframe från samma ursprung blockeras | Stämde inte: `proxy.ts` tillåter `frame-ancestors 'self'`. |
| Flera överlappande komponentlager | Bekräftat. Composer-paletten, `ADD_PANEL`-flaggan, byggarens palett, Atlas palettpanel, registerrådgivningen på regex, Beskriv-lagret, registrets MCP-par och fliken Block är borta. Kvar finns två ingångar: förslag (Sajtagenten och plusknappens flik Föreslå, samma yta och samma order) och manuell Bläddra. |
| Placeringsreserven skrev på startsidan | Rättat för förslagen: sida, sektion och placering följer med ordern, och servern kontrollerar att ordertexten är exakt den kunden godkände. |

Flödet: Sajtagenten svarar med `propose_components` → kortet i chatten hämtar
förslaget → `ComponentProposalSurface` visar stora förhandsvisningar med märkena
”Verifierad installation” och ”Förlaga som byggs om” → kunden väljer →
klienten skickar en byggorder med `registryChoice` (verifierad) eller
`registryReference` (förlaga) → motorn validerar och bygger. Regeln som avgör
om en kundtur bara får läsa (`registryAdviceKind`) finns kvar som spärr.

### 3. Paket, installation och publicering

| Rapportens påstående | Utfall |
|---|---|
| Warm-lagrets `package.json` skiljer sig från projektens | Bekräftat och värre: upptäckta importer skrev över baslinjens exakta pins, så nästan inget projekt kunde träffa. Importer skriver inte längre över pins, warm-filen genereras ur baslinjen (`npm run preview-warm:write`, `preview-warm:check`) och ett test kräver byte-likhet och samma fingeravtryck. |
| Deploy har ett eget beroendelager med cirka 29 Radix-paket | Bekräftat. `src/lib/deploy/dependency-utils.ts` är borta; deploy kör samma `completeProjectDependencies` som preview. Test för äldre importerade mallar. |
| Radix-regeln ger `^1` för alla primitiver | Bekräftat, och fel: flera primitiver ligger på 2.x och 0.x. Riktiga majors (`RADIX_PRIMITIVE_RANGES`) låses mot det installerade `radix-ui`. |
| Typkontrollen före VM undantar bara dossierpaket | Bekräftat. Allt som exporten kan pinna undantas; ett påhittat paket förblir ett fel med förklaring. |
| Förvärmningen tar inte hänsyn till valda funktioner | Bekräftat. Skelettet är baslinjen plus de valda dossierernas beroenden (flaggan är fortfarande av). |
| Gästvägen rapporterar 0 ms | Bekräftat. Installtyp, tid och `seededFrom` mäts i värd, gäst och verify och syns i `/status`. |
| Fyra capability-id:n saknas, och ordträffar kastas när modelltolkningen lyckas | Bekräftat. Listan till modellen renderas ur dossierregistret (`src/lib/builder/customer-intent-capabilities.ts`), och ordträffar i kundens egen text kompletterar tolkningen medan bortval alltid vinner. |
| Två diagramstackar | Bekräftat. `dashboard-charts` använder Recharts; VisActor är borta ur paketlistan. |

### 4. Dossierer, lägen och miljönycklar

| Rapportens påstående | Utfall |
|---|---|
| Panelen läser `class === "hard"` som ”kräver integrationsbygge” | Bekräftat och rättat: nästa steg avgörs av `requiresF3` och Design-spärren. |
| En designändring på en integrationsversion kan ta bort integrationskod | Bekräftat genom experiment (autofix strök importen av `@clerk/nextjs`). Redan byggda SDK-moduler skyddas nu i autofix och i promptkontraktet. |
| `mock`-enumen styr ingen logik | Bekräftat. Ersatt av fritextfältet `demoDescription`. |
| Designs SDK-spärr täcker inte de hårda dossierernas paket | Bekräftat. Spärren härleds ur de hårda dossierernas beroenden plus en liten restlista. |
| Byggnyckelgrinden kan aldrig nås | Delvis fel, se Beslut. |
| Döda miljönycklar | Bekräftat för tio nycklar, som är borttagna. `OC_DEBUGG` läses fortfarande och finns kvar. Elva nycklar som lästes rått är registrerade i schemat. |
| Tre fält kodar samma läge (`previewPolicy`, `strict`, `release-candidate`) | Se [Återstår](#återstår) för status. |

## Att göra vid driftsättning

| Vad | Varför |
|---|---|
| Bygg en ny gästimage för preview-värden | Warm-lagret träffar först när imagen innehåller den genererade `package.json`. |
| Räkna med en ominstallation per befintligt projekt | Baslinjemergen ger andra `package.json`-bytes för projekt som importerar baslinjepaket. |
| Ta bort `SAJTMASKIN_SHADCN_RESOLVER_SEARCH` och `NEXT_PUBLIC_SAJTMASKIN_SHADCN_DESCRIBE` i Vercel om de är satta | Flaggorna läses inte längre. |
| Byt `DEPLOY_DISABLE_AUTO_FIX` mot `SAJTMASKIN_DEPLOY_DISABLE_AUTO_FIX` om det oprefixade namnet används | Aliaset är borttaget. |
| Migrera egna eller kuraterade dossiermanifest från `mock` till `demoDescription` | Schemat godkänner inte längre `mock`. |
| Kontrollera nya paketpins mot npm (`npm run baseline-deps:verify`) | Miljön där ändringen gjordes saknade nät. |
| Kör eval på uppföljningar | Uppföljningar får nu en receptlista med beskrivningar och läser källa genom verktyget i stället för förhämtade filer. |

## Borttaget

| Lager | Filer |
|---|---|
| Deployens beroendelager | `src/lib/deploy/dependency-utils.ts`, skannern och baspaketbyggaren i `pre-deploy-fix.ts` |
| Äldre resolvervägar | `buildLegacyCandidates`, `fetchCommunityRecipes`, `loadCommunityRegistries`, snapshot-testet, flaggan `SAJTMASKIN_SHADCN_RESOLVER_SEARCH` |
| Mirror-audit | policy, skript, npm-skript, Backoffice-sidan `shadcn-audit` |
| Paletter | Composer-paletten, `ADD_PANEL`-flaggan, `page-blocks-catalog`, `page-block-patch`, `palette.ts`, Atlas palettpanel |
| Registerrådgivning på regex | `registry-advice-reply.server.ts`, kvittenshuvudet, `RegistryChoiceCard`, `?agentRegistryVersionId` |
| Beskriv, registrets MCP-par, fliken Block | Se [Återstår](#återstår) för status |
| Dossierernas `mock`-enum | `DossierMockMode` och dess hjälpare; fasaden `tier3-readiness-gate.ts` |
| Miljönycklar | `AUDIT_WEB_SEARCH`, `ENABLE_PEXELS`, `PEXELS_API_KEY`, `LOG_PROMPTS`, `DESIGN_SYSTEM_ID`, `INBOUND_WEBHOOK_SHARED_SECRET`, `GITHUB_WORKFLOW_TOKEN`, `LEGACY_EMAIL_AUTO_VERIFY_BEFORE`, `NEXT_PUBLIC_ADMIN_EMAIL`, `NEXT_PUBLIC_ADMIN_EMAILS` |

## Återstår

Fylls i när de sista delarna har landat.
