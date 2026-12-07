# H15: Kundunderlag: företagsuppgifter före första bygget, huvudhandling och varumärke

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 5 |
| Gäller | Wizard, startflöde, Deep Brief och projektportalen |
| Ägarbeslut | Nya ytor: typat fält för huvudhandling, SVG-loggor, geokodning och varumärkespaket (åtgärd 2, 4, 5 och 6). De väntar på ägarens uttryckliga OK enligt beslut N1 i masterplanen och `project-phase-priorities.mdc`; åtgärd 6 väntar dessutom tills provbyggena visar behov. Ordningen avgörs efter våg 1 och 2. Körningen och publiceringen i åtgärd 3 är betalda byggen i produktion och kräver ägarens mandat. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1964, mergad till `preview` (`0d095d418`). Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Företagsuppgifter före första bygget | Byggd | Frågeguiden tar valfri telefon, e-post, adress och öppettider. De sparas som projektets Företagsuppgifter före bygget, och Deep Brief läser dem som bekräftade. Misslyckas sparandet fortsätter bygget utan dem. |
| 2. Huvudhandlingen som typat fält | Återstår | Ny yta; väntar på ägarens OK (N1). |
| 3. Riktiga motorexempel på `/exempel` | Återstår | Betalda byggen och publicering görs av ägaren. |
| 4. Koordinater för kartan | Återstår | Ny yta; väntar på ägarens OK (N1). |
| 5. SVG-loggor | Återstår | Ny yta; väntar på ägarens OK (N1). |
| 6. Varumärkespaket | Återstår | Ny yta; väntar på ägarens OK (N1) och på att provbyggena visar behov. |

**Inte med i PR:n:** en påminnelse i fritextflödet efter första bygget och en miniguide för kostnadsfritt läge. Kontaktuppgifterna sparas medvetet inte i frågeguidens utkast i webbläsaren; ägaren avgör om de ska det.

**Uppföljning ur granskningarna:**

- Frågeguidens uppgifter ligger inte i `protectedContacts`, listan som säger åt LLM-verifieraren att behålla kundens kontaktvärden. Möjlig följdändring om verifieraren underkänner riktiga nummer.
- En genererad `lib/business-facts.ts` räknas fortfarande som bekräftad källa i H09:s kontroll (H09:s design).
- Kontaktkontrollen körs bara vid första bygget, som i H09.

## Mål

Kunden ska kunna lämna bekräftade företagsuppgifter och välja besökarens huvudhandling innan första bygget, och logga och färger ska följa med.

## Klart när

- Företagsuppgifter kan fyllas i före första bygget och läses av briefen.
- Huvudhandlingen (ringa, offert, boka) styr CTA-destinationen deterministiskt.

## Åtgärder

### 1. Koppla Företagsuppgifter till wizarden och Deep Brief före första bygget

- **Insats:** M. **Påverkan:** 5.
- **Varför:** Verifierade fakta och modulen som skrivs om vid deploy finns redan, men de används först efter första bygget och efter ett separat besök i portalen.
- **Hur:** Lägg valfria fält för telefon, e-post, adress och öppettider i prompt-wizard/steps/step-about.tsx. Validera dem med businessFactsInputSchema och PATCH:a /api/projects/[id]/preferences i handleWizardComplete (home-page-client.tsx:259-329). I create-chat-stream-post.ts laddar du loadBusinessFactsForProject före tryGenerateServerAutoBrief. Skicka en kort faktarad via variantHints eller ett nytt fält till buildBriefUserPrompt.
- **Risk:** Wizardsteget blir längre. Håll fälten valfria. Fritextflödet behöver en egen knuff efter första bygget.

### 2. Gör huvudhandlingen till ett typat fält som styr CTA-destinationen

- **Insats:** M. **Påverkan:** 3. **Ny yta; väntar på ägarens OK (beslut N1).**
- **Varför:** Idag är huvudhandlingen bara en etikett. En hantverkare behöver en tel:-knapp i hero och mobilen när telefonnumret är bekräftat, annars ett offertformulär.
- **Hur:** Lägg till primaryActionKind (call, quote, book, visit, buy, other) i siteBriefSchema och designPlan (build-spec/design-plan.ts:323-337). Mappa call till tel: från Företagsuppgifter, quote till kontaktsektionen och book till bokningsdossiern bara vid uttrycklig fråga. Rendera det i session-contracts och brief-visual-media.
- **Beror på:** Koppla Företagsuppgifter till wizarden och Deep Brief före första bygget
- **Risk:** Ändrar briefkontraktet: höj cacheversionen, och sparade briefar måste läsas tolerant.

### 3. Fem till tio riktiga och daterade motorexempel på /exempel

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Säljbevis från dagens motor väger tyngre än rekonstruktioner, och det mesta som behövs finns redan.
- **Hur:** Ägaren (eller agenten med Jakobs uttryckliga mandat för exakt körning) kör 5-10 korta beställningar med påhittade företag tydligt märkta som exempel och utan påhittade kontaktuppgifter, publicerar dem till *.sajtmaskin.se via ordinarie publicering och tar tumnaglar med thumbnail-rutten. Agenten bygger bara fälten och visningen. Lägg till fälten kind:'engine', order (ordagrant), builtAt och engineRef i ShowcaseSite (showcase-sites.ts:33-43). Visa ordern på kortet och uppdatera EXEMPEL_DISCLOSURE och exempel-content.test.tsx.
- **Risk:** Exemplen blir inaktuella när motorn ändras. Ange datum och kör om kvartalsvis. Låna inga riktiga varumärken.

### 4. Slå upp koordinater när beställningen skapas så att kartan får en markör

- **Insats:** M. **Påverkan:** 3. **Ny yta; väntar på ägarens OK (beslut N1).**
- **Varför:** 'Hitta hit' är standard för lokala företag. I dag ger en adress utan exakta koordinater ingen markör.
- **Hur:** Gör en geokodning en gång när ordern skapas, på servern (leverantören väljs av ägaren och kollas via Context7). Spara lat/lng i de delade företagsuppgifterna med källa och precision, och visa bara markören vid träff på husnummernivå. Mappen maplibre-map behöver inga ändringar: den tar redan emot verifierade lat/lng.
- **Risk:** Fel position är värre än ingen markör. Kräv hög precision och låt kunden kunna rätta.

### 5. Stöd SVG-loggor (sanera eller rasterisera till PNG)

- **Insats:** M. **Påverkan:** 4. **Ny yta; väntar på ägarens OK (beslut N1).**
- **Varför:** Många småföretag har SVG-logga; i dag kan den inte följa med alls.
- **Hur:** rehost-remote-image.ts:16-22 och media/upload/route.ts:72-80: tillåt image/svg+xml efter sanering (ta bort script, foreignObject, on*-attribut och externa href), eller rasterisera på servern (nytt beroende, ägarbeslut). Läs ut kind 'logo' även för .svg i webscraper.ts:68.
- **Risk:** SVG kan bära skript; servera alltid med rätt content-type från blob-domänen och bädda in via <img>.

### 6. Varumärkespaket per projekt: logga och färger i varje bygge

- **Insats:** L. **Påverkan:** 4. **Ny yta; väntar på ägarens OK (beslut N1).**
- **Varför:** Kunden känner igen sitt företag först när logga och färg följer med även i senare byggen, inte bara i första.
- **Hur:** Återanvänd det som finns: mediabibliotekets fileType 'logo', granskningens color_theme som themeColors och designPlan.assets. Lägg projektets valda logga och färger i follow-up-orkestreringens indata (follow-up-orchestration-input.ts:243 har redan themeColors). Låt 'Läs en webbsida' kunna föreslå färger från sidans CSS och theme-color.
- **Risk:** Nytt scope; bör vänta tills efter MVP om inte provbyggena visar att logga och färg tappas ofta.

## Fynd och bevis

### Företagsuppgifter går inte att nå före första bygget och wizardens bolagsprofil läses aldrig

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** BusinessFactsSection finns bara i portalen (src/app/projects/[id]/page.tsx:360-370). Wizarden POST:ar till /api/company-profile (home-page-client.tsx:269-295), men GET anropas aldrig i src. Fakta laddas till codegen (create-chat-stream-post.ts:960) men inte till Deep Brief (:513-522).
- **Scenario:** Hantverkaren går igenom wizarden men får ingen fråga om telefon. Första utkastet saknar telefon och kontaktlänk. Kunden måste själv hitta portalen, fylla i uppgifterna och publicera om.

### Besökarens huvudhandling är bara fri CTA-text och styr inte destinationen deterministiskt

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** brief.primaryCallToAction är fri text (site-brief-generation.ts:205) med default 'Get Started' i reservschemat (:342). Den går vidare till designPlan.primaryAction (build-spec/design-plan.ts:333-337) och till sectionNeeds som prosa (:55-57). Wizardens syften saknar 'ringa' och blir bara text (build-wizard-prompt.ts:95-99). primaryDossierId sätts bara i /demo, som ger 404 i produktion (src/app/demo/README.md:17).
- **Scenario:** Kunden vill att besökare ringer. Inget kopplar 'ring' till en tel:-knapp i hero och mobilen från Företagsuppgifter. Utfallet beror på modellens tolkning av en etikett.

### Exempelsidan visar inga riktiga motorresultat trots att grunden finns

- **Allvar:** låg, inte motgranskat. **Typ:** möjlighet.
- **Bevis:** showcase-sites.ts:1-8 och 45-174 är en statisk lista med externa länkar och rekonstruktioner. Det som behövs finns: published_slug och branded_domain i db/schema.ts, tumnagelrutten src/app/api/projects/[id]/thumbnail/route.ts och evalkörningen src/lib/gen/eval/runner.ts.
- **Scenario:** En potentiell kund kan inte se vad dagens motor faktiskt levererar av en tvåmeningsorder. Säljbeviset blir svagare än nödvändigt.

### Kartan behöver exakta koordinater och det finns ingen geokodning, så en vanlig adress ger ingen markör

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** data/dossiers/soft/maplibre-map/instructions.md:23-24: ange lng/lat bara om de är verifierade, annars visas adressen som text. Grep 'geocod' i src/lib ger bara site-brief-generation.ts:504 och follow-up-capability-vocabulary.ts:422 (där geokodning nämns som en framtida tjänst).
- **Scenario:** En restaurang skriver sin gatuadress och ber om 'Hitta hit'. Sajten får en kartsektion utan markör, eller bara adresstext, i en av de viktigaste sektionerna för lokala företag.

### SVG-loggor kan inte sparas på någon väg

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** rehost-remote-image.ts:16-22 och 135-138 tillåter bara jpeg/png/gif/webp; media/upload/route.ts:72-80 saknar svg; webscraper.ts:68 IMAGE_EXTENSION_RE filtrerar bort .svg i granskningsvägen; inget sharp eller resvg i package.json.
- **Scenario:** Kundens logga är logo.svg. Vid 'Läs en webbsida' blir det felet 'URL:en pekar inte på en tillåten bildtyp'. Granskningen hoppar tyst över den, och manuell uppladdning nekas. Sajten byggs utan riktig logga.

### Färger och logga har ingen gemensam kanal genom orderkedjan

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** PublicSourcePage (source-page.ts:41-46) saknar färger. Granskningens color_theme blir themeColors bara för init (create-chat-stream-post.ts:332). Granskningsbilder rehostas bara om kunden inte bifogat egna filer (create-chat-stream-post.ts:335) och sparas inte i mediabiblioteket (rehost-remote-image.ts:204-218, ingen saveMediaLibraryItem). Mediabibliotekets fileType 'logo' finns (media.ts:126) men byggmotorn använder den inte.
- **Scenario:** Kunden bifogar en egen bild i första bygget. Då hoppar motorn över granskningens logga helt, och senare byggen vet inte vilken logga eller vilka färger företaget har.
