# H10: Kundens bild och logga: referens kontra inbäddning

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Produktion (#1937, skärmbilder) och preview (#1939) |
| Ägarbeslut | Standardval: ett bygge från skrivrutan tar inte med väntande bilder automatiskt. SVG-loggor (ny yta) ligger i H15. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1951, mergad till `preview` (`5493dd717`). Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Skärmbilder och Figma-render som referens | Byggd | Eget block "Reference images (user-provided — do not embed)" utan URL. |
| 2. Valet av bilder | Byggd | Loggmärket följer per bild; ordern måste be om loggan. Skrivrutan har kryssrutan "Använd i nästa bygge". |
| 3. Loggan i "Läs en webbsida" | Byggd | Bilderna samlas in före borttagningen av nav och footer. En favicon märks inte som logga. |
| 4. Granskningens logga i mediabiblioteket | Återstår | PR:en avgränsades till åtgärd 1-3. Ingen PR ännu. |
| 5. Beständiga väntande bilder | Återstår | Som ovan. |
| 6. Intyg om återanvändning | Återstår | Som ovan. |
| 7. Efterkontroll av inbäddade bilder | Återstår | Som ovan. |

**Uppföljning ur granskningarna:** prompttexten är enhetstestad, men modellens beteende är inte belagt. Ägarens riktade bygge med en markeringsbild visar om bilden används som referens. Ingen eval och inget webbläsarprov kördes.

## Mål

Skärmbilder ska behandlas som referens och inte bäddas in, kundens uttryckliga bildval ska vinna över "inga bilder", och loggan ska följa med när en webbsida läses in.

## Klart när

- En skärmbild från markeringsverktyget skickas som referens, utan instruktionen att bädda in.
- "Lägg in loggan men inga foton" behåller loggan.
- En logga i `<nav>` hittas av "Läs en webbsida".

## Åtgärder

### 1. Märk skärmbilder och Figma-render som referens, inte bild att bädda in

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Skärmbilder från #1937 ligger i produktion och motorn instrueras att bädda in dem.
- **Hur:** src/lib/gen/request-metadata.ts: gör isVariantTemplateStyleReference till en allmän 'reference-only'-kontroll för purpose som börjar med 'inspect point' och 'figma-reference'. Utelämna dem i formatEmbeddableMediaReferences men behåll dem på bildkanalen. Lägg en rad i bildtexten om att de inte ska bäddas in. Test i request-metadata.test.ts.
- **Risk:** Ändrar prompten för alla byggen med inspektörsbilder; en riktad eval körs bara med Jakobs budget (J6); se masterplanens ägaruppgift om ett riktat bygge med markeringsbild.

### 2. Rätta valet av bilder: uttryckligt val vinner över 'inga bilder', och skrivrutan tar inte med bilder automatiskt

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Loggan tappas vid 'men inga foton', och en orelaterad order får bilden.
- **Hur:** source-page.ts:112-119: om URL:en valts uttryckligen ska orderExcludesPictures inte slå ut den, eller tolka negationen per objekt (logga eller foto). ChatInterface.tsx:904: utan preparedFill, ta bara med väntande bilder när ordern nämner bild eller logga, eller ge raden i skrivrutan en kryssruta 'Använd i nästa bygge'. Tester i source-page.test.ts och ChatInterface.sajtagent.test.tsx.
- **Risk:** Ordregler i svensk text: använd uWordRegex enligt unicode-regex-regeln.

### 3. Logga i 'Läs en webbsida': extrahera bilder före borttagningen av nav och footer

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Den vanligaste platsen för loggan sorteras bort.
- **Hur:** webscraper.ts:869-895: kör extractSiteImages på ett oförändrat dokument, eller ta loggan ur header/nav före remove(). Skicka kind till PublicSourcePage och märk 'Logga' i SourcePagePanel.tsx:209. Märk inte favicon som 'logo'. Test i webscraper eller source-page-route.
- **Risk:** Fler bilder i listan; behåll gränsen 20.

### 4. Spara granskningens logga i projektets mediabibliotek och lägg den till bilagorna

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Granskningens logga försvinner om kunden bifogar något eget, och kan inte väljas igen.
- **Hur:** create-chat-stream-post.ts:335: ta bort villkoret requestAttachments.length === 0 och lägg granskningsbilderna efter kundens egna, under taket. rehost-remote-image.ts:190-225: spara med projectId och kategorin för projektets mediabibliotek, med fileType 'logo' för kind 'logo'.
- **Risk:** Räknas mot mediakvoten; hantera kvotfel utan att stoppa bygget.

### 5. Gör väntande bilder beständiga per chatt

- **Insats:** S. **Påverkan:** 2.
- **Varför:** De försvinner vid omladdning.
- **Hur:** openclaw-store.ts: spara carriedSourceImages i sessionStorage med nyckel per scopeKey, eller tagga mediaobjektet 'väntar på bygge' och läs in det när chatten öppnas.
- **Risk:** Liten.

### 6. Spara kundens intyg om återanvändning tillsammans med bilden

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Gör upphovsrättsansvaret spårbart.
- **Hur:** SourcePagePanel.tsx:138-150: skicka reuseAttested och originalbildens URL. upload-from-url/route.ts: kräv intyget när source är 'sajtagent-source' och spara det i tags/description (media.ts:92-121).
- **Risk:** Ingen DB-ändring om befintliga tags eller description används.

### 7. Efterkontroll: behåll bilden i kön om den inte kom in i koden

- **Insats:** M. **Påverkan:** 3.
- **Varför:** Annars visar systemet att bilden är levererad utan bevis.
- **Hur:** Efter finalize-version: jämför de bifogade bild-URL:erna som ska bäddas in (inte referensbilder) med genererade filer. Om en saknas: lägg en signal i det befintliga kvittot eller observatoriet och låt klienten behålla bilden i carriedSourceImages i stället för att släppa den vid onTurnAccepted (builder-send.ts:126, ChatInterface.tsx:1012).
- **Beror på:** Märk skärmbilder och Figma-render som referens
- **Risk:** Kräver att resultatet når klienten; håll det i befintlig ägare.

## Fynd och bevis

### Skärmbilder från inspektören (#1937, i prod) skickas till motorn med order att bäddas in

- **Allvar:** medel efter motgranskning (delvis). **Typ:** kontraktsbrott.
- **Bevis:** ChatInterface.tsx:755 sätter purpose 'inspect point …' på capture som user_file; ChatInterface.sajtagent.test.tsx:1824-1835 bevisar att bygget får den som attachment; request-metadata.ts:210-228 undantar bara variant-template-referenser. Repro (scratchpad repro.test.ts): buildUserPromptContent med capture ger '## Attached media (user-provided — use these exact assets) Embed each asset below using its EXACT URL … capture.png — purpose: inspect point'. Samma gäller purpose 'figma-reference' (ChatInterface.tsx:888).
- **Scenario:** Kunden markerar ett område och skriver 'Gör den markerade ytan större'. Motorn instrueras att bädda in skärmbilden med exakt URL och kan lägga in en skärmdump av sajten i sajten. Följden beror på modellen (antagande), men instruktionen är bevisat fel.
- **Motgranskning:** Kärnan håller vid HEAD 54423dc72: ChatInterface.tsx:748-757 lägger capturen i files som UploadedFile med purpose 'inspect point x=… y=…' och ChatInterface.sajtagent.test.tsx:1824-1835 visar att bygget får den som attachment. Servern filtrerar inte på purpose: handler.ts:156 normalizeRequestAttachments, sedan codegen-turn.ts:592-595 referenceAttachments och engine.ts:132 buildUserPromptContent. request-metadata.ts:210-213 undantar bara variant-template-referenser, så capturen hamnar under '## Attached media (user-provided — use these exact assets)' med 'Embed each asset below using its EXACT URL' (rad 226-228). Systemprompten förstärker detta: config/prompt-core/04-coding-direction.md:15 'Attached media wins (highest priority) … embed each asset'. Grep efter purpose-filter i src ger bara request-metadata.ts:78 (variant) och :319 (figma, men bara i summarizeDesignReferences, inte i embed-blocket). figma-reference (ChatInterface.tsx:888) träffas alltså också. Det som inte håller: (1) Felet kommer inte från #1937. `git show dae2cf967^:…/ChatInterface.tsx` har redan uppladdningen och purpose 'inspect point' (rad 701-724), och koden finns sedan 3e35054cd (2026-08-11). Embed-texten kom med #384 (c6979910c). #1937 lade bara till scope-ägarskap och Alina-routningen. Felet fanns före #1937, finns i master (origin/master request-metadata.ts:228, ChatInterface.tsx:742) och ligger utanför PR #1939. (2) Allvaret är för högt satt. Meddelandetexten säger samtidigt att det är en fokuspunkt (focus-point-prompt.ts:43,96: 'bildfil: <namn>' och 'Prioritera ändringar nära dessa punkter'), och purpose-strängen 'inspect point' syns i embed-blocket. Modellen får alltså motstridiga signaler, ingen entydig order. Det finns inget belagt fall där en skärmdump faktiskt bäddats in. Felaktig instruktion: bevisad. Skada för kund: antagande.

### Ingen kontroll att den burna bilden hamnar i koden; den släpps ur kön ändå

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** builder-send.ts:126 och ChatInterface.tsx:1012 släpper bilden när turen accepteras. Grep i src/lib/gen/{verify,stream,post-process,autofix} efter 'attachment' ger 0 träffar. PR-texten: 'Inte provat mot ett riktigt bygge'; rutan för oberoende review är inte ikryssad.
- **Scenario:** Modellen ignorerar bilagan eller lägger den på fel ställe. Kunden har sett 'följer med nästa bygge', bilden försvinner ur kön och ingen signal säger att den inte kom med.

### Bygge från skrivrutan tar med alla väntande bilder oavsett beställning

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** ChatInterface.tsx:904-905: utan preparedFill blir imageUrls = alla väntande bilder (known), och carriedSourceImagesForAgentOrder filtrerar bara bort order med 'inga bilder'. Repro: 'Byt telefonnumret till 08-123 45 67' ger COMPOSER_PICKS 1; 'Ta bort bilden i footern' ger orderExcludesPictures=false. Motorn får 'Embed each asset' (request-metadata.ts:228).
- **Scenario:** Kunden sparar en bild via Alina och skriver sedan 'Ta bort bilden i footern'. Bygget får den sparade bilden med order att bädda in den. Raden i skrivrutan visar det, men en vanlig kund läser den inte.

### Regeln för 'inga bilder' slår ut även en logga kunden uttryckligen bett om

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** source-page.ts:101-104,117: om orderExcludesPictures är sann blir resultatet [] även när Alina valt URL:en i sourceImageUrls. Repro: 'Lägg in loggan i sidhuvudet men inga foton' ger true. builder-send.ts:115 byter sedan ut den ovalda URL:en mot '[tidigare bild]' i ordertexten.
- **Scenario:** Kunden vill ha loggan men inga foton. Loggan följer inte med, adressen tas bort ur texten och motorn kan be om en ny uppladdning, precis det PR:n skulle stoppa.

### 'Läs en webbsida' tappar loggan om den ligger i <nav>, och sidfotsbilder

- **Allvar:** medel, inte motgranskat. **Typ:** bugg.
- **Bevis:** webscraper.ts:873 tar bort 'nav, footer' innan extractSiteImages körs (rad 891). Granskningen (webscraper.ts:727,783) behåller nav. Repro med <header><nav><img class=logo src=logo.png>: images = [favicon.svg (alt 'logo'), hero.jpg]. logo.png och footerbilden saknas. kind skickas inte vidare till gränssnittet (rad 894).
- **Scenario:** Hantverkarens logga sitter i navigationen, vilket är vanligt. Den syns inte i bildlistan, och bara favicon märkt 'logo' finns att välja.

### Väntande bild finns bara i minnet

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** openclaw-store.ts:254-264 (zustand utan persist); setScope nollställer carriedSourceImages (rad ~291). PR-texten erkänner det.
- **Scenario:** Kunden laddar om sidan mellan läsning och bygge. Raden 'följer med nästa bygge' försvinner och bilden når inte bygget. Den finns kvar i mediabiblioteket.

### Alinas val av bild beror på ett fält som saknas i action-exemplet; inget eval

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** edit-system-prompt.ts:37: start_build-exemplet saknar sourceImageUrls. Fältet beskrivs bara i source-page.ts:196. PR-texten erkänner att bilden inte följer med om modellen utelämnar fältet.
- **Scenario:** Kunden säger 'lägg loggan i sidhuvudet'. Alina startar bygget utan sourceImageUrls, bilden följer inte med och motorn ber om uppladdning igen.

### Kundens intyg 'Jag får återanvända bilden' sparas inte på servern

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** SourcePagePanel.tsx:216-219 är bara klientstate. upload-from-url/route.ts:58 tar inget intyg emot. Bara källsidan sparas, som description (route.ts:147, media.ts:115).
- **Scenario:** Vid en upphovsrättstvist kan Sajtmaskin inte visa vem som intygade rätten eller när, och inte heller originalbildens adress.

### Raderat mediaobjekt tar bort bilden från publicerad sajt

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** media.ts:194-208 raderar blobben utan att kontrollera användning. Genererad sajt pekar på blob-URL:en (project-scaffold.ts:135 remotePatterns).
- **Scenario:** Kunden städar mediabiblioteket efter publicering och sajtens logga eller hero-bild blir trasig. Felet fanns före PR:n.
