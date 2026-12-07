# H11: Sajtagenten: läsa hela filer och agera på produktkontrollens fynd

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 2 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Produktion och preview |
| Ägarbeslut | Kodsökning med radnummer är en ny agentförmåga (bara läsning) och täcks enligt orkestratorns tolkning av ägarens ord i N1 (masterplanen). Ägaren kan stoppa den på PR:en. Standardval: produktkontrollens fynd startar ett bygge först efter kundens klick. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1957, mergad till `preview` (`2f99615be`). Produktionen fick ändringen i promoten #1995 (2026-12-07). Sajtagentplanens rad för steg 1a är inte uppdaterad.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. `read_files` med radintervall | Byggd | Stora filer klipps på hela rader med fortsättning. Filer som inte ryms listas som "Ej lästa". |
| 2. Kodsökning med radnummer | Byggd | `search_code`, högst 20 träffar, samma ägarverifierade hämtning som `read_files`. |
| 3. Fullständigt och prioriterat filmanifest | Byggd | |
| 4. Produktkontrollens fynd som diagnos | Återstår | Ett riktat `start_build` under ett pågående uppdrag kan i dag köras utan kundens klick (`agent-action-consent.ts`). Kräver egen PR med test för klickkravet. |

**Uppföljning ur granskningarna:**

- En rad längre än 6 000 tecken som inte stod först i rundan klipptes, och resten hoppades över (P2, påverkan 1). Rättningen finns i [H18](H18-uppfoljningar-ur-granskningarna.md) (#1968, U2).
- När filhämtningen misslyckas säger `read_files` fortfarande "Ingen av de begärda filerna finns i versionen". Rättat bara för `search_code`.

## Mål

`read_files` ska kunna läsa förbi tecken 6 000 med radintervall, och produktkontrollens fynd ska bli något Alina kan agera på.

## Klart när

- En fil på 11 000 tecken kan läsas i sin helhet över flera rundor; en åtgärd med start- och slutrad tas emot.
- Begärda filer som inte får plats i budgeten redovisas som utelämnade.
- Filmanifestet är fullständigt och prioriterat.

## Åtgärder

### 1. Ge read_files radintervall och korrekt fortsättning

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Fynd C och den tysta förlusten gör att Alina inte kan se nedre halvan av stora sidor. Där sitter kontakt och öppettider, det kunderna oftast vill ändra.
- **Hur:** text-field-actions.ts:98-102/395-411: lägg till valfria startLine/endLine per sökväg (eller {path,startLine}). read-files.ts: selectRequestedFiles skär per rad, filhuvudet visar 'rad a–b av N' och markören säger 'fortsätt med startLine=b+1'. Sökvägar som tappas på grund av budget eller taket på 4 läggs i en ny lista 'ej lästa' som syns i turen. navigation-system-prompt.ts:24-25: ta bort 'färre filer'-rådet och 'inte samma fil två gånger'. SajtagentProvider.tsx:495: skicka med intervallen. Testa fortsättning och tappade filer i read-files.test.ts. Behåll revisionskontrollen (SajtagentProvider.tsx:470-473).
- **Risk:** Turen måste hållas under transporttaket på 8 000 tecken; det befintliga testet på rad 80-104 låser det.

### 2. Lägg till kodsökning med radnummer i samma rundtak

- **Insats:** S. **Påverkan:** 3. **Ny yta (beslut N1).**
- **Varför:** Med sökning hittar agenten rätt fil och rad direkt i stället för att läsa i blindo med 7 200 tecken per runda.
- **Hur:** Ny åtgärd search_code {query, paths?} parsas i text-field-actions.ts. Klienten använder samma filer-API-hämtning som read_files (SajtagentProvider.tsx:463-479) och en ren funktion i read-files.ts som returnerar högst ~20 träffar 'sökväg:rad: utdrag'. Den delar READ_FILES_MAX_ROUNDS.
- **Beror på:** Ge read_files radintervall och korrekt fortsättning
- **Risk:** Låg. Bara läsning, och filerna är redan ägarverifierade.

### 3. Gör filmanifestet fullständigt och prioriterat

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Med taket på 16 filer i lagrad ordning kan agenten missa rätt komponent och får inte gissa sökvägen.
- **Hur:** resolve-file-context.ts:37-40: sortera så att app/**/page.tsx, layout och komponenter som sidorna importerar kommer först, och utelämna basfiler som tsconfig och eslint. server-context.ts:182: höj taket eller lista de övriga sökvägarna kompakt utan storlek. Rubriken på rad 222 ska säga 'visar X av N'.
- **Risk:** Systemprompten växer något; namn är billiga.

### 4. Låt produktkontrollens fynd bli diagnos i byggsammanfattningen

- **Insats:** M. **Påverkan:** 4.
- **Varför:** Det är det minsta steget mot undersök–ändra–prova med befintliga delar. Kvittona finns redan, och bygget plus efterkontrollerna kör om automatiskt på nästa version.
- **Hur:** post-build-repair.server.ts:58-98: läs även PRODUCT_POSTCHECK_SUMMARY_CATEGORY för samma filesRevision (customerRender och hero-media blocked) och formatera högst 8 rader. post-build-digest.ts:50 och :123-134: tillåt 'degraded' och 'blocked' med sådan diagnos, och låt Alina föreslå en riktad start_build (inte request_repair, eftersom felet inte är kod). Nästa version kör runVersionPostchecks (verify-run.ts:452) och sammanfattningen rapporterar utfallet. Bind till befintlig attempt- och duplikatspärr (post-build-repair.server.ts:16-32).
- **Risk:** Varje rättning är ett bygge som kostar krediter. Behåll en automatisk rättning per kundtur och kundens godkännande enligt befogenheterna.

## Fynd och bevis

### read_files kan aldrig läsa förbi tecken 6 000, och instruktionerna lovar motsatsen

- **Allvar:** medel efter motgranskning (delvis). **Typ:** kontraktsbrott.
- **Bevis:** read-files.ts:30, :93-96 (slice från 0), :106 TRUNCATED_MARK; text-field-actions.ts:395-411 (ingen offset i schemat); navigation-system-prompt.ts:24-25; edit-system-prompt.ts:77 (apply_quick_edit får bara använda text som agenten faktiskt sett). Repro med npx tsx: markören vid tecken 10 638 nåddes inte i någon av tre rundor
- **Scenario:** Kunden ber om ändrade öppettider eller telefonnummer i kontaktsektionen längst ned i app/page.tsx. Scaffoldsidorna är 8–11 kB (saas-landing 10 970 b). Alina ser bara de första 6 000 tecknen och svarar då fel eller gissar. En apply_quick_edit avvisas som no_match (quick-edit/apply.ts:216). Ändringen eskalerar då till ett fullt bygge som kostar krediter.
- **Motgranskning:** Kärnan håller vid HEAD 54423dc72. read-files.ts:30 READ_FILES_MAX_CHARS_PER_FILE = 6_000. :94-96 klipper alltid med slice(0, budget). Det enda anropet, SajtagentProvider.tsx:495, skickar inga limits. read_files-schemat (text-field-actions.ts:395-411) tar bara paths och reason, inte offset eller intervall. Ändå säger markören (read-files.ts:106) 'be om resten i en ny runda', och navigation-system-prompt.ts:24 säger 'be om färre filer per runda om du behöver hela innehållet'. Båda är omöjliga: taket per fil gäller oavsett hur många filer som begärs, och en ny begäran ger samma första 6 000 tecken. Prompten säger dessutom 'Be inte om samma fil två gånger' (:25). edit-system-prompt.ts:77 kräver att agenten bara använder text den faktiskt har sett. En ändringsfråga i en builderchatt med chatId får bara läget 'manifest' (chat-context-policy.ts:252-253, 271), så agenten har ingen annan väg till resten av filen. Tre scaffold-sidor ligger över taket: saas-landing 10 970 b, landing-page 8 662 b och portfolio 8 154 b (wc -c). Ingen av de sex PR:erna ändrar read-files.ts, navigation-system-prompt.ts eller edit-system-prompt.ts (git diff --stat origin/master HEAD). #1940 låter search_components dela de tre rundorna med read_files (SajtagentProvider.tsx-diffen), så läsbudgeten blir snarare mindre. Det som faller i failureScenario: en no_match eskalerar INTE automatiskt till ett fullt bygge som kostar krediter. engine-files-patch.ts:187-194 säger uttryckligen att no_match blir ett hårt fel utan fallback. OpenClawMessage.tsx:2291-2299 avvisar med describeQuickEditHardError och kvitterar 'rejected'. Ett bygge kräver att agenten själv föreslår start_build med kundens medgivande. Exemplet med kontaktsektionen är dessutom illustrativt: saas-landing/app/page.tsx har ingen contact-sektion (grep), och footern ligger i en separat komponent på 1,1 kB. Följden blir alltså ett felaktigt eller gissande svar, eller en avvisad snabbändring på stora filer. Det försämrar förmågan och är ett kontraktsbrott mellan prompt och verktyg, men det räknar inte pengar fel automatiskt och orsakar ingen dataförlust. Därför medel, inte hög.

### Begärda filer tappas tyst när teckenbudgeten tar slut

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** read-files.ts:87 och :99 bryter loopen utan att lägga sökvägen i missing; budget totalt 7 200 (rad 28-29, transporttak 8 000 i message-validation.ts:12); TURN_INTRO rad 105 säger 'innehållet i de filer du bad om'. Repro (repro-drop.ts): sex begärda filer, lästa page.tsx=6000 (klippt) och hero.tsx=1200 (klippt), saknade=[]; contact.tsx, footer.tsx, layout.tsx och om-oss/page.tsx nämns inte i turen
- **Scenario:** Alina begär page.tsx, hero.tsx, contact.tsx och footer.tsx (inom taket på 4). contact.tsx och footer.tsx kommer aldrig med och rapporteras inte som olästa. Modellen kan tro att den läst dem och dra slutsatser om kontaktvägen. Modulkommentaren rad 61-62 lovar att modellen inte ska tro att något lästs som inte lästs.

### Filmanifestet visar bara de 16 första filerna i lagrad ordning

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** server-context.ts:182 manifestFileLimit=16; resolve-file-context.ts:37-40 .slice(0,max) utan prioritering; finalize-merge.ts sorterar inte filerna; rubriken på server-context.ts:222 anger totalantalet; navigation-system-prompt.ts:26 'Använd bara sökvägar som står i manifestet'
- **Scenario:** En version med fler än 16 filer (16 basfiler i SCAFFOLD_BASELINE_FILE_PATHS, plus scaffold och komponenter, om de lagras i files_json) kan dölja t.ex. components/contact-section.tsx. Agenten får inte gissa sökvägar och svarar att filen inte finns, eller läser fel fil.

### Produktkontrollens och renderingens fynd når varken reparation eller Alinas åtgärder

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** verify-run.ts:452-478: verdict 'blocked' går vidare till kvalitetsgrinden utan reparationsväg. Bara byggfel vid preview-start triggar reparation (rad 386-396, 429-439). post-build-repair.server.ts:73-91 läser bara kategorierna preflight:quality-gate, quality-gate:verifier-blocking och preflight:issues. post-build-digest.ts:123-127: utan diagnos säger prompten 'Starta inget bygge… Svara utan action-block'
- **Scenario:** En sparad mobilversion saknar fungerande kontaktväg eller öppettider (fångas i customerRender). Versionen blir 'blocked' eller 'degraded', men Alina får ingen diagnos och får inte föreslå en riktad rättning. Kunden måste själv upptäcka och formulera felet. Loopen undersök–ändra–prova bryts vid prova.

### Byggmodellen får själv ingen återkoppling. Reparationen är ett separat anrop utan verktyg

- **Allvar:** låg, inte motgranskat. **Typ:** möjlighet.
- **Bevis:** engine.ts:207-220: en enda streamText med katalog- och integrationsverktyg. llm-fixer.ts:177-184: separat streamText utan tools med errors plus hela innehållet. manifest repairPolicies: syntaxFixPasses 4, serverRepairPasses 2, partialFileRepairMaxAttempts 2. quality-gate-checks.ts:60-61: design kör bara typecheck, integration kör typecheck+build
- **Scenario:** Typ- och byggfel rättas av reparationsmodellen (Sol som standard, Astra på Extra hög) som saknar byggmodellens resonemang och brief. Semantiska typfel i designläget släpps igenom som advisory utan reparation (quality-gate-checks.ts:284-297).
