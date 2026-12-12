# Fas två: kvitto per kriterium

Status: active (delstatus, fas två är inte stängd)
Skrivet 2026-12-12 från `preview` `d6658bfc7` (efter #2207).

Det här är ett kvitto, ingen plan. Planen är ägarens dokument 02 (kriterierna
B1–B10 och K1–K6), 05 (beslut och arbetsordning) och 06 (avslut av fas två) i
mappen `Desktop\granskning-sajtmaskin`, utanför repot. Besluten står i
[beslutsregistret](../../../decisions/README.md) (raderna 2026-12-12 och
[Avgjorda frågor 2026-12-12](../../../decisions/README.md#avgjorda-frågor-2026-12-12)),
och fel i [bugglistan](../../../../BUG-SWARM-BACKLOG.md). Filen visar bara läget
per kriterium. Den skrivs om när läget ändras; git är historiken.

## 1. Läget i en mening

Fas två är **inte stängd, och fas två är inte kodklar**: ungefär 40 % av
kodkriterierna är uppfyllda (skattning: 2 av 16 helt, 11 delvis, 3 inte
påbörjade), och 0 % är provat med ett riktigt bygge.

Statusen «fas två kodklar – liveacceptans väntar» gäller först när D04:s
allmänna regel är mergad (PR #2210, avsnitt 3 område 1), när de övriga fem
ofärdiga områdena i avsnitt 3 är klara (3, 4, 5, 7 och 8) och när
provrecepten per mejlväg är skrivna (avsnitt 5).

## 2. Kriterierna B1–B10 och K1–K6

Mergat betyder mergat till `preview`. ¹ Vercels preview-alias: se avsnitt 4.
Inget kriterium är provat med ett riktigt bygge; Jakob startar de betalande
proven (D01).

| Kriterium (dokument 02) | Beslutat | Implementerat | Mergat | Driftsatt | Provat | Kvar |
|---|---|---|---|---|---|---|
| **B1** Alla nya mejlkunder får samma överlämning: samma fakta, svar, plan och bilder ger samma initbeslut | Ja (02, 05 §3B) | Delvis: en start som aldrig nådde servern lämnas ut igen (#2200); kundens val styr första mejlbygget (#2207) | #2200 `9d9f3edd3`, #2207 `d6658bfc7` | preview¹ | Tester och CI; riktigt bygge nej | Serverstyrd överföring av bekräftade fakta; val över inloggning (`SM-144`) |
| **B2** Kortlänk, reservlänk och kod provas med samma syntetiska företag | Ja (D01) | Inget att koda (prov) | – | – | Nej | Provrecept per mejlväg är inte skrivna; Jakob kör proven |
| **B3** Skiss, svar, init, sparad version och användbar sida är skilda händelser; import räknas inte som AI-bygge | Ja (02) | Delvis: trattsteget «byggstart» räknas när bygget tagits emot (#2200); avbruten ström har egen felkod (#2192) | #2200 `9d9f3edd3`, #2192 `ec020451d` | preview¹ | Tester; riktigt bygge nej | Övriga händelser inte verifierade mot koden |
| **B4** Kundens krav följer UI → sparad start → brief → sida; tomma svar, bortval och ändrade svar hanteras | Ja (02, 05 §3B–§3C) | Delvis: bolagets bekräftade omfattning styr första mejlbygget (#2207) | #2207 `d6658bfc7` | preview¹ | Tester; riktigt bygge nej | Byggval försvinner vid Google-inloggning (`SM-144`); hela kedjan inte provad |
| **B5** Två klick eller flikar, timeout och inloggningsretur ger inga dubbla projekt eller extra kvot | Ja (02, 06 §3) | Delvis: nivåbyte förbrukar inte starten (#2193); en tur per start (#2200) | #2193 `8529d2a17`, #2200 `9d9f3edd3` | preview¹ | Tester och tung CI; två flikar och Postgres-samtidighet inte provade | Klassiska wizarden i två flikar ger två projekt (`SM-176`); `SM-144` |
| **B6** Känd, okänd, saknad och Övrigt-bransch har samma förväntan och kontraktstest i båda repon | Ja (05 §3B) | Delvis: Sajtmaskins neutrala tema finns; JakobScrape #39 i eget repo | JakobScrape #39 `0ef92cc2` (inte verifierat här) | JakobScrape: rapporterat live (inte verifierat här) | Nej | Gemensamt kontraktsprov |
| **B7** En uttrycklig funktion («Boka ett möte») blir en synlig, fungerande demofunktion | Ja (05 §3B, F04, F14) | Inte påbörjat i den här omgången; kodläget inte verifierat | – | – | Nej | Kontrollera mot koden före nytt arbete |
| **B8** En sida är förval; valda delar blir sektioner; tre sidor är ett tak, inget löfte | Ja (D02, 05 §3C) | Ja: Auto, 1, 2 eller 3 sidor och en sida som förval (fanns före); inga universella mängdkrav i första mejlbygget (#2207) | #2207 `d6658bfc7` | preview¹ | Tester; riktigt bygge nej | Att en tunn första sajt räcker syns bara i Jakobs prov |
| **B9** Verifierade kontaktuppgifter enligt policy, utan påhittade uppgifter och utan hela registret till modellen | Ja (F25, 06 §3) | Delvis: registrets adress är källmärkt underlag för Alina i byggaren, inte på sajten (#2205) | #2205 `2b5bdfc3c` | preview¹ | Tester och tung CI; riktigt bygge nej | Serverstyrd överföring av bekräftade fakta (adress, kontakt) |
| **B10** Varje kvalitets- och retryfall har test och dokumenterad debitering och kvot, också en delvis sparad version | Ja (D04, 05 §3D, F07) | Delvis: avbruten ström (#2192, #2201), återställd version (#2197), högst två gratis reparationer (#2201) | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939` | preview¹ | Tester och tung CI; riktigt bygge nej | Slutligt underkänd version kostar 0: skriven i PR #2210, inte mergad, granskningen underkänd (`SM-177`); F07; `SM-178`; `SM-180` |
| **K1** Ett körnings-id följer Alina, brief, kodgenerering, verifiering, reparation, shadow och media | Ja (02) | Delvis: Alinas turer får chatt, session och gäst; finalize skriver körningens eget `run_id` (#2202) | #2202 `e2845b9cd` | preview¹ | Tester; riktigt bygge nej | Shadow utanför journalen (F30); kedjan inte mätt |
| **K2** Egenkostnad skild från kunddebiterbar kostnad; betalda fel och shadow syns; okänd kostnad är inte noll | Ja (D04, F30) | Delvis: Alinas turer journalförs som egenkostnad utan `version_id` och tas aldrig in i versionens debitering (#2202); okänd nivå märks `unknown` sedan #2094 | #2202 `e2845b9cd` | preview¹ | Tester | Shadow (F30) inte påbörjat; `SM-170`; `SM-175` |
| **K3** Faktisk modell, nivå och prisversion fryses; okänd nivå märks | Ja (raden 2026-12-11, D03) | Ja för nya rader: serverad nivå (#2191), Alinas Fast-tur och bildrader (#2202) | #2191 `c0346a13d`, #2202 `e2845b9cd` | preview¹, inte master | Tester; riktigt bygge nej | Alinas standardväg förblir `unknown` tills gatewayn rapporterar nivån |
| **K4** Hela strömfelkedjan har en uttrycklig kvot- och avdragsregel; ingen dubbeldebitering | Ja (D04, 05 §3D) | Delvis: #2192, #2197, #2201 | #2192 `ec020451d`, #2197 `87950dc85`, #2201 `fafb99939` | preview¹ | Tester och tung CI | `SM-180`; D04 (#2210, inte mergad); inget Postgres-test för bokningslåset |
| **K5** Startkrav, slutavdrag, text vid lågt saldo och paketvärde är begripliga och stöds av data | Ja (D03, raden 2026-12-11) | Delvis: startkraven höjda (#2191) | #2191 `c0346a13d` | preview¹ | Tester | Kalibrering mot representativa data inte gjord |
| **K6** Hela kundresan (skiss, wizard, tal, Alina, init, uppföljning, retry) går att summera utan dubbelräkning | Ja (02, F21) | Inte påbörjat (mätning) | – | – | Nej | Mät efter Jakobs prov |

Dagens övriga PR:er: #2195 (hjärtslaget vilar i dold flik, mindre Redis-last),
#2203 (kvalitetsgrindens typkontroll länkar paketen, avsnitt 4), #2199 och
#2204 (bugglistan och tung CI), #2206 (beslutsregistret), #2208 och #2209
(gatewayn, avsnitt 4).

## 3. Dokument 06 §3: de åtta områdena

| Område | Läge | Kvar | Kriterier |
|---|---|---|---|
| 1. Slutligt kvalitetsunderkänd leverans | Beslutat (D04) och skrivet i PR #2210; inte mergat, inte driftsatt, inte provat. PR:n är ett utkast, och den oberoende granskningen på head `23b21ff1b6a3d99874f2f4f4e5aa1acc7f894372` underkände den (`buggranskning=failure`): fyra P2 och två P3. Arbetskopian `underkand` och grenen står kvar för nästa agent | Rätta fynden, ny granskning, merge; två ägarfrågor (avsnitt 6); F07; `SM-177` | B10, K4 |
| 2. Gratis reparation och eget avbrott | Genomfört och mergat (#2201 `fafb99939`), preview | `SM-180`; Postgres-test för bokningen | B10, K4 |
| 3. Kostnadsjournal och shadow | Delvis (#2202 `e2845b9cd`) | Shadow (F30); `SM-170`; `SM-175` | K1, K2 |
| 4. Projektgräns före brief | Inte påbörjat | `SM-156` visar felet i koden | B5, K2 |
| 5. Val över inloggning | Inte påbörjat | `SM-144` | B4, B5 |
| 6. Första mejlbyggets omfattning | Genomfört och mergat (#2207 `d6658bfc7`), preview. Två oberoende granskningar, den sista godkänd utan fynd; tung CI grön efter en omkörning (det röda testet låg utanför PR:n, avsnitt 6) | Inget provbygge kört | B4, B8 |
| 7. Adress och bekräftade fakta | Delvis: underlag för Alina (#2205 `2b5bdfc3c`) | Serverstyrd överföring av bekräftade fakta | B9 |
| 8. Mejllänkar och bransch | JakobScrape #39 mergad (inte verifierat här) | Gemensamt kontraktsprov | B1, B6 |

## 4. Driftsatt i dag

| Tjänst | Release | Bevis | Inte provat | Återställning |
|---|---|---|---|---|
| Vercel preview | Vid kvittots skrivning körde `preview.sajtmaskin.se` deploy `dpl_5WiCFgBJYfMuL6seSxorUxDu7gPk` från `d6658bfc7e22767ce2bb5f48f1ed5707ccbeeb0c` (Ready, 2026-12-12 10:33 svensk tid). Kvittots egen PR ändrar bara docs och arbetsflödesfiler | Samordnarens avläsning | Ett riktigt bygge | Vercels rollback till föregående deploy |
| Fly `vm-fly-jakem` (preview-host och gästbild, delas av dev, preview och master) | Release `b62229329a4ce46c70752cc73c0af2bb4c5e283d`, gästbild `g19360c424d30-b62229329` (#2203) | Health godkänd, rökprov 17,4 s (samordnarens rapport) | `guest-verify-deps` i ett riktigt bygge | Föregående gästbild `gafe1951ba2b3-350d2909c` |
| Render `openclaw-sajtagenten` (Alinas gateway, delad med produktionen) | Deploy `dep-dcegtr8jo6nc73c1ii3g`, live 2026-12-12 09:11 UTC, från master (#2208: #2147 plockad på master, utan #2109) | Bootlogg: `dreaming=off`, tio oanvända plugins av, `http server listening (4 plugins: anthropic, device-pair, memory-core, openai)`; `GET https://sajtmaskin.se/api/openclaw/health` gav 200 och `readiness: "ready"` | En riktig chattur och en `alina-init`-tur | Render-rollback till `dep-dcbbd1s0916s73el4q7g` |

- **master:** `cd44711aa843bd0465f3b3cffb33930cf5957c1f` (#2208). master är
  förfader till preview igen (synk-PR #2209, mergecommit
  `132576b240bbce783de699a40299c4c55f8c1f8f`). Vilken deploy sajtmaskin.se kör
  är inte kontrollerat i det här kvittot.
- **preview:** `d6658bfc7e22767ce2bb5f48f1ed5707ccbeeb0c` vid kvittots
  skrivning; kvittots egen merge flyttar preview med bara docs och
  arbetsflödesfiler.
- **Gatewayns minne:** kvarvarande tillväxt cirka 0,2 GB per dygn (skattning).
  Mät efter releasen; ingen nattlig omstart är införd (dokument 06 §4).

## 5. Förberett för ägarens prov

- Jakob startar de betalande provbyggena per mejlväg och gör kortinmatningen
  själv (Upstash, D05).
- **Provrecept per mejlväg är inte skrivna.** Nästa agent skriver dem (B2,
  dokument 05 §7 punkt 6): init efter skiss, omladdning och två flikar, bortval
  och företagsfakta, ett avbrott eller underkännande, kostnad och kvot.
- Efter proven: mät `guest-verify-deps`, byggtiden och kundresan (K6).

## 6. Kvar

### Kvar av fas två, i ordning

1. PR #2210 (D04: slutligt underkänd version kostar 0 och tar ingen gratisplats)
   rättad, granskad på nytt och mergad; därefter F07. Granskningen underkände
   head `23b21ff1b` med fyra P2: (1) en underkänd version med undantag som
   repareras gratis och godkänns automatiskt efter 5 minuter blir publicerbar
   utan avräkning, så ett godkänt bygge kan bli gratis; (2) en version som tog
   en gratisplats får taket på två gratis reparationer, och efter en betald
   tredje reparation kan kunden debiteras bygget och reparationen fast
   gratisversioner finns kvar; (3) en gratis reparationsbokning som lämnats
   tillbaka efter vårt fel debiteras i efterhand när undantaget faller;
   (4) definitionen i `llm-pipeline.md` stämmer inte med koden (vår egen
   krasch i verifieringen ger också `failed` och slutligt stopp). Granskarens
   prov står i granskningskommentaren på PR #2210. Fel som bara finns på den
   omergade grenen står inte i bugglistan.
   - **Väntar på ägaren:** vad händer med den fjärde underkända versionen
     samma dag: debiteras som i dag, stopp eller fråga kunden?
   - **Väntar på ägaren:** får undantaget falla när versionen godkänns senare?
2. Shadow-anropen i kostnadsjournalen som egen kostnad (F30, K2); `SM-170`,
   `SM-175`.
3. Projektgränsen före brief (`SM-156`).
4. Kundens val över inloggning, omladdning och återbesök, utan dubbla
   beställningar (`SM-144`).
5. Serverstyrd överföring av bekräftade fakta (adress, kontakt) till
   byggunderlaget (B9).
6. Gemensamt kontraktsprov för bransch med JakobScrape (B6).
7. Provrecept per mejlväg (B2); sedan Jakobs prov och mätningarna i avsnitt 5.
8. Kontrollera B7, F04 och F14 mot koden.
9. F22: kontrollera prewarm-flaggan i Vercel och stäng av den.
10. Upstash betalnivå (D05, Jakobs kort).
11. Gatewayns minne mäts (avsnitt 4).
12. Bugglistans rader, bland dem `SM-178`, `SM-180` och `SM-181`.
13. Egen liten ändring: regelfilerna säger fortfarande «DB-apply kräver eget
    uppdrag» (`.cursor/rules/git.mdc:28`, `.claude/rules/git.md:25`,
    `.cursor/rules/pr-merge.mdc:86-87`), som dokument 05 §3A ersatt med kort
    besked. Projiceras med `npm run claude:sync`.

### Hör till fas tre

- Dokument 04:s förberedelseyta i byggaren («Bygg direkt» och «Förbered med
  Alina»), valfri Alina före init och återbruk av brief.
- Ändra skissen före byggstart.
- Katalog och dossiers i Backoffice (F03).
- Inspiration och design: fotomotiv, layout, färg och stil åtskilda.
- Kostnad och kvalitet efter små mätningar (F18, F21).

### Inte visat i koden, följs upp

Bugglistan tar bara fel som är visade i koden. De här punkterna är inte det:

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
  kontot. Det är avsiktligt enligt beslutsraden, men raden om adressens
  stoppgräns kräver kontinuitet när kampanjkontot tas över. Avgörs i punkt 5
  ovan.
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
