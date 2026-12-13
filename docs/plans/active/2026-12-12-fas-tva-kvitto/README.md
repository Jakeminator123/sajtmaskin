# Fas två: kvitto per kriterium

Status: active (delstatus, fas två är inte stängd)
Skrivet 2026-12-12 från `preview` `d6658bfc7` (efter #2207); omskrivet samma
dag från `preview` `a55cb1adb` (efter #2216) och 2026-12-13 från `preview`
`bc645cc53` (efter #2232), med #2233 (`ab956ca34`) inräknad.

Det här är ett kvitto, ingen plan. Planen är ägarens dokument 02 (kriterierna
B1–B10 och K1–K6), 05 (beslut och arbetsordning) och 06 (avslut av fas två) i
mappen `Desktop\granskning-sajtmaskin`, utanför repot. Besluten står i
[beslutsregistret](../../../decisions/README.md) (raderna 2026-12-12 och
2026-12-13, och
[Avgjorda frågor 2026-12-12](../../../decisions/README.md#avgjorda-frågor-2026-12-12)),
och fel i [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Filen visar bara läget
per kriterium. Den skrivs om när läget ändras; git är historiken.

## 1. Läget i en mening

Fas två är **inte stängd och inte kodklar**: ungefär 59 % av kodkriterierna är
uppfyllda (skattning: 4 av 16 helt, 11 delvis, 1 inte påbörjat; helt räknas
som 1, delvis som ½ och inte påbörjat som 0, så (4 + 11 × ½ + 0) / 16 = 9,5 / 16
≈ 59 %), och 0 % är provat med ett riktigt bygge. Med samma räkning ger förra
kvittots 3, 12 och 1 (3 + 6) / 16 ≈ 56 %; de 45 % som stod där var en grövre
skattning. Nytt som helt är B1, vars sista kodpunkt (#2227) är mergad.

Statusen «fas två kodklar – liveacceptans väntar» gäller **inte** än. Kvar
före den, avläst 2026-12-13:

- F07 steg 4 (område 1): en accepterad order vars ström slutar med text men
  utan version debiteras fortfarande det fasta priset (avsnitt 6, punkt 1);
  pågår i spår A, ingen PR.
- Kostnadsjournalens rester (område 3): `SM-170` och `SM-175` (spår A) har
  ingen PR. `SM-184` (spår J) är rättad i #2233, mergad 01:11 UTC
  (`ab956ca34`), Vercels status `success` 01:13 UTC.
- F22 är en redovisad blockerare (avsnitt 6, punkt 8).
- Övriga öppna buggrader i avsnitt 6 är redovisade som kvarvarande blockerare
  eller som fas tre; ingen av dem är rättad i den här ändringen.

## 2. Kriterierna B1–B10 och K1–K6

Mergat betyder mergat till `preview`. Driftsatt betyder att Vercels
commitstatus för merge-SHA:n är `success` (`gh api
repos/Jakeminator123/sajtmaskin/commits/<sha>/status`); annars står «mergat,
deploy ej avläst». Alla merge-SHA:er i tabellen hade `success` vid
avläsningarna 2026-12-12 och 2026-12-13. Vilken deploy `preview.sajtmaskin.se`
faktiskt kör är inte avläst (avsnitt 4). Inget av det nedan är på `master`
eller i produktionen. Inget kriterium är provat med ett riktigt bygge; Jakob
startar de betalande proven (D01). «Granskat» betyder att statusen
`buggranskning` var `success` på PR:ns head (oberoende granskning). #2226,
#2227 och #2230–#2232 hade etiketten `ci-tung` och `buggranskning` `success`.

| Kriterium (dokument 02) | Beslutat | Implementerat | Mergat | Driftsatt | Provat | Kvar |
|---|---|---|---|---|---|---|
| **B1** Alla nya mejlkunder får samma överlämning: samma fakta, svar, plan och bilder ger samma initbeslut | Ja (02, 05 §3B) | Ja i koden: en start som aldrig nådde servern lämnas ut igen (#2200); kundens val styr första mejlbygget (#2207); byggval och nivå överlever inloggning, omladdning och återbesök (#2213); bekräftade fakta når första bygget från servern (#2216); Alinas oredigerade text bär sitt kännetecken till spärren också med bilder, inspect-punkt eller Figma-länk (#2227) | #2200 `9d9f3edd3`, #2207 `d6658bfc7`, #2213 `2480d6411`, #2216 `a55cb1adb`, #2227 `7b4d5de38` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | Att samma underlag ger samma initbeslut över mejlvägarna syns först i Jakobs prov (B2) |
| **B2** Kortlänk, reservlänk och kod provas med samma syntetiska företag | Ja (D01) | Provrecept per mejlväg skrivna ([`provrecept-mejlvagar.md`](../../../runbooks/provrecept-mejlvagar.md), #2214) | #2214 `81321c271` | Vercel `success` | Nej | Jakob kör acceptansbyggena; inget är kört |
| **B3** Skiss, svar, init, sparad version och användbar sida är skilda händelser; import räknas inte som AI-bygge | Ja (02) | Delvis: trattsteget «byggstart» räknas när bygget tagits emot (#2200); avbruten ström har egen felkod (#2192); «version sparad» och «sida användbar» är skilda steg, och en importerad skiss räknas inte som AI-bygge i registrets `generation.state` (#2223) | #2200 `9d9f3edd3`, #2192 `ec020451d`, #2223 `aceb4ebfe` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | `in-progress` kan bli stående (`SM-187`); «användbar» räknar befordrad, inte verifierad (`SM-188`); JakobScrapes texter om fältet (avsnitt 6, uppföljningar) |
| **B4** Kundens krav följer UI → sparad start → brief → sida; tomma svar, bortval och ändrade svar hanteras | Ja (02, 05 §3B–§3C) | Delvis: bolagets bekräftade omfattning styr första mejlbygget (#2207); byggval över inloggning (#2213); en urkryssad förvald del på kuben når motorn som bortval (#2219) | #2207 `d6658bfc7`, #2213 `2480d6411`, #2219 `0e19c4fa9` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | Plan-läget efter 401/402 (`SM-182`); grindutkastet (`SM-183`); hela kedjan inte provad |
| **B5** Två klick eller flikar, timeout och inloggningsretur ger inga dubbla projekt eller extra kvot | Ja (02, 06 §3) | Delvis: nivåbyte förbrukar inte starten (#2193); en tur per start (#2200); projekttaket prövas före klientens Deep Brief (#2212); omladdning under skick ger ingen ny beställning (#2213) | #2193 `8529d2a17`, #2200 `9d9f3edd3`, #2212 `bbd61d949`, #2213 `2480d6411` | Vercel `success` | Tester, typecheck, granskat; två flikar och Postgres-samtidighet inte provade | Klassiska wizarden i två flikar ger två projekt (`SM-176`) |
| **B6** Känd, okänd, saknad och Övrigt-bransch har samma förväntan och kontraktstest i båda repon | Ja (05 §3B) | Ja: gemensam branschfixtur och test i båda repona (#2215; JakobScrape #40, bara test och fixtur) | #2215 `da6889b65`; JakobScrape #40 `14bdc4c9` till `jakob-branch` | Vercel `success`; dashen: Render-deploy `dep-dcenjq95efls73928p60` live 2026-12-12 16:47 UTC (avläst igen 2026-12-13) | Tester, granskat | JakobScrape har ingen CI, så testet där körs bara för hand |
| **B7** En uttrycklig funktion («Boka ett möte») blir en synlig, fungerande demofunktion | Ja (05 §3B, F04, F14) | Delvis: kubens «Boka ett möte» blir en bokningsförfrågan i demoläge och väljer inte Cal.com (#2219); Sajtagenten får ta med flera kompatibla funktioner i samma bygge (#2221); beställda publika sidor länkas i menyn vid bygget (#2218) och modellen får regeln att länka dem i första bygget (#2226, F14) | #2219 `0e19c4fa9`, #2221 `083b04915`, #2218 `954d7a9c4`, #2226 `fb88da79d` | Vercel `success`; gatewayns `TOOLS.md` först vid release från `master` | Tester, typecheck, granskat; riktigt bygge nej | Kontroll att vald del finns i byggt resultat saknas; F14: efterbehandlingen når 3 av 11 riktiga headers i fixturerna, och regelns effekt är inte mätt; bokningsord (`SM-185`); «åt gången» (`SM-189`) |
| **B8** En sida är förval; valda delar blir sektioner; tre sidor är ett tak, inget löfte | Ja (D02, 05 §3C) | Ja: Auto, 1, 2 eller 3 sidor och en sida som förval (fanns före); inga universella mängdkrav i första mejlbygget (#2207) | #2207 `d6658bfc7` | Vercel `success` | Tester; riktigt bygge nej | Att en tunn första sajt räcker syns bara i Jakobs prov |
| **B9** Verifierade kontaktuppgifter enligt policy, utan påhittade uppgifter och utan hela registret till modellen | Ja (F25, 06 §3) | Delvis: registrets adress är källmärkt underlag för Alina i byggaren, inte på sajten (#2205); bekräftade fakta når kampanjens första bygge bara från bolagets Företagsuppgifter, och en spärr stoppar registrets obekräftade gata i Alinas byggorder, reparation och snabbändring (#2216); Alinas ifyllning med bilder, inspect-punkt eller Figma-länk och kundens ja på hennes förslag bär hennes kännetecken till spärren, och byggkortet visar klartext i stället för råkoden (#2227, granskningens fynd 1 och 3) | #2205 `2b5bdfc3c`, #2216 `a55cb1adb`, #2227 `7b4d5de38` | Vercel `success` | Tester, granskat; riktigt bygge nej | `SM-190`, `SM-191`; begränsningen från fynd 2 står i kontraktet: utan byggorder saknas `customerText`, så Alinas text med gatan stoppas även om kunden nämnt gatan för henne ([`kostnadsfri-mail-register.md`](../../../contracts/kostnadsfri-mail-register.md)) |
| **B10** Varje kvalitets- och retryfall har test och dokumenterad debitering och kvot, också en delvis sparad version | Ja (D04, 05 §3D, F07) | Delvis: avbruten ström (#2192, #2201), återställd version (#2197), högst två gratis reparationer (#2201); en slutligt stoppad version kostar 0 och tar ingen gratisplats, och tre underkännanden per konto och dygn spärrar nya byggstarter (#2210); F07 delvis, tre steg: vägar utanför efterkontrollkedjan och kundens egen ändring (#2230), betald reparation som fälls, Deep Brief bakom spärren, schemats körning som vår kostnad och `SM-180` (#2231), tak per version (#2232, `SM-200`) | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939`, #2210 `6bfe336e9`, #2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53` | Vercel `success` | Tester och tung CI, granskat; riktigt bygge nej | F07 steg 4: accepterad order vars ström slutar utan version debiteras fortfarande det fasta priset (avsnitt 6, punkt 1); `SM-178`; F07:s rester `SM-192`–`SM-199` och `SM-201`–`SM-206` |
| **K1** Ett körnings-id följer Alina, brief, kodgenerering, verifiering, reparation, shadow och media | Ja (02) | Delvis: Alinas turer får chatt, session och gäst; finalize skriver körningens eget `run_id` (#2202); shadow-raderna har `run_id` (#2217) | #2202 `e2845b9cd`, #2217 `eeea0a887` | Vercel `success` | Tester; riktigt bygge nej | Kedjan inte mätt |
| **K2** Egenkostnad skild från kunddebiterbar kostnad; betalda fel och shadow syns; okänd kostnad är inte noll | Ja (D04, F30) | Delvis: Alinas turer som egenkostnad (#2202); shadow-anropen och Alinas tips- och demoanrop journalförs som egenkostnad med `customerBillable: false`, och okänd kostnad blir `NULL` med `costStatus` `unknown` (#2217); en körning som schemat startar har `customerBillable: false` (#2231); Alinas källanalys och webbsökning bär märkningen själva (#2233, `SM-184`) | #2202 `e2845b9cd`, #2217 `eeea0a887`, #2231 `b19368baa`, #2233 `ab956ca34` | Vercel `success` (#2233: 01:13 UTC 2026-12-13) | Tester, typecheck, granskat; avräkningens SQL inte körd mot en shadow-rad | `SM-170` och `SM-175` (spår A, ingen PR) |
| **K3** Faktisk modell, nivå och prisversion fryses; okänd nivå märks | Ja (raden 2026-12-11, D03) | Ja för nya rader: serverad nivå (#2191), Alinas Fast-tur och bildrader (#2202) | #2191 `c0346a13d`, #2202 `e2845b9cd` | Vercel `success` | Tester; riktigt bygge nej | Alinas standardväg förblir `unknown` tills gatewayn rapporterar nivån |
| **K4** Hela strömfelkedjan har en uttrycklig kvot- och avdragsregel; ingen dubbeldebitering | Ja (D04, 05 §3D) | Delvis: #2192, #2197, #2201, #2210 och F07 delvis i #2230–#2232; regeln per händelse står i [llm-pipeline](../../../architecture/llm-pipeline.md#fel-avbrott-och-debitering-per-händelse) | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939`, #2210 `6bfe336e9`, #2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53` | Vercel `success` | Tester och tung CI, granskat | F07 steg 4 (fast pris för en accepterad order utan version); `SM-198` (betald reparation fälld utanför sin begäran debiteras), `SM-205` (rutt och ström samtidigt); inget Postgres-test bokar två gratis reparationer samtidigt |
| **K5** Startkrav, slutavdrag, text vid lågt saldo och paketvärde är begripliga och stöds av data | Ja (D03, raden 2026-12-11) | Delvis: startkraven höjda (#2191) | #2191 `c0346a13d` | Vercel `success` | Tester | Kalibrering mot representativa data inte gjord |
| **K6** Hela kundresan (skiss, wizard, tal, Alina, init, uppföljning, retry) går att summera utan dubbelräkning | Ja (02, F21) | Inte påbörjat (mätning) | – | – | Nej | Mät efter Jakobs prov |

Övriga PR:er 2026-12-12: #2195 (hjärtslaget vilar i dold flik, mindre
Redis-last), #2203 (kvalitetsgrindens typkontroll länkar paketen, avsnitt 4),
#2199 och #2204 (bugglistan och tung CI), #2206 (beslutsregistret), #2208 och
#2209 (gatewayn, avsnitt 4), #2220 (Alinas röstspår väljer snabb, mellan eller
stark nivå per tur, `c53f92584`), #2222 (F24: `GET /api/engine/postchecks`
svarar med begränsad status och körnings-ID, och ett Postgres-test för claim
och försökstak, `41bbdb9f0`), #2224 (F23: högst sex schemalagda omstarter per
version i `starting` eller `superseded`, med fördubblad väntan, `a42aa5e1b`),
#2225 (det här kvittot, `4f2797170`) och #2229 (beslutsregistrets kanoniska
källa, `14fa66d0c`). F23 är förberett, inte påslaget (avsnitt 6).

#2233 (`SM-184`, spår J) mergades 2026-12-13 01:11 UTC (`ab956ca34`, etikett
`ci-tung`, `buggranskning` `success`). Öppna PR:er vid avläsningen 2026-12-13:
#2228 (adminlabbet för Alinas registerbibliotek, utkast, hör till
fas tre) och #2039 (promptcache för Anthropic, utanför fas två).

## 3. Dokument 06 §3: de åtta områdena

| Område | Läge | Kvar | Kriterier |
|---|---|---|---|
| 1. Slutligt kvalitetsunderkänd leverans | Delvis: D04 med ägarens preciseringar A–D (#2210 `6bfe336e9`); fällda versioner och vägarna utanför efterkontrollen kostar 0, betald reparation som fälls kostar 0, spärr och tak per version (F07, #2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53`); Vercel `success`; inte provat | F07 steg 4: en accepterad order vars ström slutar utan version debiteras fortfarande det fasta priset (avsnitt 6, punkt 1); `SM-178`, `SM-192`–`SM-199`, `SM-201`–`SM-206` | B10, K4 |
| 2. Gratis reparation och eget avbrott | Genomfört och mergat (#2201 `fafb99939`); en autofix som vårt fel bröt debiteras inte sedan #2231 (`SM-180`) | Manuella reparationsvägen (avsnitt 6, uppföljningar); Postgres-test för två samtidiga gratisbokningar | B10, K4 |
| 3. Kostnadsjournal och shadow | Delvis: #2202 `e2845b9cd`; shadow och Alinas tips och demo som egenkostnad (#2217 `eeea0a887`); schemats körning som egenkostnad (#2231 `b19368baa`); källanalys och webbsökning märkta (#2233 `ab956ca34`, `SM-184`) | `SM-170` och `SM-175` (spår A, ingen PR); avräkningens SQL mot en shadow-rad | K1, K2 |
| 4. Projektgräns före brief | Genomfört och mergat (#2212 `bbd61d949`) | – | B5, K2 |
| 5. Val över inloggning | Genomfört och mergat (#2213 `2480d6411`) | `SM-182`; `SM-183` | B4, B5 |
| 6. Första mejlbyggets omfattning | Genomfört och mergat (#2207 `d6658bfc7`) | Inget provbygge kört | B4, B8 |
| 7. Adress och bekräftade fakta | Genomfört och mergat: underlag för Alina (#2205 `2b5bdfc3c`), den serverstyrda överföringen av bekräftade fakta (#2216 `a55cb1adb`) och spärrens kännetecken för Alinas oredigerade text (#2227 `7b4d5de38`) | `SM-190`, `SM-191`; begränsningen från fynd 2 (B9-raden) | B9 |
| 8. Mejllänkar och bransch | Genomfört: JakobScrape #39 och #40 mergade, gemensamt kontraktsprov i båda repona (#2215 `da6889b65`) | JakobScrape saknar CI | B1, B6 |

## 4. Driftsatt i dag

| Tjänst | Release | Bevis | Inte provat | Återställning |
|---|---|---|---|---|
| Vercel preview | Grenen `preview` står på `ab956ca34adf6ec2624ce05aed8d942e3eddaef1` (#2233); Vercels commitstatus `success` 01:13 UTC 2026-12-13. Föregående head `bc645cc5348eb8fd29fc388b8cddee1448f50755` (#2232). Vercels commitstatus `success`: `fb88da79d` (#2226) 18:37 UTC, `14fa66d0c` (#2229) 19:06 UTC och `7b4d5de38` (#2227) 19:15 UTC 2026-12-12; `c6a97f506` (#2230) 21:14 UTC 2026-12-12; `b19368baa` (#2231) 00:17 UTC och `bc645cc53` (#2232) 01:01 UTC 2026-12-13 (avläst 2026-12-13). Att `preview.sajtmaskin.se` pekar på en viss deploy är inte avläst här | GitHubs commitstatus | Ett riktigt bygge | Vercels rollback till föregående deploy |
| Fly `vm-fly-jakem` (preview-host och gästbild, delas av dev, preview och master) | Release `b62229329a4ce46c70752cc73c0af2bb4c5e283d`, gästbild `g19360c424d30-b62229329` (#2203) | Health godkänd, rökprov 17,4 s (samordnarens rapport 2026-12-12, inte avläst igen) | `guest-verify-deps` i ett riktigt bygge | Föregående gästbild `gafe1951ba2b3-350d2909c` |
| Render `openclaw-sajtagenten` (Alinas gateway, delad med produktionen) | Deploy `dep-dcegtr8jo6nc73c1ii3g`, live 2026-12-12 09:11 UTC, från master `cd44711aa` (#2208); fortfarande senaste deploy vid avläsningen 2026-12-13. #2221:s ändring i `TOOLS.md` är inte med; den når gatewayn vid nästa release från `master` | Renders deploylista (avläst 2026-12-13); bootloggen 2026-12-12: `dreaming=off`, tio oanvända plugins av, `http server listening (4 plugins: anthropic, device-pair, memory-core, openai)`; `GET https://sajtmaskin.se/api/openclaw/health` gav 200 och `readiness: "ready"` | En riktig chattur och en `alina-init`-tur | Render-rollback till `dep-dcbbd1s0916s73el4q7g` |
| Render `sajtmaskin-dash` (JakobScrape) | Deploy `dep-dcenjq95efls73928p60` från `jakob-branch` `14bdc4c9` (JakobScrape #40), live 2026-12-12 16:47 UTC; fortfarande senaste deploy vid avläsningen 2026-12-13 | Renders deploylista (avläst) | – (bara test och fixtur) | Render-rollback till `dep-dcefu7e8bjmc7381f43g` (#39) |

- **master:** `cd44711aa843bd0465f3b3cffb33930cf5957c1f` (#2208), avläst
  2026-12-13. Inget av PR:erna efter #2209 är på master. Vilken deploy
  sajtmaskin.se kör är inte kontrollerat i det här kvittot.
- **Gatewayns minne:** kvarvarande tillväxt cirka 0,2 GB per dygn (skattning).
  Mät efter releasen; ingen nattlig omstart är införd (dokument 06 §4).

## 5. Förberett för ägarens prov

- Jakob startar de betalande provbyggena per mejlväg och gör kortinmatningen
  själv (Upstash, D05).
- **Provrecepten per mejlväg är skrivna** i
  [`provrecept-mejlvagar.md`](../../../runbooks/provrecept-mejlvagar.md)
  (#2214, B2): init efter skiss, omladdning och två flikar, bortval och
  företagsfakta, avbrott och underkännande, kostnad och kvot. Inget av dem är
  kört.
- Efter proven: mät `guest-verify-deps`, byggtiden, väntan med och utan
  prewarm (F22) och kundresan (K6).

## 6. Kvar

### Kvar av fas två, i ordning

1. F07 är **delvis** genomförd: fällda versioner och vägarna utanför
   efterkontrollen kostar 0, betald reparation som fälls kostar 0, spärr och
   tak per version (#2230 `c6a97f506`, #2231 `b19368baa`, #2232 `bc645cc53`,
   alla med Vercel `success`). En accepterad order vars ström slutar med text
   men utan version (`stream_ended_without_version`) debiteras fortfarande
   det fasta priset: `src/lib/providers/own-engine/generation-stream.ts:1360-1362`
   → `:624` → `commitCredits()` `:528-531` →
   `src/lib/api/engine/chats/credits-handler.ts:253-265`
   (`creditCheck.commit(fixedCharge)`); llm-pipeline säger själv «utan version
   fast pris». Slutsats ur koden, inte körd; bekräftad oberoende av
   samordnarens granskare. F07 steg 4 pågår i spår A, ingen PR än. Kvar
   därutöver: buggraderna `SM-192`–`SM-199` och `SM-201`–`SM-206`.
2. B9: #2216 (`a55cb1adb`) och spår D:s uppföljning #2227 (`7b4d5de38`) är
   mergade. Kvar: `SM-190` och `SM-191`, och begränsningen från fynd 2
   (B9-raden).
3. Kostnadsjournalens rester: `SM-170` och `SM-175` (spår A, ingen PR vid
   avläsningen). `SM-184` är rättad i #2233 (`ab956ca34`).
4. F14: menylänkarna (#2218 `954d7a9c4`) och regeln till modellen (#2226
   `fb88da79d`) är mergade. Kvar: efterbehandlingen når 3 av 11 riktiga
   headers i fixturerna, och regelns effekt är inte mätt.
5. F23, schemalagd serveråterupptagning: koden och Postgres-testet för claim och
   försökstak (#2222) och taket för schemalagda omstarter (#2224) är mergade,
   men schemat är **inte påslaget** (inget schema för `/api/engine/postchecks`
   i `vercel.json` på `bc645cc53`). Villkor före aktivering:
   - (a) schemat slås på i en miljö först när #2224 är utrullad där (på
     preview sedan `a42aa5e1b`, inte på `master`), och slås av före en
     återställning till kod utan #2224;
   - (b) **avgjort i koden:** en körning som schemat startar debiterar inte
     kunden sedan #2231; den har `customerBillable: false` i
     usage-sammanhanget
     (`src/lib/gen/verify/server-verify/verify-run.ts:350`), så dess
     modellanrop når aldrig versionens avräkning;
   - (c) kostnaden är skattad, inte mätt (granskarens skattning för #2224):
     0,05–0,20 USD per förarbete, högst 58 förarbeten, alltså högst 3–12 USD
     per fastnad version; i värsta fall cirka 0–60 USD per dygn på preview,
     plus modellkostnad, nu helt som egenkostnad. Dygnssiffran ligger över
     gränsen för kostnadsbesked (50 USD);
   - (d) om schemats anrop tar sig förbi Vercel Authentication på preview är
     inte prövat.
6. Bugglistans övriga rader från granskningarna: `SM-178`, `SM-181`–`SM-183`
   och `SM-185`–`SM-189`. `SM-180` och `SM-200` är rättade (#2231, #2232) och
   pensionerade.
7. Jakobs acceptansprov enligt provrecepten (B2) och mätningarna i avsnitt 5.
8. **Blockerare, F22:** `SAJTMASKIN_PREVIEW_PREWARM` är påslagen i Vercels
   Development, Preview och Production (avläst av samordnaren 2026-12-13,
   inte avläst här), medan beslutet säger «behålls av». Samordnarens
   rekommendation: låt värdet stå tills ägarens prov har körts och väntan är
   mätt; avstängning i Development och Preview på ägarens ord, i Production
   bara på hans ord. Status i F22-raden i registret, inget nytt beslut.
9. Upstash betalnivå (D05, Jakobs kort).
10. Gatewayns minne mäts (avsnitt 4).

### Hör till fas tre

- Dokument 04:s förberedelseyta i byggaren («Bygg direkt» och «Förbered med
  Alina»), valfri Alina före init och återbruk av brief.
- Ändra skissen före byggstart. Ägaren vill att Alina sätter samman och ändrar
  skissen på `/q`; det arbetet ägs av hans separata chatt (beslutsraden
  2026-12-12 Kostnadsfri / Alina och skissen på `/q`, utkast-PR #2228).
- Katalog och dossiers i Backoffice (F03).
- Inspiration och design: fotomotiv, layout, färg och stil åtskilda.
- Kostnad och kvalitet efter små mätningar (F18, F21).

### Inte visat i koden, följs upp

Bugglistan tar bara fel som är visade i koden. De här punkterna är inte det:

- **#2217, testlucka:** avräkningens SQL (filtret på `version_id`, och kravet
  på `meta.claimKey` i återställningen och avstämningen) är inte körd mot en
  riktig shadow-rad i Postgres; enhetstesterna visar filtret.
- **#2218, typluckor:** fem konstruerade typluckor i nav-synken, och att
  efterbehandlingen bara når 3 av 11 riktiga headers i fixturerna
  (samordnarens uppgift om typluckorna, inte verifierat här; 3 av 11 står i
  F14-raden).
- **#2219:** ingen kontroll av att den del kunden valt på kuben faktiskt finns i
  det byggda resultatet.
- **#2220:** frågeigenkänningen är buggraden `SM-186`. Röstturens tidsgräns mot
  gatewayn är 90 s (`src/app/api/openclaw/chat/route.ts:909-912`); om den
  räcker för det starka spåret är inte mätt.
- **#2221:** tokenbudgetens siffror finns inte i Sajtagentens kontext, så
  prompten kan bara säga «dela upp». Ett acceptansprov av F04 på preview är
  inte tillförlitligt före gatewayreleasen från `master`.
- **Manuella reparationsvägen** lämnar tillbaka en gratis bokning vid varje
  fel, också `QualityGateUnavailableError` efter att fixern kört
  (`src/app/api/engine/chats/[chatId]/repair/route.ts:1080-1106`).
  Beslutsraden om taket för gratis reparationer räknar 503 och 500 som
  återlämning; en väg förbi taket kräver upprepat fel hos oss och är inte
  reproducerad.
- **Postgres-test** saknas för två samtidiga gratisbokningar i
  `generation_billings` och för vaktens JSON-fråga: en testlucka, inget visat
  fel. R2-testet från #2231 prövar samtidiga utslag, inte samtidiga
  bokningar.
- **#2205, adressfiltret:** ovanliga c/o-, vånings- och lägenhetsformer (0
  träffar i 6 833 leads), `Gata 12-3` och kyrilliska tecken som liknar latinska
  är hypotetiska, och dokument 06 stoppar fler regexfilter. «Storgatan, 12»
  avvisas avsiktligt enligt beslutsraden, och att skyddet är en
  promptinstruktion står också där. Gatewayns sessionstranskript (upp till 14
  dygn eller 500 poster) är inte kontrollerade på disken.
- **#2203:** en kommentar i `preview-host/src/runtime/verify-jobs.js` lovar
  mer än README; bara text. Kod som `postinstall` genererar ur andra filer är
  inte prövad mot fingeravtrycket (`npm-shrinkwrap.json` och `file:`/`link:` är
  `SM-181`).
- **#2200, «Bygget har redan startats»:** efter ett misslyckat bygge med
  förlorad ström står `sentAt` kvar tills klienten lämnar tillbaka starten
  (`src/lib/db/services/kostnadsfri-quick-start.ts:302` och `:376-377`,
  `src/lib/db/services/kostnadsfri-campaign.ts:773`; rader enligt preview
  `a55cb1adb`). Var kunden faktiskt ser texten är inte spårat.
- **#2200, annan flik:** `releaseQuickStart` läser inte `sentAt`
  (`kostnadsfri-quick-start.ts:366-377`, preview `a55cb1adb`), så en annan
  flik kan lämna tillbaka starten under ett pågående bygge. Ingen följd är
  visad: chattens lås och nästa version stoppar en andra tur. Flikar med gammal
  klientkod är övergående.
- **#2201:s kända begränsningar** (krasch mellan bokning och återlämning,
  ett vanligt `Error` förbrukar platsen, klientens etikett och nivå) står i
  beslutsraden; inga fel mot den.
- **Instabilt test** `src/components/kostnadsfri/quick-demo-page.test.tsx:779`
  (ordningen på trattsteg). Det var rött i #2207:s tunga CI och grönt vid
  omkörning med samma kod. Trolig mekanism, inte körd: kuben öppnas i en
  `requestAnimationFrame` (`src/components/kostnadsfri/alina-cube.tsx:808`) och
  rapporterar frågorna i en effekt efteråt (`:836-846`). Testet väntar bara på
  `data-cube="open"` och klickar sedan, och svaret spåras direkt i
  klickhanteraren (`src/components/kostnadsfri/quick-demo-page.tsx:459-466`).
  Hinner effekten inte köra före klicket kommer `fraga1-svar` före
  `fraga*-visad`. Ett testfel, inget produktfel.
- **Kodkommentarerna från #2202** byter plats på `SM-173` och `SM-174`
  (`run_id` kallas SM-173, nivån SM-174; bugglistan hade tvärtom). Bara text.
- **JakobScrape, «Sida genererad»:** `dashboard/README.md:339-341` och
  `dashboard/SAJTMASKIN_HANDOFF.md:58-60` på `jakob-branch` `14bdc4c` beskriver
  `generation`-fältet; att de bär den gamla betydelsen från före #2223 är
  samordnarens bedömning, inte prövad här. En push till `jakob-branch` kräver
  ägarens ord.
- **JakobScrape #40, GitGuardian-incident 43121277:** falsklarm på ett påhittat
  testvärde enligt samordnaren, inte verifierat här; ägaren markerar det.
- **JakobScrape-worktree** `C:\Users\jakem\.cursor\worktrees\jakobscrape\branschkontrakt`
  (gren `claude/branschkontrakt`, #40 mergad) står kvar; skalvakten lät inte
  samordnaren ta bort den.
- **Loopia-flaggornas dokumentation:** `docs/runbooks/live-verifiering.md`,
  `docs/ENV.md` och `config/env-policy.json` säger av, medan en annan session
  uppger att de är på i produktionen på ägarens begäran. Väntar på ägarens
  eget ord; inget ändrat.

Struket sedan förra versionen, prövat mot koden på `bc645cc53`: #2222:s
inaktuella kommentarer (rättade i #2230; texten `results[].outcome` finns inte
längre i `verify-run.ts` eller `postchecks.test.ts`); «Publicera om med fix»
(nu buggraden `SM-199`); #2205, kontot sparat (Alinas läsning följer sedan
#2216 inbjudans bindning, `kostnadsfri_campaign_entitlements.user_id`, i
`readCampaignRegisterAddress`, `src/lib/db/services/kostnadsfri-quick-start.ts:446-461`).

## 7. Läsordning för nästa agent

1. Handoffen (exakt id från samordnaren) och det här kvittot.
2. Dokument 02, 05 och 06 i `Desktop\granskning-sajtmaskin`: kravbas, beslut
   och avslut.
3. Dokument 03 och 04 före förbättringarna i fas tre.
4. Dokument 01 som avslutningschecklista.
5. I repot: [beslutsregistret](../../../decisions/README.md) och
   [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Livekod och aktuella tester
   avgör vad som redan är gjort.
