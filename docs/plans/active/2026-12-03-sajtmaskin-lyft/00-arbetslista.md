# Sajtmaskin-lyftet: arbetslista (steg 1)

Bas: `preview` @ `170776c57` (efter PR #1901). Skriven av Opus 5.5 som läsundersökning,
utan implementation, nätanrop eller modellanrop. Fable 5.2 (hög) kör **ett batch i taget
med en PR per batch**. Varje batch är fristående och kan mergas utan de andra.

## 0. Sammanfattning

- **Fem batchar, tolv uppgifter, cirka 85 USD.** Ordningen är låg risk och högt värde först:
  hygien och URL (B1), urval och prompt-expansion (B2), Alina och skimmer (B3),
  utseende och register (B4) samt nya capabilities och Fly-delta (B5).
- **3D väljs för ofta** för att ordträffar i kundens text räknas som *explicita* och därmed
  hoppar över 3D-grinden. Ordlistan har dessutom närhetsmönster som träffar vanlig svenska,
  till exempel "hamburgare … över 20 år". Se §2.1.
- **Resend/e-post kommer för ofta** av fyra skäl. Sajtanalysen lägger till kontaktformulär så
  fort ordet "kontakt" finns. Ordet "form"/"formulär" ensamt tänder `needsForms`. Kontaktformulärets
  enda dossier är Resend. Designläget visar den som en planerad integration. Se §2.2.
- **Briefen körs vid varje första bygge, oavsett längd.** Långa prompts kortas deterministiskt.
  Korta prompts skrivs aldrig om, och prompt-assist är uttryckligen förbjuden att fylla på.
  Expansion planeras i den befintliga briefen, inte som ett nytt LLM-steg. Se §2.3 och B2-T2.
- **"Aida" finns inte som persona i koden.** Namnet finns bara som mappnamn för Alinas
  videomaterial (`public/video/aida/…`). Produktionsavataren är D-ID-agenten, och att den är
  "Aida" är ett antagande. Alina finns som OpenClaw-agenten `alina-init` på samma Render-gateway
  men är spärrad till dev och /rosa. Planen byter persona och visningsnamn till Alina utan att
  byta agent-id. Se §3.
- **Fly:** gästimagen har redan ett förinstallerat baslager, men bara en byte-identisk
  `package.json` träffar. Varje projekt med dossierpaket kör full installation. Delta-installation
  plus paketcache ger uppskattningsvis 20–60 s snabbare start för sådana projekt. Se §4.

## 1. Antaganden och vad som är verifierat

**Verifierat genom läsning av koden** (fil:rad nedan är kontrollerade mot `170776c57`):
urvalskedjan för capabilities, briefens trigger, promptorkestreringen, Alina/OpenClaw/D-ID,
Render-blueprinten och entrypointen, gästimagens Dockerfile, URL-vägarna, temapresets,
scaffold-varianter, /demo-animationerna, builderns förhandsvisningsram och bugmatrisens rader
för fynd 3–8. Fynd 3 omfattar också `verifier-phase.ts:469`, som bugmatrisen inte nämnde.

**Läst genom delagent och stickprovskontrollerat:** installationsflödet i `preview-host/`
(`machine-runtime.js`, `guest/agent.js`, `package-install.js`, `guest/README.md`).
Dockerfilen är kontrollerad av mig.

**Antaganden (inte bevisade):**
- A1. "Aida" = D-ID-agenten bakom `NEXT_PUBLIC_AVATAR_AGENT_ID`, och/eller presentatören vars
  material ligger i `public/video/aida/`. Ingen sträng "Aida" finns i prompts, UI eller env.
- A2. "URL-sökning i buildern" = läs-en-sida-panelen och chattkommandot i Sajtagenten,
  sajtanalysen och wizardens research-steg. Alla vägar listas i B1-T2.
- A3. Inga uppmätta installationstider finns i repot. Siffrorna i §4 är uppskattningar som ska
  mätas med `installMetrics`.
- A4. Licenser och paketstorlekar i §6 är ungefärliga och från minnet. Fable verifierar dem med
  `npm view <pkg> license version` när nät finns.
- A5. "Topp 8" i shadcn-gapanalysen tolkas som P0-1…P0-5 + P1-1…P1-3. Min omrangordning står i §7.

Paketversionerna som var osäkra i 02-genomförandet (`tw-animate-css` 1.4.0,
`react-compare-slider` 3.1.0, `qrcode.react` 4.2.0) är **redan kontrollerade mot npm** i
bugmatrisen för #1901. Den resten är stängd.

---

## 2. Svar på frågor

### 2.1 Varför väljs 3D så ofta? (punkt 9)

Kedjan vid första bygget (`resolve-base.ts`):

1. **Ordlistan körs utan verbspärr vid init.** `detectFollowUpCapabilities(text, { mode: "init" })`
   släpper igenom alla träffar (`src/lib/builder/follow-up-capability-detection.ts:427-428`).
   Anropet görs på kundens egen text (`src/lib/gen/orchestrate/resolve-base.ts:203`, och vid
   skapande `src/lib/api/engine/chats/create-chat-stream-post.ts:481-485`).
2. **Ordlistan för `visual-3d` har för breda närhetsmönster**
   (`src/lib/builder/follow-up-capability-vocabulary.ts:111-112`):
   - "bubbla/sfär/orb/cirkel" inom 120 tecken från "flyga/sväva/hovra/ovanför/**över**",
   - "**över**/ovanför/sväva…" inom 120 tecken från "…/**hamburgare/burger**".

   "Vi har grillat hamburgare i över 20 år" och "en cirkel med logotypen över bilden" ger
   därför en 3D-träff. Det är statiskt spårat, inte kört; B2-T1 lägger exemplen som regressionstest.
3. **Ordträffar räknas som explicita och hoppar över 3D-grinden.** Träffarna blir
   `keywordAddedIds` (`src/lib/gen/orchestrate/customer-intent.ts:142-145`, filtrerade i
   `resolve-base.ts:245-249`). De skickas sedan som `explicitCapabilities`
   (`resolve-base.ts:1031-1033`). I `capability-prompt-filter.ts` returnerar explicita
   capabilities `true` på **rad 85**, *före* grinden `explicitlyRequests3D` på **rad 94**.
   Grinden skrevs just för att stoppa 3D på stämningsord, men den nås aldrig för ordträffar eller
   för modelltolkningens `requested`.
4. **Själva grinden är också bred.** `explicitlyRequests3D` använder samma mönsterbank som
   inferensen (`src/lib/gen/capability-inference.ts:177-179`). Banken innehåller de nakna orden
   `mesh|orb|sphere|particle` (rad 128) och `tilt|perspect.*card|floating.*object` (rad 132).
   "Kort med tilt-effekt" eller "floating objects i hero" räknas alltså som en uttrycklig 3D-beställning.
5. **Reservvägen utan modelltolkning:** `needs3D` → `visual-3d` via bryggan
   (`src/lib/gen/capability-dossier-bridge.ts:9`). Dossiern `three-fiber-canvas` är
   `defaultForCapability` (`data/dossiers/soft/three-fiber-canvas/manifest.json:5,8`).
6. Varianten `futuristic-investment-landing` erbjuder `three-fiber-canvas` som valbar dossier
   (`config/scaffold-variants/landing-page/futuristic-investment-landing.json:8`). Det är ett
   erbjudande och inte en injektion; om UI:t förväljer den är inte verifierat.

Briefprompten är däremot strikt: `visual-3d` "ONLY when the user explicitly asks …"
(`src/lib/builder/site-brief-generation.ts:469`). Problemet sitter i ordlistorna och grindens
ordning, inte i briefen.

**Korrigeringar (B2-T1):**
- Ta bort närhetsmönstren på rad 111-112, eller kräv en 3D-token (`3d|webgl|three|glb`) i samma sats.
- Dela mönsterbanken. Inferensen får vara bred, men grinden `explicitlyRequests3D` ska bara
  använda smala stack-tokens. `NARROW_3D_STACK_PATTERN` finns redan på `capability-inference.ts:186-187`.
- Låt grinden gälla även ordträffar: en `visual-3d` som bara kommer från ordlistan måste passera
  `explicitlyRequests3D`. Ett uttryckligt val i UI (`pickedCapabilities`) eller en follow-up-3D
  med belägg får fortfarande gå förbi.
- Regressionsmatrisen i `src/lib/providers/own-engine/follow-up-clarification.test.ts` ska
  uppdateras (varning i `capability-inference.ts:121-122`).

### 2.2 Varför kommer Resend/e-post så ofta? (punkt 9)

1. **Sajtanalysen lägger nästan alltid till kontaktformulär.** `audit-handoff.ts:595-599` lägger
   till `contact-form` om den analyserade sajten har en kontaktsektion **eller** om texten nämner
   "kontakt", "contact", "formulär" eller "form". Nästan varje företagssajt uppfyller det.
2. **"form"/"formulär" ensamt tänder `needsForms`.** Mönstret på `capability-inference.ts:369`
   innehåller nakna `form` och `formulär`. Bryggan gör det till `contact-form`
   (`capability-dossier-bridge.ts:29`). Det sker i reservvägen utan modelltolkning
   (`resolve-base.ts:263-264`) och vid skapande (`create-chat-stream-post.ts:480`).
3. **Kontaktformulärets enda dossier är Resend.** `resend-contact-form` är `defaultForCapability`
   för `contact-form` (`data/dossiers/hard/resend-contact-form/manifest.json:6,10`). Varje
   kontaktformulär blir därmed "Resend".
4. **Designläget visar den som planerad integration.** `contact-form` mutas i design
   (`capability-prompt-filter.ts:68-84`) och visas som planerad, enligt regeln i env-flödet.
   Kunden ser då "Resend" även när hen bara skrev "kontakt".
5. Ordlistan för uppföljningar är däremot strikt (`follow-up-capability-vocabulary.ts:277-280`).
   Där finns inget att göra.

**Korrigeringar (B2-T1):**
- Sajtanalysen ska bara lägga till `contact-form` när den analyserade sajten faktiskt har ett
  formulär med fält. Ordet "kontakt" räcker inte.
- `needsForms` ska bara gå till `contact-form` vid kontakt- eller förfrågningsformulär
  (`kontaktformulär|förfrågan|offertförfrågan|contact form|skicka meddelande`). Ett generiskt
  "formulär" ger UI utan dossier.
- Default utan uttrycklig beställning är ett kontaktblock med `mailto:`/`tel:`. Ägaren
  `src/lib/gen/context/customer-form-replacement.ts` finns redan.
- Mät effekten med den befintliga loggraden `[orchestrate] capability_intent`
  (`resolve-base.ts:254-261`), som visar källa per capability.

### 2.3 Vad utlöser en brief, och expanderas svaga prompts? (punkt 10)

**Vad som utlöser briefen:**
- Vid **första bygget** körs serverns Deep Brief **alltid**, oavsett promptens längd.
  `shouldRunServerAutoBrief` (`src/lib/builder/server-auto-brief-policy.ts:21-45`) hoppar bara
  över när klienten redan skickat en brief, när källan är teknisk eller bevarad payload, vid
  follow-up-typer, eller när `SAJTMASKIN_DISABLE_SERVER_AUTO_BRIEF=1`. Anropet görs i
  `create-chat-stream-post.ts:489-510`, med en tidsgräns på 70 s (`server-auto-brief-policy.ts:8`).
- Vid **uppföljningar** körs en delta-brief bara när ordern inte redan är giltig JSON
  (`src/lib/api/engine/chats/chat-message-stream/delta-brief-phase.ts:228`; se även
  LLM-flödesgranskningen, punkt 2).
- **Modell:** `BRIEF_MODEL` från manifestet (`src/lib/gen/defaults.ts:50`). Kommentaren på
  rad 37 anger `openai/gpt-6.2-sol`.

**Stämmer det att bara långa prompts sammanfattas?** Delvis.
- Den **deterministiska** promptorkestreringen (`src/lib/builder/prompt-orchestration.ts:400-441`)
  låter prompts inom budget passera orörda (`within_budget`). Långa prompts fasas eller bevaras.
  Riktig sammanfattning (`summarizeMessage`) sker bara över hårdtaket (rad 443-457).
- **Korta prompts skrivs aldrig om eller fylls på.** Briefen gissar sajttyp och föreslår sidor
  och sektioner ("Infer the most likely site type…", `site-brief-generation.ts:460`), men utan
  regler för hur långt den får gå. Okända värden blir tomma strängar (rad 462).
- Prompt-assist i klienten är **uttryckligen förbjuden** att fylla på: "do not fill gaps with
  new requirements … Do not add pages, features …" (`src/lib/builder/prompt-assist-pre-send.ts:41,44`).
- Slutsats: korta prompts får en tunn brief och mycket gissning i kodmodellen. Det finns ingen
  synlig expansion.

**Plan för expansion (B2-T2):**
- **Var:** i den befintliga serverbriefen, inte i ett nytt LLM-steg. Det följer pipeline-regeln
  "stärk prompt/kontrakt först" och undviker överlapp med städagenten.
  - För en kort första beställning avgör briefmodellen om kunden lämnat innehållet öppet. Angivna delar och antal är bindande. Antaganden följer med de sektioner modellen lägger till.
- **Modell och kostnad:** samma `BRIEF_MODEL`, inget extra anrop. Uppskattningsvis 300–800 fler
  output-tokens, alltså under 0,02 USD per första bygge.
- **Inga påhittade fakta, säkrat i kod:**
  - Schemat får ett valfritt fält `expansion: { applied, assumptions: [{ area, text }] }`.
  - Expansionen får aldrig lägga till `requestedCapabilities`. En kodspärr och ett test säkrar det.
  - Förbjudet att hitta på: namn, adress, telefon, priser, öppettider, årtal, certifieringar,
    kundantal och omdömen. Saknade kundfakta utelämnas.
  - Befintlig `fabricated-testimonials` respekteras.
- **UI:** ett kort i chatten, "Så tolkade vi din korta beskrivning", med listan över antaganden.
  Kunden rättar i nästa meddelande. Inget blockerande steg.
- **Light-policyn ska klassas på kundens originaltext**, så att en expanderad brief inte flyttar
  ett litet bygge till normal (LLM-flödesgranskningen, punkt 5).

---

## 3. Aida → Alina

### 3.1 Läget i dag

| Del | Vad koden säger |
|---|---|
| "Aida" | Bara mappnamnet `public/video/aida/presenter-v2/**`. Används i `src/proxy.ts:369` (privat tillgångsgrind) och `:432` (matcher), `src/components/avatar/alina-stage.tsx:71`, `src/app/alina/page.tsx:5`, `src/app/admin/alina/page.tsx:9`, `infra/alina/Dockerfile:8`, `infra/alina/Dockerfile.dockerignore:11-16`, `config/backoffice/domain-map.json:16`, `knip.json:4-5`, `scripts/alina/{server,compose,render_idle_variants}.py` och tester (`src/proxy.test.ts:82`, `alina-keyer.test.ts`, `alina-scene.test.ts`). |
| Ordinarie sajtagent | Persona "Sajtagenten" (`src/lib/openclaw/persona.ts:2`). Används i `api/openclaw/chat/route.ts:90`, `api/did/chat/route.ts:54` och `api/openclaw/tips/route.ts:35`. Gateway-identitet: `infra/openclaw/config/agents/sajtagenten/agent/IDENTITY.md:1`. Agent-id: `sajtagenten`, `-balanced`, `-fast` (`src/lib/openclaw/model-routing.ts:30-46`). Hälsokontrollen kräver dem (`src/lib/openclaw/status.ts:37-41`). |
| Produktionsavatar | D-ID, aktiv när `NEXT_PUBLIC_AVATAR_ENABLED=1` och `NEXT_PUBLIC_AVATAR_AGENT_ID` och `NEXT_PUBLIC_AVATAR_CLIENT_KEY` är satta (`src/lib/openclaw/use-did-avatar.ts:46-59`). Antagande A1: det här är "Aida". |
| Alina | OpenClaw-agenten `alina-init` på **samma** gateway (`infra/openclaw/generate-config.mjs:190-193`, `docker-entrypoint.sh:53-58`, `Dockerfile:47`). Persona `ALINA_PERSONA` (`src/lib/openclaw/alina-scope.ts:3-4`). Används bara när `alinaVoice` är satt (`api/openclaw/chat/route.ts:250,317,577`) och i `/api/demo/alina/*`. |
| Alinas spärrar | Text i /rosa bara utanför produktion (`src/lib/openclaw/alina-rosa-availability.ts:4-6`). Avatar bara i `NODE_ENV=development` (`src/components/openclaw/OpenClawChat.tsx:227`), eller via en hostad talserver när `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN` är satta (`src/lib/avatar/alina-hosted.ts:4`, `alina-local.ts:19-20`). `alinaVoice` skickas bara på `/alina/chatt` eller i dev (`src/components/openclaw/useOpenClawChat.ts:416`). |
| Talservern | Egen tjänst på **RunPod**, inte Render (`infra/alina/README.md:13-17`). Den har en budgetbroms på 200 USD/mån. |

### 3.2 Beslut i planen

**Byt persona och visningsnamn, behåll agent-id.**
- De tre agent-id:na bär verktygspolicy, sessioner, routning och hälsokontroll. Om de byts måste
  gatewayen deployas om, sessionerna migreras och hälsan ändras.
- `alina-init` behålls för /rosa och demo.
- En full ommärkning av "Sajtagenten" i UI berör cirka 47 filer, vilket är över gränsen på 40
  filer för en bred rename. Därför införs ett centralt visningsnamn som används på de synliga
  ytorna (beslut J1).

### 3.3 Kod i PR (B3-T1)

1. `src/lib/openclaw/persona.ts`: `OPENCLAW_PERSONA` blir Alina ("Du är Alina, Sajtmaskins
   sajtagent …"). `ALINA_PERSONA` i `alina-scope.ts:3` härleds ur den, så att det finns en sanning.
   Persona-texten i `tips/route.ts:35` byts. D-ID-bryggan följer automatiskt.
2. `infra/openclaw/config/agents/sajtagenten/agent/IDENTITY.md:1` byts till Alina. Rollordet
   "sajtagent" behålls.
3. En konstant för visningsnamnet används i chattrubrik, teaser och avatarnamn:
   `OpenClawChatPanel.tsx`, `OpenClawChat.tsx`, `builder/chat/sajtagent/SajtagentAvatar.tsx`,
   `SajtagentRow.tsx` och `builder/shell/BuilderHeader.tsx`. Högst cirka 10 filer.
4. `git mv public/video/aida public/video/alina` och uppdatera alla referenser i tabellen ovan.
   Proxyns privata grind ska testas.
5. Alinas avatar i produktion: ta bort spärren som bara tillåter dev (`OpenClawChat.tsx:227`) och
   låt `/api/alina/config` avgöra. Den svarar `enabled` bara när talservern är konfigurerad.
   Ingen ny flagga.
6. Dokumentation: `infra/openclaw/DEPLOY_INFO.txt` och `docs/runbooks/openclaw-gateway.md`.

### 3.4 Manuella steg för Jakob

| Var | Exakt steg |
|---|---|
| **Render: `openclaw-sajtagenten`** (`infra/openclaw/render.yaml:14`) | Inga env-ändringar. Tjänsten auto-deployar när `master` får en commit under `infra/openclaw/**` (`render.yaml:25-34`), alltså efter `npm run promote`. Sker det inte: **Manual Deploy → Deploy latest commit**. En vanlig *Restart* räcker inte, eftersom `IDENTITY.md` kopieras från imagens seed vid varje start (`docker-entrypoint.sh:36-41`). Samma deploy tar med borttagningen av registrets MCP i `generate-config.mjs` från #1901, om den inte redan är deployad. Kontrollera Events → Live, `GET /api/openclaw/health` → `readiness=ready`, och fråga "vad heter du?" i buildern. |
| Vercel | Ska D-ID ("Aida") bort: sätt `NEXT_PUBLIC_AVATAR_ENABLED` till annat än `1` (eller ta bort den) i Production och Preview och **redeploya**, eftersom variabeln läses vid bygget. Nycklarna kan tas bort senare. |
| D-ID Studio | Stäng av eller ta bort den agenten (A1). |
| Alinas avatar i produktion (valfritt, J2) | En RunPod CPU-pod enligt `infra/alina/README.md:13-17` med `RUNPOD_API_KEY`, `ELEVENLABS_API_KEY`, `ALINA_BRIDGE_TOKEN` och gärna `ALINA_MONTHLY_STOP_USD`. I Vercel sätts `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN` (`config/env-policy.json:874-880`). Bygg om talserverns image efter mappbytet (`infra/alina/Dockerfile:8`). |

Personan gäller direkt efter Vercel-deployen, eftersom appen skickar systemprompten varje tur
(`route.ts:90`). Render-deployen behövs för att gatewayens egen identitet inte ska säga emot
("Sajtagenten" mot "Alina").

---

## 4. Fly warm image (punkt 5, SM-080)

**SM-080** är beslutet om en Fly Machine per projekt med ett förinstallerat lager i imagen
(`preview-host/guest/Dockerfile:1-5`). Det är live i maskinläge sedan 2026-10-22.

**Så fungerar det i dag:**
1. **Bygget av imagen:** baslinjens `package.json` installeras till
   `/opt/sajtmaskin-warm/project` och npm-cachen fylls (`Dockerfile:29-34`).
2. **Start av ett projekt** (`preview-host/src/runtime/machine-runtime.js:178-216`):
   - `skip` om fingeravtrycket är oförändrat och `node_modules` finns.
   - Annars `warm-seed`: kopiera baslagrets `node_modules`, men **bara** om fingeravtrycket är
     identiskt (`guest/agent.js:259-294`).
   - Annars `cold-install` med `npm install --prefer-offline` mot imagens cache
     (`machine-runtime.js:79-86`, `package-install.js:251`).
3. **Fingeravtrycket** är sha256 av policy + exakt `package.json` + låsfiler
   (`package-install.js:888,908`). Ett enda extra paket ger **full** installation.
4. Gästen förstörs efter 25 min inaktivitet, så nästa besök seedar om (`guest/README.md:91-97`).
5. `SAJTMASKIN_PREVIEW_PREWARM` är på i alla Vercel-miljöer sedan 2026-08-01
   (`config/env-policy.json:502-505`). Basinstallationen överlappar då kodgenereringen vid
   första bygget.

**Uppskattad vinst** (A3: inga mätvärden finns i repot; mät `installType` och `durationMs` i
hostens `/status.installMetrics`, se `docs/runbooks/live-verifiering.md:38`):

| Fall | I dag (uppskattning) | Efter B5-T2 (uppskattning) |
|---|---|---|
| Ren baslinje (träff) | 5–20 s kopiering av cirka 400 MB `node_modules` | 1–4 s med hårdlänkar, om samma filsystem, annars oförändrat |
| Baslinje + 1–3 dossierpaket (3D, karta, logo) | 30–90 s kall installation med cache | 8–25 s (seed av baslagret + installation av bara deltat från cachen) |
| Paket som saknas i cachen | 60–180 s mot registryt | Samma som raden ovan, om paketet finns i den nya cachelistan |

Sammantaget ger det 20–60 s per start för projekt med funktionspaket och några sekunder för rena
baslinjeprojekt. Vid första bygget döljer prewarm en del av vinsten. Vid återbesök efter
25 min syns hela.

**Plan (B5-T2) och manuella steg:** se uppgiften. Gästimagen **måste** byggas om efter #1901
oavsett om B5 görs, annars träffar inget projekt det förinstallerade lagret (02-genomförandet,
"Att göra vid driftsättning").

---

## 5. Princip: capability/dossier, block eller paket (punkt 4)

| Form | När | Exempel |
|---|---|---|
| **Capability + dossier** | Minst ett av följande: (a) tillstånd, persistens eller sidoeffekt (nät, lagring, server-route, env); (b) ett paket utanför baslinjen vars API modellen ofta gör fel på och som behöver ett säkerhetsomslag; (c) tvärgående koppling (provider i layout, samtyckesgrind, skriptladdning); (d) funktionen ska kunna läggas till, tas bort och verifieras som en enhet. Den är `hard` vid extern leverantör eller hemlighet, annars `soft`. Bara på uttrycklig beställning. | 3D, karta, betalning, **cookie-samtycke**, **animerad logotyp** |
| **Block** (register, `propose_components`, rankaren) | Ren presentation: markup + Tailwind + baslinjens primitiver. Den byggs om med sajtens stil och har inget kontrakt utöver att den renderar. Får gärna ha många varianter. | tidslinje, öppettider, tjänster, recensioner, logotyprad, kampanjbanner, prislista, "boka samtal" (länkar till `booking` om den beställts) |
| **Bara paket** (pin i `KNOWN_PACKAGES`) | Små verktyg som modellen använder rätt utan kontrakt, eller paket som bara finns inuti en dossier. | `date-fns`, `clsx`, `lenis` (bara i scroll-story), `@number-flow/react` |

**Tillämpat:**
- **Cookie-banner blir en soft dossier `cookie-consent`.** Den har persistens och ska grinda
  `analytics` och `visitor-counter`, alltså krav (a) och (c). Utseendet hämtas från
  register-blocken: `@shadcnblocks` har 19 cookie-banner-poster, och sektionstermen läggs till i B1-T3.
- **Animerad logotyp blir dossierer** (punkt 8, B5-T1).
- **Bara block:** tidslinje, öppettider, recensioner, logotyper, kampanj, nyhetslista. Sektionstermer läggs till i B1-T3.
- **Parallax** förblir fritt skriven kod utan dossier. Det beslutades 2026-07-22
  (`capability-dossier-bridge.ts:15-18`), och resten om parallax från 02 stängs med den motiveringen.
- **SVG-kartor (`@shadcnmaps`)** passar som nyckelfritt syskon till `map-display` (nästa runda, §7).

---

## 6. Paket (punkt 6)

Alla siffror är ungefärliga (A4). Storleken är minifierad + gzip för klientbundlen.

| Paket | Licens | Storlek | Läge i dag | Rekommendation |
|---|---|---|---|---|
| `three` + `@react-three/fiber` + `@react-three/drei` | MIT | three ca 150–170 kB, fiber ca 40 kB, drei efter import | Finns som dossier `three-fiber-canvas`. Pinnade 0.185.1, 9.8.2 och 10.7.9 (`src/lib/gen/autofix/dep-completer.ts:256-259`). Tas bort om koden inte importerar dem (`src/lib/gen/export/project-scaffold.ts:518-539`). | **Behåll**, men laga urvalet (B2-T1). Lägg i Fly-cachen (B5-T2). |
| `motion` / `framer-motion` | MIT | ca 35–50 kB | `framer-motion` 12.38.0 i baslinjen, dossier `motion-reveal` | Behåll. Ingen migrering nu. |
| `embla-carousel-react` | MIT | ca 7 kB | Baslinjen + dossier | Klar. |
| `maplibre-gl` | BSD-3-Clause | ca 220–250 kB + css | Dossier `maplibre-map` | Behåll. Lägg i Fly-cachen. SVG-karta som lätt alternativ senare. |
| `@lottiefiles/dotlottie-react` | MIT | liten JS + WASM-runtime (några hundra kB, laddas lazy) | Finns inte | **Lägg till** i `animated-logo-lottie` (B5-T1). Hellre den än `lottie-react`. |
| `lottie-react` (lottie-web) | MIT | ca 60–80 kB | Pinnad (`dep-completer.ts:261`), ingen dossier | Reserv om `.json`-Lottie utan dotLottie krävs. |
| `@rive-app/react-canvas` | MIT (runtime) | WASM ca 150–200 kB | Finns inte | **Lägg till** i `animated-logo-rive` (B5-T1), bara på `.riv` eller uttrycklig beställning av Rive. |
| `gsap` | Webflows egen licens utan avgift (inte OSI). Jag tror villkoren begränsar användning i verktyg som konkurrerar med Webflow; det är inte verifierat. | ca 25 kB core | Pinnad (`dep-completer.ts:260`), ingen dossier | **Avstå** tills licensen är kontrollerad (J4). `motion` täcker behovet. |
| `lenis` | MIT | ca 4 kB | Finns inte | Senare, bara inuti `scroll-story-orchestrator`. |
| `@number-flow/react` | MIT | ca 5 kB | Finns inte | Bara paket, för stats-block. Senare. |
| `ogl` | Licensen ska verifieras | ca 10–30 kB | Finns inte | Senare. Shader-bakgrunder (används av react-bits). |
| `@splinetool/react-spline` | Oklar | stor runtime | Finns inte | Avstå. |

**Väg in i paketunderlaget:**
1. Lägg en pin i `KNOWN_PACKAGES` (`dep-completer.ts`).
2. Lägg paketet i dossierns `manifest.json` → `dependencies`.
3. Kör `npm run dossiers:check-dependencies:registry` (kräver nät).
4. Lägg paketet i Fly-cachelistan (B5-T2).

Ingenting nytt går in i baslinjen. Enligt paketpolicyn (`docs/dependency-policy.md`) hör
funktionspaket till en dossier.

---

## 7. shadcn-gapanalysens topp 8: rangordning

| # | Förslag | Beslut | Var | Motivering |
|---|---|---|---|---|
| P0-5 | CLI-pin 4.13.1 → 4.23.1 | **Gör** | B1-T3 | Två rader (`src/lib/shadcn/registry-descriptors.ts:26`, `scripts/cursor/shadcn-mcp.cjs:51`) plus ett smoke-test. |
| P0-1 | Fler sektionstyper i rankern | **Gör** | B1-T3 | Billigt. Ger cookie-banner, tidslinje, öppettider med mera. |
| P1-4 | Index för `@tailark-oss` | **Gör (extra)** | B1-T3 | Gratis, och bara en descriptor att ändra. |
| P1-6 | Presets och stilar som "looks" | **Gör (lyft upp)** | B4-T1 | Jakobs punkt 11. |
| P0-2 | `@klarhimmel` | **Gör, bara i preview** | B4-T2 | Licensen är obekräftad men OK i Jakobs preview. Spärras från produktion tills licensen är kontrollerad. |
| P0-3 | `@weinc` | **Gör** | B4-T2 | MIT enligt beskrivningen. Ger bageri- och kafémenyer. |
| P0-4 | Recharts v3 | **Skjut upp** | Nästa runda | Paketpolicyn kräver egen PR. Gästimagen ska byggas om efter B5 och då är en bytesrunda nog. Inga kundfel är rapporterade. |
| P1-1 | `.md` från docs som kontext | **Skjut upp** | Nästa runda | Kräver nät och cache i körning, och fler tokens per bygge. Överlappar städagentens arbete med kontext. |
| P1-2 | Magic UI som animationsdossier | **Skjut upp** | Nästa runda | `animated-logo` och `motion-reveal` täcker det viktigaste nu. Commons Clause-register (`@animate-ui`, `@react-bits`) är OK i preview men spelar roll vid vidareförsäljning. Använd dem inte i produktion utan juristkoll (J5). |
| P1-3 | `@shadcnmaps` | **Skjut upp** | Nästa runda | Syskon till `map-display` enligt principen i §5. |

---

## 8. Batchar

Gemensamt för varje uppgift: kör `npm run verify:pr -- --plan`, `npm run typecheck` och riktade
tester. Följ `.agents/skills/pr-workflow/SKILL.md`. Regex mot svensk text ska använda `uWordRegex`
och `node scripts/dev/check-unicode-regex.mjs`. Ändras docs-ägare: kör `npm run docs:generate`
och `npm run docs:check`.

### B1: Hygien, URL och shadcn-pin (låg risk, cirka 19 USD)

#### B1-T1: Bugmatrisens fynd 3–8 och skydd för byggda integrationer
- **Mål:** stäng de kvarvarande fynden från #1901 och resten "skydd för byggda integrationer".
- **Scope och filer:**
  - **Fynd 3:** skicka `builtSdkModules` genom `src/lib/gen/verify/repair-loop.ts:634,990,1140`
    och `src/lib/gen/stream/finalize-version/verifier-phase.ts:469`. Det sista anropet var inte
    med i bugmatrisen. Använd samma källa som finalize (`fast-path.ts:451`, `partial-file.ts:134`).
  - **Fynd 4:** `scripts/docs/contract-docs-core.mjs:684`: `mock` blir `demoDescription`.
    Kör `npm run docs:generate`.
  - **Fynd 5:** göm `<noscript>` i `src/app/registry-preview/[name]/registry-preview.module.css`,
    eller ge sidan en egen rotlayout. Gäller `src/components/registry/BlockPreview.tsx`.
  - **Fynd 6:** ta bort släppgrenen i
    `src/components/builder/preview-panel/composer/usePreviewPanelComposerActions.ts` (cirka
    rad 118–156) och texten i `PreviewPanelComposer.tsx:68`. Kontrollera först med `git log`
    om städagenten redan gjort det.
  - **Fynd 7:** ta bort `autoprefixer` på `src/lib/gen/validation/project-sanity.ts:67`.
  - **Fynd 8:** gamla begrepp i `config/backoffice/domain-map.json:213`,
    `docs/contracts/env-flow.md:96-109,140-151`, `docs/contracts/dossier-system.md:24`,
    `f2-and-f3.md:35` och `src/lib/logging/dev-log.ts:356` (visa `fidelity3` som `integrations`).
- **Acceptans:**
  - Ett test visar att reparationsloopen och verifieraren behåller `@clerk/nextjs` och `stripe`
    i en designändring av en integrationsversion.
  - `policies.generated.md` visar Ja/Nej för demobeskrivningen.
  - `BlockPreview` renderad med rotlayouten visar inget noscript-band.
  - Strängen "Dra ett block" finns inte kvar.
  - `rg "dossier\.mock|previewPolicy: fidelity3"` ger 0 träffar i docs och config.
- **Tester:** `npx vitest run src/lib/gen/verify src/lib/gen/stream/finalize-version
  src/components/registry src/components/builder/preview-panel/composer`, `npm run docs:check`
  och `npm run workflow:contract`.
- **Risker:** verifieringskedjan är känslig, men ändringen bara skickar ett befintligt fält vidare.
- **Kostnad:** 9 USD.

#### B1-T2: URL utan schema i buildern (punkt 12)
- **Mål:** `aftonbladet.se` och `www.aftonbladet.se` ska fungera överallt. Ägaren
  `normalizeWebsiteInputUrl` finns redan i `src/lib/website-input-url.ts:2-23`.
- **Vägar som nekar eller dubblerar i dag:**
  - `src/lib/openclaw/source-page.ts:1`: `WEB_ADDRESS_SPAN` kräver `https?://` eller `www.`,
    så "läs aftonbladet.se" känns inte igen. Rad 37 lägger bara till schema för `www.`.
  - `src/components/openclaw/SourcePagePanel.tsx:168`: `type="url"`, och skickar rått (rad 88-91).
  - `src/app/api/openclaw/source-page/route.ts:26`: `URL.parse` nekar båda formerna.
  - `src/app/api/analyze-website/route.ts:134-146`: `new URL(url)` nekar.
  - `src/app/api/wizard/quick-scrape/route.ts:39-42`: schemat nekar ("Invalid URL").
  - Egna kopior av normaliseringen: `src/components/layout/site-audit-section.tsx:118-121` och
    `src/components/analys/analys-tool.tsx:40`.
  - Kontrollera också `type="url"` i `landing-hero.tsx:184`, `step-about.tsx:116` och
    `step-research.tsx:158`. Webbläsarens egen validering nekar adresser utan schema.
- **Scope:**
  - Klienten använder `type="text" inputMode="url"` och ägaren.
  - Servern normaliserar med ägaren **före** SSRF-kontrollen (`validateSsrfTarget`).
  - Chattmönstret känner igen nakna domäner bara efter läsverb (rad 30) och med en
    toppdomän av bokstäver. "t.ex." ska inte matcha.
- **Acceptans:**
  - `aftonbladet.se`, `www.aftonbladet.se`, `AFTONBLADET.SE/nyheter` och `https://aftonbladet.se`
    normaliseras till `https://…`.
  - `ftp:`, `javascript:` och `user:pw@` nekas.
  - SSRF nekar fortfarande `localhost` och `10.0.0.1`.
  - "läs aftonbladet.se" ger en URL. Prosa som "vi heter sajtmaskin.se" utan läsverb ger ingen.
- **Tester:** `npx vitest run src/lib/website-input-url src/lib/openclaw/source-page
  src/app/api/openclaw/source-page src/app/api/analyze-website src/app/api/wizard/quick-scrape`.
- **Risker:** falska URL-träffar i chatten. Det hanteras med kravet på läsverb.
- **Kostnad:** 4 USD.

#### B1-T3: shadcn CLI-pin, sektionstermer och Tailark-index (P0-5, P0-1, P1-4)
- **Mål:** rätt `add`-kommando och träffar för vanliga småföretagssektioner.
- **Filer:** `src/lib/shadcn/registry-descriptors.ts:26`, `scripts/cursor/shadcn-mcp.cjs:51`,
  `src/lib/gen/data/shadcn-composition-recipes.ts` (`SECTION_TERMS`),
  `src/lib/gen/data/shadcn-ui-recipes.ts` (rankaren) och `config/community-registries.json`
  (`@tailark-oss` → `index: https://oss.tailark.com/r/radix/registry.json`). Fixturer och tester
  ligger bredvid.
- **Termer, svenska och engelska:** tidslinje/process, hitta hit/karta/öppettider, nyhetsbrev,
  blogg/nyheter, kampanj/banner, cookie-banner, tjänster, recensioner, logotyper, produkt/shop/varukorg,
  före/efter och boka samtal.
- **Acceptans:**
  - Rankern returnerar poster med respektive sektionsgrupp för "tidslinje", "cookie-banner",
    "öppettider", "tjänster" och "recensioner" på den committade seeden.
  - `add`-kommandot innehåller `shadcn@4.23.1`.
  - Testet som låser `components.json` mot descriptorerna är grönt.
- **Tester:** `npx vitest run src/lib/shadcn src/lib/gen/data`. Med nät: `npx shadcn@4.23.1
  add --dry-run` mot varje register.
- **Risker:** Tailark-indexet kräver nät för att verifieras. Utan nät hoppas P1-4 över och det
  noteras i PR:en.
- **Kostnad:** 6 USD.

### B2: Urval och prompt-expansion (medelrisk, högt värde, cirka 20 USD)

#### B2-T1: Stramare urval av 3D och kontaktformulär (punkt 9)
- **Läge 2026-12-07:** kontaktformulärsdelen (§2.2) är till större delen byggd i
  [helhetsgranskningens H05](../2026-12-06-helhetsgranskning/aktiviteter/H05-kontaktformular-spamskydd-resendvag.md)
  (#1952, i produktion sedan #1995): bara kontakt-, offert- och förfrågningsformulär
  (`needsContactForm`) väljer Resend i reservvägen, och sajtanalysen kräver formulärord som hela ord.
  **Återstår:** 3D-delen (§2.1) med regressionsfallen nedan, en strukturerad formulärsignal i
  sajtanalysen och mätningen via `capability_intent`.
- **Mål:** korrigeringarna i §2.1 och §2.2.
- **Filer:**
  - `src/lib/builder/follow-up-capability-vocabulary.ts:111-112`
  - `src/lib/gen/capability-inference.ts:124-134,177-179,369`
  - `src/lib/gen/orchestrate/capability-prompt-filter.ts:85-96` (3D-grinden gäller ordträffar)
  - `src/lib/gen/orchestrate/resolve-base.ts:245-249,1031-1033` (skilj UI-val från ordträffar)
  - `src/lib/gen/capability-dossier-bridge.ts:29`
  - `src/lib/builder/audit-handoff.ts:595-600`
- **Acceptans (regressionsfall):**
  - "Vi har grillat hamburgare i över 20 år" ger ingen `visual-3d`.
  - "Kort med tilt-effekt" ger ingen `visual-3d`.
  - "En 3D-modell av vår produkt" ger `visual-3d`.
  - "Lägg till en svävande 3D-orb" ger `visual-3d`.
  - "Kontakt: telefon och adress" ger ingen `contact-form`.
  - "Kontaktformulär som mejlar oss" ger `contact-form`.
  - Sajtanalys med kontaktsektion utan formulär ger ingen `contact-form`.
  - Befintliga matriser är gröna.
- **Tester:** `npx vitest run src/lib/providers/own-engine/follow-up-clarification.test.ts
  src/lib/gen/capability-inference src/lib/builder/follow-up-capability src/lib/builder/audit-handoff
  src/lib/gen/orchestrate`, `npm run dossiers:validate-all` och
  `node scripts/dev/check-unicode-regex.mjs`.
- **Risker:** de tre ordlistorna överlappar (se §11). Ändra bara mönster här och slå inte ihop
  ägare. En verklig beställning kan falla bort, vilket regressionsfallen täcker.
- **Kostnad:** 8 USD.

#### B2-T2: Prompt-expansion för svaga prompts (punkt 10)
- **Läge 2026-12-06:** längdgränsen (`prompt-strength.ts`), modellens bedömning av omfattningen och fältet
  `expansion` i serverbriefen, cachenyckeln samt antagandena i byggloggen och i kodgeneratorns
  sektionsplan är byggda. Capabilities från briefen filtreras redan mot kundordern i
  `resolve-base.ts`, så ingen ny spärr behövdes (#1938).
- **Läge 2026-12-07:** kortet «Så tolkade vi din korta beskrivning» visas för alla kunder när en
  brief kördes, och briefen får inte hitta på kontaktuppgifter eller priser
  ([helhetsgranskningens H09](../2026-12-06-helhetsgranskning/aktiviteter/H09-brief-antaganden-och-pahittsparr.md),
  #1953). Båda är i produktion sedan #1995. **Återstår:** raden «Saknas: …» i kortet,
  light-policyn på originaltexten och evalkörningen nedan (J6, ägarens budget).
- **Mål:** planen i §2.3.
- **Filer:**
  - Ny ren funktion `src/lib/builder/prompt-strength.ts` med test.
  - `src/lib/builder/site-brief-generation.ts`: expansionsblocket i användarprompten och fältet
    `expansion` (valfritt) i `siteBriefSchema` (rad 176-247).
  - `src/lib/api/engine/chats/create-chat-stream-post.ts:489-510`: skicka styrkan.
  - Kodspärren som stoppar `requestedCapabilities` från expansionen.
  - UI-kortet bredvid befintlig visning av briefen (`deep-brief-visibility.ts`).
  - Light-policyn klassas på originaltexten (`policy-inference.ts`).
- **Acceptans:**
  - Briefmodellen bedömer omfattningen i en kort första order. En uttryckligt begränsad order behåller sitt innehåll.
  - Schemat accepterar och utelämnar `expansion`. Sparade briefar läses som förut.
  - En expansion med påhittade capabilities rensas (test).
  - Kortet visar antagandena.
  - Med Jakobs godkända budget (J6) kör `npm run eval` på "frisör i Malmö", "bageri" och
    "snickare". Kontrollera att varje sida har minst 4 sektioner och att telefon, adress och
    priser inte är påhittade.
- **Tester:** `npx vitest run src/lib/builder/prompt-strength src/lib/builder/site-brief-generation
  src/lib/builder/server-auto-brief-policy src/lib/api/engine/chats`.
- **Risker:** längre brieftid (taket är 70 s), och påhittat innehåll om spärren läcker.
  Prompt-assist i klienten ändras **inte**.
- **Kostnad:** 12 USD.

### B3: Alina och skimmer i buildern (medelrisk, cirka 14 USD)

#### B3-T1: Alina som ordinarie sajtagent (punkt 3)
- **Mål, scope och filer:** §3.3 punkt 1–6. Cirka 25 filer, under gränsen på 40.
  Agent-id, routning och hälsokontroll ändras inte.
- **Acceptans:**
  - Systemprompten i `api/openclaw/chat/route.ts` innehåller "Alina" även utan `alinaVoice`.
  - `rg -i aida src infra config scripts knip.json` ger 0 träffar.
  - Proxyns privata grind fungerar för `/video/alina/presenter-v2/*` (test).
  - Avataren väljer Alina när `/api/alina/config` svarar `enabled`, annars D-ID.
  - `openclaw-entrypoint-config.test.ts` är grön.
- **Tester:** `npx vitest run src/lib/openclaw src/app/api/openclaw src/app/api/did
  src/components/openclaw src/proxy.test.ts src/lib/avatar tests/openclaw-entrypoint-config.test.ts`
  och `npm run backoffice:test` (`scripts/alina/*.py`).
- **Risker:** proxyns privata tillgångsgrind, och att Alinas avatar i produktion kostar på
  RunPod och ElevenLabs. Talserverns budgetbroms finns.
- **Manuellt:** §3.4 (Render, Vercel, D-ID och valfritt RunPod).
- **Kostnad:** 8 USD.

#### B3-T2: Skimmer och subtila animationer över förhandsvisningen (punkt 7)
- **Mål:** samma känsla som i /demo, över builderns iframe.
- **Källor:** `src/app/demo/_components/canvas.tsx:285-321` (svep per version, scanlinje vid
  första bygget, statuspiller med skimmertext) och `src/app/demo/demo.css:140-162,193-259,282-299`
  (`lab-scan`, `lab-editing-sheen`, `lab-shimmer-text`, `lab-version-sweep` och
  reduced-motion). /demo renderar en DOM-mock, ingen iframe, så effekterna läggs som ett
  lager **ovanpå**.
- **Builder i dag:** `src/components/builder/preview-panel/runtime/PreviewPanelFrame.tsx`.
  Iframen finns på rad 301. Overlayen är fördröjd (rad 126) och är en spinner med "Laddar…"
  (rad 235-252). `isGenerating` finns i `PreviewPanel.tsx:103,1081`. `globals.css:298-315`
  har redan `animate-shimmer`.
- **Scope:**
  - Ny `runtime/PreviewGenerationOverlay.tsx` med `pointer-events-none`.
  - Scanlinje vid första bygget.
  - Piller med skimmertext ("Bygger v{n} · steg") vid uppföljning. Stegtexten hämtas från
    befintlig byggstatus.
  - Ljussvep nycklat på versions-id när en ny version visas.
  - Ingen animation vid `prefers-reduced-motion`.
  - Klasserna läggs i `globals.css` som delade nyttoklasser. demo.css kan peka dit senare (§11).
- **Acceptans:**
  - RTL-test: overlayen visas vid `isGenerating`, svepet byter nyckel per version och inget
    animeras med reduced motion.
  - Klick i inspektionsläget når iframen.
  - `VersionMismatchOverlay` (z-30) och fel-overlayen ligger kvar ovanpå.
- **Tester:** `npx vitest run src/components/builder/preview-panel`.
- **Risker:** flimmer vid snabba byten (behåll fördröjningen) och störning av z-ordningen.
- **Kostnad:** 6 USD.

### B4: Utseende och register (medelrisk, cirka 16 USD)

#### B4-T1: shadcn-stilar, presets och typsnitt som valbara "looks" (punkt 11, P1-6)
- **Läget i dag:**
  - 13 nyanser plus `custom` och `off` (`src/lib/builder/theme-presets.ts:22-39,47,120-137`).
    De äger **bara färg**; radie hör uttryckligen inte dit (rad 16-19).
  - 41 varianter i `config/scaffold-variants/<scaffold>/*.json` (läses av
    `src/lib/gen/scaffold-variants/registry.ts:14`). De bär `fontPairings`, `colorMode` och
    `themeTokens` inklusive `radius` (`scaffold-variants/types.ts:5-27,50-90`).
  - Stilen är fast `radix-vega` (`components.json`).
- **Mål:** en ny axel, **Stil**, med de 8 shadcn-stilarna (Vega, Nova, Maia, Lyra, Mira, Luma,
  Sera och Rhea), cirka 10 namngivna presets och typsnittspar, valbara i "Sidans utseende".
  - Stilen översätts till **tokens**: radie, täthet, kant- och skuggvikt, typskala och basfärg
    (neutral, stone, zinc, slate, gray, mauve, olive, mist eller taupe). Komponentkällan byts inte.
  - Färg stannar i `theme-presets.ts`.
- **Filer:**
  - Ny `config/design-looks.json`, genererad en gång av Fable med `shadcn preset decode` och
    registryt med nät. Committas med källa och datum.
  - Ny ägare `src/lib/builder/design-looks.ts` med validering och test.
  - `src/components/builder/preview-panel/composer/PreviewPanelInitControls.tsx`.
  - Meta: `parse-chat-request-meta.ts`, `src/lib/gen/request-metadata.ts:358` (samma mönster) och
    `src/lib/builder/brief-build-choices.ts:51,94`.
  - Promptsektionen i `src/lib/gen/system-prompt/sections/brief-visual-media.ts` och
    `build-dynamic-context.ts`.
  - Varianterna får valfritt `lookId` som standard: `scaffold-variants/types.ts`, `registry.ts`
    och `variant-integrity.test.ts`.
  - `src/lib/gen/autofix/rules/font-import-fixer.ts` ska känna till de nya familjerna.
- **Acceptans:**
  - Valet "Sera + stone + Playfair/Inter" ger tokens för radie och typsnitt i den genererade
    `globals.css` (snapshot).
  - "Auto" ger samma prompt som i dag (golden test).
  - En variant utan `lookId` beter sig som förut.
  - `npm run scaffolds:validate` är grön.
- **Tester:** `npx vitest run src/lib/builder/design-looks src/lib/builder/theme-presets
  src/lib/gen/scaffold-variants src/lib/gen/system-prompt src/components/builder/preview-panel/composer`.
- **Risker:** större prompt, och krock mellan variantens radie och vald stil (explicit val vinner).
  Typsnittslicenser är OK för Google Fonts.
- **Kostnad:** 10 USD.

#### B4-T2: `@klarhimmel` och `@weinc` som register (P0-2, P0-3)
- **Filer:** `config/community-registries.json`, `components.json` (synkas, låses av test),
  `src/lib/shadcn/registry-descriptors.ts` och fixturindex.
- **Scope:**
  - `maxPerGeneration` 2 per register.
  - Ranking på `description` för `@weinc`, eftersom namnen är långa och poetiska.
  - Märk `base: radix|base` per register (P1-7).
  - `@klarhimmel` spärras till preview tills licensen är kontrollerad. Finns ingen miljöspärr
    i descriptorn ännu läggs en till, minimalt.
- **Acceptans:**
  - "bageri meny" rankar ett `@weinc`-block.
  - "boka tid frisör" rankar ett `@klarhimmel`-block.
  - Med nät fungerar `add --dry-run` för ett block per register.
  - Produktionsmiljön exponerar inte `@klarhimmel`.
- **Tester:** `npx vitest run src/lib/shadcn src/lib/gen/data`.
- **Risker:** kräver nät för index och smoke-test. Utan nät: stoppa och rapportera.
- **Kostnad:** 6 USD.

### B5: Nya capabilities, paket och Fly-delta (medelrisk, cirka 16 USD)

#### B5-T1: Princip, `cookie-consent` och animerad logotyp (punkt 4, 6, 8)
- **Mål:** principen i §5, nedskriven hos ägaren, och tre till fyra nya soft dossierer.
- **Filer och scope:**
  - Ett kort avsnitt i `docs/contracts/dossier-system.md` (ägare).
  - `data/dossiers/soft/cookie-consent/`: manifest, instruktioner,
    `components/cookie-consent.tsx` och `lib/consent.ts`. Persistens, och kroken
    `useConsent("analytics")`. Instruktionerna för `vercel-analytics` och `visitor-counter` laddar
    först efter samtycke. Inga paket.
  - `animated-logo` med syskon per leverantör, en capability:
    - `animated-logo-svg` (standard): stroke-ritning och fade med baslinjens `framer-motion`,
      inga paket.
    - `animated-logo-lottie`: `@lottiefiles/dotlottie-react`, när kunden ger en `.lottie`/`.json`
      eller skriver "lottie".
    - `animated-logo-rive`: `@rive-app/react-canvas`, vid `.riv` eller "rive".
  - Ordlistan i `follow-up-capability-vocabulary.ts`: "animerad logga/logotyp", "lottie", "rive",
    "cookie-banner", "samtyckesruta".
  - Pins i `src/lib/gen/autofix/dep-completer.ts`.
  - Kör `npm run dossiers:capability-map:check` efter generering.
- **Acceptans:**
  - "Animerad logga" ger `animated-logo-svg` och inga nya paket.
  - "Lottie-animation av vår logga" ger syskonet för lottie.
  - "Cookie-banner" ger `cookie-consent`.
  - Allt är bara på uttrycklig beställning, med test.
  - Manifesten validerar.
- **Tester:** `npm run dossiers:validate-all`, `npm run dossiers:capability-map:check`,
  `npx vitest run src/lib/gen/dossiers src/lib/builder/follow-up-capability` och, med nät,
  `npm run dossiers:check-dependencies:registry`.
- **Risker:** WASM-runtimes i förhandsvisningens CSP (Rive, dotLottie). Testa i preview innan
  merge, och be Jakob prova om nät saknas.
- **Kostnad:** 9 USD.

#### B5-T2: Fly: delta-installation, paketcache och mätning (punkt 5)
- **Mål:** vinsten i §4.
- **Filer och scope:**
  - `preview-host/guest/agent.js:259-294`: ett nytt seed-läge, `base`. Kopiera baslagret när varje
    baslinjepaket i projektet har exakt samma version. Använd hårdlänkar om `/opt` och
    `/workspace` ligger på samma filsystem, annars kopiering.
  - `preview-host/src/runtime/machine-runtime.js:202-216`: efter seedet körs vanlig
    `npm install --prefer-offline` för deltat. Befintlig efterkontroll med `npm ls` behålls.
  - Ny `installType` `base-seed` i `package-install.js:898`, som syns i `/status`.
  - `preview-host/guest/Dockerfile:29-34`: `npm cache add` för dossierpaket från en genererad
    lista, `preview-host/guest/warm/cache-packages.json`, ur dossiermanifesten och
    `KNOWN_PACKAGES`. `preview-warm:write` och `preview-warm:check` utökas.
  - Resten från 02: `preview-warm:check` i `preview-host:verify`.
- **Acceptans:**
  - Gästagentens test visar `base-seed` för baslinje + `three`, `warm-seed` för exakt baslinje
    och `cold-install` vid en avvikande baslinjeversion.
  - `preview-warm:check` fångar en drift i cachelistan.
- **Tester:** `npm --prefix preview-host run test:guest-agent`, `npm --prefix preview-host run
  test:isolation` och `npm run preview-warm:check`.
- **Risker:**
  - Ett delvis seedat `node_modules` kan ge fel peer-upplösning; efterkontrollen fångar det.
  - Hårdlänkar mellan volymer fungerar inte; reserven är kopiering.
  - Imagen växer med cachen (uppskattat 150–300 MB).
- **Manuellt (Jakob), efter merge:** `npm --prefix preview-host run deploy` (H22) bygger,
  röktestar och stagear gästbilden och deployar sedan hosten; det första bytet kräver
  `--first-guest-image` och H27. Flöde, återställning och vad som kontrolleras för hand:
  [`preview-host/guest/README.md`](../../../../preview-host/guest/README.md#ny-gästavbild-ett-kommando).
  Jämför sedan `installMetrics` före och efter på några chattar.
- **Kostnad:** 7 USD.

---

## 9. Budget

| Batch | Uppgifter | Risk | Fable (USD) |
|---|---|---|---|
| B1 | T1 bugmatris 3–8 (9), T2 URL (4), T3 shadcn-pin/sektioner/Tailark (6) | låg | 19 |
| B2 | T1 urval 3D/kontakt (8), T2 prompt-expansion (12) | medel | 20 |
| B3 | T1 Alina (8), T2 skimmer (6) | medel | 14 |
| B4 | T1 looks (10), T2 klarhimmel/weinc (6) | medel | 16 |
| B5 | T1 princip/cookie/logotyp (9), T2 Fly-delta (7) | medel | 16 |
| **Summa** | 12 uppgifter | | **85** |

Den totala ramen på 120 USD rymmer det här steget, städagenten och cirka 5–10 USD marginal för
B2-evalen (J6). Om en batch överskrider sin del med mer än 25 % pausar Fable och frågar.

## 10. Jakobs 12 punkter → uppgift

| # | Punkt | Täcks av | Kommentar |
|---|---|---|---|
| 1 | shadcn topp 8 | B1-T3, B4-T1, B4-T2 | Sex görs: P0-1, P0-2, P0-3, P0-5, P1-4 och P1-6. Fyra skjuts upp med motivering i §7. |
| 2 | Rester + fynd 3–8 | B1-T1 (fynd 3–8, integrationsskydd), B5-T2 (warm-check), §4/§12 (gästimage), §1 (paketversioner är klara) | Förslagsytan mot riktig modell och borttagning av 412 är manuellt eller ett beslut (§12, J8). |
| 3 | Aida → Alina | B3-T1 + §3.4 | Render, Vercel och D-ID är manuella steg. |
| 4 | Fler capabilities, princip | §5 + B5-T1 | Cookie-banner blir en dossier, övrigt blir block. |
| 5 | Fly warm image | §4 + B5-T2 | Imagebygget är manuellt. |
| 6 | Nya paket | §6 + B5-T1 (dotLottie, Rive), B5-T2 (cache) | R3F och drei finns redan. GSAP: avstå (J4). |
| 7 | Skimmer över iframe | B3-T2 | |
| 8 | Animerad logotyp | B5-T1 | |
| 9 | 3D och e-post: förklaring + fix | §2.1, §2.2, B2-T1 | |
| 10 | Brief-trigger + expansion | §2.3, B2-T2 | |
| 11 | Stilar, presets, fonter, varianter | B4-T1 | |
| 12 | URL utan schema | B1-T2 | |

## 11. Överlapp mot städagenten

Städagenten äger rensning. Fable ska **inte** rensa här, bara undvika krockar. Rebasa och kör
`git log -- <fil>` före varje batch.
- **Ordlistor:** `capability-inference.ts`, `follow-up-capability-vocabulary.ts` och
  `orchestrate/customer-intent.ts` är tre ordlistor för samma beslut. B2-T1 ändrar bara mönster.
- **LLM-steg för tolkning:** serverbriefen, klientens Deep Brief, prompt-assist, `tryGenerateCustomerIntent`
  och delta-briefen. B2-T2 bygger på serverbriefen och lägger **inte** till ett anrop.
- **Död kod:** släppgrenen i composern (fynd 6, B1-T1). Den som kommer först tar den.
- **Dubblerade animationer:** `demo.css` (`lab-*`) mot `globals.css` (`animate-shimmer`).
  B3-T2 lägger delade klasser i `globals.css`. Dedupliceringen av demo är städagentens.
- **Persona:** `OPENCLAW_PERSONA` och `ALINA_PERSONA`, två personas. B3-T1 slår ihop dem, vilket
  är nödvändigt för uppgiften.
- **Kontrollerad legacy:** `dev-log.ts` med `fidelity3` och alias med F2/F3 i namn.
- **Egna URL-normaliseringar** i `site-audit-section.tsx` och `analys-tool.tsx`. B1-T2 byter dem
  mot ägaren.

## 12. Manuella steg för Jakob (samlat)

1. **Gästimagen för Fly:** bygg om efter #1901. Görs samtidigt efter B5-T2 om B5 körs snart (§4, B5-T2).
2. **Render `openclaw-sajtagenten`:** kontrollera att auto-deployen gick efter promote av B3,
   annars manuell deploy (§3.4).
3. **Vercel:**
   - `NEXT_PUBLIC_AVATAR_ENABLED` och redeploy om D-ID ska bort.
   - Eventuellt `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN`.
   - Ta bort `SAJTMASKIN_SHADCN_RESOLVER_SEARCH`, `NEXT_PUBLIC_SAJTMASKIN_SHADCN_DESCRIBE` och
     `DEPLOY_DISABLE_AUTO_FIX` om de finns (02).
4. **D-ID Studio:** stäng av agenten (A1).
5. **Förslagsytan mot riktig modell:** prova i preview en Sajtagent-tur som ger
   `propose_components`, välj ett `@sajtmaskin`-block (verifierad installation) och ett
   `@shadcnblocks`-block (förlaga). Kontrollera att versionen byggs och att sida och placering stämmer.
6. **Egna dossiermanifest:** migrera `mock` till `demoDescription` om sådana finns utanför repot (02).

## 13. Beslut som Jakob måste ta

- **J1.** Visningsnamnet "Alina" på de synliga ytorna (rekommenderas, cirka 10 filer) eller full
  ommärkning av "Sajtagenten" (cirka 47 filer, egen PR)?
- **J2.** Alinas avatar i produktion nu, med RunPod och ElevenLabs inom 200 USD/mån, eller bara
  text tills nätprovet är godkänt? Ska D-ID stängas av direkt?
- **J3.** Bekräfta att "Aida" är D-ID-agenten. Om det är något utanför repot behövs ett namn
  eller en tjänst.
- **J4.** GSAP: avstå (rekommenderas) eller låta en jurist läsa licensen?
- **J5.** Commons Clause-register (`@animate-ui`, `@react-bits`) och `@klarhimmel`: bara preview
  tills licensen är kontrollerad (rekommenderas)?
- **J6.** Budget för `npm run eval` i B2 (cirka 5–10 USD)?
- **J7.** Prompt-expansion automatiskt för svaga prompts (rekommenderas) eller bara via en knapp?
- **J8.** Ska 412, `blocked-build` och `F3RequirementsSurface` bort (cirka 40 filer, egen runda)?
- **J9.** Recharts v3 nästa runda, tillsammans med nästa ombyggnad av gästimagen?
