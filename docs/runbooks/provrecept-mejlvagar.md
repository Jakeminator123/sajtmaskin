# Provrecept per mejlväg (B2)

Korta recept för ägarens acceptansprov av mejlvägarna (kriterium B2 i
dokument 02, dokument 05 §7 punkt 6). Jakob startar de betalande byggena
([D01](../decisions/README.md)); en agent förbereder och läser utfallet.
Recepten är skrivna mot `preview` `bbd61d949` (#2212). Steg som beror på en
omergad PR är märkta med PR-numret. Utfall skrivs i PR, issue eller
[kvittot](../plans/active/2026-12-12-fas-tva-kvitto/README.md), inte här.

Kontrakt och regler: [mejlregistret](../contracts/kostnadsfri-mail-register.md)
och [beslutsregistret](../decisions/README.md). Står något här i strid med
koden gäller koden.

## 1. Matris: mejlväg × provfall

| Mejlväg | Init efter skiss | Omladdning, två flikar | Bortval, företagsfakta | Avbrott, underkännande | Kostnad, kvot | Betalda byggen |
|---|---|---|---|---|---|---|
| **A** Kort `/q`-länk | **Betalt** | Gratis, i samma prov | I samma bygge | Avbryt i första försöket (delkostnad); underkännande: tester | Läses efter bygget | 1 helt + 1 avbrutet |
| **B** Lång reservlänk | Ingen init (import) | Tester | Ingen kub | Inget bygge | 0 | 0 |
| **C** Kod, igenkänd bransch | Ingen init (import) | Tester | Ingen kub | Inget bygge | 0 | 0 |
| **D** Kod, klassisk guide | Vanlig init (valfri) | Två flikar: känt fel `SM-176`, prova inte | Guidens svar | Tester | Kampanjens plats `initial` | 0–1 |
| **E** Återbesök, inloggningsretur | Inget nytt bygge | Gratis, på A:s inbjudan | – | – | 0 | 0 |

- **Totalt:** 1 fullt bygge och 1 avbrutet försök (A) krävs, och 1 bygge till
  är valfritt (D). Fri prompt i byggaren är ingen mejlväg och ingår inte; val
  över inloggning där provas efter #2213.
- **Nivå:** A går alltid på **Hög**. Koden sätter nivån för mejllänkens första
  bygge (`QUICK_START_MODEL_TIER` i `useQuickStartFollowup.ts`, `modelTier` i
  `consumeQuickStart`), så Mellan går inte att välja där utan en kodändring.
  D får byggarens förval; vilken nivå kampanjkontot får är inte verifierat.
- **Kostnad (skattning):** ett Hög-bygge på preview (Fast) kostade cirka
  2,3–2,7 USD i motorkostnad i fyra mätningar 2026-12-11 (dokument 02, fria
  promptar, inte mejlbygget). Avbrutet försök cirka 0,2–1 USD. Hela provet
  cirka 3–4 USD utan D och 5–7 USD med D, långt under beskedsgränsen 50 USD.
- **Utan betalt bygge** visas tre misslyckade försök, dygnstaket, vårt fel,
  oläsbar skiss och slutligt underkänd version med tester (avsnitt 9).

## 2. Förkontroll före varje prov

Dokument 02: före ett mejlprov kontrolleras producentens version, registreringens
måldomän och den utfärdade länken.

| Kontroll | Hur | Godkänt |
|---|---|---|
| Preview kör rätt kod | Vercels deployment för `preview.sajtmaskin.se`: commit | `bbd61d949` eller senare; notera om #2210 och #2213 ingår |
| Producent och måldomän | Registrera med `vercel curl --deployment https://preview.sajtmaskin.se` (avsnitt 3) | Inte JakobScrape-dashen: den når inte preview bakom Vercel Authentication (iakttaget 2026-12-07) och registrerar mot sitt eget mål, som inte är verifierat här |
| Utfärdad länk | Svarets `quickMailUrl` och `quickPreviewUrl` | `https://preview.sajtmaskin.se/q/<27 tecken>`; reservlänken `…/kostnadsfri/<slug>?visa=<43>#demo=<43>`. Står en annan värd: byt bara värden till `preview.sajtmaskin.se` (värden kommer från `NEXT_PUBLIC_APP_URL`, inte verifierat för Preview). En länk mot master ger 404 «Länken fungerar inte längre», eftersom master har egen databas |
| Snabbspåret på | Svaret har `quickMailUrl` | Saknas fältet är `QUICK_KOSTNADSFRI` av på Preview |
| Två webbläsarprofiler | Profil 1: Jakob och admin. Profil 2: kunden, inloggad i Vercel | Mejllänkens byggare byter Sajtmaskin-inloggningen till kampanjkontot utan fråga, så admin läses i profil 1 |
| Efter provet | Stäng byggarflikarna | Öppna byggarflikar belastar den delade Redis-kvoten (D05) |

Preview och dev delar DEV-databasen; master har sin egen.

## 3. Syntetiskt företag och registrering

En inbjudan kan bara öppna ett byggprojekt, så varje väg får en egen
registrering med samma uppgifter och ett eget namn. Riktiga företag med
offentliga uppgifter är tillåtna (D01) men behövs inte för B2.

| Fält | A | B | C | D |
|---|---|---|---|---|
| `companyName` | Provbolaget Kortlänk AB | Provbolaget Reserv AB | Provbolaget Kod AB | Provbolaget Guide AB |
| `industry` | `Bygg – Snickeri` | samma | samma | `Övrigt` |
| `quickPreview`, `quickMailTrace` | ja | ja | ja | nej |

Gemensamt: `contactEmail` (Jakobs testadress; Sajtmaskin skickar inget dit,
fältet används bara för att känna igen företaget) och `profile` med `city`
«Örebro», `streetAddress` «Provgatan 1», `postalCode` «702 10» och
`businessDescription` «Snickeri och köksrenoveringar i Örebro. Ring
070-000 00 00 för offert.» Inget `orgNumber` (fältet måste annars vara ett
organisationsnummer). `quickMailTrace` är `{ "mailId": "<32 nya hextecken>",
"variant": "rent" }`.

Registrering (PowerShell, från en checkout av repot; kroppen i en fil utanför
repot, nyckeln `KOSTNADSFRI_API_KEY` i en skalvariabel som aldrig skrivs ut):

```powershell
vercel curl /api/kostnadsfri --deployment https://preview.sajtmaskin.se -- -s -X POST -H "content-type:application/json" -H "x-api-key:$key" --data-binary "@<fil.json>"
```

Svaret ger `quickMailUrl` (A), `quickPreviewUrl` (B), `password` och
`page.url` (C, D). Registreringen skriver i DEV-databasen: ett kort besked
räcker enligt mandatet 2026-12-12. Ett mejl skickas inte, så stegen saknar
mejlkoppling och hamnar under «utan mejlkoppling» i adminens tratt.

## 4. Recept A: kort `/q`-länk (huvudvägen)

**Förutsättningar:** förkontrollen, registrering A, profil 2 med flik 1 och 2.

1. Flik 1: öppna `quickMailUrl`. Skissen och Alinas kub syns: högst tre
   frågor, stil, ritningen med delar och «Bygg vår sajt».
2. Svara med märkbara svar, kryssa ur en förvald del (anteckna vilken), välj
   stil. Tryck «Bygg vår sajt». Byggaren öppnas och bygget startar.
3. **Avbrott:** tryck Avbryt i chatten 20–40 s in, innan en version sparats.
   Väntat: «Det första bygget kom inte i gång. Skissen finns kvar.» och
   «Försök igen». Stäng inte fliken i stället: ett bygge utan Avbryt körs klart
   på servern (H24). Hann en version sparas före Avbryt kommer ingen «Försök
   igen»; då är den versionen provets bygge, och steg 4 görs i recept E.
4. **Två flikar:** flik 2: öppna `quickMailUrl` och tryck «Fortsätt där ni
   slutade» (eller «Öppna sajten i byggaren»). Flik 2 startar bygget av sig
   själv; tryck genast «Försök igen» i flik 1. Väntat: ett bygge; flik 1 säger
   «Bygget har redan startats. Följ det i chatten här i byggaren.» eller väntar
   och frågar igen.
5. **Omladdning:** ladda om fliken som bygger. Väntat: inget nytt bygge och
   ingen `quickStart` i adressen.
6. Vänta tills bygget är klart (cirka 3–12 min). Version 1 heter «Skiss» i
   versionshistoriken, version 2 är bygget.

**Vad som ska synas på sajten:** den urkryssade delen saknas; namn, bransch och
ort finns; telefonnumret, gatuadressen och kontaktpersonen finns inte; en
saknad uppgift är en märkt platshållare; en sida (`/`) med de valda delarna
som avsnitt. Första meddelandet i chatten har svaren från flik 1 under egen
rubrik och «Sajten ska ha: …» utan den urkryssade delen.

**Var utfallet läses**

| Källa | Godkänt värde |
|---|---|
| `kostnadsfri_pages.extra_data.quickStart` | En start med flik 1:s `answers`, `sections` och `style`; `sentAt` och `receivedAt` satta |
| `kostnadsfri_pages.extra_data.quickBuilder` | Markören har `origin: "mail"` |
| `kostnadsfri_campaign_entitlements`, `app_projects` | En rad och ett projekt för slugen |
| `page_views`, sökväg `/kostnadsfri/<slug>/<steg>` | `bygge` och `byggstart` en gång var, trots avbrott, flikar och omladdning |
| `engine_versions` för chatten | v1 `edit_kind = kostnadsfri_draft`, v2 från bygget, inga fler |
| `engine_messages` för chatten, `role = user` | 2 rader: avbrottet och bygget (flik 2:s nekade sändning skriver ingen) |
| `engine_generation_logs` för chatten | Ingen rad som börjar med `[our fault] ` (Avbryt är kundens tur) |
| `generation_billings` för v2 | `campaign_phase = quick_followup_1`, `campaign_entitlement_id` satt, `credits_charged = 0`; `campaign_free_applied = true` när v2 har `verification_state = passed` och `release_state = promoted` |
| `llm_usage` per `chat_id` | Summan av `cost_microusd` är vår kostnad för båda försöken |
| `/admin/genereringar`, `/admin/kostnadsfri` | Självkostnad och debitering per version; tratten |

**Kostnad och kvot enligt reglerna:** kunden betalar 0 credits. Gratisändringar
kvar: 2 av 3 (`QUICK_EDIT_LIMIT`). Misslyckade gratisförsök: 1 av 3
(kundturer minus behållna platser, `countFailedQuickFreeAttempts`).
Dygnstaket (`KOSTNADSFRI_DAILY_FREE_BUILDS`, 150 för alla inbjudningar i
DEV-databasen) räknar 2 turer.

**Godkänt:** ett projekt, en start, ett `byggstart`, en ny version, 0 credits,
bortval och fakta stämmer. **Underkänt:** två projekt eller två byggen, en
andra gratisplats, credits dragna, urkryssad del byggd, telefon eller adress
på sajten, eller en flik som startar ett eget bygge.

Underkänner kvalitetsgrinden v2 slutligt (`verification_state = failed`)
släpps platsen, och försöket räknas som misslyckat (2 av 3). Den allmänna
regeln om 0 credits och taket på tre underkända per dygn gäller vanliga konton
och kommer med #2210.

## 5. Recept B: lång reservlänk

**Förutsättningar:** registrering B. Inget meddelande skickas i byggaren.

1. Öppna `quickPreviewUrl` utan `#demo=…`. Väntat: skissen visas och bygget
   går inte att starta (visningsnyckeln ger ingen byggrätt; om knappen saknas
   eller nekas med 403 är inte verifierat).
2. Öppna hela `quickPreviewUrl`. Väntat: skissen, ingen kub, «Öppna i byggaren».
3. Tryck «Öppna i byggaren». Väntat: skissen i byggaren med texten «Beskriv
   vad du vill ändra …»; inget bygge startar.

| Källa | Godkänt värde |
|---|---|
| `engine_versions` | Bara v1, `edit_kind = imported_repo` |
| `kostnadsfri_pages.extra_data` | Ingen `quickStart`; `quickBuilder` utan `origin` (kostnadsskyddet D5 gäller inte) |
| `page_views`, trattloggen | Inga `alina`, `bygge` eller `byggstart`; reservlänken skickar inga trattsteg |
| `llm_usage` för chatten | Inga rader |

**Kostnad och kvot:** 0. **Godkänt:** import utan modellanrop. **Underkänt:**
ett bygge startar av sig självt, kuben visas, eller visningsnyckeln öppnar
byggaren. Om adminens genereringslista räknar importen som en AI-generering
är inte verifierat (B3).

## 6. Recept C: kod för en igenkänd bransch

**Förutsättningar:** registrering C (`page.url`, `password`).

1. Öppna `page.url` och ange fel kod: «Felaktigt lösenord.»
2. Ange rätt kod. Väntat: skissen direkt i stället för guiden (`quickPath`,
   lång nyckel), utan kub.
3. Tryck «Öppna i byggaren». Väntat som B steg 3.

Läs som B, plus en rad `/kostnadsfri/<slug>/verifierad` i `page_views`.
**Kostnad:** 0; vägen räknas inte av D5. **Godkänt och underkänt:** som B.

## 7. Recept D (valfritt): kod till den klassiska guiden

**Förutsättningar:** registrering D (`Övrigt`, utan `quickPreview`). Koden
leder då till guiden eftersom branschen inte känns igen.

1. Ange koden i `page.url`. Guiden visas.
2. Fyll i guiden med märkbara svar och starta bygget. Byggaren öppnas och
   startar ett vanligt första bygge av sig själv. Öppna inte guiden i två
   flikar (`SM-176`).

| Källa | Godkänt värde |
|---|---|
| `app_projects`, `kostnadsfri_campaign_entitlements` | Ett projekt och en bindning |
| `generation_billings` för v1 | `campaign_phase = initial`, `credits_charged = 0` |
| Byggarens första meddelande och sajten | Guidens svar syns; fakta som i A |

**Kostnad:** cirka 2,5 USD vid Hög (skattning). Kampanjens plats `initial`;
D5 gäller inte. #2212 (mergad) stoppar en kund på projekttaket före den
betalda briefen; det provas inte här. **Godkänt:** ett projekt, ett bygge, 0
credits, svaren når sajten. **Underkänt:** dubbla projekt eller debitering.

## 8. Recept E: återbesök och inloggningsretur (på A:s inbjudan)

1. Öppna A:s `quickMailUrl` i en ny flik. Väntat: direkt till byggaren med
   den byggda sajten (`built: true`), utan kub och utan ny start.
2. Ange A:s kod i `/kostnadsfri/<A:s slug>`. Väntat: samma projekt i byggaren.
3. Valfritt: tryck «Ladda ner» i byggaren och registrera kontot med en
   testadress. Väntat: nedladdningen fortsätter efter registreringen. Öppna
   sedan `quickMailUrl` igen: ingen byggare, beskedet att sajten finns under
   Projekt efter inloggning. Om registreringen kräver e-postverifiering är inte
   verifierat här.

| Källa | Godkänt värde |
|---|---|
| `app_projects` | Fortfarande ett projekt för slugen |
| `page_views` `/registrering-kampanj/…` | `visad/ladda-ner`, `klar/ladda-ner`, `aterupptagen/ladda-ner` |
| `users.provider`, `GET /api/kostnadsfri` | `kostnadsfri_claimed`; `accountSaved: true` |

**Kostnad:** 0. **Underkänt:** ett nytt projekt, en ny start eller ett nytt bygge.

## 9. Visas utan betalt bygge

Kör från worktreet med `npx vitest run <filer>`.

| Provfall | Testfiler |
|---|---|
| Två flikar, omladdning, återlämnad start | `src/lib/db/services/kostnadsfri-quick-start.test.ts`, `src/app/builder/page-controller/useQuickStartFollowup.test.tsx` |
| Tre misslyckade försök, dygnstaket, vårt fel räknas inte | `src/lib/db/services/kostnadsfri-free-build-guard.test.ts`, `src/lib/db/services/kostnadsfri-campaign.free-build-guard.test.ts` |
| Oläsbar skiss stoppar före kundens tur | `src/lib/api/engine/chats/chat-message-stream/campaign-first-build-phase.test.ts` |
| Företagsfakta utanför underlaget (D3), kontaktuppgifter i texten | `src/lib/kostnadsfri/campaign-first-build.test.ts`, `src/lib/kostnadsfri/alina-start-prompt.test.ts`, `src/lib/kostnadsfri/contact-details.test.ts` |
| Import eller init per länktyp, återinträde | `src/lib/db/services/kostnadsfri-builder.test.ts`, `src/app/kostnadsfri/[slug]/page.test.tsx` |
| Avbruten leverantörsström är vårt fel | `src/lib/db/services/generation-billing.recovery.test.ts` |
| Slutligt underkänd version kostar 0 (D04) | Testerna i #2210 (omergad) |

## 10. Inte verifierat mot koden eller driften

- `NEXT_PUBLIC_APP_URL` och `QUICK_KOSTNADSFRI` i Vercels Preview.
- Vilken nivå kampanjkontot får i D, och om adminens genereringslista räknar
  en import som AI-generering.
- Knappens utseende när reservlänken öppnas utan `#demo=`.
- Om kontoregistreringen i E kräver e-postverifiering.
- Kostnadsskattningarna; de bygger på fria promptar, inte på mejlbygget.
- Att `vercel curl` mot preview fungerar från PowerShell men inte Git Bash
  (iakttaget 2026-12-09, inte omprovat).
