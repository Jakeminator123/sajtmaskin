# H23: Alina får hela koden för små sajter och rätt modell per tur

Del av [masterplanen](../00-master-plan.md). Underlag: utredningen av Alinas
kodläsning, modellval och kostnad på `preview` 2026-12-06, efter #1957 (H11)
och #1968 (H18).

| | |
|---|---|
| Våg | 3 |
| Insats | M |
| Påverkan (1-5) | 3 |
| Gäller | Alinas chatt i buildern (`/api/openclaw/chat`), klientens historik och `llm_usage`. Ingen ändring under `infra/openclaw/`, så gatewayn på Render startar inte om. |
| Ägarbeslut | 2026-12-07, ägarens ord: «förkalra förbättringnarna med ALina och "ja" till det åskalrt». Ja till: stark modell bara för turer som sannolikt ändrar något, hela koden automatiskt för små sajter, rensa gamla läsrundor ur samtalet, logga Alinas kostnad och lås anropets storlek med test. Alinas chatt är fortsatt gratis för kunden; inga kvoter ändras. |

## Mål

Alina ska ha hela koden framför sig när sajten är liten, välja den starka
modellen bara när turen behöver den, inte släpa med gamla fildumpar i varje
anrop och synas med kostnad i användningsdatan.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Modellval | `resolveOpenClawChatModelRoute` (`src/lib/openclaw/chat-model-route.ts`) läser kundens senaste tur, inte Alinas egna uppslag. Stark modell för bygge, reparation och snabbändring när en befogenhet finns, buggjakt, uttrycklig granskning, «läs koden», inklistrad kod och sparade bilder till nästa bygge. Mandatets egna väckningar under armerad autonomi (`[Automatisk väckning]`, `[Automatisk fortsättning]`) räknas som en tur som ändrar: de bär inget medgivande per tur, men svaret skickas av sig självt. Ett ändringsönskemål som inte är en order («Rubriken ska vara Välkommen», «Kan rubriken vara större?», `isOpenClawSiteChangeWish`) räknas också som en tur som ändrar när en befogenhet finns: svaret är ett förslag som kunden kör med kortets knapp precis som det skrevs. En ren fråga («Vad ska stå i sidfoten?», «Borde rubriken vara större?», «Kan jag få en faktura?») lyfts inte. Ett ja på frågan Alina ställde i sin kommentar efter ett bygge räknas på samma sätt (`acceptsPostBuildSuggestion`, H29). Påslagna befogenheter räcker inte. Gäster får alltid den snabba modellen. `fel` läses som helt ord och träffar inte längre «våffel», «Felix», «Ofelia» eller «Rosenfeld» (`chat-context-policy.ts`). Flaggan `OPENCLAW_MODEL_ROUTING_ENABLED` tolkas med `parseEnvFlag`; saknad flagga betyder fortfarande av i koden, och ett okänt värde räknas som av med en varning en gång. | `chat-model-route.test.ts` (svenska exempel åt båda håll), `model-routing.test.ts`, `chat-context-policy.test.ts`, `env-affirmative.test.ts` |
| D2. Hel kod för små sajter | `buildOpenClawContextSystemMessage` skickar hela koden i stället för manifestet till en inloggad ägare när den aktiva versionen har högst `OPENCLAW_SMALL_SITE_FULL_CODE_MAX_FILES` (40) filer och `OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS` (60 000) tecken. Samma filurval, filläsning och ägarkontroll som «läs koden». Över gränsen gäller manifest och läsverktyg som förut. | `server-context.test.ts`, `route.test.ts` |
| D3. Rensning | `compactOpenClawReadHistory` (`read-files.ts`) ersätter läsrundor före kundens senaste tur med en kort rad om vad som lästes. Kundens senaste tur är samma tur som modellvalet läser: en registersökning (`[Registerträffar]`) i samma fråga börjar ingen ny runda, så filerna Alina läste finns kvar när hon svarar. Med hela koden i kontexten rensas även den pågående rundan, så samma kod inte skickas två gånger. Över 40 meddelanden släpper klienten de rensade raderna först. Klienten rensar först och servern sedan; en redan rensad rad känns igen och behåller sin fillista även när sökvägarna är långa. Kundens och Alinas meddelanden ändras aldrig, och det sparade samtalet är oförändrat. | `read-files.test.ts`, `route.test.ts`, `route.request-size.test.ts`, `useOpenClawChat.stream.test.tsx` (klientens anrop) |
| D4. Mätning | Varje tur i `llm_usage` får prismodell per spår (`OPENCLAW_LANE_PRICE_MODELS`, låst mot `generate-config.mjs`), så `cost_microusd` fylls. `meta` har spår, agent, regelns namn (`routeReason`), prismodell och kodkontext. Ingen ny tabell eller kolumn. En misslyckad loggning fäller aldrig turen. | `gateway-usage.test.ts`, `llm-usage.test.ts` (två filer) |
| D5. Storlekstest | Ett helt anrop genom den riktiga routen: (a) en liten sajt med hel kod under 100 000 tecken, (b) 40 meddelanden med många läsrundor under 60 000 tecken, där samtalets senaste meddelanden och den pågående läsrundan kommer fram ordagrant. Samma uppställning låser modellvalet för mandatets väckning och läsrundan före en registersökning. | `route.request-size.test.ts` |

## Risk

- **Flaggan är på.** `OPENCLAW_MODEL_ROUTING_ENABLED` är på i Vercel för
  staging och produktion sedan cirka 110 dygn (orkestratorns kontroll
  2026-12-07 med `vercel env ls`; bara av/på lästes). Modellvalet gäller
  därför på staging direkt vid merge och i produktion vid promote. På
  `preview` före H23 gick en ägares turer ändå till den starka modellen så
  snart en befogenhet var på (regeln `active_powers`, allt utom hälsningar
  och «vad är …»-frågor). H23 tar bort den regeln. Stängs flaggan av går alla
  inloggade turer till den starka modellen.
- **Kostnad per tur med hel kod.** Anropet för en liten sajt växer från cirka
  25 000 till upp mot 85 000 tecken (granskarens mätning i storlekstestet).
  60 000 tecken kod är ungefär 15 000 tokens. På den starka modellen (8 USD
  per miljon tokens in) blir det cirka +0,12 USD per tur utan cache, på den
  normala (2 USD) cirka +0,03 USD. Det är uppskattningar, inte uppmätt i
  drift. Följden med flaggan på: en ägares enkla fråga flyttar från stark
  modell med manifest (cirka 0,05 USD in) till normal modell med hel kod
  (cirka 0,04 USD in), alltså ungefär oförändrat. Turer som stannar på den
  starka modellen blir dyrare med hela +0,12 USD: order, ändringsönskemål,
  buggjakt, granskning, reparation och mandatets väckningar. Värsta fall inom
  dygnskvoten på 300 turer, om varje tur är en sådan: cirka +36 USD per konto
  och dygn.
- D2 gäller turer som annars hade fått manifestet. En fråga med «förklara»
  eller «koden» får som förut bara kodutdraget från den öppna sidan, utan
  manifest och utan hel kod. «kod» läses nu som helt ord, så «rabattkod» och
  «postkod» inte längre räknas dit; ett ord med bindestreck («QR-kod») gör
  det fortfarande. Hur stor andel av sajterna som ryms under gränserna är inte
  mätt.
- På en större sajt är en läsrunda borta ur anropet vid kundens nästa tur.
  Bygger följdfrågan på samma fil läser Alina den igen (en extra runda).
- Kostnaden i `llm_usage` räknas mot spårets standardmodell. Överstyr Render
  modellen med `OPENCLAW_MODEL_*` är kostnaden en uppskattning. Turer på OpenAI
  Fast räknas också med standardpris.
- Klientens `buildConsent` kan välja stark modell för en inloggad ägare med
  befogenhet. Den ger ingen befogenhet och kostar bara inom dygnskvoten på
  300 turer.
- Hela koden ligger i byggkontexten efter de senaste builder-meddelandena,
  som ändras mellan turer. Leverantörens prompt-cache täcker därför troligen
  inte koden (antagande, inte uppmätt).
- Sparade bilder till nästa bygge ger stark modell även för ett kort svar
  medan bilderna väntar.
- **Förslag från den lättare modellen kan köras.** En ren fråga från en ägare
  med befogenhet går till en lättare modell. Skriver den ändå ett förslag och
  kunden trycker på kortets knapp körs förslaget som det skrevs, utan ny tur
  och utan nytt modellval. Bara ett skrivet ja («ja», «kör») blir en ny tur
  som väljer den starka modellen. Därför går ett ändringsönskemål som inte är
  en order till den starka modellen (D1). Regeln är smal och känner inte igen
  alla former: «Rubriken är för liten» och «Skriv om om oss-texten så den
  låter mer personlig» stannar på den normala modellen, och ett förslag
  därifrån kan köras med knappen. Åt andra hållet lyfts enstaka meningar som
  inte gäller sajten («Min chef ska vara med på mötet»); det kostar en stark
  tur, inget annat.
- Admin-demots Alina-route (`/api/demo/alina/chat` och `advice`) skriver sedan
  F30 varje gatewayanrop i `llm_usage` som egenkostnad (fas `openclaw`,
  `openclaw_demo_chat`/`openclaw_demo_advice`), utan `version_id`.
