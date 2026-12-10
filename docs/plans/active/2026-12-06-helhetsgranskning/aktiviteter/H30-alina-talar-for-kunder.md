# H30: Alina talar för kunder med kostnadstak

Del av [masterplanen](../00-master-plan.md). Underlag: ägarbeslutet
2026-12-07 och utredningen av talservern (`scripts/alina/server.py`) och
webbappens admingrindar. Två PR:er. PR A öppnar Alinas bild och röst för
inloggade kunder bakom en publikvariabel och ett kostnadstak. PR B låter henne
hälsa kunder som kommer via kampanjmejlets länk.

| | |
|---|---|
| Våg | 4 |
| Insats | M |
| Påverkan (1-5) | 4 |
| PR | A (#2001) och B (#2006) till `preview`, inte i produktion. |
| Gäller | `/api/alina/*`, scenens filer under `/video/alina/presenter-v2/`, Alinas röstsammanfattning i `/api/openclaw/chat`, byggaren och chattpanelen, `/admin/alina`; i PR B även kampanjmejlets sida `/kostnadsfri/<slug>?visa=<token>` och `/api/kostnadsfri/<slug>/demo` |
| Ägarbeslut | 2026-12-07, se nedan och [registret](../../../../decisions/README.md). Ingen migration och ingen CI-ändring. Fyra nya miljövariabler med ofarliga standardvärden (tre i PR A, `ALINA_CAMPAIGN_PAGE_DAILY_USD` i PR B). |

## Mål

Inloggade kunder ska kunna prata med Alina med bild och röst i byggaren och
chattpanelen. Ett konto ska inte kunna kosta mer än ungefär 5 USD per dygn i
tal, och alla konton tillsammans ska ha ett gemensamt tak. Utan ägarens
aktivering ändras ingenting.

## Ägarbeslut 2026-12-07

Ägarens ord, ordagrant: «Alena ska visst vara på men kanskemed motsvarande typ
5 usd som kostnadstak llr likannde för espektive användare och dag.» Ägaren vill på
sikt att den talande avataren även hälsar kunder som kommer via kampanjmejlets
länk («Hej Jakob, först har jag bara ett par frågor …»). Det är PR B.
Ägarens standardsvar på följdfrågor är «ja», så orkestratorns rekommenderade
val nedan gäller.

## Åtgärder PR A

| Del | Vad ändrades | Test |
|---|---|---|
| A1. Publik | `ALINA_AVATAR_AUDIENCE` (`src/lib/avatar/alina-audience.ts`) är en kommalista: `admin` (standard), `accounts` (alla inloggade konton, även kampanjens osparade konto) och `campaign` (reserverad för PR B, släpper inte in någon). Admin ingår alltid och ett okänt värde ignoreras. `alinaVisitor` (`alina-local.ts`) släpper in admin och, med `accounts`, inloggade konton. Utloggade får text. | `alina-local.test.ts` (tolkningen av värdet, per publikvärde och besökare, 503 när sessionen inte går att läsa) |
| A2. Tak | `src/lib/avatar/alina-speech-budget.ts`: en replik kostar talserverns reservation, max(2, tecken/10) cent avrundat uppåt, med tecken räknade som i Python. Två hinkar i Upstash per UTC-dygn, kontots (`ALINA_USER_DAILY_USD`, standard 5) först och den gemensamma (`ALINA_GLOBAL_DAILY_USD`, standard 10) sist, i ett atomiskt skript, så en nekad replik inte kostar något. 0 stänger. Admin räknas inte. Räknarfel, eller en driftsatt app utan Upstash, stänger till text, som H04. Lokalt utan Upstash räknas i minnet. | `alina-speech-budget.test.ts` (formeln låst mot `server.py`, tak per konto och gemensamt, nytt dygn, 0, ogiltigt värde, Upstash nere, nycklarnas ordning) |
| A3. Låsning i routen | För en kund tvingar `/api/alina/speech` munbilder (`method: "visemes"`). Röst och tempo, testnamn, röstprov (`audition`), diagnostik, `activity` och `runtime` kräver admin som i dag. Text utanför 1–450 tecken nekas före debiteringen, med talserverns gräns. | `route.test.ts` ("H30") |
| A4. Text vid tak eller fel | `/api/alina/config` svarar 200 `{ enabled: false, reason }` (`audience`, `user_cap`, `global_cap`, `unavailable`, `off`) och ger kunden talserverns inställningar med `method: "visemes"`. Ett nått tak ger 429, ett räknarfel 503. Kunden får ett neutralt meddelande och aldrig studions texter om RunPod, betalstatus eller nödbromsen, även för ett misslyckat jobb och en talserver som inte svarar (`forwardAlina`). Scenen skickar `alina:unavailable` till föräldern när den inte kan tala. Byggaren och chattpanelen går då tillbaka till text, och nästa visning frågar `/api/alina/config` igen. | `route.test.ts`, `alina-local.test.ts`, `alina-scene.test.ts`, `use-alina-config.test.ts`, `SajtagentAvatar.test.tsx`, `OpenClawChatPanel.test.tsx` |
| A5. Scenen och chattens röst | `src/proxy.ts` öppnar `/video/alina/presenter-v2/` för samma publik. `alinaVoice` i `/api/openclaw/chat` gäller varje inloggat konto när publiken innehåller `accounts`, så chatten inte svarar 403 när en kund slår på avataren. | `proxy.test.ts`, `chat/route.test.ts` ("H30") |
| A6. Synlighet | Varje tal som talservern tar emot skrivs till `llm_usage` med `phase: "alina_speech"`, uppskattad kostnad i `cost_microusd` och `meta.estimated: true`, även för admin. `/admin/alina` visar dagens gemensamma förbrukning mot taket, hur många konton som nått sitt tak och publiken. | `alina-speech-budget.test.ts` |
| A7. Miljö och docs | `src/lib/env.ts`, `config/env-policy.json`, `docs/ENV.md`, `infra/alina/README.md` och registret. | `registry.test.ts`, `docs:check` |

## Åtgärder PR B (#2006)

Ägarens ord och orkestratorns val står i [registret](../../../../decisions/README.md).
Utan `campaign` i `ALINA_AVATAR_AUDIENCE` ändras ingenting på mejllänkens sida.
Två delar gäller oavsett: B10 (den neutrala välkomsten, som gäller redan med
`accounts`) och raden om kampanjsidor på `/admin/alina` (B7).

| Del | Vad ändrades | Test |
|---|---|---|
| B1. Publik | `campaign` i `ALINA_AVATAR_AUDIENCE` (`alina-audience.ts`) släpper aldrig in ett konto på egen hand. Den låter kampanjsidans signerade pass tala. | `alina-local.test.ts` |
| B2. Pass | `src/lib/avatar/alina-campaign-pass.ts`: HMAC-SHA256 med `JWT_SECRET` via Web Crypto (fungerar i proxyn), slug och utgång om två timmar, i en httpOnly-cookie med `sameSite: strict`. Inget pass i produktion utan hemlighet. | `alina-campaign-pass.test.ts` |
| B3. Vem som får passet | Sidans statusanrop (`/api/kostnadsfri/<slug>/demo`) sätter passet och `voice: true` bara när `campaign` är med, talservern är konfigurerad, förslaget är live, mejltoken finns, bygget kan starta och ingen byggmarkör finns. Passet tas bort när buildern öppnas. | `demo/route.test.ts` |
| B4. Hälsning med förnamn | `alinaContactFirstName` tar första ordet i `contact_name` när det ser ut som ett förnamn (bokstäver, 2–30 tecken, inte en förkortning med versaler, inte företagsnamnet, inte ett rollord, en titel eller en hälsning som Info, Styrelsen, Herr eller Hej). Sidan visar då «Hej Jakob, jag är Alina.» och «Först har jag bara …». Annars är texten som i dag. Förnamnet når aldrig byggprompten eller QuickSite (D3). | `alina-questions.test.ts`, `alina-start-prompt.test.ts`, `page.test.tsx` |
| B5. Manus | `src/lib/kostnadsfri/alina-voice-lines.ts`: hälsningen med första meningen om frågorna och första frågan, sedan varje fråga när den blir aktuell och avslutet. Bara text som också visas. | `alina-voice-lines.test.ts` |
| B6. Talrutten | Passet får bara säga en exakt del av sidans manus (scenens uppdelning speglad i `alina-speech-parts.ts`, låst mot `studio.js`), med munbilder och talserverägaren `campaign-<slug>`, och bara medan förslaget är live och buildern inte har öppnats. Manuset läses från passets egen sida. Fält som röst, tempo och testnamn nekas. En rad utanför ett manus som sidan fortfarande har (ett vanligt chattsvar i byggkuben) nekas med `reason: "script"`, och scenen hoppar bara över den raden; har sidan inget manus kvar går scenen till text som förut (Bugbot på #2096). Konfigurationen, jobben och medierna följer samma pass. | `route.test.ts` ("H30 PR B"), `alina-scene.test.ts` |
| B7. Tak per kampanjsida | `ALINA_CAMPAIGN_PAGE_DAILY_USD` (standard 1) räknas före det gemensamma taket i samma atomiska skript. Det gemensamma taket (`ALINA_GLOBAL_DAILY_USD`) delas av konton och kampanjsidor. Nått tak ger text (`campaign_cap`). Raden i `llm_usage` har inget konto och bär `meta.campaign`. `/admin/alina` visar konton och kampanjsidor som nått taket och publiken. | `alina-speech-budget.test.ts` |
| B8. Scenens filer | `src/proxy.ts` öppnar `/video/alina/presenter-v2/` för ett giltigt pass när `campaign` är med. | `proxy.test.ts` |
| B9. Sidan | Scenen tar `greet=0` och hoppar då över sin egen välkomst. `AlinaStage` får `skipWelcome` och `speakInitialReply`. Startpanelen visar scenen mellan rubriken och loggen (högst `min(9rem, 14dvh)`) och tystnar vid återbesök. Med scenen är arket högre på mobil (84dvh, men aldrig högre än ytan under rubrikraden och cookie-remsan), så att frågan och svarsknapparna ryms under den. Scenen visas bara när den ytan är minst 540 px hög (`ALINA_SCENE_MIN_AREA_PX`) och mobilens cookie-remsa inte är på väg; annars är sidan i text som utan röst. På en liten telefon (under cirka 737 px innerhöjd vid 360 px bredd: 540 px yta, 93 px rubrikrad och 104 px remsa) kommer scenen vid första besöket därför först när besökaren har valt cookies, och säger då den rad som gäller. På en högre telefon ryms scenen även med remsan. «Stäng av rösten» i arkets huvud tar bort scenen tills sidan laddas om och flyttar fokus till den aktuella frågan. `QuickDemoPage` frågar `/api/alina/config` efter statusanropet och går tillbaka till text vid tak, fel eller avstängd talserver, utan felruta. | `alina-stage.test.tsx`, `quick-demo-page.test.tsx`, `alina-scene.test.ts` |
| B10. Osparat konto | Kampanjens osparade konto får den neutrala välkomsten, inte företagsnamnet. | `alina-local.test.ts` |
| B11. Miljö och docs | `src/lib/env.ts`, `config/env-policy.json`, `docs/ENV.md`, `infra/alina/README.md`, registret och [mejlregistrets kontrakt](../../../../contracts/kostnadsfri-mail-register.md). | `registry.test.ts`, `docs:check` |

## Öppna ägarfrågor

| Fråga | Varför |
|---|---|
| Ska CPU-podden på RunPod gå dygnet runt, och vad kostar den per timme? | Talet för kunder kräver att podden är igång. Poddens timpris ligger utanför taken ovan och bokförs separat. |
| Ska `ALINA_GLOBAL_DAILY_USD` sänkas så att talet räcker månaden ut? | Besvarat 2026-12-07: nödbromsen `ALINA_MONTHLY_STOP_USD` höjs inte över 200 USD ([ägarbeslut](../../../../decisions/README.md)). Det gemensamma taket på 10 USD per dygn kan ge 310 USD i reservationer en månad med 31 dygn, och nödbromsen räknar även administratörernas prov på GPU. Då stoppar bromsen talet för alla, även admin, före månadens slut. Högst bromsen delad med 31 (6 vid 200 USD) räcker månaden ut. Poddens timkostnad räknas inte av bromsen. |
| När sätts `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN` i Vercels Production? | 2026-12-07 finns de bara i Preview (`vercel env ls`). Utan dem är byggaren i produktionen ren text, oavsett publik. |
| När sätts `ALINA_AVATAR_AUDIENCE=accounts` i Vercel, först i preview? | Standardvärdet `admin` gör mergen ofarlig. Aktiveringen är ägarens steg: variabeln ändras i Vercel och gäller från nästa deploy (en omdeploy räcker). Ingen kodändring behövs. |
| När sätts `ALINA_AVATAR_AUDIENCE=accounts,campaign` (PR B)? | Ägarbeslut 2026-12-08: publiken är `campaign` tills röst-Alina är provad i produktion; om `accounts` ska läggas till avgörs därefter. Utan `campaign` hälsar Alina inte på mejllänkens sida. Aktiveringen är samma Vercel-steg. `ALINA_CAMPAIGN_PAGE_DAILY_USD` behöver bara sättas för ett annat tak än 1 USD. |
| Hur ofta är första ordet i `contact_name` ett förnamn i produktionens rader? | Regeln i B4 kan inte skilja ett efternamn som står först («Svensson Anna»), eller ett rollord utanför listan, från ett förnamn. Alina säger då fel namn högt. Räkna raderna innan `campaign` slås på. |
| Är det godtaget att kontaktens förnamn skickas till ElevenLabs? | Hälsningen «Hej Jakob, jag är Alina.» är text som talservern läser upp, så förnamnet går till ElevenLabs som en del av repliken. Förnamnet når aldrig byggprompten. |

## Uppföljningar

- Webbappens tak räknar varje replik, även när talservern återanvänder en
  inspelning utan ny reservation. Räkningen är därför en övre gräns.
- En replik som talservern nekar efter debiteringen (kön full, chatten
  avstängd i regissörsvyn) betalas inte tillbaka till kontots hink.
- `/api/alina/config` jämför med den minsta repliken (2 cent). Ett konto med
  några cent kvar kan få scenen och sedan direkt gå tillbaka till text vid
  välkomsthälsningen.
- `llm_usage` skrivs via `after()`. Att raden hinner skrivas på Vercel är inte
  verifierat (samma öppna punkt som H04).
- PR B: konfigurationen läser inte databasen för passet. Ett förslag som
  slutar vara live under passets två timmar fångas först i talrutten, som då
  svarar med text.
- PR B: sidan är provad i en riktig webbläsare (Edge, 1280×800, 390×664,
  360×640 och 360×560, med och utan cookie-remsan) mot en stubbad talserver.
  Med remsan (ytan 443 respektive 484 px) visas ingen scen och inget tal
  begärs. Utan remsan syns frågan och alla svarsknappar under scenen. På
  360×560 (ytan 467 px) visas ingen scen. Webbappens `/api/alina`-rutt
  gick inte att köra lokalt utan databas och är bara täckt av enhetstester. En
  riktig talserver och ElevenLabs är inte provade.
- PR B: webbläsaren spelar inget ljud före besökarens första tryck. Scenen
  visar då «Spela med ljud». Svarar besökaren på första frågan utan att trycka
  där hörs inte hälsningen, bara de senare raderna. Texten visas alltid. På
  en liten telefon vid första besöket är cookie-valet det första trycket, och
  i provet (Edge) spelades hälsningen då direkt när scenen kom. På en högre
  telefon kommer scenen före valet, och hälsningen står bakom «Spela med ljud».
- PR B: på en liten telefon som inte väljer cookies visas aldrig scenen (ytan
  är för låg med remsan). En mindre scen i arkets huvud skulle rymmas där; det
  är inte byggt.
- Sett vid provet, fanns före PR B: på 360×560 syns inte frågan ovanför
  svarsknapparna i startpanelen, med eller utan cookie-remsa.
- PR B: en full genomgång av en sida kostar cirka 32 cent mot det gemensamma
  taket. Med standardvärdet 10 USD räcker det till cirka 31 kampanjbesök per
  dygn; därefter får även inloggade konton text till nästa UTC-dygn.
- PR B: `/api/alina/*` har ingen egen begränsning av antal anrop. Taken
  begränsar kostnaden, inte anropen.
- PR B: «Stäng av rösten» går inte att ångra utan att ladda om sidan.
- PR B: blir ytan för låg och sedan hög igen (telefonen vrids) monteras
  scenen om och säger den aktuella raden en gång till, med en ny talbegäran.
  Taket per sida begränsar kostnaden.
- PR B: två grenar i `cookieStripPending` saknar test som kan falla
  (publicerad höjd, och bredd från `md`).
- PR B: scenens ram ger ett extra tabbsteg på Alinas sida av kuben
  (`alina-cube.tsx`, som ersatte startpanelen 2026-12-09).

## Risk

- Kostnad: med publiken öppen och båda taken fulla blir talet högst cirka
  10 USD per dygn, plus poddens drift. Nödbromsen på 200 USD per månad
  stoppar talet när reservationerna når dit (ägarbeslut 2026-12-07).
- Modellkostnad: med `accounts` går kundernas turer i avatarläget till spåret
  `alina-init` (`src/app/api/openclaw/chat/route.ts:295` och `:651`). Den
  LLM-kostnaden ligger utanför taltaket; kontots vanliga turtak (300 per dygn,
  `src/lib/openclaw/chat-quota.ts`) gäller.
- Åtkomst: inloggade kunder når scenens filer och sina egna taljobb. Studions
  regissörsvy, drift och röstprov kräver fortfarande admin.
