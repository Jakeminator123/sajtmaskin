# Fas två: kvitto per kriterium

Status: active (fas två inte stängd och inte kodklar: alla åtta områden är mergade till preview; kodblockerare och liveacceptans återstår)
Skrivet 2026-12-12 från `preview` `d6658bfc7` (efter #2207), omskrivet samma
dag från `a55cb1adb` (efter #2216) och 2026-12-13 från `bc645cc53` (efter
#2232). Den här versionen är skriven mot `preview` `a529af45b` (efter #2237),
med #2233–#2241 inräknade.

Det här är ett kvitto, ingen plan. Planen är ägarens dokument 02 (kriterierna
B1–B10 och K1–K6), 05 (beslut och arbetsordning) och 06 (avslut av fas två) i
mappen `Desktop\granskning-sajtmaskin`, utanför repot. Besluten står i
[beslutsregistret](../../../decisions/README.md) (raderna 2026-12-12 och
2026-12-13, och
[Avgjorda frågor 2026-12-12](../../../decisions/README.md#avgjorda-frågor-2026-12-12)),
och fel i [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Filen visar bara läget
per kriterium. Den skrivs om när läget ändras; git är historiken.

## 1. Läget

**Fas två är inte kodklar.** Alla åtta områden i 06 §3 är genomförda och
mergade till `preview`, men blockerarna nedan återstår i koden, bland dem
F07:s kantfall (`SM-192`–`SM-197`, `SM-202`–`SM-206`); `SM-198`, `SM-199`, `SM-201`,
`SM-214`, `SM-215` och `SM-224` är rättade, och Jakobs liveprov är inte körda. Frasen «kodklar – liveacceptans väntar» (06 §6)
får användas först när blockerarna i tabellen är rättade eller uttryckligen
godtagna av ägaren (samordnarens bedömning 2026-12-13).

Vad som också återstår:

- 0 % är provat med ett riktigt bygge. Jakob startar de betalande proven (D01).
- Inget av PR:erna i avsnitt 2 och 3 utom #2208 (gatewayn, avsnitt 4) är på
  `master` eller i produktionen; `origin/master` står på `cd44711aa` (#2208,
  2026-12-12).
- Fas två är inte stängd.

Skattning av kodkriterierna, samma metod som förra kvittot (helt = 1, delvis =
½, inte påbörjat = 0, 16 kriterier): 4 helt (B1, B6, B8, K3), 11 delvis, 1 inte
påbörjat (K6), alltså (4 + 11 × ½ + 0) / 16 = 9,5 / 16 ≈ **59 %**, oförändrat.
Inget kriterium höjs till helt, eftersom varje berört kriterium har kvar minst
en buggrad i koden:

| Kriterium | Ändrat sedan förra kvittot | Läge | Varför inte helt |
|---|---|---|---|
| B3 | #2240: `in-progress` får en tidsgräns, «sida användbar» kräver `passed` (`SM-187`, `SM-188` rättade) | Delvis | `SM-216` |
| B4 | #2238: plan-läget följer grindens utkast, kortad text vinner vid `pagehide` (`SM-182`, `SM-183` rättade) | Delvis | `SM-217`; ingen webbläsartest |
| B5 | Inget nytt | Delvis | `SM-154`, `SM-155`, `SM-176` |
| B7 | #2239: ett befintligt bokningssystem väljer inte Cal.com, Alinas fråga räknas i sista stycket, en lösning per projekt (`SM-185`, `SM-186`, `SM-189` rättade) | Delvis | `SM-218`; ingen kontroll av att vald del finns i bygget |
| B10 | F07 genomförd i fem steg (#2236 steg 4, #2237 steg 5); tak på tio för slut som kunden kan upprepa, journal för övriga slut efter vårt fel och serverns kvitto för systemstartad autofix (`SM-201`, `SM-214`, `SM-215` rättade); reparationsvägarna: deployreparationen bakom kreditgrinden men bara vid kodfel (samordnarens beslut 2026-12-14), ett utslag utanför begäran stoppar den öppna reparationen, och platsen går tillbaka när en reparation inte skrev något (`SM-198`, `SM-199` rättade); vårt installfel ger `our_fault` i kedjan och `/quality-gate` (`SM-224` rättad) och räknas i taket på tio (F2 på #2254) | Delvis | `SM-093`, `SM-167`, `SM-178`, `SM-181`, `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213`, `SM-220`–`SM-223`, `SM-225`, `SM-226` |
| K2 | #2235: misslyckade anrop med tokens och modell utan pris i kostnadsjournalen (`SM-170`, `SM-175` rättade) | Delvis | `SM-207`, `SM-208`, `SM-211`, `SM-212` |
| K4 | F07:s steg 4 och 5, taken i strömmen och reparationsvägarna, som B10 | Delvis | `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213` |

### Kvarvarande blockerare

Dokument 06 §6: «En blockerare blir inte en förbättring genom namnbyte». Raderna
nedan rör debitering, kvot, kostnadsloop eller ett B/K-kriterium och är
därför blockerare, inte förbättringar:

| Blockerare | Kriterium | Varför (en mening) |
|---|---|---|
| `SM-223` | B10 | Deployreparationens oavgjorda väg saknar tak, och ett hängande `preinstall` gör den till en kostnadsloop på vår bekostnad. |
| F22 | Drift mot beslut | `SAJTMASKIN_PREVIEW_PREWARM` är påslagen i alla tre miljöer medan beslutet säger «behålls av» (avsnitt 5, Driftpunkter). |
| `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213` | B10, K4 | Debiteringen eller kvoten blir fel i kantfall av F07. |
| `SM-178` | B10 | Med kvalitetsgrinden av räknas mejllänkens versioner som misslyckade, och gratisändringarna stoppas. |
| `SM-093` | B10 | Serverns återupptagning som slutar med `superseded` eller `starting` räknas inte mot något försökstak, så ett retryfall saknar kvot i upp till sju dagar. |
| `SM-167` | B10 | Ett stopp, läget Fråga eller en avstängd befogenhet avbryter inte en reparation som Sajtagenten startat, så ett reparationsfall körs mot kundens stopp. |
| `SM-207`, `SM-208`, `SM-211`, `SM-212` | K2 | Egenkostnaden står fel eller stäms inte av i kostnadsjournalen. |
| `SM-176` | B5 | Två flikar i den klassiska wizarden ger två projekt. |
| `SM-154`, `SM-155` | B5 | Projekttaket följer saldot, inte köp, och spärrar ombygge av äldre projekt utan chattrad över taket. |
| `SM-216` | B3 | Registrets läge kan stå på `in-progress` utan tidsgräns i den klassiska kampanjvägen. |
| `SM-217` | B4 | Kundens återställda text och byggval kan försvinna innan de når en sparad start. |
| `SM-218` | B7 | Ett omnämnt bokningssystem kan ge Cal.com, som kunden inte bett om. |
| `SM-190`, `SM-191` | B9 | Spärren för registrets gata stoppar för mycket i Alinas snabbändring och prövar inte äldre flikar. |
| `SM-181` | B10 | En version som bara ändrar `npm-shrinkwrap.json` eller lokala paket kan prövas mot gamla beroenden, så grindens utslag kan bli fel. |

`SM-219` (indexet för kontots tak) står under Driftpunkter i avsnitt 5. Övriga
öppna ID (`SM-136`, `SM-141`, `SM-142`, `SM-145`, `SM-149`, `SM-151`–`SM-153`,
`SM-165`, `SM-166`, `SM-168`, `SM-169` och `SM-179`) bedöms ligga utanför fas
tvås kriterier: raderna gäller projektlistans prestanda, hostens startsida och
omladdningar, projektnamn, texter och kontrast, felloggen före första
versionen, inloggningar efter lösenordsbyte, interna skript och mallvalets
ord «glass», och ingen av dem visar debitering, kvot eller en kostnad som
upprepas (min bedömning).

## 2. Kriterierna B1–B10 och K1–K6

Mergat betyder mergat till `preview`. Driftsatt betyder att Vercels
commitstatus för merge-SHA:n är `success` (`gh api
repos/Jakeminator123/sajtmaskin/commits/<sha>/status`); annars står «mergat,
deploy ej avläst». Alla merge-SHA:er i tabellen hade `success` vid
avläsningarna 2026-12-12 och 2026-12-13. Inget av det nedan utom #2208
(gatewayn, avsnitt 4) är på `master` eller i produktionen. Inget kriterium är provat med ett riktigt bygge.
«Granskat» betyder att statusen `buggranskning` var `success` på PR:ns head
(oberoende granskning). #2226, #2227 och #2230–#2241 hade etiketten `ci-tung`,
och #2235–#2241 hade `buggranskning` `success` på sin head (avläst 2026-12-13).

| Kriterium (dokument 02) | Beslutat | Implementerat | Mergat | Driftsatt | Provat | Kvar |
|---|---|---|---|---|---|---|
| **B1** Alla nya mejlkunder får samma överlämning: samma fakta, svar, plan och bilder ger samma initbeslut | Ja (02, 05 §3B) | Ja i koden: en start som aldrig nådde servern lämnas ut igen (#2200); kundens val styr första mejlbygget (#2207); byggval och nivå överlever inloggning, omladdning och återbesök (#2213); bekräftade fakta når första bygget från servern (#2216); Alinas oredigerade text bär sitt kännetecken till spärren (#2227) | #2200 `9d9f3edd3`, #2207 `d6658bfc7`, #2213 `2480d6411`, #2216 `a55cb1adb`, #2227 `7b4d5de38` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | Att samma underlag ger samma initbeslut över mejlvägarna syns först i Jakobs prov (B2) |
| **B2** Kortlänk, reservlänk och kod provas med samma syntetiska företag | Ja (D01) | Provrecept per mejlväg skrivna ([`provrecept-mejlvagar.md`](../../../runbooks/provrecept-mejlvagar.md), #2214) | #2214 `81321c271` | Vercel `success` | Nej | Jakob kör acceptansbyggena; inget är kört |
| **B3** Skiss, svar, init, sparad version och användbar sida är skilda händelser; import räknas inte som AI-bygge | Ja (02) | Delvis: trattsteget «byggstart» räknas när bygget tagits emot (#2200); avbruten ström har egen felkod (#2192); «version sparad» och «sida användbar» är skilda steg, och en importerad skiss räknas inte som AI-bygge (#2223); `in-progress` faller tillbaka till `not-started` efter 30 minuter för en importerad grundversion, och «sida användbar» kräver `passed` (#2240) | #2200 `9d9f3edd3`, #2192 `ec020451d`, #2223 `aceb4ebfe`, #2240 `b3352ad6c` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | `SM-216` (klassiska vägen utan tidsgräns); JakobScrapes texter om fältet (avsnitt 5, Inte visat i koden) |
| **B4** Kundens krav följer UI → sparad start → brief → sida; tomma svar, bortval och ändrade svar hanteras | Ja (02, 05 §3B–§3C) | Delvis: bolagets bekräftade omfattning styr första mejlbygget (#2207); byggval över inloggning (#2213); en urkryssad förvald del når motorn som bortval (#2219); plan-läget efter 401/402 följer grindens utkast, och kortad text vinner vid `pagehide` (#2238) | #2207 `d6658bfc7`, #2213 `2480d6411`, #2219 `0e19c4fa9`, #2238 `9065d559b` | Vercel `success` | Tester, typecheck, granskat; ingen webbläsartest, riktigt bygge nej | `SM-217`; hela kedjan inte provad |
| **B5** Två klick eller flikar, timeout och inloggningsretur ger inga dubbla projekt eller extra kvot | Ja (02, 06 §3) | Delvis: nivåbyte förbrukar inte starten (#2193); en tur per start (#2200); projekttaket prövas före klientens Deep Brief (#2212); omladdning under skick ger ingen ny beställning (#2213) | #2193 `8529d2a17`, #2200 `9d9f3edd3`, #2212 `bbd61d949`, #2213 `2480d6411` | Vercel `success` | Tester, typecheck, granskat; två flikar och Postgres-samtidighet inte provade | `SM-154`, `SM-155`, `SM-176` |
| **B6** Känd, okänd, saknad och Övrigt-bransch har samma förväntan och kontraktstest i båda repon | Ja (05 §3B) | Ja: gemensam branschfixtur och test i båda repona (#2215; JakobScrape #40, bara test och fixtur) | #2215 `da6889b65`; JakobScrape #40 `14bdc4c9` till `jakob-branch` | Vercel `success`; dashen: Render-deploy `dep-dcenjq95efls73928p60` live 2026-12-12 16:47 UTC (avläst igen 2026-12-13 cirka 22:43 UTC) | Tester, granskat | JakobScrape har ingen CI, så testet där körs bara för hand |
| **B7** En uttrycklig funktion («Boka ett möte») blir en synlig, fungerande demofunktion | Ja (05 §3B, F04, F14) | Delvis: kubens «Boka ett möte» blir en bokningsförfrågan i demoläge (#2219); flera kompatibla funktioner i samma bygge (#2221); beställda sidor länkas i menyn (#2218) och modellen får regeln att länka dem (#2226, F14); ett befintligt bokningssystem väljer inte Cal.com, Alinas fråga räknas i sista stycket, en lösning per projekt (#2239) | #2219 `0e19c4fa9`, #2221 `083b04915`, #2218 `954d7a9c4`, #2226 `fb88da79d`, #2239 `c0b3675ff` | Vercel `success`; gatewayns `TOOLS.md` från #2221 och #2239 först vid release från `master` | Tester, typecheck, granskat; riktigt bygge nej | `SM-218`; kontroll att vald del finns i byggt resultat saknas; F14: efterbehandlingen når 3 av 11 riktiga headers i fixturerna, regelns effekt inte mätt |
| **B8** En sida är förval; valda delar blir sektioner; tre sidor är ett tak, inget löfte | Ja (D02, 05 §3C) | Ja: Auto, 1, 2 eller 3 sidor och en sida som förval; inga universella mängdkrav i första mejlbygget (#2207) | #2207 `d6658bfc7` | Vercel `success` | Tester; riktigt bygge nej | Att en tunn första sajt räcker syns bara i Jakobs prov |
| **B9** Verifierade kontaktuppgifter enligt policy, utan påhittade uppgifter och utan hela registret till modellen | Ja (F25, 06 §3) | Delvis: registrets adress är källmärkt underlag för Alina, inte på sajten (#2205); bekräftade fakta når kampanjens första bygge bara från bolagets Företagsuppgifter, och en spärr stoppar registrets obekräftade gata (#2216); Alinas text bär hennes kännetecken till spärren, och byggkortet visar klartext (#2227) | #2205 `2b5bdfc3c`, #2216 `a55cb1adb`, #2227 `7b4d5de38` | Vercel `success` | Tester, granskat; riktigt bygge nej | `SM-190`, `SM-191`; begränsningen från fynd 2 i [`kostnadsfri-mail-register.md`](../../../contracts/kostnadsfri-mail-register.md) |
| **B10** Varje kvalitets- och retryfall har test och dokumenterad debitering och kvot, också en delvis sparad version | Ja (D04, 05 §3D, F07) | Delvis: avbruten ström (#2192, #2201), återställd version (#2197), högst två gratis reparationer (#2201); slutligt stoppad version kostar 0 och tre underkännanden per dygn spärrar (#2210); F07 genomförd i fem steg: vägar utanför efterkontrollen (#2230), betald reparation som fälls, Deep Brief bakom spärren och schemats körning som vår kostnad (#2231), tak per version (#2232), en accepterad order som slutar utan version kostar 0 (#2236), högst fem sådana order per konto och rullande dygn (#2237) | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939`, #2210 `6bfe336e9`, #2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53`, #2236 `01e0fbb19`, #2237 `a529af45b` | Vercel `success` | Tester och tung CI, granskat; riktigt bygge nej | `SM-093`, `SM-167`, `SM-178`, `SM-181`, `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213`, `SM-220`–`SM-223`, `SM-225`, `SM-226` |
| **K1** Ett körnings-id följer Alina, brief, kodgenerering, verifiering, reparation, shadow och media | Ja (02) | Delvis: Alinas turer får chatt, session och gäst; finalize skriver körningens `run_id` (#2202); shadow-raderna har `run_id` (#2217) | #2202 `e2845b9cd`, #2217 `eeea0a887` | Vercel `success` | Tester; riktigt bygge nej | Kedjan inte mätt |
| **K2** Egenkostnad skild från kunddebiterbar kostnad; betalda fel och shadow syns; okänd kostnad är inte noll | Ja (D04, F30) | Delvis: Alinas turer som egenkostnad (#2202); shadow, tips och demo med `customerBillable: false`, okänd kostnad `NULL` med `costStatus` `unknown` (#2217); schemats körning (#2231); källanalys och webbsökning märkta (#2233); misslyckade anrop med tokens och anrop till en modell utan pris journalförs (#2235) | #2202 `e2845b9cd`, #2217 `eeea0a887`, #2231 `b19368baa`, #2233 `ab956ca34`, #2235 `b99065343` | Vercel `success` | Tester, typecheck, granskat; avräkningens SQL inte körd mot en shadow-rad | `SM-207`, `SM-208`, `SM-211`, `SM-212` |
| **K3** Faktisk modell, nivå och prisversion fryses; okänd nivå märks | Ja (raden 2026-12-11, D03) | Ja för nya rader: serverad nivå (#2191), Alinas Fast-tur och bildrader (#2202) | #2191 `c0346a13d`, #2202 `e2845b9cd` | Vercel `success` | Tester; riktigt bygge nej | Alinas standardväg förblir `unknown` tills gatewayn rapporterar nivån |
| **K4** Hela strömfelkedjan har en uttrycklig kvot- och avdragsregel; ingen dubbeldebitering | Ja (D04, 05 §3D) | Delvis: #2192, #2197, #2201, #2210 och F07:s fem steg (#2230–#2232, #2236, #2237); regeln per händelse står i [llm-pipeline](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse) | Som B10 | Vercel `success` | Tester och tung CI, granskat | `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213`; inget Postgres-test bokar två gratis reparationer samtidigt |
| **K5** Startkrav, slutavdrag, text vid lågt saldo och paketvärde är begripliga och stöds av data | Ja (D03, raden 2026-12-11) | Delvis: startkraven höjda (#2191) | #2191 `c0346a13d` | Vercel `success` | Tester | Kalibrering mot representativa data inte gjord |
| **K6** Hela kundresan (skiss, wizard, tal, Alina, init, uppföljning, retry) går att summera utan dubbelräkning | Ja (02, F21) | Inte påbörjat (mätning) | – | – | Nej | Mät efter Jakobs prov |

Övriga PR:er: #2195 (hjärtslaget vilar i dold flik), #2203 (grindens
typkontroll länkar paketen), #2199 och #2204 (bugglistan och tung CI), #2206
(beslutsregistret), #2208 och #2209 (gatewayn), #2220 (Alinas röstspår väljer
nivå per tur, `c53f92584`), #2222 (F24, `41bbdb9f0`), #2224 (F23, `a42aa5e1b`),
#2225 och #2234 (det här kvittot, `4f2797170` och `5bc603d15`), #2229
(registrets kanoniska källa, `14fa66d0c`) och #2241 (domänköpets dokumentation,
`5d5e30ded`).

## 3. Dokument 06 §3: de åtta områdena

Alla åtta är genomförda och mergade till `preview` (2026-12-13, `a529af45b`).
Inget är provat med ett riktigt bygge och inget är på `master`.

| Område | Läge | Kvar | Kriterier |
|---|---|---|---|
| 1. Slutligt kvalitetsunderkänd leverans | Genomfört och mergat: D04 (#2210 `6bfe336e9`) och F07 i fem steg (#2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53`, #2236 `01e0fbb19`, #2237 `a529af45b`) | `SM-093`, `SM-178`, `SM-181`, `SM-192`–`SM-197`, `SM-202`–`SM-206`, `SM-210`, `SM-213` | B10, K4 |
| 2. Gratis reparation och eget avbrott | Genomfört och mergat (#2201 `fafb99939`); autofix som vårt fel bröt debiteras inte (#2231) | `SM-167`; manuella reparationsvägen och Postgres-test (avsnitt 5, Inte visat i koden) | B10, K4 |
| 3. Kostnadsjournal och shadow | Genomfört och mergat: #2202 `e2845b9cd`, #2217 `eeea0a887`, #2231 `b19368baa`, #2233 `ab956ca34`, #2235 `b99065343` | `SM-207`, `SM-208`, `SM-211`, `SM-212`; avräkningens SQL mot en shadow-rad | K1, K2 |
| 4. Projektgräns före brief | Genomfört och mergat (#2212 `bbd61d949`) | `SM-154`, `SM-155` | B5, K2 |
| 5. Val över inloggning | Genomfört och mergat (#2213 `2480d6411`, #2238 `9065d559b`) | `SM-217` | B4, B5 |
| 6. Första mejlbyggets omfattning | Genomfört och mergat (#2207 `d6658bfc7`) | Inget provbygge kört | B4, B8 |
| 7. Adress och bekräftade fakta | Genomfört och mergat (#2205 `2b5bdfc3c`, #2216 `a55cb1adb`, #2227 `7b4d5de38`) | `SM-190`, `SM-191`; begränsningen från fynd 2 | B9 |
| 8. Mejllänkar och bransch | Genomfört: JakobScrape #39 och #40, kontraktsprov i båda repona (#2215 `da6889b65`) | JakobScrape saknar CI | B1, B6 |

## 4. Driftsatt i dag

| Tjänst | Release | Bevis | Inte provat | Återställning |
|---|---|---|---|---|
| Vercel preview | `preview.sajtmaskin.se` → deployment `dpl_CSnfdJBjTGTBVnEdZe5BoCQig37t`, READY, skapad 2026-12-13 22:31:47 UTC, commit `a529af45b956d43574efab980d0630f62a66bc93` (= `origin/preview`, #2237) | Samordnarens avläsning med `vercel inspect` och Vercels API cirka 22:40 UTC; Vercels commitstatus `success` 22:33:46 UTC och CI `success` på `a529af45b` (avläst här) | Ett riktigt bygge | Vercels rollback till föregående deploy |
| Vercel produktion | `sajtmaskin.se` → `dpl_G6khqJ7o9YfYuuVqJPrec9kPQLwa`, READY, skapad 2026-12-12 17:46:02 UTC, commit `cd44711aa843bd0465f3b3cffb33930cf5957c1f` (master, #2208); en ny deploy på samma commit för Loopias flaggor (#2241) | Samordnarens avläsning; `origin/master` = `cd44711aa` (avläst här) | – | Vercels rollback |
| Fly `vm-fly-jakem` (preview-host och gästbild, delas av dev, preview och master) | Senaste release v81, 2026-12-12 07:50 UTC; ingen nyare (avläst här 2026-12-13 22:43 UTC). Att v81 är `b62229329` med gästbild `g19360c424d30-b62229329` (#2203) är samordnarens uppgift 2026-12-12 | `fly releases`; health och rökprov 17,4 s enligt samordnarens rapport 2026-12-12, inte avläst igen | `guest-verify-deps` i ett riktigt bygge | Föregående gästbild `gafe1951ba2b3-350d2909c` |
| Render `openclaw-sajtagenten` (Alinas gateway, delad med produktionen) | Deploy `dep-dcegtr8jo6nc73c1ii3g`, live 2026-12-12 09:11 UTC, från master `cd44711aa` (#2208); fortfarande senaste deploy | Renders deploylista (avläst här 2026-12-13 cirka 22:43 UTC) | En riktig chattur och en `alina-init`-tur | Render-rollback till `dep-dcbbd1s0916s73el4q7g` |
| Render `sajtmaskin-dash` (JakobScrape) | Deploy `dep-dcenjq95efls73928p60` från `jakob-branch` `14bdc4c9` (#40), live 2026-12-12 16:47 UTC; fortfarande senaste deploy | Renders deploylista (avläst här samma tid) | – (bara test och fixtur) | Render-rollback till `dep-dcefu7e8bjmc7381f43g` (#39) |

Öppna PR:er (avläst 2026-12-13): #2228 (adminlabbet för Alinas
registerbibliotek, utkast, ägarens sidochatt, eget spår) och #2039
(promptcache för Anthropic, inte utkast men parkerad, utanför fas två).

## 5. Kvar

### Accepterade rester

Samordnarens beslut 2026-12-13, inte ägarens ord (beslutsregistrets rader
2026-12-13 och F07-raden i Avgjorda frågor):

- Taket för order utan version är fem per konto och rullande dygn; det är en
  spärr, ingen avgift.
- Det fasta priset utan version gäller bara modellens riktiga fråga eller
  kundens stopp; en fråga som systemet satt är ingen fråga.
- Vårt fel och leverantörens fel går före kundens stopp.
- Slut efter ett kastat fel eller ett pipelinefel som inte är modellens utfall
  räknas inte i taket på fem; inte heller `change_not_applied`. De slut kunden
  själv kan upprepa (`change_not_applied`, en begäran som leverantören nekar som
  för lång) räknas i ett tak på tio per konto och rullande dygn (`SM-214`);
  upprepad modellkostnad efter vårt eget kastade fel har inget tak, bara en
  journalrad och anropsgränserna, och det godtas för piloten på preview
  (samordnarens beslut 2026-12-14).
- `output_truncated` räknas i vår kostnad, aldrig i kundens pris (#2235).
- `in-progress` faller tillbaka till `not-started` efter 30 minuter (#2240,
  agentens gräns); den klassiska vägen är `SM-216`.
- Text på välkomstsidan efter «Ny chatt», utan omladdning, sparas inte, i
  stället för att sparas under fel chatt (#2238).
- Två kända falska bokningsorder godtas (#2239); övriga är `SM-218`.

### Driftpunkter

- **F22:** `SAJTMASKIN_PREVIEW_PREWARM` är påslagen i Vercels Development,
  Preview och Production (samordnarens avläsning 2026-12-13, inte avläst här),
  mot beslutet «behålls av». Väntar på ägaren; samordnarens rekommendation står
  i F22-raden.
- **F23:** schemalagd serveråterupptagning är inte påslagen (inget schema för
  `/api/engine/postchecks` i `vercel.json` på `a529af45b`). Före aktivering:
  #2224 utrullad i miljön; kostnaden är skattad till högst 3–12 USD per fastnad
  version och i värsta fall cirka 0–60 USD per dygn på preview (över gränsen
  för kostnadsbesked); om anropen tar sig förbi Vercel Authentication är inte
  prövat. Körningen debiterar inte kunden (#2231).
- **`idx_prompt_handoffs_user`** finns i schemat men inte i `db-init.mjs`
  (`SM-219`); om indexet finns i DEV och PROD är inte avläst.
- **Gatewayn** får `TOOLS.md` från #2221 och #2239 först vid release från
  `master`.
- **Upstash** betalnivå (D05, Jakobs kort).
- **Gatewayns minne:** kvarvarande tillväxt cirka 0,2 GB per dygn
  (skattning); mät efter releasen, ingen nattlig omstart är införd (06 §4).
- **Loopia:** köp är inte möjligt förrän `LOOPIA_SE_RESELLER_TARIFF` finns
  (#2241, registrets rad 2026-12-12 om domäner).
- **Promote** till `master` bara på ägarens ord; F07 steg 4 och steg 5 går
  till `master` tillsammans.

### Kvarvarande liveprov

- Jakobs acceptansbyggen per mejlväg enligt
  [`provrecept-mejlvagar.md`](../../../runbooks/provrecept-mejlvagar.md) (B2):
  init efter skiss, omladdning och två flikar, bortval och företagsfakta,
  avbrott och underkännande, kostnad och kvot. Inget är kört.
- Mätningar efter proven: `guest-verify-deps`, byggtiden, väntan med och utan
  prewarm (F22) och kundresan (K6).
- Webbläsartest av #2238 (plan-läget och `pagehide`).
- Ett provköp av en domän när tariffen finns.

### Nästa förbättringar (fas tre)

- Dokument 04:s förberedelseyta i byggaren, valfri Alina före init och
  återbruk av brief.
- Ändra skissen före byggstart; Alina på `/q` ägs av ägarens sidochatt (#2228).
- Katalog och dossiers i Backoffice (F03).
- Inspiration och design: fotomotiv, layout, färg och stil åtskilda.
- Kostnad och kvalitet efter små mätningar (F18, F21).

### Inte visat i koden, följs upp

Bugglistan tar bara fel som är visade i koden. De här punkterna är inte det:

- **#2240, testlucka:** genereringsloggens del av senaste aktivitet
  (`src/lib/db/services/kostnadsfri.ts:1017`) har inget test.
- **#2237, testluckor (granskningens fynd 4a och 4b):** att leverantörens
  avbrott inte bär `silentModel`, och admins id
  (`qualityGateBlockReleasedBy`) i kvalitetsspärrens spår, är inte testade.
- **#2238:** Alinas förslagsväg (N5) har inget test, och inget är prövat i en
  riktig webbläsare.
- **#2239:** en fråga i eget stycke följd av ett stycke utan fråga
  («…?\n\nSäg bara till.») räknas inte som Alinas fråga.
- **#2241:** att tabellen `domain_orders` finns i DEV och PROD är inte
  verifierat; bara `db-schema-parity` är grön.
- **#2217, testlucka:** avräkningens SQL är inte körd mot en riktig shadow-rad
  i Postgres; enhetstesterna visar filtret.
- **#2218, typluckor:** fem konstruerade typluckor i nav-synken (samordnarens
  uppgift, inte verifierat här), och efterbehandlingen når 3 av 11 riktiga
  headers i fixturerna.
- **#2219:** ingen kontroll av att den del kunden valt finns i det byggda
  resultatet.
- **#2220:** röstturens tidsgräns mot gatewayn är 90 s
  (`src/app/api/openclaw/chat/route.ts:909-912`); om den räcker för det starka
  spåret är inte mätt.
- **#2221:** tokenbudgetens siffror finns inte i Sajtagentens kontext, så
  prompten kan bara säga «dela upp». Ett prov av F04 på preview är inte
  tillförlitligt före gatewayreleasen från `master`.
- **Manuella reparationsvägen** lämnar tillbaka en gratis bokning vid varje
  fel, också `QualityGateUnavailableError` efter att fixern kört
  (`src/app/api/engine/chats/[chatId]/repair/route.ts:1080-1106`). En väg förbi
  taket kräver upprepat fel hos oss och är inte reproducerad.
- **Postgres-test** saknas för två samtidiga gratisbokningar i
  `generation_billings` och för vaktens JSON-fråga.
- **#2205, adressfiltret:** ovanliga c/o-, vånings- och lägenhetsformer (0
  träffar i 6 833 leads), `Gata 12-3` och kyrilliska tecken är hypotetiska, och
  dokument 06 stoppar fler regexfilter. Gatewayns sessionstranskript är inte
  kontrollerade på disken.
- **#2203:** en kommentar i `preview-host/src/runtime/verify-jobs.js` lovar mer
  än README; bara text. Kod som `postinstall` genererar är inte prövad mot
  fingeravtrycket (`npm-shrinkwrap.json` och `file:`/`link:` är `SM-181`).
- **#2200, «Bygget har redan startats»:** efter ett misslyckat bygge med
  förlorad ström står `sentAt` kvar tills klienten lämnar tillbaka starten;
  var kunden ser texten är inte spårat. `releaseQuickStart` läser inte
  `sentAt`, så en annan flik kan lämna tillbaka starten under ett pågående
  bygge; ingen följd är visad (rader enligt preview `a55cb1adb`).
- **#2201:s kända begränsningar** står i beslutsraden; inga fel mot den.
- **Instabilt test** `src/components/kostnadsfri/quick-demo-page.test.tsx:779`
  (ordningen på trattsteg): rött i #2207:s tunga CI, grönt vid omkörning.
  Trolig mekanism, inte körd: kubens frågor rapporteras i en effekt efter
  `requestAnimationFrame`, och testet klickar före. Ett testfel, inget
  produktfel.
- **Kodkommentarerna från #2202** byter plats på `SM-173` och `SM-174`. Bara
  text.
- **JakobScrape, «Sida genererad»:** README och handoff på `jakob-branch`
  `14bdc4c` kan bära den gamla betydelsen från före #2223 (samordnarens
  bedömning, inte prövad här). En push dit kräver ägarens ord.
- **JakobScrape #40, GitGuardian-incident 43121277:** falsklarm enligt
  samordnaren, inte verifierat här; ägaren markerar det.
- **JakobScrape-worktree** `C:\Users\jakem\.cursor\worktrees\jakobscrape\branschkontrakt`
  står kvar; skalvakten lät inte samordnaren ta bort den.

Struket sedan förra versionen: #2220:s frågeigenkänning (`SM-186`, rättad i
#2239).

## 6. Nästa agent läser först

1. Det här kvittot.
2. [Beslutsregistrets](../../../decisions/README.md) rader 2026-12-12 och
   2026-12-13, och Avgjorda frågor 2026-12-12.
3. [Bugglistan](../../../../BUG-SWARM-BACKLOG.md).
4. [`llm-pipeline.md`](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse),
   avsnittet om fel, avbrott och debitering.
5. [Provrecepten](../../../runbooks/provrecept-mejlvagar.md).

Därefter, vid behov: dokument 02, 05 och 06 i `Desktop\granskning-sajtmaskin`
(kravbas, beslut, avslut), 03 och 04 före fas tre. Livekod och aktuella tester
avgör vad som redan är gjort.
