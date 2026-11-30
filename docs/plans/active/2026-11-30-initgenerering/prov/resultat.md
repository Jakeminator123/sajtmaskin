# Manuella initbyggen på preview

## Leverans den 30 november 2026

Två av sex planerade fall har sparade designversioner, ett återläst källkvitto och kontroller i dator- och mobilbredd. De fyra övriga beställningarna gäller Runa, Tallkorn, Omlopp och Strandlinjen. [Beställningar och bedömningsskala](./provprotokoll.md).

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
