# OpenClaw-gateway på Render

Den här runbooken är snabbvägen för Sajtagentens separata OpenClaw-gateway.
Detaljerad konfiguration och felkatalog finns i
[`../../infra/openclaw/DEPLOY_INFO.txt`](../../infra/openclaw/DEPLOY_INFO.txt).

## Första kontrollen

1. `GET https://<gateway>.onrender.com/health` ska ge HTTP 200.
2. Bootloggen ska visa `Config written`, den pinnade OpenClaw-versionen och
   rätt `controlUi.allowedOrigins`.
3. Vercel ska ha `OPENCLAW_GATEWAY_URL` mot den **live** gatewayn
   (`https://openclaw-sajtagenten.onrender.com` — en läsbar/non-sensitive rad
   på development, preview och production). Samma
   `OPENCLAW_GATEWAY_TOKEN` som Render, plus `IMPLEMENT_UNDERSCORE_CLAW=true`.
   Peka inte på `https://sajtagenten.onrender.com` — den tjänsten är
   suspended. En ny env slår igenom först efter ny Vercel-deploy.
4. `GET https://<appen>/api/openclaw/health` ska visa `readiness: "ready"`.
   Den kontrollen anropar autentiserat `/v1/models` och fångar både fel token
   och saknade agentmål; Renders `/health` är bara process-liveness.

`OPENCLAW_GATEWAY_URL` använder `https://` i Vercel. Dashboardens WebSocket-fält
använder `wss://`.

## Modellrouting och säker utrullning

Gatewayen har tre agentmål för Sajtagenten och en avgränsad Alina-profil.

| Spår | Agent-id | Render-modell | Thinking | Användning |
| --- | --- | --- | --- | --- |
| Snabb | `sajtagenten-fast` | `openai/gpt-6.2-sol` | `low` | Tips och enkla frågor |
| Normal | `sajtagenten-balanced` | `openai/gpt-6.2-sol` | `medium` | Begränsad kod-/filkontext |
| Stark | `sajtagenten` | `openai/gpt-6.2-astra` | `high` | Review, debug, full kontext och aktiva befogenheter |
| Alina | `alina-init` | Samma modellpolicy som stark | `high` | Behöriga studiosamtal, råd i förhandsmiljön |

Appen väljer bara agent-id. Provider/modell, fallbackkedjor och thinking ägs av
Render-konfigurationen. Om ett gammalt gatewaybygge saknar snabb-/normalagenten
gör appen en enda kompatibilitetsretry mot `sajtagenten`; 401, 429 och generella
fel retryas inte.

### Alinas samtal och råd

- Servern skickar `openclaw:alina-init` för Alinas byggarsamtal och admin-demot. En saknad profil ger fel i den ytan. Den vanliga Sajtagenten behåller sin modellrouting. Betald Fast använder sin separata endpoint och kräver gatewayens kvittens.
- `infra/openclaw/config/alina-init/` äger identitet och byggvägledning. Starten lägger vägledningen i profilens egen workspace. Kundminnet lagras i OpenClaws samtalstranskript på gatewaydisken enligt den befintliga sessionsretentionen.
- Byggarsessionen använder gatewayens OpenAI-fält `user` med en hash av verifierat användar-ID, projekt och byggarchatt. Utan verifierat projekt och inloggad användare skickas ingen beständig nyckel. Endast visningsnamnet förs in som personuppgift i identitetstexten. Kundens varumärke hämtas ur sparad brief och projektets namn ur den ägarverifierade projektposten. [OpenClaws HTTP-API](https://docs.openclaw.ai/gateway/openai-http-api)
- I byggaren använder Alina samma tenantkontroller för versioner och `read_files` som Sajtagenten. Arbetsytan kan även skicka märkt pågående kod. Bilagor och webbsökning använder byggarens källverktyg. Text eller alt-text räcker inte för att bedöma ett fotos faktiska motiv.
- Demot skickar uppdraget och den lokala versionens siddata. Ett serversignerat körnings-ID är bundet till adminanvändaren. En ny körning eller återställning börjar ett nytt minne. Frivilliga katalogfrågor har egna deltrådar i denna körning. Den lilla ändringen i samtalskortet går via demons befintliga förslag, byggknapp och versionshistorik.
- Init-canvasen erbjuder råd i de befintliga stegen för struktur, funktion och stil när preview och adminåtkomst är aktiva. Servern räknar om sidplanen, kontrollerar modellens två olika katalog-ID:n och visar motiveringar. Ett klick provar valet i den lokala planen. Externa funktioner får status från katalogens F3-krav. Kunden kan välja manuellt även vid ett gatewayfel.
- Verifiera `/health` och autentiserat `/v1/models`. Modellkatalogen använder `openclaw/alina-init`. För ett minnesprov, ge session A ett slumpord, fråga en ny session B om ordet och kontrollera sedan A. Kör seriellt på befintlig Standard-instans om 2 GiB. Bevara tjänstens branch, autosättning och övriga tre agentprofiler vid separat pinning.

### Uppgradera en befintlig gateway

1. Spara tidigare modellvärden och ID/tid för en privat, återställningsbar kopia
   av hela `/root/.openclaw` före runtimebytet. Kontrollera SQLite, inklusive
   sidofiler, alla agenters sessionshistorik, transkript och parkopplingar på
   en isolerad återställning. Stoppa alla skrivare vid filbaserad kopiering.
   Render bygger gatewayn från `master`.
2. När releasen med OpenClaw `2026.10.34` är tillgänglig på Render, använd de
   sex värdena i [Blueprinten](../../infra/openclaw/render.yaml) och deploya den
   versionen. Render behöver sin befintliga `OPENAI_API_KEY`.
3. Startskriptet kör `openclaw doctor --fix --non-interactive` exklusivt på den
   monterade disken, återställer gatewaykonfigurationen från miljön och startar
   gatewayn när Doctor är klar. Vid avbruten reparation stannar starten.
   Kontrollera bootloggen, appens `/api/openclaw/health` och gatewayns
   autentiserade `GET /v1/models`. De tre agent-id:na ovan ska finnas med
   prefixet `openclaw/`. Prova därefter ett kort anrop i varje spår med
   ett avsett testkonto. Modellistan verifierar bara att agentmålen finns.
4. På en ny installation, aktivera `OPENCLAW_MODEL_ROUTING_ENABLED=true` i
   den avsedda Vercel-miljön när de tre målen fungerar och deploya om appen.
   En befintlig installation med flaggan aktiverad fortsätter använda den.

Gatewayn använder varje agents `thinkingDefault`. Snabba interna hjälpanrop
har också en egen låg resonemangsnivå i den genererade konfigurationen.

Alla tre agentmål har normalt `session_status` som enda tillåtna gatewayverktyg.
Sajtmaskin verkställer snabbändringar, byggen och reparationer genom sina
versionshanterade byggkommandon och chattens befogenheter.

## Registerpilot

En gateway avsedd för Preview kan aktivera de skrivskyddade verktygen
`shadcn__search_registry` och `shadcn__read_registry_item` för Sajtagenten.
Sätt `SAJTAGENT_SHADCN_MCP_URL` till Preview-appens
`/api/openclaw/registry-mcp` och samma separata
`SAJTAGENT_SHADCN_MCP_TOKEN` i gatewayns och Preview-appens servermiljöer.
Gatewayn skickar token som Bearer över Streamable HTTP. Alinas profil har
fortsatt enbart `session_status`. [OpenClaws MCP-klient](https://docs.openclaw.ai/tools/mcp).

OpenClaw kan visa shadcn-verktygen direkt eller skjuta upp dem. Vid uppskjuten
upptäckt använder agenten `tool_search` för det bokstavliga verktygsnamnet,
exempelvis `shadcn__search_registry`, och anropar verktygets ID med kundens
ämne. Verktygskatalogens söksvar gäller tillgängliga verktyg. Registersökningens
`items` och `unavailableRegistries` visar vad som hittades och vilka register
som inte kunde nås.

1. Kör `openclaw mcp probe shadcn` i pilotgatewayns miljö. Kontrollera att den listar två verktyg.
2. Skriv ”Visa två menyblock för en kvällskrog och föreslå ett typsnitt” i den vanliga byggarchatten. Appens `[shadcn/mcp]`-logg ska visa en sökning och en läsning av var och en av de två föreslagna posterna. Kontrollera mobil- och datorbeskrivningen och eventuella förhandsbilder.
3. Skriv ”Nej tack, jag avstår båda”. Kontrollera att antalet sajtversioner är oförändrat efter båda turerna.
4. Prova med det officiella registret otillgängligt i en isolerad pilot. Kontrollera att agenten faktiskt anropar sökverktyget och att `unavailableRegistries` innehåller `@shadcn`. Agenten ska kunna beskriva en lokal lösning och versionsantalet ska vara oförändrat.

## Dashboard-inloggning

Control UI är publikt nåbar. Inloggning är **token + engångsgodkännande av
webbläsaren**. Lösenordsfältet i rutan används inte — lämna det tomt.
Sajtagenten-chatten i appen påverkas inte; den går server-till-server med
samma token.

| Fält | Värde |
| --- | --- |
| Dashboard | `https://openclaw-sajtagenten.onrender.com` |
| WebSocket | `wss://openclaw-sajtagenten.onrender.com` |
| Token | Render → `openclaw-sajtagenten` → Environment → `OPENCLAW_GATEWAY_TOKEN` — **värdet**, inte namnet |

1. Klistra in tokenen. Tryck **Connect**.
2. När anslutningen stannar på `disconnected (1008): pairing required`:
   lämna fliken öppen. Rutan visar inte `requestId`. Kopiera inte `deviceId`
   därifrån — `approve` tar `requestId`, och `deviceId` ger
   `No pending device request matches`.
3. Render → samma tjänst → **Shell**. Hämta `requestId` med listan och
   godkänn det id:t:

   ```sh
   OPENCLAW_GATEWAY_PORT=18789 openclaw devices list --json
   OPENCLAW_GATEWAY_PORT=18789 openclaw devices approve <requestId>
   ```

   Använd internporten från bootloggen (18790 om Render använder 18789 publikt).
   `requestId` är fältet på den väntande posten i listan, inte `deviceId`.
   Posten ska gälla `openclaw-control-ui`, rätt webbläsare och de
   operator-scopes du väntar dig. Godkänn bara det aktuella `requestId`.
4. Låt fliken vara öppen. Den ansluter själv när enheten är godkänd.
   **Connect** igen bara om den inte gör det. Profilen ligger därefter under
   `paired` på den persistenta disken.

Nästa gång i **samma** webbläsarprofil: bara token + Connect. Ny dator,
annan profil eller rensade sajtdata = nytt `requestId` och ny `approve`.

`list` tom eller `No pending device request matches`: Connect i webben först,
lista direkt, approve det **nya** id:t. Återanvänd aldrig ett id från en
gammal skärmbild. Lockout gäller fel token, inte pairing: tio felaktiga
tokenförsök inom 60 sekunder ger fem minuters spärr. En Connect med rätt
token räknas inte.

## Så läses de vanliga WebSocket-loggarna

| Logg                                            | Betydelse                                                                        | Åtgärd                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `reason=token_missing`                          | Ett browserförsök skickade ingen token.                                          | Klistra in aktuell gateway-token och anslut igen.                                                          |
| `phase=auth_validated` följt av 1008/pairing    | Tokenen accepterades; browsern väntar på device approval.                        | Följ [Dashboard-inloggning](#dashboard-inloggning).                                                        |
| `proxy_attribution_required` | Upstream avvisar källan med HTTP 403. | Kontrollera att trafiken går genom Caddy på Render-porten och OpenClaw på loopback. |
| Origin-fel                                      | Browserns exakta origin saknas.                                                  | Rätta `SAJTAGENT_ALLOWED_ORIGINS`; entrypointen stoppar nu felaktigt formaterade origins.                  |

## Workspace-webhook (deploy-händelser, inte loggar)

Workspace-webhooken `openclaw-sajtagenten-events` finns i Render
(Integrations → Webhooks). Den skickar tunna händelser
(`deploy_started` / `deploy_ended`, build, server, disk) — inte
stdout från boot eller runtime.

- Destinationen är en **operator-lokal** inspektör, inte en Sajtmaskin-route
  och inte gatewayns `/hooks`. Appen har ingen `/api/webhooks/render`.
- Signing secret ligger bara lokalt (`.env.local`). Committa den inte, lägg
  den inte i Vercel, och lägg inte in den i `config/env-policy.json` förrän
  en riktig mottagare finns.
- Pro-planen har **en** destination. Byt URL i dashboarden; skapa inte en
  andra webhook för samma syfte.
- Själva loggarna: tjänstens **Logs**-flik (eller Log Streams). Webhooken
  ersätter inte dem.

Peka den inte mot `OPENCLAW_GATEWAY_URL` eller `/hooks/wake`: inbound hooks
är av i `generate-config.mjs`, och Renders payload matchar inte OpenClaws
`{text}`-kontrakt.

## Minnestryck på Render

Standardinstansen har 2 GiB för hela tjänsten. Den 28 november 2026 loggade
gatewayen 1 931 137 024 byte RSS och 16 arbetstrådar, 18 sekunder före en OOM.
OpenClaw 2026.10.34 samplar var 30:e sekund. Render-imagen ber redan vid
80 % RSS av processens minnesgräns befintliga resursägare frigöra lediga
arbetstrådar. Upstreams kritiska gräns är 90 %. Modellkatalogens och
kompetensregistrets långlivade trådar deltar inte i denna frigöring.

Efter godkänd utrullning, jämför Render-tjänstens minne och gatewayens
`rssBytes` och `workerHeapUsedBytes` före och efter ett normalt chattanrop.
Kontrollera svaret, autentiserad readiness och Renders OOM-händelser. En
topp mellan två mätningar kan fortfarande passera instansgränsen.

## Version och uppgradering

[`../../infra/openclaw/Dockerfile`](../../infra/openclaw/Dockerfile) pinnar den
OpenClaw-version som repot har verifierat. Ändra pinnen i en egen PR, kontrollera
release notes och kör minst det riktade entrypoint-testet samt checklistan ovan.
Använd inte `openclaw@latest` i produktion: en rebuild av oförändrad kod ska
inte kunna ändra auth- eller configsemantik.

## Secrets

- Lägg aldrig token i URL, logg, issue eller skärmbild.
- Om token har synts: generera en ny, sätt exakt samma värde i Render och
  Vercel, restarta/redeploya båda och klistra in den nya tokenen i dashboarden.
- Tokenen i incidentens skärmbild ska betraktas som exponerad. Rotation är en
  obligatorisk driftåtgärd efter merge, inte något PR:n kan utföra säkert.
- Stäng inte av device auth. Den gamla
  `OPENCLAW_CONTROLUI_DISABLE_DEVICE_AUTH`-flaggan är utfasad och ignoreras av
  entrypointen.
