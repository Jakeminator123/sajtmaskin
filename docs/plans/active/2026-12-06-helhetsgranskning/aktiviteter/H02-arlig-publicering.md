# H02: Ärlig publicering: demoformulär och integrationer utan nycklar

Del av [masterplanen](../00-master-plan.md). Underlag: den oberoende granskningen 2026-12-06 vid `54423dc72`. Kontrollera fil:rad mot aktuell HEAD innan du ändrar.

| | |
|---|---|
| Våg | 1 |
| Insats | M |
| Påverkan (1-5) | 5 |
| Gäller | Produktion och preview |
| Ägarbeslut | Standardval: varning och bekräftelse (advisory), inte blockering. Policyn att demo får publiceras behålls. |

## Läge efter våg 3 (2026-12-06)

**PR:** #1949, mergad till `preview` (`af58e90bc`). Produktionen får ändringen vid promote.

| Åtgärd | Läge | Varför eller nästa steg |
|---|---|---|
| 1. Varna före publicering | Byggd | Publiceringsdialogen varnar för demoformulär, planerade funktioner och saknade nycklar. Demoformulär och Clerk utan nycklar kräver ikryssad bekräftelse. Det är en varning, ingen spärr. |
| 2. Besökarneutral demotext | Delvis | Byggd för F2-kontraktet och F2-tipset för betalning, för nya generationer. Resends notis skrevs om i H05 (#1952). Notiserna i `mailchimp-newsletter`, `openai-chat` och `calcom-booking` är orörda: dossierfilerna jämförs byte för byte, så en textändring kan flytta befintliga kunders versioner till migrering. Hör till H13/H14. |
| 3. Demoformulär vid publicering | Delvis | Varningen i publiceringsdialogen är byggd. Alternativet att codegen byter toasten mot `mailto:`/`tel:` kräver ägarbeslut och ägs av B2-T1. Portalens "Publicera om" visar ingen dialog. |

**Uppföljning ur granskningarna:**

- `buildDemoFormPublishNotice` (`src/lib/deploy/publish-notices.ts:34`) säger alltid "Koppla e-post med Bygg integrationer". Efter H05 planeras ingen Resend-dossier för ett vanligt formulär i reservvägen, så rådet kan peka fel. Gör texten villkorad på om `contact-form` finns bland valda eller väntande dossiers, eller lägg ett readiness-test (P2, påverkan 2).
- Ingen kontroll i riktig webbläsare; dialogen är testad i jsdom.

## Mål

Ägaren ska varnas före publicering när sajten har demoformulär, planerade funktioner eller integrationer utan nycklar, och besökaren ska få en kontaktväg i stället för byggarjargong.

## Klart när

- Publiceringsflödet visar en varning före deploy när `findVerifiedDemoFormLocations` hittar ett demoformulär, och publiceringen kräver ägarens bekräftelse (P1).
- Clerk utan nycklar kräver en uttrycklig bekräftelse: "skyddade sidor blir öppna".
- Den synliga demotexten nämner inte "Bygg integrationer" eller "Byggblock" och pekar på telefon eller mejl när bekräftade kontaktuppgifter finns.
- Ett komponenttest på den renderade publiceringsdialogen visar demoformulärs- och Clerk-varningen. Ett test bara på readiness-routen eller LaunchReadinessCard räcker inte.

## Åtgärder

### 1. Gör publiceringen ärlig: varna före publicering för demoformulär, planerade funktioner och nyckellösa integrationer

- **Insats:** S. **Påverkan:** 5.
- **Varför:** Besökarnas meddelanden går förlorade och skyddade sidor blir öppna utan att kunden förstår det
- **Hur:** readiness/route.ts: lägg till ett advisory-item från findVerifiedDemoFormLocations (verified-demo-forms.ts:148) och pendingDossiers (~rad 709), med kundtext från manifestens demoDescription. Skriv om buildFeatureRuntimeEnvInfo (95-104) och env-degradation-warnings.ts:64-75 per dossier. Visa envWarnings och de nya advisory-punkterna före deploy i publiceringsdialogen (DeployNameDialog, renderas i builder-shell-content/shell-dialogs.tsx). Klienten läser i dag bara blockers[0] när canDeploy är false (use-deploy-domain.ts:31, useBuilderDeployActions.ts:200), så ett advisory-item i readiness kräver ny UI-koppling: antingen precheckOnly eller readiness-varningar som skickas in i dialogen. Kräv bekräftelse för Clerk utan nycklar ('skyddade sidor blir öppna').
- **Risk:** Fler varningar. Policyn att demo får publiceras behålls; detta är advisory, inte block.

### 2. Byt den synliga demotexten till besökarneutral text med kontaktväg

- **Insats:** S. **Påverkan:** 4.
- **Varför:** Besökare ser 'Meddelandet mottaget!' och byggarjargong ('Bygg integrationer', 'Byggblock')
- **Hur:** session-contracts.ts:191, 235-239 (toast-instruktioner) och dossiernas klientnotiser (resend contact-form.tsx:94, mailchimp, calcom m.fl.): skriv 'Formuläret är inte kopplat ännu – mejla eller ring oss på …' med bekräftade kontaktuppgifter (customer-contact-order.ts). Följ arbetslistans beslut om mailto/tel-block som default (00-arbetslista.md:127-129).

### 3. Hantera demoformulär vid publicering så att förfrågningar inte försvinner

- **Insats:** M. **Påverkan:** 4.
- **Varför:** Offertformuläret är hantverkarens huvudhandling. Publicerat i designläge visar det en intern demotext och skickar inget.
- **Hur:** Vid publicering av en version med data-demo-only-formulär och Företagsuppgifter med e-post eller telefon: visa en tydlig varning i publiceringsdialogen DeployNameDialog ('Formuläret skickar inte – koppla e-post eller visa telefon/mejl'). LaunchReadinessCard renderas inte och räcker inte. Alternativet är att låta codegen ersätta toasten med mailto- och tel-länkar. Ägs troligen av publiceringsdelen.
- **Risk:** P1 i masterplanen (standardval, gäller tills ägaren säger annat): design får publiceras med demoformulär efter varning och bekräftelse. Regeln 'demo ska förbli publicerbar' i env-flödet måste respekteras.

## Fynd och bevis

### En publicerad designsida med demoformulär tappar besökarens meddelande utan förvarning

- **Allvar:** hög efter motgranskning (håller). **Typ:** lucka.
- **Bevis:** session-contracts.ts:235-237 ger toasten 'Meddelandet mottaget! (demo — mejl aktiveras i 'Bygg integrationer')'. product-postcheck.ts:972 hoppar över demoOnly. deployments/_route/post.ts:462-472 bygger envWarnings bara från nycklar, och designversioner har inga. readiness/route.ts:709 använder pendingDossiers bara till hasRealBuildIntegrations. findVerifiedDemoFormLocations (verified-demo-forms.ts:148) finns men används bara i verifier-pass.ts:22.
- **Scenario:** En hantverkare beställer ett offertformulär. #1941 gör det till contact-form, som är mutat i design. Hantverkaren publicerar designversionen. Besökare skickar offertförfrågningar och ser 'Meddelandet mottaget!' plus byggarjargong, men inget sparas eller mejlas. Hantverkaren får ingen varning före publiceringen.
- **Motgranskning:** Kedjan stämmer vid HEAD. session-contracts.ts:235-237 föreskriver en toast utan POST-anrop. product-postcheck.ts:972 hoppar över form.demoOnly. post.ts:468-472 bygger envWarnings bara från placeholder- och feature-runtime-nycklar, och ett formulär i designläge har inga. readiness/route.ts:709 och :771-777 använder pendingDossiers bara till hasRealBuildIntegrations, som klienten bara läser i F3-knappen (shell-content.tsx:294). LaunchReadinessCard och formatDeployReadinessStatusLabel används inte av någon komponent utanför tester (grep). Klienten läser bara blockers[0] (use-deploy-domain.ts:31, useBuilderDeployActions.ts:200). Inget i publiceringsflödet varnar alltså ägaren. Nyans: besökaren ser texten '(demo — …)', så hen får en viss förvarning, men ägaren får ingen. Felet fanns före de sex PR:erna. #1941 vidgar bara vad som räknas som formulär: offertformulär och 'forms' räknas nu som contact-form (bdff36c90, regexen vid diffrad 597). Det gör att fler sidor träffas.

### Konsekvensen av saknade nycklar beskrivs fel och visas för sent; Clerk utan nycklar öppnar skyddade sidor

- **Allvar:** medel efter motgranskning (delvis). **Typ:** säkerhet.
- **Bevis:** clerk-auth/components/middleware.ts:36-49 returnerar NextResponse.next() utan nycklar. env-degradation-warnings.ts:24,66-68 anger 'skyddade sidor är öppna för alla', men texten visas först efter deploy som en toast i 12 s (useBuilderDeployActions.ts:347-359). precheckOnly anropas inte av någon klient (grep: bara schema.ts:12 och post.ts). Texten före publicering (readiness/route.ts:95-104) säger 'funktionerna ber om nycklar när någon aktiverar dem', vilket är fel för Resend: formuläret tackar och meddelandet försvinner (contact-form.tsx:94).
- **Scenario:** Kunden bygger en medlemssida med inloggning i F3 och publicerar utan Clerk-nycklar. /medlemmar blir öppen för alla, och kunden ser varningen först när sajten redan är live.
- **Motgranskning:** Det här håller. clerk-auth/components/middleware.ts:36-49 returnerar NextResponse.next() utan giltiga nycklar, så protectedRoutes blir öppna. Clerk-nycklarna är feature-runtime (clerk-auth/manifest.json:17,24), så de blockerar inte deploy. env-degradation-warnings.ts:24,66-68 beskriver detta, men texten visas bara som toast efter deploy (useBuilderDeployActions.ts:347-359). precheckOnly används bara i schema.ts, post.ts, deploy-readiness.ts och ett test, inte av någon klient. Texten i readiness/route.ts:95-104 är vilseledande för Clerk och Resend. Den visas dessutom inte alls, eftersom LaunchReadinessCard inte renderas någonstans. Två saker drar ned allvaret. Öppningen är ett dokumenterat produktbeslut i manifestet ('missing/placeholder keys degrade to open routes'). Ägaren får en signal före publicering i Byggblock: 'Demo just nu. Lägg till … för att gå live.' (dossiers-shared.tsx:147). Enligt manifestet visar ClerkProviderShell dessutom banderollen 'Inloggning i demoläge' på sajten. Påståendet att varningen syns först när sajten är live stämmer därför bara för den publiceringsbundna varningen. Exponeringen gäller ägarens eget medlemsinnehåll och kräver att hen publicerar trots demomarkeringen.

### Publicerat offertformulär i designläge skickar inget och visar intern demotext

- **Allvar:** medel, inte motgranskat. **Typ:** ekonomi.
- **Bevis:** session-contracts.ts:235-237 föreskriver toast 'Meddelandet mottaget! (demo — mejl aktiveras i ‘Bygg integrationer’)'. guidance-resolvers.ts:353 säger att offertformuläret bara bekräftar lokalt. Designläget ska förbli publicerbart enligt env-flow-regeln. Jag hittade ingen formulärspecifik punkt i readiness.
- **Scenario:** Hantverkarens huvudhandling på den publicerade sajten är 'Begär offert'. Besökaren får en demotoast och förfrågan försvinner. Kunden tror att sajten fungerar.
