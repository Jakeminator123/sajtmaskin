# Manuella initbyggen på preview

## Leverans den 30 november 2026

Ett av sex planerade fall har ett inläst körkvitto och två skärmbilder. Den sekventiella provserien omfattar även Mira med manuellt scaffoldval, Runa, Tallkorn, Omlopp och Strandlinjen. [Beställningar och bedömningsskala](./provprotokoll.md).

### 01 · Mira Sand, automatiskt scaffoldval

| Kontroll | Observation |
| --- | --- |
| Underlag | Kundbeställningen skickades från startsidans fritext. Första designversionen sparades kl. 02.41 svensk tid den 30 november. Preview rapporterades klar kl. 02.42. |
| Spårning | Chatt `ad43b67e-c833-4edc-a4a1-ee65ba3c1ad1`, version `a0297c2f-d8b2-4e17-9f01-3c26eb2e96db`, filrevision `0518c1206054ebfe461d9410766c0e97`. Den exakta Git-revisionen för det här bygget är okänd. |
| Modell | Profilen Mellan (`max`) använde `gpt-6.2-sol`. Leverantören rapporterade 20 808 indatatokens och 17 929 utdatatokens. Den sparade systemprompten innehöll 75 021 tecken. |
| Struktur och stil | Auto valde `portfolio`. Slutlig variant blev `case-study-rail` via `hash` efter hinten `showcase-bold`. Kontextnivån var `heavy`. Körkvittot fastställer inte om layoutläget var `inspirational` eller `structural`. |
| Mall | För Portfolio Template (`mA8N4h1POSv`) visar versionens telemetri att mallbilden skickades, inspirationsblocket behölls och kodutdraget skickades. Kvittot anger inget ursprung för kundsajtens kustfoto. |
| Funktion | Projektrutten importerade `gallery-lightbox`. Kontaktsidan visade ett formulär. E-postleverans kräver konfiguration och kvarstår att prova. |
| Interaktion | Projekt- och kontaktadresserna öppnades direkt. Klickproven i Cursors instrumenterade flik bekräftade inget sidbyte. ZIP-exporten gav ingen fil i leveransen. |
| OpenClaw | Agentens hälsning syntes i byggaren. Leveransen saknar ett kvitto som knyter en OpenClaw-byggorder till den här versionen. |

**Visuell bedömning från Cursor, 7/10.** Briefträff 2, hierarki 1, läsbarhet 2, mobil 1 och huvudinteraktion 1. Bilderna visar varm bakgrund, mörk text, roströd accent och rubriken ”Kust och porträtt.” På mobil syns en röd utvecklingsbricka vid projektrubriken. Båda PNG-filerna är 2179 × 1530 pixlar och innehåller yta utanför den uppmätta vyn. Den tomma ytan i filen räcker därför inte som belägg för en layoutbugg på kundsajten. [Dator, uppmätt vy 1280 px](./01-mira-dator.png) · [Mobil, uppmätt vy 390 px](./01-mira-mobil.png).

**Ett oväntat källval.** Beställaren skrev ”Skriv inga påhittade priser, omdömen eller kundsiffror.” Telemetrin registrerade ändå `@shadcnblocks/pricing3` bland skickade recept. Cursor såg inga priser på den färdiga sidan. På PR-grenen ger samma prompt ingen prissektion i recepturvalet. Motprovet med ett uppgivet brödpris och ett godkänt citat behåller båda. Dessa prov kontrollerar rekommendationen till byggmodellen. [Integrationsprovet](../../../../../src/lib/gen/orchestrate/init-design-context.integration.test.ts).

Körkvittots versions-id, modell, tokenantal, variant och mallflaggor kontrollerades mot sparad versionstelemetri och generationslogg. Det här provet kördes på preview före publicering av arbetsgrenen. För att bedöma effekten av ett visst layoutläge behövs jämförbara byggen med belagt läge för båda.
