# H20: Ett avstannat bygge släpper spärren

Del av [masterplanen](../00-master-plan.md). Underlag: byggen som såg ut att
pågå fast de hade stannat, och spärrar och kvitton som aldrig släpptes. Fyra
delar i en PR, var och en låst med test som faller utan ändringen.

| | |
|---|---|
| Våg | 4 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Byggströmmen (ny sajt och uppföljning), byggkvittot, byggspärrarna, Avbryt- och Laga-knapparna |
| Ägarbeslut | Inget nytt. Ingen migration, ingen ny endpoint, ingen CI-ändring. Fyra frågor nedan; två rör debitering. |

## Orsak

| Vad kunden såg | Varför |
|---|---|
| "Pågår redan" långt efter att ett bygge stannat | När kunden lämnar stoppas bygget (`abortSignal: req.signal`), men svaret är då slut. Plattformen kunde frysa funktionen innan sparande, avräkning, kvitto och spärrar var klara. Spärrarna låg kvar tills de gick ut (12 min för sajten, 20 min för kontot). |
| Samma beställning eller Laga gav inget nytt bygge | En funktion som dör mitt i bygget lämnar kvittot som "pending" för alltid. Samma order-id (samma text) följde då kvittot i upp till 20 minuter och föll, om och om igen. Laga skickar samma text varje gång och fastnade. |
| "Bygger …" i en kvart | Servern pingar var 15:e sekund, men klienten väntade 920 s på en tyst ström. En dold eller nätlös sida kontrollerades aldrig. |
| Ett kryss utan text på mobilen, och "vänta" vid 409 | Avbryt visade bara ikonen. 409 sa inte att inget startade eller när det går att försöka igen. |

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Städningen körs alltid klart | `keepGenerationCleanupAlive` (`src/lib/gen/stream/generation-work.ts`) lämnar sparande, avräkning, kvitto och spärrar till Nexts `after()`, så funktionen lever tills de är klara. Används i `generation-lock.ts` (båda spärrarna, JSON- och SSE-vägen) och i båda byggrouterna (`chat-message-stream/handler.ts`, `create-chat-stream-post.ts`). Att bygget stoppas när kunden lämnar är oförändrat. | `generation-work.test.ts`, "cleanup survives the end of the response": ett lämnat bygge hålls vid liv tills avräkning, kvitto och båda spärrarna är klara; ett avvisat JSON-svar likaså; inget kast utanför en request |
| D2. Döda kvitton | Ett kvitto som är "pending" och äldre än route-taket plus 60 s (950 + 60 = 1 010 s, mätt mot databasens klocka) räknas som dött (`src/lib/db/services/build-request.ts`). Dött betyder bara att funktionen är borta, inte att inget sparades: bygget sparar versionen, debiterar och märker kvittot sist. Ett dött kvitto läses därför som misslyckat bara när chatten saknar både version och debiteringsmarkör (`generation_billings`) från efter kvittot. Finns någon av dem läses det som okänt, och då byggs ingenting om. Bara i det första fallet tar ett nytt försök med samma order-id över raden, med ett villkorat UPDATE av befintliga kolumner; bara ett av två samtidiga försök vinner. Ett levande bygge är aldrig så gammalt, så det förklaras aldrig dött. Ingen migration. | `build-request-dead-receipt.test.ts` (även kedjan statusroute → tjänst → klient för ett dött kvitto med version och debitering); `scripts/db/build-request.postgres.test.ts` (döda kvitton i en egen chatt: utan något efter kvittot misslyckat och exakt ett av två försök bygger; med version och debitering okänt, uppspelat och aldrig ombyggt; körs i CI:s Postgres-fil) |
| D3. Klienten ger upp en tyst eller bruten ström och läser läget | Tystnadsvakten är tre missade pingar plus 5 s (50 s), satt i manifestet (`routeTimeouts.streamSafetyTimeoutMs`, golv två pingar). Före första byten väntar klienten route-taket minus 30 s. Planläget pingar också. En timer som löper ut när sidan är dold, eller sent efter fryst JavaScript, får en pings respit; `visibilitychange` och `online` kontrollerar en ström som tystnat. En ström som nätet river efter att servern tagit emot ordern (`isNetworkError`, till exempel iOS "Load failed" eller Chromes nätbyte) går samma väg. En uppgiven ström släpper "Bygger …" direkt och följer kvittot: klart visar versionen, misslyckat avslutar ordern och ger "Försök igen" med nytt order-id, oläsbart behåller ordern. Okänt utfall behåller ordern utan nytt bygge, laddar om versionslistan och ber kunden titta där eller ladda om sidan. Följningen slutar när kunden lämnar chatten (Ny chatt, en annan chatt). | `stream-stall.test.ts` (uppföljning och ny sajt, tyst och bruten ström, chattbyte), `useSendMessage.test.ts`, `useCreateChat.test.ts`, `plan-mode-stream-ping.test.ts`, `stream-silence-contract.test.ts` |
| D4. Avbryt, 409 och Laga | Mobilens Avbryt-knapp har synlig text. 409 "generation_in_progress" säger att ett annat bygge pågår eller avslutas, att detta inte startade och att försöka igen om en stund. Rutan behåller sin text, så Skicka är försöket; Laga och reparationer får "Försök igen" på skärmen. Laga beställer en ny reparation efter ett bygge som dog, och Avbryt avslutar ordern så att nästa Laga beställer nytt. «Försök igen» hör till chatten där felet uppstod: den tas bort vid ett nytt utskick, vid chattbyte och när buildern lämnas, och ett sent klick i en annan chatt gör ingenting. En ny sajt som misslyckas försöks igen som ny sajt, inte som uppföljning i den versionslösa chatten. | `BuilderHeader.test.tsx`, `build-busy.test.ts`, `stream-stall.test.ts`, `useSendMessage.test.ts` |

## Väntar på ägaren

| Fråga | Varför |
|---|---|
| Får ett avsiktligt nytt försök bygga på nytt när kvittot säger att bygget slutade men utfallet är okänt? | Det läget uppstår när sparandet kastade fel, eller när ett dött kvitto har en version eller debitering efter sig i chatten. En version kan finnas och vara debiterad, så koden bygger aldrig om av sig själv. Kunden får ändra texten eller välja en version i versionslistan för att bygga igen. Laga skickar alltid samma text och fastnar därför tills kunden gör något av det. |
| Ska kontospärren (20 min) kortas till högst 16 min 50 s? | Efter en död funktion kan ett nytt försök få 409 i upp till cirka 3 minuter efter att kvittot räknas som dött. D4:s text täcker det. Kortare tid minskar skyddet mot samtidiga byggen. |
| Avräkningen för ett bygge som kunden lämnar körs nu klart | Förut kunde en fryst funktion hoppa över den. Nu debiteras bygget enligt samma regler som ett bygge som körs klart. |
| En debitering utan version syns inte i kontrollen av döda kvitton | Ett bygge som slutar utan version debiteras det fasta priset (`commitCredits()` utan versionsmål), och den raden i `transactions` saknar chatt och order. Dör funktionen efter den debiteringen men innan kvittot märkts, läses kvittot som misslyckat, och ett nytt försök debiteras igen. Det är samma utfall som när ett bygge utan version slutar normalt i dag. Att se den debiteringen kräver en koppling mellan order och transaktion, alltså en schemaändring. |

## Uppföljningar (inte i denna PR)

- Ett bygge som fortsätter på servern när kunden lämnar (ägarbeslut).
- Avbryt som släpper spärrarna direkt på servern.
- Återanslutning till en ström som fortfarande pågår.
- Vakt för alla icke-terminala versionsstatusar.

## Risk

- D1: en lämnad byggstädning håller funktionen vid liv till route-taket som
  längst. Det kostar körtid men ingen ny debitering utöver avräkningen.
- D2: gränsen är route-taket plus 60 s. Höjs taket i manifestet följer gränsen
  med; sänks den under taket kan ett levande bygge räknas som dött.
- D3: 50 s utan något event ger upp strömmen. En proxy som buffrar pingar
  längre än så ger en onödig kontroll av kvittot, inget nytt bygge. En dold
  flik väntar tills den visas igen.
- D3: kontrollen följer kvittot i högst 20 minuter. Under tiden är rutan fri;
  ett nytt utskick eller Avbryt avslutar kontrollen.
