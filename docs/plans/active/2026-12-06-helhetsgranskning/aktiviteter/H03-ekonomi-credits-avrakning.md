# H03: Ekonomi: kreditvärde, startkrav, prislista och avräkning

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | M |
| Påverkan (1-5) | 5 |
| Gäller | Produktion (bekräftat 2026-12-06: `/admin/priser` visar Påslag 2, USD/SEK 10,5 och SEK per credit 3) |
| Ägarbeslut | E1-E3 fattade 2026-12-06 (se nedan). Betalning kräver dessutom att beslutet registreras på PR:en (`pr-merge.mdc` punkt 3). |

## Ägarbeslut 2026-12-06

- **E1: 1 kr = 1 credit.** Paketen (49/99/179) och villkoren står kvar. Avräkningens
  kreditvärde ska vara 1 kr, inte 3 kr. Kodens standardvärde, hjälptexten i
  admin ("Nuvarande produktantagande är 3 kr") och kommentaren i `pricing.ts`
  ("1 credit ≈ 3 SEK") rättas. Produktionens databasrad ändras av ägaren på
  `/admin/priser`; ingen migration appliceras i den här aktiviteten.
- **E2: påslag cirka 2 gånger ägarens kostnad.** Standardpåslaget 2 behålls.
- **E3: bygget får gå klart upp till 10 kr över saldot, och kunden får ladda ner.**
  Avräkningen får dra saldot till lägst -10 credits. Överskjutande del skrivs av
  och ska synas i admin som avskriven, inte som "Pågår". Ett konto med negativt
  saldo får inte starta ett nytt bygge förrän det fyllt på. Nedladdning spärras
  aldrig på grund av saldo.
- Startkraven sätts efter verklig förbrukning vid 1 kr per credit, så att
  glappet mellan startkrav och avräkning normalt ryms inom de 10 kronorna.
- Följdval som agenten gör och redovisar: gratisgenereringen begränsas till Låg
  och Mellan; fasta kreditdrag får inte ge minussaldo.

## Mål

En enda ekonomisk definition: köppris, startkrav, förbrukning, slutpris och dashboard ska räkna samma krona.

## Klart när

- Ett test knyter avräkningens kreditvärde till paketpriset så att de inte kan glida isär igen.
- Prissidan visar startkrav och typisk kostnad, inte fasta slutpriser.
- Otillräckligt saldo vid avräkning ger ett definierat utfall och ingen obetald leverans som kan upprepas.

## Åtgärder

### 1. Härled kreditvärdet ur paketen och lägg till en invariant

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Hindrar att nästa paketändring tyst skapar samma glapp (fynd 9).
- **Hur:** model-cost.ts:27: ersätt 300 med ett värde härlett ur CREDIT_PACKAGES (lägsta kr per credit × 100, eventuellt ÷ 1,25 för moms). Uppdatera standardvärdet i schema.ts:1326 (bara för nya miljöer, ingen migration av befintlig rad). priser-section.tsx:356: ersätt den hårdkodade texten med det härledda värdet. pricing.ts:36: ta bort den inaktuella kommentaren. generation-billing.ts:99: neka värden över paketvärdet. Nytt test i credit-packages.test.ts som kräver DEFAULT_SEK_PER_CREDIT_ORE ≤ paketets öre per credit. model-cost.test.ts:81: använd konstanten.
- **Beror på:** Ägarens val av netto eller brutto

### 2. Sätt startkraven efter faktisk förbrukning per nivå

- **Insats:** S. **Påverkan:** 5.
- **Varför:** Hög har samma startkrav som Mellan men fyra gånger dyrare modell. Med rättat kreditvärde understiger alla startkrav den typiska slutnotan, vilket ger fler obetalda leveranser (fynd 4 och 5).
- **Hur:** Hämta 90:e percentilen av credits_charged per nivå ur /admin/genereringar (generation_billings, statusarna charged och charged_estimated) räknat om med det nya kreditvärdet. Sätt pricing_settings.credit_action_prices via /admin/priser → 'Creditpriser' (ingen kod), och uppdatera standardvärdena i pricing.ts:39-55 så att koden speglar dem. Hög måste ligga på Astra-nivå.
- **Beror på:** Kontrollera och rätta kreditvärdet i drift

### 3. Låt prissidan säga sanningen: startkrav plus typisk kostnad

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Tabellen och paketexemplet lovar fasta priser som avräkningen inte följer (fynd 3).
- **Hur:** CreditCostTable.tsx:18-29: byt rubriken till 'Minst X credits i saldo, typiskt Y–Z'. Det typiska intervallet läses ur samma resolver som /api/pricing, så lägg till fält i public-pricing.ts. CreditCostTable.tsx:38-47: räkna smallestPackageExample på typiskt värde eller ta bort den. Lägg till en rad om att planläge och motfrågor kostar enligt åtgärden om körningar utan version. Uppdatera credit-faq.ts.
- **Beror på:** Sätt startkraven efter faktisk förbrukning per nivå

### 4. Avräkning vid otillräckligt saldo: definierat utfall i stället för kast efter leverans

- **Insats:** M. **Påverkan:** 4.
- **Varför:** I dag levereras versionen obetald och den kvarvarande raden heter 'Pågår' (fynd 4).
- **Hur:** generation-billing.ts:668-671: i stället för throw, dra saldot till 0, spara bristen i price_breakdown och sätt en ny status ('insufficient_balance') med etikett i genereringar-section.tsx:61-73. reconcilePendingGenerationBillings tar då inte upp raden av misstag. Kunden ska få ett tydligt besked i strömmen (credits-handler.ts:110). Valet mellan delbetalning, skuld eller spärrad nedladdning/publicering är ett ägarbeslut.
- **Risk:** Rör ett låst och idempotent avräkningsflöde. Postgres-testet scripts/db/generation-billing-settlement.postgres.test.ts måste utökas.

### 5. Godkänt kostnadstak per bygge (återanvänd videomönstret)

- **Insats:** M. **Påverkan:** 4. **Ny yta.**
- **Varför:** Rapporten och ägaren vill att kunden ser och godkänner ett tak före jobbet. Videoflödet har redan mönstret maxCredits plus 'Priset har ändrats, godkänn igen'.
- **Hur:** Klienten skickar maxCredits för nivån. evaluateCredits (server.ts:129) kräver saldo ≥ maxCredits. Avräkningen (generation-billing.ts:425) använder min(beräknat, maxCredits) och loggar resten som ägarens kostnad. Mönstret finns i video-generation-store.ts:69.
- **Beror på:** Avräkning vid otillräckligt saldo: definierat utfall i stället för kast efter leverans

### 6. Körningar utan version: debitera förbrukning med startkravet som tak, och inget för motorns egna fel

- **Insats:** M. **Påverkan:** 3.
- **Varför:** En motfråga på Extra hög kostar i dag 50 credits och partiell output debiteras för noll leverans (fynd 6).
- **Hur:** generation-stream.ts:377-390, 477, 700 och credits-handler.ts:123-131: räkna credits ur llm_usage för requestens claimKey (samma formel, calculateCustomerCharge) och debitera min(förbrukning, startkrav). Debitera 0 för reason partial_file_output och customer_form_scope_unresolved. Planläget behåller rejectIfNegative.
- **Risk:** Påverkar ägarbeslutet 2026-07-30 om lika debitering. Beslutet gäller likheten, inte beloppet, men bekräfta med ägaren.

### 7. Begränsa gratisgenereringen till Låg/Mellan

- **Insats:** S. **Påverkan:** 3.
- **Varför:** Ett gratis Extra hög-bygge kostar uppskattningsvis 10 gånger mer än ett Låg (fynd 8).
- **Hur:** server.ts:123-128: lägg till villkoret att nivån finns i en tillåtelselista (pro, max) i usingFreeGeneration. Om ägaren vill kan klienten ange att gratisbygget körs på Mellan.

### 8. Spärra minussaldo i fasta kreditdrag

- **Insats:** S. **Påverkan:** 2.
- **Varför:** Saldot kan bli negativt men visas som 0 (fynd 10).
- **Hur:** Skicka { rejectIfNegative: true } från openclaw/tips/route.ts och audit/modules/handler.ts:141, och returnera 402 vid InsufficientCreditsError, enligt mönstret i v0/deployments/_route/post.ts:569-577. En CHECK på users.diamonds ≥ 0 kräver ett separat DB-mandat.

## Fynd och bevis

### Avräkningen värderar en credit till 3 kr, men kunden betalar 1 kr inklusive moms, så varje tokenavräknat bygge går med förlust

- **Allvar:** kritisk efter motgranskning (håller). **Typ:** ekonomi.
- **Bevis:** model-cost.ts:27 DEFAULT_SEK_PER_CREDIT_ORE = 300; schema.ts:1326; add-generation-billing.sql:73; credit-packages.ts:4 '1 kr = 1 credit'; terms/page.tsx:50 inklusive moms; decisions/README.md:101 (#1343 ändrade paketen men lämnade åtgärdspriserna orörda). Samma formel används för video: video-generation-cost.ts:10-18 (5 s Runway = 2,63 kr i kostnad, 2 credits). Körning med riktig kod (owner-outcome2.ts): Mellan-bygge 0,50–1,02 USD ger 4–8 credits mot 5,27–10,67 kr modellkostnad
- **Scenario:** Med standardvärdet i databasen: bygget kostar 10,50 kr i modellpengar, kunden debiteras 7 credits = 7 kr brutto (5,60 kr netto), och ägaren förlorar 4,90 kr per bygge (−47 %) före Stripe-avgiften. Hög och Extra hög förlorar cirka 49 %.
- **Motgranskning:** Bekräftat vid HEAD 54423dc72: model-cost.ts:26-27 (markup 20000 bp = x2, DEFAULT_SEK_PER_CREDIT_ORE=300); model-cost.ts:163-164 credits = ceil(kostnad×2/300 öre); add-generation-billing.sql:64,73 och schema.ts:1326 default 300; credit-packages.ts:4 '1 kr = 1 credit' (49/49, 99/99, 179/179); terms/page.tsx:50-51 'inklusive moms'; decisions/README.md:101 'Actionpriser ... är orörda'; pricing.ts:37 kommentaren 'Base rate: 1 credit ≈ 3 SEK' är kvarleva. Räkneexemplet stämmer: 1050 öre×2/300 = 7 credits = 7 kr brutto / 5,60 netto mot 10,50 kr kostnad. Kunden betalar alltså ~0,53× självkostnaden oavsett modell. Video: video-generation-cost.ts:10-16, $0,25 → 262 öre → ceil(525/300)=2 credits, stämmer. Ingen av de sex PR:erna rör dessa filer (git diff origin/master..HEAD tomt för billing/credits/ai_models). Förbehåll: värdet är en DB-rad som admin kan ändra (generation-billing.ts:85-116, priser-section.tsx); prod-värdet är inte verifierat. Fixen är troligen en adminändring till 1,00 kr/credit (S), men då slår fynd 3 och 5 igenom.

### Admins 'Marginal' visar vinst när kassan visar förlust

- **Allvar:** medel efter motgranskning (delvis). **Typ:** false-green.
- **Bevis:** generation-billing.ts:1028-1034 billedOreTowardAdminRevenue = credits × sek_per_credit_ore; genereringar-section.tsx:176-186 visar 'Debiterat' och 'Marginal' från detta. Hjälptexten 'inte paketpris' finns, men talet presenteras som marginal
- **Scenario:** Ett bygge debiteras 4 credits: 'Debiterat' visar 12 kr mot 5,27 kr i självkostnad, marginal +6,73 kr. Faktisk intäkt är 3,20 kr netto, så resultatet är −2,07 kr. Ägaren fattar pris- och annonsbeslut på fel tecken.
- **Motgranskning:** Koden stämmer: generation-billing.ts:1028-1034 och 1036-1051 (billableOre = credits × sek_per_credit_ore, marginOre = billable − kostnad); genereringar-section.tsx:177-188 visar 'Debiterat' och 'Marginal'. Men det är samma rotorsak som fynd 1, inte ett separat fel: hjälptexten säger 'Credits × radens kr/credit, inte paketpris' (rad 180), och när kr/credit sätts till 1,00 blir talet rätt, bortsett från att det är bruttobelopp inklusive moms och därmed överskattar intäkten med 20 %. Felet följer med när fynd 1 rättas och bör inte räknas som eget högt fynd.

### Prissidan lovar fasta belopp och ett exakt paketexempel, men slutpriset räknas på tokens utan tak

- **Allvar:** medel efter motgranskning (delvis). **Typ:** kontraktsbrott.
- **Bevis:** CreditCostTable.tsx:18-29 visar fasta tal; CreditCostTable.tsx:38-47 skriver 'Startpaket (49 credits) räcker till … en generering, 5 förfiningar och en publicering' ((49−7−20)/4); generation-billing.ts:425,664 debiterar beräknade credits utan tak. Visas på src/app/priser/page.tsx och src/app/buy-credits/page.tsx
- **Scenario:** Om kreditvärdet rättas till 1 kr kostar ett Låg-bygge 11–22 credits i stället för 7. Exemplet håller inte, och kunden får slut på credits efter ett bygge och färre förfiningar än utlovat.
- **Motgranskning:** CreditCostTable.tsx:16-30 visar fasta tal under rubriken 'Vad kostar det?' (rad 56), och rad 38-47 lovar '<Startpaket> räcker till ... en generering, N förfiningar och en publicering'. De talen är bara startkrav: prepareCredits (credits/server.ts:207-235) kontrollerar saldot mot dem, och den riktiga debiteringen sker i settleGenerationBilling (generation-billing.ts:425,664) utan tak. Men credit-faq.ts:9 säger 'Kostnaden beror på vad du gör, den är inte densamma varje gång', så det finns ett visst förbehåll. Med dagens 3 kr/credit debiteras kunden ofta mindre än tabellen visar (Mellan 4–8 mot 10), så den kundskada som beskrivs uppstår först när fynd 1 rättas. Kärnan håller, men scenariot är villkorat och allvaret är överdrivet.

### Vid otillräckligt saldo kastar avräkningen fel efter att versionen sparats; versionen kan ses och laddas ner obetald

- **Allvar:** hög efter motgranskning (håller). **Typ:** bugg.
- **Bevis:** generation-stream-post-finalize.ts:147-153 (commitCredits efter finalize); generation-billing.ts:668-671 throw; credits-handler.ts:110 skickar felet vidare; raden står kvar som 'pending', som admin visar som 'Pågår' (genereringar-section.tsx:72); versions.ts filtrerar inte på debitering; src/app/api/download/route.ts saknar debiteringskontroll; omförsök sker bara manuellt via POST /api/admin/generation-billing
- **Scenario:** En kund med 10 credits bygger på Hög (startkrav 10). Avräkningen blir 26 credits (vid 3 kr) eller cirka 78 (vid 1 kr), och strömmen avslutas med fel. Versionen finns ändå i chatten och kan laddas ner som ZIP, så ägaren har betalat cirka 39 kr i modellkostnad utan intäkt. Fyller kunden på senare och admin kör avstämning, dras beloppet då utan förklaring.
- **Motgranskning:** Bekräftat: generation-stream-post-finalize.ts:152 anropar commitCredits efter att finalized.version finns; credits-handler.ts:110 skickar InsufficientCreditsError vidare; generation-billing.ts:668-671 kastar felet innan saldot dras; generation-stream.ts:811-813 och 1011-1013 avslutar strömmen med fel, men engine_versions-raden ligger kvar. getVersionsByChat (versions.ts:643-650) och getLatestVersion (533-541) filtrerar inte på debitering; src/app/api/download/route.ts har inga träffar på credit/billing. Faktureringsraden står kvar med default 'pending' (add-generation-billing.sql:81), som admin visar som 'Pågår' (genereringar-section.tsx:72). För generering i en version dras inget fast startbelopp (credits-handler.ts:39-121 tar aldrig commit-grenen), så saldot är oförändrat efter felet. Startkontrollen släpper därför igenom nästa bygge också, och scenariot kan upprepas. Kunden bygger alltså gratis så länge saldot ligger mellan startkravet och avräkningen.

### Hög har samma startkrav som Mellan men bygger med Astra, som kostar fyra gånger så mycket per token

- **Allvar:** medel efter motgranskning (delvis). **Typ:** ekonomi.
- **Bevis:** pricing.ts:39-46 (premium 10, max 10); config/ai_models/manifest.json:52 premium = gpt-6.2-astra, max = gpt-6.2-sol; pricing.json:46-68 Sol $2/$10, Astra $8/$40 per miljon tokens
- **Scenario:** Kunden väljer Hög eftersom den kostar lika mycket som Mellan i tabellen. Ett antaget Astra-bygge kostar 3,7 USD (38,64 kr) och kräver 26 eller 78 credits mot startkravet 10. Det ger antingen förlust eller obetald leverans enligt fyndet ovan.
- **Motgranskning:** Fakta stämmer: pricing.ts:39-46 premium 10, max 10; manifest.json buildProfiles premium=gpt-6.2-astra, max=gpt-6.2-sol; catalog.ts:225-238 Hög=premium och valbar; pricing.json Sol $2/$10 och Astra $8/$40. Men startkravet är bara en saldokontroll. Slutdebiteringen sker per token oavsett nivå (generation-billing.ts:539-544), så Hög ger ingen egen förlust utöver fynd 1, där förlustandelen är densamma för alla modeller. Den verkliga effekten är att avståndet mellan startkrav och avräkning blir större, så fynd 4 utlöses oftare, och att prissidan vilseleder om relativ kostnad. Beloppet 3,7 USD per bygge är antaget, inte uppmätt. Modellvalet kan dessutom ändras med env (SAJTMASKIN_MODEL_PREMIUM), och prod-env är inte verifierad.

### Körningar utan version kostar det fasta startkravet, inte förbrukningen: en motfråga på Extra hög kostar 50 credits

- **Allvar:** medel, inte motgranskat. **Typ:** kontraktsbrott.
- **Bevis:** generation-stream.ts:377-390 (commitCredits() utan target), :477 (awaiting input), :700 (partiell output, motorfel men inte leverantörsfel); credits-handler.ts:123-131 fast commit; plan-mode-turn.ts:258 planläge; ägarbeslutet 2026-07-30 (decisions/README.md:151) gäller lika debitering, inte beloppet
- **Scenario:** Modellen ställer en motfråga på Extra hög och kunden debiteras 50 credits. Ett helt Extra hög-bygge med versionsavräkning blir cirka 43 credits vid 3 kr. Partiell output (motorns eget fel) debiteras 7–50 credits för noll leverans. Prissidan nämner inget av detta.

### Gratisgenereringen gäller alla nivåer, även Extra hög

- **Allvar:** medel, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** server.ts:123-134: usingFreeGeneration utan nivåkontroll; generation-billing.ts:466-472 sätter desiredCredits = 0 för hela versionen; users.ts:53 och 129: alla nya konton får free_generation_available = true
- **Scenario:** Ett nytt verifierat konto (eller Google-konto) väljer Extra hög och får ett Astra-max-bygge gratis. Antagen kostnad cirka 6 USD (64 kr) per konto, mot cirka 0,5–1 USD på Låg/Mellan.

### Inget i kod eller tester knyter avräkningens kreditvärde till paketpriset; 3 kr finns inbakat som antagande

- **Allvar:** medel, inte motgranskat. **Typ:** false-green.
- **Bevis:** model-cost.test.ts:81 sekPerCreditOre: 300; pricing.ts:36 'Base rate: 1 credit ≈ 3 SEK'; priser-section.tsx:356 'Nuvarande produktantagande är 3 kr'; generation-billing.ts:99 accepterar upp till 1 000 kr per credit
- **Scenario:** #1343 ändrade paketen till 1 kr och CI förblev grönt. Nästa paketändring, eller ett skrivfel i admin (till exempel 30), ger samma tysta felprissättning.

### Fasta kreditdrag kan driva saldot under noll

- **Allvar:** låg, inte motgranskat. **Typ:** bugg.
- **Bevis:** transactions.ts:82-88 (spärr bara på begäran); commit() utan rejectIfNegative i tips (2 credits), audit/modules/handler.ts:141, template/route.ts:692,913, init/route.ts:387 och körningar utan version; ingen CHECK på users.diamonds (schema.ts:336); server.ts:62 klämmer klientens saldo till 0. Generationer serialiseras per användare (generation-admission.ts:29), så risken gäller samtidiga fasta åtgärder
- **Scenario:** En kund med 2 credits startar två tips samtidigt. Båda passerar kontrollen, saldot blir −2 och UI visar 0.
