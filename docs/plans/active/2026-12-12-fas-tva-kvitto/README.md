# Fas två: kvitto per kriterium

Status: active (delstatus, fas två är inte stängd)
Skrivet 2026-12-12 från `preview` `d6658bfc7` (efter #2207); omskrivet samma
dag från `preview` `6bfe336e9` (efter #2210).

Det här är ett kvitto, ingen plan. Planen är ägarens dokument 02 (kriterierna
B1–B10 och K1–K6), 05 (beslut och arbetsordning) och 06 (avslut av fas två) i
mappen `Desktop\granskning-sajtmaskin`, utanför repot. Besluten står i
[beslutsregistret](../../../decisions/README.md) (raderna 2026-12-12 och
[Avgjorda frågor 2026-12-12](../../../decisions/README.md#avgjorda-frågor-2026-12-12)),
och fel i [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Filen visar bara läget
per kriterium. Den skrivs om när läget ändras; git är historiken.

## 1. Läget i en mening

Fas två är **inte stängd, och fas två är inte kodklar**: ungefär 45 % av
kodkriterierna är uppfyllda (skattning: 3 av 16 helt, 12 delvis, 1 inte
påbörjat), och 0 % är provat med ett riktigt bygge.

Statusen «fas två kodklar – liveacceptans väntar» gäller först när F07 är
klar (avsnitt 3 område 1), när de två övriga ofärdiga områdena i avsnitt 3 är
klara (3 och 7) och när punkterna i avsnitt 6 som hör till fas två är gjorda
eller redovisade som blockerare. D04:s allmänna regel är mergad (#2210), och
provrecepten per mejlväg är skrivna (#2214).

## 2. Kriterierna B1–B10 och K1–K6

Mergat betyder mergat till `preview`. Driftsatt betyder att Vercels
commitstatus för merge-SHA:n är `success` (`gh api
repos/Jakeminator123/sajtmaskin/commits/<sha>/status`); annars står «mergat,
deploy ej avläst». Alla merge-SHA:er i tabellen hade `success` vid avläsningen
2026-12-12. Vilken deploy `preview.sajtmaskin.se` faktiskt kör är inte avläst
(avsnitt 4). Inget av det nedan är på `master` eller i produktionen. Inget kriterium är provat med ett
riktigt bygge; Jakob startar de betalande proven (D01). «Granskat» betyder att
statusen `buggranskning` var `success` på PR:ns head (oberoende granskning).

| Kriterium (dokument 02) | Beslutat | Implementerat | Mergat | Driftsatt | Provat | Kvar |
|---|---|---|---|---|---|---|
| **B1** Alla nya mejlkunder får samma överlämning: samma fakta, svar, plan och bilder ger samma initbeslut | Ja (02, 05 §3B) | Delvis: en start som aldrig nådde servern lämnas ut igen (#2200); kundens val styr första mejlbygget (#2207); byggval och nivå överlever inloggning, omladdning och återbesök (#2213) | #2200 `9d9f3edd3`, #2207 `d6658bfc7`, #2213 `2480d6411` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | Serverstyrd överföring av bekräftade fakta (PR #2216, öppen vid skrivningen: MERGE-verdikt från granskaren på `63b01b27c`, nytt head `d63c122fa` (ren merge av preview, `buggranskning` `success`), tung CI kör) |
| **B2** Kortlänk, reservlänk och kod provas med samma syntetiska företag | Ja (D01) | Provrecept per mejlväg skrivna ([`provrecept-mejlvagar.md`](../../../runbooks/provrecept-mejlvagar.md), #2214) | #2214 `81321c271` | Vercel `success` | Nej | Jakob kör acceptansbyggena; inget är kört |
| **B3** Skiss, svar, init, sparad version och användbar sida är skilda händelser; import räknas inte som AI-bygge | Ja (02) | Delvis: trattsteget «byggstart» räknas när bygget tagits emot (#2200); avbruten ström har egen felkod (#2192); «version sparad» och «sida användbar» är skilda steg, och en importerad skiss räknas inte som AI-bygge i registrets `generation.state` (#2223) | #2200 `9d9f3edd3`, #2192 `ec020451d`, #2223 `aceb4ebfe` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | `in-progress` kan bli stående (`SM-187`); «användbar» räknar befordrad, inte verifierad (`SM-188`); JakobScrapes `README.md` och `SAJTMASKIN_HANDOFF.md` beskriver den gamla betydelsen (samordnarens uppgift, inte verifierat här) |
| **B4** Kundens krav följer UI → sparad start → brief → sida; tomma svar, bortval och ändrade svar hanteras | Ja (02, 05 §3B–§3C) | Delvis: bolagets bekräftade omfattning styr första mejlbygget (#2207); byggval över inloggning (#2213); en urkryssad förvald del på kuben når motorn som bortval (#2219) | #2207 `d6658bfc7`, #2213 `2480d6411`, #2219 `0e19c4fa9` | Vercel `success` | Tester, typecheck, granskat; riktigt bygge nej | Plan-läget efter 401/402 (`SM-182`); grindutkastet (`SM-183`); hela kedjan inte provad |
| **B5** Två klick eller flikar, timeout och inloggningsretur ger inga dubbla projekt eller extra kvot | Ja (02, 06 §3) | Delvis: nivåbyte förbrukar inte starten (#2193); en tur per start (#2200); projekttaket prövas före klientens Deep Brief (#2212); omladdning under skick ger ingen ny beställning (#2213) | #2193 `8529d2a17`, #2200 `9d9f3edd3`, #2212 `bbd61d949`, #2213 `2480d6411` | Vercel `success` | Tester, typecheck, granskat; två flikar och Postgres-samtidighet inte provade | Klassiska wizarden i två flikar ger två projekt (`SM-176`) |
| **B6** Känd, okänd, saknad och Övrigt-bransch har samma förväntan och kontraktstest i båda repon | Ja (05 §3B) | Ja: gemensam branschfixtur och test i båda repona (#2215; JakobScrape #40, bara test och fixtur) | #2215 `da6889b65`; JakobScrape #40 `14bdc4c9` till `jakob-branch` | Vercel `success`; dashen: Render-deploy `dep-dcenjq95efls73928p60` live 2026-12-12 16:47 UTC (avläst) | Tester, granskat | JakobScrape har ingen CI, så testet där körs bara för hand |
| **B7** En uttrycklig funktion («Boka ett möte») blir en synlig, fungerande demofunktion | Ja (05 §3B, F04, F14) | Delvis: kubens «Boka ett möte» blir en bokningsförfrågan i demoläge och väljer inte Cal.com (#2219); Sajtagenten får ta med flera kompatibla funktioner i samma bygge (#2221); beställda publika sidor länkas i menyn vid bygget, delvis (#2218) | #2219 `0e19c4fa9`, #2221 `083b04915`, #2218 `954d7a9c4` | Vercel `success`; gatewayns `TOOLS.md` först vid release från `master` | Tester, typecheck, granskat; riktigt bygge nej | Kontroll att vald del finns i byggt resultat saknas; F14: menylänkarna läggs bara till i 3 av 11 riktiga headers i evalfixturerna (samordnarens uppgift, inte verifierat här), och F14 som promptregel är inte påbörjad; bokningsord (`SM-185`); «åt gången» (`SM-189`) |
| **B8** En sida är förval; valda delar blir sektioner; tre sidor är ett tak, inget löfte | Ja (D02, 05 §3C) | Ja: Auto, 1, 2 eller 3 sidor och en sida som förval (fanns före); inga universella mängdkrav i första mejlbygget (#2207) | #2207 `d6658bfc7` | Vercel `success` | Tester; riktigt bygge nej | Att en tunn första sajt räcker syns bara i Jakobs prov |
| **B9** Verifierade kontaktuppgifter enligt policy, utan påhittade uppgifter och utan hela registret till modellen | Ja (F25, 06 §3) | Delvis: registrets adress är källmärkt underlag för Alina i byggaren, inte på sajten (#2205) | #2205 `2b5bdfc3c` | Vercel `success` | Tester och tung CI; riktigt bygge nej | Serverstyrd överföring av bekräftade fakta: PR #2216, öppen vid skrivningen: MERGE-verdikt från granskaren på `63b01b27c`, nytt head `d63c122fa` (ren merge av preview, `buggranskning` `success`), tung CI kör. Uppföljning efter #2216 (spår D, ingen PR än): Alinas ifyllning med bilder, inspect-punkt eller Figma-länk tappar spärrens kännetecken, och råkoden `unconfirmed_register_address` syns på Alinas byggkort (samordnarens uppgift, inte verifierat här) |
| **B10** Varje kvalitets- och retryfall har test och dokumenterad debitering och kvot, också en delvis sparad version | Ja (D04, 05 §3D, F07) | Delvis: avbruten ström (#2192, #2201), återställd version (#2197), högst två gratis reparationer (#2201); en slutligt stoppad version kostar 0 och tar ingen gratisplats, och tre underkännanden per konto och dygn spärrar nya byggstarter (#2210) | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939`, #2210 `6bfe336e9` | Vercel `success` | Tester och tung CI; riktigt bygge nej | F07 (avsnitt 6, punkt 1); `SM-178`; `SM-180` |
| **K1** Ett körnings-id följer Alina, brief, kodgenerering, verifiering, reparation, shadow och media | Ja (02) | Delvis: Alinas turer får chatt, session och gäst; finalize skriver körningens eget `run_id` (#2202); shadow-raderna har `run_id` (#2217) | #2202 `e2845b9cd`, #2217 `eeea0a887` | Vercel `success` | Tester; riktigt bygge nej | Kedjan inte mätt |
| **K2** Egenkostnad skild från kunddebiterbar kostnad; betalda fel och shadow syns; okänd kostnad är inte noll | Ja (D04, F30) | Delvis: Alinas turer som egenkostnad (#2202); shadow-anropen och Alinas tips- och demoanrop journalförs som egenkostnad med `customerBillable: false`, och okänd kostnad blir `NULL` med `costStatus` `unknown` (#2217) | #2202 `e2845b9cd`, #2217 `eeea0a887` | Vercel `success` | Tester, typecheck, granskat; avräkningens SQL inte körd mot en shadow-rad | `SM-170`; `SM-175`; källanalys och webbsökning utan märkning (`SM-184`) |
| **K3** Faktisk modell, nivå och prisversion fryses; okänd nivå märks | Ja (raden 2026-12-11, D03) | Ja för nya rader: serverad nivå (#2191), Alinas Fast-tur och bildrader (#2202) | #2191 `c0346a13d`, #2202 `e2845b9cd` | Vercel `success` | Tester; riktigt bygge nej | Alinas standardväg förblir `unknown` tills gatewayn rapporterar nivån |
| **K4** Hela strömfelkedjan har en uttrycklig kvot- och avdragsregel; ingen dubbeldebitering | Ja (D04, 05 §3D) | Delvis: #2192, #2197, #2201, #2210 | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939`, #2210 `6bfe336e9` | Vercel `success` | Tester och tung CI | `SM-180`; F07; inget Postgres-test för bokningslåset |
| **K5** Startkrav, slutavdrag, text vid lågt saldo och paketvärde är begripliga och stöds av data | Ja (D03, raden 2026-12-11) | Delvis: startkraven höjda (#2191) | #2191 `c0346a13d` | Vercel `success` | Tester | Kalibrering mot representativa data inte gjord |
| **K6** Hela kundresan (skiss, wizard, tal, Alina, init, uppföljning, retry) går att summera utan dubbelräkning | Ja (02, F21) | Inte påbörjat (mätning) | – | – | Nej | Mät efter Jakobs prov |

Dagens övriga PR:er: #2195 (hjärtslaget vilar i dold flik, mindre Redis-last),
#2203 (kvalitetsgrindens typkontroll länkar paketen, avsnitt 4), #2199 och
#2204 (bugglistan och tung CI), #2206 (beslutsregistret), #2208 och #2209
(gatewayn, avsnitt 4), #2220 (Alinas röstspår väljer snabb, mellan eller stark
nivå per tur, `c53f92584`; Alinas frågeigenkänning `SM-186`) och #2222 (F24:
`GET /api/engine/postchecks` svarar med begränsad status och körnings-ID, och
ett Postgres-test för claim och försökstak, `41bbdb9f0`) och #2224 (F23: högst
sex schemalagda omstarter per version i `starting` eller `superseded`, med
fördubblad väntan, `a42aa5e1b`). F23 är förberett, inte påslaget (avsnitt 6).

#2210 (D04 med ägarens preciseringar A–D) är mergad, `6bfe336e9`. Öppna PR:er vid skrivningen: #2216 (B9, öppen vid skrivningen: MERGE-verdikt från granskaren på `63b01b27c`, nytt head `d63c122fa` (ren merge av preview, `buggranskning` `success`), tung CI kör) och #2226 (F14 som regel till modellen, utkast, head `d4044cd53`, under granskning enligt samordnaren).

## 3. Dokument 06 §3: de åtta områdena

| Område | Läge | Kvar | Kriterier |
|---|---|---|---|
| 1. Slutligt kvalitetsunderkänd leverans | Beslutat (D04, ägarens preciseringar A–D), genomfört och mergat (#2210 `6bfe336e9`), Vercel `success`; inte provat | F07, pågår i spår A, ingen PR än (avsnitt 6, punkt 1) | B10, K4 |
| 2. Gratis reparation och eget avbrott | Genomfört och mergat (#2201 `fafb99939`), preview | `SM-180`; Postgres-test för bokningen | B10, K4 |
| 3. Kostnadsjournal och shadow | Delvis: #2202 `e2845b9cd`; shadow och Alinas tips och demo som egenkostnad (#2217 `eeea0a887`) | `SM-170`; `SM-175`; `SM-184`; avräkningens SQL mot en shadow-rad | K1, K2 |
| 4. Projektgräns före brief | Genomfört och mergat (#2212 `bbd61d949`), preview | – | B5, K2 |
| 5. Val över inloggning | Genomfört och mergat (#2213 `2480d6411`), preview | `SM-182`; `SM-183` | B4, B5 |
| 6. Första mejlbyggets omfattning | Genomfört och mergat (#2207 `d6658bfc7`), preview | Inget provbygge kört | B4, B8 |
| 7. Adress och bekräftade fakta | Delvis: underlag för Alina (#2205 `2b5bdfc3c`); den serverstyrda överföringen: PR #2216, öppen vid skrivningen: MERGE-verdikt från granskaren på `63b01b27c`, nytt head `d63c122fa` (ren merge av preview, `buggranskning` `success`), tung CI kör | Uppföljnings-PR för granskningens fynd 1 och 3 (spår D) | B9 |
| 8. Mejllänkar och bransch | Genomfört: JakobScrape #39 och #40 mergade, gemensamt kontraktsprov i båda repona (#2215 `da6889b65`) | JakobScrape saknar CI | B1, B6 |

## 4. Driftsatt i dag

| Tjänst | Release | Bevis | Inte provat | Återställning |
|---|---|---|---|---|
| Vercel preview | Grenen `preview` står på `6bfe336e98e700e7fdf116c5e3420e0ba192338b` (#2210). Vercels commitstatus: `a42aa5e1b` (#2224) `success` 18:10 UTC, `6bfe336e9` (#2210) `success` 18:13 UTC, 2026-12-12 (avläst). Att `preview.sajtmaskin.se` pekar på en viss deploy är inte avläst här | GitHubs commitstatus | Ett riktigt bygge | Vercels rollback till föregående deploy |
| Fly `vm-fly-jakem` (preview-host och gästbild, delas av dev, preview och master) | Release `b62229329a4ce46c70752cc73c0af2bb4c5e283d`, gästbild `g19360c424d30-b62229329` (#2203) | Health godkänd, rökprov 17,4 s (samordnarens rapport) | `guest-verify-deps` i ett riktigt bygge | Föregående gästbild `gafe1951ba2b3-350d2909c` |
| Render `openclaw-sajtagenten` (Alinas gateway, delad med produktionen) | Deploy `dep-dcegtr8jo6nc73c1ii3g`, live 2026-12-12 09:11 UTC, från master (#2208: #2147 plockad på master, utan #2109). #2221:s ändring i `TOOLS.md` är inte med; den når gatewayn vid nästa release från `master` | Bootlogg: `dreaming=off`, tio oanvända plugins av, `http server listening (4 plugins: anthropic, device-pair, memory-core, openai)`; `GET https://sajtmaskin.se/api/openclaw/health` gav 200 och `readiness: "ready"` | En riktig chattur och en `alina-init`-tur | Render-rollback till `dep-dcbbd1s0916s73el4q7g` |
| Render `sajtmaskin-dash` (JakobScrape) | Deploy `dep-dcenjq95efls73928p60` från `jakob-branch` `14bdc4c9` (JakobScrape #40), live 2026-12-12 16:47 UTC | Renders deploylista (avläst) | – (bara test och fixtur) | Render-rollback till `dep-dcefu7e8bjmc7381f43g` (#39) |

- **master:** `cd44711aa843bd0465f3b3cffb33930cf5957c1f` (#2208). Inget av
  dagens PR:er efter #2209 är på master. Vilken deploy sajtmaskin.se kör är
  inte kontrollerat i det här kvittot.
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
- Efter proven: mät `guest-verify-deps`, byggtiden och kundresan (K6).

## 6. Kvar

### Kvar av fas två, i ordning

1. F07, pågår i spår A, ingen PR än. #2210 (D04 med ägarens preciseringar A–D,
   som besvarade de två ägarfrågorna om den fjärde underkända versionen och
   ett senare godkännande) är mergad, `6bfe336e9`. Kvar enligt samordnaren
   (inte verifierat här): R1, R2 och R3, F2-vägarna, att Deep Brief går förbi
   byggspärren, och att en schemalagd reparation debiterar kunden (punkt 5 b).
2. B9: PR #2216, öppen vid skrivningen: MERGE-verdikt från granskaren på `63b01b27c`, nytt head `d63c122fa` (ren merge av preview, `buggranskning` `success`), tung CI kör. Därefter spår D:s uppföljnings-PR (B9-raden i avsnitt 2) och
   bugglistans `SM-190` och `SM-191`.
3. Kostnadsjournalens rester: `SM-170`, `SM-175`, `SM-184`.
4. F14: menylänkarna är delvis gjorda (#2218 `954d7a9c4`); F14 som promptregel är inte påbörjad.
5. F23, schemalagd serveråterupptagning: koden och Postgres-testet för claim och
   försökstak (#2222) och taket för schemalagda omstarter (#2224) är mergade,
   men schemat är **inte påslaget** (inget schema i `vercel.json`). Villkor före
   aktivering:
   - (a) schemat slås på i en miljö först när #2224 är utrullad där (på
     preview sedan `a42aa5e1b`, inte på `master`), och slås av före en
     återställning till kod utan #2224;
   - (b) **ägarfråga:** en schemalagd reparation bokförs i dag på kundens konto
     inom versionens budget (`verify-run.ts` →
     `settleExistingGenerationBillingIfPresent`). Samordnarens rekommendation är
     att den inte ska debitera kunden; ägarens besked saknas;
   - (c) kostnaden är skattad, inte mätt (granskarens skattning för #2224):
     0,05–0,20 USD per förarbete, högst 58 förarbeten, alltså högst 3–12 USD
     per fastnad version; i värsta fall cirka 0–60 USD per dygn på preview,
     plus modellkostnad. Dygnssiffran ligger över gränsen för kostnadsbesked
     (50 USD);
   - (d) om schemats anrop tar sig förbi Vercel Authentication på preview är
     inte prövat.
6. Bugglistans rader från dagens granskningar: `SM-182`–`SM-189`, och de äldre
   `SM-178`, `SM-180` och `SM-181`.
7. Jakobs acceptansprov enligt provrecepten (B2) och mätningarna i avsnitt 5.
8. F22: kontrollera prewarm-flaggan i Vercel och stäng av den.
9. Upstash betalnivå (D05, Jakobs kort).
10. Gatewayns minne mäts (avsnitt 4).
11. Egen liten ändring: regelfilerna säger fortfarande «DB-apply kräver eget
    uppdrag» (`.cursor/rules/git.mdc:28`, `.claude/rules/git.md:25`,
    `.cursor/rules/pr-merge.mdc:86-87`), som dokument 05 §3A ersatt med kort
    besked. Projiceras med `npm run claude:sync`.

### Hör till fas tre

- Dokument 04:s förberedelseyta i byggaren («Bygg direkt» och «Förbered med
  Alina»), valfri Alina före init och återbruk av brief.
- Ändra skissen före byggstart. Ägaren vill att Alina sätter samman och ändrar
  skissen på `/q`; det arbetet ägs av hans separata chatt (beslutsraden
  2026-12-12 Kostnadsfri / Alina och skissen på `/q`).
- Katalog och dossiers i Backoffice (F03).
- Inspiration och design: fotomotiv, layout, färg och stil åtskilda.
- Kostnad och kvalitet efter små mätningar (F18, F21).

### Inte visat i koden, följs upp

Bugglistan tar bara fel som är visade i koden. De här punkterna är inte det:

- **#2217, testlucka:** avräkningens SQL (filtret på `version_id`, och kravet
  på `meta.claimKey` i återställningen och avstämningen) är inte körd mot en
  riktig shadow-rad i Postgres; enhetstesterna visar filtret.
- **#2219:** ingen kontroll av att den del kunden valt på kuben faktiskt finns i
  det byggda resultatet.
- **#2221:** tokenbudgetens siffror finns inte i Sajtagentens kontext, så
  prompten kan bara säga «dela upp». Ett acceptansprov av F04 på preview är
  inte tillförlitligt före gatewayreleasen från `master`.
- **#2222, inaktuella kommentarer:** `verify-run.ts:509-511` och
  `postchecks.test.ts:503-504` säger att rutten returnerar `results[].outcome`;
  sedan #2222 returnerar den bara antal och skäl. Bara text.
- **Manuella reparationsvägen** lämnar tillbaka en gratis bokning vid varje
  fel, också `QualityGateUnavailableError` efter att fixern kört
  (`src/app/api/engine/chats/[chatId]/repair/route.ts:983-1028`). Beslutsraden
  om taket för gratis reparationer räknar 503 och 500 som återlämning; en väg
  förbi taket kräver upprepat fel hos oss och är inte reproducerad.
- **Postgres-test** saknas för bokningslåset i `generation_billings` och för
  vaktens JSON-fråga: en testlucka, inget visat fel.
- **«Publicera om med fix»** (`src/app/api/v0/deployments/repair/route.ts`)
  bokar ingenting. Routen har hastighetsgräns och idempotens; om de räcker är
  inte granskat.
- **#2205, adressfiltret:** ovanliga c/o-, vånings- och lägenhetsformer (0
  träffar i 6 833 leads), `Gata 12-3` och kyrilliska tecken som liknar latinska
  är hypotetiska, och dokument 06 stoppar fler regexfilter. «Storgatan, 12»
  avvisas avsiktligt enligt beslutsraden, och att skyddet är en
  promptinstruktion står också där. Gatewayns sessionstranskript (upp till 14
  dygn eller 500 poster) är inte kontrollerade på disken.
- **#2205, kontot sparat:** Alina får inte adressen efter att kunden sparat
  kontot. PR #2216 låter läsningen följa inbjudans bindning till bolagets
  konto; tills den är mergad gäller beslutsraden.
- **#2203:** en kommentar i `preview-host/src/runtime/verify-jobs.js` lovar
  mer än README; bara text. Kod som `postinstall` genererar ur andra filer är
  inte prövad mot fingeravtrycket (`npm-shrinkwrap.json` och `file:`/`link:` är
  `SM-181`).
- **#2200, «Bygget har redan startats»:** efter ett misslyckat bygge med
  förlorad ström står `sentAt` kvar tills klienten lämnar tillbaka starten
  (`src/lib/db/services/kostnadsfri-quick-start.ts:302` och `:376-377`,
  `src/lib/db/services/kostnadsfri-campaign.ts:773`). Var kunden faktiskt ser
  texten är inte spårat.
- **#2200, annan flik:** `releaseQuickStart` läser inte `sentAt`
  (`kostnadsfri-quick-start.ts:366-377`), så en annan flik kan lämna tillbaka
  starten under ett pågående bygge. Ingen följd är visad: chattens lås och
  nästa version stoppar en andra tur. Flikar med gammal klientkod är
  övergående.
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

## 7. Läsordning för nästa agent

1. Handoffen (exakt id från samordnaren) och det här kvittot.
2. Dokument 02, 05 och 06 i `Desktop\granskning-sajtmaskin`: kravbas, beslut
   och avslut.
3. Dokument 03 och 04 före förbättringarna i fas tre.
4. Dokument 01 som avslutningschecklista.
5. I repot: [beslutsregistret](../../../decisions/README.md) och
   [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Livekod och aktuella tester
   avgör vad som redan är gjort.
