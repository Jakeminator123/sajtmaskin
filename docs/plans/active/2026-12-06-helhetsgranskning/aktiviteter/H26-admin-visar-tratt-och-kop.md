# H26: Admin visar tratten och alla creditköp

Del av [masterplanen](../00-master-plan.md). Underlag: ägarens frågor
2026-12-07, «Huvudsaken är att vi får in kunder som genererar - hopaps
tracking av deta fortsätter elelr är bra och faktist mäts» och «Kan vi kolla
dels om någon köpt några krediter, trackas det?», och en kodgenomgång samma dag.
Bygger vidare på [H17](H17-admin-konton-och-nedladdningar.md).

| | |
|---|---|
| Våg | Efter våg 3. Raden i masterplanen läggs till separat. |
| Insats | S |
| Påverkan (1-5) | 3 |
| Gäller | `/admin` (Översikt), `/admin/statistik` och den nya läsvägen `GET /api/admin/purchases` |
| Ägarbeslut | Inget nytt. Bara läsning av befintliga tabeller: ingen migration, ingen ny kolumn, inga anrop till Stripe. Webhook, checkout, priser och debitering är orörda. |

## Mål

Ägaren ska i `/admin` se hur många konton som går vidare från konto till
bygge, ändring och köp, och se varje creditköp, utan att läsa döda siffror.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| D1. Tratt | Kortet «Från konto till köp» på Översikt, under «Konton och nedladdningar». Kolumnerna är kohorter: alla konton och konton skapade senaste dygnet, 7 och 30 dagarna. Raderna: konton, byggt minst en gång (minst en färdig version i `generation_billings`), minst två versioner (en ändring eller ett andra bygge), fått minst en version gratis (en av kontots gratisversioner eller kampanjens; sedan H25 kan den vara en ändring) och köpt credits minst en gång. Frivilliga konton och Kostnadsfri-kampanjkonton står i var sin grupp. Admin- och testkonton utesluts med samma adresslista som `isAdminEmail` och avräkningens `isTestUser` (`privilegedAccountEmails` i `src/lib/db/services/users.ts`), och kortet säger hur många. Talen kommer från den befintliga `/api/admin/growth-stats`. | `admin-growth-stats.test.ts` (tomt läge, konto som byggt, ändrat och köpt, admin- och testkonto som utesluts, kampanjkonton för sig), `users.admin-email.test.ts`, `growth-funnel-card.test.tsx` |
| D2. Creditköp | Kortet «Creditköp» på Översikt läser köpraderna som webhooken redan skriver (`transactions.type = 'purchase'`): köp, sålda credits och köpande konton för alla tider, senaste dygnet, 7 och 30 dagarna, fördelning per paket och de 20 senaste köpen med kontot som `/admin/anvandare` visar det. Credits är sanningen. Kronor visas som «ca» bara när paketets id, även ett äldre id, och köpets credits stämmer med ett paket i dag. Admin- och testkontons köp står i listan, märkta, men inte i summorna. `GET /api/admin/purchases` har samma `requireAdminAccess` som övriga adminroutes, svarar `private, no-store` och loggar bara felets namn. | `admin-purchases.test.ts` (tomt läge, perioder, äldre paket utan känt pris, admin- och testköp, bara SELECT), `purchases/route.test.ts` (401 och 403 läser aldrig köpen, inga e-postadresser i loggen), `purchases-card.test.tsx` |
| D3. Frusna mått | «Gästbyggen» och «Gäständringar» är borta från `/admin/statistik`, och `getAnalyticsStats` läser inte längre `guest_usage`. Ingen kod har skrivit tabellen sedan användningsdebiteringen (#954). Tabellen finns kvar och syns som förut under Data & lagring. | `analytics.stats.test.ts`, `statistik-section.test.tsx` |

## Risk

- Ett bygge räknas på kontot som byggde. När ett kampanjkonto sparas flyttas
  projekten men byggena står kvar på kampanjkontot, så kundens eget konto kan
  stå som «inte byggt» i tratten.
- Konton som skapats i admin (`/admin/anvandare`) har vanliga adresser och
  räknas som frivilligt registrerade, precis som i H17. Bara adresserna i
  `ADMIN_EMAILS`, `SUPERADMIN_EMAIL` och `TEST_USER_EMAIL` utesluts.
- Kronor sparas inte per köp. «ca» är paketets pris i dag inklusive moms.
  Ett konfigurerat Stripe-pris som avviker, rabatter och återbetalningar syns
  inte. Stripe är facit för pengarna.
- Webhooken skiljer inte på test- och liveläge för creditköp. Ett testköp i
  en miljö med testnycklar syns därför som ett köp där.
- Kampanjkonton kan inte köpa credits (checkout nekar dem), så kampanjgruppens
  köprad är alltid 0. Köpet sker från kundens eget konto.
