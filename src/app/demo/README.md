# Byggdemon

På preview och i lokal utveckling har demon två sidor. Välj exempelvis **Frisör** på startsidan och tryck Enter. Byggaren öppnas och visar hur exempelsalongen växer fram. Länken **Öppna byggaren** tar dig direkt till arbetsytan.

| Adress | Vad öppnas |
| --- | --- |
| `/` | Sajtmaskins ordinarie startsida |
| `/builder` | Den klassiska byggaren med riktiga projekt |
| `/demo` | Demons startsida. Välj ett exempel eller skriv en egen beställning |
| `/demo/builder` | Demons arbetsyta med simulerade byggen, versioner och publicering |
| `/builder-lab` och `/builder-lab?demo=1` | Leder till `/demo` |
| Gamla Studio-länkar till ett projekt eller en chatt | Leder till `/builder` med projektet och chatten kvar |

En direktöppning eller full omladdning av `/demo/builder` visar det färdiga exemplet Kaffekoppen. Under navigering i samma flik behåller den gemensamma layouten projektet, också när användaren trycker Bakåt och sedan Framåt. En ny beställning från `/demo` börjar med version 1. Simulatorn finns i `_lib/use-studio.ts` och exempelsajterna i `_lib/mock-data.ts`. I Vercel Production svarar båda demoadresserna och det gamla bokmärket med 404.

För inloggade administratörer öppnar **Prata** ett samtal med Alina när talservern är ansluten. Skriv eller använd mikrofonen. OpenClaw får den visade demoversionen och de senaste replikerna. ElevenLabs ger Alina röst och RunPod kan läppsynka svaret. En byggbeställning i samtalet går till demons lokala simulator. Läget **Fråga** håller samtalet öppet för diskussion. Övriga besökare kan prova det simulerade samtalet.

Alina kan läsa en angiven offentlig webbsida och begära webbsökning när svaret behöver aktuella källor. Länkarna visas i samtalet. Ett längre svar visas i chatten och modellen skriver den korta talversionen i samma svar. Enkla räkneuttryck med två heltal besvaras direkt. Ett svar som ”Ja, kör på” gäller det konkreta förslaget i den version du ser.

**Studio** var namnet i designskissen från [PR #1818](https://github.com/Jakeminator123/sajtmaskin/pull/1818). [PR #1827](https://github.com/Jakeminator123/sajtmaskin/pull/1827) rättade hur demon besvarar frågor under sitt första bygge. I ett senare försök öppnade `ui=studio` delar av skissen ovanpå den riktiga byggaren. Försöket finns i [PR #1835](https://github.com/Jakeminator123/sajtmaskin/pull/1835) och [PR #1836](https://github.com/Jakeminator123/sajtmaskin/pull/1836). En framtida inkoppling kan utgå från en funktion i taget på demoytorna.
