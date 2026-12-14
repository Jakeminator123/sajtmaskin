# Fas två: kvitto och överlämning

Status: active (previewleveransen inte accepterad: inga pilotbyggen i omgången; fas två inte klar; inget på `master`)
Skrivet 2026-12-14 som slutkvitto för avslutningsomgången, mot `preview`
`fcba2dc0c` (efter #2280), avläst på GitHub cirka 15:45 lokal tid. Omgången
avslutades på ägarens ord utan pilotbyggen. Handoff för omgången:
`20261214T134625907Z-7fbef27ca358` (skriven före #2280 och det här kvittots
merge; kvittot gäller där de skiljer sig).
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
| Previewleveransen accepterad | **Nej** | Inga pilotbyggen körs i omgången (ägarens ord); de är nästa agents första uppgift (avsnitt 5). All kod för den låsta avslutslistan är mergad utom PR E (kriterium 7) |
| Hela fas två klar | **Nej** | Allt ovan, plus PR E (`SM-223`, `SM-231`), de uppskjutna raderna i avsnitt 4, mejlvägarnas prov (B2) och mätningen av kundresan (K6) |
| Redo för produktion | **Nej** | Promote bara på ägarens ord; därefter checklistan i avsnitt 6. `origin/master` står på `cd44711aa` (#2208, 2026-12-12) |

## 2. Låst avslutslista (ägarbeslut 2026-12-14 cirka 14:00)

| # | Kriterium | PR och merge-SHA | Läge |
|---|---|---|---|
| 1 | Kundens första skiss via Alina, genom ytan | #2278 `a2efbb721`, #2283 `272ab13a5`, #2285 `277409ef1` | **Klart i koden**: licensregeln med versaler och befintlig del fryst som `none` (F1), startskissens sidantal och färgläge (F2). Inte visat med en riktig fråga till Alina |
| 2 | Mejlunderlaget når bygget | #2276 `d0ac908ec` | Kod mergad. Visas först i pilot 1, som väntar på ägarens besked om Hög |
| 3 | Beställda delar fungerar, galleriet inräknat | #2284 `04f558aef`, #2281 `85e73d735` | **Klart i koden.** Orsaken belagd: en klickad funktion utan plats i skissen fick ingen monteringsrad. #2284 monterar den (väg A). #2281 (renderad kontroll) fick FIX FIRST på `05cb77b9b` (B1 rött test i CI; B2 två delar från samma bibliotekskomponent utan delmarkörer blev båda «Finns på sidan»); deltagranskningen på `14e6bc28d` sa MERGE (B1, B2 och K3 stängda). Inte visat i ett riktigt bygge: visas i pilot 2 |
| 4 | Aktuellt skisskvitto | #2263 `ead128a16`, #2279 `e63d72141` | **Klart i koden.** Ändrade filer ger «Behöver kontrolleras igen» |
| 5 | Effektbrytaren | #2275 `2c3aef676` | **Klart.** Brytarprovet 13:30 (körlogg): av och på utan modellanrop, 0 credits, läget står kvar efter omladdning |
| 6 | Skydd mot kapade beställningar (del I) | #2286 `2f4cf59b6` | **Klart i koden.** En för stor agentorder avvisas med 422 före bokning och debitering, ingen kapning. Granskad MERGE |
| 7 | Betalnings- och kostnadsskydd | #2273 `fd7452135`, #2274 `31afac822`, #2277 `11fa8855f`, #2280 `fcba2dc0c`; PR E inte startad | Delvis. #2280 rättar `SM-226`, `SM-202`, `SM-204` och effektlistan; `SM-195` är bara delvis rättad och står öppen. Det interna omtagsskyddet (PR E) är inte byggt. Se avsnitt 4 |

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
| #2285 | `277409ef1` | Alinas uppföljning F1, F2 |
| #2286 | `2f4cf59b6` | Del I: för stor agentorder avvisas med 422 |
| #2282 | `b28380b5e` | PR D: `SM-216`–`SM-219`, `SM-225`, `SM-230`, snabbändringsdelen av `SM-190` |
| #2281 | `85e73d735` | Renderad kontroll (L4-kontraktet §5 B); deltagranskad efter FIX FIRST |
| #2280 | `fcba2dc0c` | PR C: `SM-226`, `SM-202`, `SM-204`, effektlistan; `SM-195` delvis; för in `SM-231` och `SM-232`; deltagranskad efter FIX FIRST |

Öppet efter omgången: bara det här kvittot (#2272), #2039 (promptcache,
parkerad) och fem Dependabot-PR:er (#2264–#2268).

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
| `SM-226`, `SM-202`, `SM-204`, effektlistan (`changeNotApplied`) | 2 | Rättade, #2280 | Rester F3, F4 (1) |
| `SM-195` | 1 | Öppen, delvis rättad i #2280; kräver ägarbeslut ihop med `SM-194` | #2280 stänger den inte: två tomma anrop på en `repair_available`-version ger fortfarande `rejected`, och `/quality-gate` prövar inte versionens läge. Kräver egen API-klient; ingen följd för piloten |
| `SM-232` | 2 | Uppskjuten (raden införd av #2280) | En snabbändring (`quick_edit`) ger en kopia utan markör och kvitto, så versionens reparationstak blir nytt per snabbändring (`waived-version-repair.ts:82-94`). Ingen regression; piloterna gör ingen snabbändring före reparation |
| `SM-225` | 1 | Rättad, #2282 | – |
| `SM-223` | 2 | Uppskjuten till PR E | Ägarbeslutet 11:40 (internt omtagsskydd) är inte byggt. Piloten kör ingen deployreparation; risken är vår kostnad |
| `SM-231` | 2 | Uppskjuten till PR E (raden införd av #2280) | F1 ur granskningen av #2274: en senare underkänd kontroll återbetalar också kundens avbrutna reparation på plats. Bugglistans kontroll tillåter ingen lucka, så #2280 för in både `SM-231` och `SM-232`; nästa lediga blir `SM-233`. Piloten avbryter ingen reparation |
| Manuella reparationens återlämning | 1 | Uppskjuten till PR E | Gratisbokningen lämnas tillbaka vid kastat fel också efter sparad reparation (`[chatId]/repair/route.ts`); vår kostnad, ingen kundeffekt |
| `SM-206` (rest) | 1 | Uppskjuten | En markör utan `user_id` kan inte återöppnas av admin |
| `SM-192` | 2 | Uppskjuten | Kräver migrering och DB-mandat; träffar bara vid databasavbrott direkt efter en fällning |
| `SM-193` | 1 | Uppskjuten till promote | Engångsskript (DB-besked) eller beslut att låta övergången gå; gäller bara versioner byggda före släppet |
| `SM-194` | 1 | Uppskjuten, ägarbeslut ihop med `SM-195` | Kräver schemalagd sopning (arkitekturbeslut); kunden kan köra om |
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
| Klickad funktion som bara fil | 3 | Rättad i #2284 (montering) och #2281 (redovisningen) | Pilot 2 visar om galleriet monteras |
| `SM-216`, `SM-217` | 2 | Rättade, #2282 | – |
| `SM-218` | 2 | Rättad med rest, #2282 | K2: fraser utan skiljetecken ger ingen Cal.com-beställning |
| `SM-230` | 2 | Rättad med rest, #2282 | K1 (2): raden lyfts också på `succeeded`, bör bara ske på `promoted` |
| `SM-219` | 1 | Rättad i koden, #2282 | Indexet skapas i `db-init.mjs`; om det finns i DEV och PROD läses av före promote (avsnitt 6) |
| `SM-190` (snabbändringen) | 2 | Rättad med rest K3, #2282 | – |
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

Bugglistan har 39 öppna rader på `fcba2dc0c` (`SM-216`–`SM-219`, `SM-225` och `SM-230` pensionerades i #2282; `SM-202`, `SM-204` och `SM-226` i #2280, som också förde in `SM-231` och `SM-232`); alla står ovan, och nästa lediga id är `SM-233`.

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
| #2283 | F1 (3), F2 (2): rättade i #2285. F3 (2): äldre förslagskort kan backa skissen | F4 |
| #2284 | K1 (3): en funktion utanför skissen har ingen förväntad del, så den renderade kontrollen kan aldrig säga «Finns på sidan» om den; minsta ändring: planen ger den en egen förväntad del på startsidan (2–3 filer). Uppskjuten; galleriet avläses i webbläsaren i pilot 2. K2 (2): «at least one of» godkänner `ThemeProvider` ensam. K5 (2): `/q`-val blir text, ingen monteringsrad via förberedelsen | K3, K4 (1–2) |
| #2285 | R1 (2): en del frusen som `none` namnges fortfarande i byggordern och som markör (`compile.ts:96`, `:107-110`), utan kod | R2 |
| #2286 | R1 (2): kundtexten i felkortet är skriven till Alina; R2 (2): Alina får verktygsfelet först vid kundens nästa tur | R3, R4 |
| #2282 | K1 (2) och K2 (1–2): se `SM-230` och `SM-218` ovan | K3–K5 |
| #2280 | F2 = `SM-232` | F3, F4 |
| #2281 | K10 (2): en del av modaltyp som har markör i koden men aldrig renderas visar «Visas när besökaren öppnar den, inte kontrollerad på sidan» i stället för «Saknas på sidan»; bibliotekets «lightbox»-gallerier räknas som modal (`SketchReceiptCard.tsx:103`, `alina-library/sketch/effects.ts:304`). Inget falskt grönt, märket förblir gult. Läs galleriet i webbläsaren i pilot 2 | K4–K9 |
| Brytarprovet | «Sparad som ny version» syns inte i kortet (3); brytaren liten på mobil (2); «Tona in vid scroll» syns knappt (2); `parent_version_id` pekar på v1 (2) | Omstart av förhandsvisningen vid första bytet |

Alla rester ovan är uppskjutna; ingen blockerar previewleveransen. Rester med
påverkan 1–2 får inga egna PR:ar i omgången (ägarbeslut 14:00); påverkan 3
ligger hos nästa agent.

## 5. Piloterna

Bygg-ja (ägaren 2026-12-14 11:07): M3 och högst två pilotbyggen på preview,
nivå Mellan, sammanlagt högst 20 USD leverantörskostnad med Alina och omtag.
Använt: M3 0,65 USD (körlogg). **Kvar: 19,35 USD.** Fler byggen kräver nytt ja.
Omgången avslutades på ägarens ord utan pilotbyggen; piloterna är nästa
agents första uppgift. Riktiga mejl, byggen utöver de två och promote kräver
ägarens ord; testinbjudan nedan är skapad utan sändning.

| Pilot | Förberett i DEV (körlogg) | Kundens val | Skattning | Väntar på |
|---|---|---|---|---|
| 1, mejlvägen | Testinbjudan `kostnadsfri_pages.id = 107` («Testsalongen Pilot Ett AB»), skapad via previews `POST /api/kostnadsfri` utan sändning; länken bara i körmappen | Eget svar, mål «Skicka en fråga», stil «Redaktionell», utseende «Mörk, färger 2», bort Bokning, Hitta hit och Om oss, lägg till Vanliga frågor, «Bygg vår sajt» | Hög 1,33 USD (p90 1,71) | **Ägarfråga:** mejlvägen bygger alltid på Hög (`src/app/builder/page-controller/useQuickStartFollowup.ts:29`), bygg-jaet gäller Mellan. Körs inte förrän ägaren sagt att Hög duger |
| 2, inloggad med Alinas skiss och galleri | Testcredits +70 på testkontot `BzPBN15hhMcDaoD1TMI9e` (`transactions.id = Y9ck4tbbmc8aSVQ9bwfow`, `admin_credit`, journalförd) | Nytt projekt → «Förbered» → galleri → Alina: «Föreslå en första skiss för startsidan» → «Tillämpa» (sista kortet) → «Sparat» → Mellan → «Bekräfta och bygg» | Mellan 0,38 USD (p90 0,52) + Alina 0,03–0,08 per fråga | Previewdeployen ska bära `85e73d735` eller senare (#2281, #2284 och #2285 är inne); kontrollera `alina.available` på deployen |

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
| `SM-219`: indexet i DEV och PROD | Före promote | Koden i #2282 (`db-init.mjs`); läs av om indexet finns i databaserna |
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
| B3 skilda händelser | Delvis | Nej | `SM-216` rättad i #2282; inget prov |
| B4 krav följer UI → sida | Delvis | M1, M2, M3 (körlogg) | Mejlvägen (`SM-217` rättad i #2282) |
| B5 inga dubbla projekt eller kvot | Delvis | M1: andra start 409 (körlogg) | `SM-154`, `SM-155`, `SM-176` |
| B6 bransch i båda repona | Helt | Tester | JakobScrape saknar CI |
| B7 uttrycklig funktion syns | Delvis | M1, M2: galleriet bara fil; M3: kvittot visar det | Pilot 2; #2284 K1 och #2281 K10; `SM-218`-resten K2 |
| B8 en sida förval | Helt | M2, M3 | Mejlvägen |
| B9 verifierade kontaktuppgifter | Delvis | Nej | `SM-190`, `SM-191` |
| B10, K4 debitering och kvot | Delvis | Gratisversioner i M1–M3; inget fel- eller betalfall live | Avsnitt 4; pilot 2 är första betalda bygget |
| K1 körnings-id | Delvis | Nej | Kedjan inte mätt |
| K2 egenkostnad | Delvis | Kostnad per fas avläst i M1–M3 (körlogg) | `SM-207` godtagen |
| K3 modell och nivå fryses | Helt för nya rader | – | Alinas standardväg `unknown` |
| K5 startkrav och paketvärde | Delvis | Nej | Kalibrering |
| K6 hela kundresan | Inte påbörjat | Nej | Mät efter piloterna |

## 9. Nästa uppgifter, i ordning

1. **Piloterna** (avsnitt 5), inom 19,35 USD: pilot 2 först, när
   previewdeployen bär `85e73d735` eller senare; pilot 1 först
   efter ägarens besked om Hög (fråga en gång). Läs PR-läget på nytt
   (`gh pr list`, `git log origin/preview`) innan: avsnitt 3 är en avläsning,
   och kvittot är skrivet mot `fcba2dc0c`.
2. Inga egna PR:ar är öppna efter omgången. JakobScrapes mergade grenar och
   arbetsträd (PR #40–#42) är inte städade: gör det från en session öppnad i
   det repot.
3. Ägarbeslut om `SM-194` och `SM-195` tillsammans.
4. `SM-232` i påverkansordning med raderna i punkt 7.
5. PR E: `SM-223`, `SM-231` (raden finns efter #2280), installfel ur taket tio och ett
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
