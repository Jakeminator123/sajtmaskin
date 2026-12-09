# GitHub automation

| Fil                                                                                | Syfte                                                                                                                                                                             |
| ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`workflows/ci.yml`](workflows/ci.yml)                                             | Tung svit (fyra testshards, project-persistence, Backoffice, dead-code) bara vid promote-PR mot `master`, push till `master`, `workflow_dispatch`, veckokörning måndag och PR med etiketten `ci-tung`. Alla andra PR:er och push till `preview` kör standardprofilen (typecheck, lint, quality-core, build, schema-drift, kontrakt); docs-only kör bara kontrakt. Live DB-jobb granskas separat; PR-kod får inga produktionshemligheter. |
| [`workflows/db-blob-sync-check.yml`](workflows/db-blob-sync-check.yml)             | Read-only DB-/Blob-kontroll; PR-kod får inga produktionshemligheter.                                                                                                              |
| [`workflows/db-schema-parity.yml`](workflows/db-schema-parity.yml)                 | Daglig read-only-jämförelse av LEVANDE dev↔prod-schema (`npm run db:schema-parity`); push-vägen täcks av `db-schema-parity`-jobbet i ci.yml.                                      |
| [Buggpass](../docs/runbooks/buggpass.md) | Oberoende granskning före direktpreview-push; PR-vägen återanvänder relevant extern review. Ingen separat betald API-review-workflow. |
| [`workflows/provider-live.yml`](workflows/provider-live.yml) | Manuellt liveprov av de kopplade blocken i grupp I mot testkonton i miljön `provider-live`. Bara från `preview`/`master`, läsrätt, Stripe måste vara `sk_test_`, bygget får inga hemligheter och varje provsteg bara sitt blocks. Kontrakt: `evaluateProviderLiveWorkflow`. |
| [`workflows/dependabot-automerge.yml`](workflows/dependabot-automerge.yml)         | Betrodd default-branch-controller som innehållsvaliderar allowlistade npm-patchar och aktiverar GitHubs native auto-merge; PR-head-kod körs aldrig med skrivtoken.                 |
| [`workflows/pr-base-guard.yml`](workflows/pr-base-guard.yml) | Betrodd vakt på `pull_request_target: edited`: vid basbyte görs PR:en till draft och får en kommentar, så att `ready_for_review` kör om CI med den nya basens profil. Ingen checkout, ingen PR-kod och ingen required check. |
| [`dependabot.yml`](dependabot.yml)                                                 | Veckovisa uppdateringar för npm och GitHub Actions; `ai` och `@ai-sdk/*` lyfts i samma grupp.                                                                                     |
| [`rulesets/`](rulesets/) + [`workflows/master-ruleset-drift.yml`](workflows/master-ruleset-drift.yml) | Projektioner av live-rulesets: `protect-master`, `protect-working-branches` och `inga-borttagningar-av-bottar`. Den nattliga read-only-kontrollen (`scripts/ci/check-master-ruleset.mjs`, `scripts/ci/check-working-branches-ruleset.mjs`) larmar när live avviker. Ändra live och projektionen tillsammans. «Protect preview» och BRA-skydden har ingen projektion. |

Workflow-filerna äger GitHub-körningen. Canonical checknamn och deras
workflowkälla (`.github/workflows/ci.yml` + `pull_request`) ägs av
`config/agent-workflow.json`; GitHubs live rulesets äger mergekraven.
`npm run workflow:contract` stoppar drift mellan policy, workflow, hook och
router. Lokalt körs `npm run verify:pr -- --plan` och relevanta riktade
kontroller före push; CI publicerar tung profil, standardprofil eller
docs-profil (ägarbeslut 2026-12-08). Att sätta `ci-tung` startar om CI och
dossier-acceptance på samma head (`labeled`); manuellt kör
`gh workflow run ci.yml --ref <gren>` tung CI. Alla required checks rapporterar
alltid ett riktigt resultat, aldrig `skipped`. Ett grönt fullt kvitto för exakt
samma testade träd (ready/reopened/labeled med samma head och bas) återanvänds i
stället för att köra om samma kod; se `scripts/workflow/ci-receipt.mjs`. Lätta
kvitton och aggregatet körs på `ubuntu-slim`; tunga jobb aldrig (låst i
`check-contract.mjs`). Kvitton äldre än tre dygn återanvänds inte, och inget
workflow får `checks: write`. Dependabot-controllerns jobb startar bara efter CI på
`dependabot/`-grenar.

Required checks publiceras en gång per aktuell PR-head. Strict/up-to-date i
`master`-rulesetet gör gamla basresultat ogiltiga. `preview` är inte strict
(ägarbeslut 2026-12-09): det samlade resultatet prövas av push-CI på `preview`
och av full CI på promote-PR:n. PR-head-workflows är explicit read-only;
skrivande automation måste köra betrodd default-branch-kod, och varje
`pull_request_target`-workflow har ett eget kontrakt i `check-contract.mjs`.
`ci.yml` lyssnar inte på `edited`, så ett basbyte kör inte om CI; basvakten
gör i stället PR:en till draft tills den markeras ready igen. Dependabot-
controllern får endast begära native auto-merge och sätta `buggranskning=success`
på en validerad patch ([buggranskning](../docs/buggranskning.md)); GitHub väntar
själv på ruleset.
Alla controller-skrivningar använder Actions-secreten
`DEPENDABOT_AUTOMERGE_TOKEN`. Dependabot utlöser den betrodda controllern via
`workflow_run` efter CI; mänskliga PR-events använder `pull_request_target`.
Det låter mergepushen starta ordinarie `push`-CI; PR-head exekveras aldrig med
token och inga hemligheter behöver exponeras för Dependabots PR-workflow.
