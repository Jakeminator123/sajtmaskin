# Fas två: kvitto och överlämning

Status: active (previewleveransen inte accepterad: pilotbyggena är inte körda; fas två inte klar; inget på `master`)
Skrivet 2026-12-14 som slutkvitto för avslutningsomgången, mot `preview`
`04f558aef` (efter #2284) med öppna PR:ar avlästa på GitHub samma kväll.
Läget per rad är prövat mot koden, bugglistan och PR:ernas granskningar; där
bara samordnarens körlogg utanför repot (`C:\Users\jakem\dev\samlad-plan-korning\`)
är stöd står «körlogg». Äldre versioner av filen finns i git.

Nästa agent fortsätter härifrån utan chatthistorik. Planerna är ägarens
dokument 02, 05, 06 och 07 i `Desktop\granskning-sajtmaskin` (utanför repot).
Besluten står i [beslutsregistret](../../../decisions/README.md), felen i
[bugglistan](../../../../BUG-SWARM-BACKLOG.md).

## 1. Tre lägen

| Läge | Svar | Vad som saknas |
|---|---|---|
| Previewleveransen accepterad | **Nej** | Pilot 1 och pilot 2 är inte körda (avsnitt 5). Kriterium 3 och 6 och delar av 1 och 7 i avslutslistan väntar på öppna PR:ar (avsnitt 2) |
| Hela fas två klar | **Nej** | Allt ovan, plus PR E (`SM-223`, `SM-231`), de uppskjutna raderna i avsnitt 4, mejlvägarnas prov (B2) och mätningen av kundresan (K6) |
| Redo för produktion | **Nej** | Promote bara på ägarens ord; därefter checklistan i avsnitt 6. `origin/master` står på `cd44711aa` (#2208, 2026-12-12) |

## 2. Låst avslutslista (ägarbeslut 2026-12-14 cirka 14:00)

| # | Kriterium | PR och merge-SHA | Läge |
|---|---|---|---|
| 1 | Kundens första skiss via Alina, genom ytan | #2278 `a2efbb721`, #2283 `272ab13a5`; #2285 öppen | Kod mergad; #2285 rättar licensregeln (F1, påverkan 3) och startskissens sidantal och färgläge (F2, påverkan 2) före pilot 2. Inte visat med en riktig fråga till Alina |
| 2 | Mejlunderlaget når bygget | #2276 `d0ac908ec` | Kod mergad. Visas först i pilot 1, som väntar på ägarens besked om Hög |
| 3 | Beställda delar fungerar, galleriet inräknat | #2284 `04f558aef`; #2281 öppen | Orsaken belagd: en klickad funktion utan plats i skissen fick ingen monteringsrad. #2284 monterar den (väg A, mergad); #2281 redovisar vad som renderas (öppen). Visas i pilot 2 |
| 4 | Aktuellt skisskvitto | #2263 `ead128a16`, #2279 `e63d72141` | **Klart i koden.** Ändrade filer ger «Behöver kontrolleras igen» |
| 5 | Effektbrytaren | #2275 `2c3aef676` | **Klart.** Brytarprovet 13:30 (körlogg): av och på utan modellanrop, 0 credits, läget står kvar efter omladdning |
| 6 | Skydd mot kapade beställningar (del I) | #2286 öppen | En för stor order avvisas hel. Inte granskad |
| 7 | Betalnings- och kostnadsskydd | #2273 `fd7452135`, #2274 `31afac822`, #2277 `11fa8855f`; #2280 öppen; PR E inte startad | Delvis: se avsnitt 4 |

## 3. PR:ar 2026-12-14

Mergade till `preview` (alla med oberoende granskning och grön CI enligt
kommentarerna på PR:erna):

| PR | Merge-SHA | Innehåll |
|---|---|---|
| #2228 | `ea89b226a` | Alinas adminlabb och registerbibliotek |
| #2243, #2251, #2252 | `525793d35`, `2d2b0bd6a`, `5b242eaf5` | Bekräftat byggunderlag (L2 A, C, B) |
| #2244, #2249 | `6bf44f501`, `bb8c9d205` | Kostnadstaken, `SM-201`, `SM-214`, `SM-215` |
| #2245 | `1ad287f32` | Effektbrytarens server (H1) |
| #2246 | `d767871c2` | Reparationsvägarna, `SM-198`, `SM-199` |
| #2247, #2248, #2250 | `65addacc9`, `ff710660c`, `27f226b56` | Katalog, bekräftade val, valmodellen (J, K, L) |
| #2254 | `e35e6f98b` | Betalresterna, `SM-224` |
| #2255, #2269 | `5657b3adb`, `b486e45f5` | Startytan (M) och uppföljningen |
| #2256, #2257, #2260, #2261, #2262, #2270 | `8f8cd199c`, `fdd4309cf`, `27ae98e33`, `dcdbf6e21`, `2d63055a2`, `cf26200f5` | Skissen till bygget (L4 D, E, F) och resterna |
| #2259 | `7465f88e0` | Alina i förberedelsen (N) |
| #2253 | `2edc43f6a` | Spärrlistan per mejladress |
| #2258 | `543eb22f7` | Bugglistan F-01 till F-30 |
| #2271 | `b62653a37` | Studios protokollfel fryses inte som saknad källa |
| #2273 | `fd7452135` | `SM-228`, prisbyte med samma antal credits |
| #2263 | `ead128a16` | Skisskvittot (G) |
| #2274 | `31afac822` | `SM-196`, `SM-206` (delvis), `SM-208`, `SM-211`, `SM-221` |
| #2275 | `2c3aef676` | Effektbrytaren i kortet (H2), arbetskortet (fynd 9) |
| #2277 | `11fa8855f` | Prisbytet mot Postgres, publiceringsspärren 360 s |
| #2278 | `a2efbb721` | Alinas egen inställning i förberedelsen |
| #2279 | `e63d72141` | Kvittot bundet till kontrollerade filer (N4) |
| #2276 | `d0ac908ec` | Del O: mejlkundens förifyllnad och spärren `preparation_unsupported_entry` |
| #2283 | `272ab13a5` | Alinas första skiss från tomt utkast |
| #2284 | `04f558aef` | Monteringsrad för bekräftad funktion (väg A) |

Öppna (avläst på GitHub innan push; se PR:en för senare läge):

| PR | Head | Innehåll | CI | Granskning |
|---|---|---|---|---|
| #2281 | `05cb77b9b` | Renderad kontroll (L4-kontraktet §5 B) | Röd eller pågår | Ingen |
| #2285 | `52e4547b7` | Alinas uppföljning F1, F2 | Röd eller pågår | Ingen |
| #2280 | `30818ea3c` | PR C: `SM-226`, `SM-202`, `SM-195`, `SM-204`, effektlistan | Röd (`quality-tests`) | Ingen |
| #2282 | `245ea6adb` | PR D: `SM-216`–`SM-219`, `SM-225`, `SM-230`, del av `SM-190` | Röd (`quality-tests`) | Ingen |
| #2286 | `c02675b05` | Del I | Röd | Ingen |
| #2272 | – | Det här kvittot | – | – |

Dessutom #2039 (promptcache, parkerad) och fem Dependabot-PR:er (#2264–#2268).

## 4. Varje kvarvarande buggrad och blockerare

Utfall: **rättad** (PR), **i öppen PR**, **inte tillämplig**, **godtagen**
(samordnarens beslut för piloten) eller **uppskjuten** (skäl, ansvarig,
konsekvens för piloten). Ansvarig för allt uppskjutet är nästa agent om inget
annat står. Påverkan 1–5.

### Betalning och kostnad

| Id | Påverkan | Utfall | Skäl och konsekvens för piloten |
|---|---|---|---|
| `SM-228` | 2 | Rättad, #2273 | – |
| Prisbyte med samma credits | 2 | Rättad, #2273 och #2277 | – |
| Studios «not found» | 2 | Rättad, #2271 | – |
| `SM-196`, `SM-208`, `SM-211`, `SM-221` | 1–2 | Rättade, #2274 | – |
| `SM-212` | 1 | Inte tillämplig | Granskningen av #2274 visade vägen onåbar; raden stängs i PR E |
| `SM-226`, `SM-202`, `SM-195`, `SM-204`, effektlistan (`changeNotApplied`) | 2 | I öppen PR, #2280 | Mergas inte: piloterna gör ingen reparation eller följdändring, ingen följd |
| `SM-225` | 1 | I öppen PR, #2282 | – |
| `SM-223` | 2 | Uppskjuten till PR E | Ägarbeslutet 11:40 (internt omtagsskydd) är inte byggt. Piloten kör ingen deployreparation; risken är vår kostnad |
| `SM-231` | 2 | Uppskjuten till PR E | F1 ur granskningen av #2274: en senare underkänd kontroll återbetalar också kundens avbrutna reparation på plats. Id:t är reserverat; raden förs in i bugglistan av PR E (nästa lediga blir då `SM-232`). Piloten avbryter ingen reparation |
| Manuella reparationens återlämning | 1 | Uppskjuten till PR E | Gratisbokningen lämnas tillbaka vid kastat fel också efter sparad reparation (`[chatId]/repair/route.ts`); vår kostnad, ingen kundeffekt |
| `SM-206` (rest) | 1 | Uppskjuten | En markör utan `user_id` kan inte återöppnas av admin |
| `SM-192` | 2 | Uppskjuten | Kräver migrering och DB-mandat; träffar bara vid databasavbrott direkt efter en fällning |
| `SM-193` | 1 | Uppskjuten till promote | Engångsskript (DB-besked) eller beslut att låta övergången gå; gäller bara versioner byggda före släppet |
| `SM-194` | 1 | Uppskjuten | Kräver schemalagd sopning (arkitekturbeslut); kunden kan köra om |
| `SM-093` | 2 | Uppskjuten | Kräver tak för `superseded`; en version kan stå `pending` men ingen debiteras |
| `SM-178` | 2 | Uppskjuten | Latent: grinden är på i alla miljöer |
| `SM-205`, `SM-210` | 1 | Uppskjutna | Kräver beslut (lås, efterdebitering); båda till kundens fördel eller marginella |
| `SM-222` | 1 | Uppskjuten | Text i deployreparationen; ingen deployreparation i piloten |
| `SM-167`, `SM-197`, `SM-203`, `SM-207`, `SM-213`, `SM-220` | 1 | Godtagna för piloten | Samordnarens beslut; raderna står kvar öppna |

### Övriga blockerare

| Id | Påverkan | Utfall | Skäl och konsekvens för piloten |
|---|---|---|---|
| F22 | 2 | Rättad på preview | Ägarbeslut 11:40; Vercel Preview `false` (avsnitt 7). Development och Production orörda |
| Fynd 9, arbetskortet | 3 | Rättad, #2275 | Verifierat i brytarprovet |
| Klickad funktion som bara fil | 3 | Rättad i #2284 (montering); redovisningen i öppen PR #2281 | Pilot 2 visar om galleriet monteras |
| `SM-216`, `SM-217`, `SM-218`, `SM-219` (koden), `SM-230`, `SM-190` (snabbändringen) | 1–2 | I öppen PR, #2282 | `SM-217` kan tappa text vid omladdning under laddning; piloterna laddar inte om |
| `SM-190` (följdflödet) | 2 | Uppskjuten | Pilotens företag är påhittade; ingen registergata |
| `SM-191` | 1 | Godtagen | Gäller bara flikar öppnade före #2216 |
| `SM-229` | 2 | Uppskjuten | Kräver ändring i `versions/route.ts`; ingen väg förbi grinden; piloten återställer inget |
| `SM-154` | 2 | Uppskjuten | Fem filer; testkontot har 70 credits och får därför gratistaket 8 projekt (antalet projekt på kontot inte avläst) |
| `SM-155` | 2 | Uppskjuten | Kräver migrering |
| `SM-176` | 2 | Uppskjuten | Gäller klassiska wizarden; pilot 1 går via `/q` |
| `SM-181` | 1 | Uppskjuten | Kräver hostdeploy och ny gästbild |

### Buggrader utanför fas tvås kriterier

| Id | Utfall | Skäl (ingen följd för piloten) |
|---|---|---|
| `SM-136` | Uppskjuten | Projektlistans prestanda |
| `SM-141`, `SM-142`, `SM-145` | Uppskjutna | Hostens startsida och omladdning; kräver hostdeploy |
| `SM-151`, `SM-152`, `SM-153`, `SM-179` | Uppskjutna | Texter, radbrytning, kontrast, mallord |
| `SM-165` | Uppskjuten | Kräver migrering |
| `SM-168`, `SM-169` | Uppskjutna | Interna skript |
| `SM-227` | Uppskjuten | Mailchimp-kärnan är låst; migreringsplan är ägarfråga |

Bugglistan har 46 öppna rader på `04f558aef`; alla står ovan.

### Rester ur granskningarna

| PR | Påverkan 2–3 | Påverkan 1 (samlat) |
|---|---|---|
| #2263 | – | R2–R4 |
| #2271 | T1 (2), S4 (2): Studios bestående nej med vissa ord ger 503 tills kunden tar bort delen. Godtagna | T2, S5 |
| #2273, #2277 | D1 (1–2): dör publiceringen mellan rad och Vercel-id släpps en ny, debiterad publicering in efter 360 s | F2–F4, T1–T3, D2 |
| #2274 | F1 = `SM-231` | F2, F3 |
| #2275 | Rest 2 (2): «Förhandsvisningen är klar» under en reparation med tom buss | 3, 4, 6, 7 |
| #2276 | F1 (2): spärren `preparation_unsupported_entry` träffar också klassiska lösenordsvägens projekt; inget debiteras, «Bygg direkt» fungerar | F2, F3 |
| #2278 | – | N1, N2 |
| #2279 | K1 (2): gammalt grönt i högst 60 s; K3 (2): ingen brytare på inaktuellt kort; K4 (1–2) | K5–K8 |
| #2283 | F1 (3), F2 (2): i #2285. F3 (2): äldre förslagskort kan backa skissen | F4 |
| #2284 | K1 (3): funktion utanför skissen kan i #2281 få högst «används i koden, inte kontrollerad på sidan»; godtagen (samordnaren), avläses i webbläsaren i pilot 2. K2 (2), K5 (2) | K3, K4 (1–2) |
| Brytarprovet | «Sparad som ny version» syns inte i kortet (3); brytaren liten på mobil (2); «Tona in vid scroll» syns knappt (2); `parent_version_id` pekar på v1 (2) | Omstart av förhandsvisningen vid första bytet |

Rester med påverkan 1–2 får inga egna PR:ar i omgången (ägarbeslut 14:00).
Påverkan 3 är uppskjutna till nästa agent.

## 5. Piloterna

Bygg-ja (ägaren 2026-12-14 11:07): M3 och högst två pilotbyggen på preview,
nivå Mellan, sammanlagt högst 20 USD leverantörskostnad med Alina och omtag.
Använt: M3 0,65 USD (körlogg). **Kvar: 19,35 USD.** Fler byggen kräver nytt ja.

| Pilot | Förberett i DEV (körlogg) | Kundens val | Skattning | Väntar på |
|---|---|---|---|---|
| 1, mejlvägen | Testinbjudan `kostnadsfri_pages.id = 107` («Testsalongen Pilot Ett AB»), skapad via previews `POST /api/kostnadsfri` utan sändning; länken bara i körmappen | Eget svar, mål «Skicka en fråga», stil «Redaktionell», utseende «Mörk, färger 2», bort Bokning, Hitta hit och Om oss, lägg till Vanliga frågor, «Bygg vår sajt» | Hög 1,33 USD (p90 1,71) | **Ägarfråga:** mejlvägen bygger alltid på Hög (`src/app/builder/page-controller/useQuickStartFollowup.ts:29`), bygg-jaet gäller Mellan. Körs inte förrän ägaren sagt att Hög duger |
| 2, inloggad med Alinas skiss och galleri | Testcredits +70 på testkontot `BzPBN15hhMcDaoD1TMI9e` (`transactions.id = Y9ck4tbbmc8aSVQ9bwfow`, `admin_credit`, journalförd) | Nytt projekt → «Förbered» → galleri → Alina: «Föreslå en första skiss för startsidan» → «Tillämpa» (sista kortet) → «Sparat» → Mellan → «Bekräfta och bygg» | Mellan 0,38 USD (p90 0,52) + Alina 0,03–0,08 per fråga | #2281 och #2285 mergade och driftsatta (#2284 är inne); kontrollera `alina.available` på deployen |

Mät per bygge enligt plan 07 §10: commit, revision, nivå, anrop, tid,
leverantörskostnad och kunddebitering. Kriterium 3 avläses i webbläsaren
(#2284 K1).

## 6. Kvar till produktion (efter ägarens ord om promote)

| Steg | När | Läge |
|---|---|---|
| Promote `preview` → `master` | Ägarens ord | Inte gjort. F07 steg 4 och 5 går tillsammans |
| GitHub-token: `scripts/db/encrypt-github-tokens.ts` mot PROD (torrkörning, `--apply`, torrkörning) | Först efter promote; koden före #2258 dekrypterar inte | Kört i DEV (1 rad, 0 kvar) |
| Spärrlistan: kör om bara `INSERT … SELECT … ON CONFLICT DO NOTHING` (rad 20–35 i `src/lib/db/migrations/add-kostnadsfri-mail-suppressions.sql`) mot PROD; läs dashens Render-logg tills «Spärrlistan tog inte emot alla «nej tack»» upphör | Efter promote | Migreringen körd i DEV och PROD (sidosessionens överlämning) |
| `ALINA_PREPARATION_AUDIENCE` | – | Lämnas osatt i Production (förvalet stängt, ägarbeslut) |
| `SM-193` | Vid promote | Engångsskript eller beslut |
| `SM-219`: indexet i DEV och PROD | Före promote | Koden i #2282; om indexet finns i databaserna är inte avläst |
| F23: schemalagd serveråterupptagning | Efter beslut | Inget schema i `vercel.json` |
| Gatewayns `TOOLS.md` (#2221, #2239) | Vid release från `master` | – |
| Sessioner utan lösenordets fingeravtryck | Upp till 7 dygn efter promote | Gäller tills de löper ut |

## 7. Miljö och testdata som omgången ändrat

| Ändring | Var | Återställning |
|---|---|---|
| `SAJTMASKIN_PREVIEW_PREWARM=false` | Vercel Preview (2026-12-14 11:50) | Sätt `true` |
| `ALINA_PREPARATION_AUDIENCE=accounts` | Vercel Preview (2026-12-14 13:55) | Ta bort posten (förvalet är stängt) |
| Testkonto `BzPBN15hhMcDaoD1TMI9e` med projekten från M1, M2, M3 och förberedelseproven | DEV (`users`, adress under `example.com`) | Ta bort kontot med projekt, chattar och versioner när piloterna är klara |
| Testinbjudan `kostnadsfri_pages.id = 107` | DEV | `delete from kostnadsfri_pages where id = 107`, efter pilot 1 också kampanjkonto, projekt, chatt, versioner och trattrader |
| Testcredits +70, `transactions.id = Y9ck4tbbmc8aSVQ9bwfow` | DEV | Motpost med samma tjänst (`createTransaction`) |

Posterna i Vercel är avlästa med `vercel env ls` (bara namn och miljö). Raderna
i DEV står i körloggen och är inte avlästa här.

## 8. Kriterierna B1–B10 och K1–K6

Samma metod som tidigare kvitton (helt = 1, delvis = ½, 16 kriterier): 4 helt,
11 delvis, 1 inte påbörjat = 9,5 / 16, oförändrat. Inget kriterium byter nivå:
varje delvis-kriterium har kvar en rad i avsnitt 4 eller ett ej kört prov.

| Kriterium | Läge | Provat (riktigt bygge) | Kvar |
|---|---|---|---|
| B1, B2 mejlvägarna | Helt i koden / delvis | Nej | Pilot 1 och provrecepten |
| B3 skilda händelser | Delvis | Nej | `SM-216` (#2282) |
| B4 krav följer UI → sida | Delvis | M1, M2, M3 (körlogg) | `SM-217` (#2282); mejlvägen |
| B5 inga dubbla projekt eller kvot | Delvis | M1: andra start 409 (körlogg) | `SM-154`, `SM-155`, `SM-176` |
| B6 bransch i båda repona | Helt | Tester | JakobScrape saknar CI |
| B7 uttrycklig funktion syns | Delvis | M1, M2: galleriet bara fil; M3: kvittot visar det | #2281, pilot 2; `SM-218` (#2282) |
| B8 en sida förval | Helt | M2, M3 | Mejlvägen |
| B9 verifierade kontaktuppgifter | Delvis | Nej | `SM-190`, `SM-191` |
| B10, K4 debitering och kvot | Delvis | Gratisversioner i M1–M3; inget fel- eller betalfall live | Avsnitt 4; pilot 2 är första betalda bygget |
| K1 körnings-id | Delvis | Nej | Kedjan inte mätt |
| K2 egenkostnad | Delvis | Kostnad per fas avläst i M1–M3 (körlogg) | `SM-207` godtagen |
| K3 modell och nivå fryses | Helt för nya rader | – | Alinas standardväg `unknown` |
| K5 startkrav och paketvärde | Delvis | Nej | Kalibrering |
| K6 hela kundresan | Inte påbörjat | Nej | Mät efter piloterna |

## 9. Nästa uppgifter, i ordning

1. Läs PR-läget på nytt (`gh pr list`, `git log origin/preview`): avsnitt 3 är
   en avläsning.
2. Merga i den här ordningen, var och en efter oberoende granskning på exakt
   head och grön CI: #2281 → #2285 → #2280 → #2282 → #2286.
3. Fråga ägaren en gång om Hög duger för pilot 1 (avsnitt 5).
4. Pilot 2 när #2281 och #2285 är driftsatta; pilot 1 efter ägarens
   svar. Inom 19,35 USD, Mellan.
5. PR E: `SM-223`, `SM-231` (för in raden), installfel ur taket tio och ett
   internt omtagsskydd enligt ägarbeslutet 11:40, stäng `SM-212`, manuella
   reparationens återlämning.
6. Påverkan 3 ur avsnitt 4: #2284 K1, brytarprovets «Sparad som ny version».
7. Uppskjutna rader i avsnitt 4 i påverkansordning: `SM-229`, `SM-154`,
   `SM-093`, `SM-176`, `SM-178`, `SM-190` (följdflödet), `SM-222`.
8. Ta bort testdata i avsnitt 7 efter piloterna; ta bort mergade arbetsträd
   med `npm run worktree:remove`.
9. Skriv om det här kvittot med piloternas utfall. Promote och avsnitt 6 bara
   på ägarens ord.

## 10. Läs först

1. Det här kvittot.
2. [Bugglistan](../../../../BUG-SWARM-BACKLOG.md) och `npm run check:bug-backlog`.
3. [Beslutsregistret](../../../decisions/README.md): raderna 2026-12-14 och
   [Öppna frågor till ägaren](../../../decisions/README.md#öppna-frågor-till-ägaren).
4. [`llm-pipeline.md`](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse).
5. [Provrecepten](../../../runbooks/provrecept-mejlvagar.md).
6. Körloggen utanför repot: `C:\Users\jakem\dev\samlad-plan-korning\PLAN.md`,
   `BETALFALL.md`, `prov\pilot-1\PLAN.md`, `prov\pilot-2\PLAN.md`.
