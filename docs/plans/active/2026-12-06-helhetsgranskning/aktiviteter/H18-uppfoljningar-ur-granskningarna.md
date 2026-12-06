# H18: Uppföljningar ur granskningarna

Del av [masterplanen](../00-master-plan.md). Underlag: kvarstående P2-fynd ur de
oberoende granskningarna 2026-12-06 av #1949 (H02), #1952 (H05), #1957 (H11),
#1953 (H09), #1962 (H16) och #1963 (H16b). Fem små rättningar i en PR för att
spara CI-körningar (ägarens önskemål).

| | |
|---|---|
| Våg | 2 |
| Insats | S |
| Påverkan (1-5) | 2 |
| Gäller | Publiceringsdialogen, Alinas filläsning, kontaktkontrollen i verifieraren, promote-utskriften och commit-skyddets test |
| Ägarbeslut | Inget nytt. Ändringarna rör inte betalning, behörighet, databas eller CI. |

## Mål

Stänga de fem kvarstående P2-fynden med minsta möjliga ändring, var och en låst
med ett test som faller utan rättningen.

## Klart när

| Fynd | Ursprungs-PR | Vad ändrades | Test |
|---|---|---|---|
| U1. Publiceringsvarningen för demoformulär hänvisar alltid till Bygg integrationer | #1949, #1952 | `buildDemoFormPublishNotice` (`src/lib/deploy/publish-notices.ts`) tar sajtens valda och väntande dossiers. Bygg integrationer nämns bara när en contact-form-dossier finns bland dem; annars föreslås att formuläret byts mot telefon och e-post via chatten. Readiness löser väntande dossiers en gång, före varningen. | `publish-notices.test.ts` (båda texterna), `readiness/route.test.ts` (ingen dossier och en väntande contact-form-dossier) |
| U2. En rad längre än 6 000 tecken klipps till rundans återstående budget och resten hoppas över | #1957 | `selectRequestedFiles` och `trimWindow` (`src/lib/openclaw/read-files.ts`) klipper en sådan rad bara när hela taket per fil ryms; annars väntar raden på nästa runda. | `read-files.test.ts`: två fall som följer markörerna som agenten gör, ett för urvalet och ett för transporttaket |
| U3. Kommentarrensningen tar bort en synlig exempeletikett när ett `/*` i en sträng paras med nästa JSX-kommentar | #1953 | `CLOSED_CODE_COMMENT_RE` i `src/lib/gen/verify/verifier-pass.ts` matchar sträng- och mallsträngslitteraler först och behåller dem. | `verifier-pass.test.ts`: sträng, enkelfnuttad sträng och mallsträng med `/*`, plus en vakt att en JSX-kommentar efter en sådan litteral fortfarande rensas |
| U4. Promote-stegets andra git-kommando larmar när Fly-hosten deployats från master-squashen | #1962 | `buildPromoteRemainingSteps` (`scripts/workflow/promote.mjs`) jämför innehållet under `preview-host/` med `git diff --quiet <sourceSha> origin/preview -- preview-host/` i stället för förfäder. Vad promote gör är oförändrat. | `promote.test.ts`: repo med squash-release och synk tillbaka; båda utskrivna kommandona ger 0 mot squash-SHA:n och larmar efter en nyare hoständring på preview |
| U5. Fail-closed-testet (c) godtar vilket deny som helst | #1963 | Testet i `scripts/workflow/guards.test.ts` kräver ENOENT för kopians egen `config/agent-workflow.json`. `commit-guard.mjs` är oförändrad. | Samma test: ett deny av annan orsak från samma kopia matchar inte. Lokalt prov: en grind som nekar av annan orsak fäller det skärpta testet men inte det gamla |

## Risk

- U1: en sajt med en contact-form-dossier och ett separat demoformulär får
  fortfarande hänvisningen till Bygg integrationer.
- U2: en rad längre än taket som begärs efter andra filer visas först i nästa
  runda. Agenten följer redan markören «läs från startLine» för vanliga rader.
- U3, känd rest (P2, påverkan 1): två ASCII-apostrofer på samma rad i synlig
  JSX-text paras ihop som en sträng. En JSX-kommentar mellan dem räknas då som
  synlig text. Råkar den innehålla en exempelmarkör flaggas inte värdet efter
  den. Kontrollen är rådgivande.
