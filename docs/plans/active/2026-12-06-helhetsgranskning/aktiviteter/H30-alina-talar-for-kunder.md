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
| PR | A mergad till `preview` (#2001), inte i produktion. B inte påbörjad. |
| Gäller | `/api/alina/*`, scenens filer under `/video/alina/presenter-v2/`, Alinas röstsammanfattning i `/api/openclaw/chat`, byggaren och chattpanelen, `/admin/alina` |
| Ägarbeslut | 2026-12-07, se nedan och [registret](../../../../decisions/README.md). Ingen migration och ingen CI-ändring. Tre nya miljövariabler med ofarliga standardvärden. |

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

## Åtgärder PR B (inte påbörjad)

- Alina hälsar kunden som kommer via kampanjmejlets länk med namn och ställer
  sina frågor med röst, på kampanjens osparade konto. `campaign` i
  `ALINA_AVATAR_AUDIENCE` är reserverad för det.
- Bestäm om kampanjens hälsning ska räknas mot samma tak som konton, och om
  den ska vara inspelad (gratis efter första gången) eller personlig.

## Öppna ägarfrågor

| Fråga | Varför |
|---|---|
| Ska CPU-podden på RunPod gå dygnet runt, och vad kostar den per timme? | Talet för kunder kräver att podden är igång. Poddens timpris ligger utanför taken ovan och bokförs separat. |
| Höjs `ALINA_MONTHLY_STOP_USD` på podden till minst cirka 350 USD? | Det gemensamma taket på 10 USD per dygn kan ge 310 USD en månad med 31 dygn, och nödbromsen räknar även administratörernas prov på GPU. Med nuvarande 200 USD stoppar nödbromsen talet för alla, även admin, före månadens slut. |
| När sätts `ALINA_AVATAR_AUDIENCE=accounts` i Vercel, först i preview? | Standardvärdet `admin` gör mergen ofarlig. Aktiveringen är ägarens steg: variabeln ändras i Vercel och gäller från nästa deploy (en omdeploy räcker). Ingen kodändring behövs. |

## Uppföljningar (inte i PR A)

- Webbappens tak räknar varje replik, även när talservern återanvänder en
  inspelning utan ny reservation. Räkningen är därför en övre gräns.
- En replik som talservern nekar efter debiteringen (kön full, chatten
  avstängd i regissörsvyn) betalas inte tillbaka till kontots hink.
- `/api/alina/config` jämför med den minsta repliken (2 cent). Ett konto med
  några cent kvar kan få scenen och sedan direkt gå tillbaka till text vid
  välkomsthälsningen.
- `llm_usage` skrivs via `after()`. Att raden hinner skrivas på Vercel är inte
  verifierat (samma öppna punkt som H04).

## Risk

- Kostnad: med publiken öppen och båda taken fulla blir talet högst cirka
  10 USD per dygn, plus poddens drift.
- Modellkostnad: med `accounts` går kundernas turer i avatarläget till spåret
  `alina-init` (`src/app/api/openclaw/chat/route.ts:295` och `:651`). Den
  LLM-kostnaden ligger utanför taltaket; kontots vanliga turtak (300 per dygn,
  `src/lib/openclaw/chat-quota.ts`) gäller.
- Åtkomst: inloggade kunder når scenens filer och sina egna taljobb. Studions
  regissörsvy, drift och röstprov kräver fortfarande admin.
