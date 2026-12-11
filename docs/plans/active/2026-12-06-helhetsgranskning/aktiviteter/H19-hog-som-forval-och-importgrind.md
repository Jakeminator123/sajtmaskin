# H19: Hög som förval och importens grind

Del av [masterplanen](../00-master-plan.md). Underlag: ägarbeslutet 2026-12-06
om Hög som förval och gratisnivå, och uppföljningen om importens grind i
[H03](H03-ekonomi-credits-avrakning.md).

> **Ändrat 2026-12-11:** förvalet för ett nytt bygge är Hög igen för alla
> kundingångar (ägarbeslutet 2026-12-11 i
> [`docs/decisions/README.md`](../../../../decisions/README.md), raden
> Modellnivå / Hög som förval igen, Fast bara på preview och master). Det
> ändrar förvalsdelen av raden 2026-12-10 («Mellan + Fast»), som gällde
> 2026-12-10–11. Gratisrätten för Hög (D2) och importens grind (D4) är
> oförändrade. D1 och D3 nedan beskriver Hög.

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 4 |
| Gäller | Byggarens nivåreglage, nya byggen (fritt, mall, import och kampanj), gratisgenereringen, priskopian och importens kreditgrind |
| Ägarbeslut | 2026-12-06, ordagrant: «Nja men vänta.. Altså "hög" ska också vara det som gratisbyggena men egentligen allt är förinställt på som standard vill jag cokså tilläga.» Registrerat i [`docs/decisions/README.md`](../../../../decisions/README.md) (raden Modellnivå / Hög som förval och gratisnivå). |

## Mål

Ett nytt bygge startar på Hög när kunden kan starta där, och den kostnadsfria
första genereringen gäller även Hög (sedan H25 kontots tre första färdiga
versioner). En befintlig chatt blir aldrig tyst dyrare, och importen kräver
bara det pris den drar.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Förval för nya byggen (Hög 2026-12-06, Mellan 2026-12-10, Hög igen 2026-12-11) | `DEFAULT_MODEL_ID` är `premium` (Hög) i `src/lib/models/catalog.ts`. Det gäller reglaget, fritt bygge, mall, import, kampanjbygget (`KOSTNADSFRI_MODEL_TIER`) och serverns förval när ingen nivå skickas. Reservnivån för en befintlig chatt eller version utan sparad nivå är `LEGACY_FALLBACK_MODEL_ID` (Mellan): följdmeddelanden, reparationen, verifierarens reparationsslinga, LLM-reparationens grind, QA-kortslutningen, modellvalet, byggarens återställning av en chatts nivå och prissättningen av ett okänt modell-id. | `chat-schemas.test.ts`, `kostnadsfri-builder.test.ts`, `useBuilderAutoStartGeneration.test.tsx`, `[chatId]/stream/route.test.ts`, `qa-short-circuit.test.ts`, `selection.test.ts`, `pricing.test.ts` |
| D2. Gratis på Hög | `FREE_GENERATION_MODEL_TIERS` innehåller Hög; Extra hög är fortsatt betald. Grindens besked, `/api/credits/check`, prissidan, kostnadstabellen, kredit-FAQ:n och kampanjens informationssida säger Låg, Mellan eller Hög. | `server.test.ts`, `credits/check/route.test.ts`, `pricing.test.ts`, `CreditCostTable.test.tsx`, `landing-chat-data.test.ts` |
| D3. Förval efter saldo | `resolveNewBuildDefaultTier` i `src/lib/credits/pricing.ts`: förvalet (Hög) när saldot når dess startkrav, gratisgenereringen finns kvar, kampanjen täcker bygget, kontot är ett testkonto eller saldot är okänt; annars den högsta nivå saldot räcker till (Mellan, sedan Låg); förvalet när ingen nivå räcker. Byggaren tillämpar regeln med kontot den redan har (`useNewBuildDefaultTier`), aldrig över kundens eget val eller en chatts sparade nivå. När byggaren går tillbaka till ett nytt bygge (chatten släpps eller kunden trycker «Ny») hämtas kontot igen och förvalet väntar på svaret, eftersom auth-storen inte uppdateras efter ett bygge. Hämtningen (auth-storens `refreshAccount`) loggar aldrig ut kunden på ett nätverksfel eller 5xx; bara 401 eller `authenticated: false` gör det. Mallimporten och det guidade bygget väntar tills förvalet är satt. Importen använder samma regel för den importerade chattens nivå, med prislistan som grinden läste. Servern är grinden. | `pricing.test.ts`, `useNewBuildDefaultTier.test.ts`, `useBuilderEffects.test.ts`, `useBuilderAutoStartGeneration.test.tsx`, `init/route.test.ts`, `server.test.ts` |
| D4. Importens grind | `prepareCredits` i `src/app/api/engine/chats/init/route.ts` får `fixedPriceOnly`, så importen kräver det fasta priset den drar (Låg 7) och inte byggets startkrav (Låg 10). | `init/route.test.ts` |

## Kostnad för ägaren

Uppskattning ur `TYPICAL_GENERATION_CREDITS` (1 kr per credit, påslag 2,
USD/SEK 10,50), inte uppmätt: modellkostnaden är ungefär halva
kreditbeloppet.

| Gratisbygge | Typiska credits | Modellkostnad för ägaren |
|---|---|---|
| Mellan, nytt bygge | 10–21 | cirka 5–11 kr |
| Hög, nytt bygge | 30–67 | cirka 15–34 kr |
| Merkostnad per gratisbygge på Hög | | cirka 10–23 kr |
| Kampanj på Hög: bygge och en ändring (18–39) | 48–106 | cirka 24–53 kr, mot 8–17 kr på Mellan |

## Risk

- Ett gratisbygge på Hög kostar ägaren ungefär tre gånger så mycket som på
  Mellan (tabellen ovan).
- Ett konto som sparats i webbläsaren kan ha ett gammalt saldo. Förvalet sätts
  då direkt men rättas när byggaren hämtat kontot vid start; mallimporten och
  det guidade bygget startar först efter hämtningen.
- Byggaren uppdaterar inte saldot efter ett bygge. Därför hämtas kontot igen
  varje gång byggaren går tillbaka till ett nytt bygge, och förvalet sätts
  först när svaret kommit. Skickar kunden en prompt under hämtningen gäller
  nivån som syns i reglaget, och grinden avgör.
- Misslyckas hämtningen (nätverksfel eller 5xx, till exempel på mobil med
  svajigt nät) står kunden kvar som inloggad och förvalet räknas på det senast
  kända kontot, eller Hög om inget konto är känt. Bara ett uttryckligt besked
  (401 eller `authenticated: false`) loggar ut. Kontot kan då ha ett gammalt
  saldo; grinden avgör.
- Känd följd av regeln, löst av [H25](H25-tre-forsta-versionerna-gratis.md):
  med en enda gratisversion blev bygget gratis på Hög men nästa ändring i samma
  chatt krävde 30. Sedan ägarbeslutet 2026-12-07 är kontots tre första färdiga
  versioner gratis, så bygget och två ändringar på Hög går igenom på nollsaldo.
- Förvalet i byggaren räknar med standardpriserna i `pricing.ts`, inte med en
  prislista som admin satt. Har admin satt andra priser kan förvalet i byggaren
  hamna en nivå fel; servern är grinden och visar vad som krävs. Importen
  räknar den importerade chattens nivå på servern med samma prislista som
  grinden läste.
