# Kostnadsfri mail register

Sajtmaskins Postgres-databas är sanningskälla. `kostnadsfri_pages` är det
bakåtkompatibla företagsregistret; `kostnadsfri_mail_events` är den additiva
historiken med en rad per mejl. Historiska `post-scrape` och `render-mail-flow`
klassas inte om.

## Snabbspårets byggprojekt i företagsregistret

Inför sändning kan JakobScrape anropa `POST /api/kostnadsfri` med `x-api-key`,
företagsprofilen, `quickPreview: true` och
`quickMailTrace: { mailId, variant }`. `mailId` är utskickets 32 gemena
hextecken och `variant` är `rent` eller `animated`. Samma förberedelse för
samma inbjudan och mejl återanvänder länkarna. Ett uppföljningsmejl får ett eget id.
Finns företagsraden redan utan förslag, till exempel från en tidigare vanlig
inbjudan, förbereder samma `quickPreview`-anrop förslaget för den raden i stället
för att svara 409, så länge det är samma företag. Ett annat företag på samma slug
ger fortfarande 409.

- `quickMailUrl` är knappens och textdelens färdiga adress under `/q/`. Sedan
  2026-12-07 har den inget ägarfragment: länken ensam låter mottagaren öppna
  förslaget och starta bygget (beslut D1). Äldre länkar med `#demo=` fungerar
  som förut. Lägg inte till ett fragment själv.
- En okänd, utgången eller återkallad `/q/`-länk visar en kort svensk sida (404,
  HTML) som säger att länken inte längre fungerar och att ett svar på mejlet ger
  en ny länk. En okänd länk skriver inget. En giltig länk skriver sedan
  2026-12-08 en `klick`-rad i trattloggen efter omdirigeringen; ett fel där
  fäller aldrig omdirigeringen (se [Trattloggen](#trattloggen-sedan-2026-12-08)).
- `quickPreviewImageUrl` finns när en faktisk skärmbild är redo, eller när sidan har
  en uppladdad GIF. Den har en separat nyckel under `/q-image/`. Bildhämtning skapar
  varken klick, demokonto eller projekt.
- Mejlbild som GIF (sedan 2026-12-10): `PUT /api/kostnadsfri/<slug>/mail-gif` med
  `x-api-key`, `Content-Type: image/gif` och GIF-filen som rå kropp (GIF87a/GIF89a,
  högst 1 500 000 byte) sparar eller ersätter sidans GIF. Då svarar varje
  `/q-image/`-länk för sidan, gamla och nya, med GIF:en i stället för skärmbilden.
  `DELETE` på samma adress tar bort den; länkarna svarar då med skärmbilden igen. Har
  sidan ingen skärmbild svarar länken 404, och ett redan skickat mejl visar en trasig
  bild: ersätt hellre GIF:en än ta bort den efter utskick. En ersatt eller borttagen GIF
  kan visas i upp till en minut till. GIF:en hör till miljön den laddades upp i:
  produktionen har ett eget namnrum i bildlagret, staging och lokalt delar ett (de
  delar databas), så en uppladdning via staging eller lokalt visas aldrig i
  produktionens länkar och tvärtom. Ladda upp mot samma miljö som skickar mejlet. Svar: 401 fel nyckel, 404 okänd sida, 415 fel
  `Content-Type`, 413 för stor, 422 ingen hel GIF, 503 bildlagret otillgängligt.
- `quickPreviewImagePending: true` betyder att skärmbilden fortfarande förbereds på servern.
  Avsändaren kan vänta kort och göra ett omprov med samma mejl-id innan innehållet
  sparas för sändning. Den första giltiga knapplänken fungerar även om bilden uteblir.
- `quickPreviewUrl` är den längre reservadressen för samma förslag.
  Spara utskickets utfärdade adresser före SMTP så att ett återförsök använder samma innehåll.

Sedan 2026-12-06 förbereds ett förslag för varje inbjudan med igenkänd bransch,
inte bara för de tre fotomallarna. `industry` är fortfarande registrets etikett
som fritext; Sajtmaskin sorterar den till ett av tretton branschteman och visar
etiketten som den är. Sedan 2026-12-07 (beslut D7) får även `Övrigt` och en
saknad eller okänd etikett ett förslag i mejlvägen (`quickPreview`): ett neutralt
tema med samma registeruppgifter. `Lagerbolag` får som förut enbart den vanliga
inbjudan. Svaret har samma fält som tidigare, så avsändaren behöver inte ändras.

Företag som fått den vanliga inbjudan (länk och kod) får samma förslag efter rätt
kod: `POST /api/kostnadsfri/<slug>/verify` svarar då med `quickPath`. Det gäller
uppföljningsmejl och äldre utskick, och kräver ingen ny registrering. Den vägen är
kampanjens mätbas och ändras inte av D7: efter koden skapas ett nytt förslag bara
vid igenkänd bransch eller styrkt fotomall, annars får företaget guiden. Ett
förslag som redan är sparat visas som det är. Det gäller också ett neutralt
förslag som mejlvägen har lagt till när en befintlig inbjudan utan förslag
registrerades igen med `quickPreview`.

### Branschkontraktet med JakobScrape (sedan 2026-12-12)

Båda repona kör samma fixtur mot sin riktiga kod (kriterium B6): Sajtmaskin
`src/lib/kostnadsfri/__fixtures__/bransch-kontrakt.json` mot `prepareQuickSite`
(`bransch-kontrakt.test.ts`), JakobScrape `dashboard/lib/mail/fixtures/bransch-kontrakt.json`
mot `directThemeFor` och registreringens `industry` (`lib/mail/bransch-kontrakt.test.ts`).
Testerna jämför samma kontrollsumma; ändra fixturen bara i båda repona samtidigt.

| Indata (`industry`, verksamhet) | JakobScrape | Sajtmaskin, mejlvägen | Klassiska vägen efter koden |
|---|---|---|---|
| Känd registeretikett (51 st) | Planeras, `industry` skickas | Branschtemat | Branschtemat |
| `Övrigt` | Planeras, `industry: "Övrigt"` | Neutralt tema `original` | Guiden |
| Saknad etikett | Planeras utan `industry` | `original` | Guiden |
| Okänd etikett eller tom sträng | Registreringen stoppas (etiketten finns inte i registret) | `original` | Guiden |
| `Lagerbolag` i etikett eller verksamhet | Väljs bort, planeras aldrig | Inget förslag | Guiden |

Utanför kontraktet: Sajtmaskins fotomallar (kafé, barberare, vildmark) väljs
före branschtemat ur verksamhetstexten och letar inte efter lagerbolag. En känd
etikett kan därför ge en fotomall hos Sajtmaskin medan JakobScrape märker
kampanjen med branschtemat (till exempel `cafe` mot `mat`); fixturen undviker
de fallen. En rad som redan finns behåller sin sparade bransch också när ett
nytt mejl skickar en annan etikett. JakobScrape har ingen CI: dess test körs
med `npm test` för hand.

`GET /api/kostnadsfri` returnerar `pages[].quickBuilder` per företag.
Fältet kan saknas hos en äldre API-version. Värdet `null` betyder att
bygguppgifterna saknas eller att projektets bindning inte kan verifieras.

| Fält | Betydelse |
|---|---|
| `activated` | Grundversionen finns i den chatt och det projekt som bundits till inbjudan. |
| `completedEdits` | Antalet distinkta `quick_followup_1`–`quick_followup_3` som har förbrukat en fri ändring (`campaign_free_applied`) med revisionskvitto för en godkänd, befordrad motorversion i samma chatt. En pågående verifiering ger noll. En senare redigering av versionsraden bevarar kvittot för den redan förbrukade ändringen. |
| `mailMessageId` | Kampanjbindningens mejl-id med matchande SMTP-acceptans för företaget, annars `null`. |

En inbjudan utan aktiverat byggprojekt ger `{ "activated": false, "completedEdits": 0, "mailMessageId": null }`.
Själva aktiveringen sparar en grundversion och ger noll kodändringar.
Det äldre textverktygets sparade ändringar redovisas i `quick.edits`.

### Steg i direktlänksflödet

Från 2026-12-07 räknar förslagssidan som öppnats med mejlets korta länk
(27 tecken) `snabbvisning` och `alina` på sidans första statusanrop per
sidladdning, utan cookie-samtycke, och inte igen vid ett senare samtycke. Den
klassiska vägen (lösenord och kod, snabbförslaget med den långa nyckeln som
koden leder till, och mejlets längre reservadress `quickPreviewUrl`) räknas
exakt som förut: `snabbvisning` skrivs först när
besökaren har godkänt cookies, en gång per sidladdning, och aldrig utan samtycke.

Stegen nedan (beslut D6, 2026-12-07) skrivs som rader i `page_views` med
sökvägen `/kostnadsfri/<slug>/<steg>`. De skrivs bara av servern och
`/api/analytics` tar aldrig emot dem. `alina`, frågestegen, `bygge` och `byggstart`
bär bara det mejl-id som servern själv har verifierat ur mejlets korta länk, i
`page_views.referrer` (`kostnadsfri-klick/<variant>/<mailId>`); ett mejl-id som
webbläsaren skickar i en header sparas aldrig på dem. Hur stegen läses står
under [Stegen i registret](#stegen-i-registret-sedan-2026-12-07).

Räkna antalet olika mejl-id per steg, inte antalet rader. En länkskanner i en
mejltjänst som kör JavaScript kan öppna länken och skriva `snabbvisning` och
`alina`, och sidan begränsar upprepningar bara i webbläsaren (ett anrop per
sidladdning), så samma mejl kan ge flera rader.

| Steg | Betydelse och när det skrivs |
|---|---|
| `alina` | Alinas frågor visades för en sida som får starta bygget. Skrivs på sidans första statusanrop per sidladdning, bara när sidan öppnades med mejlets korta länk (27 tecken) och inget byggprojekt finns än. Statusanropet har ingen egen handling att dela transaktion med, så raden skrivs direkt efter svaret. |
| `fraga1-besvarad`, `fraga2-besvarad`, `fraga3-besvarad` | Frågan på plats 1–3 i den lista mottagaren såg besvarades med ett snabbval eller egen text. Skrivs i samma transaktion som `bygge`. |
| `fraga1-hoppad`, `fraga2-hoppad`, `fraga3-hoppad` | Frågan på plats 1–3 i den lista mottagaren såg hoppades över. Skrivs i samma transaktion som `bygge`. En fråga som lämnades orörd när bygget startades (kuben, 2026-12-09) skriver ingen rad: summan av `besvarad` och `hoppad` för en plats kan vara lägre än `bygge`. |
| `bygge` | Mottagaren tryckte på knappen som startar bygget, och den väntande engångsstarten skapades i samma transaktion som projektet, grundversionen och kampanjbindningen (kampanjkontot skapas strax före, i ett eget steg). Svaren tas bara emot från sidan med mejlets korta länk. |
| `byggstart` | Det första bygget efter Alinas start nådde servern: byggrutten tog emot turen i byggarens markörchatt och sparade kundens meddelande (sedan 2026-12-12; förut skrevs raden när byggaren hämtade starten). Skrivs en gång per start, i samma transaktion som kundmeddelandet, under inbjudans radlås och med korrelationen som sparades vid `bygge` (`addFirstBuildTurn`, anropad från `chat-message-stream/handler.ts`); går skrivningen inte att göra skrivs inte heller meddelandet, och bygget startar inte. Raden betyder inte att bygget lyckades. En start som hämtades före ändringen fick sin rad då och får ingen ny. |

Det första byggmeddelandet sätts ihop på servern när starten förbrukas och blir
kundens eget första meddelande i chatten, på förvalet Hög (`DEFAULT_MODEL_ID`;
ägarbeslut 2026-12-11, Mellan 2026-12-10–11). Det innehåller företagets
namn, bransch och ort och mottagarens svar (under en egen rubrik, citerade som
data; överhoppade frågor utelämnas). Meddelandet ber om en första version med
skissen som förlaga, inte om att bygga vidare på den.
Meddelandet innehåller aldrig registrets verksamhetstext, org.nr, e-post,
telefon, kontaktperson eller adress.
Källa: `src/lib/kostnadsfri/alina-start-prompt.ts`.

Ordet (ägarbeslut 2026-12-10): i kundens texter heter HTML-sidan före bygget
«skiss». Kontraktet säger på sina ställen «utkastet» om samma sida, och koden
behåller `draft`, `quickDemo` och `kostnadsfri_draft`
([glossaryn](../architecture/glossary.md), «Skiss»).

Första bygget är en riktig första generering (ägarbeslut 2026-12-08). Utkastet
sparas som chattens första version med `edit_kind = "kostnadsfri_draft"` och är
en förlaga för utseendet, aldrig kod att bygga vidare på
(`src/lib/kostnadsfri/draft-version.ts`, `resolveFollowUpPreviousBase`). Turen
körs därför med brief, scaffold, designriktning och byggblock, som ett vanligt
första bygge. Bygget är alltid en hemsida (ägarbeslut 2026-12-10): servern
sätter byggmetoden `kostnadsfri`, som sidan `/kostnadsfri` gör, så app-ord i
texten befordrar det aldrig till app. Servern lägger ett underlag till briefen och kodgenereringen, och
det sparas aldrig i chattmeddelandet: namn, bransch, ort, registrets
verksamhetstext och registreringsår (uppgifterna utkastet är gjort av), svaren,
de delar kunden valde i Alinas plan, och utkastets tema, rubrik, inledning,
erbjudande och färger (också för de tre fotomallarna). All företags- och
kundtext står citerad som data. Org.nr, e-post, telefon, kontaktperson, adress
och webbplats följer aldrig med (registrets adress är bara underlag för Alinas
analys i byggarens chatt, se «Registrets adress» nedan). Står en kontaktuppgift i registrets fria
verksamhetstext (e-post, webbadress, telefon, organisations- och personnummer,
gatu- eller boxadress) tas hela meningen med uppgiften bort, så varken en
etikett, ett namn eller en halv parentes intill den blir kvar. Står uppgiften i
textens enda mening finns inget kvar, och utkastets erbjudande görs då av
branschen. Det sker på ett ställe, `src/lib/kostnadsfri/contact-details.ts`:
före tolkningen till utkastets erbjudande, och för verksamhetstexten, rubriken,
inledningen, erbjudandet och svarsvalen i underlaget och i kundens första
meddelande, även för utkast sparade före ändringen. Årtal, belopp, mått,
klockslag, koder och vägnamn står kvar. Ett personnamn i en mening utan
kontaktuppgift känns inte igen. Ett vägnamn som också är ett vanligt ord
(«…vägen», «…leden», «…backen», «…torget») räknas som adress bara när numret
avslutar frasen eller följs av postnummer eller «i» och ett ord, som i regel
är en ort: «Lager på Hamnvägen 5 med 400 kvm» står kvar, medan «Lager på
Hamnvägen 5 i två våningar» rensas (hellre för mycket än en adress kvar).
Reglerna står först i underlaget, så en längdgräns aldrig klipper bort dem.
Källa:
`src/lib/kostnadsfri/campaign-first-build.ts` och
`src/lib/api/engine/chats/chat-message-stream/campaign-first-build-phase.ts`.

Bekräftade kontaktuppgifter (B9, dokument 06 §3, F25): telefon, e-post,
adress, öppettider och org.nr på sajten kommer bara från bolagets egna
Företagsuppgifter (`project_data.meta.business`), som projektets ägare sparar
genom `PATCH /api/projects/[id]/preferences`. Registret är aldrig en sådan
källa, och klientens text blir aldrig bekräftad fakta. Servern läser
uppgifterna för projektet i första bygget (`loadBusinessFactsForProject`) och
ger dem till briefen (märkta som bekräftade) och till underlaget, där
`confirmedFactsRule` bara namnger de bekräftade fälten: de ersätter delarnas
platshållare för samma fält, och som kodgenereringens block och briefen
lämnar regeln bort en kontaktuppgift eller öppettider som inte är bekräftade,
utan platshållare; utan bekräftad adress blir det ingen gatuadress och ingen
kartnål. Fasen läser uppgifterna en gång och ger samma värde till
kodgenereringens eget block, som också får modulen `lib/business-facts.ts`
som publiceringen skriver om från Företagsuppgifter. Har bolaget inget bekräftat
står regeln mot påhittade uppgifter och delarnas platshållare kvar som förut.
Registrets gata från Alina (samordnarens beslut 2026-12-12 på ägarens
delegation): spärren gäller det Alina för in, inte det kunden skriver. Den
prövar Alinas byggkommando (oredigerad ifyllning, `promptSource:
"openclaw-prepared"`, eller hennes byggorder `meta.buildOrder`), hennes
oredigerade text när bilder, en inspect-punkt eller en Figma-länk följer med
och de två kännetecknen faller bort (`meta.agentAuthored`: komposern sätter det
när rutan har exakt Alinas ifyllning kvar, bryggan för hennes kort och förslag
alltid, också `start_build` utan byggorder), kundens ja på hennes förslag i
komposern (ett ja eller «gör punkt 2» bygger hennes punkt med
`meta.agentAuthored`; grammatiken släpper ingen fri kundtext med, och fri
text går till Alina som vanligt), hennes
`request_repair` och reparation efter bygget (följdflödet) och hennes
snabbändring `apply_quick_edit` (`origin: "agent"` till `/quick-edit`).
Ursprunget kommer från klientens meta; det räcker, eftersom den enda som kan
förfalska det är kunden själv, vars egna ord ändå är tillåtna. Servern jämför
texten med exakt den gata den gav Alina för chatten
(`readCampaignRegisterAddress`), efter normalisering av skiftläge, blanksteg
och skiljetecken (å, ä och ö står kvar) och som hela ord. Står gatan där, har
kunden inte själv skrivit den i samma beställning (`originalCustomerPrompt`)
och har bolaget inte bekräftat samma gata i Företagsuppgifter, stoppas turen
med 409 `unconfirmed_register_address` före lås, krediter och generering
(snabbändringen före sparandet). Klienten avslutar beställningen utan spökrad
och visar beskedet: bekräfta adressen under Företagsuppgifter i projektet,
eller skriv adressen själv i chatten. Alinas byggkort visar samma klartext,
från samma källa (`UNCONFIRMED_REGISTER_ADDRESS_MESSAGE`). Kundens egna turer,
också en ifyllning kunden har ändrat och första bygget med kubens
fritextsvar, går igenom. Kvarvarande begränsning (granskarens fynd 2): när
en bild, en inspect-punkt eller en Figma-länk följer med en ifyllning, och när
turen saknar byggorder (också ja-svaret på ett förslag), saknas
`customerText`. Då stoppas Alinas text med gatan även om kunden nämnt gatan
för henne; kunden får beskedet och kan skicka adressen med egna ord. Vid ett läsfel (registret eller
Företagsuppgifter, `readBusinessFactsForProject` kastar) går turen igenom,
med en loggrad. En omskriven gata (en förkortning, ett annat nummer) känns
inte igen. Källa: `src/lib/kostnadsfri/register-address-guard.ts`,
`src/lib/api/engine/chats/chat-message-stream/handler.ts`,
`src/app/api/engine/chats/[chatId]/quick-edit/route.ts`,
`src/components/builder/chat/ChatInterface.tsx` och
`src/components/openclaw/builder-send.ts`.
H09 (`checkUnconfirmedContactFacts`) rapporterar telefon och e-post i första
byggets filer som varken står i beställningen eller i Företagsuppgifter; den
är rådgivande och känner inte igen gatuadresser. Uppgifterna ligger på
projektet, så de följer med när kunden sparar kampanjkontot (projektet byter
ägare men behåller sitt id). Källa: `src/lib/kostnadsfri/campaign-first-build.ts`
(`confirmedFactsRule`), `src/lib/projects/business-facts-loader.ts` och
`src/lib/gen/system-prompt/sections/business-facts.ts`.
Kan inbjudans skiss inte läsas (ett databasfel, eller en sparad skiss som inte
går att läsa eller beskriva) stoppas turen innan kundens meddelande sparas: 503
med `Retry-After` vid ett tillfälligt fel, annars 500, båda med
`code: "campaign_draft_unavailable"`. Stoppet räknas inte som kundens försök
och debiteras inte. Misslyckas briefen går bygget ändå, utan brief men med
underlaget. Pekar ingen inbjudan på chatten byggs turen som ett vanligt bygge
på meddelandet ensamt.
Den klassiska vägen (mejlets långa reservadress och koden) sparar utkastet som
`imported_repo` som förut och bygger vidare på det.

Utkastet kan inte repareras eller få integrationer: en sådan begäran mot
utkastet, eller i en chatt som bara har utkastet, får 409
`draft_needs_first_build` (`KOSTNADSFRI_DRAFT_NEEDS_BUILD`); byggaren visar
svarets `message` och läser `reason` som ett slutgiltigt nej. Återställer kunden
själv utkastet i versionshistoriken blir kopian en vanlig version som nästa
ändring bygger vidare på.

Alinas kub (ägarbeslut 2026-12-09): frågorna, stilen och planen ligger som
byggarens kub utvikt över utkastet, i samma ordning som
`src/components/builder/cube/cube-model.ts`: Alina överst, hennes högst tre
frågor (D2) och stilen runt om, ritningen med sajtens delar och byggknappen
underst. Alla sidor syns på en gång från 640 px; på mobil visas en sida i
taget i ett bottenark. Svaren tas i valfri ordning och går att ändra, och
bygget går att starta när som helst: en orörd fråga skickas inte, och Alina
väljer då själv. Sidan säger att utkastet är en ritning och att sajten byggs
från grunden. När bygget startar viks sidorna ihop till kuben i överlämningen.
Källa: `src/components/kostnadsfri/alina-cube.tsx`.

Stilen är byggarens eget stilval («Byggval Stil»: varm & lokal, affärsmässig,
uttrycksfull, redaktionell, minimalistisk) eller «Som skissen», som är
förvalt. Valet skickas som `start.style`; servern behåller bara sina egna id:n.
Det står i kundens första meddelande («Stil: …»), blir byggets
`styleChoiceHint` (som väljer designvariant, som i byggaren) och en regel i
underlaget. Utan val («Som skissen») är utkastet förlagan för utseendet
(`campaignDraftLeads`): underlaget beskriver dess färger, typsnitt (med
närmaste webbtypsnitt), huvudknappens färg (accenten, på den mörka layouten
den ljusa accenten), toppens upplägg, sektionernas ordning med rubriker och
bilder. UTSEENDET följer skissen där kundens svar inte säger annat; mallens
kodutdrag får forma komponenterna i sektionerna; vid krock vinner skissen om
utseende, sektioner och ordning. Kodgenereringen
får då också mejlets bild av utkastets första skärm (760×600, samma bild som
mejlet, `renderQuickDraftJpeg`) som referensbild, inbäddad som data och märkt
«do not embed». Mallen ur katalogen väljs som vanligt och dess kodutdrag går
med, men inte mallens bild och inte utdraget med globala stilar
(`subordinateTemplateToCampaignDraft`). Med en vald
stil leder stilen utseendet, ingen skissbild skickas, och skissens sektioner
och ordning gäller ändå (golvet nedan). Stilen visas inte när ingen fri ändring finns kvar,
eftersom inget bygge då startar. Källa: `src/lib/kostnadsfri/alina-style.ts`
och `src/lib/kostnadsfri/campaign-first-build.ts`.

Skissen är golvet för startsidan (ägarbeslut 2026-12-10: «Även då ska skissen
vara just en skiss. Den sajt som byggs ska likna den mycket, men vara betydligt
mer avancerad och djupgående än skissen.»). Underlaget räknar upp startsidans
sektioner i skissens ordning, oavsett stil: varje sektion i skissen blir kvar,
utom den vars del kunden kryssade ur på kuben (en del som var förvald men inte
valdes; underlaget nämner de urkryssade delarna). Kuben visar det som byggs: en
del som skissen har en sektion för är förvald (`alinaPlanSiteFor`,
`AlinaStart.planDraftParts`), och att kryssa ur den tar bort sektionen. Valda
delar som skissen saknar blir egna sektioner där de hör hemma (efter
erbjudandet, arbetssättet, platsen eller före kontakten). Utan val på kuben,
eller med ett sparat val som planen inte längre godtar, står planens låsta
delar ändå, som i varje val: startsidan och kontakt (`startPageFloor`). En
fotoskiss saknar kontaktsektion och får därför kontakt som egen sektion sist. Kopplingen mellan
skissens sektion och planens del är en fast tabell per tema och undertyp i kod,
utan ordlistor och utan textmatchning, och ingen del får två sektioner
(`src/lib/kostnadsfri/draft-floor.ts`). Varje sektion ur skissen behåller
skissens rubrik ordagrant, i alla teman och i fotomallarna. Underlaget räknar
upp kubens delar som kunden lämnat urkryssade, och bygget lägger inte till dem,
inte heller som nya sektioner, menypunkter eller länkar. Kundens bekräftade delar och funktioner styr
omfånget, inget antal (dokument 05 §3C, granskarbeslut 2026-12-12 på Jakobs
uttryckliga delegation, antaget av Jakob samma dag): underlaget kräver inget
antal sektioner, nya sektioner, interaktiva komponenter eller ord. Skissens
riktning står kvar, varje sektion får relevant innehåll och den komponent som
dess instruktion säger, varje beställd funktion ska fungera och djupet är
proportionerligt mot verksamheten och valen, så att sajten blir tydligt mer
utarbetad än skissen men ingen kopia av den. Varje sektion som står är en
riktig sektion: rubrik, kort inledning och en egen komponent med verklig
uppbyggnad, aldrig en eller två meningar (`SECTION_STRUCTURE_RULE`, ett golv per
sektion, inget antal). En sektion utöver listan läggs
bara till när kundens val eller verksamheten motiverar den, och aldrig som
utfyllnad (`FIRST_BUILD_DEPTH_RULES`, `EXTRA_SECTION_RULE`). Inget provbygge
kördes för ändringen; om första sajterna blir för tunna syns först i ett bygge
som ägaren startar. Djupet kommer från
uppbyggnad och funktion, aldrig från påhittade uppgifter: reglerna mot
påhittade fakta står kvar ordagrant, och en saknad uppgift blir en tydligt
märkt platshållare eller text som är sann utan företagsuppgifter. Första
bygget i kampanjen får ett eget mjukt tak på 20 filer med en komponentfil per
sektion (`CAMPAIGN_FIRST_BUILD_SURFACE_FILES`, `parsedMeta.campaignFirstBuild`
som bara fasen sätter). Taket är inget mål: filerna följer de sektioner och
funktioner som behövs. Alla andra byggen, uppföljningar och reparationer har
dagens filyta.

Kubens bokningsdel («Boka ett möte», «Boka en tid» och liknande) är en
bokningsförfrågan (dokument 05 §3B och F17): ett formulär i demoläge utan
påhittade tider (`alina-plan.ts`, delen `bokning`). I kampanjens första bygge
väljer knappordet därför inte Cal.com-blocket; motorn räknar bokning som
spekulativ tills kunden uttryckligen beställer leverantören (Cal.com, ett
bokningssystem, en bokningskalender, kalender- eller livebokning) eller väljer
blocket i katalogen (`ordersHostedBooking`, `resolve-base.ts`); ett negerat
Cal.com och ett system kunden redan har («… som bokningssystem») är ingen
beställning. En bokningsdel som kuben förvalde och kunden kryssade ur når
motorn som byggvalets bortval (en del som aldrig var förvald är inget bortval)
(`initBuildChoices.excludedDossierIds`, `alinaPlanUntickedCapabilities`), så
blocket installeras inte ens när meddelandet har bokningsord. Den vanliga
byggaren utanför kampanjens första bygge är oförändrad.

Skissens öppning leder första bygget (FOTO, ägarbeslut och samordnarbeslut
2026-12-10). Har skissen foton (fotomallarna kafé, barber och vildmark) får
första byggets version samma fotofiler som utkastets version
(`public/bilder/foto-1.webp` i öppningen, `foto-2.webp` bredvid erbjudandet,
samma byte). Servern gör dem ur det sparade utkastet (`quickDraftPhotos`,
`parsedMeta.campaignDraftPhotos` som bara fasen sätter; en begäran kan inte
ange filer eller innehåll), och underlaget ger kodgenereringen deras sökvägar,
platser och alt-texter. Ordningen för bilder: kundens egna bilder först
(designreferenser och valt öppningsfoto), sedan skissens foton; ingen
AI-bild, ingen platshållare och inget stockfoto i deras ställe. Skissen anger
ingen fotograf; bygget får samma rad om fotona som skissens sidfot («Fotografierna
är genrebilder.», ingen rad för demobolaget) och ingen fotografrad. Enligt
källkommentaren i `src/lib/kostnadsfri/quick-site.ts` kommer fotona från
Unsplash (vanliga foto-id, inte Unsplash+), och Unsplash-licensen kräver ingen
källhänvisning. Har skissen en ritad öppning ritas den om som i skissen. I båda
fallen beställs ingen AI-bild för öppningen i kampanjens första bygge
(`campaignFirstBuild`): prompten får ingen fotoplats, så förhandsbilden startar
inte, och finaliseringens bildsteg får ingen AI-bild, begär inget motiv för
öppningen och fyller inte en hero-platshållare på startsidan med ett stockfoto
(FOTO F2; kundens eget öppningsfoto går fortfarande först, och platshållare
längre ner fylls som förut). En binärfil (bild, typsnitt, annat som lagras
base64) visas för modellen som en rad med sökväg, typ och storlek, aldrig med
sitt innehåll (FOTO F1, samordnarbeslut 2026-12-11), i kodgenereringen,
granskningen och alla reparationer (också eskaleringen vid syntaxfel i den
sammanfogade versionen och återskapandet av startsidan,
`keepFilesHiddenFromModel`) och i Alinas hela kod («läs koden»). Taket för
Alinas hela kod räknar raden, inte filens innehåll, så fotona tränger inte
undan koden (FOTO A2). Undantag tills vidare: Alinas verktyg `read_files` och
`search_code` (`src/lib/openclaw/read-files.ts`) läser en begärd fil som text,
så en binärfil kan ge Alina upp till 6 000 tecken base64 per fil och 160 per
sökträff (FOTO N2, öppen). En modells eko eller text på raden är ingen ändring
och filen behåller projektets egna byte, och skriver en modell en fil på en
binärfils sökväg i en uppföljning behåller versionen basens byte.
Snabbändringsvägen (`POST /api/engine/chats/[chatId]/quick-edit`, som Alinas
`apply_quick_edit` använder och som med befogenheterna på körs utan klick)
skriver aldrig text över en binärfil: Alinas förfilter ger inget kort, och
servern (`applyQuickEdits`) nekar `replace_content` och `replace_text` på en
binärfil för alla anropare med orsaken `binary_file` och ett svenskt besked
(FOTO A1). I en
uppföljning är fotona vanliga filer i basversionen; sidan kan peka på en annan
bild (ändrad `src`, eller en uppladdad bild), och en bild kan tas bort med
`delete_file`. Källa: `src/lib/kostnadsfri/quick-builder-files.ts`,
`src/lib/kostnadsfri/campaign-first-build.ts`,
`src/lib/gen/stream/finalize-merge.ts`,
`src/lib/gen/stream/finalize-preflight/runner.ts`,
`src/lib/openclaw/resolve-file-context.ts`,
`src/lib/openclaw/quick-edit-action.ts`, `src/lib/gen/quick-edit/apply.ts`,
`src/lib/gen/context/non-text-file.ts` (`isNonTextContentFile`,
`nonTextFileView`) och `src/lib/gen/post-process/image-materializer.ts`
(`draftOpening`).

Utkastets utseende (arbetslistans rad 11, steg 1): ett tema-utkast har sex
utseenden, tre layouter (ljus, mörk, bred) gånger temats två färgsättningar.
Stilsidan visar dem under stilvalet, och när kunden tittar på utkastet står de
bredvid det. Ett val ritar om utkastet i webbläsaren med samma innehåll, och
utkastets eget utseende är förvalt. Valet skickas som `start.look` och sparas i
`extra_data.quickStart.look` bara med mejlets korta nyckel, bara för ett
tema-utkast och bara när det skiljer sig från utkastets eget. Byggarens
startfiler och första byggets designreferens följer valet; det sparade
förslaget behåller sitt eget utseende. Temat är branschen och byts inte, och
ett fotomallsutkast (kafé, frisör, vildmark) har inga utseenden. Utseendena
visas inte när ingen fri ändring finns kvar. Källa:
`src/lib/kostnadsfri/draft-look.ts`.

Alinas råd och frågor under bygget (ägarbeslut 2026-12-09, två rader):
medan det första bygget pågår i byggaren visar Alina ett kort med råd om
affären i stället för att byggaren bara säger att den arbetar: vad som brukar
avgöra om sajten ger kunder, utifrån vad företaget ville att besökarna ska göra
och vilka delar som valdes, och att resultatet är en startpunkt. Hon ställer
också korta frågor om affären, en i taget, och varje fråga går att hoppa över:
först vad sajten ska hjälpa till med (fyra mål), sedan högst fyra till ur
planens delar: vad som säljer mest (i delens ord: tjänster, utbud, sortiment),
vilka kunderna är (privatpersoner, företag, båda eller egna ord), orter när
«Var vi arbetar» finns, öppettider när «Hitta hit och öppettider» finns, och
sist telefon och e-post. Finns både orter och öppettider utgår frågan om
kunderna. Förslagssidans frågor ställs inte igen. Under bygget står frågan
först i kortet, före råden, och kortet säger att bygget som pågår redan har
sina instruktioner. När den första versionen finns blir alla svar ETT förslag
på första ändringen («Det här blir er första ändring»): målets mening och en
rad per svar, sist «Behåll resten av sajten som den är.» Kunden skickar det
själv med ett tryck; det räknas som en vanlig ändring. Inget skickas av sig
självt, och under bygget finns ingen knapp att skicka med.

Råden och frågorna är fast manus utan modellanrop och utan kostnad, byggt av
planens delar och svarens id:n: aldrig registeruppgifter (D3), och inga siffror
utlovas. Kundens egna svar (högst 200 tecken per svar) är kundens ord om sitt
eget företag och hamnar bara i kundens eget meddelande till byggaren: de
stannar i webbläsaren (`sessionStorage`, bara fliken, högst två timmar från
att kortet visades; svar och omladdningar förlänger inte tiden) tills
kunden trycker, och går aldrig till servern före det, till analyshändelser,
till loggar eller till Alinas röst. Servern lägger guiden i byggstartens svar
(`guide` i `POST /api/kostnadsfri/quick-start`); byggaren sparar guiden och
svaren i fliken, så en omladdning under bygget tappar dem inte. En guide som
lästs tillbaka efter en omladdning räknar en nyare version än utkastet som det
färdiga bygget när byggaren inte är låst. Kortet tiger när bygget inte kom i
gång eller inte gav någon ny version, eftersom chatten då redan har sagt vad
som hände. Rådet om målet och målet «Fler bokningar» utgår om kunden tog bort
målets egen del ur planen. Skickaknappen följer byggarens lås, som
skrivfältet. När kunden skickar förslaget eller en egen ändring efter bygget
tas kortet bort ur sidan och fliken; nekas turen innan något skrivits visas
kortet igen med svaren. Källa: `src/lib/kostnadsfri/alina-build-guide.ts`,
`src/lib/kostnadsfri/alina-build-guide-store.ts` och
`src/components/kostnadsfri/alina-build-guide-card.tsx`.

Kortets frågor med röst (J2, samma ägarbeslut): står byggkubens scen med Alina
framme på Chatt läser hon frågan kortet står på, och när förslaget finns att
första versionen är klar, men bara när kunden har slagit på rösten med scenens
reglage och scenen syns. Med rösten av, med scenen nedfälld eller dold, eller
med kortet hopfällt står allt bara i text. Råden, kundens svar och förslaget
läses aldrig upp, och en fråga som stod i kortet när scenen startade sägs inte.
Talrutten bygger om guiden ur det servern sparat (`extra_data.quickStart` och
utkastet) och godkänner för kampanjlänkens pass bara de raderna, för sidans
eget första bygge och högst två timmar efter byggstarten; allt annat nekas
före debitering. Varje uppläst rad debiteras sidans dygnstak, som förut.
Inloggade konton som `ALINA_AVATAR_AUDIENCE` släpper in talar som förut, på
kontots tak; med `accounts` gäller det också kampanjkontot i byggaren. Medan
scenen syns för kunden lämnar kortet sitt porträtt. Källa:
`src/lib/kostnadsfri/alina-build-voice.ts` och `src/app/api/alina/[...path]/route.ts`.

Alinas byggplan (ägarbeslut 2026-12-08): när ett bygge kommer att starta visar
Alina på ritningens sida vilka delar sajten får, förvalda efter branschtema,
skissens sektioner och svaret på vad besökarna ska göra. Kunden tar bort eller lägger till med ett
tryck; startsidan och kontakten finns alltid med. Planen är fast per tema och,
där temats egen plan inte passar, per undertyp (`tema/variant`, till exempel
`utbildning/bemanning`), utan modellanrop, som frågorna (D2). Valet skickas som `start.sections`. Servern
bygger samma plan igen och behåller bara dess egna id:n; ett val med okänt id
släpps helt och bygget går utan plan; detsamma gäller ett sparat val som
namnger en del planen inte längre har. Etiketterna står i kundens första
meddelande («Sajten ska ha: …») och delarnas instruktioner i byggets underlag.
De delar kuben förvalde och kunden kryssade ur står i samma meddelande som
uttryckliga bortval («Vi har valt bort: … Inga avsnitt, menypunkter eller
länkar för dem.», `alinaPlanUntickedLabels`; en del som aldrig var förvald är
inget bortval), och förifyllningen av förberedelsens utkast lägger dem under
`requirements.exclude` (pilot 1 fynd 1, 2026-12-14).
En del blir ett avsnitt på startsidan. Första bygget gör en sida som standard
(`DEFAULT_FIRST_BUILD_PAGE_COUNT`, ägarbeslut 2026-12-10,
`src/lib/gen/route-plan/page-ceiling.ts`): väljer kunden fler delar än så säger
planen att första bygget gör startsidan och att övriga delar blir avsnitt på
den och sparas som förslag på egna sidor, och byggets underlag säger samma sak,
så att ingen vald del faller bort. Varje vald del utom startsidan sparas som
sidförslag med planens svenska namn och beskrivning (`alinaPlanPageTopics`,
`parsedMeta.pageTopics`). Inget sidantal skickas, så scaffoldens obligatoriska
sidor (till exempel `/login`) läggs ovanpå den enda sidan.
De valda delarna blir hela avsnitt på startsidan, inte korta. Utan valda delar
får kampanjens första bygge inte heller ruttplanens korta avsnitt för sidor som
sparas till senare (`suggestedPagesSource: "campaign"`). Kortet har ingen
ruta för en sida längre: med en sida som standard ändrade den inget kunden
kunde märka (#2165, 2026-12-10). Servern tar fortfarande emot
`start.onePage: true` från äldre klienter, sparar den i
`extra_data.quickStart.onePage` och bygger den som strikt sidantal 1
(`pageCountHint`), vilket ger samma plan som standarden.
Medan byggaren öppnas visar sidan en överlämning med planen och att första
versionen är en ren startpunkt. Källa: `src/lib/kostnadsfri/alina-plan.ts`.
Alinas bild på kuben är en liten stillbild (`public/images/alina-portratt.webp`),
öppen för alla som har sidan; hennes scen med röst ligger kvar bakom spärren i
`src/proxy.ts` (H30). I frågan om vad besökarna ska göra är temats första
handling märkt «Alinas förslag» (`suggestedChoiceId`): ordningen är temats
egen, aldrig en gissning om företaget.
Under hälsningen visar Alina vad hon vet ur registret, så som utkastet visar
det: bransch, ort, registreringsår och verksamhet (`AlinaIntro.facts`), aldrig
organisationsnummer, adress eller kontaktuppgifter, och inte utkastets
platshållare när registret inget säger.
Kontaktpersonens förnamn används bara i Alinas hälsning på mejllänkens sida när
`ALINA_AVATAR_AUDIENCE` innehåller `campaign` (H30 PR B), aldrig i byggprompten.
Källa: `alinaContactFirstName` i `src/lib/kostnadsfri/alina-questions.ts`.

Registrets adress (ägarbeslut 2026-12-12) är källmärkt underlag för Alinas
analys i byggarens chatt och når ingen sajt, skiss eller hälsning av sig själv.
Servern läser gata, postnummer och ort ur inbjudans profil för den
ägarverifierade chatt som byggarmarkören pekar på, bara för kontot som inbjudan
är bunden till och under samma villkor som skissen läses, aldrig ur
klientens kontext (`readCampaignRegisterAddress`). Bindningen är kampanjkontot
tills bolaget sparar det och bolagets eget konto efter, eftersom sparandet
flyttar den med projekten; läsningen fortsätter alltså efter sparandet
(dokument 06 §3, kontinuitet; agentens val 2026-12-12, se beslutsregistret).
Varje inloggad ägares tur prövar därför bindningen med en indexerad fråga, och
ett konto utan bindning får ingen adress. Det gäller hur inbjudans
byggare än öppnades: med mejlets länk eller den klassiska vägen med lång nyckel
eller lösenord (markören utan `origin`), eftersom det är samma inbjudan, samma
registeruppgifter och samma kontobindning (samordnarens beslut 2026-12-12).
Den klassiska lösenordssidan själv är oförändrad. Ingen adress vid c/o, box
eller postlåda, lägenhetsnummer (också fyra siffror efter gatunumret), våning,
en gata där delen före första kommat saknar siffra (ett namn som c/o utan
markör), en saknad del, en gata utan nummer eller ett felformat värde, så långt
formerna går att känna igen (`registerAddressForAnalysis`). Filtret känner igen
former, inte hem: mellan ungefär hälften och sju av tio av de godkända
adresserna är också en styrelseledamots egen adress (mätt på lokala leads
2026-12-12). Därför är adressen bara underlag för analys. Ändringen lägger den
inte på någon sajt av sig själv; vad Alina säger om den styrs av regeln nedan,
och Alinas byggkommando, reparation och snabbändring med gatan stoppas av
servern tills bolaget bekräftat den i Företagsuppgifter, medan kundens egna
ord går igenom (se Registrets gata från Alina ovan). Alina
får den som bolagets registrerade adress, inte bekräftad av bolaget, inte en
besöksadress och möjligen ägarens bostad, med regeln att hon inte lägger den på
sajten eller som kartmål, i ett byggkommando eller i ett förslag, och att hon
ber kunden bekräfta besöksadressen under Företagsuppgifter, eller skriva
adressen själv, om kunden vill visa den (`openClawRegisterAddressLine`).
Röstspåret får den inte, och telefon och e-post följer inte med. Textspåret
skickar ingen samtalsnyckel, men varje anrop körs som en vanlig agentkörning,
och gatewayns konfiguration behåller sessionstranskript i upp till 14 dagar
eller 500 poster (`session.maintenance` i `infra/openclaw/generate-config.mjs`),
så adressraden ligger troligen på gatewayns disk lika länge som annan kontext i
turen; det är inte kontrollerat på disken. Källa:
`src/lib/kostnadsfri/company-profile.ts`,
`src/lib/db/services/kostnadsfri-quick-start.ts` och
`src/lib/openclaw/server-context.ts`.

Kostnadsskydd (beslut D5): gäller byggare som öppnats med mejlets egen
direktlänk. Gratisbyggen stoppas efter tre misslyckade gratisförsök per
inbjudan och när `KOSTNADSFRI_DAILY_FREE_BUILDS` kundturer har gjorts under det
svenska dygnet, för alla inbjudningar tillsammans (se [ENV.md](../ENV.md)).
Misslyckat är en kundtur i byggarens chatt som inte slutade i en sparad
gratisplats: avbrutna och misslyckade byggen, en version som lämnade tillbaka
platsen, men också svar på en integrationsfråga och betalda turer. Skyddet kan
alltså ta slut på gratisändringarna tidigare, men det stoppar aldrig ett betalt
bygge. En version som väntar på verifiering håller sin plats och räknas inte.
En tur som misslyckades på grund av oss räknas varken mot de tre försöken eller
mot dygnstaket (Jakobs beslut 2026-12-10). Dygnstaket ger bara tillbaka turer
som började samma svenska dygn: en tur som släpptes in före midnatt och
misslyckades efter räknades aldrig det nya dygnet. Det gäller leverantörsfel, slut
kvot, timeout och kapacitetssvar (`providerFault`) och ett undantag som kastas i
strömmen eller i finalize, också i reservförsöket, från vår infrastruktur
(`isOurFault` och `isInfrastructureError` i `provider-error-messages.ts`).
Felkedjan är felet och det det bär: `cause` och, för AI SDK:ns `RetryError`,
försöken i `lastError` och `errors`. När OpenAI svarar 429 eller 5xx tre gånger
när strömmen startar bär bara försöken status, så det är de som gör turen till
ett leverantörsfel. Är något försök vårt blir turen vår, också när det sista
var ett kundfel utan mappad kod; den riktningen är medvetet generös mot kunden.
Varje länk i felkedjan prövas så här:
1. OpenAI:s `APIConnectionError` (och `APIConnectionTimeoutError`) känns igen på
   klassen.
2. Har länken en kod avgör koden, aldrig texten. Socket- och nätverkskoder är
   våra. Av Postgres felkoder (SQLSTATE) är anslutning och trängsel
   (`TRANSIENT_PG_CODES` i `transient-error.ts`: klass 08, deadlock, för många
   anslutningar, avstängning, låstimeout) våra, liksom klasserna 28 (inloggning
   nekad, till exempel ett bytt lösenord), 3D (databasen saknas), 3F (schemat
   saknas), 42 (schema och
   behörighet, till exempel 42703 och 42P01), 53 (resurser), 57 (till exempel
   statement timeout), 58 (I/O) och XX (internt fel), och 25006 (databasen är
   skrivskyddad, till exempel efter en failover). Ingen SQL-identifierare i
   genereringens skrivningar kommer ur modellens text, så schemafel är vår drift.
   23505 (unik krock) är också vår: varje unik nyckel som genereringen skriver
   bär ett värde vi väljer, till exempel versionsnumret i `engine_versions` som
   räknas i SQL med `ON CONFLICT DO NOTHING` och omförsök (`versions.ts`),
   uuid-id:n, `generation_billings` per version och kampanjplats, och jobbens
   lås- och claim-nycklar. Modellens innehåll ligger aldrig i en unik kolumn, så
   en unik krock är vårt eget lopp. Övriga koder är inte våra: datafel som
   22021, 22P05, 23514 och 54000 kan komma ur det modellen skrev.
3. Undicis `TypeError("fetch failed")` känns igen på klass och exakt text.
4. Bara en länk utan kod, och aldrig Drizzles `DrizzleQueryError` (vars text bär
   frågans parametrar, alltså modellens innehåll), prövas mot texten. Det sker
   med `startsWith` på de exakta början av pg:s och pg-pools egna fel
   (`timeout exceeded when trying to connect`, `Connection terminated`,
   `Cannot use a pool after calling end on the pool`, pg:s två SSL-fel med
   flera) och «Database not configured.».

Samma regel gäller ett fel i modellanropet som pipelinen rapporterar som en
`error`-händelse, till exempel `fetch failed` vid alla tre försöken när
strömmen startar eller ett socketfel mitt i strömmen: `providerErrorPayload` i
`stream-format.ts` skickar då `infrastructureFault`, och strömmen räknar turen
som vår. Krediterna styrs som förut bara av `providerFault`.
`isTransientDbError` är oförändrad och styr bara läsroutrarnas 503.
Strömmen märker en sådan tur
med en misslyckad rad i `engine_generation_logs` som börjar med
`OUR_FAULT_LOG_PREFIX`, och båda räknarna drar av de raderna. Kundens egna
misslyckanden räknas som förut: för lång beställning, avklippt svar, en modell
som inte svarade, en avbruten tur, en version som lämnade tillbaka platsen och
ett fel där finalize underkänner modellens svar (till exempel ett byggblock som
inte kunde verifieras i resultatfilerna), också när en delversion sparas efteråt.
Ett annat undantag i vår kod som inte är databas eller nätverk räknas också som
kundens tur.
Gratis gäller bara Låg, Mellan och Hög, och sedan 2026-12-07 på alla vägar:
kreditgrinden skickar körningens nivå till kampanjpolicyn, och i en byggare från
mejlets direktlänk lämnar uppföljningsströmmen dessutom kampanjen utanför
grinden (`kostnadsfriQuickTierLocked` i `chat-message-stream/handler.ts`). Extra
hög blir ett vanligt betalt bygge och tar ingen gratisplats; ett osparat
kampanjkonto får kreditavslaget. När taket nås kommer
mottagaren ändå in i byggaren med sitt utkast, och starten väntar kvar: öppnar
mottagaren mejlets länk igen senare, medan förslaget gäller, leder «Fortsätt där
ni slutade» till byggaren med samma oförbrukade start, som då körs. Om byggarens första
sändning inte kommer i gång lämnas starten tillbaka och kan köras igen; `byggstart`
skrivs när bygget når servern, i samma transaktion som kundmeddelandet och en
gång per start. Den klassiska vägen, även snabbförslaget
efter lösenordet och mejlets längre reservadress `quickPreviewUrl`, räknas inte
och stoppas inte av taket eller försöksspärren; bara nivåregeln gäller där.

Återinträde (ägarbeslut 2026-12-07): när byggaren har öppnats från förslaget
leder mejlets korta länk, den långa reservadressen och länk med kod tillbaka
till samma projekt i byggaren, även efter förslagets tidsgräns och efter
inbjudans slutdatum (`readQuickDemoForReentry`, `getKostnadsfriReentryProject`).
Då visar förslagssidan bara läget och «Fortsätt i byggaren» (mejlets korta länk
går direkt vidare när ett bygge finns, se Återbesök nedan); textändringar,
nedladdning (tillståndet svarar `live: false`, så knappen visas inte), en
väntande start och nya gratisändringar ges inte. Bildlänken i
mejlet slutar gälla som förut. Ett förslag som aldrig öppnade byggaren ger
samma svar som förut. Har kontot sparats öppnar länken ingen byggare; förslagssidan
visar då samma besked som före tidsgränsen (sajten finns under Projekt efter
inloggning), och koden ger `claimed` före slutdatum. Guidens gratisbygge och
ändring slutar med inbjudans slutdatum; koden leder efter det tillbaka till
projektet men ger inget gratisbygge. En inbjudan som ägaren stängt för hand
(`status = expired`, `isPageClosed`) förblir stängd för inbjudans alla nycklar
(länk med kod, mejlets korta länk och den långa reservadressen) även med byggt
projekt och ger samma besked som en utgången länk (orkestratorns förtydligande).
Stängningen gäller nycklarna: en webbläsare som redan är inloggad på
kampanjkontot når projektet tills inloggningen går ut.
Godtagen följd: den som bara har sluggen kan
se om en utgången inbjudan har ett byggt osparat projekt, eftersom sidan då visar
kodrutan i stället för «Länken har gått ut» och verify svarar 401 på fel kod i
stället för 403.

Byggaren väntar tills chattens sparade modellnivå är inläst. Behövs ett
nivåbyte kontrollerar `POST /api/kostnadsfri/quick-start` med `action: "check"`
ägare, byggrätt och skiss utan att lämna ut prompten eller förbruka starten.
Start-id finns då kvar vid omladdning. När nivån är klar gör servern alla
kontroller igen innan den lämnar ut prompten.

En start som byggaren redan har hämtat lämnas ut igen, till samma ägare och med
samma kontroller och gratisvakter, så länge inget av bygget har nått servern
(sedan 2026-12-12, `readQuickStartChatTaken`): ingen tur med starten sedan den
senast lämnades tillbaka (`sentAt`) och ingen version efter skissen i
markörchatten. Så tappas inte starten när svaret med prompten aldrig når
byggaren eller sidan laddas om före sändningen; start-id står kvar i adressen
tills sändningen går iväg. Har bygget nått servern svarar servern `consumed`,
och byggaren säger «Bygget har redan startats. Följ det i chatten här i
byggaren.» En start som hämtades före 2026-12-12 (`firstConsumedAt`) räknar
vilket kundmeddelande som helst, eftersom den byggaren inte skickade något
start-id.

Håller ett bygge eller en skrivare chattens byggås, eller går låset inte att
läsa, avgör servern ingenting: den svarar `busy` (503 med `Retry-After: 5` och
`reason: "chat_busy"`). Byggaren behåller start-id, säger «Det första bygget
kan inte starta just nu. Vi försöker igen strax av oss själva, och skissen finns
kvar här i byggaren.» och frågar igen efter 5, 10, 20, 30, 45, 60 och 60
sekunder (`QUICK_START_WAIT_DELAYS_MS`, sammanlagt 230 s, längre än byggåsets
180 s). Efter sista väntan visas «Försök igen».

Ett bygge per start avgörs i byggrutten (sedan 2026-12-12). Byggarens sändning
bär start-id (`meta.quickStartId`). Under chattens byggås och före kreditgrinden
prövar rutten att starten är obrukad (`admitQuickStartTurn`): ingen tur med
starten sedan den senast lämnades tillbaka och ingen version efter skissen.
Annars svarar rutten 409 `quick_start_taken` med «Bygget har redan startats.
Följ det i chatten här i byggaren.» (för en start som inte hör till chatten
«Starten hittades inte. Skissen finns kvar här i byggaren.»), innan
kundmeddelandet skrivs och innan något debiteras. Kundmeddelandet, `sentAt` och
`byggstart` skrivs i en transaktion under inbjudans radlås
(`addFirstBuildTurn`), som prövar igen. Byggaren bygger inte om en sådan
sändning på en nyare version och erbjuder ingen «Försök igen» för den; vid 409
`generation_in_progress` väntar byggaren och frågar servern igen enligt ovan.
Två flikar som båda fått prompten ger därför ett bygge och en gratisplats, också
när den andra fliken vaknar först efter det första bygget. Kommer byggarens
sändning inte i gång lämnas starten tillbaka och `sentAt` rensas, så att
«Försök igen» kan köra starten igen. Ingen ny gratisplats och inget nytt projekt
skapas av att starten lämnas ut igen.

Återbesök (ägarbeslut 2026-12-10): har inbjudans första riktiga bygge börjat
eller är det klart, går mejlets korta länk direkt till byggaren med den byggda
sajten, utan skissen och Alinas frågor. Servern läser det ur inbjudans egen rad
och markörchatten (`hasKostnadsfriQuickBuild`): byggarens markör och antingen en
version efter skissen (version 2 eller senare) i markörens chatt och projekt,
eller en start som byggaren har tagit och vars bygge har nått servern
(byggrutten har tagit emot en tur med starten) eller kan vara på väg (chattens
byggås hålls eller går inte att läsa; byggaren får då starten och väntar). En
start som hämtades men aldrig skickades är inget bygge. Tillståndet svarar då
`built: true`, bara till mejlets korta länk och bara när länken redan får öppna
byggaren (`inBuilder`). Sidan gör samma `builder`-anrop som «Fortsätt där ni
slutade», utan start och med samma kontroller, och ersätter sig själv i
historiken. Nekar servern visar sidan samma besked som förut. En start som väntar
(taket nåddes, byggarens första sändning lämnades tillbaka, eller den hämtades
men skickades aldrig) är inget bygge: då visar sidan «Fortsätt där ni slutade»
som förut, och starten körs i byggaren.
Skissen finns kvar som version 1, märkt «Skiss», i byggarens versionshistorik.
Den långa reservadressen och länken med kod visar förslaget som förut.

### Stegen i registret (sedan 2026-12-07)

Tillägget är additivt. Befintliga fält behåller namn, form och betydelse, och
den gamla fixturen nedan är fortfarande giltig. En äldre API-version saknar
fälten. Ett verifierat mejl-id betyder ett accepterat mejl (`outcome=accepted`)
i `kostnadsfri_mail_events` för samma slug som raden, och det är det id som
radens `referrer` pekar på. Raden måste också vara skriven när eller efter att
mejlservern accepterade mejlet (`smtp_accepted_at`); en äldre rad, till exempel
när någon provar länken före utskicket, räknas som rad utan mejlkoppling.

`pages[].steps` gäller de senaste 90 dagarna:

| Fält | Betydelse |
|---|---|
| `byMail` | En post per verifierat mejl-id för inbjudan (första mejlet eller påminnelse) som nått minst ett steg. Sorterad på `messageId` stigande. Varje post har `messageId`, `variant` (`text`/`animated`), `mailStep` (`first`/`follow`) och `firstAt`. |
| `byMail[].firstAt` | Första gången inom fönstret (90 dagar) som mejlet nådde steget, som ISO-tid i UTC. Steg som inte nåtts saknas. Upprepade rader för samma mejl och steg räknas en gång. |
| `unlinked` | Antal stegrader utan verifierat mejl-id, per steg. Nyckeln saknas när antalet är noll. |

Har stegen lästs men inbjudan saknar steg blir värdet
`{ "byMail": [], "unlinked": {} }`. Kunde stegen inte läsas är värdet `null`.

`pages[].accountSaved` är `true` när inbjudans kampanjkonto har sparats till
kundens eget konto, `false` annars och `null` när det inte gick att läsa.
Värdet gäller sedan start, inte de 90 dagarna, och säger inte när kontot sparades.

Kuvertet `steps` på toppnivå har `available`, `complete`, `windowDays` (90) och
`checkedAt`. `available=false` kräver att varje `pages[].steps` är `null` eller
saknas, och kan aldrig vara `complete`. `complete=false` betyder att läsningen
nådde sitt tak och att stegen är en undre gräns. Stegen räknas i SQL per
sökväg och mejl-id, så registrets tak på 5 000 besöksrader påverkar dem inte,
och stegraderna tar inte längre plats under det taket.

Adminens tratt för direktlänken använder samma rader. Kohorten är accepterade
första mejl under perioden vars mejl-id fick en förberedd `/q`-länk via
`quickMailTrace`. Nämnaren är kohortens storlek per mejlvariant och täljarna är
distinkta mejl-id i kohorten som nått steget. Verifierade mejl-id utanför
kohorten och inbjudningar med rader utan mejlkoppling (räknade per inbjudan,
inte per rad som i `unlinked`) redovisas separat. Första bygget klart och
Ändrade igen läses från `quickBuilder.completedEdits` (minst 1 respektive 2) för
den inbjudan vars byggprojekt är kopplat till just det mejlet; det är en
godkänd, befordrad AI-version, så skissen räknas aldrig. Sparade kontot
räknas med samma koppling och `users.provider = kostnadsfri_claimed`. Saknas
bygguppgifter för ett mejl är byggstegen och Sparade kontot en undre gräns.
Byggstegen och Sparade kontot kräver dessutom mejlets `byggstart`-rad, så
tratten aldrig visar fler byggen än starter; kopplade byggen utan `byggstart`-rad
(till exempel gjorda innan stegen fanns, eller en start som aldrig kördes) redovisas
som ett eget tal.

### Trattloggen (sedan 2026-12-08)

Finmaskiga händelser för mejlvägen sparas i den additiva tabellen
`kostnadsfri_funnel_events` (`add-kostnadsfri-funnel-events.sql`), inte i
`page_views`: tabellen har en värdekolumn för tider och blåser inte upp den
allmänna besöksstatistiken. Stegen ovan i `page_views` är oförändrade. En rad
har `slug`, `message_id` (bara serververifierat), `visit_id` (32 hextecken,
slumpat per sidladdning i webbläsarens minne och aldrig sparat på enheten),
`event`, `value` (ms, bara för tidshändelser, högst sex timmar), `env`
(`production`/`preview`/`development` ur `VERCEL_ENV`) och `created_at`. Ingen
IP, user agent, e-post eller cookie sparas. Vokabulären ägs av
`src/lib/kostnadsfri/funnel-events.ts`.

| Skrivväg | Händelser | Bevis för mejl-id |
|---|---|---|
| `GET /q/<token>` | `klick` (räknar även länkskannrar) | Mejlets korta länk (27 tecken) |
| `POST /api/kostnadsfri/<slug>/steg` från förslagssidan | `sidvisning`, `sidtid`, `fragaN-visad/svar/hopp` (svar och hopp med tid sedan frågan visades), `alina-rost`, `alina-rost-av`, `alina-rost-fel`, `alina-titta`, `alina-tillbaka`, `bygg-klick` (tid sedan sidladdningen till första trycket, en gång per sidladdning), `bygg-fel`, `cta-*`, `visa-mobil` | Headern `x-quick-view` med mejlets korta länk; svarar 403 utan den |
| `POST /api/kostnadsfri/steg` från byggaren | `byggare-visad`, `byggare-tid` (synlig tid; skickas också när registreringsrutan öppnas, innan en inloggning i rutan byter session) | Inloggat osparat kampanjkonto och kampanjkvittot för samma slug; aktiveringsmejlets id ur inbjudans markör, bara när byggaren öppnades från mejlets länk |

Den klassiska vägen och mejlets längre reservadress skickar inga händelser.
Klientens händelser buntas (högst 20 per anrop, 4 kB) och skickas med
`keepalive` när sidan döljs. Båda ändpunkterna har rate limit-nyckeln
`kostnadsfri:steg` och svarar 204. Ett DB-fel ger 503 och sidan går vidare.
Händelserna skickas utan cookie-samtycke, som stegen på mejlvägen (beslut D6),
och integritetspolicyns avsnitt 3a räknar upp dem (ägarbeslut 2026-12-08).

**Lagringstid två år, 730 dagar** (Jakob 2026-12-10, issue #2051). Rader äldre än
`KOSTNADSFRI_FUNNEL_RETENTION_DAYS` (730, i `src/lib/kostnadsfri/funnel-events.ts`)
raderas av det dagliga jobbet `GET /api/kostnadsfri/funnel-retention` (`crons` i
`vercel.json`, 03:17 UTC, samma `CRON_SECRET`-skydd som de andra jobben). Jobbet
raderar i batchar om 1 000 rader, äldst id först via indexet på `created_at`, och
högst 50 batchar per körning; resten tas nästa dag. I produktionsdatabasen
gallras alla rader lika, oavsett `env`. DEV-databasen (som staging och lokalt
använder) gallras inte, eftersom Vercel Cron bara körs på produktionsdeploymenten.
Jobbet raderar som tabellägaren (`postgres`, samma roll som appen och
migreringarna ansluter som); `service_role` har fortfarande bara `SELECT` och
`INSERT`. Ett DB-fel loggas med felets namn och SQLSTATE och ger 503. Inga aggregat sparas: detaljtratten i adminen (klick, tider, röst
och knapptryck) täcker därför högst de senaste 730 dagarna, även när perioden är
Allt, och sidan säger det. Stegen i `page_views` (frågornas utfall, trycket på
Bygg vår sajt (`bygge`), byggstarten, registreringen, med sessionskod och oftast
user agent), svaren i
`kostnadsfri_pages.extra_data.quickStart` och mejlregistret berörs inte och
raderas inte automatiskt. Vercel kör schemalagda jobb bara på
produktionsdeploymenten, så raderingen börjar när koden släpps till `master`.
Tabellen fick sina första rader 2026-12-08, så ingen rad blir äldre än 730 dagar
före 2028-12-07; den första raderingen sker tidigast vid körningen den dagen. Integritetspolicyns avsnitt 3a anger lagringstiden.

**Registreringen vid åtgärd.** Raden «Spara kontot» finns inte längre;
kampanjkontot registreras när kunden trycker på Ladda ner, Exportera till GitHub
eller Publicera (beslutet 2026-12-08). De stegen skriver servern i `page_views`,
inte i trattloggen, under `/registrering-kampanj/<steg>[/<åtgärd>]`
(`campaign-register-events.ts`; åtgärd `ladda-ner`, `github` eller `publicera`,
där versionshistorikens Exportera räknas som `ladda-ner`):

| Steg | Skrivs av | När |
|---|---|---|
| `visad/<åtgärd>` | `POST /api/kostnadsfri/claim` `start` | Registreringsrutan öppnas för ett osparat kampanjkonto |
| `klar[/<åtgärd>]` | `POST /api/kostnadsfri/claim` `complete` | Projekten har flyttats till kundens konto; utan åtgärd när webbläsaren saknade sparbegäran |
| `aterupptagen/<åtgärd>` | `POST /api/kostnadsfri/claim` `resumed` | Byggaren startade nedladdningen eller öppnade GitHub-exporten eller publiceringsrutan efter registreringen. Servern skriver bara när kampanjkvittot finns och inbjudans sparade kampanjkonto har sin förmån på den inloggades konto; inget annat ändras |

Radens `user_id` är alltid kampanjkontot (för `klar` ur den signerade
biljetten), så kampanjkontots e-post (`kostnadsfriCampaignEmail`) pekar ut
inbjudan. `klar`-rader som skrevs med kundens eget id före 2026-12-08 kan inte
knytas och redovisas som okopplade. Webbläsarens beacon nekas hela trädet.

Läsningen grupperar i SQL per besök och använder samma verifierade join som
stegen: accepterat mejl, samma slug, rad skriven efter `smtp_accepted_at`.
Adminens stegtratt (`GET /api/admin/kostnadsfri`, `stepFunnel.detail`) visar för
samma kohort:

- steg till steg: accepterat, klick, laddat, fråga, Bygg vår sajt, byggstart, bygget sparade en version, sidan går att använda, tryckte på Ladda ner, GitHub eller Publicera (registreringsrutans `visad`) och sparat konto, med andel av steget före och av accepterade;
- var mottagarna stannade (sista nådda steget);
- frågorna: visad, besvarad, hoppad över, lämnade här och median tid till svar. I kuben räknas en fråga som visad när dess sida är i bild: alla frågor på en gång från 640 px (brytpunkten avgör, inte nätets mätta bredd), den sida som bläddrats fram på mobil. Tiden till svar räknas därifrån, så den andra och tredje frågans tid på en bred skärm innehåller tiden för frågorna före. Ett ändrat svar skriver inget nytt utfall, och den som tryckte på byggknappen med en fråga obesvarad räknas inte som att den lämnade frågan;
- engagemang: synlig tid, återbesök (minst 30 minuter efter första besöket), röst, byggaren, misslyckade byggen och byggtid;
- knapptryck och samma tratt per kampanj, bransch och dag.

Ett steg räknas som nått när mottagaren nått det eller ett senare steg. Undantagen
är fråga, sparad version och användbar sida (`KOSTNADSFRI_DETAIL_DIRECT_STAGES`):
sedan kuben kräver bygget inga svar, och registreringsrutan öppnas också efter ett
misslyckat bygge, så de räknas bara när mottagaren nådde dem och jämförs med
närmaste steg som krävs; användbar sida jämförs med sparad version.

Livscykelns händelser är skilda (kriterium B3, 2026-12-12): skiss skapad
(förslaget från `quickPreview`; i byggaren sparas den som grundversion vid
`bygge`), frågor besvarade (`fragaN-*`), init startat (`byggstart`), version
sparad och sida användbar. Förut var de två sista ett
steg, «första bygget klart» (`buildDone`), som blandade dem. Bara en version utan
`edit_kind` och med `message_id` i byggarchatten räknas som AI-bygge
(`isAiGeneratedVersion` i `src/lib/kostnadsfri/draft-version.ts`, samma regel
som `add-generation-billing.sql`); skissen (`kostnadsfri_draft`), ett
importerat repo (`imported_repo`), en snabbändring (`quick_edit`), en
återställd kopia (`restore`) och integrationsbyggets rena filkopia (utan
meddelande, `finalize-design`) räknas aldrig.

| Steg (`detail.overall.reached`) | Räknas när |
|---|---|
| `versionSaved` | Byggarchatten har en AI-version skapad när eller efter mejlets `byggstart`, eller genereringsloggen (`engine_generation_logs`) har en lyckad körning efter starten (den skrivs först när versionen är sparad), eller sidan är användbar. |
| `pageUsable` | En sådan AI-version klarade granskningen och befordrades (`verification_state = 'passed'` och `release_state = 'promoted'`), eller `completedEdits` är minst 1. |

Kunde byggarchattens versioner inte läsas är
`detail.engagement.buildVersionsAvailable=false` och de två stegen vilar bara på
genereringsloggen och `completedEdits` (en undre gräns). Kunde trattloggen inte
läsas är `detail.available=false` och stegtratten visas som förut.

`stepFunnel.registration` visar registreringens steg per åtgärd (rutan öppnades,
registrerade sig, åtgärden fortsatte), räknade som distinkta kampanjkonton, dels
för kampanjkonton vars bygge hör till ett mejl i kohorten, dels för alla
kampanjkonton (även den klassiska vägen). Det läses ur `page_views` och kräver
ingen migration; kunde stegen inte läsas är `registration.available=false`.
Sparat konto i stegtratten är fortfarande tillståndet (`users.provider`), medan
`klar` är händelsen och säger vilken åtgärd som ledde dit.

**Kampanj, bransch och dag.** `kostnadsfri_mail_events` har additiva kolumner
`industry` (registrets etikett vid utskicket), `industry_theme` (temat ur
`quickThemeForIndustry`, eller `original`) och `campaign` (avsändarens valfria
etikett, se `mailEvent.campaign` nedan). De fylls för nya mejl och, när de saknas,
när samma mejl går vidare (till exempel till `accepted`); historiken backfylls inte.
Kampanj är `campaign`, annars `flow_id`. Bransch är mejlets `industry_theme`,
annars förslagets sparade tema (`quickDemo.site.template`), annars temat ur
inbjudans `industry` (deterministiskt, inget skrivs). Dag är svenskt datum för
`smtp_accepted_at`.

## Registrera ett accepterat mejl

`POST /api/kostnadsfri` kräver `x-api-key`. Det befintliga underlaget behålls.
Ett nytt utskick kan dessutom skicka:

```json
{
  "companyName": "Acme AB",
  "contactEmail": "hej@acme.example",
  "sentAt": "2026-10-03T08:30:00.000Z",
  "source": "render-mail-flow:text",
  "mailEvent": {
    "messageId": "0123456789abcdef0123456789abcdef",
    "flowId": "flow_123",
    "step": "first",
    "variant": "text",
    "sender": "hej@sajtmaskin.se",
    "recipient": "hej@acme.example",
    "scheduledAt": "2026-10-03T08:29:00.000Z",
    "smtpAcceptedAt": "2026-10-03T08:30:00.000Z",
    "deliveredAt": null,
    "repliedAt": null,
    "outcome": "accepted"
  }
}
```

Sedan 2026-12-08 kan `mailEvent` också ha `campaign` (högst 80 tecken), en fri
etikett för kampanjen som adminens tratt grupperar på, till exempel
`"Direktlänken"`. `null`, tom sträng och bara blanksteg betyder ingen etikett
och sparas som `null`; mejlet registreras ändå. Fältet är inte en del av
mejlets identitet: ett omprov med eller utan `campaign` är fortfarande
`duplicate`. Ett saknat värde fylls i när
samma mejl går vidare, till exempel från `scheduled` till `accepted`. Bransch
sparas från requestens `industry`, annars inbjudans.

`messageId` är de 32 hextecknen från
`sha256("render-mail-flow-v1:" + flowId + ":" + jobId).slice(0, 32)`.
Samma id och samma fakta är idempotent (`duplicate`). Samma id med andra fakta
ger 409. Samma oförändrade mejl får bara gå framåt: `scheduled` →
`uncertain`/`failed` → `accepted`; acceptans kan inte rullas tillbaka och
`uncertain` och `failed` byter inte till varandra (409). `step=follow` skapar en ny mejlrad men ändrar inte företagets
ursprungliga `sentAt` eller `source`. Ett senare `step=first` (nytt flöde)
skriver inte heller över ett redan registrerat `sentAt/source`. `sentAt` betyder SMTP-acceptans i det
bakåtkompatibla registret, inte första utskicket och inte leverans.

Förberedelse utan SMTP-acceptans ska inte skicka `sentAt`, variantsource eller
`smtpAcceptedAt`. Ett `scheduled`, `uncertain` eller `failed` `mailEvent` får
registreras utan de fälten; eventsraden bär då sin variant men företagsregistrets
`sentAt/source` lämnas orörda. Leverans och svar är separata senare utfall och
får inte gissas ur acceptansen. När de finns skrivs de i `deliveredAt` och
`repliedAt`; de ändrar inte innebörden av `smtpAcceptedAt`.

## Läsning

### Svar från inkorgen och leveransbesked

JakobScrapes inkorgsläsare läser one.com med IMAP i läsläge. Den matchar
kampanjens Message-ID och mottagaradress. Ett vanligt svar, autosvar och
ett maskinläsbart leveransbesked har olika betydelser. Ett SMTP-kvitto
registrerar fortsatt tidpunkten när avsändarens server accepterade utskicket.

`POST /api/kostnadsfri/mail-events/feedback` kräver registrets befintliga
`x-api-key`. Formatet är `{ mailbox, scanComplete, observations }`, där varje
observation innehåller `messageId`, `recipient`, `observedAt` (IMAP-serverns
mottagningstid) och `kind` (`reply`, `automatic`, `delivered`, `bounced` eller
`delayed`). Servern matchar både avsändande brevlåda och ursprunglig mottagare
mot ett accepterat mejl. Omprov behåller den tidigaste observationen per typ.
Svar och positiva leveranskvitton fyller också i de äldre tidsfälten.
Varken brevtext, bilagor eller lösenord skickas till Sajtmaskin.

Driftordning: applicera den additiva migrationen `add-kostnadsfri-mail-feedback.sql`
enligt DB-runbooken och publicera API och admin. Publicera sedan den matchande
JakobScrape-versionen och sätt `MAIL_INBOX_SYNC=true` på utskickstjänsten i Render.
Den använder samma one.com-konto som SMTP. Inkorgen och mappar som IMAP markerar som
skräppost ingår. Ytterligare mappar kan anges med `MAIL_IMAP_EXTRA_FOLDERS`.
Första kontrollen söker igenom befintliga mejl. En daglig omläsning kan matcha
kvitton som kom före registerposten och finns kvar i en läst mapp. Äldre mejl utan matchande id får ingen
automatisk tillskrivning. Vissa mottagarservrar skickar aldrig leveranskvitton.
IMAP-inloggningen, utskickets avsändaradress och en eventuell `Reply-To` måste
avse samma brevlådeadress. Ett annat visningsnamn går bra. Kontrollera tidpunkten
och de matchade beskeden i `/admin/kostnadsfri`.

Adminens räknare gäller hela utskickshistoriken. För att visa ett bekräftat
nollvärde krävs en slutförd kontroll inom 15 minuter för varje adress som sänt
ett accepterat mejl. En äldre avsändare ingår även efter kontobyte. Saknad eller
för gammal kontroll ger ett streck för nollor, medan redan observerade besked
fortsätter att visas. En öppen adminvy uppdaterar status när tiden löper ut.

`GET /api/kostnadsfri` behåller de credential-fria företagsfälten och lägger
till `generation`, `registry`, `analytics` och `generation.available`.
Analysfel ger `visits`, `verified` och `started` som `null`, aldrig falska nollor.
`analytics.complete=false` betyder att värdena är en undre gräns.

Defaultläsningen behåller tidigare ordning och högst 2 000 rader. En komplett,
stabil id-ordnad läsning börjar med `?cursor=0&limit=500` och följer
`registry.nextCursor` tills `registry.complete=true`. `registry`, `analytics` och
`generation` valideras som en del av kontraktet: `complete=false` har alltid
en `nextCursor`, `complete=true` aldrig, och otillgänglig analys kan inte vara
`complete`. Om defaultläsningen
kapas (`complete=false`) är `registry.nextCursor` `"0"`: legacyordningen kan
inte återupptas, så konsumenten läser om hela registret i id-ordning och
deduplicerar på `slug`.

`GET /api/kostnadsfri/mail-events?limit=500` läser enskilda mejl i stigande
skapelseordning. Följ dess opaka `nextCursor` tills `complete=true`. Markören
bär `created_at` med mikrosekunder plus `messageId`, så sista raden upprepas
aldrig och rader med samma tidsstämpel hoppas inte över. En markör med bara
millisekunder, eller ett datum som inte finns (t.ex. `2026-02-31` eller år
`0000`, som PostgreSQL saknar), avvisas med 400.

Ett `mailEvent` för ett företag som har avregistrerat sig ger 409, både
`step=first` och `step=follow`. Detsamma gäller en mottagaradress på
[spärrlistan](#spärrlistan-per-mejladress-sedan-2026-12-14), oavsett företag. När `POST` skapar en ny sida med `mailEvent`
sparas sidan och mejlraden i samma transaktion; ett redan registrerat
`messageId` ger 409 och ingen ny sida.
För en befintlig sida låses företagsraden och avregistreringen läses om i samma
transaktion som mejlraden skrivs, så en samtidig avregistrering kan inte
smita förbi kontrollen.
Företagets `sentAt/source` fylls i samma låsta transaktion och bara medan
`sent_at` är tomt, så två samtidiga första mejl kan inte skriva över varandras
kohort. Bransch, kontaktadress och profil är separat företagsmetadata: varje
accepterat mejl (`first` eller `follow`) får uppdatera dem under samma lås och
avregistreringskontroll, utan att röra `sentAt/source`. En konflikt eller en
avregistrering ändrar ingenting. A/B-nämnaren `firstAccepted` räknar företag
med minst ett accepterat första mejl, i den kohort som företagsradens bevarade
`source` anger. Varje företag räknas en
gång oavsett i vilken ordning dess mejl accepterades; alla mejlrader behålls.
Admin visar generationsantal från det visade företagsregistret separat från
eventregistrets accepterade förstamejlsföretag. Historik utan mailEvent och
ett eventuellt kapat företagsregister gör dessa underlag olika; de presenteras
inte som en konverteringskvot. När analysen är otillgänglig inaktiveras
besöks-/verifierings-/formulärfilter i stället för att behandla okända tal som noll.

`generation.state` är `unknown`, `not-started`, `in-progress`, `succeeded`
eller `failed`. `completedAt` finns bara för `succeeded`; `siteId` är projektets
interna id. Saknat eller ogiltigt generationsfält degraderas till `unknown`
utan att utskicksraden underkänns. `started` betyder fortfarande att en
prompt-handoff skapades, inte att en sajt genererades.

`succeeded` betyder att en AI-generering sparade en version. Importerad HTML
räknas inte (kriterium B3, 2026-12-12): är inbjudans bundna grundversion
importerad, som snabbspårets skiss (`kostnadsfri_draft`) eller ett importerat
repo (`imported_repo`), är läget `succeeded` först när chatten har en
AI-genererad version (utan `edit_kind` och med `message_id`; integrationsbyggets
rena filkopia räknas inte), och `completedAt` är den versionens tid. Utan en
sådan version är läget `failed` när chattens senaste genereringslogg
misslyckades, `in-progress` när en kundtur (`role = 'user'`) har nått chatten och
chattens senaste kundtur eller genereringslogg är högst 30 minuter gammal
(`KOSTNADSFRI_GENERATION_IN_PROGRESS_WINDOW_MS`), och annars `not-started`. En tur
som slutade utan bygge (en fråga till kunden eller kundens Avbryt) faller alltså
tillbaka till `not-started` i stället för att stå kvar som `in-progress`. Förut gav en importerad grundversion `succeeded` med
aktiveringens tid. Fältets form och värden är desamma; att grundversionen finns
står i `quickBuilder.activated`.

### Spärrlistan per mejladress (sedan 2026-12-14)

En avregistrering gäller mejladressen, inte bara företagets sida. Adresserna
står i `kostnadsfri_mail_suppressions` (`add-kostnadsfri-mail-suppressions.sql`):
normaliserad adress (trimmad, gemener) som nyckel, tidpunkt och källa. Den första
spärren gäller; en rad skrivs aldrig över och koden tar inte bort någon.
Tjänsten är
[`kostnadsfri-mail-suppressions.ts`](../../src/lib/db/services/kostnadsfri-mail-suppressions.ts).

| Källa | Skrivs av |
| --- | --- |
| `one-click` | `POST /api/kostnadsfri/unsubscribe` (mejlets knapp, RFC 8058) |
| `reply` | `POST /api/kostnadsfri/suppressions` från JakobScrapes inkorgsläsare när ett «nej tack» kommit in |
| `manual` | `POST /api/kostnadsfri/suppressions` för hand |
| `page` | migreringens engångsläsning av företagsrader som redan var avregistrerade |

**Avregistreringen** (`POST /api/kostnadsfri/unsubscribe?token=…`) gör två
oberoende skrivningar: `extra_data.unsubscribedAt` på företagets rad, som
förut, och tokenens adress till listan. Saknas raden sparas adressen ändå.
Svaret är 200 när minst en av skrivningarna sparades och 500 när ingen gjorde
det. Loggen bär slug och felets typ, aldrig adressen.

**«Nej tack»** (`POST /api/kostnadsfri/suppressions`, `x-api-key`): kroppen är
`{ "email", "source": "reply" | "manual", "suppressedAt"?, "messageId"? }`.
`source` är `manual` när den utelämnas, och `suppressedAt` (ISO med tidszon,
t.ex. mejlets mottagningstid) blir nu när den utelämnas eller ligger i
framtiden. Ingen företagsrad behövs. Adressen prövas som one-click-vägens
(en snabel-a med text på båda sidor, inga blanksteg, högst 320 tecken), så
varje adress vi har mejlat går att spärra. Med `messageId` (id:t för mejlet
som besvarades, 32 hex) spärras också adressen som det mejlet skickades till,
när svaret kom från en annan adress, till exempel en info@-adress som
vidarebefordras. Svaret är `{ success, created, suppression }`, plus
`mailRecipient` när en sådan andra adress spärrades; finns adressen redan är
`created` `false` och den första spärren lämnas tillbaka. 401 utan nyckel,
400 för en ogiltig kropp, 503 när spärren eller uppslaget inte gick att
genomföra (anropet är idempotent och görs om).

**Läsningen** (`GET /api/kostnadsfri`) visar spärren på två sätt:

- Radens `unsubscribedAt` är det tidigaste av företagets egen avregistrering
  och spärren på radens `contactEmail`. En konsument som bara läser
  `unsubscribedAt` hoppar alltså över varje rad med en spärrad adress.
- Kuvertet `suppressions` bär hela listan, också adresser utan företagsrad:
  `{ available, checkedAt, complete, addresses: [{ email, suppressedAt, source }] }`.
  Listan sidas inte med företagsraderna; varje svar bär den hel, senaste
  spärren först, upp till 10 000 adresser. `available=false` betyder att listan
  inte gick att läsa (också innan migreringen är körd), aldrig att den är tom;
  då är `complete` `false` och `addresses` tom, och radernas `unsubscribedAt`
  bär bara företagets egen avregistrering. `complete=false` med
  `available=true` betyder att taket klippte listan. Radernas `unsubscribedAt`
  slås upp exakt per adress och påverkas inte av taket. Kuvertet saknas i svar
  från en äldre Sajtmaskin.

**Skrivningen** (`POST /api/kostnadsfri`) svarar 409 med
`code: "address_suppressed"` när ett `mailEvent` eller en förberedelse av
direktlänken (`quickPreview`) gäller en spärrad adress: `mailEvent.recipient`,
annars `contactEmail`, annars radens sparade adress. Ingen sida skapas eller
ändras och ingen mejlrad skrivs. Kan listan inte läsas stoppar kontrollen
ingenting; företagsradens egen avregistrering gäller som förut. En vanlig
`POST` utan `mailEvent` och `quickPreview` prövas inte mot listan.

Avsändaren kontrollerar listan före SMTP. JakobScrape läser `suppressions`
och radernas `unsubscribedAt` innan ett mejl förbereds eller skickas och
stoppar utskicken medan `available` eller `complete` är `false`; `send.py`
hoppar över en spärrad adress oavsett slug. Närmar sig listan taket ska
läsningen sidas eller taket höjas innan utskicken stannar. Kontrollen i `POST` är ett andra skydd, inte det
första: för ett accepterat mejl kommer den efter SMTP.

Driftordning: applicera `add-kostnadsfri-mail-suppressions.sql` enligt
DB-runbooken före eller tillsammans med koden. Koden tål att tabellen saknas
(avregistreringen sparas då bara på företagets rad, och `suppressions.available`
är `false`), men spärren per adress gäller först när tabellen finns.

## Säker korrelation

Länken får bära `mail_id` och `variant=rent|animated`, men de är inte
behörighet eller leveransbevis. Vid korrekt lösenord kontrollerar servern att
`mail_id` är ett accepterat event för samma slug innan id:t signeras in i det
befintliga kampanjkvittot. Projekt-, chat- och versionsbindningen görs därefter
från kvittot. Ett gissat eller ändrat queryvärde utelämnas och kan inte skapa
en kampanjbindning eller lyckad generation.

Fixture för isolerade konsumenttester:
[`docs/mail-register-contract.fixture.json`](../mail-register-contract.fixture.json).
