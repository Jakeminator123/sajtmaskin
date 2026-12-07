# H04: Alina: kostnads- och kapacitetsskydd

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 4 |
| Gäller | Produktion och preview. Gateway-ändringen kräver en Render-deploy som startar om Alina; föreslå ägaren en egen promote utanför kundtid. |
| Ägarbeslut | A1 (ja, se masterplanen): anonyma får chatta med Alina. Orkestratorns val: anonym chatt på lätt nivå med dygnskvot, starkaste nivån kräver inloggning, och takvärdena i tabellen nedan. Ny kvot är en säkerhetsnära ändring och kräver registrerat ägarbeslut på PR:en. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1958, mergad till `preview` (`2ea562a57`). Ägarbeslutet A1 finns i `docs/decisions/README.md` och som PR-kommentar på #1958. Produktionen fick ändringen i promoten #1995 (2026-12-07).

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Dygnskvot och loggning i `llm_usage` | Byggd | 300 turer per dygn och konto. Varje Alina-tur skrivs till `llm_usage` med fil, agent och tokens när gatewayn skickar usage. |
| 2. Kostnads- och kapacitetsskydd | Byggd | Gäster: alltid lätt fil, 30 turer per dygn och IP (IPv6 per /64), 2 000 tecken, 12 meddelanden historik, gemensamt tak 1 500 turer (`OPENCLAW_GUEST_DAILY_TURN_CAP`). Gatewayns `maxConcurrent` gäller först efter en Render-deploy. #1995 ändrade `infra/openclaw/`, som Render enligt `infra/openclaw/render.yaml` deployar om från `master`; deployen är inte kontrollerad mot Render. |
| 3. Markera avhuggna svar | Byggd | Ett svar utan `[DONE]` markeras som avbrutet. |
| 4. Belägg modellval och kostnad | Delvis | Kodsidan är byggd (`llm_usage`). Ägaren kontrollerar `OPENCLAW_MODEL_ROUTING_ENABLED` och OpenAI-budgeten (masterplanens ägaruppgifter). |
| 5. Gateway-lanes i AI-manifestet | Återstår | Utan den är `model` i `llm_usage` gatewayns alias (`openclaw:sajtagenten-fast`), så kostnadsuppslaget blir tomt. |
| 6. Validera modellöverstyrningar | Återstår | Inte påbörjad. |

**Uppföljning ur granskningarna:**

- Den som har ett större IPv6-nät (/56 eller /48) kan sprida turerna över flera /64 och tömma gästernas gemensamma tak till nästa UTC-dygn.
- Minutgränsen (20 per minut) räknar fortfarande hela IPv6-adressen. Dygnstaket per /64 stoppar ändå efter 30 turer.
- Att raden i `llm_usage` skrivs via `after()` på Vercel är inte verifierat.

## Ägarbeslut 2026-12-06

Ägarens ord: «Ja de ska de få. Men till rimligt kostnadstak som du får
bestämma». Taket nedan är orkestratorns val:

| Gräns | Anonym besökare | Inloggad |
|---|---|---|
| Modellnivå | Alltid lätt nivå; granskning och debug kräver inloggning | Routas som i dag |
| Meddelanden per dygn och IP | 30 | 300 per konto |
| Längd per meddelande | 2 000 tecken | Som i dag |
| Historik per anrop | 12 meddelanden | Som i dag |
| Globalt tak för anonyma per dygn | 1 500 turer, ställbart med miljövariabel; därefter "logga in för att fortsätta" | Inget globalt tak |

Med antagandet 0,05 kr per lätt tur (inte uppmätt) blir ett uppskattat typfall
omkring 75 kr per dygn för alla anonyma tillsammans vid 1 500 turer. Det är
inget tak. Värsta fallet inom gränserna ovan är högre: 12 × 2 000 tecken ≈
6 000 input-tokens (cirka 4 tecken per token) på gpt-6.2-sol ($2 per miljon,
`config/ai_models/pricing.json`) ≈ 0,13 kr per tur före systemprompt och
output, alltså minst cirka 190 kr per dygn vid 1 500 turer. Talen är
startvärden och ska justeras efter en vecka med loggning i `llm_usage`.

## Mål

Anonyma besökare ska inte kunna driva starkaste modellen utan tak, Alinas kostnad ska synas i användningsdata och gatewayn ska ha ett samtidighetstak.

## Klart när

- Ett anonymt anrop får alltid fast-lanen, både med gransknings- eller debugfras och när `OPENCLAW_MODEL_ROUTING_ENABLED` är av (model-routing.ts:64 ger annars strong för alla).
- Anonym tur nummer 31 från samma IP inom ett dygn nekas; inloggad tur nummer 301 per konto och dygn nekas.
- Ett anonymt meddelande över 2 000 tecken eller en historik över 12 meddelanden avvisas eller kortas av.
- När det globala anonyma dygnstaket (standard 1 500 turer, ställbart med miljövariabel) är nått får anonyma svaret "logga in för att fortsätta".
- Tester täcker punkterna ovan.
- Alina-turer skrivs till `llm_usage` med modell och tokens.
- `agents.defaults.maxConcurrent` är satt i den genererade gateway-konfigurationen.
- A1 har en rad i `docs/decisions/README.md` i samma PR som koden.

## Åtgärder

### 1. Alina-chatten: dygnskvot och loggning i llm_usage

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Det är en gratisyta utan inloggning och utan mätning (fynd 7).
- **Hur:** openclaw/chat/route.ts:228: skicka userId till withRateLimit när användaren är inloggad. Anonyma turer tillåts enligt A1; deras gränser står i åtgärd 2. Lägg till dygnskvoten 300 turer per konto för inloggade med samma mönster som public-analys-quota. Skriv recordLlmUsage(phase 'openclaw') från gatewayns usage-fält om svaret innehåller sådana. Annars, logga anropet med uppskattade tokens och märk dem som uppskattade.

### 2. Kostnads- och kapacitetsskydd för Alina före trafik

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Anonyma besökare kan driva starkaste modellen, och gatewayn saknar samtidighetstak på 2 GiB. Ett skript kan både kosta pengar och ta ner Alina för betalande kunder.
- **Hur:** src/app/api/openclaw/chat/route.ts: utan inloggad användare, tvinga fast-lane (även när routningen är av), sänk till 12 meddelanden × 2 000 tecken enligt tabellen och lägg ett eget rate-limit-namn med 30 turer per dygn och IP i src/lib/rate-limit.ts (failClosedOnTimeout). Lägg till det globala dygnstaket för anonyma (1 500 turer, ställbart med miljövariabel, därefter "logga in för att fortsätta"). Taket ska ligga i Upstash och stänga vid fel, inte i in-memory-fallbacken. infra/openclaw/generate-config.mjs: sätt agents.defaults.maxConcurrent (t.ex. 4) och lägg till ett test i check-render-memory eller entrypoint-testet. Ägaren kontrollerar därefter att OpenAI-projektet har en månadsbudget (ägaruppgift i masterplanen); agenten läser inte faktureringen.
- **Risk:** För snålt tak ger köer och 90 s timeout i chatten. Börja med 4–6 och följ /api/openclaw/health och minnet.

### 3. Markera avhuggna Alina-svar

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Ett svar utan [DONE] visas i dag som komplett.
- **Hur:** src/components/openclaw/useOpenClawChat.ts:564-577: om !streamSummary.sawDoneMarker och inget gatewayError, lägg till en rad om att svaret avbröts och att kunden kan försöka igen, och sätt inte streamSucceeded. Test i useOpenClawChat.arming.test.tsx.
- **Risk:** Kontrollera att labVoice-vägen (chat/route.ts:640-665) alltid skickar [DONE] vidare, annars får alla röstsvar falsklarm.

### 4. Belägg Alinas modellval och kostnad i produktion

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Om routningsflaggan saknas går alla Alina-turer på Astra med högt resonemang utan att det syns i appens användningsdata.
- **Hur:** Ägaren kontrollerar OPENCLAW_MODEL_ROUTING_ENABLED och OPENCLAW_MODEL_* i Vercel och Render (ägaruppgift i masterplanen); agenten läser inte produktionens miljövariabler. I openclaw/chat/route.ts: anropa recordLlmUsage med phase 'openclaw', lane och agentId (effectiveRoute) samt tokenanvändning om gatewayens SSE skickar usage, annars antal turer per lane.
- **Risk:** Gatewayens stream kanske saknar usage. Logga då åtminstone lane och antal turer.

### 5. För in Alinas gateway-lanes i AI-manifestet med paritetstest

- **Insats:** S. **Påverkan:** 2.
- **Varför:** I dag finns modellvalen för Alina på tre ställen (generate-config.mjs, render.yaml, DEPLOY_INFO), utanför den gemensamma källan.
- **Hur:** Ny workload openclaw_gateway_lanes i config/ai_models/manifest.json med primär och fallback per lane och env-nycklar. Ett test jämför den med standardvärdena i generate-config.mjs:80-91 (jämför manifest-parity.test.ts). Kör npm run docs:generate.
- **Risk:** Låg.

### 6. Validera modellöverstyrningar och logga aliasbyten

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Felstavade eller gamla variabler byter modell utan att någon märker det, och modeller utanför pristabellen ger kostnaden null.
- **Hur:** Vid uppstart: kontrollera att varje SAJTMASKIN_MODEL_* (catalog.ts:291-309) och briefing-nyckel matchar resolvePriceModel (model-cost.ts:64) samt manifestets allowed-listor. Logga varning när aliasRetiredModelId ändrar värdet (catalog.ts:133-136).
- **Risk:** Låg, eftersom det bara varnar.

## Fynd och bevis

### Alina-chatten: ingen inloggning för turer utan chatt, ingen dygnskvot och ingen loggning i llm_usage

- **Allvar:** medel, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** openclaw/chat/route.ts:228 (rate limit per IP, inget userId); 262-270 kräver auth bara för röstläget; 595-620 skickar till gatewayn; route.ts saknar recordLlmUsage (grep 0); rate-limit.ts:62 20/min; message-validation.ts:11-12 upp till 40 × 8 000 tecken per anrop
- **Scenario:** Ett skript utan konto kan skicka 20 långa anrop per minut per IP, upp till 28 800 per dygn. Kostnaden syns inte i generationsledgern utan bara som oförklarat glapp i jämförelsen mot OpenAI-organisationen (genereringar-section.tsx:200). Om gatewayn har egna gränser är inte verifierat.

### Anonym Alina-chatt kan driva starkaste modellnivån utan inloggning eller budget

- **Allvar:** medel efter motgranskning (delvis). **Typ:** ekonomi.
- **Bevis:** layout.tsx:117 monterar OpenClawChat publikt; openclaw/chat/route.ts:226-251 har ingen auth-kontroll utanför labVoice; model-routing.ts:66-70 ger strong-lane (GPT-6.2 Astra, high thinking) vid review/complex_build oavsett inloggning; message-validation.ts:11-12 tillåter 40×8000 tecken; rate-limit.ts:62 = 20/min per IP. Chatten debiteras inte (inga prepareCredits i chat-route).
- **Scenario:** Ett skript från ett fåtal IP-adresser skickar granskningsfrågor på ~320k tecken, 20 per minut och IP. Ägaren betalar OpenAI-kostnaden, och den ensamma gatewayn på 2 GiB får slut på minne. Då tappar även betalande kunder Alina.
- **Motgranskning:** Kärnan håller. route.ts:226-281 kräver auth bara när `labVoice` är sant (requireAdminAccess på rad 267). Annars nås gatewayn utan inloggning. model-routing.ts:66 och 69 ger strong-lanen för complex_build och review oberoende av användare. review triggas av publika fraser som 'granska koden' och 'hela projektet' (chat-context-policy.ts:12-31, 194). generate-config.mjs:80-83 och 175-178 ger strong = openai/gpt-6.2-astra med thinkingDefault 'high'. message-validation.ts:11-12 och 51-73 tillåter 40×8000 tecken. rate-limit.ts:62 sätter 20/min, och getClientId (rate-limit.ts:223-233) använder IP när ingen userId skickas, vilket chat-routen inte gör. Varken prepareCredits eller credits förekommer i route.ts. layout.tsx:117 monterar widgeten publikt när surface är på och det inte är en privat inbjudan. Allvaret är överdrivet på två punkter. (1) Anonyma anrop får ingen kodkontext: scopedVersion kräver ägarverifiering (route.ts:382-392, 413-416), så den verkliga inputen är ~320k tecken användartext plus systemprompt. (2) Att gatewayn får slut på minne är ett antagande utan belägg, och om OpenAI-kontot har spärrar på projektnivå är okänt. Exponeringen är verklig men kräver avsiktligt missbruk. Den stoppas med S-åtgärder: strong/review-lanen bara för inloggade, plus ett lägre tak för anonyma.

### Gatewayn saknar samtidighetstak på en ensam instans med 2 GiB

- **Allvar:** medel efter motgranskning (delvis). **Typ:** lucka.
- **Bevis:** generate-config.mjs:162-173 sätter inte agents.defaults.maxConcurrent; OpenClaws default är max(8, CPU×4) (docs.openclaw.ai/concepts/queue), och render.yaml:17-20 noterar att containern ser värdens /proc. OOM 2026-11-28 enligt openclaw-gateway.md:154-155.
- **Scenario:** Vid trafiktopp körs många samtidiga turer med full kodkontext (upp till 180k tecken, chat/route.ts:94), RSS passerar 2 GiB och Render dödar processen (OOM). Alla pågående turer dör, och omstarten tar minuter eftersom doctor --fix körs före start.
- **Motgranskning:** Det stämmer att `maxConcurrent` saknas. generate-config.mjs:162-173 sätter inget samtidighetstak. OpenClaw-dokumentationen (docs.openclaw.ai/concepts/queue) bekräftar att main-lanen har default `max(8, available …)`. render.yaml:16-20 bekräftar 2 GB och att containern ser värdens /proc. openclaw-gateway.md:153-158 dokumenterar OOM:en 2026-11-28 vid 1,93 GB RSS och 16 arbetstrådar. Doctor körs före varje start (docker-entrypoint.sh:72-89). Två delar av beviset håller inte. (1) De '180k tecken full kodkontext' (route.ts:94) används bara när `debugOwned` är sant, alltså OC_DEBUG plus en ägarverifierad version (route.ts:413, 476-485). Vanliga turer får manifest eller lätt kontext. (2) Runbooken (rad 157-160) beskriver redan att imagen frigör lediga arbetstrådar vid 80 % RSS. Den dokumenterade OOM:en kopplas där till arbetstrådar, inte till bevisat många samtidiga turer. Att ett tak saknas är en rimlig lucka på en ensam instans och kan åtgärdas med en S-insats (sätt `agents.defaults.maxConcurrent` till ett lågt värde). Scenariot är ändå hypotetiskt, inte reproducerat.

### Omstart på Render ger Alina-avbrott utan återförsök; byggen påverkas inte

- **Allvar:** medel, inte motgranskat. **Typ:** lucka.
- **Bevis:** render.yaml:27-31 (autodeploy från master vid infra/openclaw-ändring), :80-87 disk; docker-entrypoint.sh:73-87 (doctor före start); gateway-client.ts:58-87 försöker bara om vid 'Unknown agent'; useOpenClawChat.ts:506-510 visar 'Alina kunde inte svara (502)'. Byggen körs på Vercel (vercel.json:4-9, maxDuration 950) och anropar inte gatewayn. Debitering: tips/route.ts:290 och generation-stream-post-finalize.ts:152 debiterar först efter lyckat resultat.
- **Scenario:** Vid promote som rör infra/openclaw, eller vid OOM, får kunder som skriver till Alina 502 i flera minuter. En byggorder som Alina ännu inte hunnit skicka går förlorad, och kunden får skriva om den. Ingen debiteras för avbrottet.

### Avhugget Alina-svar (utan [DONE]) visas som komplett

- **Allvar:** låg, inte motgranskat. **Typ:** bugg.
- **Bevis:** gateway-response.ts:312-327 avslutar utan fel när strömmen stängs före [DONE]; useOpenClawChat.ts:564-577 sätter streamSucceeded=true; sawDone används bara i loggen (:586)
- **Scenario:** Render stänger anslutningen snyggt mitt i ett svar vid deploy-SIGTERM. Kunden får ett halvt svar utan markering och tror att det är Alinas fullständiga besked.

### OpenClaws omstartsåterställning spelar upp stateless HTTP-turer som ingen tar emot

- **Allvar:** låg, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** Utan user-fält blir varje anrop en ny session (docs.openclaw.ai/gateway/openai-http-api; chat/route.ts:623 sätter user bara för labVoice). Vid krasch spelas accepterade inputs upp igen (docs.openclaw.ai/concepts/queue).
- **Scenario:** Efter en OOM-omstart kör gatewayn om avbrutna turer med starkaste modellen trots att Vercel-anropet redan är borta. Det ger bortkastad modellkostnad eller 'restart-unrecoverable'-fel, vilket troligen är rapportens restart-recovery-fel. Antagande, ej loggverifierat.

### Alinas modeller ligger utanför AI-manifestet. Routningen är av som standard och Alina-turer registreras inte i användningsdata

- **Allvar:** medel, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** generate-config.mjs:80-91: strong=gpt-6.2-astra, balanced och fast=gpt-6.2-sol, alla överstyrbara via OPENCLAW_MODEL_*. model-routing.ts:64: routning av → strong ('routing_disabled'). config.ts:341-342 kräver OPENCLAW_MODEL_ROUTING_ENABLED. DEPLOY_INFO.txt:121-123 anger av vid utrullning. openclaw/chat/route.ts: 0 träffar på recordLlmUsage
- **Scenario:** Om flaggan inte är satt i Vercel-produktion körs varje Alina-tur på Astra med högt resonemang: hälsningar, de interna [Filinnehåll]-rundorna (upp till 3 per fråga) och byggsammanfattningar. Kostnaden syns inte i appens LLM-användning, så den kan inte jämföras med intäkt per kund.

### Modell-ID byts tyst via alias, och överstyrningsvariablerna valideras inte

- **Allvar:** låg, inte motgranskat. **Typ:** lucka.
- **Bevis:** catalog.ts:104-127 RETIRED_MODEL_ALIAS (t.ex. claude-sonnet-4.6 → claude-opus-4.8, gpt-4o-mini → gpt-6.2-sol), :139-141 och :291-309 läser process.env direkt. env.ts:225 SAJTMASKIN_MODEL_PRO: z.string().optional(). generate-config.mjs:37 byter openai/gpt-6.1-sol mot 6.2-sol. model-cost.ts:88-89 ger null för okänd modell
- **Scenario:** En gammal eller felstavad överstyrning i Vercel eller Render byter modell utan varning, till exempel till en dyrare Opus. En modell utanför pristabellen ger kostnaden null. Byggmotorn loggar begärd och faktisk modell (engine.ts:229-235), men Alina-gatewayen loggar inget.
