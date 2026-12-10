> Status: Archived
> Not current architecture.
> Do not use as runtime guidance.
> Replaced by: [Aktiv router för planer](../active/README.md)

Parkerad idé. Steg 1 (rad 1, variantväljaren) är byggt på Jakobs uppdrag 2026-12-10; resten är inte påbörjat, och inget här är beslutat utom där det står «beslut». Ta upp på Jakobs begäran och kontrollera läget i koden först: planen skrevs 2026-12-10 mot `preview` 50ff2b5c4 och kontrollerades samma dag mot c2fb201d7.

Steg 1 avviker från rad 1 där koden säger annat: temat är branschen (frågor, planens delar och funktioner hör till det), så väljaren byter inte tema. Den byter utkastets sex utseenden inom temat, tre layouter gånger två paletter, och bara för tema-utkast; fotomallarna (kafé, frisör, vildmark) har inga. Kontraktet står i [`kostnadsfri-mail-register.md`](../../contracts/kostnadsfri-mail-register.md) under «Utkastets utseende».

# Kostnadsfria utkastet: karta, kontaktuppgifter, varianter och redigering

## Avsiktsförklaring

Bolag som klickar på länken i kampanjmejlet landar på `/kostnadsfri/<slug>`. Där ser de ett HTML-utkast av sin sajt, och ovanpå det ligger mini-wizarden (rutan med Alinas frågor). Jakob vill att den sidan ska visa mer av det vi redan vet om bolaget och ge bolaget fler sätt att påverka utkastet innan de trycker på «Bygg vår sajt».

Jakobs egna ord, 2026-12-10:

> Google Maps ska användas i en aningen mindre karta i '/kostnadsfri'-länkens html-overlay där de andra frågorna och Alina finns. Det ska utgå från det underlag som kommer med för respektive företag som kommer in via mailen/länken, och alltså peka ut på karta var de finns. Telefonnummer och email ska också kunna läggas in, men på ett smart sätt som främst kommer att ses i html-canvasen för deras bolag och sedan till själva sajten de bygger.

Tidigare i samma samtal bad han också om:

- att kunna ändra designen på mini-wizarden och Alina ovanpå utkastet,
- dra-och-släpp i utkastet: lägga till sektioner, flytta bilder, byta bakgrundsfärg,
- att fler scaffolds än `landing-page` ska kunna väljas, och att företagssajter oftare ska starta från en app-grund,
- en undermeny med varianter av utkastet.

Varför spåret finns: utkastet är det första bolaget ser. I provkörningen 2026-12-09 fick 6 av 36 utkast ett tema eller en rubrik som inte passade bolaget (bedömning ur loggarna; registret över de 36 provbyggena ligger lokalt hos Jakob i mappen `bygglogg-korning`, utanför repot). En karta med rätt plats och bolagets egna kontaktuppgifter gör utkastet igenkännbart direkt, och fler val före bygget minskar risken att första bygget hamnar fel.

## Matris

Storlek: S = under en dag, M = några dagar, L = en vecka eller mer med arkitekturbeslut. Storlekarna är skattningar.

| Nr | Önskemål | Finns redan | Saknas | Hinder och beslut | Storlek | Påverkan 1–5 |
|---|---|---|---|---|---|---|
| 1 | Undermeny med varianter av utkastet | 14 teman, 2 paletter och 3 layouter per tema. Utseendet (`look`) väljs i dag ur en hash av bolagsnamnet | En väljare i mini-wizarden som byter tema, palett och layout och ritar om utkastet | Inget beslut i vägen. Valet måste följa med till första bygget som referens | S–M | 4 |
| 2 | Fler scaffolds än `landing-page` | Kanalen `scaffoldMode`/`scaffoldId` finns i byggbegäran. Tio scaffolds finns | Kampanjflödet skickar inte med något scaffoldval. Ingen fråga i mini-wizarden | Hänger ihop med en utredning om scaffoldval från samma dag (app som startgrund, inte incheckad) och planen [Tolkning i stället för ordmatchning](../active/2026-12-08-tolkning-i-stallet-for-ord/00-master-plan.md) | S–M | 4 |
| 3 | Ny design på mini-wizarden och Alina | Komponenten `AlinaCube` i `src/components/kostnadsfri/alina-cube.tsx` (drygt 1 000 rader), som `quick-demo-page.tsx` visar ovanpå utkastet. Sidans tester är stora (över 1 100 rader) | Själva designen | Beslut D2 (2026-12-07): frågorna är fasta per branschtema, inte genererade. Beslutet om Alinas kub (2026-12-09): «Inga nya paket: Tailwind och CSS». Testerna låser mycket text och ordning | M | 3 |
| 4a | Liten Google-karta i mini-wizarden (Jakobs ord ovan) | Google Maps används redan i appens egna rutor (`src/lib/google-maps-loader.ts`, `location-picker.tsx`), nyckeln heter `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`. Det äldre formuläret på samma sida (`mini-wizard.tsx`) laddar redan kartan via platsväljaren. Mini-wizarden är appens egen yta, alltså utanför utkastets låsta ram | Kartrutan i `alina-cube.tsx`, adress till kartan, och att kartan visar orten tills bolaget har bekräftat adressen | Adressen i registret är ofta ägarens hem eller en c/o-adress (se nedan). Två ratificerade beslut står i vägen: D3 och raden 2026-09-15 «Kostnadsfri / bolagsdata» («`streetAddress` förifylls inte som besöksadress»). Kostnad per kartvisning hos Google är inte kontrollerad | M | 4 |
| 4b | Karta inne i själva utkastet | Inget | Utkastet ligger i en ram med `sandbox=""` och hämtar inget utifrån | Kräver att ramens spärr öppnas, och utkastet ärver sidans CSP, som stoppar inbäddad kod när `CSP_ENFORCE` är på. Säkerhetsbeslut | L | 2 |
| 4c | Karta i den byggda sajten | Byggblocket `maplibre-map` (MapLibre + OpenFreeMap, ingen nyckel, overifierat). Det behöver latitud och longitud, och det tas bara med när briefen uttryckligen ber om en karta (förmågan `map-display`) | Geokodning från adress till koordinater. Adress till byggprompten. Ett sätt att beställa kartan: enligt tolkningsplanens beslut D6 ska en karta utan uttrycklig beställning bli ett förslagskort som byggs på klick; kortet (PR-9) var inte byggt 2026-12-10 | D3 och raden 2026-09-15 måste ändras för adressen (se nedan) | M | 4 |
| 5 | Telefon och e-post i utkastet och sedan i sajten | `kostnadsfri_pages.contact_email` finns (ur registret). Telefon finns inte som fält. Byggkortet frågar redan efter telefon och e-post medan första bygget pågår (`CONTACT_QUESTION` i `src/lib/kostnadsfri/alina-build-guide.ts`, beslut 2026-12-09 «Alinas frågor om affären medan första bygget pågår»); svaret blir ett förslag på första ändringen | Att uppgifterna kan anges redan vid utkastet och ritas in i det. Den befintliga frågan ska flyttas eller återanvändas, inte dubbleras: ägarens ord i samma beslut är «se till att vi inte skapar en parallell väg» | Inget nytt D3-beslut behövs för det bolaget självt skriver: beslutet 2026-12-09 säger «D3 gäller registeruppgifter som vi lägger i prompten, inte det kunden själv skriver». Flyttas frågan till utkastet ska två rader uppdateras i samma ändring: raden 2026-12-09 (frågan ligger i byggkortet, och kundens text stannar i webbläsaren tills kunden själv skickar den) och raden 2026-12-07 (Alina ställer högst tre frågor på utkastet). Registrets e-post får enligt D3 inte läggas i byggprompten | M | 4 |
| 6 | Dra-och-släpp i utkastet | Utkastet är en färdig HTML-sträng med fast sektionsordning | Redigerbar modell av utkastet, bildfält, uppladdning, sparning, och översättning till första bygget | Arkitekturbeslut. Störst risk av allt här | L | 3 |

Till rad 6, Jakobs idé 2026-12-10: en gemensam, dynamisk lista per sajt över sektioner och deras ordning (sidhuvud, hero, erbjudande, kontakt, sidfot). Både utkastet och första bygget läser listan, och dra-och-släpp i utkastet ändrar den. I dag finns ingen sådan lista: utkastet görs av 14 HTML-teman, och bygget utgår från scaffoldens filer, som modellen i Auto-läget får som inspiration och bygger om.

## Karta: adress, koordinater och tjänst är olika saker

| Sak | Vad det är | Var det finns i dag | Vad det används till |
|---|---|---|---|
| Ort | Ortsnamn ur bolagsregistret | Följer med till utkastet och första byggets prompt (tillåtet enligt D3) | Text i utkast och sajt |
| Gatuadress | Text ur bolagsregistret | Lagras i bolagets profil (`streetAddress`), visas ingenstans | Inget i dag |
| Koordinater | Latitud och longitud, det en karta behöver för att sätta en nål | Sparas inte för kampanjbolag. Googles platsväljare ger dem, men kampanjens äldre formulär (`src/components/kostnadsfri/mini-wizard.tsx`, rad 407–417) behåller bara ortsnamnet | Krävs av kartblocket i byggda sajter |
| Google Maps | Karttjänst med nyckel | Bara i Sajtmaskins egna rutor: platsväljaren och konkurrentkartan | Välja plats. Kan göra adress till koordinater |
| MapLibre + OpenFreeMap | Fri karta utan nyckel | Byggblocket `maplibre-map` i kundens byggda sajt. Overifierat | Ritar karta om koordinater finns, annars adressen som text |

Spårat 2026-12-10: byggarens guide skickar koordinaterna bara till konkurrentanalysen och konkurrentkartan; byggprompten får bara ortsnamnet. Ingen kod gör en adress till koordinater. Kartblocket klarade ett webbläsarprov med fasta koordinater samma dag (resultatet ligger lokalt hos Jakob i `bygglogg-korning/byggblock-prov`, utanför repot).

Kedjan som saknas: adress → koordinater (Google kan göra det) → sparas på bolaget → visas i mini-wizardens kartruta (Google) → följer med till bygget → ritas i sajten (MapLibre). I dag bryts den redan vid första pilen.

Ordförklaring: i koden heter ett äldre formulär `mini-wizard.tsx`; det hör till den klassiska vägen (`KostnadsfriPage`). Jakob menar med «mini-wizarden» Alinas ruta ovanpå utkastet. Den är komponenten `AlinaCube` i `alina-cube.tsx`, som `quick-demo-page.tsx` visar.

## Jakobs besked 2026-12-10, efter mätningen

> Pratar vi denna html-skiss-kostnadsfri-ingång så ska adress låsas upp för Alina och Sajtmaskin och detta flöde att också kunna ha som underlag, för att också få det som val i mini-wizarden och utkastet.

Det gäller bara den kostnadsfria vägen (mejllänk, utkast, Alina), inte beställningar i fri text. Beskedet är inte infört i `docs/decisions/README.md`; den som bygger rad 4a eller 4c skriver beslutsraden i samma ändring. Frågan står i `BUG-SWARM-BACKLOG.md` under «Väntar på ägarbeslut». Min tolkning, som Jakob inte har bekräftat: adressen visas för bolaget självt som ett val, och den når den byggda sajten först när bolaget har valt den, eftersom den ofta är en bostad.

## Det som måste beslutas först

1. **Beslut D3 (2026-12-07, kompletterat 2026-12-08)**: första byggets prompt får företagets namn, bransch och ort plus svaren, och sedan 2026-12-08 också verksamhetstexten och registreringsåret, «aldrig org.nr, e-post, telefon, kontaktperson eller adress». Beslutet 2026-12-09 «Alinas frågor om affären medan första bygget pågår» preciserar att D3 gäller registeruppgifter som vi lägger i prompten, inte det kunden själv skriver. Följd: rad 5 kräver inget nytt D3-beslut så länge bolaget skriver uppgifterna självt, men raderna 2026-12-09 och 2026-12-07 ska uppdateras om frågan flyttas till utkastet (se rad 5). Rad 4a och 4c, där adressen kommer ur registret, kräver en ny beslutsrad i `docs/decisions/README.md` som följer beskedet ovan och som ändrar både D3 och raden 2026-09-15 «Kostnadsfri / bolagsdata» («`streetAddress` förifylls inte som besöksadress»).
2. **Adressens kvalitet och integritet**: `KostnadsfriCompanyProfile.streetAddress` i `src/lib/kostnadsfri/company-profile.ts` säger att adressen ofta är en c/o-adress hos revisor eller annat bolag och att den «lagras men förifylls inte som besöksadress — bekräftelse senare, inte auto-publicera». Mätt i produktionen 2026-12-10 (924 bolag, bara läsning): 99,5 % har gatuadress, 29 % är c/o och 5 % har lägenhetsnummer. I 26 % saknar c/o-namnet varje företagsord, vilket tyder på en privatperson; bara cirka 1 % går tydligt till en redovisningsbyrå. Den uppdelningen gjordes maskinellt mot en ordlista och är inte genomgången för hand. Bolagen är nyregistrerade, så adressen är sannolikt ofta ägarens hem (bedömning). Skälet att inte visa adressen utan bekräftelse är alltså integritet mer än träffsäkerhet. Kartan ska visa orten (finns för 99,7 %) tills bolaget har bekräftat adressen. Telefon och koordinater finns inte sparade någonstans; adressen kommer från Bolagsverkets kungörelser (fältet «Postadress»).
3. **Google eller MapLibre**: Jakob har sagt Google Maps för rutan i mini-wizarden. För den byggda sajten finns bara MapLibre-blocket i dag. Kostnad och villkor för Google-kartan är inte kontrollerade. Sidans CSP (`src/proxy.ts`) tillåter redan Googles kartdomäner (`maps.googleapis.com`, `maps.gstatic.com`) och är bara rapporterande så länge `CSP_ENFORCE` inte är satt.
4. **Beslutet om Alinas kub (2026-12-09)**, «Inga nya paket: Tailwind och CSS», gäller tills det ändras. Google-kartan går att ladda med den befintliga laddaren utan nytt paket, och det äldre formuläret på samma sida gör redan det. Det är inte provat i Alinas ruta.
5. **Projektregeln om nya ytor** (`project-phase-priorities.mdc`): varje rad här är en ny yta eller funktion och ska ha Jakobs uttryckliga ja innan kod skrivs.

## Föreslagen ordning när spåret tas upp

| Steg | Innehåll | Varför först |
|---|---|---|
| 1 | Rad 1: variantväljare | Minst, inga beslut i vägen, rättar utkast som hamnat i fel tema |
| 2 | Rad 5: telefon och e-post kan anges vid utkastet, med byggkortets befintliga fråga | Inget nytt D3-beslut behövs, bara uppdaterade rader för var frågan ställs. Uppgifterna hör ihop med kartrutan |
| 3 | Ny beslutsrad för adressen, sedan rad 4a: kartrutan i mini-wizarden, ort först, adress efter bekräftelse | Jakobs huvudönskemål |
| 4 | Rad 4c: kartan följer med till den byggda sajten | Kräver geokodning |
| 5 | Rad 2 efter utredningen om scaffoldval, rad 3 vid behov | Beror på andra spår |
| – | Rad 4b och 6 | Bara efter eget arkitekturbeslut |

## Gränser mot andra spår (läget 2026-12-10)

- Alinas ruta (`alina-cube.tsx`, `quick-demo-page.tsx`) ändrades samma dygn: kryssrutan «Bara en sida, som utkastet» kom i #2106, och #2117 ändrade hur den nollställs. Samordnaren hade Alinas kampanjröst på gång (`src/app/api/alina/[...path]/route.ts`, `alina-build-voice.ts`). Kontrollera öppna PR:er mot de filerna och fråga Jakob innan de rörs.
- Bokningsförslag, demoläge och frågeflik hör till tolkningsplanen (förslagskortet PR-9), inte hit.

## Inte kontrollerat

- Vad Google tar betalt per kartvisning och om nyckeln i miljön tillåter sidan `/kostnadsfri`.
- Hur stor andel av adresserna som är en verksamhetslokal och inte ett hem. Det går inte att se i det som sparas.
- Vad bolag utan förberett utkast möter när de öppnar sin länk. 137 av 924 bolag hade ett förberett utkast vid mätningen, vilket krävs för att länken ska visa Alinas ruta.
