# Fas två: kvitto och överlämning

## Uppföljning 16 december 2026

Senast verifierade preview före kopplingen till Fri text är `d739bcd61`.
Avsnitten från 14 december nedan beskriver den omgången, inklusive dess
kostnadstak och testkonton. De är inte en ny beställning av pilotbyggen.

| Ändring sedan pilotomgången | Vad som har kontrollerats |
|---|---|
| #2298–2299 | Buildern ersätter en gammal projektreferens vid 404. Alina kan läsa publika sidor och söka i Förbered. |
| #2300–2301 | Galleri, kontakt, ankarlänkar och skisskvitto har följts upp. Kontrollera alltid den visade versionen mot kvittot, även när alla delar har en markering. |
| #2302–2304 | Kunden kan godkänna bilder och välja huvudbild. DG97-provet gav fyra valda bilder och kvitto för sex av sex delar. Kod via shadcn MCP är ett underlag. Kontrollera faktiskt använd komponent separat. |
| #2305 | I lokal jämförelse av samma DG97-version visades hela bildens bredd vid 390 px mot tidigare 32 %. Adressvalet provades på preview med simulerad lagring. Gatuadresser tolkas ur text och behöver kundens kontroll. |

**Fri text.** På den här basen visade startsidans väg bara «Skapa första
utkastet». Förbered syntes vid direkt ingång i buildern. Ändringen erbjuder
«Bygg direkt» och «Gör en skiss med Alina» för Fri text. Bara ett uttryckligt
skissval ska ställa första frågan. Prova från startsidan och följ text,
tillämpad skiss, huvudbild, adress, sparad version och kvitto till mobil och
dator. Kontrollera också den direkta vägen utan att starta ett andra betalbygge.

**Återstår.** Ägarens acceptans, mejlvägens bortval och galleriets placering
i det faktiska resultatet behöver fortsatt uppföljning. Prioritera `SM-233`
(omtagsskydd efter återbetalning) och `SM-093` (väntande version vid återupptagning)
före bredare användning. Båda är öppna kodfynd i bugglistan. Produktion är
ett separat beslut.

## Ursprungligt kvitto 14 december 2026

Status: active (previewleveransen: alla sju kriterier mergade; 1–4 visade i pilotbyggen med anmärkningar vars rättningar (#2291:s bortval, #2292) inte är visade i ett bygge, 5 i brytarprovet, 6–7 bara testade; ägaren mäter själv innan han accepterar; fas två inte klar; inget på `master`)
Skrivet 2026-12-14 efter piloterna, mot `preview` `e906c2124` (efter #2290 och
#2292), avläst på GitHub cirka 18:50 lokal tid. Tre pilotbyggen är körda
(pilot 2, pilot 1 och ett omtag av pilot 2). Handoffen för omgången publiceras
efter det här kvittots merge (`npm run handoff:list`); den förra är
`20261214T144318289Z-0a4ed3350842`. Kvittot gäller där de skiljer sig.
Läget per rad är prövat mot koden, bugglistan, PR:ernas granskningar och
piloternas resultatfiler; där bara samordnarens körlogg utanför repot
(`C:\Users\jakem\dev\samlad-plan-korning\`) är stöd står «körlogg». Äldre
versioner av filen finns i git.

Nästa agent fortsätter härifrån utan chatthistorik. Planerna är ägarens
dokument 02, 05, 06 och 07 i `Desktop\granskning-sajtmaskin` (utanför repot).
Besluten står i [beslutsregistret](../../../decisions/README.md), felen i
[bugglistan](../../../../BUG-SWARM-BACKLOG.md).

## 1. Tre lägen

| Läge | Svar | Vad som saknas |
|---|---|---|
| Previewleveransen accepterad | **Väntar på ägarens egen mätning** (samordnarens bedömning: uppfyllt, med anmärkningar) | All kod för den låsta avslutslistan är mergad. Kriterium 1, 3 och 4 är visade i omtaget av pilot 2 och kriterium 2 i pilot 1, alla med anmärkningar (avsnitt 2 och 5); kriterium 5 är visat i brytarprovet. Inte visat i ett bygge: rättningarna efter sista byggena (#2291:s bortval på mejlvägen, #2292:s bildstorlek och placering, som också rättar kvittots falska «Finns på sidan» för den tomma delen) och kriterium 6 och 7, som bara är belagda med tester. Ägaren har sagt att han mäter själv |
| Hela fas två klar | **Nej** | De uppskjutna raderna i avsnitt 4, mejlvägarnas övriga prov (B2), mätningen av hela kundresan (K6) och ägarfrågorna i avsnitt 9 |
| Redo för produktion | **Nej** | Promote bara på ägarens ord; därefter checklistan i avsnitt 6. `origin/master` står på `6a3d6ebfd` (#2295, gatewayns isolering, 2026-12-14); ägarens svar samma kväll om promote: «nej, inte än» |

## 2. Låst avslutslista (ägarbeslut 2026-12-14 cirka 14:00)

| # | Kriterium | PR och merge-SHA | Läge |
|---|---|---|---|
| 1 | Kundens första skiss via Alina, genom ytan | #2278 `a2efbb721`, #2283 `272ab13a5`, #2285 `277409ef1`, #2291 `d96969a85` | **Visat i omtaget av pilot 2.** Kundens text (196 tecken) sparades i utkastet 0,18 s före frågan, och skissen kom på första frågan och handlade om rätt företag. I första pilot 2 fick Alina 0 tecken kundtext och svarade om kontots visningsnamn; rättat i #2291 |
| 2 | Mejlunderlaget når bygget | #2276 `d0ac908ec`, #2291 `d96969a85` | **Visat i pilot 1, med ett undantag som är rättat efteråt.** Alla val nådde byggordern och syns på sidan, men bortvalda «Bokning» kom tillbaka som avsnittet «Så bokar ni.». #2291 skriver bortvalen uttryckligt i byggordern («Vi har valt bort: …») och i förifyllnaden; rättningen är testad men inte visad i ett bygge (pilot 1 togs inte om) |
| 3 | Beställda delar fungerar, galleriet inräknat | #2284 `04f558aef`, #2281 `85e73d735`, #2289 `a3d39e06e`, #2292 `54a92972e` | **Visat i omtaget av pilot 2, med två anmärkningar som är rättade efteråt.** Första pilot 2 underkände kriteriet: galleriet monterades med tom bildlista och kvittot sa ändå «Finns på sidan». Efter #2289 gav omtaget 6 klickbara exempelbilder, en lightbox som öppnas och stängs (knapp, Escape), dossierns fil oförändrad och monterad en gång. Kvar i omtaget: bilden i den öppna lightboxen var 80×50 px (G1) och galleriet låg i en egen del medan skissens «Tidigare arbeten» stod tom (G2). #2292 rättar båda; mätt i webbläsare på en statisk sida (1152×720 px), inte i ett bygge |
| 4 | Aktuellt skisskvitto | #2263 `ead128a16`, #2279 `e63d72141`, #2289 `a3d39e06e`, #2292 `54a92972e` | **Visat i omtaget av pilot 2, med anmärkningar.** Efter den renderade kontrollen, och först efter en omladdning (pilot 2 F7, kvar i omtaget), sa kortet «4 av 4 delar syns på sidan». Skissens «Tidigare arbeten» (`p2`) var tom («Arbetsprover är ännu inte publicerade.») och fick ändå «Finns på sidan» (G2). #2292 lägger galleriet i den delen, men det är inte visat i ett bygge. Testat men inte visat i ett bygge: ett tomt galleri redovisas sedan #2289 som «Finns på sidan men saknar innehåll», och ändrade filer ger «Behöver kontrolleras igen» |
| 5 | Effektbrytaren | #2275 `2c3aef676`, #2287 `0519352f0` | **Klart.** Brytarprovet 13:30 (körlogg): av och på utan modellanrop, 0 credits, läget står kvar efter omladdning. #2287 gör att brytarens nya version ärver källversionens reparationstak (`SM-232`) |
| 6 | Skydd mot kapade beställningar (del I) | #2286 `2f4cf59b6` | **Klart i koden.** En för stor agentorder avvisas med 422 före bokning och debitering, ingen kapning. Granskad MERGE. Inte provat i ett bygge |
| 7 | Betalnings- och kostnadsskydd | #2273 `fd7452135`, #2274 `31afac822`, #2277 `11fa8855f`, #2280 `fcba2dc0c`, #2287 `0519352f0`, #2290 `e906c2124` | **Klart i koden.** #2290 (PR E) bygger det interna omtagsskyddet enligt ägarbeslutet 11:40: högst 3 körningar på vår bekostnad per version och 10 per konto och rullande dygn (409 `our_cost_retry_limit`), våra install- och verktygsfel räknas inte i kundens tak tio, och en byggstart nekas först när kontot haft 10 stopp på vår bekostnad i install- eller kontrollsteget på ett dygn (vakthundens fällningar av chattens senaste väntande version inräknade). Betalda byggen i piloterna debiterades rätt (avsnitt 5). Inget felfall är provat live. `SM-194` och `SM-195` avgjordes av ägaren 2026-12-14 (`SM-195` rättad, `SM-194` godtagen, avsnitt 4), och granskningens sista rest är buggraden `SM-233` (avsnitt 4) |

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
| #2272 | `73d7a03e4` | Förra kvittot och dagens beslut i registret |
| #2288 | `e12154378` | Beslutsregistrets källkolumner (rött `registry.test.ts` på `preview` efter #2272) |
| #2287 | `0519352f0` | `SM-232`: snabbändringen skriver källkvitto, så versionens reparationstak nollas inte; deltagranskad efter FIX FIRST |
| #2289 | `a3d39e06e` | Pilot 2: galleriet får exempelbilder och monteras en gång; funktion utanför skissen får egen förväntad del (#2284 K1); tomt galleri blir «saknar innehåll» (#2281 K10); deltagranskad efter FIX FIRST |
| #2291 | `d96969a85` | Piloterna: kundens text sparas före frågan till Alina, Alina håller sig till projektet, mejlvägens bortval sägs uttryckligen; deltagranskad |
| #2292 | `54a92972e` | Omtaget: exempelbilden får egen storlek (G1), galleriet läggs i skissens del om tidigare arbeten (G2) |
| #2290 | `e906c2124` | PR E: omtagsskyddet på vår bekostnad, installfel ur taket tio, tidsbudgeten vårt fel, `SM-223`, `SM-231`, manuella reparationens återlämning, `SM-212` stängd; fyra granskningsrundor (B1, B1b, T1, T1b stängda), för in `SM-233` via det här kvittots PR |

Öppet efter omgången: bara det här kvittots PR, #2039 (promptcache, parkerad)
och fem Dependabot-PR:er (#2264–#2268).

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
| `SM-212` | 1 | Inte tillämplig, raden stängd i #2290 | Granskningen av #2274 visade vägen onåbar |
| `SM-226`, `SM-202`, `SM-204`, effektlistan (`changeNotApplied`) | 2 | Rättade, #2280 | Rester F3, F4 (1) |
| `SM-195` | 1 | Rättad på ägarbeslutet 2026-12-14, #2294 `629512fce` (delvis redan i #2280), raden stängd | Ett tomt `/repair` (sammanhanget namnger inget fel) och ett direkt `/quality-gate` på en `repair_available`-version svarar 409 `repair_awaiting_acceptance` före kostnadskontrollen, leasen och varje skrivning: inget utslag, versionen orörd. Läget prövas igen under leasen. En reparation med sammanhang körs som förut. Testat i rutternas tester, inte provat mot databas. Rester ur granskningen (påverkan 1): F3-flödet «Bygg integrationer» visar vid 409 sin gamla text i stället för serverns (K2), och OpenClaws felsökningsverktyg kan få «unknown» när det kör grinden efter sin egen reparation (K3; om det alls slår till är inte belagt) |
| `SM-232` | 2 | Rättad, #2287 | Snabbändringen (också effektbrytaren) skriver ett källkvitto i samma transaktion, så kopian räknas i källversionens grupp. Ingen migrering. Rester R1, R3 (1) |
| `SM-225` | 1 | Rättad, #2282 | – |
| `SM-223` | 2 | Rättad, #2290 | Det interna omtagsskyddet: 3 körningar på vår bekostnad per version, 10 per konto och rullande dygn, 409 `our_cost_retry_limit` före fixern. Inte provat live |
| `SM-231` | 2 | Rättad, #2290 | En senare underkänd kontroll återbetalar inte längre kundens avbrutna reparation på plats. Rest R5 (1): ett kantfall där anteckningen skrivs före första avräkningen |
| Manuella reparationens återlämning | 1 | Rättad, #2290 | – |
| Våra install- och verktygsfel och kundens tak tio | 3 | Rättad, #2290 | Ägarbeslutet 11:40: felen räknas inte i kundens tak. Samordnarens beslut på granskningen: de räknas i stället i det interna skyddet, och en ny byggstart nekas när kontot haft 10 stopp på vårt install- eller kontrollsteg på ett dygn (utan gräns gav ett eget `preinstall` gratis byggen). En kund kan därmed stängas ute i upp till 24 h vid ett långt avbrott hos oss; admin öppnar med `consumed_at` på kontots `our-cost-run`-rader |
| `SM-233` | 3 | Uppskjuten (raden införd av det här kvittots PR) | T1c ur sista granskningen av #2290, fanns före PR:n: en ersatt väntande version återbetalas av vakthunden utan att räknas i omtagsskyddet. Kunden låter ett bygge hänga, startar nästa och anropar `readiness?versionId=` (eller `version-status`) för det förra; takten skattas till 4–10 gratisbyggen i timmen, inte provat. Minsta rättning: räkna också ersatta väntande rader i integrationsläget, eller återbetala dem inte. Piloterna berörs inte; risken är vår kostnad |
| `SM-206` (rest) | 1 | Uppskjuten | En markör utan `user_id` kan inte återöppnas av admin |
| `SM-192` | 2 | Uppskjuten | Kräver migrering och DB-mandat; träffar bara vid databasavbrott direkt efter en fällning |
| `SM-193` | 1 | Uppskjuten till promote | Engångsskript (DB-besked) eller beslut att låta övergången gå; gäller bara versioner byggda före släppet |
| `SM-194` | 1 | Godtagen som den är (ägarbeslut 2026-12-14), raden stängd | En version som reparationsrutten fällt utan utslag stängs inte av sig själv; kunden kan köra `/quality-gate` eller `/repair` igen för utslaget och återbetalningen. Ingen schemalagd sopning byggs |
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
| Klickad funktion som bara fil | 3 | Rättad i #2284, #2281, #2289 och #2292 | Visat i omtaget av pilot 2: galleriet monterat med 6 bilder och fungerande lightbox. #2292 (storlek och placering) är inte visad i ett bygge |
| Kundens text nådde inte Alina; Alina svarade om ett annat namn | 3 | Rättad, #2291 | Visat i omtaget. Orsaken var inget läckage mellan kunder: Alina fick testkontots visningsnamn och ingen projekttext (utredningen i körmappen, `prov\pilot-2\ALINA-MINNE-UTREDNING.md`) |
| Mejlvägens bortval kom tillbaka | 3 | Rättad, #2291 | Testad, inte visad i ett bygge |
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

Bugglistan har 36 öppna rader efter det här kvittots PR (`SM-232` pensionerades i #2287; `SM-212`, `SM-223` och `SM-231` i #2290; `SM-233` är ny); alla står ovan, och nästa lediga id är `SM-234`. Piloternas fynd är rättade i PR:erna ovan eller står som rester nedan; inget av dem har blivit en buggrad.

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
| #2284 | K1 (3): rättad i #2289 (blocken på sidan får en egen förväntad del). K2 (2): «at least one of» godkänner `ThemeProvider` ensam. K5 (2): `/q`-val blir text, ingen monteringsrad via förberedelsen | K3, K4 (1–2) |
| #2285 | R1 (2): en del frusen som `none` namnges fortfarande i byggordern och som markör (`compile.ts:96`, `:107-110`), utan kod | R2 |
| #2286 | R1 (2): kundtexten i felkortet är skriven till Alina; R2 (2): Alina får verktygsfelet först vid kundens nästa tur | R3, R4 |
| #2282 | K1 (2) och K2 (1–2): se `SM-230` och `SM-218` ovan | K3–K5 |
| #2280 | F2 = `SM-232` | F3, F4 |
| #2281 | K10 (2): rättad för «lightbox»-gallerier i #2289 (de räknas inte längre som modal); andra delar av modaltyp som aldrig renderas visar fortfarande «Visas när besökaren öppnar den, inte kontrollerad på sidan» | K4–K9 |
| #2287 | – | R1: `finalize-design` gör en kopia utan källkvitto (antagande, inte kört); R3: syskon med olika kod delar tak |
| #2289 | R4 (2): kontrollen fångar tomt galleri men inte dubbelmontering eller omskriven komponent. R10 (2): på en undersida tas första sektionen sist. R11 (2): företagsnamnet styr placeringen («Om Galleri Nord») | R8, R9 |
| #2291 | – | D1: fältet töms före sparningen; D2: ett lokalt schemafel spärrar Alina tills valet ändras; R4: klickat mål och urkryssad del kan krocka i texten |
| #2292 | N1 (2): en anteckning som bara länkar till galleriet («knapp till galleriet») kan dra galleriet till fel del. N2 (2): «Bilder på teamet» och «Tidigare uppdrag» väger lika tungt som «Galleri» | G1-a: vägar utanför finalize byter inte den gamla reservbilden |
| #2290 | T1c (3) = `SM-233`. R1 (2): skyddet ligger efter grinden, så grindens install körs ändå vid gränsen (upp till cirka 10 minuter i värdens delade installkö). D2 och R7 (2): ett avbrott eller ett konfigurationsfel hos oss räknas också och kan stänga ute en kund i upp till 24 h; godtaget och dokumenterat. H1 (2), fanns före PR:n: ett falskt ENOSPC tömmer värdens delade paketcache | R2 (gränsen 3 följer versions-id, kontots 10 håller), R3 (efterkontrollen reserverar inte), R5, D3 (Deep Brief frågar inte skyddet), D4 (byggstarten kan släppa igenom 1–2 byggen för mycket), D5, R6 (antagande: vår krasch efter startad grind räknas inte) och samordnarens anteckning att döda `verifying`- och `repairing`-rader inte räknas |
| Piloterna | F7 (2): skisskortet blir aktuellt först efter en omladdning (pilot 2, kvar i omtaget). G3 (2): bildsteget byter exempelbilderna mot reservbild och ett Unsplash-foto. G4 (2): alt-texter beskriver motiv som reservbilden inte visar. Pilot 1: `customer_order_unverified` varnar men versionen godkänns (2, avsiktligt); utseende och färgläge följer inte med till förberedelsens utkast (2). Hög kostade 2,71 USD mot skattade 1,33 | Pilot 2 F8 och pilot 1 fynd 4–6 (resultatfilerna i körmappen); G6: ett 404 i sajtens konsol; två transaktionsrader per bygge läses som avsedd efterhandsavräkning (`settleGenerationBillingOnce`; summorna stämmer, flödet är inte spårat) |
| Brytarprovet | «Sparad som ny version» syns inte i kortet (3); brytaren liten på mobil (2); «Tona in vid scroll» syns knappt (2); `parent_version_id` pekar på v1 (2) | Omstart av förhandsvisningen vid första bytet |

Alla rester ovan är uppskjutna; ingen blockerar previewleveransen. Rester med
påverkan 1–2 får inga egna PR:ar i omgången (ägarbeslut 14:00); påverkan 3
ligger hos nästa agent.

## 5. Piloterna

Bygg-ja (ägaren 2026-12-14 11:07): M3 och högst två pilotbyggen på preview,
nivå Mellan, sammanlagt högst 20 USD leverantörskostnad med Alina och omtag.
Därefter: «ja Hög» för pilot 1 (bryggan 15:54) och ja till omtag efter
rättningarna, men få byggen, «jag vill mäta själv sen» (chatten cirka 16:15;
bryggan 16:30: högst ett omtag per pilot). Tre byggen är körda. Pilot 2:s
omtag är använt; pilot 1 togs inte om (samordnarens val: få byggen, och
rättningen är testad). **Använt: 4,84 USD av 20. Kvar: 15,16 USD.** Fler
byggen kräver nytt ja. Inga riktiga mejl är skickade och inget kort är
debiterat.

| Bygge | Deploy | Nivå, starter | Tid | Leverantörskostnad | Kunddebitering | Utfall |
|---|---|---|---|---|---|---|
| M3 (tidigare, körlogg) | – | Mellan | – | 0,65 USD | Gratisversion | Kvittot visade att galleriet bara var en fil |
| Pilot 2, inloggad med Alinas skiss och galleri | `73d7a03e4` | Mellan, 1 | 185 s | 0,79 USD (bygget 0,70, Alina 0,08) | 15 credits (70 → 55), 1 rad i `generation_billings`, 2 transaktioner (−14, −1) | Kriterium 1: ja med anmärkning (skissen först på fråga 2, Alina fick 0 tecken kundtext). **Kriterium 3: nej** (tom bildlista, falskt «Finns på sidan»). Version `promoted`, 27 filer |
| Pilot 1, mejlvägen | `73d7a03e4` | Hög, 1 | 286 s (kvalitetsgrinden klar efter 385 s) | 2,71 USD (skattat 1,33) | 0 credits; kampanjens gratisbygge använt en gång | Kriterium 2: ja med ett undantag (bortvalda «Bokning» kom tillbaka). Version godkänd, 35 filer |
| Omtag av pilot 2 | `d96969a85` | Mellan, 1 | 185 s (renderad kontroll klar efter 267 s) | 0,69 USD (bygget 0,625, Alina 0,062) | 14 credits (55 → 41), 1 rad i `generation_billings`, 2 transaktioner (−13, −1) | **Kriterium 1: ja. Kriterium 3: ja med anmärkningarna G1 och G2.** Kvittokortet «4 av 4 delar syns på sidan». Version `promoted`, 25 filer. Mobil 390 px utan överflöd, inga påhittade kontaktuppgifter |

De två transaktionsraderna per bygge är avsedd efterhandsavräkning när den
renderade kontrollen är klar, inte en dubbeldebitering. Galleriet är avläst i
själva sidan (skärmbilder och loggrader i körmappen), inte bara i kvittot.

Bevis ligger utanför repot, i `C:\Users\jakem\dev\samlad-plan-korning\prov\`:
`pilot-2\RESULTAT.md`, `pilot-1\RESULTAT.md`, `pilot-2-omtag\RESULTAT.md` (med
skärmbilder, loggar och de byggda filerna) och
`pilot-2\ALINA-MINNE-UTREDNING.md`. Mapparna ska bevaras.

## 6. Kvar till produktion (efter ägarens ord om promote)

| Steg | När | Läge |
|---|---|---|
| Promote `preview` → `master` | Ägarens ord | Inte gjort. Ägaren 2026-12-14 (kväll): «nej, inte än». F07 steg 4 och 5 går tillsammans |
| GitHub-token: `scripts/db/encrypt-github-tokens.ts` mot PROD (torrkörning, `--apply`, torrkörning) | Först efter promote; koden före #2258 dekrypterar inte | Kört i DEV (1 rad, 0 kvar) |
| Spärrlistan: kör om bara `INSERT … SELECT … ON CONFLICT DO NOTHING` (rad 20–35 i `src/lib/db/migrations/add-kostnadsfri-mail-suppressions.sql`) mot PROD; läs dashens Render-logg tills «Spärrlistan tog inte emot alla «nej tack»» upphör | Efter promote | Migreringen körd i DEV och PROD (sidosessionens överlämning) |
| `ALINA_PREPARATION_AUDIENCE` | – | Lämnas osatt i Production (förvalet stängt, ägarbeslut) |
| `SM-193` | Vid promote | Engångsskript eller beslut |
| `SM-219`: indexet i DEV och PROD | Före promote | Koden i #2282 (`db-init.mjs`); läs av om indexet finns i databaserna |
| F23: schemalagd serveråterupptagning | Efter beslut | Inget schema i `vercel.json` |
| Gatewayns `TOOLS.md` (#2221, #2239) | Vid release från `master` | Filen saknas på gatewayns disk i dag (avläst i minnesutredningen) |
| Gatewayns härdning: kodceller i QuickJS i stället för `node:vm`, och minnesflushen före komprimering av | **Gjort 2026-12-14** på ägarens ja: #2295 mot `master` (`6a3d6ebfd`), synkad till `preview` i #2296 | Gatewayn omstartad 19:45 UTC: bygget `Config valid`, bootloggen `codeMode=auto/quickjs, memoryFlush=off`, hälsan `ready`, exekutorns två filer finns och kompilerar i den körande behållaren. **Inte belagt:** att en riktig kodcell har körts i QuickJS (kräver en Alina-tur med verktyg); kontrollen står i [runbooken](../../../runbooks/openclaw-gateway.md#isolering-mellan-kunder-ägarbeslut-2026-12-14) |
| Gatewayns disk: rester från tidigare «dreaming», från alla konton: `memory/.dreams/session-corpus` (13 filer, 757 kB, cirka 249 sessioner), `memory/dreaming` (349 kB) och `DREAMS.md` (9,5 kB) | Ägarens ord om radering | Ägaren 2026-12-14 (kväll): inget beslut, «rör dem inte». Inget läckage mellan kunder är belagt: minnet är tomt, minnesindex 0, sessioner per konto och projekt. Inget rört |
| Sessioner utan lösenordets fingeravtryck | Upp till 7 dygn efter promote | Gäller tills de löper ut |

## 7. Miljö och testdata som omgången ändrat

| Ändring | Var | Återställning |
|---|---|---|
| `SAJTMASKIN_PREVIEW_PREWARM=false` | Vercel Preview (2026-12-14 11:50) | Sätt `true` |
| `ALINA_PREPARATION_AUDIENCE=accounts` | Vercel Preview (2026-12-14 13:55) | Ta bort posten (förvalet är stängt) |
| Testkonto `BzPBN15hhMcDaoD1TMI9e` med projekten från M1, M2, M3, förberedelseproven, pilot 2 (projekt `BJHKaX8J827Rp6ed8Wh5x`, version `84d8eee9-2ee6-4545-bc7a-86bbfffa4c70`) och omtaget (projekt `3A9M7pAyPFio3aEBFR44C`, version `e6925a96-653c-47b8-bc38-3a96dcd3052e`); saldo 41 credits; lösenordet bytt i DEV vid varje pilotkörning | DEV (`users`, adress under `example.com`) | Bevaras som pilotbevis tills ägaren mätt själv; ta sedan bort kontot med projekt, chattar och versioner |
| Testinbjudan `kostnadsfri_pages.id = 107` med pilot 1:s rader: kampanjkonto `7hXfgoeG9vSujE-w6c-cn`, projekt `iGKgxmoJef0I0dC0EpVzk`, version `a03391c9-f9cb-4cf8-b90f-359751bec8bd`, 13 nya trattrader (`kostnadsfri_funnel_events` 8 → 21 för slugen, alla testdata) och 9 `page_views` | DEV | Bevaras som pilotbevis; ta sedan bort raden, kampanjkontot, projektet, chatten, versionerna och trattraderna (listan står i körmappens `pilot-1\RESULTAT.md` och `dev-rader-efter.json`) |
| Testcredits +70, `transactions.id = Y9ck4tbbmc8aSVQ9bwfow` | DEV | Motpost med samma tjänst (`createTransaction`) |

Posterna i Vercel är avlästa med `vercel env ls` (bara namn och miljö). Raderna
i DEV står i körloggen och är inte avlästa här.

## 8. Kriterierna B1–B10 och K1–K6

Samma metod som tidigare kvitton (helt = 1, delvis = ½, 16 kriterier): 4 helt,
12 delvis = 10 / 16 (förra kvittot 9,5). Det som byter nivå är K6, från inte
påbörjat till delvis: två kundresor är mätta från start till sida. Övriga
delvis-kriterier har kvar en rad i avsnitt 4 eller ett ej kört prov.

| Kriterium | Läge | Provat (riktigt bygge) | Kvar |
|---|---|---|---|
| B1, B2 mejlvägarna | Helt i koden / delvis | Pilot 1: direktlänken med skiss och Alina till bygge | Övriga vägar i provrecepten; #2291:s bortval i ett bygge |
| B3 skilda händelser | Delvis | Pilot 1: trattraderna skrevs per steg | Inget prov av de övriga händelserna |
| B4 krav följer UI → sida | Delvis | M1–M3, pilot 1, pilot 2 och omtaget | Bortvalen på mejlvägen i ett bygge |
| B5 inga dubbla projekt eller kvot | Delvis | M1: andra start 409; piloterna: en start per bygge | `SM-154`, `SM-155`, `SM-176` |
| B6 bransch i båda repona | Helt | Tester | JakobScrape saknar CI |
| B7 uttrycklig funktion syns | Delvis | Omtaget: galleriet med bilder och lightbox, kvittot rätt | #2292 i ett bygge; resterna N1, N2, R10, R11; `SM-218`-resten K2 |
| B8 en sida förval | Helt | M2, M3, piloterna | – |
| B9 verifierade kontaktuppgifter | Delvis | Omtaget: inga påhittade uppgifter | `SM-190`, `SM-191` |
| B10, K4 debitering och kvot | Delvis | Två betalda byggen debiterade rätt (15 och 14 credits), ett gratis kampanjbygge; inget felfall live | Avsnitt 4 |
| K1 körnings-id | Delvis | Piloterna: bygget följt från start till debitering per körning | Kedjan inte mätt över alla steg |
| K2 egenkostnad | Delvis | Kostnad per fas avläst i alla byggen | `SM-207` godtagen; Hög kostade dubbelt mot skattningen |
| K3 modell och nivå fryses | Helt för nya rader | Piloterna: `max` och `premium` på raderna | Alinas standardväg `unknown` |
| K5 startkrav och paketvärde | Delvis | Nej | Kalibrering |
| K6 hela kundresan | Delvis | Pilot 1 och omtaget: skiss, Alina och första bygget summerade per bygge (tid, anrop, kostnad, debitering) | Följdtur, retry och tal är inte summerade (rösten avbröts i pilot 1); ingen summering av en hel resa i ett protokoll |

## 9. Nästa uppgifter, i ordning

1. **Ägarens egen mätning** av previewleveransen. Kontot och projekten i
   avsnitt 7 finns kvar för det. Nya byggen kräver hans ja; 15,16 USD är kvar
   av taket.
2. **Ägarfrågor** (står i [beslutsregistret](../../../decisions/README.md#öppna-frågor-till-ägaren)):
   gatewayns diskrester (inget beslut, rör dem inte) och promote («nej, inte
   än»). Förslaget om `SM-194` och `SM-195` (avsnitt 4) och gatewayns härdning
   (avsnitt 6) avgjordes 2026-12-14 och är genomförda.
3. Påverkan 2–3 ur avsnitt 4, i den här ordningen om de ska göras: `SM-233`
   (liten ändring i vakthunden, betalnära), #2292 N1 och N2 och #2289 R10 och
   R11 (galleriets placering), brytarprovets «Sparad som ny version», #2290 R1.
4. Uppskjutna rader i avsnitt 4 i påverkansordning: `SM-229`, `SM-154`,
   `SM-093`, `SM-176`, `SM-178`, `SM-190` (följdflödet), `SM-222`.
5. Ta bort testdata i avsnitt 7 när ägaren mätt; körmappens pilotbevis
   bevaras.
6. JakobScrapes mergade grenar och arbetsträd (PR #40–#42) är inte städade:
   gör det från en session öppnad i det repot.
7. Promote och avsnitt 6 bara på ägarens ord.

## 10. Läs först

1. Det här kvittot.
2. [Bugglistan](../../../../BUG-SWARM-BACKLOG.md) och `npm run check:bug-backlog`.
3. [Beslutsregistret](../../../decisions/README.md): raderna 2026-12-14 och
   [Öppna frågor till ägaren](../../../decisions/README.md#öppna-frågor-till-ägaren).
4. [`llm-pipeline.md`](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse).
5. [Provrecepten](../../../runbooks/provrecept-mejlvagar.md).
6. Körloggen utanför repot: `C:\Users\jakem\dev\samlad-plan-korning\PLAN.md`,
   `BETALFALL.md` och resultatfilerna under `prov\` (avsnitt 5).
