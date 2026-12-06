# Helhetsgranskningen 2026-12-06: masterplan

Status: aktiv. Granskningens bas: `preview` @ `54423dc72`. Läge efter våg 3
(2026-12-06): `preview` @ `cf48a491e`, produktion `master` @ `e296d3602`
(oförändrad, ingen promote).

Planen samlar det som en extern helhetsbedömning och en oberoende granskning i
tolv delar kom fram till. Granskningen körde 22 agenter read-only; alla 23 höga
och kritiska fynd motgranskades (3 höll fullt, 20 höll i sak med sänkt allvar,
inget föll). De 89 lägre fynden är inte motgranskade.

Varje aktivitet är en PR mot `preview`. Bevis med fil:rad står i aktivitetsfilen
och gäller `54423dc72`; kontrollera mot aktuell HEAD innan du ändrar. Varje
aktivitetsfil har avsnittet "Läge efter våg 3" direkt efter faktatabellen: PR,
byggda och kvarstående åtgärder och uppföljningar ur granskningarna. PR-läget är
kontrollerat mot GitHub; granskningsfynden kommer från PR-texterna och
orkestratorns logg.

## Läget i en tabell

Produktionen är oförändrad tills promote. "Åtgärdat på preview" betyder mergat
till `preview`, inte promotat till `master`.

| Fynd | Allvar | Var | Aktivitet | Läge |
|---|---|---|---|---|
| Koden värderar en credit till 3 kr, paketen säljer den för 1 kr inklusive moms. Kunden betalar cirka 53 % av modellkostnaden netto. Bekräftat i `/admin/priser` 2026-12-06. | Kritiskt | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) | Återstår. Rättningen ligger i #1954 (öppen draft) och väntar på ägarens bekräftelse. Produktionen räknar 3 kr tills ägaren ändrar `/admin/priser`. |
| Räcker inte saldot vid avräkningen sparas versionen ändå och kan laddas ner obetald. Går att upprepa. | Hög | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) | Återstår. Samma PR (#1954). |
| Publicerad designsida med demoformulär tappar besökarens meddelande; ägaren varnas inte. | Hög | Produktion | [H02](aktiviteter/H02-arlig-publicering.md) | Åtgärdat på preview (#1949): varning och bekräftelse före publicering. |
| Deploy-POST kan skicka en annan revision än den godkända. | Medel | Produktion | [H01](aktiviteter/H01-publicera-godkand-revision.md) | Åtgärdat på preview (#1948). CAS för in-place-skrivare återstår. |
| Anonym Alina-chatt når starkaste modellen utan kvot eller kostnadslogg. | Medel | Produktion | [H04](aktiviteter/H04-alina-kostnadsskydd.md) | Åtgärdat på preview (#1958). Gatewayns samtidighetstak gäller först efter en Render-deploy. |
| Skärmbilder från markeringsverktyget skickas med order att bäddas in. | Medel | Produktion | [H10](aktiviteter/H10-bild-logga-referens.md) | Åtgärdat på preview (#1951). Inte provat i ett riktigt bygge. |
| Fly-hosten körde en omergad grencommit. Omdeployad 2026-12-06 på ägarens begäran (v75 från `54423dc72`, då previews head; hosten kör #1945 före promote, vilket även v74 gjorde). | Medel | Produktion | [H06](aktiviteter/H06-fly-host-deploygrind.md) | Omdeploy klar. Deploygrind och efterkontroll åtgärdade på preview (#1959). Automatisk deploy (H06b) väntar på ägaren. |
| Branschprofilen för hantverk når inte variantvalet. | Medel | Preview | [H08](aktiviteter/H08-bransch-variant-och-mallurval.md) | Åtgärdat på preview (#1960). Embeddings väntar på ägarens regenerering. |
| Briefens antaganden visas bara för admin; påhittspärren gäller bara order på högst 30 ord. | Medel | Preview | [H09](aktiviteter/H09-brief-antaganden-och-pahittsparr.md) | Åtgärdat på preview (#1953). |
| Byggmodellen ser alltid samma första objekt i en registergrupp. | Medel | Preview | [H07](aktiviteter/H07-registervag-urval-och-krock.md) | Åtgärdat på preview (#1956). Effekten är inte mätt (eval kräver budget, J6). |
| 10 av 11 hårda dossiers saknar ett aktuellt godkänt prov, och det sista (`openai-chat`) blir för gammalt 2026-12-10; ingen leverantörskoppling har provats live. | Medel | Båda | [H14](aktiviteter/H14-dossier-bevis-och-katalog.md) | Återstår. Liveprov väntar på testkonton. #1965 (mergad till preview) binder beviset till innehållet och sätter alla 40 dossiers till `unverified`. |

## Vågor

Ordningen är pengar och ärliga löften först, sedan det som blockerar promote av
de sex PR:erna på preview, sedan agent, dossiers och kundunderlag.

| Våg | Aktivitet | Insats | Påverkan | Status | PR |
|---:|---|---|---:|---|---|
| 1 | [H01 Publicera godkänd revision](aktiviteter/H01-publicera-godkand-revision.md) | S | 3 | Mergad (åtgärd 1, 3 utan kolumn). Åtgärd 2 återstår. | #1948 |
| 1 | [H02 Ärlig publicering](aktiviteter/H02-arlig-publicering.md) | M | 5 | Mergad (åtgärd 1; 2 och 3 delvis). Resten av 2 hör till H13/H14. I 3 återstår `mailto:`-alternativet (ägarbeslut, B2-T1) och dialogen vid portalens "Publicera om". | #1949 |
| 1 | [H03 Ekonomi](aktiviteter/H03-ekonomi-credits-avrakning.md) | M | 5 | Öppen draft. Väntar på ägarens bekräftelse; konflikt mot preview. | #1954 |
| 1 | [H05 Kontaktformulär](aktiviteter/H05-kontaktformular-spamskydd-resendvag.md) | S | 4 | Mergad (åtgärd 1-3) | #1952 |
| 1 | [H09 Brief](aktiviteter/H09-brief-antaganden-och-pahittsparr.md) | M | 4 | Mergad (åtgärd 1-4; 1 delvis). Åtgärd 5 återstår. | #1953 |
| 1 | [H10 Bild och logga](aktiviteter/H10-bild-logga-referens.md) | M | 4 | Mergad (åtgärd 1-3). Åtgärd 4-7 återstår. | #1951 |
| 2 | [H04 Alina kostnadsskydd](aktiviteter/H04-alina-kostnadsskydd.md) | S | 4 | Mergad (åtgärd 1-3; 4 delvis). Åtgärd 5-6 återstår. | #1958 |
| 2 | [H06 Fly-host deploygrind](aktiviteter/H06-fly-host-deploygrind.md) | S | 4 | Mergad (åtgärd 1-2). Åtgärd 3 (H06b) väntar på ägaren. | #1959 |
| 2 | [H07 Registervägen](aktiviteter/H07-registervag-urval-och-krock.md) | M | 4 | Mergad (7 av 13 åtgärder hela, 3 delvis). Åtgärd 8, 11 och 13 återstår. | #1956 |
| 2 | [H08 Bransch och mallurval](aktiviteter/H08-bransch-variant-och-mallurval.md) | M | 4 | Mergad (åtgärd 1-6; i 2 väntar regenereringen på ägaren). Åtgärd 7 återstår. | #1960 |
| 2 | [H11 Sajtagentens läsning](aktiviteter/H11-sajtagent-lasning-och-diagnos.md) | M | 4 | Mergad (åtgärd 1-3). Åtgärd 4 återstår. | #1957 |
| 2 | [H12 Beroenden](aktiviteter/H12-beroenden-npm-validering.md) | S | 3 | Mergad (åtgärd 1-3; 4 och 5 delvis). Resten av 5 väntar på ägaren; varningen i 4 är valfri. | #1955 |
| 2 | [H17 Admin: konton och nedladdningar](aktiviteter/H17-admin-konton-och-nedladdningar.md) | S | 3 | Mergad | #1961 |
| 3 | [H13 Dossier-inkoppling](aktiviteter/H13-dossier-inkoppling.md) | M | 4 | Mergad (åtgärd 1 och 3, båda delvis). Åtgärd 2 och 4 återstår. | #1966 |
| 3 | [H14 Dossier-bevis och katalog](aktiviteter/H14-dossier-bevis-och-katalog.md) | M | 4 | Mergad (åtgärd 1 och borttagningen av `playable-piano` i 5). Åtgärd 2-4, 6, 7 och resten av 5 återstår; liveprov väntar på testkonton. | #1965 |
| 3 | [H15 Kundunderlag](aktiviteter/H15-kundunderlag-fore-forsta-bygget.md) | M | 5 | Mergad (åtgärd 1). Övriga väntar på ägaren. | #1964 |
| 3 | [H16 Drift och CI](aktiviteter/H16-drift-och-ci-luckor.md) | S | 3 | Mergad (åtgärd 3 och checkpunkten i 6). Åtgärd 1, 2, 4 och 5 återstår och väntar på ägaren. | #1962 |
| 3 | [H16b Commit-skyddet](aktiviteter/H16-drift-och-ci-luckor.md) | S | – | Öppen draft. Ändrar en grind och väntar på ägarbeslut. | #1963 |

Insats: S = högst en halv dags agentarbete, M = 1-3 dagar, L = mer. Planen
själv (H00) är PR #1950. "Mergad" betyder mergad till `preview`; inget är
promotat. GitHub äger PR:ens läge.

## Arbetssätt

- En gren per aktivitet, `claude/hNN-<kort>`, i worktrees under
  `%USERPROFILE%\.cursor\worktrees\sajtmaskin\` (`agent-worktree.mdc`).
  Högst cirka 8 worktrees samtidigt; merge-kön delar en köworktree. Committa
  och pusha efter varje steg.
  - Skäl: Cursor städar worktree-mappen automatiskt (ägarens inställning:
    högst 10 worktrees och 40 GB, var sjätte timme). Enligt orkestratorns logg
    försvann 21 av 27 mappar 2026-12-06 cirka 14:16-14:32, sannolikt av
    städningen. En ocommittad rättning gick förlorad och gjordes om.
- En implementerande agent per aktivitet, därefter en oberoende read-only-granskare
  med ny kontext mot exakt head. Författaren granskar aldrig sig själv.
- Draft-PR tills granskningen sagt MERGE. Vanliga PR:er mergas enligt det stående
  mandatet i `pr-merge.mdc` punkt 4. Betalning, säkerhet, databas (ny migration
  eller schemaändring), CI-behörigheter och grindar väntar på riktad review och
  registrerat ägarbeslut på PR:en (`pr-merge.mdc` punkt 3).
- Full CI-profil körs bara vid `ready_for_review` eller med etiketten
  `run-full-ci` (`scripts/workflow/ci-scope.mjs:113-117`). En push till en PR
  som redan är klar kör lätt profil. Kön gör därför så här: Update branch medan
  PR:n är draft, sedan `gh pr ready`, sedan vänta på den fulla körningen.
- Pre-push-hooken nekar detached HEAD (`scripts/workflow/verify-pr.mjs:178-179`).
  En köworktree behöver därför en lokal hjälpgren.
- Commit-skyddet läser policyn från hook-processens katalog
  (`scripts/workflow/commit-guard.mjs:211` anropar `loadWorkflowInputs()`, som
  har `root = process.cwd()` i `scripts/workflow/path-impact.mjs:300`). En agent som startar utanför en
  checkout nekas därför varje commit. #1963 (H16b) rättar det; tills den är
  mergad startar agenten i en checkout.
- Högst fem skrivande agenter samtidigt, så att typkontroll och tester får plats.
- Ingen promote till `master` utan ägarens uttryckliga beslut.

## Ägarbeslut

Besluten fattades av Jakob i sessionen 2026-12-06. De registreras i
[`docs/decisions/README.md`](../../../decisions/README.md) av den PR som
genomför respektive beslut. M1 läggs in i registret av en vanlig PR mot preview
före promote, och ägarens mandat registreras som GitHub-review eller
PR-kommentar på promote-PR:n (`pr-merge.mdc` punkt 3); promote-grenen får inga
egna commits. Ägarens ord står
ordagrant inom «»; fetstil är en kort sammanfattning av svaret. Allt annat är
orkestratorns standardval och gäller tills ägaren säger annat.

| Beslut | Registrerat 2026-12-06 |
|---|---|
| A1 | I registret på preview (#1958) och som PR-kommentar på #1958 |
| S1 | I registret på preview (#1961) |
| E1-E3 | I #1954 (öppen) och som PR-kommentar där. Ägarens bekräftelse av standardvalen saknas. |
| D2 | I registret på preview (#1965) |
| M1 | Inte registrerat. Görs av en vanlig PR mot preview före promote. |

### Ekonomi (styr H03)

Avräkningen räknar `credits = modellkostnad i kr x påslag / SEK per credit`.
Med påslag 2 och 3 kr per credit blir ett bygge som kostar 10,50 kr 7 credits.
Kunden köpte dem för 7 kr inklusive moms, alltså 5,60 kr netto.

| Beslut | Fråga | Ägarens ord | Standardval (orkestratorn, gäller tills ägaren säger annat) |
|---|---|---|---|
| E1 | Vad är en credit värd? | «1kr till 1credit» | Paketen (49/99/179) och villkoren står kvar. Avräkningens kreditvärde ändras från 3 kr till 1 kr, alltså 100 öre brutto (inklusive moms, samma som paketpriset). |
| E2 | Vilket påslag? | «genereringarna drar alltså 2x (tror jag) eller liknande för vad mina utgifter är gentemot kunden» | Påslag 2 behålls tills vidare. Det ger 1,6 gånger kostnaden netto efter moms; 2,5 ger 2 gånger netto. Ägaren väljer 2 eller 2,5 i admin. |
| E3 | Vad händer när saldot inte räcker vid avräkningen? | «de får generera klart till högst 10kr utöver saldo. De får också ladda ned.» | Saldot får bli högst 10 credits negativt (golv -10). Överskjutande del skrivs av med egen status och etiketten "Avskriven" i admin. Negativt saldo spärrar nästa start tills kontot fyllts på. Nedladdning spärras aldrig på grund av saldo. Klienten visar negativt saldo. |

Ägaren ändrar själv värdet på `/admin/priser` (SEK per credit 3 till 1) när
H03:s nya startkrav är promotade. Ändra det inte tidigare: vid 1 kr kostar ett
Mellan-bygge 11-22 credits mot dagens startkrav 10, och startkraven och
prissidan ändras i H03. #1954 föreslår startkrav för generering: Låg 10,
Mellan 12, Hög 60 och Extra hög 95.

Hosting ger i dag ingen återkommande intäkt: publicering kostar 20 credits en
gång och abonnemangets checkout är avstängd (`site-subscription-offer.ts`).
Riktningen "månadsavgift för publicerad sajt" beslutades 2026-09-11 men pris
och villkor är inte ratificerade. Kraven ägs av
[kundportalplanen](../2026-10-22-kundportal-och-domaner/00-master-plan.md).

### Övriga beslut

| Beslut | Fråga | Läge |
|---|---|---|
| A1 | Får anonyma besökare chatta med Alina? | **Ja, med ett rimligt kostnadstak som agenten bestämmer.** Ägarens ord: «Ja de ska de få. Men till rimligt kostnadstak som du får bestämma». Taket står i [H04](aktiviteter/H04-alina-kostnadsskydd.md); takvärdena är orkestratorns val. Byggt i #1958. |
| P1 | Får en sida med demoformulär publiceras? | Standardval: ja, efter varning och bekräftelse. Byggt i #1949. |
| R1 | Ska plusknappens sektionsknappar förvälja exakt installation? | Standardval: lämnas orört. |
| D1 | Vem äger leverantörskontona? | **Agenten sätter standarden.** Ägarens ord: «Detta får du sätta en bra standard för». Standardval (orkestratorn): kunden äger sina egna produktionskonton och nycklar; Sajtmaskin har en uppsättning testkonton enbart för liveprov. Kontona måste ändå skapas av ägaren. |
| D2 | Får dossiers i grupp IV parkeras? | **`playable-piano` tas bort** (ägarbeslut). Ägarens ord: «playable-piano är en felaktig dossier. Det är bara en genererad 3d-grej som felaktigt blev en dossier». Borttagen på preview i #1965. Övriga fem: förslag att parkera enligt H14 efter mätning av valfrekvens; väntar på ägarens OK. |
| L1 | Får `@klarhimmel` och `@weinc` öppnas för produktion? | Standardval: nej, tills licenserna är lästa. |
| M1 | När promotas de sex PR:erna på preview? | **Efter våg 2.** Ägarens ord: «Efter». Våg 2 är mergad till preview 2026-12-06. Promote görs på ägarens uttryckliga beslut. |
| S1 | Vad ska mätas i `/admin`? | **Antal konton totalt och nya, uppdelat på frivilligt registrerade och konton skapade av Kostnadsfri-flödet, samt nedladdningar.** Ägarens ord: «vi ska också mäta i /admin hur många nya eller alla konton som finns reggade, och nya konton reggade (frivilliga eller skapade av kostnadsfri-pipen). Men också som just laddar ned». Se [H17](aktiviteter/H17-admin-konton-och-nedladdningar.md). Byggt i #1961. |
| N1 | Får planens nya ytor byggas före MVP (`project-phase-priorities.mdc`)? | Ägarens ord: «du får totalt fria händer att fixa med allt - dela upp allt arbete och bara plöj igenom!» Orkestratorns tolkning: mandatet täcker reparation och små nya förmågor i befintliga ytor, som kodsökningen i H11 (bara läsning, byggd i #1957). Större nya ytor väntar på ägarens uttryckliga OK: H15 åtgärd 2, 4, 5 och 6 samt larmet i H16 åtgärd 4. H03 åtgärd 5 (godkänt kostnadstak per bygge) byggs inte; E3 ersätter den. |

## Ägaruppgifter

| Uppgift | Gäller | Varför |
|---|---|---|
| Bekräfta H03:s standardval på #1954 (GitHub-review eller PR-kommentar, `pr-merge.mdc` punkt 3-4): startkraven per nivå (Hög 60 och Extra hög 95 överstiger Startpaketets 49 credits), spärren vid negativt saldo och gratis bara på Låg och Mellan | H03 | Följer av E1-E3 men valdes av orkestratorn. Betalning mergas inte på det stående mandatet utan registrerat ägarbeslut. Konflikten mot preview löses efter svaret. |
| Ändra SEK per credit från 3 till 1 på `/admin/priser` när H03:s nya startkrav är promotade | H03 | Bara ägaren får ändra produktionens prisregel. Före de nya startkraven ger 1 kr fler obetalda leveranser. |
| Kontrollera att Creditpriser på `/admin/priser` saknar överstyrning (eller rensa den) när H03 är promotad | H03 | Lagrade överstyrningar vinner över kodens standardvärden, så H03:s nya startkrav slår annars inte igenom. Bara ägaren får ändra produktionens prisregel. |
| Välja påslag 2 eller 2,5 på `/admin/priser` (E2) | H03 | 2 ger 1,6 gånger kostnaden netto, 2,5 ger 2 gånger. |
| Gärna: lämna 90:e percentilen av `credits_charged` per nivå ur produktionens `/admin/genereringar` | H03 | Underlag för en senare finjustering av H03:s startkrav. Agenten läser inte produktionsdata; H03 räknar startkraven ur tarifferna i koden. |
| Registrera beslut på #1963: commit-skyddet läser policyn från sitt eget repo | H16b | PR:en ändrar en grind och mergas inte på det stående mandatet. |
| Bekräfta att Fly-hosten (delad av produktion och staging) får följa `origin/preview` före promote, eller beordra omdeploy från `origin/master` (nu eller vid promote) | H06 | Varje Fly-deploy når produktion. Senast kända release är v75 (`54423dc72`). H06:s readiness-ändring (#1959) når hosten först vid nästa deploy. |
| Lägga `FLY_API_TOKEN` som GitHub-hemlighet och besluta om automatisk deploy (H06b) | H06 | Krävs för H06 åtgärd 3, en egen PR med registrerat ägarbeslut (CI-behörighet). |
| Lägga promote som rör `infra/openclaw` utanför kundtid | H04, H16 | #1958 sätter gatewayns samtidighetstak (`maxConcurrent`). Det gäller först efter en Render-deploy, och gatewayn startar om vid deploy. |
| Kontrollera `OPENCLAW_MODEL_ROUTING_ENABLED` i Render och Vercel-produktion | H04 | Utan flaggan går inloggades Alina-turer till starkaste modellen. Gäster går alltid i lätt fil när H04 är promotad. |
| Kontrollera att OpenAI-projektet har en månadsbudget | H04 | Agenten når inte OpenAI-faktureringen. |
| Kontrollera att `SHADCNBLOCKS_API_KEY` gäller Production | H07 | Utan nyckeln krymper registret till 6 publika block. |
| Godkänna budget för riktade evaler i H07, H09, H10 och H13 | H07, H09, H10, H13 | `npm run eval` kör betalda byggen (J6); agenten kör den inte utan budget för exakt körning. |
| Köra B2-T2-evalen (cirka 12 USD) | H09 | Acceptansprov för #1938 före promote. |
| En riktig hantverkarbeställning på staging, med och utan formulär och bilder | H07-H10 | Gemensamt acceptansprov. Alla fyra är mergade till preview. |
| Ett riktat bygge med en markeringsbild från inspektören (gärna också en Figma-render) | H10 | H10 ändrade prompten för sådana bilder utan eval; provet visar att bilden inte bäddas in. |
| Regenerera variantembeddings (`npm run scaffolds:variant-embeddings -- --require-blob`) | H08 | H08 åtgärd 2 är mergad (#1960). Färskhetstestet hoppas över tills dess. Körningen skriver till Blob som delas med produktionen. |
| Beslut om licensgrinden för `@shadcnblocks` och `@tailark-oss` (H07 åtgärd 8) och om borttagning av 22 mallposter i Blob (H08 åtgärd 7) | H07, H08 | Kan stänga ute register eller skriva till delad Blob. |
| Beslut om att låsa alla baspaket i genererade sajter | H12 | #1955 låste bara `tailwindcss`, `@tailwindcss/postcss` och `typescript`. Resten av åtgärd 5 kräver ägarbeslut. |
| Svara på H13:s frågor i #1966: alternativ b för åtgärd 2, kontraktsrader för `openai-chat`, `stripe-checkout` och `vercel-blob-media`, och färskhetsetikett i Byggblock | H13 | Åtgärd 2 påbörjas först efter bekräftelsen. Kontraktsraderna kräver först ett kontrakt i dossiernas `instructions.md`. |
| Skapa testkonton: Stripe testläge, Resend, Cal.com, Upstash | H14 | Krävs för liveprov av grupp I. |
| Skapa GitHub Environment för provjobbet och lägga testnycklarna (Stripe test, Resend, Cal.com, Upstash) som Environment-hemligheter | H14 | Krävs för H14 åtgärd 4; hemligheter och CI-behörighet läggs bara in av ägaren. |
| Beslut om workflow-ändringarna i H14 åtgärd 2-4 och CI-profilen i H16 åtgärd 2 | H14, H16 | CI-behörighet: registrerat ägarbeslut på PR:en. |
| Lämna valfrekvens per dossier ur produktionens källkvitton, och svara OK eller nej på parkeringen av de fem i grupp IV (D2) | H14 | Underlag och beslut för H14 åtgärd 5; agenten läser inte produktionsdata. |
| Beslut om H14 åtgärd 7 (`clerk-auth`: `middleware.ts` till `proxy.ts`) | H14 | Äldre kundversioner måste migreras, så åtgärden är inte liten. |
| OK eller nej på H15 åtgärd 2, 4, 5 och 6 (N1), och om kontaktuppgifter får sparas i frågeguidens utkast i webbläsaren | H15 | Nya ytor. Utkastet sparar i dag inte kontaktuppgifterna. |
| Köra och publicera 5-10 exempelbyggen för `/exempel` | H15 | Åtgärd 3. Betalda byggen och publicering i produktion. |
| Beslut om H16 åtgärd 1 i en säkrare variant (egen PR) | H16 | Tidsgränsen som den står i planen kan ge en andra version och en andra debitering. |
| Godkänna tidpunkt för omstartsövningen av gatewayn i Render | H16 | Åtgärd 5. Avsiktligt produktionsavbrott för Alina; agenten startar inte om utan Jakobs mandat för exakt tidpunkt. |
| Välja kanal för driftlarm och lägga dess hemlighet i GitHub eller Vercel (om larmet godkänns enligt N1) | H16 | Åtgärd 4. Larmet behöver en kanal och en hemlighet som bara ägaren lägger in. |

## Dossiers: riktning

Kontraktet behålls (nyckelnivåer, ärliga demolägen, skyddade filer).
Orkestratorns förslag (inte ägarbeslut; bekräftas av ägaren på H13:s PR): hårda
dossiers installeras deterministiskt i stället för att modellen skriver av dem
(H13), beviset binds till innehållet och de sex
affärskritiska provas live (H14). Mjuka dossiers som verktyg är en ny feature
efter MVP.

| Grupp | Antal | Dossiers |
|---|---:|---|
| I. Bevisa hela vägen | 6 | `resend-contact-form`, `calcom-booking`, `stripe-checkout`, `visitor-counter`, `maplibre-map`, `cookie-consent` |
| II. Behåll | 23 | Övriga, mest mjuka UI-mönster |
| III. Slå ihop eller förenkla | 6 | `supabase-auth`, `vercel-analytics`, `animated-logo-lottie`, `animated-logo-rive`, `three-fiber-canvas`, `three-fiber-physics` |
| IV. Parkera (förslag, väntar på D2) | 5 | `cmdk-command-palette`, `interactive-game-loop`, `matter-physics-2d`, `scroll-story-orchestrator`, `xyflow-spatial-canvas` |
| Borttagen | 1 | `playable-piano` (felaktigt skapad som dossier, ägarbeslut 2026-12-06; borttagen på preview i #1965) |

## Avgränsning

- Lägg inte till fler mallar, register eller animationer förrän urvalet är
  uppgiftsstyrt (H07, H08). Katalogen har redan cirka 6 200 objekt i produktion.
- B2-T1 och B2-T2 i [lyftets arbetslista](../2026-12-03-sajtmaskin-lyft/00-arbetslista.md)
  ägs där; H05 och H09 slutför dem och dubblerar dem inte.
- [Sajtagent- och byggmotorplanen](../2026-12-02-sajtagent-och-byggmotor/00-master-plan.md)
  äger besökarproven och acceptansen för steg 1a, 4, 5 och 6. Följande
  aktiviteter här genomför delar av dem och ska uppfylla den planens acceptans:
  H11 åtgärd 1 och 3 (steg 1a och fyndraden "Läsfel, manifest och gamla fynd"),
  H13 åtgärd 1 (steg 5: samma hjälpfils innehåll skickas högst en gång),
  H14 åtgärd 6 (fyndraden "Äldre och obekräftat underlag"),
  H16 åtgärd 1 (steg 4: order-id och tillförlitligt slut) och
  H03 åtgärd 4 (steg 6: synligt slututfall för avstämningen).
  Uppdatera motsvarande rad där när en H-PR mergas.
- Återstår efter våg 3: lyftets arbetslista (B2-T1 efter #1952, B2-T2 efter
  #1953) och sajtagentplanen (H11 efter #1957, H13 efter #1966) har inte
  uppdaterats. Det görs i en egen docs-PR.

## Inte verifierat

- Intäkter, kunder och vilken modell produktionen faktiskt kör.
- Inget riktigt kundbygge har körts, varken före eller efter våg 1-3. Fynden och
  rättningarna bygger på kod, tester, isolerade reproduktioner och
  hälsokontroller.
- Uppskattad modellkostnad per bygge (5-11 kr för Mellan) och H03:s startkrav
  bygger på tarifferna i koden och antagna tokenmängder, inte på produktionsdata.
- Fly-hostens release efter våg 3 är inte kontrollerad. Senast kända är v75 från
  `54423dc72`.
- MERGE-verdikten för den öppna #1954 och den mergade #1965 kommer från
  orkestratorns granskare. GitHub har inga reviews på dem. Full CI och
  konflikten på #1954 är kontrollerade mot GitHub.
- Att Cursors städning raderade worktree-mapparna är sannolikt men inte belagt
  med en loggrad.
