# H24: Bygget går klart när kunden lämnar

Del av [masterplanen](../00-master-plan.md). Underlag: H20:s uppföljningar
"ett bygge som fortsätter på servern när kunden lämnar" och "Avbryt som
släpper spärrarna direkt på servern". Fem regler i en PR, var och en låst med
test som faller mot koden före ändringen.

| | |
|---|---|
| Våg | 4 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Byggströmmen (ny sajt och uppföljning), byggkvittot, byggspärrarna, Avbryt, buildern när kunden öppnar chatten igen |
| Ägarbeslut | 2026-12-07: «ska bygge byggas klart» – ja. «De får generera klart till högst 10 kr utöver saldo.» Ingen migration, ingen CI-ändring. Två nya routes (DELETE), se D2. |

## Orsak

| Vad kunden såg | Varför |
|---|---|
| Bygget försvann när fliken stängdes, mobilen låstes eller nätet bröts | Bygget stoppade på `req.signal`, och Next avbröt svarskroppen när klienten lämnade. Motorn tog sin avbrottsväg: ingen version, bara städning (H20 D1). |
| Avbryt släppte spärren först när bygget städat klart | Avbryt stängde bara klientens ström. Servern märkte det som ett avbrott och släppte spärrarna efter sparande och avräkning. Hamnade nästa beställning på en annan instans fick den 409 under tiden. |
| Ingen visste att bygget fanns kvar | En kund som kom tillbaka till chatten såg ingenting om ett pågående eller misslyckat bygge. |

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Kunden lämnar | Bygget äger sin egen avbrottssignal (`generationAbortSignal`, `src/lib/gen/stream/generation-work.ts`). Med kvitto (`x-build-request-id`) följer den inte klienten. Utan kvitto, eller om ordern inte fick något kvitto (`followClientAfterAll`), följer den klienten som förut. `runWithGenerationWork` lämnar körningens livstid till `after()` innan något arbete börjar. Det är Vercels dokumenterade mönster för `supportsCancellation`. `detachGenerationFromClient` läser byggets SSE-kropp till slut i en spårad pump. Klienten får byten medan den är kvar. När den lämnat slutar skrivningarna utan att något kastar, och spärrarna släpps när kroppen tar slut. Båda byggrouterna (`chat-message-stream/handler.ts`, `create-chat-stream-post.ts`) och deras faser använder signalen. Plan och reparation följer samma regel; debiteringen är orörd. | `[chatId]/stream/route.test.ts` och `stream/route.test.ts`, "H24": `req.signal` avbryts och kroppen avbryts som i Next. Bygget sparar ändå versionen, kvittot får `complete` och `settle`, debiteringen körs och spärrarna släpps. Ett nyckellöst bygge stoppar som förut. `generation-work.test.ts`: stängd ström, livstid registrerad före arbetet, bygge utan kvitto oförändrat. |
| D2. Avbryt | Klienten skickar `DELETE …/build-request` med order-id, och bara vid Avbryt (`requestBuildStop`, `src/lib/hooks/chat/build-request.ts`, `keepalive`). Ett bekräftat mallbyte («Avbryta pågående generering?») är också ett uttryckligt avbrott och stoppar på samma väg (`useBuilderPromptActions.ts`, orkestratorns beslut 2026-12-07). Hem, chattbyte och en stängd flik stoppar inget. Uppföljning går till chattens route. Ny sajt innan chatten fått id går till `/api/engine/chats/build-request?appProjectId=`, med projektet löst som i create-strömmen. Ägarskapet kontrolleras. En annan användare får samma 404 som en chatt som inte finns, och inget läses eller skrivs. `stopBuildRequest` sätter `stopRequested` i kvittots `payload` (delat läge, befintlig kolumn) och lämnar tillbaka byggets spärr-token. `stopOwnedBuild` släpper spärrarna direkt med compare-and-delete och stoppar bygget på samma instans. Bygget läser kvittot var 2:a sekund (`watchGenerationStop`) och stoppar med `GenerationStoppedError`: först signalen, sedan kroppen, som en frånkoppling gjorde förut. Debiteringen vid Avbryt är därför oförändrad. Dubbelt Avbryt är ofarligt. Avbryt efter att bygget blivit klart svarar med utfallet och släpper inget. Avbryt före antagning lämnar en gravsten under orderns id, så att en sen begäran får 409 och inte bygger. | `[chatId]/build-request/route.test.ts` (släpper båda spärrarna; stoppar på samma instans; dubbelt; efter klart; annan användare; ogiltigt id), `build-request/route.test.ts` (projektnivå), stream-testerna ovan (Avbryt via delat läge från en annan instans), `build-request-receipt-sql.test.ts` (SQL för flagga, gravsten, läsning), `scripts/db/build-request.postgres.test.ts` (körs bara i CI:s Postgres-jobb) |
| D3. Kunden kommer tillbaka | GET `…/build-request` utan order-id ger chattens senaste order från senaste dygnet (`readLatestBuildRequest`). Buildern (`resumeBuildOnOpen`) läser den när chatten öppnas. Pågår bygget visas en rad med «Bygger …» som följer kvittot. När bygget är klart visas versionen, och samma `onGenerationComplete` körs som efter ett strömmat bygge (ett nytt anropsställe, `handleGenerationComplete` är oförändrad). Ett misslyckat bygge ger H20:s rad och «Försök igen», en gång per order och flik och inte efter kundens eget Avbryt. Avbryt under följningen stoppar bygget. Strömmen återansluts inte. | `build-continues.test.ts` |
| D4. Kunden får veta det | «Du kan lämna sidan. Bygget blir klart ändå.» står under «Bygger …» i chattraden och i byggkubens status (`BUILD_CONTINUES_WHEN_LEFT`), även på mobilen. Hem under ett bygge och Alinas kort för ett bygge som buildern släppt säger «Bygget fortsätter och blir klart ändå.» (`BUILD_CONTINUES_AFTER_LEAVING`), inte att det avbröts. | `ChatOutputCollapseBar.test.tsx`, `cube-surface.test.tsx`, `useBuilderPromptActions.test.ts`, `builder-send.test.ts`, `OpenClawMessage.bridge.test.tsx` |
| D5. Oförändrat | Spärrarna gör fortfarande att en chatt och ett konto bara kan ha ett bygge i taget. Priser, startkrav, påslag, gratisversioner, kampanjer och vilka körningar som debiteras är orörda, och `credits/server.ts`, `credits-handler.ts`, H25:s 402-gren och grindanropen ändras inte. | Befintliga tester i båda byggrouterna, `build-busy.test.ts` |

## Plattformen

| | Källa |
|---|---|
| `after()` kör efter svaret, även när svaret inte blev klart, och lever så länge routens `maxDuration` tillåter | Nexts dokumentation för `after` (16.4.6 i `node_modules/next/dist/docs/`) |
| `after(promise)` lämnar löftet till plattformens `waitUntil` direkt | Nexts källkod (`AfterContext`), inte dokumentationen |
| Med `supportsCancellation` stoppas funktionen när klienten kopplar ner, utom det som ligger i `waitUntil`/`after`. Mönstret är att registrera det i början av handlern. | Vercels dokumentation för Functions API och `@vercel/functions` och changelogen om request cancellation |
| `waitUntil` delar funktionens tak (950 s här) | Vercels dokumentation |
| Att en lämnad körning faktiskt lever kvar till taket i produktion | Antagande. Syns bara på Vercel, se checklistan i PR:en. |

## Väntar på ägaren

| Fråga | Varför |
|---|---|
| Är 10 credits avsett, eller ska det vara 10 kr? | Ägaren skrev «högst 10 kr utöver saldo». Befintlig gräns är `GENERATION_OVERDRAFT_CREDITS = 10` credits (E3), och H24 rör den inte. Ett lämnat bygge avräknas med samma gräns som ett bygge kunden väntar på. |
| Får ett nytt bygge starta medan det stoppade fortfarande städar? | Avbryt släpper spärrarna direkt (uppdraget). Det stoppade bygget kan sedan spara det ett avbrutet bygge alltid har sparat (en reservversion av det som hunnit skrivas, avbrottsdebiteringen) medan nästa bygge körs. Modellen körs för båda samtidigt i högst cirka 2 s. |
| Räcker 2 s för Avbryt från en annan instans? | Varje pågående bygge läser kvittot var 2:a sekund (en läsning på primärnyckel). Upp till 2 s tokens till efter Avbryt. Kortare tid ger fler läsningar. |

## Uppföljningar (inte i denna PR)

- Återanslutning till en ström som fortfarande pågår (tokens live i stället för kvittoraden).
- «Försök igen» efter återkomst skickar bara orderns text; bilagor och val följer inte med.
- En uppföljning som flyttar chatten till ett annat projekt får sitt kvitto under det nya projektet. Avbryt via chattens route hittar det bara om flytten hunnit sparas.

## Risk

- Kostnad: ett lämnat bygge körs klart och debiteras som ett klart bygge,
  inom övertrasseringsgränsen. Det gäller bara beställningar med order-id
  (buildern skickar alltid ett).
- Route-taket: bygget lever högst 950 s. Når det taket stoppar plattformen
  det, och kvittot blir dött efter 1 010 s (H20 D2).
- Misslyckas Avbryt-anropet (nätet borta) körs bygget klart och debiteras som
  klart.
- Backa ut: att ta bort `outlivesClient` i de två `runWithGenerationWork`-anropen
  återställer att bygget följer klienten. Avbryt och återkomsten fungerar då
  fortfarande. Ingen data behöver rättas: nya fält i `payload` ignoreras av
  äldre kod.
