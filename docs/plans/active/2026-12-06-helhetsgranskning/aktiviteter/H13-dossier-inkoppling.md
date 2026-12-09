# H13: Dossiers: installera i stället för att be modellen skriva av

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Byggmotorn (`src/lib/gen/dossiers`, `sections/dossiers.ts`, `verbatim-policy.ts`) |
| Ägarbeslut | Inget ägarbeslut. Orkestratorn rekommenderar alternativ (b), och ägaren bekräftar valet på PR:en innan åtgärd 2 påbörjas. Mjuka dossiers som verktyg (alternativ c) är en ny feature och ligger efter MVP. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1966, mergad till `preview` (`698ad3458`). Produktionen fick ändringen i promoten #1995 (2026-12-07). Sajtagentplanens rad för steg 5 är inte uppdaterad.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Kontraktsrad i stället för server- och shared-filer | Delvis | Byggd för uppföljningar (F3 och finalize-design) i `resend-contact-form`, `mailchimp-newsletter` och `visitor-counter`. Uppföljningens prompt minskade med cirka 36 % (43 224 till 27 787 tecken). Första bygget skickar fortfarande hela brödtexten. |
| 2. Klientfiler via exportkort (alternativ b) | Återstår | Ägaren sa 2026-12-08 ja till riktningen (dossiergenomgångens D4, förmedlat av huvudsessionen). Bedömt till cirka 25-35 filer och ändrar vad «Bygg integrationer» kostar, så priset för omkopplingen är ett ägarbeslut före bygget. Arbetsordning under «Plan för åtgärd 2». |
| 3. Verifieringsstatus i Byggblock | Delvis | "Obekräftad koppling" visas i fliken "På sajten" för kopplade (`hard`) dossiers som är `unverified`; fristående block bär inget märke, och katalogfliken visar det inte alls. Färskhetsetiketten är inte byggd: de flesta hårda dossiers är över 120 dagar, så ordval och tröskel kräver ägarbeslut. |
| 4. Bevis för montering och kontrakt | Återstår | Egen PR. |

**Uppföljning ur granskningarna:**

- Första bygget bär brödtexterna kvar. Att slippa dem kräver att installationen flyttas före importkontrollen i `mergeGeneratedProjectFiles`.
- Kontraktsrader för `openai-chat`, `stripe-checkout` och `vercel-blob-media` kräver först ett kontrakt i deras `instructions.md` (ägarfråga på #1966).
- Sedan #1965 (mergad) är alla dossiers `unverified`, så Byggblock visar "Obekräftad koppling" på varje kopplat block i fliken "På sajten". Fristående block har ingen koppling att bekräfta och bär inget märke; statusen finns kvar i svaret och i Backoffice. Se H14.
- En rättning i en låst dossierfil når aldrig en sajt som redan har blocket: motorn bevarar den äldre kärnan. För block utan paketbevis (`mailchimp-newsletter`, `visitor-counter`) stoppar en sådan ändring dessutom sajten med `integration_migration_required`; sedan 2026-12-08 fäller `dossiers:validate-all` ändringen ([regeln](../../../../contracts/dossier-system.md#låsta-filer-i-block-utan-paketbevis)). Varaktig lösning, när liveproven i H14 åtgärd 6 finns: katalogen minns tidigare godkända versioner av varje låst fil (hash), en äldre fil som är byte för byte en känd version uppgraderas och en fil kunden ändrat bevaras som i dag.
- Integrationsbyggets plan räknar sedan 2026-12-08 upp projektets sökvägar (`app/api/...`), inte dossiermappens (`components/api/...`).

## Plan för åtgärd 2 (bedömd 2026-12-08)

Mål: ett planerat block installeras utan en hel betald byggrunda. Den befintliga ägaren `finalize-design` förstärks; ingen ny operation (beslut 2026-08-17).

1. **Ägarbeslut först:** vad omkopplingen kostar (gratis, fast pris eller en liten modellrunda) och att knappens kostnadsbesked räknas av samma funktion som klicket (dossiergenomgångens D13).
2. **Exportkort:** props och exporter ur blockets klientfiler med befintlig TS-AST (`import-binding-ast`), som en rad i prompten i stället för filkroppen.
3. **Installation i `finalize-design`:** en ny integrationsversion av designversionens filer plus blockets filer och paket, via `applyDossierVerbatimPolicy` och samma importkontroll som `finalize-merge.ts`.
4. **Omkoppling:** byt attrappen (`data-demo-only`) mot blockets komponent. Deterministiskt när `findVerifiedDemoFormLocations` hittar exakt en yta, annars en smal modellrunda med bara den filen.
5. **Efterkontroll och klient:** ingen attrapp kvar för en byggd capability, filbevis rensar väntande block, ReleaseGate körs som i dag; `f3-finalize-action.ts` och readiness-routens kostnadsbesked lär sig det nya svaret.
6. **Tester:** route-, readiness- och installationstester, ett test per block i grupp I, inga betalda evaler utan budget.

Risk: blir omkopplingen fel finns två formulär; efterkontrollen ska då stoppa versionen. Beror på åtgärd 1 (delvis klar).

## Mål

Hårda dossierers filer ska installeras deterministiskt; prompten ska bära kontraktet, inte filkroppen.

## Klart när

- Server- och shared-verbatimfiler skickas inte längre i prompten; en kontraktsrad per fil gör det.
- Promptstorleken för resend + calcom + visitor-counter minskar mätbart (baslinje 39 772 tecken).
- Verifieringsstatus syns i Byggblock som "Obekräftad koppling" på kopplade dossiers i fliken "På sajten".

## Åtgärder

### 1. Sluta skicka server- och shared-verbatimfiler i prompten: installera dem och ge en kontraktsrad

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Ungefär 59k av 159k verbatimtecken skickas och skrivs av i onödan; installationen finns redan
- **Hur:** sections/dossiers.ts:506-575: för role server/shared, ersätt filkroppen med en rad, t.ex. '`app/api/contact/route.ts` installeras automatiskt: POST {name,email,message} → 200 {ok,demo?} | 422 | 503 email-not-configured' (från manifest/instructions). verbatim-policy.ts:434-483 behålls som installatör. Justera budget.ts:92 och sektionstesterna. Mät med prompt-size-metrics, devlog-händelsen dossier_verbatim_restored och ett evalfall i befintliga fixturer. Kör inte `npm run eval` utan Jakobs budget för exakt körning (J6, ägaruppgift i masterplanen).
- **Risk:** Modellen behöver svarsformatet för att koppla UI. Ta det från instructions.md.

### 2. Steg 2 av alternativ b: klientverbatim och rewritable via exportkort, deterministisk F3-installation

- **Insats:** M. **Påverkan:** 4.
- **Varför:** Tar bort resten av avskriften, ger modellen klientkontraktet och gör F3 billigare
- **Hur:** Generera exportkort med props- och exportsignatur ur klientfilerna med befintlig TS-AST (import-binding-ast). I finalize-design/route.ts:342-347: installera filerna deterministiskt och kör bara en smal redigering som byter data-demo-only-ytan mot dossierkomponenten. Kontrollera efteråt med findVerifiedDemoFormLocations att ingen demoyta finns kvar för en byggd capability.
- **Beror på:** Sluta skicka server- och shared-verbatimfiler i prompten
- **Risk:** Om omkopplingen blir fel finns två formulär. Efterkontrollen fångar det.

### 3. Låt verifieringsstatus synas i Byggblock

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Obekräftade dossierer väljs i dag tyst som standard
- **Hur:** Lägg till verificationStatus och freshness i DossierOverviewEntry (dossier-overview.ts:59-90) och visa 'Obekräftad koppling' i Byggblock. Ändra inte standardvalet för analytics: visitor-counter är standard enligt ägarbeslutet 2026-09-02 (data/dossiers/hard/visitor-counter/manifest.json:88), och det enda syskonet, vercel-analytics, är osynligt för sajtägaren. Blir visitor-counter accepted via liveprovet i H14 åtgärd 6 är frågan löst.

### 4. Bevis för montering och kontrakt per dossier

- **Insats:** M. **Påverkan:** 3.
- **Varför:** Statusen 'Ingår direkt' eller 'Live' kan vara sann utan att funktionen finns på sidan
- **Hur:** I lifecycle.ts:100-142 och version-presence.ts: kräv att en app/**/page eller layout transitivt importerar dossierns exposes. För hårda dossierer: kontrollera statiskt att klientens fetch-path och payloadnycklar matchar manifestets kontrakt. Annars sätts statusen till Planerad, med en varning.

## Fynd och bevis

### Verbatimkod skickas i prompten och modellen ombeds skriva av den, fast den ändå installeras deterministiskt

- **Allvar:** medel efter motgranskning (delvis). **Typ:** ekonomi.
- **Bevis:** sections/dossiers.ts:557-575 ('MUST appear in your CodeProject output', 'Emit one CodeProject block per file'); verbatim-policy.ts:434-461 lägger till saknade filer och :475-483 skriver över drift. Mätning med tsx mot renderDossierBlocks: resend+calcom+visitor-counter = 39 772 tecken, varav 36 188 verbatim; 6 hårda = 78 357 tecken (70 702 verbatim); visitor-counter ensam 22 572. Totalt finns 159k verbatimtecken: server 39k, shared 20k, klient 100k. engine.ts:202-206 cachar bara den statiska kärnan för Anthropic, så dynamiska block faktureras på nytt vid varje verktygssteg.
- **Scenario:** Ett F3-bygge med kontaktformulär, bokning och statistik ger ~10k tokens in och ~10k tokens ut som sedan skrivs över. Uppskattningsvis blir genereringen 100–170 s längre och dyrare (antagande: 60–100 tok/s). I light-budgeten (22k) tränger 6 hårda dossierers verbatim (prioritet 92, required) undan scaffold och route plan (prioritet 90).
- **Motgranskning:** Kärnan håller vid HEAD 54423dc72. sections/dossiers.ts:557-575 kräver 'MUST appear in your CodeProject output' och 'Emit one CodeProject block per file'. verbatim-policy.ts:434-461 lägger tillbaka filer som saknas och :475-483 skriver över drift. Prompten ber alltså modellen skriva ut kod som ändå återställs. Filstorlekarna stämmer med mätningen, till exempel visitor-counter/components 19 670 tecken och resend 12 714 (wc -c). Tre delar av påståendet faller. (1) Light-budgeten kan inte trängas undan: policy-inference.ts:496-506 ger alltid 'heavy' (80k tokens, token-budgets.ts:48-55) när capabilityHeavy är satt, vilket gäller needsForms/needsPayments/needsAuth. Light nås bara vid följdändringar av typen copy/local-layout utan tunga capabilities (:508-518). Där hoppar dossiers.ts:534-541 över verbatimfiler som redan finns. (2) Kostnaden uppstår bara i första integrationsbygget (F3) eller vid första införandet. I designläget (F2) filtreras mutade capabilities bort före renderingen (build-dynamic-context.ts:1012-1028), och följdändringar hoppar över filerna. (3) Omkörning per verktygssteg gäller bara när tools är satta (engine.ts:213). Det är alltså ett engångsslöseri på cirka 10k output-tokens och längre väntan per F3-bygge, inte ett återkommande problem som tränger undan scaffold. Siffran 100–170 s är ett antagande som inte är uppmätt.

### Rewritable-filer visas aldrig för modellen, så klienthalvan av kontraktet återuppfinns

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** sections/dossiers.ts:513-515 (`if (mode !== "verbatim") continue`) och :177 (480 tecken per instruktionsavsnitt). verbatim-policy.ts:471-473 skriver aldrig över en rewritable fil som modellen själv skrivit. resend contact-form.tsx (6,6k, rewritable) bär demo- och 503-hanteringen. Kontraktet mellan klient och route kontrolleras inte; product-postcheck.ts:971-983 kräver bara action eller intern endpoint.
- **Scenario:** I F3 skriver modellen en egen components/contact-form.tsx som skickar fel fält eller ignorerar demo- och 503-svaret. Resultatet blir 422, eller ett tyst 'tack' utan demonotis, medan statusen ändå säger Demo eller Live.

### Byggblock-status bygger på filväg och nycklar, inte på att funktionen är monterad eller fungerar

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** lifecycle.ts:189-209: en mjuk dossier visas som 'Ingår direkt' så fort den är vald. version-presence.ts:92-120: närvaro räknas som en distinkt filväg. verbatim-policy.ts:434-461 seedar alltid filerna, så de finns även om ingen sida importerar komponenten. dossier-overview.ts:221-227 anger själv att statusen inte är liveverifierad.
- **Scenario:** Modellen monterar aldrig <ContactForm/> på sidan, men filen seedas. När nycklarna är sparade visar Byggblock 'Live', och den publicerade sidan saknar formuläret.

### Varje planerad dossier kräver en full betald LLM-runda i F3, trots att filerna är deterministiska

- **Allvar:** medel, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** finalize-design/route.ts:342-347 ('A planned dossier always needs one LLM round so its provider-specific files can be installed'). verbatim-policy.ts:434-461 kan installera samma filer utan modell.
- **Scenario:** Kunden godkänner ett kontaktformulär och en hel refine-runda körs (krediter och minuter). Modellen skriver då mest av verbatimfiler och gör en liten omkoppling.

### Dossierkvittot är grovt och auktoriteten är inverterad

- **Allvar:** låg, inte motgranskat. **Typ:** false-green.
- **Bevis:** source-receipt.ts:121-129: reachedPrompt är sant för alla dossierer om något av två block finns kvar. 'selected_dossier_instructions' (prioritet 84, inte required) kan tappas medan verbatimblocket (92, required) finns kvar (budget.ts:86,92). source-receipt.ts:81-85 ger 'krav' vid capability-match men 'mönster' vid uttryckliga val.
- **Scenario:** Under budgettryck tappas instruktionerna för en mjuk dossier, men kvittot visar ändå reachedPrompt=true.

### Urvalsregler för dossierer ligger som handskriven prosa i briefprompten, skilt från manifesten

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** site-brief-generation.ts:504-505 innehåller ~6k tecken regler per capability, medan id:n härleds ur manifesten (customer-intent-capabilities.ts:31-62) och 'When to use' ligger i instructions.md. Den aktiva [sajtagentplanen](../../2026-12-02-sajtagent-och-byggmotor/00-master-plan.md) (raden "CSV och listorna över capabilities") noterar id:n som saknas i vägledningen.
- **Scenario:** En ny dossier syns i katalogen men saknar urvalsregel, så briefen nominerar den fel eller aldrig.

### Mjuka dossierer styrs av ett tungt urvalsmaskineri som #1943-mönstret kan ersätta

- **Allvar:** medel, inte motgranskat. **Typ:** möjlighet.
- **Bevis:** resolve-base.ts:196-440 och 917-1188 har ~20 kandidat- och filterset (semantic, keyword, regexbrygga, brief, bilaga, Byggblock, 3D, karta, video, speculative, removals, F2-mute, golv, F3-scope). 30 av 41 dossierer är UI-mönster. #1943 ersatte motsvarande rangordning för register med browse- och läsverktyg (shadcn-composition-recipe-tools.ts:33-75) och tog bort 1 352 rader. cross-file-import-checker.ts:875-905 skapar en null-stub i stället för att installera dossiern när importen saknas.
- **Scenario:** Varje ny mjuk dossier kräver regex, brygga, briefprosa och filter. Ett fel i något av dem ger fel urval, till exempel via 3D- eller karusellgrinden.
