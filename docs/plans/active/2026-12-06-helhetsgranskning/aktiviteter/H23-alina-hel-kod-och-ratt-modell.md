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
| D1. Modellval | `resolveOpenClawChatModelRoute` (`src/lib/openclaw/chat-model-route.ts`) läser kundens senaste tur, inte Alinas egna uppslag. Stark modell för bygge, reparation och snabbändring när en befogenhet finns, buggjakt, uttrycklig granskning, «läs koden», inklistrad kod och sparade bilder till nästa bygge. Mandatets egna väckningar under armerad autonomi (`[Automatisk väckning]`, `[Automatisk fortsättning]`) räknas som en tur som ändrar: de bär inget medgivande per tur, men svaret skickas av sig självt. Påslagna befogenheter räcker inte. Gäster får alltid den snabba modellen. `fel` läses som helt ord och träffar inte längre «telefon», «våffel», «Felix» eller «Ofelia» (`chat-context-policy.ts`). Flaggan `OPENCLAW_MODEL_ROUTING_ENABLED` tolkas med `parseEnvFlag`; saknad flagga betyder fortfarande av, och ett okänt värde räknas som av med en varning en gång. | `chat-model-route.test.ts` (svenska exempel åt båda håll), `model-routing.test.ts`, `chat-context-policy.test.ts`, `env-affirmative.test.ts` |
| D2. Hel kod för små sajter | `buildOpenClawContextSystemMessage` skickar hela koden i stället för manifestet till en inloggad ägare när den aktiva versionen har högst `OPENCLAW_SMALL_SITE_FULL_CODE_MAX_FILES` (40) filer och `OPENCLAW_SMALL_SITE_FULL_CODE_MAX_CHARS` (60 000) tecken. Samma filurval, filläsning och ägarkontroll som «läs koden». Över gränsen gäller manifest och läsverktyg som förut. | `server-context.test.ts`, `route.test.ts` |
| D3. Rensning | `compactOpenClawReadHistory` (`read-files.ts`) ersätter läsrundor före kundens senaste tur med en kort rad om vad som lästes. Kundens senaste tur är samma tur som modellvalet läser: en registersökning (`[Registerträffar]`) i samma fråga börjar ingen ny runda, så filerna Alina läste finns kvar när hon svarar. Med hela koden i kontexten rensas även den pågående rundan, så samma kod inte skickas två gånger. Över 40 meddelanden släpper klienten de rensade raderna först. Kundens och Alinas meddelanden ändras aldrig, och det sparade samtalet är oförändrat. | `read-files.test.ts`, `route.test.ts`, `route.request-size.test.ts`, `useOpenClawChat.stream.test.tsx` (klientens anrop) |
| D4. Mätning | Varje tur i `llm_usage` får prismodell per spår (`OPENCLAW_LANE_PRICE_MODELS`, låst mot `generate-config.mjs`), så `cost_microusd` fylls. `meta` har spår, agent, regelns namn (`routeReason`), prismodell och kodkontext. Ingen ny tabell eller kolumn. En misslyckad loggning fäller aldrig turen. | `gateway-usage.test.ts`, `llm-usage.test.ts` (två filer) |
| D5. Storlekstest | Ett helt anrop genom den riktiga routen: (a) en liten sajt med hel kod under 100 000 tecken, (b) 40 meddelanden med många läsrundor under 60 000 tecken, där samtalets senaste meddelanden och den pågående läsrundan kommer fram ordagrant. Samma uppställning låser modellvalet för mandatets väckning och läsrundan före en registersökning. | `route.request-size.test.ts` |

## Risk

- **Kostnad per tur med hel kod.** Anropet för en liten sajt växer från cirka
  25 000 till upp mot 85 000 tecken (granskarens mätning i storlekstestet).
  60 000 tecken kod är ungefär 15 000 tokens; på den starka modellen (8 USD
  per miljon tokens in) blir det cirka +0,12 USD per tur utan cache. Det är en
  uppskattning, inte uppmätt i drift. Med flaggan av, som i dag, går varje
  inloggad ägartur till den starka modellen, även Alinas kommentar efter ett
  bygge och mandatets väckningar. Värsta fall inom dygnskvoten på 300 turer:
  cirka 36 USD per konto och dygn. Flaggan på sänker det för enkla frågor.
- D2 gäller turer som annars hade fått manifestet. En fråga med «förklara»
  eller «koden» får som förut bara kodutdraget från den öppna sidan, utan
  manifest och utan hel kod. Hur stor andel av sajterna som ryms under
  gränserna är inte mätt.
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
- Väljer en ägare Agerar direkt men skriver en fråga går turen till en
  lättare modell. Leder svaret till en ändring väljer nästa tur igen. Samma
  sak gäller ett önskemål som inte är skrivet som en order («Rubriken ska
  vara Välkommen»): med flaggan på skriver den lättare modellen förslaget.
- Utan `OPENCLAW_MODEL_ROUTING_ENABLED` på går alla inloggade turer fortfarande
  till den starka modellen. Att vända standarden är en ägarfråga.
- Admin-demots Alina-route (`/api/demo/alina/*`) loggas inte i `llm_usage`.
