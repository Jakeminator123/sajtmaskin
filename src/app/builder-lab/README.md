# Byggdemon

På preview och i lokal utveckling visar `/demo` originalets startsida och arbetsyta. Välj exempelvis **Kafé** och tryck Enter för att öppna arbetsytan och se exempelsajten byggas. Båda vyerna har samma adress.

| Adress | Vad öppnas |
| --- | --- |
| `/` | Sajtmaskins ordinarie startsida |
| `/builder` | Den klassiska byggaren med riktiga projekt |
| `/demo` | De två demovyerna med simulerade byggen, versioner, samtal och publicering |
| `/builder-lab` och `/builder-lab?demo=1` | Leder till `/demo` |
| Gamla Studio-länkar till ett projekt eller en chatt | Leder till `/builder` med projektet och chatten kvar |

Demons motor finns i `_lib/use-studio.ts` och exempelsajterna i `_lib/mock-data.ts`. Demoarbete finns bara i den öppna fliken. En omladdning börjar om från startvyn. I Vercel Production svarar både `/demo` och `/builder-lab` med 404.

**Studio** var namnet i designskissen från [PR #1818](https://github.com/Jakeminator123/sajtmaskin/pull/1818). [PR #1827](https://github.com/Jakeminator123/sajtmaskin/pull/1827) rättade hur demon besvarar frågor under sitt första bygge. I ett senare försök öppnade `ui=studio` delar av skissen ovanpå den riktiga byggaren. Försöket finns i [PR #1835](https://github.com/Jakeminator123/sajtmaskin/pull/1835) och [PR #1836](https://github.com/Jakeminator123/sajtmaskin/pull/1836). En framtida inkoppling kan utgå från en funktion i taget på demoytorna.
