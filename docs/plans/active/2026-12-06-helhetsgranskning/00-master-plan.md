# Helhetsgranskningen 2026-12-06: masterplan

Status: aktiv. Granskningens bas: `preview` @ `54423dc72`. Läge efter våg 3
(2026-12-06): alla 19 PR:er (#1948-#1966) är mergade till `preview` @
`21825f0d9`. Läge efter våg 4 (2026-12-07): H20-H27 och H29 är mergade (H28
användes inte), liksom de PR:er som står under [Övrigt som mergades
2026-12-07](#övrigt-som-mergades-2026-12-07). En slutgranskning i sex ytor gick
igenom allt som skilde `preview` @ `46c0371f8` från `master`. Det som mergades
därefter (#1990, #1991 och #1992) granskades oberoende var för sig; se
[Slutgranskning före promote](#slutgranskning-före-promote-2026-12-07).

Produktionen är promotad två gånger 2026-12-07: #1995 (`master` @ `e6ab356af`)
och #2002 (`master` @ `6ddc491a4`, med #1993 och #1997-#2000). `master` har
samma innehåll som `preview` utom det som mergades efter #2002 och bara finns
på `preview`: #2001 (H30 PR A), #2005 (en handstängd inbjudan förblir stängd),
#2006 (H30 PR B) och planuppdateringarna (#2004 och den här). Historiksynken till `preview` är #1996 och #2003. Fly-hosten
deployades vid båda promoterna och kör gästbilden `g2db1f496152b-edff23ea2`
från `edff23ea2`. Nästa promote görs på ägarens uttryckliga ord.

Planen samlar det som en extern helhetsbedömning och en oberoende granskning i
tolv delar kom fram till. Granskningen körde 22 agenter read-only; alla 23 höga
och kritiska fynd motgranskades (3 höll fullt, 20 höll i sak med sänkt allvar,
inget föll). De 89 lägre fynden är inte motgranskade.

Varje aktivitet är en PR mot `preview`. Bevis med fil:rad står i aktivitetsfilen
och gäller `54423dc72`; kontrollera mot aktuell HEAD innan du ändrar.
Aktivitetsfilerna H01-H17 har avsnittet "Läge efter våg 3" direkt efter
faktatabellen: PR, byggda och kvarstående åtgärder och uppföljningar ur
granskningarna. PR-läget är kontrollerat mot GitHub; granskningsfynden kommer
från PR-texterna och orkestratorns logg. H18 (#1968) rättar fem av
uppföljningarna, och de berörda aktivitetsfilerna hänvisar dit.

## Läget i en tabell

"Åtgärdat på preview" betyder mergat till `preview`. Allt som står åtgärdat i
tabellen är också i produktion sedan #1995.

| Fynd | Allvar | Var | Aktivitet | Läge |
|---|---|---|---|---|
| Koden värderar en credit till 3 kr, paketen säljer den för 1 kr inklusive moms. Kunden betalar cirka 53 % av modellkostnaden netto. Bekräftat i `/admin/priser` 2026-12-06. | Kritiskt | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) | Åtgärdat på preview (#1954): avräkningen räknar 1 kr per credit, även om databasraden står kvar på 3 kr. |
| Räcker inte saldot vid avräkningen sparas versionen ändå och kan laddas ner obetald. Går att upprepa. | Hög | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) | Åtgärdat på preview (#1954): bygget går klart högst 10 credits under noll, resten skrivs av, och negativt saldo spärrar nästa start. |
| Publicerad designsida med demoformulär tappar besökarens meddelande; ägaren varnas inte. | Hög | Produktion | [H02](aktiviteter/H02-arlig-publicering.md) | Åtgärdat på preview (#1949): varning och bekräftelse före publicering. |
| Deploy-POST kan skicka en annan revision än den godkända. | Medel | Produktion | [H01](aktiviteter/H01-publicera-godkand-revision.md) | Åtgärdat på preview (#1948). CAS för in-place-skrivare återstår. |
| Anonym Alina-chatt når starkaste modellen utan kvot eller kostnadslogg. | Medel | Produktion | [H04](aktiviteter/H04-alina-kostnadsskydd.md) | Åtgärdat på preview (#1958). Gatewayns samtidighetstak gäller först efter en Render-deploy. #1995 ändrade `infra/openclaw/`, som Render enligt `infra/openclaw/render.yaml` deployar om från `master`; deployen är inte kontrollerad mot Render. |
| Skärmbilder från markeringsverktyget skickas med order att bäddas in. | Medel | Produktion | [H10](aktiviteter/H10-bild-logga-referens.md) | Åtgärdat på preview (#1951). Inte provat i ett riktigt bygge. |
| Fly-hosten körde en omergad grencommit. Omdeployad 2026-12-06 på ägarens begäran. | Medel | Produktion | [H06](aktiviteter/H06-fly-host-deploygrind.md) | Deploygrind och efterkontroll åtgärdade på preview (#1959). Hosten deployades vid båda promoterna och kör `edff23ea2`. Automatisk deploy (H06b) väntar på ägaren. |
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
| 1 | [H03 Ekonomi](aktiviteter/H03-ekonomi-credits-avrakning.md) | M | 5 | Mergad (`21825f0d9`; åtgärd 1-4 och 7-9). Åtgärd 5 byggs inte; åtgärd 6 återstår och kräver ägarens bekräftelse. | #1954 |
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
| 2 | [H18 Uppföljningar ur granskningarna](aktiviteter/H18-uppfoljningar-ur-granskningarna.md) | S | 2 | Fem P2-fynd rättade med test (U1-U5, från H02, H05, H09, H11, H16 och H16b). Känd rest i U3 (P2, påverkan 1). | #1968 |
| 3 | [H13 Dossier-inkoppling](aktiviteter/H13-dossier-inkoppling.md) | M | 4 | Mergad (åtgärd 1 och 3, båda delvis). Åtgärd 2 och 4 återstår; åtgärd 2 väntar på ägarens prisbeslut. | #1966 |
| 3 | [H14 Dossier-bevis och katalog](aktiviteter/H14-dossier-bevis-och-katalog.md) | M | 4 | Mergad (åtgärd 1 och borttagningen av `playable-piano` i 5). Åtgärd 2-4, 6, 7 och resten av 5 återstår; liveprov väntar på testkonton. | #1965 |
| 3 | [H15 Kundunderlag](aktiviteter/H15-kundunderlag-fore-forsta-bygget.md) | M | 5 | Mergad (åtgärd 1). Övriga väntar på ägaren. | #1964 |
| 3 | [H16 Drift och CI](aktiviteter/H16-drift-och-ci-luckor.md) | S | 3 | Mergad (åtgärd 3 och checkpunkten i 6). Åtgärd 1, 2, 4 och 5 återstår och väntar på ägaren. | #1962 |
| 3 | [H16b Commit-skyddet](aktiviteter/H16-drift-och-ci-luckor.md) | S | – | Mergad (`c6a07ba62`). Ägarbeslutet är registrerat som PR-kommentar. | #1963 |
| 3 | [H19 Hög som förval och importens grind](aktiviteter/H19-hog-som-forval-och-importgrind.md) | M | 4 | Ägarbeslut 2026-12-06: nya byggen förväljer Hög när kunden kan starta där, annars högsta nivå saldot räcker till; gratisgenereringen gäller även Hög (D1-D3). Importen kräver bara sitt fasta pris (D4). Befintliga chattar behåller Mellan. | #1969 |
| 4 | [H20 Ett avstannat bygge släpper spärren](aktiviteter/H20-avstannat-bygge-slapper-sparren.md) | M | 4 | Mergad (D1-D4): städningen körs klart, ett dött kvitto läses som misslyckat och byggs om bara när inget sparats eller debiterats sedan det skrevs (annars okänt, inget nytt bygge), en tyst ström ges upp efter 50 s och 409 förklaras. Fyra uppföljningar och tre ägarfrågor står i aktivitetsfilen. | #1970 |
| 4 | H21 Mobil och ordval efter domänköpet och snabbförslaget | S | 2 | Mergad. Ingen egen aktivitetsfil; PR:en beskriver ändringarna. | #1972 |
| 4 | [H22 Fly-gästbilden kan inte bli gammal](aktiviteter/H22-fly-gastavbilden-kan-inte-bli-gammal.md) | M | 4 | Mergad. Ett kommando bygger, rökprovar och kopplar in gästbilden, och ett dagligt jobb larmar när bilden i drift är gammal. Gästbilden kopplades in på ägarens ord vid promoten #1995 och byttes vid #2002. | #1974 |
| 4 | [H23 Alina får hel kod och rätt modell](aktiviteter/H23-alina-hel-kod-och-ratt-modell.md) | M | 4 | Mergad. Alina får hela koden för små sajter, rätt modell per tur och syns med kostnad. Uppföljningarna står i aktivitetsfilen. | #1975 |
| 4 | [H24 Bygget går klart när kunden lämnar](aktiviteter/H24-bygget-gar-klart-nar-kunden-lamnar.md) | M | 4 | Mergad (D1-D5): ett bygge med order-id körs klart på servern när kunden lämnar, Avbryt (och mallbyte efter bekräftelse) stoppar det via kvittot och släpper spärrarna direkt, och den som kommer tillbaka ser bygget, versionen eller «Försök igen». Orkestratorns val står som PR-kommentar på #1990, och kända P3 står i PR:en. | #1990 |
| 4 | [H25 Tre första versionerna gratis](aktiviteter/H25-tre-forsta-versionerna-gratis.md) | M | 5 | Mergad. Ett nytt konto får sina tre första färdiga versioner gratis upp till Hög, och 402 öppnar köpvägen utom i kampanjprojekt. Konton som redan använt sin gratisgenerering får inga fler. | #1976 |
| 4 | [H26 Admin visar tratt och köp](aktiviteter/H26-admin-visar-tratt-och-kop.md) | S | 3 | Mergad. | #1973 |
| 4 | [H27 Fly-baslagret används på plats](aktiviteter/H27-fly-baslagret-anvands-pa-plats.md) | M | 4 | Mergad. Gästen använder baslagret på plats, och rökprovet visar det innan bilden kopplas in. I drift på Fly sedan #1995 (se H22). | #1979 |
| 4 | [H29 Kuben snyggare och smidigare](aktiviteter/H29-kuben-snyggare-och-smidigare.md) | M | 4 | Mergad. Färre knappar, egen förslagssida, Skapa media med Video och Bild, och Alinas kommentar efter bygget. Video från enbart text är avstängd tills ägaren valt modell och pris. Kända P3 står i aktivitetsfilen. | #1977 |
| 4 | [H30 Alina talar för kunder med kostnadstak](aktiviteter/H30-alina-talar-for-kunder.md) | M | 4 | PR A (#2001) och PR B (#2006) mergade, bara på `preview`. PR A: publiken `ALINA_AVATAR_AUDIENCE` (standard bara admin), tak 5 USD per konto och 10 USD för alla per UTC-dygn, munbilder för kunder och text vid tak eller fel. PR B: med `campaign` i publiken får besökaren från kampanjmejlets länk Alinas scen i startpanelen och hör hälsningen med kontaktens förnamn och frågorna, inom 1 USD per sida och dygn. Ingenting ändras förrän ägaren sätter publiken i Vercel och gör en omdeploy; aktiveringen och poddens drift väntar på ägaren. Publiken är `campaign` tills röst-Alina är provad i produktion, och `accounts` avgörs därefter (ägarbeslut 2026-12-08). Månadsbromsen stannar på högst 200 USD (ägarbeslut 2026-12-07). | #2001, #2006 |

Insats: S = högst en halv dags agentarbete, M = 1-3 dagar, L = mer. Planen
själv (H00) är PR #1950. "Mergad" betyder mergad till `preview`. Allt i
tabellen är promotat till `master` utom H30 (#2001 och #2006). GitHub äger PR:ens
läge.

## Övrigt som mergades 2026-12-07

PR:er utan H-nummer som gick in under natten och dagen, plus H30 PR A och PR B.
Ägarbesluten står i [`docs/decisions/README.md`](../../../decisions/README.md)
och som PR-kommentarer. Till och med #1992 är promotat i #1995; #1993 och #1997-#2000
i #2002. #2001, #2005 och #2006 finns bara på `preview`.

| PR | Vad |
|---|---|
| #1946 | Alla branscher får ett personligt snabbförslag på kostnadsfri-länken. |
| #1947 | Domänköp via Loopia blir tydligare och visar vad som saknas. |
| #1971 | Importen behåller sin nivå, och registret går före DNS. |
| #1978 (F4) | En push till en klar PR med högriskändring kör full CI. |
| #1980 | Automatiska filrättningar skriver inte över varandra, och kontosidan visar domänens aktuella koppling. |
| #1981 (F5) | Ett avbrutet domänköp går att fortsätta eller göra om. Ett köp utan Stripe-session släpps direkt. |
| #1982 | Branschsidorna får eget utseende, och «Övrigt» får en neutral grundsida. |
| #1983 | Mejllänken går direkt till Alina, som ställer frågor och startar första bygget på Hög. |
| #1984 | Creditpaketen kostar 180, 360 och 720 kr för 180, 400 och 850 credits. Rabatterna (cirka 10 och 15 %) och att priserna gäller alla kunder är orkestratorns val; ägaren bekräftar dem. |
| #1991 | Första bygget från mejllänken lämnas bara tillbaka när kunden själv stoppat det. Förutsätter H24 (#1990) och promotades tillsammans med den. |
| #1992 | Admin och register-API:t visar direktlänkens steg per mejl. |
| #1993 | Kampanjens gratisbyggen gäller upp till Hög på alla vägar, och kunden kommer alltid tillbaka till sin byggda sida med samma nyckel. Informationssidan beskriver det nya flödet (KF-3). |
| #1997 | Samlade Dependabot-lyft; ersätter #1985-#1987. #1989 (`eslint-config-next` 16.5) är stängd och lyfts tillsammans med `next` 16.5. |
| #1998 | AI SDK i takt: `ai` 6.0.343 med alla `@ai-sdk`-paket, så trädet har en enda kopia av `ai`. Ersätter #1988. |
| #1999 | Chatten säger att bygget fortsätter när kontakten bröts men bygget pågår på servern. |
| #2000 | Alina säger inte att ett registrerat domännamn är ledigt. Resten från nattens överlämning. |
| #2001 (H30 PR A) | Alina kan tala med inloggade kunder inom 5 USD per konto och dygn när `ALINA_AVATAR_AUDIENCE` slås på. Ändrar inget förrän ägaren sätter `accounts` och gör en omdeploy. |
| #2005 | En inbjudan som ägaren stängt för hand (`status = expired`) förblir stängd för inbjudans alla nycklar, även när den har ett byggt projekt. Passerat slutdatum eller passerad tidsgräns leder fortfarande tillbaka till det byggda projektet (#1993). Regeln är orkestratorns förtydligande av ägarbeslutet. |
| #2006 (H30 PR B) | Alina hälsar besökaren från kampanjmejlets länk med röst («Hej Jakob, jag är Alina. Först har jag bara tre korta frågor …») när `campaign` läggs till i `ALINA_AVATAR_AUDIENCE`. Hon säger bara sidans eget manus, inom 1 USD per sida och dygn. Besökaren kan stänga av rösten. |

## Slutgranskning före promote (2026-12-07)

Sex read-only-granskare läste `git diff origin/master..preview` @ `46c0371f8`,
en yta var: pengar; kostnadsfri och kampanjerna; Alina, OpenClaw och Skapa
media; publicering, domäner och Fly; byggmotorns kontroller; konton, admin,
databas och byggarens gränssnitt. Varje fynd på P0-P2 motgranskades av en egen
skeptiker. Byggets livscykel granskades i H24:s buggjakt och oberoende
granskning (#1990), och #1991 och #1992 granskades oberoende av sessionen som
skrev dem. Inga P0 eller P1 hittades.

| Fynd | Allvar | Läge |
|---|---|---|
| OC-1: kontextobjektet i Alinas chatt hade inget tak, så en gäst kunde göra varje tur ungefär hundra gånger dyrare än H04 räknar med | P2 | Rättat i #1994 |
| PENG-1: admin räknade generationsrader från före promote till 3 kr per credit | P3 | Rättat i #1994 |
| KF-1: D5 räknar autofix-rader som kundturer | P3 | Kvar. Hör ihop med uppföljningen att märka insläppta gratisförsök på user-raden. |
| KF-2: räknaren visar fria ändringar medan D5 spärrar | P3 | Kvar. Ett eget besked i kreditgrinden är en ändring i betalvägen. |
| KF-3: informationssidan beskriver det gamla flödet | P3 | Rättat i #1993 |
| BM-a, BM-b, BM-c: validate-images, en efterrättning på en pending-rad och kundens sparning via `/files` skriver utan full versionskontroll | P3 | Kvar, kända sedan #1980 och H01 åtgärd 2. |
| BM-d: efterrättningar landar ofta efter godkännandet och behåller bedömningen | P3 | Kvar, hänger på ägarbeslutet i H01 åtgärd 2. |

Inga migrationer sedan `master`; `schema.ts` ändrar bara kommentarer. Fyra nya
miljövariabler, alla valfria med standardvärde. `infra/openclaw` ändras, så
Render bygger om och startar om gatewayn när promoten når `master`.

## Arbetssätt

- En gren per aktivitet, `claude/hNN-<kort>`, i worktrees under
  `%USERPROFILE%\.cursor\worktrees\sajtmaskin\` (`agent-worktree.mdc`).
  Högst cirka 8 worktrees samtidigt; merge-kön delar en köworktree. Committa
  och pusha efter varje steg.
  - Skäl: Cursors inbyggda städning (`WorktreeCleanupCron`) tar bort
    worktrees över gränsen var sjätte timme. Belagt i Cursors logg
    (`%APPDATA%\Cursor\logs\<session>\window1\renderer.log`) 2026-12-06:
    02:16-02:29 togs 16 bort, och 14:16-14:32 togs 21 av 27 bort ("exceed the
    global limit of 10", 0 fel). En ocommittad rättning gick förlorad och
    gjordes om.
  - Gränsen `cursor.worktreeMaxCount` höjdes 2026-12-06 från 10 till 30 på
    ägarens uppdrag. Gränsen 40 GB och intervallet sex timmar är kvar. En
    worktree med `node_modules` tar cirka 1,2 GB.
  - Den schemalagda uppgiften `CursorWorktreeCleanup` (söndagar) körde ett
    skript som tog bort hela mappen `sajtmaskin` som en enhet (loggat
    2026-12-05 14:12:59). Skriptet skrevs om 2026-12-06 på ägarens uppdrag. Det
    tar en worktree i taget, hoppar över osparat, opushat och nyligen använt,
    och tar bara bort via `scripts/cursor/worktree.mjs remove`.
  - `npm run worktree:remove` vägrar med "ingen exakt Git-/squash-merge
    bevisad" när den lokala grenen ligger efter den head som GitHub mergade
    (Update branch lägger till merge-commits). Gör då så här i worktreen:
    `git fetch origin pull/<nr>/head`, `git merge --ff-only FETCH_HEAD`, och
    kör sedan remove.
- En implementerande agent per aktivitet, därefter en oberoende read-only-granskare
  med ny kontext mot exakt head. Författaren granskar aldrig sig själv.
- Draft-PR tills granskningen sagt MERGE. Vanliga PR:er mergas enligt det stående
  mandatet i `pr-merge.mdc` punkt 4. Betalning, säkerhet, databas (ny migration
  eller schemaändring), CI-behörigheter och grindar väntar på riktad review och
  registrerat ägarbeslut på PR:en (`pr-merge.mdc` punkt 3).
- Full CI-profil körs vid `ready_for_review`, med etiketten `run-full-ci` och
  (F4) vid varje ny head på en klar PR vars diff är högrisk (`decideCiScope` i
  `scripts/workflow/ci-scope.mjs`). En push till en klar PR utan högriskdiff
  kör fortfarande lätt profil. Kön gör därför så här: Update branch medan
  PR:n är draft, sedan `gh pr ready`, sedan vänta på den fulla körningen.
- Pre-push-hooken nekar detached HEAD (`scripts/workflow/verify-pr.mjs:178-179`).
  En köworktree behöver därför en lokal hjälpgren.
- Commit-skyddet läser sedan #1963 (H16b, `c6a07ba62`) policyn från sitt eget
  repo (`POLICY_ROOT` ur `import.meta.url` i `scripts/workflow/commit-guard.mjs`),
  inte från hook-processens katalog. En agent som startar utanför en checkout
  kan därför committa igen. Hookarna kör koden i huvudcheckouten, som är
  uppdaterad till aktuell preview.
- Högst fem skrivande agenter samtidigt, så att typkontroll och tester får plats.
- Ingen promote till `master` utan ägarens uttryckliga beslut.

## Ägarbeslut

Besluten fattades av Jakob i sessionen 2026-12-06. De registreras i
[`docs/decisions/README.md`](../../../decisions/README.md) av den PR som
genomför respektive beslut. M1 står i registret via #1994, och ägarens mandat
står som PR-kommentar på promote-PR:erna #1995 och #2002 (`pr-merge.mdc`
punkt 3); promote-grenen får inga egna commits. Ägarens ord står
ordagrant inom «»; fetstil är en kort sammanfattning av svaret. Allt annat är
orkestratorns standardval och gäller tills ägaren säger annat.

| Beslut | Registrerat |
|---|---|
| A1 | I registret på preview (#1958) och som PR-kommentar på #1958 |
| S1 | I registret på preview (#1961) |
| E1-E3 | I registret på preview (#1954, mergad) och som två PR-kommentarer på #1954: besluten och ägarens bekräftelse av standardvalen |
| H16b | Som PR-kommentar på #1963 (mergad). Ingen rad i registret. |
| D2 | I registret på preview (#1965) |
| H19 | I registret via #1969; orkestratorn lägger beslutet som PR-kommentar där |
| M1 | I registret via #1994. Ägarens mandat står som PR-kommentar på #1995 och #2002. |
| H24 | I registret via #1994 och som PR-kommentar på #1990 |
| H25, paketpriserna, direktlänken (D1-D8) | I registret via #1976, #1984 och #1983, och som PR-kommentarer där |

### Ekonomi (styr H03)

Avräkningen räknar `credits = modellkostnad i kr x påslag / SEK per credit`.
I produktion (3 kr per credit, påslag 2) blir ett bygge som kostar 10,50 kr
7 credits. Kunden köpte dem för 7 kr inklusive moms, alltså 5,60 kr netto.

| Beslut | Fråga | Ägarens ord | Standardval (orkestratorn) |
|---|---|---|---|
| E1 | Vad är en credit värd? | «1kr till 1credit» | Paketen (49/99/179) och villkoren står kvar. Avräkningens kreditvärde ändras från 3 kr till 1 kr, alltså 100 öre brutto (inklusive moms, samma som paketpriset). |
| E2 | Vilket påslag? | «genereringarna drar alltså 2x (tror jag) eller liknande för vad mina utgifter är gentemot kunden» | Påslag 2 behålls tills vidare. Det ger 1,6 gånger kostnaden netto efter moms; 2,5 ger 2 gånger netto. Ägaren väljer 2 eller 2,5 i admin. |
| E3 | Vad händer när saldot inte räcker vid avräkningen? | «de får generera klart till högst 10kr utöver saldo. De får också ladda ned.» | Saldot får bli högst 10 credits negativt (golv -10). Överskjutande del skrivs av med egen status och etiketten "Avskriven" i admin. Negativt saldo spärrar nästa start tills kontot fyllts på. Nedladdning spärras aldrig på grund av saldo. Klienten visar negativt saldo. |

Ägaren bekräftade 2026-12-06 standardvalen för startkrav, spärr, avskrivning
och gratisnivåer. Det är orkestratorns tolkning av svaret; fråga, svar och
tolkning står i [H03](aktiviteter/H03-ekonomi-credits-avrakning.md). Påslaget
och de fasta dragen ingick inte i frågan.

| Vad | Läge på preview (#1954, `21825f0d9`) |
|---|---|
| Kreditvärde | 1 kr per credit. Koden läser aldrig ett högre värde än paketpriset, så databasraden kan stå kvar på 3 kr. Ägaren behöver inte ändra `/admin/priser`. |
| Startkrav för generering | Låg 10, Mellan 12, Hög 60, Extra hög 95 |
| När det gäller | Vid den deploy som når produktionen. Versioner som etablerats före deployen behåller sin frysta ögonblicksbild (3 kr). |
| Följd | Tokenavräknade byggen och video kostar cirka 3 gånger fler credits än i dag. Startpaketet (49) räcker inte till Hög eller Extra hög. |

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
| M1 | När promotas de sex PR:erna på preview? | **Efter våg 2.** Ägarens ord: «Efter». Våg 2 är mergad till preview 2026-12-06. Promotat på ägarens ord 2026-12-07 i #1995 och #2002. |
| S1 | Vad ska mätas i `/admin`? | **Antal konton totalt och nya, uppdelat på frivilligt registrerade och konton skapade av Kostnadsfri-flödet, samt nedladdningar.** Ägarens ord: «vi ska också mäta i /admin hur många nya eller alla konton som finns reggade, och nya konton reggade (frivilliga eller skapade av kostnadsfri-pipen). Men också som just laddar ned». Se [H17](aktiviteter/H17-admin-konton-och-nedladdningar.md). Byggt i #1961. |
| N1 | Får planens nya ytor byggas före MVP (`project-phase-priorities.mdc`)? | Ägarens ord: «du får totalt fria händer att fixa med allt - dela upp allt arbete och bara plöj igenom!» Orkestratorns tolkning: mandatet täcker reparation och små nya förmågor i befintliga ytor, som kodsökningen i H11 (bara läsning, byggd i #1957). Större nya ytor väntar på ägarens uttryckliga OK: H15 åtgärd 2, 4, 5 och 6 samt larmet i H16 åtgärd 4. H03 åtgärd 5 (godkänt kostnadstak per bygge) byggs inte; E3 ersätter den. |

## Ägaruppgifter

| Uppgift | Gäller | Varför |
|---|---|---|
| Inget att ändra för SEK per credit på `/admin/priser`. Valfritt: spara prisregeln, så står 1,00 kr även i databasen. | H03 | Avräkningen och videon läser aldrig ett högre kreditvärde än paketpriset, så 1 kr gäller från deployen även om raden står kvar på 3 kr. |
| Valfritt: kontrollera att Creditpriser på `/admin/priser` saknar överstyrning (eller rensa den) | H03 | Ett startkrav är aldrig lägre än kodens (`getCreditStartRequirement`), så en överstyrning hindrar inte H03. Den styr däremot de fasta priserna (mallimport, planläge, motfråga, körning utan version) och kan höja startkravet. Bara ägaren får ändra produktionens prisregel. |
| Välja påslag 2 eller 2,5 på `/admin/priser` (E2) | H03 | 2 ger 1,6 gånger kostnaden netto, 2,5 ger 2 gånger. |
| Gärna: lämna 90:e percentilen av `credits_charged` per nivå ur produktionens `/admin/genereringar` | H03 | Underlag för en senare finjustering av H03:s startkrav. Agenten läser inte produktionsdata; H03 räknar startkraven ur tarifferna i koden. |
| Lägga `FLY_API_TOKEN` som GitHub-hemlighet och besluta om automatisk deploy (H06b) | H06 | Krävs för H06 åtgärd 3, en egen PR med registrerat ägarbeslut (CI-behörighet). |
| Kontrollera `OPENCLAW_MODEL_ROUTING_ENABLED` i Render och Vercel-produktion | H04 | Utan flaggan går inloggades Alina-turer till starkaste modellen. Gäster går alltid i lätt fil sedan H04 promotades. |
| Kontrollera att OpenAI-projektet har en månadsbudget | H04 | Agenten når inte OpenAI-faktureringen. |
| Kontrollera att `SHADCNBLOCKS_API_KEY` gäller Production | H07 | Utan nyckeln krymper registret till 6 publika block. |
| Godkänna budget för riktade evaler i H07, H09, H10 och H13 | H07, H09, H10, H13 | `npm run eval` kör betalda byggen (J6); agenten kör den inte utan budget för exakt körning. |
| Köra B2-T2-evalen (cirka 12 USD) | H09 | Acceptansprov för #1938, som är i produktion sedan #1995. |
| En riktig hantverkarbeställning på staging, med och utan formulär och bilder | H07-H10 | Gemensamt acceptansprov. Alla fyra är mergade till preview. |
| Ett riktat bygge med en markeringsbild från inspektören (gärna också en Figma-render) | H10 | H10 ändrade prompten för sådana bilder utan eval; provet visar att bilden inte bäddas in. |
| Regenerera variantembeddings (`npm run scaffolds:variant-embeddings -- --require-blob`) | H08 | H08 åtgärd 2 är mergad (#1960). Färskhetstestet hoppas över tills dess. Körningen skriver till Blob som delas med produktionen. |
| Beslut om licensgrinden för `@shadcnblocks` och `@tailark-oss` (H07 åtgärd 8) och om borttagning av 22 mallposter i Blob (H08 åtgärd 7) | H07, H08 | Kan stänga ute register eller skriva till delad Blob. |
| Beslut om att låsa alla baspaket i genererade sajter | H12 | #1955 låste bara `tailwindcss`, `@tailwindcss/postcss` och `typescript`. Resten av åtgärd 5 kräver ägarbeslut. |
| Bestämma vad omkopplingen i H13 åtgärd 2 kostar (riktningen godkänd 2026-12-08), och svara på kontraktsrader för `openai-chat`, `stripe-checkout` och `vercel-blob-media` och färskhetsetikett i Byggblock | H13 | Åtgärd 2 ändrar priset för «Bygg integrationer»; arbetsordningen står i H13. Kontraktsraderna kräver först ett kontrakt i dossiernas `instructions.md`. |
| Skapa testkonton: Stripe testläge, Resend, Cal.com, Upstash | H14 | Krävs för liveprov av grupp I. |
| Skapa GitHub Environment för provjobbet och lägga testnycklarna (Stripe test, Resend, Cal.com, Upstash) som Environment-hemligheter | H14 | Krävs för H14 åtgärd 4; hemligheter och CI-behörighet läggs bara in av ägaren. |
| Beslut om workflow-ändringarna i H14 åtgärd 2-4 och CI-profilen i H16 åtgärd 2 | H14, H16 | CI-behörighet: registrerat ägarbeslut på PR:en. |
| Lämna valfrekvens per dossier ur produktionens källkvitton, och svara OK eller nej på parkeringen av de fem i grupp IV (D2) | H14 | Underlag och beslut för H14 åtgärd 5; agenten läser inte produktionsdata. |
| Beslut om H14 åtgärd 7 (`clerk-auth`: `middleware.ts` till `proxy.ts`) | H14 | Äldre kundversioner måste migreras, så åtgärden är inte liten. |
| OK eller nej på H15 åtgärd 2, 4, 5 och 6 (N1), och om kontaktuppgifter får sparas i frågeguidens utkast i webbläsaren | H15 | Nya ytor. Utkastet sparar i dag inte kontaktuppgifterna. |
| Köra och publicera 5-10 exempelbyggen för `/exempel` | H15 | Åtgärd 3. Betalda byggen och publicering i produktion. |
| Beslut om H16 åtgärd 1 i en säkrare variant (egen PR) | H16 | Tidsgränsen som den står i planen kan ge en andra version och en andra debitering. |
| Bekräfta paketrabatterna (cirka 10 och 15 %) och att de nya priserna gäller alla kunder | #1984 | Orkestratorns val på nattmandatet 2026-12-07. Ägaren bestämde startpaketet (180 kr) och att rabatten är fallande. |
| Slå på Alinas hälsning på kampanjmejlets länk: `ALINA_AVATAR_AUDIENCE=campaign` i Vercel, först i Preview, och en omdeploy | H30 | [Ägarbeslut 2026-12-08](../../../decisions/README.md): publiken är `campaign` tills röst-Alina är provad i produktion, inte `accounts,campaign`. Om `accounts` (inloggade kunder får Alinas bild och röst) ska läggas till avgörs efter provet. Standardvärdet `admin` gör att ingenting ändras förrän variabeln är satt. Tas bort på samma sätt. |
| Sätta `ALINA_STUDIO_URL` och `ALINA_BRIDGE_TOKEN` i Vercels Production innan Alina ska tala i produktionen | H30 | 2026-12-07 finns de bara i Preview (`vercel env ls`). Utan dem är byggaren i produktionen ren text, oavsett publik. |
| Låta RunPod-podden (CPU) gå dygnet runt, och notera timpriset | H30 | Talet för kunder kräver att podden är igång. Timpriset ligger utanför taken på 5, 1 och 10 USD per dygn och utanför nödbromsen. |
| Hålla `ALINA_MONTHLY_STOP_USD` på podden på högst 200 USD, minus poddens månadskostnad om den ska rymmas i beloppet | H30 | [Ägarbeslut 2026-12-07](../../../decisions/README.md): Alina på RunPod får inte dra över 200 USD per månad. Det gemensamma taket kan ge 310 USD i reservationer en månad med 31 dygn; då stoppar nödbromsen talet för alla, även admin, före månadens slut. Ska talet räcka månaden ut sätts `ALINA_GLOBAL_DAILY_USD` till högst bromsen delad med 31 (6 vid 200 USD). |
| Se hur ofta första ordet i `contact_name` är ett förnamn i produktionens rader, innan `campaign` slås på | H30 | Alina säger första ordet högt. Ett efternamn som står först, eller ett rollord utanför listan, blir fel namn. Agenten läser inte produktionsdata. |
| Säga om kontaktens förnamn får skickas till ElevenLabs | H30 | Förnamnet är en del av hälsningen som talservern läser upp. Det når aldrig byggprompten. |
| Säga till om en handstängd inbjudan ändå ska leda tillbaka till ett byggt projekt | #2005 | Orkestratorns förtydligande. Det tas tillbaka med en revert. |
| Ordet för en tredje promote | #2001, #2005, #2006 | De finns bara på `preview`. Produktionen ändras först då. |
| Ordet för DB-apply av `alter-video-generation-jobs-text-to-video.sql` (video utan startbild) | H29 | Modell och pris beslutade 2026-12-10. Koden läser kolumnen `model`, så migrationen måste vara applicerad innan koden når samma databas. |
| Godkänna tidpunkt för omstartsövningen av gatewayn i Render | H16 | Åtgärd 5. Avsiktligt produktionsavbrott för Alina; agenten startar inte om utan Jakobs mandat för exakt tidpunkt. |
| Välja kanal för driftlarm och lägga dess hemlighet i GitHub eller Vercel (om larmet godkänns enligt N1) | H16 | Åtgärd 4. Larmet behöver en kanal och en hemlighet som bara ägaren lägger in. |
| Behålla Actions-policyn 24882 för `pull_request_target`, eller ta bort basvakten (`pr-base-guard.yml`) och då uppdatera `.github/README.md` och kontraktet i `scripts/workflow/check-contract.mjs` | H16 | GitHub stoppar som standard `pull_request_target` i publika repon, så basvakten och Dependabot-arbetsflödets `pull_request_target`-körningar startade inte 2026-12-02 till 2026-12-06. Policyn skapades 2026-12-06 16:33Z och släpper `pull_request_target` och `workflow_run` bara för `pr-base-guard.yml` och `dependabot-automerge.yml`. Den är en CI-behörighet, och vem som skapade den syns inte i API:t. |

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
- Lyftets arbetslista (B2-T1 efter #1952, B2-T2 efter #1953) och
  sajtagentplanen (steg 1a, 4, 5 och 6 efter #1957, #1966, #1965 och #1954)
  visar läget efter helhetsgranskningen sedan 2026-12-07.

## Utanför planen

Inga aktiviteter här. Läget 2026-12-06 enligt orkestratorns logg:

| Sak | Läge |
|---|---|
| Codex lokala grenar | Sex analytiker och sex oberoende motgranskare läste 19 lokala `codex/*`-grenar. Slutsats utan avvikande röst: allt arbete finns på preview. 11 `kvitto-*`-grenar är mellanlägen av #1935; övriga motsvarar #1932, #1934 och #1937 eller är lokala provsammanslagningar. 18 grenar raderades lokalt. `codex/kostnadsfri-mail-feedback-laptop` och dess worktree står kvar orörda. |
| #1946 Personligt snabbförslag för alla branscher (kostnadsfri) | Mergad 2026-12-07 med registrerat ägarbeslut; se [Övrigt som mergades 2026-12-07](#övrigt-som-mergades-2026-12-07). |
| #1947 Domänköp via Loopia tydligare | Mergad 2026-12-07 med registrerat ägarbeslut; se samma avsnitt. |
| AI SDK-paketens versioner | Kontrollerat 2026-12-07 i `package.json`: `ai` är ett intervall (`^6.0.343`) medan `@ai-sdk/react` är låst (`3.0.346`). Ett lyft av bara `ai` kan ge två kopior av `ai` i trädet igen, det som #1998 rättade. Lyft dem tillsammans. |

## Inte verifierat

- Intäkter, kunder och vilken modell produktionen faktiskt kör.
- Inget riktigt kundbygge har körts, varken före eller efter våg 1-3. Fynden och
  rättningarna bygger på kod, tester, isolerade reproduktioner och
  hälsokontroller.
- Uppskattad modellkostnad per bygge (5-11 kr för Mellan) och H03:s startkrav
  bygger på tarifferna i koden och antagna tokenmängder, inte på produktionsdata.
- Fly-hostens gästbild och källcommit kommer från orkestratorns kommentarer på
  #1995 och #2002. Mot Fly är bara kontrollerat att release v77 och v78 kom vid
  promoterna.
- MERGE-verdikterna för #1954, #1963 och #1965 kommer från orkestratorns
  granskare. GitHub har inga reviews på dem. Full CI på #1954 (`quality-core`
  med Postgres-testet för avräkningen och `quality-tests` 1-4) är kontrollerad
  mot GitHub.
- 1 kr per credit, startkraven och avskrivningen är inte provade mot
  produktionens databas. Postgres-testet kördes i CI.
- Basvaktens jobb har inte körts sedan Actions-policyn kom 2026-12-06 16:33Z.
  Körningarna därefter startade men hoppade över jobbet, eftersom ingen PR bytte
  bas. Ett basbyte är inte provat.
- Codex-inventeringen kommer från orkestratorns logg. Kontrollerat 2026-12-07:
  GitHub visar #1946 och #1947 som mergade, och den här checkouten har ingen
  lokal `codex/*`-gren och inget Codex-worktree kvar. Fyra `codex/*`-grenar
  finns kvar på GitHub.
