# Var skulle en språkmodell förbättra mallvalet?

**Scaffold och stil använder redan semantiska vektorer. Inspirationsmallen väljs med ordträffar inom den valda stilens kortlista.** Det är här en språkmodell skulle kunna bedöma om till exempel en finansmall har något att tillföra en keramikateljé. Ett lika viktigt möjligt svar är ”ingen mall”.

## Fyra beslut på vägen till byggmodellen

| Beslut | Vad som styr på rosa, `31bef8900` |
| --- | --- |
| Scaffold | Manuellt val, sparad struktur och Av har egna vägar. Auto väger ord och OpenAI-vektorer mot tio interna scaffolds, med spärrar för sajtens avsikt. Vid bortfall återstår ord eller standard för avsikten. [Orkestrering](../../../../../src/lib/gen/orchestrate/resolve-base.ts) · [Matchare](../../../../../src/lib/gen/scaffolds/matcher.ts) |
| Stilvariant | Deep Brief får ett snabbt ordbaserat förslag. Koden uppskattar cirka 1 ms mot cirka 500 ms för en extra embedding. Vid bygge går giltiga kundval och sparade lås först. Rosa tolkar även entydiga variantkommandon i råprompten. Auto jämför vektorer inom vald scaffold. Bästa cosinus under 0,25 ger ordreserv. Vid ledning på 0,05 vinner ettan. Annars ger hash variation bland högst tre närliggande vektorkandidater. [Förval och slutval](../../../../../src/lib/gen/orchestrate/finalize-prompts.ts) · [Matchning och motiv](../../../../../src/lib/gen/scaffold-variants/matcher.ts) |
| Inspirationsmall | 41 varianter har 0–4 länkade mall-id var, sammanlagt 64 olika id ur Blob-manifestets 313 poster. Två varianter saknar mallar. Väljaren prövar endast variantens länkade, tillåtna fullprojekt och utesluter avstängda mallar. På rosa går uttryckligt önskat namn först bland tillåtna. Titelord ger 8 poäng och ord i kodutdrag eller filsökväg ger 2. Den tar hänsyn till negation i prompt och brief, kan avstå vid noll träff och har ett standardval för informationsfattigt underlag. [Kandidatkopplingar](../../../../../config/scaffold-variants) · [Väljare](../../../../../src/lib/gen/scaffold-variants/template-inspiration.ts) |
| Kodutdrag, ”addendum” | Det vinnande mall-id:t slås upp i ett register och kontrolleras mot arkivets SHA-256. Exempelvis ger `JfGEPnqVAVL` för Crypto Dashboard bland annat `components/vault-table.tsx`. 64 poster är klassade som 46 maskingenererade, 11 granskade och 7 avstängda. Utdragen väljs vid extraktionen. Saknad eller inaktuell post kan lämna endast stillbilden. [Register](../../../../../config/variant-template-addenda.json) · [Uppslag](../../../../../src/lib/gen/scaffold-variants/variant-template-addendum.ts) · [Extraktion](../../../../../scripts/v0-templates/generate-variant-template-addenda.ts) |

Ord och vektorer körs parallellt för Auto-scaffold. Vid konkurrens med ett specifikt ordval behöver cosinus nå 0,65 × normaliserad ordstyrka samt övriga trösklar. Den lokala huvudcheckouten hade OpenAI- och Blob-konfiguration och standardvärden för `SAJTMASKIN_SCAFFOLD_KEYWORD_MATCH` och `SAJTMASKIN_SCAFFOLD_EMBED_VS_KEYWORD_BIAS`. De sex körningarnas exakta servermiljö är okänd. Saknad nyckel, saknat vektorindex eller anropsfel kan utlösa reservvägen. Scaffold-sökningen har fem sekunders timeout. Atlasens inspektör stänger uttryckligen av scaffold-embeddings. [Sökning](../../../../../src/lib/gen/scaffolds/scaffold-search.ts) · [Indexladdare](../../../../../src/lib/gen/embeddings/embeddings-storage.ts) · [Inspektör](../../../../../src/app/demo/builder/canvas/inspect-init.ts)

## Sex kundbyggen

Marginalen är vald variants poäng minus bästa övriga poäng. En negativ marginal visar att hashen valde en annan variant än ettan. Alla sex byggdes med `gpt-6.2-sol`. Den exakta driftsrevisionen är okänd. [Körresultat och versions-id](./resultat.md)

| Kundbygge | Scaffold | Slutvariant och metod | Marginal | Mall som nådde byggprompten |
| --- | --- | --- | ---: | --- |
| Mira Auto | Portfolio | case-study-rail, hash | ej belagd här | Portfolio Template |
| Mira manuellt | Portfolio | case-study-rail, hash | −0,026377 | Portfolio Template |
| Runa | Landing Page | futuristic-investment-landing, hash | −0,038541 | Skal Ventures |
| Tallkorn | Av, teknisk bas projekt-bas-app | warm-tool, embedding | +0,130705 | Ingen |
| Omloppsverkstan | Dashboard | calm-ops, embedding | +0,153461 | Crypto Dashboard |
| Strandlinjen | Landing Page, embedding | futuristic-investment-landing, hash | −0,000468 | Skal Ventures |

Omprovet körde `selectVariantTemplateReference(variant, { selectionContext: { prompt } })` med varje revisions register, protokollets råprompt och fixerad variant, utan Deep Brief eller modellanrop. [Promptarna](./provprotokoll.md) · [Historisk väljare](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e/src/lib/gen/scaffold-variants/template-inspiration.ts) · [Rosans regressionstest](../../../../../src/lib/gen/scaffold-variants/template-inspiration.test.ts)

| Råprompt och fixerad stil | `da96ce20e` | `31bef8900` |
| --- | --- | --- |
| Båda Mira, case-study-rail | Portfolio Template | Portfolio Template |
| Runa, kundens begärda bold-startup | Brillance, enda previewanpassade alternativet. Alla fyra hade noll ordträffar | Ingen |
| Strandlinjen, futuristic-investment-landing | Skal Ventures, enda kandidaten | Ingen |
| Omloppsverkstan, calm-ops | Frosted Glass CRM, noll träffar | Ingen |
| Tallkorn, warm-tool | Ingen kandidat | Ingen kandidat |
| clean-utility, ”Undvik Task Manager.” / ”Välj Task Manager.” | Task Manager / Task Manager | Ingen / Task Manager |

Omloppsverkstans historiska Crypto Dashboard gick inte att återskapa med enbart råprompten. Runas fyra kandidater var YoYo, Pointer, Brillance och The future is now. En omrankare begränsad till dem kan aldrig hitta en femte körmall. [Bold Startup-registret](../../../../../config/scaffold-variants/landing-page/bold-startup.json)

## Ett avgränsat modellprov

Deep Brief använder en språkmodell för strukturerade behov och design. Planeraren får föreslå scaffold och lämnar uttryckligen galleri-id till runtime. Rosa Alina kan på begäran rangordna visade kort, validerar id och kan svara med tom lista. Dessa är separata beslut. Den dokumenterade tidsvinsten gäller det tidiga variantförslaget. Bland underlagen finns ingen kostnads- eller kvalitetsjämförelse som visar att ordträffar är bäst för inspirationsmallen. [Deep Brief](../../../../../src/lib/builder/site-brief-generation.ts) · [Planerarens instruktion](../../../../../src/lib/gen/plan/prompt.ts) · [Alinas svarskontroll](../../../../../src/lib/openclaw/alina-advice.ts)

1. **Prova kandidatlistan först.** Jämför dagens länkade alternativ med tillåtna träffar från befintlig semantisk katalogsökning. Låt en granskare markera acceptabla referenser eller ”ingen”. Mät hur ofta minst en godkänd källa över huvud taget når listan, särskilt för svenska omskrivningar och olika branscher. [Katalogens sökmotor](../../../../../src/lib/templates/template-search.ts)
2. **Jämför sedan två väljare på samma lista.** Behåll kundlås, avstängningar och uttryckliga bortval i serverkoden. Låt en modell svara med ett tillåtet id eller ”ingen” och ett kort skäl. shadcn har redan `rankCandidatesWithLlm`, som kontrollerar kandidatindex, mäter användning och har en reservväg. Den nuvarande funktionen behandlar tomt modellval som fel och tillåter upp till 25 sekunder. Ett initprov behöver uttryckligt stöd för ”ingen” och en egen tidsbudget. [Befintlig modellrankning](../../../../../src/lib/shadcn/describe.ts)
3. **Mät före byte av standard.** Kör först i skuggläge på sparade fall samt nya undanhållna beställningar, utan påverkan på kunden. Jämför blindbedömd förstaträff, korrekta avståenden, brott mot kundval, reservfrekvens, tillagd p50/p95-latens och kostnad per val från registrerade indatatokens och utdatatokens. Jämför därefter det synliga kundresultatet med samma byggmodell och brief. De sex befintliga byggena ger ingen uppmätt prisskillnad eller kvalitetsvinst för ett nytt modellsteg.
