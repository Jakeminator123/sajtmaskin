> Status: Archived
> Not current architecture.
> Do not use as runtime guidance.
> Replaced by: [Aktiv router för planer](../active/README.md)

Parkerad idé, inte påbörjad. Ingen kod är skriven, och inget här är beslutat utom där det står «beslut». Ta upp på Jakobs begäran och kontrollera läget i koden först: planen skrevs 2026-12-10 mot `preview` 50ff2b5c4.

# Kostnadsfria utkastet: karta, kontaktuppgifter, varianter och redigering

## Avsiktsförklaring

Bolag som klickar på länken i kampanjmejlet landar på `/kostnadsfri/<slug>`. Där ser de ett HTML-utkast av sin sajt, och ovanpå det ligger mini-wizarden (rutan med Alinas frågor). Jakob vill att den sidan ska visa mer av det vi redan vet om bolaget och ge bolaget fler sätt att påverka utkastet innan de trycker på «Bygg vår sajt».

Jakobs egna ord, 2026-12-10:

> Google Maps ska användas i en aningen mindre karta i '/kostnadsfri'-länkens html-overlay där de andra frågorna och Alina finns. Det ska utgå från det underlag som kommer med för respektive företag som kommer in via mailen/länken, och alltså peka ut på karta var de finns. Telefonnummer och email ska också kunna läggas in, men på ett smart sätt som främst kommer att ses i html-canvasen för deras bolag och sedan till själva sajten de bygger.

Tidigare i samma samtal bad han också om:

- att kunna ändra designen på mini-wizarden och Alina ovanpå utkastet,
- dra-och-släpp i utkastet: lägga till sektioner, flytta bilder, byta bakgrundsfärg,
- att fler mallar (scaffolds) än `landing-page` ska kunna väljas, och att företagssajter oftare ska starta från en app-grund,
- en undermeny med varianter av utkastet.

Varför spåret finns: utkastet är det första bolaget ser. I provkörningen 2026-12-09 fick 6 av 36 utkast ett tema eller en rubrik som inte passade bolaget (bedömning ur loggarna; registret över de 36 provbyggena ligger lokalt hos Jakob i mappen `bygglogg-korning`, utanför repot). En karta med rätt plats och bolagets egna kontaktuppgifter gör utkastet igenkännbart direkt, och fler val före bygget minskar risken att första bygget hamnar fel.

## Matris

Storlek: S = under en dag, M = några dagar, L = en vecka eller mer med arkitekturbeslut. Storlekarna är skattningar.

| Nr | Önskemål | Finns redan | Saknas | Hinder och beslut | Storlek | Påverkan 1–5 |
|---|---|---|---|---|---|---|
| 1 | Undermeny med varianter av utkastet | 14 teman, 2 paletter och 3 layouter per tema. Utseendet (`look`) väljs i dag ur en hash av bolagsnamnet | En väljare i mini-wizarden som byter tema, palett och layout och ritar om utkastet | Inget beslut i vägen. Valet måste följa med till första bygget som referens | S–M | 4 |
| 2 | Fler mallar än `landing-page` | Kanalen `scaffoldMode`/`scaffoldId` finns i byggbegäran. Tio mallar finns | Kampanjflödet skickar inte med något mallval. Ingen fråga i mini-wizarden | Hänger ihop med mallvalsutredningen (app som startgrund) och planen `active/2026-12-08-tolkning-i-stallet-for-ord` | S–M | 4 |
| 3 | Ny design på mini-wizarden och Alina | Komponenten `src/components/kostnadsfri/quick-demo-page.tsx` med stora tester (över 1 100 rader) | Själva designen | Beslut 2026-12-09: fast manus och «inga nya paket: Tailwind och CSS». Testerna låser mycket text och ordning | M | 3 |
| 4a | Liten Google-karta i mini-wizarden (Jakobs ord ovan) | Google Maps används redan i appens egna rutor (`src/lib/google-maps-loader.ts`, `location-picker.tsx`), nyckeln heter `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`. Mini-wizarden är appens egen yta, alltså utanför utkastets låsta ram | Kartrutan, adress till kartan, och att kartan bara visas när adressen är bekräftad eller tydligt märkt | Adressen i registret är ofta ägarens hem eller en c/o-adress (se nedan). Kostnad per kartvisning hos Google är inte kontrollerad | M | 4 |
| 4b | Karta inne i själva utkastet | Inget | Utkastet ligger i en ram med `sandbox=""` och hämtar inget utifrån | Kräver att ramens spärr och sidans CSP öppnas. Säkerhetsbeslut | L | 2 |
| 4c | Karta i den byggda sajten | Byggblocket `maplibre-map` (MapLibre + OpenFreeMap, ingen nyckel, overifierat). Det behöver latitud och longitud | Geokodning från adress till koordinater. Adress till byggprompten | Beslut D3 måste ändras (se nedan) | M | 4 |
| 5 | Telefon och e-post i utkastet och sedan i sajten | `kostnadsfri_pages.contact_email` finns. Telefon finns inte som fält | Fält i mini-wizarden där bolaget själv skriver eller bekräftar telefon och e-post, och att de ritas in i utkastet och skickas till bygget | Beslut D3. Uppgifter bolaget själv skriver in är en annan sak än uppgifter ur registret, men beslutet måste säga det | M | 4 |
| 6 | Dra-och-släpp i utkastet | Utkastet är en färdig HTML-sträng med fast sektionsordning | Redigerbar modell av utkastet, bildfält, uppladdning, sparning, och översättning till första bygget | Arkitekturbeslut. Störst risk av allt här | L | 3 |

Till rad 6, Jakobs idé 2026-12-10: en gemensam, dynamisk lista per sajt över sektioner och deras ordning (sidhuvud, hero, erbjudande, kontakt, sidfot). Både utkastet och första bygget läser listan, och dra-och-släpp i utkastet ändrar den. I dag finns ingen sådan lista: utkastet görs av 14 HTML-teman, och bygget utgår från mallens (scaffoldens) filer, som modellen i Auto-läget får som inspiration och bygger om.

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

Ordförklaring: i koden heter ett äldre formulär `mini-wizard.tsx`. Jakob menar med «mini-wizarden» Alinas ruta ovanpå utkastet, som i koden ligger i `quick-demo-page.tsx`.

## Jakobs besked 2026-12-10, efter mätningen

> Pratar vi denna html-skiss-kostnadsfri-ingång så ska adress låsas upp för Alina och Sajtmaskin och detta flöde att också kunna ha som underlag, för att också få det som val i mini-wizarden och utkastet.

Det gäller bara den kostnadsfria vägen (mejllänk, utkast, Alina), inte beställningar i fri text. Beskedet är inte infört i `docs/decisions/README.md`; den som bygger rad 4a eller 5 skriver beslutsraden i samma ändring. Min tolkning, som Jakob inte har bekräftat: adressen visas för bolaget självt som ett val, och den når den byggda sajten först när bolaget har valt den, eftersom den ofta är en bostad.

## Det som måste beslutas först

1. **Beslut D3 (2026-12-07)**: första byggets prompt får namn, bransch, ort, verksamhetstext och registreringsår, «aldrig org.nr, e-post, telefon, kontaktperson eller adress». Rad 4a, 4c och 5 kräver en ny beslutsrad i `docs/decisions/README.md` som följer beskedet ovan: uppgifter som bolaget själv har valt, skrivit in eller bekräftat i mini-wizarden får följa med; uppgifter direkt ur registret får det fortfarande inte utan bolagets val.
2. **Adressens kvalitet och integritet**: `KostnadsfriCompanyProfile.streetAddress` i `src/lib/kostnadsfri/company-profile.ts` säger att adressen ofta är en c/o-adress hos revisor och att den «lagras men förifylls inte som besöksadress — bekräftelse senare, inte auto-publicera». Mätt i produktionen 2026-12-10 (924 bolag, bara läsning): 99,5 % har gatuadress, 29 % är c/o, och nästan alla c/o går till en privatperson (26 %); bara cirka 1 % går till en redovisningsbyrå. 5 % har lägenhetsnummer. Bolagen är nyregistrerade, så adressen är sannolikt ofta ägarens hem (bedömning). Skälet att inte visa adressen utan bekräftelse är alltså integritet mer än träffsäkerhet. Kartan bör visa orten (finns för 99,7 %) tills bolaget har bekräftat adressen. Telefon och koordinater finns inte sparade någonstans; adressen kommer från Bolagsverkets kungörelser (fältet «Postadress»).
3. **Google eller MapLibre**: Jakob har sagt Google Maps för rutan i mini-wizarden. För den byggda sajten finns bara MapLibre-blocket i dag. Kostnad och villkor för Google-kartan är inte kontrollerade.
4. **Mini-wizardens beslut 2026-12-09** («inga nya paket») gäller tills det ändras. Google-kartan går att ladda med den befintliga laddaren utan nytt paket; det är inte provat på den här sidan.
5. **Projektregeln om nya ytor** (`project-phase-priorities.mdc`): varje rad här är en ny yta eller funktion och ska ha Jakobs uttryckliga ja innan kod skrivs.

## Föreslagen ordning när spåret tas upp

| Steg | Innehåll | Varför först |
|---|---|---|
| 1 | Rad 1: variantväljare | Minst, inga beslut i vägen, rättar utkast som hamnat i fel tema |
| 2 | Rad 5 + nytt D3-beslut: bolaget skriver in telefon och e-post | Öppnar för rad 4a och 4c |
| 3 | Rad 4a: kartrutan i mini-wizarden, ort först, adress efter bekräftelse | Jakobs huvudönskemål |
| 4 | Rad 4c: kartan följer med till den byggda sajten | Kräver geokodning |
| 5 | Rad 2 efter mallvalsutredningen, rad 3 vid behov | Beror på andra spår |
| – | Rad 4b och 6 | Bara efter eget arkitekturbeslut |

## Gränser mot andra spår (läget 2026-12-10)

- Mini-wizardens kod ändrades samma dygn av spår V (kryssrutan «Bara en sida, som utkastet», PR #2098) och samordnaren hade Alinas kampanjröst på gång (`src/app/api/alina/[...path]/route.ts`, `alina-build-voice.ts`). Kontrollera öppna PR:er mot de filerna och fråga Jakob innan de rörs.
- Bokningsförslag, demoläge och frågeflik hör till tolkningsplanen (förslagskortet PR-9), inte hit.

## Inte kontrollerat

- Vad Google tar betalt per kartvisning och om nyckeln i miljön tillåter sidan `/kostnadsfri`.
- Om sidans CSP (`src/proxy.ts`) släpper igenom Google-kartan på just den sidan.
- Hur stor andel av adresserna som är en verksamhetslokal och inte ett hem. Det går inte att se i det som sparas.
- Vad bolag utan förberett utkast möter när de öppnar sin länk. 137 av 924 bolag hade ett förberett utkast vid mätningen, vilket krävs för att länken ska visa Alinas ruta.
