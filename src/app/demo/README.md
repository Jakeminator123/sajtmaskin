# Byggdemon

Kunden beskriver sin idé och ser en lokal skiss i den animerade arbetsytan. Byggmotorn tar samtidigt fram en sidplan och möjliga stilar. När lokala eller preview-miljön ger administratören tillgång till OpenClaw kan Alina föreslå nästa beslut utifrån beställningen och motorns register. Övriga användare ser förslag från byggplanen.

| Adress | Vad öppnas |
| --- | --- |
| `/` | Sajtmaskins ordinarie startsida |
| `/builder` | Den klassiska byggaren med riktiga projekt |
| `/demo` | Demons startsida. Välj ett exempel eller skriv en egen beställning |
| `/demo/builder` | Skiss med chatt, kub, versionsval och överlämning till den riktiga byggmotorn |
| `/atlas` | Rosa nodträd över init med scaffold, variant, dossiers och sidplan |
| `/atlas/mall` | Redigera en startsida för hand och ladda ner HTML. En sidplan från atlasen kan användas som underlag |
| `/atlas/alina` | Alinas väg till byggaren: direktlänkens steg från mejlet till första bygget, uträknade ur koden för ett påhittat exempelföretag |
| `/demo/builder/canvas` och `/demo/builder?guide=rosa` | Äldre bokmärken till atlasen respektive mallverkstaden |
| `/builder-lab` och `/builder-lab?demo=1` | Leder till `/demo` |
| Gamla Studio-länkar till ett projekt eller en chatt | Leder till `/builder` med projektet och chatten kvar |

En direktöppning tar fram flikens senaste skiss eller låter kunden börja med en idé. **Bygg sajten** sparar den ursprungliga idén, kundens önskemål och de bekräftade byggvalen via samma handoff som den ordinarie byggaren. Under första genereringen visas projektets skiss. En godkänd, promoverad version med en levande förhandsvisning öppnas i `/builder`. Atlasen har sin egen arbetsyta. I Vercel Production svarar demo- och atlasvyerna med 404.

Canvasen använder init-motorns lokala urvalsregler och register. En egen prompt kan kompletteras med JSON från `/api/ai/brief` eller init-anropets metadata. Mallbyten räknar om den beroende planen. Rubrik och medieplacering finns i provets sidskiss. Uppspelningen stannar vid scaffold, sidplan, dossiers och variant. Noderna Deep Brief, Inspiration och Byggunderlag visar även briefens möjliga vägar, konkreta mallbeslut och ett lokalt budgetprov. Atlasens initblad använder samma komponenter och motorfunktioner. Katalogens stillbilder visar utvecklingsgrenens startfiler. Källänkar till GitHub öppnar preview-grenens revision. Embeddings, modellgenerering och preview-VM hör till ett riktigt bygge.

För inloggade administratörer öppnar **Prata** ett samtal med Alina när talservern är ansluten. Skriv eller använd mikrofonen. OpenClaw får den visade demoversionen och de senaste replikerna. ElevenLabs ger Alina röst och RunPod kan läppsynka svaret. En byggbeställning i samtalet går till demons lokala simulator. Läget **Fråga** håller samtalet öppet för diskussion. Övriga besökare kan prova det simulerade samtalet.

Alina kan läsa en angiven offentlig webbsida och begära webbsökning när svaret behöver aktuella källor. Länkarna visas i samtalet. Ett längre svar visas i chatten och modellen skriver den korta talversionen i samma svar. Enkla räkneuttryck med två heltal besvaras direkt. Ett svar som ”Ja, kör på” gäller det konkreta förslaget i den version du ser.

**Studio** var namnet i designskissen från [PR #1818](https://github.com/Jakeminator123/sajtmaskin/pull/1818). [PR #1827](https://github.com/Jakeminator123/sajtmaskin/pull/1827) rättade hur demon besvarar frågor under sitt första bygge. I ett senare försök öppnade `ui=studio` delar av skissen ovanpå den riktiga byggaren. Försöket finns i [PR #1835](https://github.com/Jakeminator123/sajtmaskin/pull/1835) och [PR #1836](https://github.com/Jakeminator123/sajtmaskin/pull/1836). En framtida inkoppling kan utgå från en funktion i taget på demoytorna.
