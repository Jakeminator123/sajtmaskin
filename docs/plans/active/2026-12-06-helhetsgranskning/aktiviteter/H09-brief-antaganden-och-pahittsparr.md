# H09: Deep Brief: visa antagandena och stoppa påhittade uppgifter

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Preview (#1938) vid granskningen, där felet blockerade promote av #1938. Båda kom i produktion med promoten #1995 (2026-12-07). |
| Ägarbeslut | Standardval: påhittspärren gäller oberoende av ordgränsen; expansionsgränsen höjs från 30 till cirka 80 ord; kontrollen i åtgärd 2 är rådgivande i första steget. Synligt märkta exempel är tillåtna enligt beslutet 2026-11-20. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1953, mergad till `preview` (`fe5dc3253`). Produktionen fick ändringen i promoten #1995 (2026-12-07), tillsammans med #1938. Arbetslistans rad för B2-T2 är inte uppdaterad.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Antagandena syns för kunden | Delvis | Kortet "Så tolkade vi din korta beskrivning" visas för alla kunder när en brief kördes. Raden "Saknas: …" med länk till Företagsuppgifter är inte byggd: kortet vet inte vilka uppgifter som saknas eller vilket projekt det gäller. |
| 2. Kontroll av kontaktuppgifter | Byggd | Rådgivande fynd `unconfirmed-contact-fact`, bara vid första bygget. Sparas i `generation_telemetry.meta`. |
| 3. Påhittspärren gäller varje brief | Byggd | Regeln ligger i `BRIEF_SYSTEM_PROMPT`; expansionsgränsen är 80 ord (`BRIEF_EXPANSION_VERSION` v4). |
| 4. Bilagor stänger av påfyllnaden | Byggd | I båda briefvägarna. Textutdrag från bilagor ingår inte. |
| 5. Huvudhandlingen i startflödet | Återstår | Ändrar även kostnadsfri-flödet och överlappar H08; inte liten. |

**Uppföljning ur granskningarna:**

- Kommentarrensningen kunde ta bort en synlig exempeletikett när ett `/*` i en sträng parades med nästa JSX-kommentar (P2, påverkan 1). Rättningen finns i [H18](H18-uppfoljningar-ur-granskningarna.md) (#1968, U3). En känd rest står under Risk i H18.
- Kontrollen körs inte i uppföljningar och räknar inte en inläst sajt som bekräftad källa. Båda kräver ny plumbing.
- Ett blockerande läge för fyndet kräver ett eget ägarbeslut.
- Eval för längre order (risken i åtgärd 3) väntar på ägarens budget (J6).
- H15 (#1964) gör frågeguidens telefon och e-post till bekräftad källa vid första bygget.

## Mål

Kunden ska se vilka antaganden briefen gjorde, och omärkta påhittade telefonnummer och e-postadresser ska fångas deterministiskt. Synligt märkta exempel är tillåtna enligt beslutet 2026-11-20 (#1757, docs/decisions/README.md, config/prompt-core/04-coding-direction.md:9). Omärkta påhittade adresser och priser fångas tills vidare bara av promptspärren i åtgärd 3; synligt märkta exempel är fortsatt tillåtna.

## Klart när

- Antagandena visas för en vanlig kund i byggloggen eller på ett kort, inte bara i admins arbetslogg.
- En rådgivande deterministisk kontroll flaggar telefon och e-post i genererade filer som inte finns i beställningen eller i bekräftade företagsuppgifter och som saknar synlig exempelmärkning intill värdet. Märkta exempel flaggas inte. Påhittade gatuadresser fångas tills vidare bara av promptspärren i åtgärd 3.
- En kort order med bilaga expanderas inte.

## Åtgärder

### 1. Visa antagandena för kunden, inte bara för admin

- **Insats:** S. **Påverkan:** 4.
- **Varför:** PR:en och docs lovar att kunden kan rätta antagandena, men dagens UI visar dem bara för administratörer.
- **Hur:** Läs formatBriefAssumptions från verktygsdelen 'model-info' och rendera raderna i GenerationSurface.tsx utanför showInternalDetails-grinden, till exempel under rubriken. Lägg till raden 'Saknas: telefon, öppettider …' med länk till Företagsuppgifter. Rätta docs/architecture/llm-pipeline.md:47.
- **Risk:** Kortet får inte visas vid uppföljningar eller cacheträffar utan brief. Återanvänd resolveDeepBriefVisibilityFields.

### 2. Deterministisk kontroll av kontaktuppgifter i genererade filer

- **Insats:** S. **Påverkan:** 4.
- **Varför:** I dag stoppar bara prompttext påhittade e-postadresser och telefonnummer i publicerad sajt.
- **Hur:** Lägg till en kontroll i verifier-pass.ts bredvid checkNavigationPlaceholderActions. Den samlar phoneLiterals och emailLiterals ur genererade filer och jämför med ordern, Företagsuppgifter och inläst sajt. Den flaggar okända värden utan synlig exempelmärkning ('Exempel…' intill värdet, enligt 04-coding-direction.md:9) samt example.com, som ett rådgivande fynd i quality-listan och inte blocking (applyVerifierSeverityMapping i verifier-pass.ts), till exempel id 'unlabeled-contact-fact'. Märkta exempel passerar. Ska kontrollen blockera, eller ska även märkta exempel stoppas, krävs först ett nytt ägarbeslut som ersätter raden 2026-11-20 i docs/decisions/README.md. Återanvänd normalizeTelephone.
- **Risk:** Kontrollen får inte flagga kundens egna värden. Testa mot protectedContacts-fallen i customer-render-evidence.test.ts, och testa att ett märkt exempelnummer inte flaggas.

### 3. Gör påhittspärren oberoende av 30-ordsgränsen och höj gränsen

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Realistiska tvåmeningsorder och restaurang-, salong- och klinikbyggen saknar idag regeln mot påhittade uppgifter.
- **Hur:** Flytta raden 'Never invent names, addresses, phone…' från BRIEF_EXPANSION_GUIDANCE till BRIEF_SYSTEM_PROMPT (site-brief-generation.ts:492-508). Lägg en alltid aktiv rad i codegen-blocket. Raden ska följa exempelregeln i 04-coding-direction.md:9 (märk exempel synligt, presentera aldrig ett påhittat värde som verkligt) och får inte förbjuda märkta exempel. Lägg till 'only when confirmed' i domänhintarna för restaurant, hotel, spa-salon och clinic i guidance-resolvers.ts:262-286. Höj SHORT_BRIEF_MAX_WORDS till omkring 80 i prompt-strength.ts och höj BRIEF_EXPANSION_VERSION.
- **Risk:** Briefcachen ogiltigförklaras. Eval behövs för att se att längre order inte överexpanderas.

### 4. Låt briefen veta om bilagor och hoppa över expansion när de finns

- **Insats:** S. **Påverkan:** 3.
- **Varför:** En kort order med bifogat underlag klassas som öppen och får antaganden som inte stämmer.
- **Hur:** Skicka requestAttachments.length och eventuellt ett kort textutdrag till tryGenerateServerAutoBrief. Sätt allowExpansion=false när det finns bilagor eller textutdrag. Gör det i create-chat-stream-post.ts:513-522 och site-brief-generation.ts:534-546, och lägg till ett test.
- **Risk:** Låg. Bilder som bara är stämningsreferens kan fortfarande motivera expansion. Börja med textbilagor.

### 5. Fånga huvudhandlingen i startflödet med befintlig taxonomi och text

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Hantverkare får idag inget val för 'ringa' eller 'offert' och ingen hantverksbransch, och fritextens exempel styr inte mot kontakt.
- **Hur:** Lägg till 'hantverk' (Hantverk/Bygg/Service) i wizard-taxonomy.ts och mappa den till domänen trades. Lägg till syftena 'call' (Få samtal) och 'quote' (Få offertförfrågningar) i constants.ts:77-86. Ändra placeholder i landing-chat-data.ts:31 till yrke, ort, vad besökaren ska göra och telefonnummer.
- **Risk:** Taxonomin används även i kostnadsfri-flödet (src/lib/kostnadsfri/*), så kör deras tester.

## Fynd och bevis

### Antagandena från #1938 visas aldrig för vanliga kunder, bara för admin

- **Allvar:** medel efter motgranskning (delvis). **Typ:** kontraktsbrott.
- **Bevis:** deep-brief-visibility.ts:163-188 formaterar 'Så tolkade vi din korta beskrivning (säg till om något ska ändras)'. Enda UI-läsaren är agent-log.tsx:249-270. Den renderas bara när showInternalDetails är sant (GenerationSurface.tsx:290 och MessageList.tsx:177 med isAdmin) eller när isAdmin är sant (CubeBuildLogFace.tsx:155). docs/architecture/llm-pipeline.md:47 säger att antagandena visas i byggloggen.
- **Scenario:** En kund skriver 'Eriks Bygg, snickare i Uppsala'. Briefen lägger till 4-6 branschsektioner. Kunden ser aldrig vad som antogs och kan inte rätta det i nästa meddelande, vilket PR:en och docs lovar.
- **Motgranskning:** Kärnan stämmer vid HEAD 54423dc72. formatBriefAssumptions (deep-brief-visibility.ts:168-187) läggs in i meta.deepBriefReasoning/deepBriefBlueprint (own-engine-build-session.ts:184-187, helpers-model-info.ts:23-43, 277-279). Den enda läsaren är readDeepBriefVisibilityItem (agent-log.tsx:249-270). Den syns bara via AgentWorkLog bakom showInternalDetails (GenerationSurface.tsx:281 och 290, MessageList.tsx:177 där showInternalDetails = user.isAdmin) och bakom isAdmin (CubeBuildLogFace.tsx:155). Ingen kundkomponent renderar tool:model-info. BuildPlanCard.tsx:298 visar plan.assumptions, som är planlägets egna antaganden och inte expansion.assumptions. Allvaret är däremot överdrivet. Commit 69f96e997 skriver öppet 'Återstår enligt planen B2-T2: eget chattkort'. Planens acceptanskrav 'Kortet visar antagandena' (00-arbetslista.md:482) är alltså ett känt, deklarerat återstående steg och inte ett dolt kontraktsbrott. Kodgeneratorn får dessutom spärren 'never present an invented name, address, phone…' (brief-visual-media.ts:86-95), så den direkta följden är sämre möjlighet att rätta, inte felaktig data. Docs-raden llm-pipeline.md:47 ('visas i byggloggen') är vilseledande eftersom raderna i byggloggen bara visas för admin. Ändringen finns bara på preview och inte i produktion.

### #1938 är mergad utan sin acceptanseval och inget test mäter påhittade fakta i utdata

- **Allvar:** medel efter motgranskning (delvis). **Typ:** false-green.
- **Bevis:** Planen 00-arbetslista.md:478-485 kräver eval på frisör, bageri och snickare utan påhittad telefon, adress eller priser. Commit 69f96e997 säger 'Återstår ... evalkörning'. Testerna site-brief-generation.test.ts:206-255 och site-brief-generation-reasoning.test.ts:101-175 är rent strukturella. eval prompts.ts:286-296 kontrollerar bara filer och kompilering.
- **Scenario:** Vid nästa promote till master går expansionen ut i produktion. Om modellen fyller 'Om oss' eller 'Omdömen' med påhittat årtal eller påhittade kundcitat fångas det inte av någon grind.
- **Motgranskning:** Det stämmer att evalen inte är körd. Planen 00-arbetslista.md:483-485 kräver npm run eval på frisör, bageri och snickare med kontroll av påhittad telefon, adress och priser, med Jakobs budget (J6, rad 738). Testerna är strukturella: site-brief-generation.test.ts:209-245 testar bara shouldAssessBriefScope, cachenyckel, schemaform och promptsträngar. Evalfallen i prompts.ts:286-296 kontrollerar bara filer och kompilering. Jag hittade ingen fabrikationskontroll i src/lib/gen/eval eller src/lib/gen/verify. Etiketten false-green faller dock. Commit 69f96e997 deklarerar uttryckligen 'Återstår … evalkörning', och evalen är budgetgrindad till Jakobs beslut J6. Ingenting påstår att något är grönt. Det verkliga problemet är en öppen förutsättning före promote till master, eftersom #1938 bara finns på preview, och ingen bugg i koden. Planen anger själv att evalen ska kontrolleras manuellt, så avsaknaden av en automatisk utdatagrind är inget kontraktsbrott mot planen.

### Ingen deterministisk kontroll av påhittade kontaktuppgifter i genererad eller publicerad sajt

- **Allvar:** medel efter motgranskning (delvis). **Typ:** lucka.
- **Bevis:** phoneLiterals och emailLiterals (customer-contact-order.ts:44-49) används bara för att bevara kundens egna uppgifter (customer-render-evidence.ts:1028-1044). Verifiern skyddar bara listade kontakter (verifier-pass.ts:1564-1568). Scaffoldens sidfot har mailto:hello@example.com (scaffolds/landing-page/files/components/site-footer.tsx:17-18). serialize.ts:81 säger att [Pris] och [Kundens namn] ska ersättas med verkligt innehåll.
- **Scenario:** Ordern saknar kontaktuppgift. Modellen skriver info@eriksbygg.se eller 018-12 34 56 i sidfoten, verifiern ser inget fel och sajten publiceras. Besökarnas förfrågningar går till en adress som inte finns.
- **Motgranskning:** Kärnan stämmer. Jag hittade ingen deterministisk detektor för påhittade eller platshållande kontaktuppgifter: grep efter '@example', 'example.com', mailto och tel i src/lib/gen, src/lib/builder och src/lib/deploy ger bara bevarande av kundens egna värden (customer-form-replacement.ts:236-237, customer-render-evidence.ts:991-994) och SEO-URL:er (seo/audit.ts:41). Scaffoldens sidfot har mailto:hello@example.com (landing-page/files/components/site-footer.tsx:17-18). Två delar av beviset är felciterade. Verifiern 'skyddar bara listade kontakter' stämmer inte helt: samma rad säger 'report accidental placeholders and other unrelated incorrect customer facts as usual' (verifier-pass.ts:1567). Den får dock inte ordertexten och kan därför inte avgöra om info@eriksbygg.se är påhittad. serialize.ts:81 citeras ofullständigt: rad 82 säger 'Use supplied facts… Omit unsupported claims'. Flera promptspärrar finns: guidance-resolvers.ts:297 och 352 (tel:/mailto: bara för bekräftade uppgifter), business-facts.ts:42 och brief-visual-media.ts:92. Scenariot är alltså möjligt men inte observerat, och skyddet är promptbaserat, inte saknat. Kunden ser också sajten i förhandsvisningen före publicering. Luckan fanns före #1938, men exponeringen ökar eftersom expansionen lägger till sektioner som Kontakt och Om oss.

### Spärren mot påhittade uppgifter gäller bara order på högst 30 ord

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** prompt-strength.ts:2 sätter SHORT_BRIEF_MAX_WORDS = 30. Regeln 'Never invent...' finns bara i expansionsblocket (site-brief-generation.ts:523), inte i BRIEF_SYSTEM_PROMPT (:492-508). Restaurangens domänhint kräver öppettider och meny utan 'bara bekräftade' (guidance-resolvers.ts:262-268), medan trades har det (:293-301). Skriptprov (scratchpad p10-brief-kundflode/wc.mjs): en realistisk tvåmeningsorder från en snickare blev 43 ord och fick ingen expansion.
- **Scenario:** En snickare skriver två pratiga meningar på 43 ord. Ordern går via den vanliga briefen utan påhittspärr och utan 'Planning assumptions'. En restaurang på 35 ord får öppettider och menypriser som modellen hittar på.

### Briefen ser inte bilagor och textutdrag, så en kort order med bilaga expanderas felaktigt

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** buildBriefUserPrompt (site-brief-generation.ts:561-579) tar bara prompt, prior, audit och variant hints. Textutdrag från bilagor läggs bara på optimizedMessage (create-chat-stream-post.ts:437-441). Briefanropet (:513-522) skickar inga bilagor och shouldAssessBriefScope (:534-546) väger inte in dem.
- **Scenario:** Kunden skriver 'Bygg sajten utifrån bifogad text' och bifogar en fil med alla tjänster. Briefen tror att innehållet är öppet och planerar konventionella sektioner. Codegen får två motstridiga underlag.
