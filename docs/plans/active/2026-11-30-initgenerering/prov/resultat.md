# Manuella initbyggen på preview

## Leverans den 30 november 2026

Alla sex beställningarna gav en bekräftad första designversion. Nedan följer deras urval, filer och besökarprov på dator och mobil. [Beställningar och bedömningsskala](./provprotokoll.md).

### 01 · Mira Sand, automatiskt scaffoldval

| Kontroll | Observation |
| --- | --- |
| Underlag | Kundbeställningen skickades från startsidans fritext. Första designversionen sparades kl. 02.41 svensk tid den 30 november. Preview rapporterades klar kl. 02.42. |
| Spårning | Chatt `ad43b67e-c833-4edc-a4a1-ee65ba3c1ad1`, version `a0297c2f-d8b2-4e17-9f01-3c26eb2e96db`, filrevision `0518c1206054ebfe461d9410766c0e97`. Den exakta Git-revisionen för det här bygget är okänd. |
| Modell | Profilen Mellan (`max`) använde `gpt-6.2-sol`. Leverantören rapporterade 20 808 indatatokens och 17 929 utdatatokens. Den sparade systemprompten innehöll 75 021 tecken. |
| Struktur och stil | Auto valde `portfolio`. Slutlig variant blev `case-study-rail` via `hash` efter hinten `showcase-bold`. Kontextnivån var `heavy`. Den första extraktionen saknade layoutläge. En uppföljning av den sparade systemtexten belägger `structural` för båda Mira-byggena, enligt jämförelsen nedan. |
| Mall | För Portfolio Template (`mA8N4h1POSv`) visar versionens telemetri att mallbilden skickades, inspirationsblocket behölls och kodutdraget skickades. Kvittot anger inget ursprung för kundsajtens kustfoto. |
| Funktion | Projektrutten importerade `gallery-lightbox`. Kontaktsidan visade ett formulär. E-postleverans kräver konfiguration och kvarstår att prova. |
| Interaktion | Projekt- och kontaktadresserna öppnades direkt. Klickproven i Cursors instrumenterade flik bekräftade inget sidbyte. I en separat Chromium-kontroll öppnade projektlänken ”Där havet tar vid” och mobilens kontaktlänk öppnade sidan ”Kontakt”. ZIP-exporten gav ingen fil i leveransen. |
| OpenClaw | Agentens hälsning syntes i byggaren. Leveransen saknar ett kvitto som knyter en OpenClaw-byggorder till den här versionen. |

**Visuell bedömning från Cursor, 7/10.** Briefträff 2, hierarki 1, läsbarhet 2, mobil 1 och huvudinteraktion 1. Bilderna visar varm bakgrund, mörk text, roströd accent och rubriken ”Kust och porträtt.” På mobil syns en röd utvecklingsbricka vid projektrubriken. Båda PNG-filerna är 2179 × 1530 pixlar och innehåller yta utanför den uppmätta vyn. Den tomma ytan i filen räcker därför inte som belägg för en layoutbugg på kundsajten. [Dator, uppmätt vy 1280 px](./01-mira-dator.png) · [Mobil, uppmätt vy 390 px](./01-mira-mobil.png).

**Ett oväntat källval.** Beställaren skrev ”Skriv inga påhittade priser, omdömen eller kundsiffror.” Telemetrin registrerade ändå `@shadcnblocks/pricing3` bland skickade recept. Cursor såg inga priser på den färdiga sidan. På PR-grenen ger samma prompt ingen prissektion i recepturvalet. Motprovet med ett uppgivet brödpris och ett godkänt citat behåller båda. Dessa prov kontrollerar rekommendationen till byggmodellen. [Integrationsprovet](../../../../../src/lib/gen/orchestrate/init-design-context.integration.test.ts).

Körkvittots versions-id, modell, tokenantal, variant och mallflaggor kontrollerades mot sparad versionstelemetri och generationslogg. Provserien använder preview-miljön där beställningarna skickades.

### 02 · Mira Sand, manuellt vald Portfolio

Cursor startade ett nytt kundprojekt med samma prompt och profilen Mellan. Den första designversionen sparades kl. 02.52 svensk tid den 30 november. Chatt `2983973a-ee5d-40a2-abb1-2320317319c1`, version `1a60d7ff-d8c7-4e38-9285-db19fb3ba3dc`, filrevision `18147fade5b73b1833c8798f48aa08a2`.

| Observation från de sparade versionerna | 01 · Auto | 02 · Manuellt |
| --- | --- | --- |
| Beställning | Identisk fritext, 403 tecken | Identisk fritext, 403 tecken |
| Modell och struktur | `gpt-6.2-sol`, `portfolio`, `heavy`, `structural` | Samma |
| Variant, referens och galleri | `case-study-rail` via `hash`, Portfolio Template `mA8N4h1POSv`, `gallery-lightbox` | Samma |
| Material i prompten | Stillbild, inspirationsblock och kodutdrag | Samma |
| Storlek | 75 021 tecken systemtext, 20 808 indatatokens, 17 929 utdatatokens | 74 962 tecken systemtext, 20 796 indatatokens, 16 167 utdatatokens |
| Startsidan vid 1280 px | Kustfoto till vänster, 691 px brett, rubrik till höger | Rubrik till vänster, kustfoto till höger, 775 px brett |
| Startsidan vid 390 px | Fotot före rubriken | Rubriken före fotot. Bildtexten ”Prototypbild” är synlig |
| Besökarprov | Projektlänk och kontaktlänk gav rätt målrubrik | Båda länkarna gav samma målrubriker |

**Hur layoutläget belades.** De två sparade systemtexterna innehåller instruktionen `If the user explicitly chose this scaffold, keep its architecture`. Serialiseringen skriver den på de strukturella kodvägarna. Det fria läget har en annan inledning. Att söka efter den bokstavliga etiketten `(structural mode)` missar den här vägen. [Serialiseringen i studiens källrevision](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/scaffolds/serialize.ts#L411).

**Vad besökaren såg.** En ren Chromium-flik öppnade varje sparad preview på 1280 × 900 och 390 × 844 CSS-pixlar. Dokumentets rullbredd matchade fönstret i alla fyra vyer. Projektlänken på dator öppnade ”Där havet tar vid”. Kontaktlänken på mobil öppnade ”Kontakt”. Fotot laddade i båda versionerna. [Auto dator](./01-auto-1280.png) · [Auto mobil](./01-auto-390.png) · [Manuell dator](./02-manuell-1280.png) · [Manuell mobil](./02-manuell-390.png).

Bildplaceringen varierade med samma sparade mall, variant och läge. Det här paret kan användas för att pröva ett konkret val med kunden, exempelvis om fotot eller rubriken ska komma först på mobilen. En jämförelse mellan `structural` och `inspirational` kräver ett bygge med belagt annat läge.

Den manuella versionen visar ”Prototypbild” under ett stockfoto. Inför publicering behöver fotografen bekräfta vilket eget verk som ska visas och vilken bildtext det ska ha. [Manuell version på mobil](./02-manuell-390.png).

**Kontaktens innehåll.** När beställaren bad att få hitta kontaktuppgifter via menyn nådde båda länkarna kontaktsidan. I Automodellen syntes ett formulär med okonfigurerad e-post. Manuella versionens `app/kontakt/page.tsx` visade ”Miras e-postadress har ännu inte publicerats” och saknade formulär och mottagaradress. Att navigeringen fungerar räcker alltså för länkprovet. Kontaktuppgifterna och en verklig e-postleverans har separata acceptansprov.

### 03 · Runa Signal, manuellt vald Landing Page

| Led | Belagt i designversion `212d70c3-1801-4167-ac94-e437067b5199`, filrevision `d9dd66984a166c48e2216c0231e95bdb` |
| --- | --- |
| Beställning | Små körer, repetitionsrum, tre funktioner, veckovy och en knapp. Kunden skrev ”Välj stilvariant bold-startup” i fritext och valde Landing Page i menyn. |
| Motor och material | Mellan, `gpt-6.2-sol`, normal kontext och `inspirational`. `bold-startup` registrerades som hint. Slutvalet via `hash` blev `futuristic-investment-landing` med Skal Ventures Template (`tnZGzubtsTc`). Källkvittot anger skickad stillbild, bevarat inspirationsblock och skickade utdrag. 18 361 indatatokens och 14 201 utdatatokens. |
| Sparad kod | 23 filer. `app/page.tsx` länkar till `#veckovyn`. `components/rehearsal-week.tsx` innehåller måndag–söndag. Bildens alt-text beskriver körsångare med noter och dirigent. |
| Besökarprov | Cursor klickade ”Se veckovyn” och såg veckotabellen. På den sparade datorbilden syns i stället en konsertpublik framför ordet JESUS. Ett skickat mallfoto belägger inte varifrån besökarens foto kom. [Datorbilden](./03-runa-dator.png). |

Den senare källkoden i studien har ett lokalt integrationsprov där just Runas fria beställning ger `bold-startup`. Provet kontrollerar urvalet inför generering. Kundversionen ovan visade ett annat slutval. [Integrationsprovet](../../../../../src/lib/gen/orchestrate/init-design-context.integration.test.ts).

Runas exporterade `app/page.tsx` anger ett direkt Unsplash-ID. Bygginstruktionen tillåter sådana källor när beställaren inte uttryckligen begär fotosökning. Bildsteget som söker efter foton utgår från en platshållare med en motivbeskrivning. Vid nästa bildprov behöver en granskare se om fotot och alt-texten båda beskriver det beställda repetitionsrummet. [Bygginstruktionen för bildkällor](../../../../../config/prompt-core/04-coding-direction.md) · [Sökstegets indata](../../../../../src/lib/gen/post-process/image-materializer.ts).

### 04 · Tallkorn, Scaffold Av

| Led | Belagt i designversion `adf4606b-61b2-48c0-b1f5-745830cde8ec`, filrevision `7e1b4cc6b76c458ff1c7357f9b719bfe` |
| --- | --- |
| Beställning | Fyra bröd med pris, Provgränd 4 och öppet tisdag–lördag 07–15. Kunden angav inga brödnamn eller belopp och bad uttryckligen att undvika påhittade siffror. |
| Motor och material | Menyvalet Av gav den tekniska basen `projekt-bas-app`. Mellan, `gpt-6.2-sol`, normal kontext och `inspirational`. Motorn valde `warm-tool` via embedding med samma hint. Källkvittot har ingen referensmall. Det listar recepten `card`, `card-demo` och `@shadcnblocks/pricing3`. 14 136 indatatokens och 13 527 utdatatokens. |
| Sparad kod | 23 filer. `components/weekly-bread-list.tsx` innehöll fyra `null` i stället för namn och belopp. `app/pricing/page.tsx` återanvände samma lista. `components/site-frame.tsx` hade länkar till både brödankaret och prissidan. |
| Besökarprov | Cursor klickade sig till `#veckans-brod`. Tabellen visade ”Namn ej publicerat” och streck i priskolumnen. Rätt adress och öppettider syntes. En fungerande meny och godkänd produktkontroll gav fortfarande noll publicerade brödpriser. [Mobilbilden](./04-tallkorn-mobil.png). |

Den lokala rättningen skiljer ett prisfält på en vara från en begäran om en hel pris- eller abonnemangssektion. Motproven behåller en uttrycklig prissektion, uppgivna belopp och abonnemang. För en publicerbar meny behöver ägaren tillhandahålla fyra namn och belopp. [Regressionstest för recepturvalet](../../../../../src/lib/gen/data/shadcn-recipe-search.test.ts).

### 05 · Omloppsverkstan, orderöversikt

| Led | Belagt i designversion `7fae41f0-2d63-4a92-8094-2f8cade6a861`, filrevision `d75fc000459efd73a0dd6cb08846310d` |
| --- | --- |
| Beställning | Sex fiktiva reparationer i tre statuslägen, statusfilter, detaljvisning, återgång och en mobilvy med ordernamn och status. |
| Motor och material | Mellan, `gpt-6.2-sol`, `dashboard`, tung kontext och `structural`. Versionstelemetrin registrerade metoden `manual` för Dashboard. `calm-ops` återkom som hint och slutval via embedding. Crypto Dashboard (`JfGEPnqVAVL`) fick skickad stillbild, bevarat block och skickat utdrag. 19 801 indatatokens och 21 981 utdatatokens. |
| Sparad kod | 43 filer. `lib/workshop-orders.ts` innehåller två väntande, två pågående och två färdiga reparationer. `components/order-overview.tsx` har statusfilter och knappar för att öppna och återvända. Versionsbunden produktkontroll registrerade tre kontrollerade rutter och noll blockering. |
| Besökarprov | Edge vid 1280 × 900 och 390 × 844 visade sex ordrar. ”Pågår” lämnade två. Den första raden öppnade ”Felsökning av kaffebryggare” (OV-103). Dokumentet var 1280 respektive 390 CSS-pixlar brett. Återknappen tog bort orderparametern ur URL:en. Efter tre sekunder stod kaffebryggarens rubrik kvar och antalet synliga orderrader var noll i båda bredderna. [Mobilens filtrerade lista](./05-omlopp-mobil.jpg). |

Cursor valde även statusen Väntar, fick två av sex och öppnade OV-101. Återknappen lämnade också det provet i detaljvyn. Cursor rapporterade oförändrad adress. Det separata Edge-provet ovan observerade borttagen orderparameter. Båda visar samma synliga fel.

**Repro för återgången.** Öppna versionens preview, välj Pågår, öppna OV-103 och tryck ”Tillbaka till orderöversikten”. Godkänt utfall är att de två filtrerade raderna åter syns med samma statusval. I `components/order-overview.tsx:124` anropar återknappen `history.back()`. Händelsehanteraren på rad 70–85 avslutas direkt när `window.location.pathname !== "/"`. Previewadressen innehöll ett chattprefix. Det finns inget motsvarande besökarprov på en publicerad rotdomän.

Det isolerade Edge-provet monterade därefter den exporterade komponenten på både `/` och `/test-chat/`. På 390 och 1280 px kom de två raderna tillbaka på roten och noll på prefixet. När händelsehanteraren jämförde med sökvägen där översikten faktiskt monterats återkom båda raderna i samtliga fyra fall. Webbläsarhistoriken och orderdatan var riktiga. Bildkomponenten var ersatt i det lokala provet. Motorns [navigeringsregel](../../../../../config/prompt-core/01-behavioral-contract.md) kräver nu att valda filter och återgång fungerar med ett previewprefix. [Kontroll av byggprompten](../../../../../src/lib/gen/static-core-navigation.test.ts). En ny generering med samma orderbrief behövs för att mäta modellens följsamhet.

Produktkontrollen provar bland annat trasiga ankare och mobilmeny. Den saknar ordningens specifika förväntan om filter, detalj och återgång. Ett nästa acceptansprov hör hemma vid den begärda orderinteraktionen med samma flöde på rot och på previewprefix. [Produktkontrollens befintliga regler](../../../../../src/lib/gen/verify/product-postcheck.ts).

### 06 · Strandlinjens ateljé, galleri och kontakt

| Led | Belagt i designversion `c10769e4-3c36-46a1-828f-3c6523b1ed70`, filrevision `9e5337999e618175dcc2c65dae26dec9` |
| --- | --- |
| Beställning | Cursor skrev 285 tecken i startsidans fritext och klickade ”Skapa första utkastet”. Scaffoldmenyn stod på Auto och profilen var Mellan. Sajtagentens textruta var tom och användes inte till byggordern. Tre öppningsbara keramikverk, en berättelse, sandfärg och havsblått samt ett formulär som berättar vad som hänt när en mottagartjänst saknas. |
| Motor och material | `gpt-6.2-sol`, `landing-page` via embedding, tung kontext och `structural` enligt strukturinstruktionen i systemtexten. Hinten var `warm-editorial`. Slutvarianten blev `futuristic-investment-landing` via hash. För Skal Ventures Template (`tnZGzubtsTc`) bekräftades skickad bild, bevarat block och skickade utdrag. Även `gallery-lightbox` och formulärrecept skickades. 20 219 indatatokens och 20 750 utdatatokens. |
| Sparad kod | 33 filer. Startsidan och `app/bilder/page.tsx` monterade `GalleryLightbox` med Låg skål, Hög vas och Liten bägare. De tre illustrationerna finns i versionens `public/keramik/`. `components/contact-form.tsx` avbryter före `fetch` om mottagarens endpoint saknas. |
| Besökarprov | I Edge vid både 1280 × 900 och 390 × 844 öppnades Låg skål. Nästa visade ”Bild 2 av 3: Hög vas”. Stängknappen stängde bildvisningen. Sidans rullbredd matchade fönstret i båda lägena. |
| Formulärutfall | Efter giltiga lokala testvärden såg besökaren ”Formuläret saknar en mottagare. Inget meddelande skickades.” Antal försök till utgående skrivbegäran under inskick var noll i båda bredderna. Separat varnade produktkontrollen för `fake_form` och angav `productBlocked=false`. [Beskedet på mobil](./06-strandlinjen-formular.jpg). |

Cursor provade dessutom tomma fält och felaktig e-postadress och fick fältspecifika valideringsfel. I mobilmenyn syntes Verken, Om ateljén och Kontakt. Versionskvittot visade godkänd verifiering och tillgänglig preview. Den exakta deployment-revisionen för studien är okänd.

**Varför kunde en annan variant vinna?** `warm-editorial` tillhör `landing-page`. Beställaren angav färger och funktioner och gav ingen variantorder. I kodrevisionen som granskats får ett preliminärt variantförslag företräde först om den nya matchningen saknar vinnare. Vid jämn rangordning väljer matcharen ett närliggande alternativ med hash. Kvittot ger den valda varianten 0,469976, bästa övriga kandidat 0,470444 och marginalen −0,000468. Dominansgränsen i koden är 0,05. Kvittot namnger inte den bästa övriga kandidaten. Siffrorna avser matchningen och säger inget om kvaliteten på keramikmotiven. [Variantregistret](../../../../../config/scaffold-variants/landing-page/warm-editorial.json) · [Hanteringen av hint och slutval](../../../../../src/lib/gen/orchestrate/finalize-prompts.ts) · [Matcharen](../../../../../src/lib/gen/scaffold-variants/matcher.ts).

**Cursors poäng från de sex körkvittona.** Varje område fick 0–2 poäng enligt [provprotokollet](./provprotokoll.md). Tabellen återger Cursors bedömning vid provtillfället. De separata Chromium-proven av båda Mira-versionerna bekräftade länkarna efter Cursors första bedömning.

| Fall | Briefträff | Hierarki | Läsbarhet | Mobil | Huvudinteraktion | Totalt |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 01 Mira Auto | 2 | 1 | 2 | 1 | 1 | 7/10 |
| 02 Mira manuell Portfolio | 2 | 2 | 2 | 1 | 1 | 8/10 |
| 03 Runa | 1 | 2 | 2 | 1 | 2 | 8/10 |
| 04 Tallkorn | 1 | 2 | 2 | 1 | 2 | 8/10 |
| 05 Omloppsverkstan | 2 | 2 | 2 | 2 | 1 | 9/10 |
| 06 Strandlinjen | 2 | 2 | 2 | 2 | 2 | 10/10 |

**Seriens räckvidd.** Sex första designversioner gav fyra strukturella och två fria scaffoldlägen. Fem versioner fick mallbild och utdrag. Samma mall återkom i de två Mira-versionerna och en annan mall återkom för både kören och keramikateljén. De två identiska Mira-beställningarna hade samma läge. Serien ger konkreta interaktions- och innehållsprov men inget kontrollerat mått på vilket läge som ger bäst sajt.

**Hur ska mallspåren läsas?** Båda Mira-beställningarna fick samma scaffold, variant och inspirationskälla. De gav olika layout och kontaktfunktion. I den manuella Mira-versionens exporterade kod saknas både `project-item` och `basehub`. Cursor rapporterade samma observation för Auto, vars ZIP saknas i leveransen. Runa och Strandlinjen fick olika preliminära förslag och samma slutvariant och mall. Cursor fann ingen kopia av Skal-mallens siffersektion i de två sajterna. Sådana kontroller säger vilka spår som går att hitta i koden. För att mäta hur en skickad bild eller ett utdrag påverkar utseendet behövs ett eget jämförelseprov.

**Vilken väg tog ordern?** De sex körkvittona pekar på startsidans fritextfält och redovisar noll rader i `oc_debug_findings` för respektive chatt. Ingen av körningarna visar en byggorder från Sajtagentens chatt. För att belägga ett förslag från Alina och användarens svar finns ett separat [prov av den rosa guiden](./rosa-guiden.md).

**Mobilpoängen.** Cursor nämnde utvecklingsöverlägget ”1 issue” i fall 1–4. Tabellen behåller de ursprungliga omdömena. Underlaget ger inget separat mått på hur mycket överlägget påverkade dem.
