# H08: Bransch till variantval, färska embeddings och mallurval

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 2 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Preview (#1941). Embeddings ligger i Blob och delas av miljöerna. |
| Ägarbeslut | Regenerering av variantembeddings skriver till Blob och körs av ägaren eller med uttryckligt mandat. Bransch som konfiguration (se fyndet "En ny bransch kräver en kod-PR i minst 7 filer") är ett arkitekturbeslut som väntar på ägaren och ingår inte i någon aktivitet här. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1960, mergad till `preview` (`279d8321a`). Produktionen fick ändringen i promoten #1995 (2026-12-07), tillsammans med #1941.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Bransch till variantvalet | Byggd | Varianter har `domainProfiles`; hantverkarbeställningar får `warm-local` bland kandidaterna. |
| 2. Embeddings och färskhetskontroll | Delvis | Koden är byggd (`textSha256` och test). Ägaren regenererar; tills dess saknar alla 41 poster hash och testet hoppas över. |
| 3. Tokenkrockar i mallurvalet | Byggd | |
| 4. Backendimporter i addenda | Byggd | Nytt test. `mA8N4h1POSv` (Basehub) är satt till `disabled`. |
| 5. Skarpa evalförväntningar | Byggd | Eval är inte körd. |
| 6. Styrka avgör domänklassningen | Byggd | Se uppföljningen nedan. |
| 7. briefHint och 22 mallposter | Återstår | Utanför PR:ens uppdrag. Borttagning i Blob kräver ägarbeslut. |

**Uppföljning ur granskningarna:**

- Matord (bageri, pizzeria med flera) slår nu andra domäners specifika ord på listordning: "Webshop för ett bageri" ger restaurant (P2, påverkan 2).
- Böjda former förlorar fortfarande: "Restaurangen har meny och konferens" ger event-venue (P2, påverkan 1).
- Grundorsaken är listordning i stället för poäng. En robust domänklassning blir en egen aktivitet.
- Tre genererade addenda med backendimporter är inte standardval och därför orörda: `NjOUgG6VT7X` (`process.env`), `rHTER3Yq6df` och `xAnNep21FiQ` (`@vercel/analytics`). Ägaren kan granska dem.
- `sticky` räknas fortfarande som titelträff i mallurvalet.

## Mål

En hantverkarbeställning ska få en variant som passar branschen, och mallurvalet ska inte matcha kodtokens.

## Klart när

- Fem hantverkarbeställningar ger en variant med poäng över noll och `warm-local` bland kandidaterna.
- En kontroll larmar när en variant ändrats efter att dess embedding skapades.
- "Ring oss" matchar inte Tailwinds `ring`, och briefens "hero" matchar inte komponentnamn.
- Addenda med status generated som väljs som standard innehåller inga backendimporter.

## Åtgärder

### 1. Koppla branschen till variantvalet

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Fynd 1: hantverkare får en slumpad variant. Det här påverkar kundens första intryck mest.
- **Hur:** Snabbt: höj maxItems för keywords i docs/schemas/strict/scaffold-variant.schema.json och lägg tillbaka de 12 branschorden i landing-page/warm-local.json (återställ ändringen i b1c16ae5e). Kör sedan docs:generate och scaffolds:validate. Hållbart: lägg ett valfritt fält domainProfiles på varianter och låt shortlistDesignVariants och pickScaffoldVariant (matcher.ts) prioritera varianter som matchar inferDomain(prompt). Test i variant-hints.test.ts: fem hantverkarbeställningar ska ge warm-local i kandidatlistan.
- **Risk:** Andra landing-varianter kan tappa hash-träffar; kontrollera med matcher.test.ts.

### 2. Regenerera variantembeddings och lägg till en färskhetskontroll

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Fynd 2: 5 av 41 embeddings är gamla, och CI ser inte det.
- **Hur:** Regenereringen (npm run scaffolds:variant-embeddings -- --require-blob) skriver till Blob som produktionen delar och körs av ägaren (ägaruppgift i masterplanen). Agenten kör den inte. Färskhetskontrollen läggs in i samma PR men får bara varna tills ägaren har regenererat. Spara textSha256 per post i scripts/scaffolds/generate-variant-embeddings.ts och jämför mot aktuell embeddingtext i variant-integrity.test.ts:324.
- **Risk:** Kräver OPENAI- och Blob-nyckel; kostnaden är försumbar.

### 3. Rätta tokenkrockarna i mallurvalet

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Fynd 3: orelaterade mallar väljs på 'ring' och 'hero'.
- **Hur:** I template-inspiration.ts: lägg Tailwind-utilities (ring, flex, grid, start, end, center …) och sektionsord från briefen (hero, contact, services, testimonials, footer) i stoppord för lokala kandidater, på samma sätt som GENERIC_CATALOG_TERMS. Kräv minst en titelträff eller minst två distinkta träffar. Regressionstester i template-inspiration.test.ts: 'Ring oss' ska ge abstained, och plumber-briefen ska inte ge Foodie wagon.

### 4. Granska de generated-addenda som väljs som standard och blockera backendimporter

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Fynd 4: ogranskad kod med Basehub, analytics och env-variabler når prompten.
- **Hur:** Granska först standardvalen (mA8N4h1POSv, zoQPxUaTqvE, R3n0gnvYFbO, FjVZH4DboBv, m23KLm1bn8K, QkihcSMmdWP, VZ9EEGUUq9M, W0v7PBF5ev4, XhGK3naSZPB, 4b4SzAt1CLV, GB2Aln8GBDP, NFhsR5cAXJp) och sätt reviewStatus till reviewed eller disabled genom att redigera posterna i config/variant-template-addenda.json för hand. disabled kräver tom structuralReferences och ingen extractorSha256 (docs/schemas/strict/variant-template-addenda.schema.json). Backoffice template_curator och addenda-generatorn (npm run templates:addenda) sätter aldrig de lägena; använd dem bara för analys. Kör sedan npm run templates:addenda:check. Lägg en kontroll i variant-integrity.test.ts som underkänner utdrag med basehub, @vercel/analytics, process.env eller supabase om posten inte är reviewed.

### 5. Gör evalen för hantverk och nyhetsmagasin skarpa

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Fynd 8: evalen är grön oavsett profil, variant och mall.
- **Hur:** I eval/prompts.ts och runner.ts: lägg till förväntad domainProfile, en variant som ska finnas i kandidatlistan (warm-local respektive editorial-serif) och en tillåten mallbeslut-mängd, på samma sätt som de godtagbara mallvalen från #1926.

### 6. Låt poäng avgöra domänklassningen

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Fynd 5: första träff i listordningen vinner, och generiska ord ger fel bransch.
- **Hur:** I domain-inference.ts: räkna träffar per domän och vikta flerordsfraser och specifika ord högre än generiska ('meny', 'bar', 'pricing', 'workshop', 'schedule', 'subscription', 'platform'). Lägg de 10 avvikande fallen från provet i domain-inference.test.ts.

### 7. Ta bort briefHint och rensa de 22 oanvända mallposterna

- **Insats:** S. **Påverkan:** 1.
- **Varför:** Fynd 7 och 9: död konfiguration och en Backoffice-kontroll som inte styr något.
- **Hur:** Gör briefHint valfritt eller ta bort det i domain-rules.schema.json, codegen_core.py, domain-keywords.ts och backoffice-testerna. Markera eller ta bort de 22 manifestposterna via scripts/v0-templates/upload-mallar-blob.mjs efter ägarbeslut.

## Fynd och bevis

### Hantverksbeställningar får en slumpad stilvariant; #1941:s branschprofil når inte variantvalet

- **Allvar:** medel efter motgranskning (delvis). **Typ:** bugg.
- **Bevis:** Commit b1c16ae5e i PR #1941 tog bort 12 branschord (rörmokare, vvs, elektriker, snickare …) ur warm-local.json, eftersom scaffold-variant.schema.json:65 har maxItems 20. Deep Briefs kandidatlista bygger bara på nyckelord (variant-hints.ts:186-191; matcher.ts:403-410 ger hash vid poäng 0), och briefen får bara välja ur listan (finalize-prompts.ts:172-175). Prov variant-probe.ts med 5 svenska hantverkarbeställningar: alla src=hash score=0. Utfall: minimalist-mag, asymmetric-stack, evening-venue ×2 och nature-flow. warm-local fanns i 1 av 5 kandidatlistor.
- **Scenario:** 'Snickare i Umeå, visa tjänster och kontakt' ger evening-venue (nattliv) eller futuristic-investment-landing. Sajten får fel visuell riktning trots att domänprofilen trades är satt.
- **Motgranskning:** Kärnan håller vid HEAD 54423dc72. b1c16ae5e (förfader till HEAD, ingår i #1941) tog bort alla 12 hantverksord ur config/scaffold-variants/landing-page/warm-local.json:6-18. Nettot i bdff36c90 för warm-local är bara description och promptHint (+2/-2). Nyckelordslistan är alltså identisk med origin/master (11 ord). Det här är ingen regression mot produktion: PR:ens uttalade mål ('the variant was picked by seed hash') levererades aldrig för hantverk. Commiten tog också bort mer än schemat kräver. 11+12=23 mot maxItems 20 (docs/schemas/strict/scaffold-variant.schema.json:65), så 9 hantverksord hade fått plats. Ingen av de 11 landing-page-varianterna har ord som snickare, rörmokare, hantverk, tjänster eller kontakt (grep tomt). Därför ger scoreVariant 0 (matcher.ts:190-225), och pickScaffoldVariantWithReceipt tar hash (matcher.ts:403-410). shortlistDesignVariants (matcher.ts:341-367) ger hash-pick plus en roterad nollpoängslista, alltså 3 av 11 varianter. warm-local kommer med i ungefär 27 % av fallen, vilket stämmer med agentens 1 av 5. briefVariant godtas bara om id:t finns bland kandidaterna (finalize-prompts.ts:170-175). Domänprofilen trades påverkar bara guidance och kontraktstips (guidance-resolvers.ts:293-300, 349-354) och scaffold-query-context.ts:29, inte variantvalet. Citerade rader stämmer. Allvaret är överdrivet. Felet gäller bara den visuella riktningen (typsnitt, färg, motiv). Struktur och innehåll styrs fortfarande av trades-guidance. Brief-modellen väljer den bäst passande av tre kandidater, och en stil i Byggval låser varianten (variant-hints.ts:183-185). Det rör ingen dataförlust, inga pengar och ingen säkerhet. Ingen förändring mot master, men ett PR-mål som inte blev av. Åtgärd: lägg tillbaka högst 9 hantverksord i warm-local, insats S.

### Variantembeddings i Blob är inaktuella och ingen kontroll ser det

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** Läste den publika Blobben (GET, URL från config/embeddings-blob-manifest.json:19): _meta.generated 2026-08-23T08:51Z. Posterna har bara {id, scaffoldId, embedding}, ingen texthash. Skriptet emb-drift.mjs: 5 av 41 varianter har ändrad embeddingtext sedan dess (warm-local och editorial-serif från #1941, studio-soft, bold-startup, hero-fullbleed-bg). variant-integrity.test.ts:324-349 och ensure-embeddings.ts:145 kontrollerar bara id-mängd och antal.
- **Scenario:** Ändrad description eller nyckelord ('trades such as plumbers …') påverkar inte embeddingvägen (matcher.ts:535-637). CI är grönt medan variantmatchningen använder gammal text.

### Mallurvalet matchar kodtokens: 'Ring oss' och briefens 'hero' gör att en orelaterad mall väljs

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** template-inspiration.ts:114-116: CODE_STOP_WORDS täcker bara JS-nyckelord. :423-431 ger +2 för varje träff i utdragen. Prov ring-probe.ts: 'Hemsida för rörmokare i Göteborg med jour.' ger abstained, men med tillägget '. Ring oss dygnet runt.' väljs iBPsMqPGRTZ (Interior Design Landing). Med plumber-brief väljer warm-local mallen GN3Z2rw5BZz 'Foodie wagon' på tokens ring, warm, hero och contact (why-match.mjs).
- **Scenario:** En hantverkare med telefonfokus (som #1941 uppmuntrar) får en foodtruck- eller SaaS-mall som stillbild och kodutdrag. Kvittot säger 'Mallen matchar ord i prompten eller briefen'.

### Ogranskade addenda skickas till prompten; standardvarianten för portfolio ger en Basehub-import

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** variant-template-addendum.ts:233-251: allt som inte är disabled ger hit (docs/architecture/templates.md:256-257). Skanningen addenda-scan.mjs hittade 10 läckträffar i aktiva generated-poster (basehub, @vercel/analytics, process.env med främmande domän, generator v0). default-pick.ts: portfolio/minimal-studio (default:true) och case-study-rail väljer mA8N4h1POSv utan kontext. Den posten innehåller `import { basehub } from "basehub"`. Utan kontext är 17 av 41 standardval generated.
- **Scenario:** Modellen ser en främmande CMS-import eller analytics-import som inspiration och kan emittera den. Det ger byggfel eller autofix-churn, och kvaliteten blir den som ägaren redan valt bort för 7 poster.

### Domänregexen väljer första träff i listan; vanliga ord ger fel bransch

- **Allvar:** låg, inte motgranskat. **Typ:** bugg.
- **Bevis:** domain-inference.ts:61-74 och ordningen i config/domain-rules.json (publishing, restaurant … saas, trades). Prov domain-overlap.ts: 10 av 18 fel, till exempel 'rörmokare … med tydlig meny' som ger restaurant och 'Car repair workshop' som ger event-venue. guidance-resolvers.ts:459-462 använder regexen bara när briefen saknar giltig domainProfile.
- **Scenario:** När Deep Brief saknas eller misslyckas får en rörmokare restaurangens struktur- och kontraktstips.

### En ny bransch kräver en kod-PR i minst 7 filer; Backoffice kan bara ändra nyckelord

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** #1941 rörde domain-rules.json, domain-rules.schema.json (enum), DOMAIN_PROFILES (domain-inference.ts:16-31), två switch-satser i guidance-resolvers.ts (:290-310, :346-360), Record i scaffold-query-context.ts:22-29, keyword-banks.ts, varianternas nyckelord (tak 20) och eval/prompts.ts. Strukturtipsen är hårdkodad TypeScript.
- **Scenario:** Nästa bransch (frisör, tandläkare, redovisningsbyrå) kräver samma kodändringar och kan krocka med nyckelordstaket igen.

### briefHint är död efter #1941 men är fortfarande obligatorisk och redigerbar

- **Allvar:** låg, inte motgranskat. **Typ:** död-kod.
- **Bevis:** #1941 tog bort inferSiteTypeHintFromDomain och 'Site type hint' (site-brief-generation.ts). domain-rules.schema.json:11 kräver fortfarande briefHint, och :39-42 beskriver den borttagna funktionen. backoffice/pages/codegen_core.py:57 och :80 visar fältet som redigerbart.
- **Scenario:** Ägaren redigerar briefHint i Backoffice i tron att det styr briefen; ingenting händer.

### Evalprompterna för hantverk och nyhetsmagasin kan inte upptäcka fel profil, variant eller mall

- **Allvar:** låg, inte motgranskat. **Typ:** false-green.
- **Bevis:** eval/prompts.ts (plumber-local-trade, news-magazine) kontrollerar bara minFiles, maxFiles, app/page.tsx och shouldCompile.
- **Scenario:** Fynd 1 och 3 hade gett grön eval.

### 22 mallposter används varken av galleriet eller av någon variant

- **Allvar:** låg, inte motgranskat. **Typ:** död-kod.
- **Bevis:** gallery.mjs: 313 i manifestet, 278 i templates.json, 64 kopplade till varianter. 22 poster ingenstans (ai 8, apps-and-games 6, animations 4, components 2, design-systems 1, website-templates 1).
- **Scenario:** Underhålls- och granskningsyta utan värde. Rapportens '249 utan variant' kan feltolkas som död kod, men 227 av dem är galleriets startprojekt.
