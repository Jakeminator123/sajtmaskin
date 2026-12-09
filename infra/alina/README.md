# Alinas talserver

Sajtens befintliga OpenClaw tar emot frågan och lämnar svarstexten. Alinas talserver tar emot repliken, håller kön, beställer Sannas ljud från ElevenLabs och lagrar inspelningen. Munbildsläget spelar tidskoderna i webbläsaren. I MuseTalk-läget skickar talservern ljud och ansiktsbild till den delade RunPod-GPU:n och sätter sedan ihop videon. MuseTalk vaknar på skrivning eller en ny fråga. Ett färdigt svar håller en startad GPU varm i ytterligare 15 minuter som standard, inom studions budget. Ett sidbesök eller en automatisk välkomsthälsning startar ingen GPU.

## Lokalt

Starta `npm run alina:studio` och öppna [regissörsvyn](http://127.0.0.1:5814/admin). Om du öppnar scenens HTML-fil från disken får du en länk till webbservern. `npm run alina:chat` startar OpenClaws isolerade testgateway och [Alinas lokala chatt](http://127.0.0.1:3000/alina/chatt). Testgatewayen använder den lokala RunPod-modellanslutningen. Sajten använder sin redan konfigurerade gateway.

Avstängningen **Aktivera Alina i chatten** stoppar automatiska taljobb och GPU-aktivitet från chatten. Köade automatiska jobb kontrolleras igen vid körstart och före en ny röstreservation. Regissörsvyns uttryckliga talprov sparas som provspelningar och kan fortfarande köras inom budgetgränserna. Äldre databasrader räknas som automatiska jobb. Via sajten kräver sådana prov administratörsåtkomst.

## Nätprov på RunPod

1. Leverera Alinas Next-sidor, API och scenklipp till en skyddad preview. Behåll sajtens befintliga OpenClaw-konfiguration.
2. Bygg talserverns CPU-image från reporoten med `docker build -f infra/alina/Dockerfile -t alina-studio .`. Publicera den granskade imagen i avsett register och använd den låsta digesten på en CPU-podd. Byggkontexten filtreras av `infra/alina/Dockerfile.dockerignore`.
3. Montera en beständig volym på `/workspace`. Kör en enda talserver mot SQLite-filen. Exponera port `8000/http`. Ge podden `RUNPOD_API_KEY`, `ELEVENLABS_API_KEY` och en separat slumpmässig `ALINA_BRIDGE_TOKEN` på 32–128 URL-säkra tecken. `OPENAI_API_KEY` är frivillig och används endast av studions uttryckliga OpenAI-prov.
4. Sätt `ALINA_STUDIO_URL` till poddens HTTPS-origin i preview och sätt samma `ALINA_BRIDGE_TOKEN` där. Webbappen kontrollerar inloggningen och publiken (se nedan). Talservern exponerar bara `/healthz` utan bryggnyckeln. Volymen innehåller kö, inspelningar, budgetbok och uppgifter för att städa avbrutna GPU-jobb.
5. Prova en egen replik i båda lägena och öppna chatten från mobilen medan utvecklingsdatorn är avstängd. Kontrollera privat medieåtkomst och att GPU-podden avslutas efter vila. Ändra produktionspekaren först efter godkänt nätprov.

## Alina i buildern

Alina är Sajtmaskins sajtagent. I `/builder` visar byggkubens Chatt-sida (överst, från början, utan scenens välkomsthälsning och med rösten av tills kunden slår på den), kubens sida **Alina** och knappen ovanför inmatningen samma scen (`public/video/alina/presenter-v2/SCEN/`) som läser upp hennes svar via den här talservern. `/api/alina/config` är enda brytaren: utan `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN` i Vercel är buildern ren text. D-ID-avataren är borttagen. Demoytorna (`/demo`, `/demo/builder`) använder inte scenen.

Scenmaterialet flyttades från `public/video/aida/` till `public/video/alina/` 2026-12-03. En talserverimage som byggts före flytten letar efter den gamla sökvägen: bygg om imagen enligt steg 2 ovan och byt poddens digest.

## Publik och kostnadstak för kunder

`ALINA_AVATAR_AUDIENCE` i Vercel avgör vem som får hostat tal (ägarbeslut 2026-12-07, H30). Standard är `admin`: bara administratörer, som tidigare. Med `accounts` får alla inloggade konton, även kampanjens osparade konto, Alinas bild och röst i byggaren och chattpanelen. Utloggade får text. Med `campaign` (H30 PR B) får den utloggade besökaren på kampanjmejlets länk Alinas scen i startpanelen: hon säger sidans hälsning med kontaktens förnamn och frågorna, och inget annat. Sidan ger ett signerat pass i två timmar (`src/lib/avatar/alina-campaign-pass.ts`) och talrutten tar bara emot exakta delar av sidans manus, med munbilder och talserverägaren `campaign-<slug>`. `campaign` släpper aldrig in ett konto. Samma publik gäller konfigurationen och talrutterna (`src/lib/avatar/alina-local.ts`, `src/app/api/alina/[...path]/route.ts`), scenens privata filer (`src/proxy.ts`) och, för konton, röstsammanfattningen i chattpanelen (`/api/openclaw/chat`).

Webbappen räknar kundernas repliker med samma formel som talserverns reservation (minst 0,02 USD, 1 USD per 1 000 tecken) i Upstash per UTC-dygn: först kontots tak `ALINA_USER_DAILY_USD` (standard 5) eller kampanjsidans `ALINA_CAMPAIGN_PAGE_DAILY_USD` (standard 1), sedan det gemensamma `ALINA_GLOBAL_DAILY_USD` (standard 10), som konton och kampanjsidor delar. Administratörer räknas inte men loggas i `llm_usage` (`phase: "alina_speech"`); en kampanjsidas rad har inget konto och bär `meta.campaign`. En kund får alltid munbilder, så ingen GPU startar, och kan inte välja röst, tempo, testnamn, röstprov eller diagnostik. Nått tak, en räknare som inte svarar eller en talserver som inte svarar ger text med ett neutralt meddelande; kunden ser aldrig studions texter om RunPod, betalstatus eller nödbromsen. `/admin/alina` visar dagens förbrukning och hur många konton och kampanjsidor som nått sitt tak.

Innan publiken öppnas:

- CPU-podden måste vara igång dygnet runt. Annars får kunderna bara text.
- Höj inte `ALINA_MONTHLY_STOP_USD` på podden över 200 USD (ägarbeslut 2026-12-07: Alina på RunPod får inte dra över 200 USD per månad). Bromsen räknar reservationerna för ElevenLabs och administratörernas prov på GPU (i hostat läge går Alinas modellanrop via OpenClaw-gatewayen och räknas inte mot bromsen). CPU-poddens timkostnad räknas inte: ska hela månaden rymmas i 200 USD sätts bromsen till 200 minus poddens månadskostnad.
- Webbappens gemensamma tak på 10 USD per dygn kan ge 310 USD i reservationer en månad med 31 dygn. Då stoppar nödbromsen talet för alla, även administratörerna, före månadens slut, och kunderna får text. Ska talet räcka månaden ut sätts `ALINA_GLOBAL_DAILY_USD` i Vercel till högst bromsen delad med 31 (6 vid 200 USD).
- Webbappens tak räknar varje replik, även när talservern återanvänder en inspelning. Talserverns egen budgetbok är därför lägre än webbappens räkning.

## Drift och krediter

Nödbromsen är **200 USD per kalendermånad i UTC**. Ett nätprov kan ha ett lägre tak. Gränsen omfattar nya reservationer för ElevenLabs och RunPod-jobb, inklusive den lokala gatewayens RunPod-modellanrop. Vid en nekad reservation visar studion leverantören, begärt belopp och kvarvarande utrymme. `ALINA_MONTHLY_STOP_USD=0` pausar ny förbrukning.

För en ny inspelning med Multilingual v2 reserverar studion 1 USD per 1 000 tecken, minst 0,02 USD. Det ger marginal över leverantörens listpris. Båda metoderna kan använda samma inspelning. En besökare kan spela upp sitt färdiga klipp i både chatten och studion utan en ny reservation. [ElevenLabs API-priser](https://elevenlabs.io/pricing/api)

MuseTalk delar en GPU mellan besökarna. När ett jobb når GPU:n räknar studion av redan reserverad körtid och reserverar den tid som saknas för arbetet. En kallstart har extra marginal för uppstart och avveckling.

Budgetboken redovisar uppskattningar. Bokför CPU-poddens löpande kostnad och sajtgatewayens modell separat vid driftkalkylen. Vid flytt, för över månadens reservationer eller fördela återstående utrymme mellan instanser innan de får ta betalda jobb samtidigt.

Öppna **Drift och krediter** i regissörsvyn. RunPod visar sitt kontosaldo och ElevenLabs visar paketets inkluderade krediter när nyckeln har `user_read`. Röstsyntes har en egen behörighet. Via chattsajten kontrollerar OpenClaw-raden samma serverkonfigurerade gateway som chatten och visar dess origin som källa. Den fristående talservern kan inte bekräfta chattens gateway och visar uttryckligen att den inte kontrollerats. Fakturor för gatewayens drift finns hos Render. Det separata OpenAI-provet skickar en fast kort text med studions nyckel och visar om just det modellanropet lyckades. Exakt OpenAI-saldo hanteras i leverantörens konto.
