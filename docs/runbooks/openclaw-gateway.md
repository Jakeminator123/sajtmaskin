# OpenClaw-gateway på Render

Den här runbooken är snabbvägen för Alinas separata OpenClaw-gateway.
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

Gatewayen har tre agentmål för Alina som sajtagent och en avgränsad profil för Alinas röstsamtal (`alina-init`). Agent-id:na behåller namnet `sajtagenten`; bara persona och visningsnamn heter Alina.

| Spår | Agent-id | Render-modell | Thinking | Användning |
| --- | --- | --- | --- | --- |
| Snabb | `sajtagenten-fast` | `openai/gpt-6.2-sol` | `low` | Tips, hälsningar, enkla frågor och alla gäster |
| Normal | `sajtagenten-balanced` | `openai/gpt-6.2-sol` | `medium` | Frågor med kod-/filkontext, även en liten sajts hela kod |
| Stark | `sajtagenten` | `openai/gpt-6.2-astra` | `high` | Bygge, reparation och snabbändring när befogenhet finns, ändringsönskemål utan order («Rubriken ska vara Välkommen») när befogenhet finns, mandatets egna väckningar under armerad autonomi, buggjakt, granskning, debug, «läs koden», inklistrad kod och bilaga (H23) |
| Alina | `alina-init` | Samma modellpolicy som stark | `high` | Röstspårets tunga turer, demots samtal och råd i förhandsmiljön |

Appen väljer bara agent-id. Provider/modell, fallbackkedjor och thinking ägs av
Render-konfigurationen. Om ett gammalt gatewaybygge saknar snabb-/normalagenten
gör appen en enda kompatibilitetsretry mot `sajtagenten`; 401, 429 och generella
fel retryas inte.

Varje chattur skrivs till `llm_usage` (fas `openclaw`, workload `openclaw_chat`)
med agent-id som modell, spår, regelns namn (`meta.routeReason`), kodkontext och
tokens. Kostnaden räknas mot spårets standardmodell i `generate-config.mjs`
(`OPENCLAW_LANE_PRICE_MODELS`, låst av ett paritetstest). Överstyr Render
modellen med `OPENCLAW_MODEL_*` är kostnaden en uppskattning. Turer på OpenAI
Fast (`meta.fastMode`, bara turer som faktiskt gick på Fast) fryses på Fast-pris
(`meta.serviceTierSource: "fast_route"`, SM-174). Standardvägen skickar nivån i
Renders `OPENAI_SERVICE_TIER`, som appen inte ser, så de turerna står som
`priceTierStatus: "unknown"` på standardpris.

Raden bär `user_id` (inloggad, eller `guest:<sessionId>` för en gäst med
sessionscookie), `session_id` och den ägarverifierade byggarchatten i `chat_id`;
projekt, öppen version och samtalsnyckeln (`user`-fältet) står i
`meta.projectId`, `meta.versionId` och `meta.conversationId` (SM-171). Raden får
aldrig `version_id`: avräkningen tar varje rad med versionens id, och chatten
med Alina är gratis för kunden. Efterstämplingen av chatt och version hoppar
därför över fas `openclaw`.

### Alinas samtal och råd

- Röstsamtal i chattpanelen (`alinaVoice`; vid hostad talserver krävs admin, eller ett inloggat konto när `ALINA_AVATAR_AUDIENCE` innehåller `accounts`) väljer spår per tur (ägarbeslut 2026-12-12, `resolveAlinaVoiceChatRoute` i `src/lib/openclaw/chat-model-route.ts`). Textchattens spår för samma tur är golvet. Till `openclaw:alina-init` går textchattens starka spår (granskning, buggjakt, kod, reparation, ändring med befogenhet, bilaga, hela koden), en tur med problemord (också röstspårets symtomlista: tom eller vit sida, gör ingenting, skickar inte, saknas, misslyckades, hänger sig, laga, fixa, HTTP-felkod, felnamn) och en tur som inte är småprat när versionen har öppna fynd. Till `sajtagenten-fast` går bara hälsning, tack, medhåll och beröm: högst åtta ord, utan kod, uppslag eller bilaga, och varje ord ur småpratslistan (`GREETING_THANKS_WORDS`, `AGREE_PRAISE_WORDS`) eller dess utfyllnadsord, eller en hälsning som «Hur mår du?». Ett kort påstående som «Loggan är borta» och en bekräftelse som startar något («Ja, kör») är inte småprat. Efter en fråga från Alina räknas bara hälsning och tack som småprat; ett ja-svar («Japp», «Okej», «Perfekt») får textchattens spår. Signalen läses ur historiken: slutar Alinas senaste meddelande före kundens tur med en fråga (`alinaAskedBeforeLatestCustomerTurn`). Allt annat går på textchattens spår, minst `sajtagenten-balanced`. Routingflaggan av ger `alina-init` för alla röstturer som förut. Personan och talformatet skickas från appen i varje tur, så gatewayns konfiguration är oförändrad. Bara `alina-init` får samtalsnyckeln (`user`); de lätta spåren körs utan, som textchatten. Saknar gatewayn ett lätt agentmål gör appen en enda retry mot `alina-init` med nyckeln, och `X-Alina-Lane` säger då det starka spåret så att klienten visar sin vänteindikator. Röstturer går aldrig på betald Fast. Kostnadsjournalen märker dem `meta.voice: true` med spår, agent och regel. Admin-demot skickar alltid `openclaw:alina-init`; en saknad profil ger fel i den ytan. Alina i text och via builderns scen behåller sin modellrouting; builderns scen skickar aldrig `alinaVoice`. Betald Fast använder sin separata endpoint och kräver gatewayens kvittens.
- `infra/openclaw/config/alina-init/` äger identitet och byggvägledning. Starten lägger vägledningen i profilens egen workspace. Kundminnet lagras i OpenClaws samtalstranskript på gatewaydisken enligt den befintliga sessionsretentionen.
- Byggarsessionen använder gatewayens OpenAI-fält `user` med en hash av verifierat användar-ID, projekt och byggarchatt. Utan verifierat projekt och inloggad användare skickas ingen beständig nyckel. Endast visningsnamnet förs in som personuppgift i identitetstexten. Kundens varumärke hämtas ur sparad brief och projektets namn ur den ägarverifierade projektposten. [OpenClaws HTTP-API](https://docs.openclaw.ai/gateway/openai-http-api)
- I byggaren använder `alina-init` samma tenantkontroller för versioner och `read_files` som de vanliga sajtagentspåren. Arbetsytan kan även skicka märkt pågående kod. Bilagor och webbsökning använder byggarens källverktyg. Text eller alt-text räcker inte för att bedöma ett fotos faktiska motiv.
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

### OpenAI-nivå (standard eller Fast)

Ett OpenAI-anrop utan `service_tier` går på projektets inställning, och den har
gett Fast till dubbelt pris (2026-12-09). Därför sätter `generate-config.mjs`
`params.serviceTier` på varje `openai/*`-modell, från samma
`OPENAI_SERVICE_TIER` som appen (`default`, `auto`, `flex` eller `priority`;
saknas eller okänt värde → `default`). Render behöver ingen ny variabel.
Bootloggens `Config written` visar `openaiServiceTier=…`.

| Anrop | Nivå |
| --- | --- |
| Alla agentmål och hjälpmodellen på `/v1/chat/completions` (chatt, tips, råd, demo, sammanfattning efter bygget, läsrundor, armerade väckningar) | `default` |
| Kundens val «Snabbare svar» på `/v1/chat/completions/fast`: frågor och småprat | `priority` på snabbspåret och på normalspårets korta frågor med bara filmanifest (`openClawRouteAllowsFast`, koordinatorns beslut 2026-12-10, alternativ B) |
| Kundens val, tunga turer | `default` på samma spår och modell: starka spåret (bygge, ändring med befogenhet, reparation, granskning, buggjakt, debug, inklistrad kod, bilaga, «läs koden»), röstspåret och `alina-init`, turer med kod i kontexten (sidans utdrag vid «förklara» eller «kod», hela koden, även en liten sajts kod som läggs med automatiskt), uppslag (filer, webb, register, domän, blockkälla) efter kundens senaste tur och turer med bilaga, med eller utan befogenheter |

Valet visas bara när modellroutingen är på (`fastModeSupported` i
`/api/openclaw/health`); utan routing går varje tur på starka spåret och får
aldrig Fast. Inställningens text i byggarens meny räknar upp samma undantag.

OpenClaw behandlar `serviceTier` som ett ärvt standardvärde: körningens
`fastMode` från Fast-routen vinner och ger `priority` för just den turen
(kontrollerat i paketet 2026.10.34). Ändringen når Render först när
`infra/openclaw/**` releasas till `master`.

Alla tre agentmål har normalt `session_status` som enda tillåtna gatewayverktyg.
Sajtmaskin verkställer snabbändringar, byggen och reparationer genom sina
versionshanterade byggkommandon och chattens befogenheter.

## Dashboard-inloggning

Control UI är publikt nåbar. Inloggning är **token + engångsgodkännande av
webbläsaren**. Lösenordsfältet i rutan används inte — lämna det tomt.
Alina-chatten i appen påverkas inte; den går server-till-server med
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

Gatewayen kör högst fyra agentturer samtidigt (`agents.defaults.maxConcurrent`
i [`generate-config.mjs`](../../infra/openclaw/generate-config.mjs)). OpenClaws
standard är max(8, CPU × 4), och containern ser värdens processorer. Fler turer
väntar i gatewayens kö. Taket ändras med `OPENCLAW_MAX_CONCURRENT` på Render
(heltal 1–999; ett ogiltigt värde stoppar uppstarten). Ett för lågt tak ger kö
och Alinas timeout på 90 sekunder, så höj det bara när minnet tillåter.

Efter godkänd utrullning, jämför Render-tjänstens minne och gatewayens
`rssBytes` och `workerHeapUsedBytes` före och efter ett normalt chattanrop.
Kontrollera svaret, autentiserad readiness och Renders OOM-händelser. En
topp mellan två mätningar kan fortfarande passera instansgränsen.

### Avstängt för minnets skull

Render dödade gatewayen för minnesbrist (`oomKilled`, 2 GiB) fem gånger
2026-11-27–12-10, tre av dem kl. 03:00 UTC (1/12, 3/12, 10/12) direkt efter
memory-cores nattjobb «dreaming». Jobbet loggade `candidates=0, applied=0`
varje natt; kundminnet ligger i samtalstranskripten. Mätt i Renders
mätvärden och loggar (utredningen 2026-12-10):

- Grundnivån hoppade från 0,3–0,4 GB till cirka 1,1 GB vid uppgraderingen
  till OpenClaw 2026.10.34 (deploy 2026-11-27), inte när `alina-init` kom.
- Minnet växer cirka 180–250 MB per dygn mellan omstarterna, oavsett trafik.
  Det är inte löst.
- Kraschen utlöses när modellkatalogens omhämtning (var 6:e timme, bland
  annat 03:47 svensk tid, +50–180 MB en stund) och dreaming (04:00 svensk
  tid, +150–200 MB) krockar på en uppvuxen grundnivå.
- Utan dreaming väntas taket ändå nås efter cirka 4–5 dygn utan omstart
  (skattning). Avstängningen nedan ersätter **inte** en planerad omstart;
  den är ett ägarbeslut (Render-cron eller API, före 03:47 svensk tid).

`generate-config.mjs` skriver därför `plugins.entries`:

| Plugin | Läge | Skäl |
| --- | --- | --- |
| `memory-core` | på, `dreaming.enabled: false` | Minnesplatsen behålls; bara nattjobbet stängs av (standard i 2026.10.34 är på). Med profilen `minimal` saknar agenterna `memory_search`, så dreaming kan aldrig hitta kandidater |
| `openai` | på | Alla modellspår |
| `anthropic` | på | En `OPENCLAW_MODEL_*`-överstyrning kan peka på en Anthropic-modell |
| `device-pair` | på | Dashboard-inloggningens godkännande |
| `browser`, `cua-computer`, `talk-voice`, `xai` | av | Agentverktyg (`browser`, `computer`, `talk_voice`, xAI:s sök- och kodverktyg) som profilen `minimal` med `session_status` inte släpper fram. `cua-computer` kräver dessutom en bildmodell och uttrycklig aktivering; `talk-voice` har ingen `talk`-konfiguration här, och Alinas röst går via talservern. Ingen modell använder `xai/` |
| `canvas`, `file-transfer`, `linux-node` | av | Gäller parkopplade noder (macOS-paneler, filer, Linux-notiser); ingen nod är parkopplad |
| `geolocation`, `github` | av | Bara dashboarden: stad i enhetslistan och förhandsvisning/läsare för publika GitHub-länkar. Inga agentverktyg i 2026.10.34 |
| `ollama` | av | Provider; ingen `ollama/`-modell |

Appen anropar bara `/health`, `/v1/models` och chattvägarna. Följder:
dashboardens enhetslista visar ingen stad (`geolocation`) och inga
GitHub-förhandsvisningar (`github`). Ska en `OPENCLAW_MODEL_*` någon gång peka
på `xai/` eller `ollama/` måste pluginet först tas bort ur listan. Ändringen
når gatewayen först när `infra/openclaw/**` releasas till `master`.

Modellkatalogens omhämtning (`models.catalogRefresh.enabled`) är **på** med
avsikt. Avstängd ignorerar gatewayen även den nedladdade katalogen, och
snabbspårets reservmodell `openai/gpt-6.1-terra` finns bara där, inte i
paketets egen katalog (kontrollerat i 2026.10.34). Stäng inte av den förrän
reservkedjan är provad utan katalogen.

**Återställning:** reverta ändringen i `generate-config.mjs` och släpp den
till `master`. Konfigurationen skrivs om från generatorn vid varje start, så
nästa deploy slår på dreaming och pluginen igen. Ingen ändring i Render behövs.

### Isolering mellan kunder (ägarbeslut 2026-12-14)

Kundtext når agenterna, och alla konton delar gateway, disk och arbetsytor.
`generate-config.mjs` skriver därför två inställningar:

| Inställning | Värde | Skäl |
| --- | --- | --- |
| `tools.codeMode` | `{ enabled: "auto", executor: "quickjs" }` | Modellens kodceller (`exec`, `wait`) körde i `node:vm`, som OpenClaw själv kallar betrodd körning på värden, inte en säkerhetsgräns. QuickJS är en egen WASM-gäst utan åtkomst till värden (bundlat plugin `code-mode-quickjs`). `enabled: "auto"` behåller dagens aktivering per modell; ett objekt utan `enabled` stänger av Code Mode. Agenterna ärver valet |
| `agents.defaults.compaction.memoryFlush.enabled` | `false` | Före en komprimering kör OpenClaw annars en tyst tur som skriver dagsanteckningar (`memory/ÅÅÅÅ-MM-DD.md`) i arbetsytan. Kundminnet ligger i samtalstranskripten |

Kan exekutorn inte laddas stoppas körningen med `runtime_unavailable`;
OpenClaw byter aldrig tyst till Node. Stäng därför aldrig av eller neka
pluginet `code-mode-quickjs` (lägg det inte i `UNUSED_PLUGINS`).

**Kontroll efter deploy:** bootloggen ska visa
`codeMode=auto/quickjs, memoryFlush=off`. Det visar bara vad som skrevs i
konfigurationen, inte att exekutorn laddar. Koden `runtime_unavailable` står
bara i det misslyckade verktygssvaret till modellen och skrivs inte i
gatewayns logg, så sök inte efter den. Sök i stället efter
`Code Mode execution failed` (delsystemet `agents/code-mode`, felnivå): raden
skrivs när en kodcell faller och bär felets text, till exempel `ENOENT` för en
saknad `quickjs.wasm` eller «executor "quickjs" is unavailable or disabled».
En tom sökning bevisar inte att en kodcell har körts. Säkert besked ger bara
en tur där modellen faktiskt körde en kodcell och Alina svarade (till exempel
förberedelsen på preview, där Alina använder verktyg); OpenClaws eget mått är
`codeModeEngaged` i körningens metadata. Kodceller som väntade vid omstarten
går förlorade, som vid varje omstart.

**Återställning:** reverta ändringen i `generate-config.mjs` och släpp den
till `master`; nästa deploy skriver konfigurationen utan de två nycklarna
(Node-exekutorn och flushen på). Gamla filer på disken från tiden före
avstängningarna (`memory/.dreams`, `memory/dreaming`, `DREAMS.md` och
dagsanteckningar `memory/ÅÅÅÅ-MM-DD.md` från tidigare flushar) rörs inte av
någon av inställningarna; radering är ett eget ägarbeslut.

### Se minnesnivån

- Bootloggen: `Config written … dreaming=off, pluginsOff=…` och
  `http server listening (N plugins: …)`. Före ändringen var N 14; väntat
  efter är 4 (`anthropic`, `device-pair`, `memory-core`, `openai`).
- Render → `openclaw-sajtagenten` → **Metrics → Memory** (eller Render-MCP
  `get_metrics` med `memory`). Läs grundnivån en timme efter deploy och
  timmedlet samma klockslag de följande dygnen.
- Loggen `[diagnostics/memory] memory pressure: level=warning … rss=…`
  (gränsen ligger på 1,6 GiB) är förvarningen; `level=critical` är nära taket.
- Render → **Events**: `server_failed` med `"oomKilled"` är en krasch.

### Vid nästa minneslarm

1. Läs Events: tid för `oomKilled` och om en deploy låg nära.
2. Läs loggen minuterna före: `memory pressure`, `workerCount` och vilka
   trådar som tillkommit. Syns `dreaming promotion` har konfigurationen inte
   nått gatewayen (kontrollera bootloggens `dreaming=off`).
3. Jämför grundnivå och tillväxt per dygn med siffrorna ovan.
4. Render startar om tjänsten själv efter en OOM (cirka 4 minuter, mest
   `doctor --fix`). Större plan, planerad daglig omstart eller ändrade
   gränser kräver ägarens beslut. `NODE_OPTIONS=--max-old-space-size` hjälper
   inte: det mesta minnet ligger i arbetstrådar och utanför huvudtrådens heap.
5. En omstart påverkar development, staging och produktion samtidigt: alla
   pekar på samma gateway.

## Version och uppgradering

[`../../infra/openclaw/Dockerfile`](../../infra/openclaw/Dockerfile) pinnar den
OpenClaw-version som repot har verifierat. Ändra pinnen i en egen PR, kontrollera
release notes och kör minst det riktade entrypoint-testet samt checklistan ovan.
Använd inte `openclaw@latest` i produktion: en rebuild av oförändrad kod ska
inte kunna ändra auth- eller configsemantik.

Vid varje versionsbyte: kontrollera listan över avstängda plugin-id:n
(`UNUSED_PLUGINS` i `generate-config.mjs`) mot den nya versionens manifest,
`dist/extensions/<id>/openclaw.plugin.json`, och läs bootloggens
`http server listening (N plugins: …)` efter deployen. `openclaw config validate`
godtar okända plugin-id:n, så ett omdöpt plugin slås annars på igen utan att
någon märker det. Kontrollera också att `memory-core` fortfarande har
`dreaming.enabled` i sitt `configSchema`; där fångar valideringen en borttagen
nyckel och stoppar bygget. Kontrollera dessutom att
`dist/extensions/code-mode-quickjs` finns kvar med `assets/quickjs.wasm` och
`assets/encoding.so` (kontrollerat i paketarkivet för 2026.10.34; exekutorn
laddar båda): saknas någon av dem stoppas varje körning som använder Code
Mode.

## Identitet efter ändring av persona

Appen skickar Alinas persona (`src/lib/openclaw/persona.ts`) i varje tur, så
svaren följer en Vercel-deploy direkt. Gatewayens egen identitet kommer från
`infra/openclaw/config/agents/sajtagenten/agent/IDENTITY.md` och kopieras från
imagens seed vid varje start (`docker-entrypoint.sh`). Därför räcker en
**Restart** inte efter en ändring av IDENTITY.md, SOUL.md eller BOOTSTRAP.md:

1. Render → `openclaw-sajtagenten` → **Manual Deploy → Deploy latest commit**
   (om auto-deployen från `master` inte redan körts för committen).
2. Vänta på Events → *Deploy live*. Bootloggen ska visa
   `IDENTITY.md (Alina) refreshed for all sajtagenten model lanes`.
3. `GET <app>/api/openclaw/health` ska ge `readiness=ready` med alla tre
   agent-id.
4. Fråga «Vad heter du?» i buildern. Svaret ska vara Alina.

## Secrets

- Lägg aldrig token i URL, logg, issue eller skärmbild.
- Om token har synts: generera en ny, sätt exakt samma värde i Render och
  Vercel, restarta/redeploya båda och klistra in den nya tokenen i dashboarden.
- Tokenen i incidentens skärmbild ska betraktas som exponerad. Rotation är en
  obligatorisk driftåtgärd efter merge, inte något PR:n kan utföra säkert.
- Stäng inte av device auth. Den gamla
  `OPENCLAW_CONTROLUI_DISABLE_DEVICE_AUTH`-flaggan är utfasad och ignoreras av
  entrypointen.
