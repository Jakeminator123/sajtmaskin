# Helhetsgranskningen 2026-12-06: masterplan

Status: aktiv. Bas: `preview` @ `54423dc72`, produktion `master` @ `e296d3602`.

Planen samlar det som en extern helhetsbedömning och en oberoende granskning i
tolv delar kom fram till. Granskningen körde 22 agenter read-only; alla 23 höga
och kritiska fynd motgranskades (3 höll fullt, 20 höll i sak med sänkt allvar,
inget föll). De 89 lägre fynden är inte motgranskade.

Varje aktivitet är en PR mot `preview`. Bevis med fil:rad står i aktivitetsfilen
och gäller `54423dc72`; kontrollera mot aktuell HEAD innan du ändrar.

## Läget i en tabell

| Fynd | Allvar | Var | Aktivitet |
|---|---|---|---|
| Koden värderar en credit till 3 kr, paketen säljer den för 1 kr inklusive moms. Kunden betalar cirka 53 % av modellkostnaden netto. Bekräftat i `/admin/priser` 2026-12-06. | Kritiskt | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) |
| Räcker inte saldot vid avräkningen sparas versionen ändå och kan laddas ner obetald. Går att upprepa. | Hög | Produktion | [H03](aktiviteter/H03-ekonomi-credits-avrakning.md) |
| Publicerad designsida med demoformulär tappar besökarens meddelande; ägaren varnas inte. | Hög | Produktion | [H02](aktiviteter/H02-arlig-publicering.md) |
| Deploy-POST kan skicka en annan revision än den godkända. | Medel | Produktion | [H01](aktiviteter/H01-publicera-godkand-revision.md) |
| Anonym Alina-chatt når starkaste modellen utan kvot eller kostnadslogg. | Medel | Produktion | [H04](aktiviteter/H04-alina-kostnadsskydd.md) |
| Skärmbilder från markeringsverktyget skickas med order att bäddas in. | Medel | Produktion | [H10](aktiviteter/H10-bild-logga-referens.md) |
| Fly-hosten körde en omergad grencommit. Åtgärdat 2026-12-06 (release v75 från `54423dc72`). | Medel | Produktion | [H06](aktiviteter/H06-fly-host-deploygrind.md) |
| Branschprofilen för hantverk når inte variantvalet. | Medel | Preview | [H08](aktiviteter/H08-bransch-variant-och-mallurval.md) |
| Briefens antaganden visas bara för admin; påhittspärren gäller bara order på högst 30 ord. | Medel | Preview | [H09](aktiviteter/H09-brief-antaganden-och-pahittsparr.md) |
| Byggmodellen ser alltid samma första objekt i en registergrupp. | Medel | Preview | [H07](aktiviteter/H07-registervag-urval-och-krock.md) |
| 0 av 11 hårda dossiers har ett aktuellt godkänt prov; ingen leverantörskoppling har provats live. | Medel | Båda | [H14](aktiviteter/H14-dossier-bevis-och-katalog.md) |

## Vågor

Ordningen är pengar och ärliga löften först, sedan det som blockerar promote av
de sex PR:erna på preview, sedan agent, dossiers och kundunderlag.

| Våg | Aktivitet | Insats | Påverkan | Status |
|---:|---|---|---:|---|
| 1 | [H01 Publicera godkänd revision](aktiviteter/H01-publicera-godkand-revision.md) | S | 3 | Pågår |
| 1 | [H02 Ärlig publicering](aktiviteter/H02-arlig-publicering.md) | M | 5 | Pågår |
| 1 | [H03 Ekonomi](aktiviteter/H03-ekonomi-credits-avrakning.md) | M | 5 | Pågår (beslut E1-E3 fattade) |
| 1 | [H05 Kontaktformulär](aktiviteter/H05-kontaktformular-spamskydd-resendvag.md) | S | 4 | Pågår |
| 1 | [H09 Brief](aktiviteter/H09-brief-antaganden-och-pahittsparr.md) | M | 4 | Pågår |
| 1 | [H10 Bild och logga](aktiviteter/H10-bild-logga-referens.md) | M | 4 | Pågår |
| 2 | [H04 Alina kostnadsskydd](aktiviteter/H04-alina-kostnadsskydd.md) | S | 4 | Kö |
| 2 | [H06 Fly-host deploygrind](aktiviteter/H06-fly-host-deploygrind.md) | S | 4 | Omdeploy klar; grind i kö |
| 2 | [H07 Registervägen](aktiviteter/H07-registervag-urval-och-krock.md) | M | 4 | Kö |
| 2 | [H08 Bransch och mallurval](aktiviteter/H08-bransch-variant-och-mallurval.md) | M | 4 | Kö |
| 2 | [H11 Sajtagentens läsning](aktiviteter/H11-sajtagent-lasning-och-diagnos.md) | M | 4 | Kö |
| 2 | [H12 Beroenden](aktiviteter/H12-beroenden-npm-validering.md) | S | 3 | Kö |
| 3 | [H13 Dossier-inkoppling](aktiviteter/H13-dossier-inkoppling.md) | M | 4 | Kö |
| 2 | [H17 Admin: konton och nedladdningar](aktiviteter/H17-admin-konton-och-nedladdningar.md) | S | 3 | Kö |
| 3 | [H14 Dossier-bevis och katalog](aktiviteter/H14-dossier-bevis-och-katalog.md) | M | 4 | Liveprov väntar på testkonton |
| 3 | [H15 Kundunderlag](aktiviteter/H15-kundunderlag-fore-forsta-bygget.md) | M | 5 | Kö |
| 3 | [H16 Drift och CI](aktiviteter/H16-drift-och-ci-luckor.md) | S | 3 | Kö |

Insats: S = högst en halv dags agentarbete, M = 1-3 dagar, L = mer.

## Arbetssätt

- En worktree och en gren per aktivitet under `%USERPROFILE%\.cursor\worktrees\sajtmaskin\`
  (`agent-worktree.mdc`). Grenar heter `claude/hNN-<kort>`.
- En implementerande agent per aktivitet, därefter en oberoende read-only-granskare
  med ny kontext mot exakt head. Författaren granskar aldrig sig själv.
- Draft-PR tills granskningen sagt MERGE. Vanliga PR:er mergas enligt det stående
  mandatet i `pr-merge.mdc` punkt 4. Betalning, säkerhet och CI-behörigheter
  väntar på registrerat ägarbeslut på PR:en.
- Högst fem skrivande agenter samtidigt, så att typkontroll och tester får plats.
- Ingen promote till `master` utan ägarens uttryckliga beslut.

## Ägarbeslut

Fattade av Jakob i sessionen 2026-12-06 om inget annat står. Standardval gäller
tills ägaren säger annat.

### Ekonomi (styr H03)

Avräkningen räknar `credits = modellkostnad i kr x påslag / SEK per credit`.
Med påslag 2 och 3 kr per credit blir ett bygge som kostar 10,50 kr 7 credits.
Kunden köpte dem för 7 kr inklusive moms, alltså 5,60 kr netto.

| Beslut | Fråga | Beslut 2026-12-06 |
|---|---|---|
| E1 | Vad är en credit värd? | **1 kr = 1 credit.** Paketen och villkoren står kvar; avräkningens kreditvärde ändras från 3 kr till 1 kr. |
| E2 | Vilket påslag? | **Cirka 2 gånger ägarens kostnad.** Påslag 2 behålls. Det ger 1,6 gånger kostnaden efter moms; 2,5 ger 2 gånger netto och kan sättas i admin. |
| E3 | Vad händer när saldot inte räcker vid avräkningen? | **Bygget får gå klart upp till 10 kr över saldot, och kunden får ladda ner.** Saldot får alltså bli högst 10 credits negativt; överskjutande del skrivs av och redovisas i admin. Nästa bygge kräver påfyllning. |

Ägaren ändrar själv värdet på `/admin/priser` (SEK per credit 3 till 1) när
H03 är mergad och promotad. Ändra det inte tidigare: vid 1 kr kostar ett
Mellan-bygge 11-22 credits mot dagens startkrav 10, och startkraven och
prissidan ändras i H03.

Hosting ger i dag ingen återkommande intäkt: publicering kostar 20 credits en
gång och abonnemangets checkout är avstängd (`site-subscription-offer.ts`).
Riktningen "månadsavgift för publicerad sajt" beslutades 2026-09-11 men pris
och villkor är inte ratificerade. Kraven ägs av
[kundportalplanen](../2026-10-22-kundportal-och-domaner/00-master-plan.md).

### Övriga beslut

| Beslut | Fråga | Läge |
|---|---|---|
| A1 | Får anonyma besökare chatta med Alina? | **Ja, med ett rimligt kostnadstak som agenten bestämmer.** Taket står i [H04](aktiviteter/H04-alina-kostnadsskydd.md). |
| P1 | Får en sida med demoformulär publiceras? | Standardval: ja, efter varning och bekräftelse. |
| R1 | Ska plusknappens sektionsknappar förvälja exakt installation? | Standardval: lämnas orört. |
| D1 | Vem äger leverantörskontona? | **Agenten sätter standarden:** kunden äger sina egna produktionskonton och nycklar; Sajtmaskin har en uppsättning testkonton enbart för liveprov. Kontona måste ändå skapas av ägaren. |
| D2 | Får dossiers i grupp IV parkeras? | **`playable-piano` tas bort:** den var en genererad 3D-sak som felaktigt blev en dossier. Övriga fem parkeras enligt H14. |
| L1 | Får `@klarhimmel` och `@weinc` öppnas för produktion? | Standardval: nej, tills licenserna är lästa. |
| M1 | När promotas de sex PR:erna på preview? | **Efter våg 2.** |
| S1 | Vad ska mätas i `/admin`? | **Antal konton totalt och nya, uppdelat på frivilligt registrerade och konton skapade av Kostnadsfri-flödet, samt nedladdningar.** Se [H17](aktiviteter/H17-admin-konton-och-nedladdningar.md). |

## Ägaruppgifter

| Uppgift | Varför |
|---|---|
| Ändra SEK per credit från 3 till 1 på `/admin/priser` när H03 är promotad | Bara ägaren får ändra produktionens prisregel. |
| Kontrollera `OPENCLAW_MODEL_ROUTING_ENABLED` i Render och Vercel-produktion | Utan flaggan går alla Alina-turer till starkaste modellen. |
| Kontrollera att `SHADCNBLOCKS_API_KEY` gäller Production | Utan nyckeln krymper registret till 6 publika block. |
| Skapa testkonton: Stripe testläge, Resend, Cal.com, Upstash | Krävs för liveprov av grupp I. |
| Lägga `FLY_API_TOKEN` som GitHub-hemlighet | Krävs för automatisk deploy av hosten (H06). |
| Köra B2-T2-evalen (cirka 12 USD) | Acceptansprov för #1938 före promote. |
| En riktig hantverkarbeställning på staging, med och utan formulär och bilder | Gemensamt acceptansprov för H07-H10. |

## Dossiers: riktning

Kontraktet behålls (nyckelnivåer, ärliga demolägen, skyddade filer).
Inkopplingen byts: hårda dossiers installeras deterministiskt i stället för att
modellen skriver av dem (H13), beviset binds till innehållet och de sex
affärskritiska provas live (H14). Mjuka dossiers som verktyg är en ny feature
efter MVP.

| Grupp | Antal | Dossiers |
|---|---:|---|
| I. Bevisa hela vägen | 6 | `resend-contact-form`, `calcom-booking`, `stripe-checkout`, `visitor-counter`, `maplibre-map`, `cookie-consent` |
| II. Behåll | 23 | Övriga, mest mjuka UI-mönster |
| III. Slå ihop eller förenkla | 6 | `supabase-auth`, `vercel-analytics`, `animated-logo-lottie`, `animated-logo-rive`, `three-fiber-canvas`, `three-fiber-physics` |
| IV. Parkera | 5 | `cmdk-command-palette`, `interactive-game-loop`, `matter-physics-2d`, `scroll-story-orchestrator`, `xyflow-spatial-canvas` |
| Tas bort | 1 | `playable-piano` (felaktigt skapad som dossier, ägarbeslut 2026-12-06) |

## Avgränsning

- Lägg inte till fler mallar, register eller animationer förrän urvalet är
  uppgiftsstyrt (H07, H08). Katalogen har redan cirka 6 200 objekt i produktion.
- B2-T1 och B2-T2 i [lyftets arbetslista](../2026-12-03-sajtmaskin-lyft/00-arbetslista.md)
  ägs där; H05 och H09 slutför dem och dubblerar dem inte.
- Besökarproven för agenten ägs av
  [sajtagent- och byggmotorplanen](../2026-12-02-sajtagent-och-byggmotor/00-master-plan.md).

## Inte verifierat

- Intäkter, kunder och vilken modell produktionen faktiskt kör.
- Inget riktigt kundbygge har körts; fynden kommer från kod, isolerade
  reproduktioner och hälsokontroller.
- Uppskattad modellkostnad per bygge (5-11 kr för Mellan) bygger på tarifferna
  i koden, inte på produktionsdata.
