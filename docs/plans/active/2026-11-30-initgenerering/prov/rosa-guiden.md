# Kafé Linnea genom den rosa guiden

Detta är ett eget prov av den guidade byggordern. De sex jämförande Cursor-byggena redovisas i [fallrapporten](./resultat.md).

## Från den vanliga demopausen till en beställning

På `/demo/builder` öppnar **Bygg steg för steg** den rosa guiden direkt från struktur- eller designpausen. Samma länk finns på den färdiga exempelsajten. **Tillbaka till demon** återgår till samma exempelkörning. I sista steget visar **Din beställning** kundens ursprungliga text och valen som ska skickas.

Kundprovet med Strandlinjen motiverade två samtidiga besökarfunktioner. Nu går det att välja en huvudfunktion och kryssa i fler. Med formuläret som huvudfunktion och galleriet som tillval syns båda i skissen. För att ta emot mejl behöver kunden ansluta Resend och ange en mottagaradress. [Gränssnittet vid provet](https://github.com/Jakeminator123/sajtmaskin/blob/dc6aa89bea0d5bda100568a48c2454435abdd765/src/app/demo/_components/rosa-guidance.tsx) · [Skissens order](../../../../../src/app/demo/_lib/rosa-guide.ts).

Webbläsarprovet vid 1360 och 390 px följde samma idé från demostarten till pausen, valde tre sidor, formulär, galleri och en film efter rubriken. Återgången öppnade samma paus och valen låg kvar när guiden öppnades igen. Vid byggklicket fångade provet begäran till `/api/prompts` före servern. Den innehöll originaltexten, båda funktions-id:n i `dossierIds`, formuläret i `primaryDossierId` och den valda filmplaceringen. Provet slutade där. Hur en ny genererad kundsajt följer just den kombinationen återstår att mäta. [Orderkontraktet](../../../../../src/lib/builder/guided-build-choices.ts) · [Kontroll av byggprompten](../../../../../src/lib/gen/orchestrate/init-design-context.integration.test.ts).

## Fråga Alina vid ett vägval

På preview kan en inloggad administratör skriva en egen fråga om sidstruktur, funktioner eller utseende. **Fråga Alina om mitt val** skickar frågan till `openclaw:alina-init`. Alina ser beställningen, det aktuella stegets kandidater, de markerade alternativen i skissen och kundens låsta val. Svaret kan ge två alternativ, ett enda vid begränsat urval, eller avstå. Varje kort visar skälet och vad besökaren kan se eller göra. **Prova** ändrar skissen. **Bygg kundsajten** skickar den godkända beställningen till den ordinarie byggaren. [Rådgivning](../../../../../src/app/api/demo/alina/advice/route.ts) · [Kundens följdfråga och byggklick](../../../../../src/app/demo/_components/rosa-guidance.test.tsx).

## Rättningar efter granskningen

**Ateljé Ljunndal.** Ett prov från den lokala demostarten på `6b334fdbe` använde DEV-inloggning och en riktig byggorder. Alina gav råd om en sammanhängande sida och om galleri med kontaktformulär. Två stilfrågor gav 503 efter att gatewayen hade svarat 200. Ett isolerat omprov med samma fråga gav två giltiga stilkort, med bildrådet inuti det första kortet. Parsern avvisade då båda. Rättningen läser ett sådant bildråd separat och behåller de giltiga stilkorten även om bildrådet strider mot kundens val. [Omprov av svar, främmande id och låst video](../../../../../src/lib/openclaw/alina-advice.test.ts).

Byggmotorn sparade version `48704ced-748b-43e7-887d-6a379562f0db`. Den färdiga Fly-sidan visade namnet och lördagstiden 11–15. Besökaren öppnade **Förstora Havre** och samma vasbild växte från 368 × 316 till 710 × 610 px. **Stäng bilden** återställde galleriet. Provet omfattade ingen mejlleverans. [Kundsajt](https://p-70f3d7fe4dc63aa85569.vm.sajtmaskin.com/d74a6ccb-ca57-437f-9ab3-1065c80213b4).

Den externa granskaren följde App-valet från landningen med beställningen ”En textsida utan bilder eller galleri. Besökaren ska boka en tid.” På samma demokod som den gemensamma previewn visade sammanfattningen galleri och bild före rubriken. Den utgående ordern innehöll också `buildTarget: website`. [Ursprungligt orderinnehåll och revision](./granskning-av-byggmotorn.md#extern-granskning-den-30-november-kl-0850).

Efter rättningen följde Chrome samma beställning med 1360 respektive 390 px bredd. På båda skärmarna visade sammanfattningen **App**, **Boka en tid** och **Enbart text**. Skissen hade varken galleri eller medieyta vid rubriken. Besökaren kunde öppna bokningen och prova en tid. Skissen upplyste om att ingen tid reserverats och att kundens Cal.com-kalender behövs för riktiga bokningar. [Bokningsappens beställning och skiss](./rosa-bokningsapp.png).

Den utgående ordern innehöll ursprungstexten, `buildTarget: app`, `siteType: appshell`, `hero.kind: none`, en enda funktion (`calcom-booking`) och ett uttryckligt bortval av `gallery-lightbox`. Huvudknappen pekade på bokningsfunktionen. Ett separat motorprov matade in en Deep Brief som ändå föreslog galleri. Den slutliga instruktionen till kodmodellen behöll bokningen. [Mottagarens regressionsprov](../../../../../src/lib/gen/orchestrate/init-dossier-exclusions.test.ts) · [Prov av prompten med en motstridig brief](../../../../../src/lib/gen/orchestrate-content-preset.integration.test.ts).

Vägen via den vanliga demopausen gav samma order på dator. I ett annat besökarprov bad kunden först om ett klickbart bildgalleri men bytte sedan huvudfunktion till bokning i guiden. Sammanfattningen och skissen visade bokningen. Ordern behöll kundens ursprungliga ord, bokning som enda vald funktion och galleri i listan över bortval.

I ett lokalt Chrome-prov fick beställningen ”Visa programmet för vår konferens.” behålla öppet val av projekttyp, struktur, stil och huvudmotiv. Exempelbilden syntes i skissen. Den utgående ordern saknade hero och variant och hade en tom funktionslista. I motprovet valde kunden Hemsida, galleri, varm stil och bild. Då innehöll ordern `website`, `gallery-lightbox`, `warm-local` och den valda bilden. Båda proven följde demostarten till den faktiska POST-begäran mot `/api/prompts`. En lokal testsvarare avbröt där före generering.

Före preview-mergen reproducerades två fel på `0edc37b7e`. Ett byggklick under filmuppladdning kunde beställa den tidigare bilden. Ett sent uppladdningssvar kunde skriva över en senare flytt i skissen. Nu väntar byggknappen på filen och uppladdningen tillhör skissen även vid stegbyte eller hopfälld mobilchatt. Vid fel kan kunden försöka igen eller uttryckligen behålla befintligt media. [Uppladdningen vid provet](https://github.com/Jakeminator123/sajtmaskin/blob/dc6aa89bea0d5bda100568a48c2454435abdd765/src/app/demo/_components/use-guide-video.ts) · [Regressionstester vid provet](https://github.com/Jakeminator123/sajtmaskin/blob/dc6aa89bea0d5bda100568a48c2454435abdd765/src/app/demo/_components/demo-screen.test.tsx).

Versionskontrollen kunde även spara ett godkänt resultat om databasen tillfälligt inte gick att läsa före heroprovet. Nu kan samma revision provas igen efter ett läsfel. Finns redan ett godkänt kvitto som saknar herodelen trots en bekräftad order, får en körning ta hand om omprovet. Vid tillfälliga läsfel svarar versionsdiagnostiken med HTTP 503 och `Retry-After`. [Versionskontrollen](../../../../../src/lib/gen/verify/version-product-postcheck.ts) · [Regressionstest av samtidiga försök](../../../../../src/lib/db/services/product-postcheck-runs.test.ts).

## Kafé Linneas genererade versioner

**Beställning.** Ett fiktivt kvarterskafé ville ha en svensk webbplats med en redaktionell miljöbild i öppningen, meny och ett galleri där besökaren kan öppna fotografier, bläddra och stänga.

| Stopp | Kundens val | Observation i demobyggaren |
|---|---|---|
| Sidstruktur | En sammanhängande sida | Samma beställning följde med från `/demo` till den rosa guiden. |
| Besökarfunktion | Bläddra bland bilder | Bildvisaren öppnade, visade nästa foto och gick att stänga. |
| Utseende | Varm och personlig, därefter video efter rubriken | Alinas råd i gränssnittet var **Bild före rubriken**. Efter att rådet accepterats valde kunden video och drog den till andra sidan av rubriken i Chromium. |

Rådet kom via OpenClaws textväg med HTTP 200. En separat avläsning av svarskroppen hann inte slutföras. Källan för bildförslaget är det visade och accepterade rådet. [Godtaget råd i guiden](./rosa-alinas-bild.png)

Skissen och beställningen använde samma HTTPS-adress till Sajtmaskins befintliga MP4. Kunden klickade **Bygg kundsajten** en gång. Det skapade projekt `zoXRvIaXOmDOGyhpZeKom` via `/api/prompts`, följt av ett anrop till `/api/engine/chats/stream`.

## Första kundversionen

Beställningen gjordes på `0c20a4556`. Chatten `5d377c91-8618-4ddd-ab01-b9bf28071580` fick version `7bfc2545-4d34-41f4-a235-fe18ee43a778` med filrevision `b54d1f480d92f48846c306d2b715663a`. [Öppna kundprojektets Fly-preview](https://p-c6c0fbf73a5b7b7d44be.vm.sajtmaskin.com/5d377c91-8618-4ddd-ab01-b9bf28071580)

| Kontrollerat på kundsajten | Dator, 1600 × 1080 | Mobil, 390 × 844 |
|---|---|---|
| Placering | Rubriken låg på y 177–365 och filmen på y 192–543. De visades bredvid varandra. | Rubriken slutade på y 258. Filmen började på y 473, som beställt. |
| Film | Klick på spelarens knapp flyttade tidslinjen från 0 till 1,48 s. | Tryck på spelaren flyttade tidslinjen från 0 till 1,30 s. |
| Galleri | Öppna, nästa bild och stäng fungerade. | Samma tre besökarhandlingar fungerade. |

I båda vyerna spelades den valda 24 sekunder långa exempelfilmen. Filmen visar Sajtmaskin. En kund med egen film kan ange sin video-URL i guiden. [Första versionen på dator](./rosa-v1-dator.png)

I den sparade filen `app/page.tsx` delade rubriken och filmen en behållare med `lg:grid-cols-[0.88fr_1.12fr]`. Filmen följde rubriken i HTML även när bägge syntes i samma rad. Den första automatiska kontrollen saknade en installerad Chromium-version och registrerade `playwright_unavailable`. Versionsdiagnostiken visade **Kan ej verifieras**. Mätningarna i tabellen kommer från separata kundprov i Chrome.

Efter bygget besvarade **Fråga Alina** en fråga om denna version via OpenClaw. Hon hänvisade till `app/page.tsx`, som även hämtades från den sparade versionens filer.

När utvecklingsserverns Chromium hade installerats startades förhandsvisningen om från byggaren. Vid omprovet 04.58 UTC returnerade ordinarie Product Postcheck **Avviker** med `wrong_placement` för samma version och filrevision. Den hittade rätt film med spelarkontroller och uppspelning. Filmen följde rubriken i DOM men låg bredvid den i datorvyn.

## Kundens korrigering

Klockan 05.15 UTC valde kunden **Tillämpa mitt heroval** i v1:s versionsdiagnostik på `31bef8900`. En uppföljning i samma chatt skapade version `facc3de3-a279-4259-8678-cf115725eb93` med filrevision `e26f8526977f5f31c4093dacff44d0de`. Fly levererade v2 och v1 fanns kvar.

| Besökarprov i Chrome | Dator, 1600 × 1080 | Mobil, 390 × 844 |
|---|---|---|
| Rätt mediefil under rubriken | Rubriken slutade på y 271 och videon började på y 479. Hela filmens bredd syntes. | Rubriken slutade på y 258 och videon började på y 473. Hela filmens bredd syntes. |
| Uppspelning från besökarens knapp | Tidslinjen gick från 0 till 1,58 s. | Tidslinjen gick från 0 till 0,79 s. |
| Galleri | Öppna, nästa och stäng fungerade. | Öppna, nästa och stäng fungerade. |

[Korrigerad kundsajt på dator](./rosa-v2-dator.png) · [Korrigerad kundsajt på mobil](./rosa-v2-mobil.png).

V2:s första automatiska kvitto visade **Kan ej verifieras**. En läsning begränsad till provchatten visade en telemetrirad för vardera versionens aktuella revision. Källan och placeringen fanns i v1:s byggorder. V2:s rad innehöll en BuildSpec men saknade det strukturerade herovalet. Därför kan Chrome-provet ovan belägga besökarens upplevelse även när den automatiska jämförelsen saknar underlag.

## Slutversion med verifierbar order

På `094fdbdf5` öppnade kunden v2:s diagnostik och klickade en gång på **Tillämpa herovalet från v1**. Den ordinarie uppföljningen skickade v2:s id och filrevision som byggbas och v1:s id och filrevision som uttryckligen vald orderkälla. Klockan 05.40 UTC kontrollerade byggaren automatiskt den nya versionen `e87c2962-d1c8-4f31-9f6b-97005808c8a7` på filrevision `67fd5a7e9f41ab023fa8d8d1035df8ea`.

| Ordinarie versionskontroll | Dator, 1280 px | Mobil, 375 px |
|---|---|---|
| Källa och placering | Rätt videofil. Under rubriken i HTML och på skärmen. | Samma fil och placering. |
| Spelare | Synlig yta 874 × 492 px, inbyggda kontroller och uppspelning. | Synlig yta 317 × 178 px, inbyggda kontroller och uppspelning. |
| Utfall | **Verifierad** | **Verifierad** |

Den nya versionens order är sparad tillsammans med versionens eget assistentmeddelande och filrevision. Där framgår även vilken beställning och byggbas kunden valde. V1 och v2 behöll sina filrevisioner. V2:s historiska automatkvitto visar fortfarande **Kan ej verifieras**. [Utdrag ur den ordinarie kontrollen](./rosa-v3-kvitto.json) · [Kundsajtens tredje version på dator](./rosa-v3-dator.png).

I besökarprovet vid 1600 och 390 px tog **Meny**, **Galleri** och **Besök** besökaren till rätt synliga rubrik på samma sida. `app/page.tsx` var den enda sparade sidrutten. Galleriets öppna, nästa och stäng fungerade i båda bredderna. När besökaren tryckte på spelarens vanliga knapp spelades hela den valda filmen från 0 till 24 sekunder på båda skärmarna. [Versionsdiagnostikens herokvitto](./rosa-v3-diagnostik.png).

Hela byggversionen visas som **Klar med anmärkning**. Den separata kvalitetsgrinden var avstängd i den här utvecklingsmiljön (`quality_gate_disabled_by_env`, `verifier_skipped_by_policy`). Versionen är sparad som utkast. Det gröna herokvittot avser den genomförda webbläsarkontrollen.
