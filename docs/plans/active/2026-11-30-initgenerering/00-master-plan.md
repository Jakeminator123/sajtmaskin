# Init-genereringens beslut och kvitton

Granskningen utgår från [da96ce20](https://github.com/Jakeminator123/sajtmaskin/commit/da96ce20e41e15dc447ec739f75aa985e792e170). Ändringarna prövas på den lokala grenen `codex/initcanvas-rosa`. Syftet är att följa beställarens avsikt från val av byggmaterial till det som kan observeras i en specifik kundversion.

## Åtgärder och acceptansprov

- [x] **Tallkorns styckpriser.** Den sparade versionen fick ett recept för en prissektion när beställaren ville visa ett pris per bröd. Ett lokalt regressionstest för sökvägen och reservvägen återger felet och behåller explicita abonnemang och prislistor. [Körfall och acceptansprov](./prov/resultat.md#04--tallkorn-scaffold-av).
- [x] **Hitta varför orderöversikten fastnade.** Samma orderkomponent jämfördes på rot och previewprefix i två bredder. Efter en korrigerad sökvägsjämförelse återkom de två filtrerade ordrarna i alla fyra fallen. Byggpromptens ordinarie navigeringsregel och dess regressionstest täcker nu detta. [Besökarprov och kodägare](./prov/resultat.md#05--omloppsverkstan-orderöversikt).
- [ ] **Mät nästa orderöversikt.** En ny generering med samma orderbrief får visa om modellen följer den ändrade navigeringsregeln.
- [ ] **Kundens underlag före publicering.** Bekräfta fyra brödnamn och priser med Tallkorn, mottagaruppgift med Mira och att Runas hero visar ett repetitionsrum. Följ den uppdaterade versionen från lämnad uppgift till publicerat innehåll.

- [x] **Mallurval.** Väljaren ska filtrera ett känt mallnamn som beställaren uttryckligen avvisar. Prova en namngiven reserv, en konkret beställning utan relevant kandidat och standardval utan kontext. Kontrollerat i `template-inspiration.test.ts` och `finalize-prompts.test.ts`. YoYo vinner sin namngivna beställning. För ”Undvik Task Manager.” och marsvinsbeställningen avstår motorn. Versionskvittot och evalens `summary.json` bär det faktiska beslutet.
- [x] **Stil och innehåll.** Prova en fotograf med varmvit bakgrund, roströd accent och förbud mot påhittade bevis. Inspektera den sammansatta genereringsprompten. Behåll användbara kompositionsråd och kommersiella uppgifter som beställaren faktiskt tillhandahöll. `init-design-context.integration.test.ts` prövar den sammansatta systemprompten för Mira, Runa och bageriet. Fotoöppningen behålls och bageriets 58 kr och godkända citat finns kvar.
- [x] **Tekniskt underlag och layout.** Prova Auto för en presentationssajt med formulär, en app, handel, ett uttryckligt scaffoldval och en uppföljning. Teknisk kontext och scaffoldläge kontrollerades var för sig. I `orchestrate-serialize-mode.test.ts` ökar exakt samma beställning till `heavy` när endast `needsForms` växlas, med bibehållet `inspirational`. Ett separat integrationsprov använder Mailchimp. App, handel, manuellt val och uppföljning har motprov.
- [x] **Promptkvitto.** Följ ett helt, ett kortat och ett bortvalt block genom packaren och det sparade kvittot. Verifierat från textpackning till telemetrins skrivargument i `budget.test.ts`, `source-receipt.test.ts` och `persist-telemetry.test.ts`. Ett äldre kvitto utan `truncatedBlockKeys` har okänd längd för varje behållet block.
- [x] **Atlas och canvas.** Visa briefens alternativa vägar, mallbeslutet och dess grund, layoutlägena och ett reproducerbart budgetexempel i båda ytorna. Gemensamma motorfunktioner och komponenter bygger också exporten. För varianten går det att läsa det faktiska textblocket efter beställarens färgval. `render-init-atlas.test.ts` och `inspect-init.test.ts` prövar pariteten.
- [x] **Samlad verifiering.** 493 riktade prov i 25 sviter, 57 scaffoldkontroller, 6 Backoffice-prov, full typkontroll och riktad ESLint passerade. Navigationsändringen kontrollerades dessutom med 18 prov och en ny typkontroll. Källgenererade dokument, dokumentlänkar och den ordinarie kartans driftkontroll gick grönt. Webbläsaren öppnade Deep Brief, mallbesluten, varianttexten och blockkvittot vid 1280 × 900 och 375 × 667 i både rosa canvas och fristående offline-atlas. Vid 375 px hittades och rättades en överrinning i toppnavigationen. Modellbladets 47 776 byte jämfördes mot föregående export.

Arbetsgrenen synkades med `preview` vid `69043b4d`. Efter sammanfogningen gick typkontrollen och 90 prov för byggdemon, Alinas demochatt och atlasexporten igenom.

## Bedömning av den externa genomgången

| Fråga | Vad som kan beläggas | Var utfallet kan prövas |
| --- | --- | --- |
| Demo eller kundsajt | Byggdemon spelar upp en förberedd kundsajt. Den riktiga byggaren kan skapa en ny designversion. En separat Alina-dialog kan medverka i demon. | `src/app/demo/README.md`, `src/lib/builder/composer-route.ts`, init-endpointen |
| Deep Brief | En klientbrief kan finnas före serverns förmatchning. En cacheträff kan återanvända en brief. Servern kan själv beställa en brief eller fortsätta med råtext. | `useInitBrief.ts`, `src/app/api/ai/brief/route.ts`, `create-chat-stream-post.ts` |
| Scaffold, variant och mall | Registrerade kopplingar, valbara mallar, faktiskt vald mall och skickat underlag är skilda observationer. | Variantregistret, `template-inspiration.ts`, `source-receipt.ts` |
| Mallarkiv och källfiler | Helimport läser projektarkivet. Inspiration kan skicka en stilbild och upp till tre utdrag om sammanlagt högst 9 000 tecken. Utdragen är knutna till mall-id och arkivversion. Stillbildens ursprung behöver kontrolleras separat. | `src/app/api/template/route.ts`, `template-structural-extractor.ts`, Blob-manifestet |
| Modell och budget | Briefmodell och kodmodell kan skilja sig. Leverantörens steg-id och usage är körningsbevis. Modellfönster, dynamisk textbudget och faktiska tokens mäter olika saker. | `stream-format.ts`, `build-spec/token-budgets.ts`, `gen/tokens.ts` |
| Dossiers och faser | Galleri kan användas i designfasen. E-post och inloggning kan planeras för ett senare, godkänt integrationssteg. Förekomst i registret visar en möjlighet. | Dossiermanifesten, F2-urvalet och `verbatim-policy.ts`; montering och användarhandling måste prövas på sparad version |
| Visuell kvalitet | De historiska kvittona beskriver vilket underlag som följde med. De kan inte avgöra vilket scaffoldläge, vilken bild eller vilket utdrag som gav bäst resultat. | Samma brief, modell och övriga inställningar med fyra kombinationer av bild och utdrag |

## Reproducerade observationer

| Prov | Före ändringen | Kontrollpunkt |
| --- | --- | --- |
| `bold-startup` + ”YoYo - AI Version Control” | Brillance valdes med noll träffar. Samma sak hände för ”Marsvinsskötsel för dvärguppfödare”. | Väljaren med de riktiga variant- och addendumregistren |
| `clean-utility` + ”Undvik Task Manager.” | Task Manager valdes med två ordträffar. | Samma väljare och register |
| Registren | 10 scaffolds, 41 varianter, 126 kopplingar, 64 unika mallar och 313 arkivposter. Av 64 har 46 maskinskapade, 11 granskade och 7 avstängda addenda. | Omräknat från `buildInitCatalog()` och Blob-manifestet |
| Möjliga vinnare | Gamla previewkohorten gav 48 unika möjliga mallar. Åtta varianter hade en möjlig vinnare, tre ingen. Två portfoliovarianter delade sin enda kandidat. Med den nya regelns kandidater blir motsvarande antal 57, två och tre. En konkret prompt kan begränsa urvalet ytterligare. | Samma katalog under båda reglerna. Atlasens täckning räknas vid export. |
| Brillances tre filer | `app/page.tsx` (4 200 tecken), `components/numbers-that-speak.tsx` (2 700) och `app/globals.css` (1 900). De återkom eftersom samma mall vann. En utdragsväg är ingen levererad fil i kundprojektet. | `resolveVariantTemplateAddendum("zdiN8dHwaaT")` |
| Miras rutter | Beställningen utan brief och med Portfolio gav `/` och `/work`. | Motorns `buildRoutePlan()` med ordagrann svensk beställning |
| Modellbudget | 25 847 tecken i den granskade statiska kärnan och 8 078 tokens med motorns uppskattning. Manifestet och fönsterpolicyn anger 128 000 för kodmodellens normala utdatatak och 922 000 för Sol/Astras konfigurerade infönster. | `getStaticCoreFromWorkspace()`, `estimateTokens()`, modellmanifestet och `context-window.ts` |
| Dossierfiler | 1 deklarerad för gallery-lightbox, 3 för resend-contact-form och 8 för supabase-auth finns i katalogen. Montering och verklig leverans behöver mätas på kundversionen. | Manifest och respektive källmapp |
| Historiska körningar | 16 sparade initiala designversioner 1–29 november 2026 hade både mallbild och kodutdrag. Interior Design Landing förekom 8 gånger och Brillance 0. Hela systemtexten var 59 650–99 310 tecken, median 69 122,5. Medianen för leverantörens indatatokens var 17 907 bland 15 mätbara körningar. | [Operatörens aggregerade stickprov](./prov/historisk-logg.json) från delad DEV/preview. Blandade revisioner och modeller. |
| Historiska kontroller | Både [CI](https://github.com/Jakeminator123/sajtmaskin/actions/runs/46316688793) och [dossiergrinden](https://github.com/Jakeminator123/sajtmaskin/actions/runs/46316688794) rapporterade success på da96ce20. Bland annat quality-tests och de tunga dossierjobben hoppades över. | Jobbstatus från GitHub för respektive körning |
| Tidigare visuell evidens | SM-135 dokumenterar 0/8 knappar och senare 1/1 med kontrast 9,06:1 på olika sajter. Augustiarbetet ändrade tre startfiler. Ingetdera jämför inspirational och structural på samma beställning. | [Buggraden](../../../../BUG-SWARM-BACKLOG.md), [kompositionsplanen](../../avklarat/2026-08-21-scaffold-komposition-och-stad/00-master-plan.md) |

## Separat produktverifiering

- [x] **Bevara App, bokning och en textöppning i samma order.** På dator och mobil öppnade huvudknappen bokningen. Ordern innehöll enbart bokningsfunktionen och ingen hero-media. En motstridig Deep Brief provades i motorn. [Klickprov, order och regressionstest](./prov/rosa-guiden.md#rättningar-efter-granskningen).
- [x] **Öppna kundvalen från den vanliga demopausen.** Webbläsarprovet går från första prompten till tre stopp, tillbaka till samma paus och fram till en order med både galleri och formulär. [Omfattning och orderfält](./prov/rosa-guiden.md).
- [ ] **Prova kombinationen på nästa genererade version.** Öppna galleriet, följ startknappen till formuläret och kontrollera vilket besked besökaren får vid inskick på dator och mobil.

- [x] **Granska byggmotorns tio omdömen.** [Den oberoende matrisen](./prov/granskning-av-byggmotorn.md) jämför den äldre revisionens påståenden med kod och besökarprov. [Tekniknoten](./prov/ordmatchning-och-modellval.md) redovisar exakt när ord, semantisk likhet och hash påverkade valet och hur en modell kan jämföras med den nuvarande inspirationsväljaren.

- [x] **Rosa guidens tre kundval.** Kafé Linneas slutversion har en kundrutt med tre fungerande menylänkar och ett galleri som går att öppna, bläddra i och stänga. Kunden bytte Alinas bildförslag mot video och drog filmen under rubriken. Den spelades från början till slut på mobil och dator. V1:s placeringsfel, v2:s saknade orderbelägg och v3:s verifierade filrevision finns i [protokollet och versionskvittot](./prov/rosa-guiden.md).

- [x] **Sex manuella kundbyggen i Cursor.** [Provprotokollet](./prov/provprotokoll.md) innehåller beställningarna och interaktionerna. [Körresultaten](./prov/resultat.md) knyter varje bedömning till en sparad version. Den [oberoende GitHub-granskningen](./prov/prompt-till-github-granskare.md) beskriver vad som går att belägga i kod.
- [ ] **Effekten av stilreferenser.** Samma brief och samma modellkörningsinställningar med ingen referens, enbart bild, enbart kod och båda. Sex olika sajter kan visa felmönster. En jämförelse med fasta förutsättningar behövs för att uppskatta effekten av en enskild kanal.
