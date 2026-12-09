## Vad ändras?

- Kort scope:
- Canonical owner:
- Base-SHA:
- Ursprungsagent: <!-- Cursor bc-<uuid>, Codex-tråd eller "lokal session <namn>". Skriv "människa" om ingen agent skrev diffen. Fältet finns för att utfall, fynd och kvarvarande arbete ska kunna lämnas tillbaka till den som faktiskt skrev PR:n; Cursors egen footer räcker inte eftersom den bara finns på cloud-agenternas PR:er. -->

- [ ] Branchen utgår från `preview` och saknar textkonflikt mot den; den behöver inte vara uppdaterad (base för vanliga PR:ar; promote-PR:ar mot `master` skapas av `npm run promote`); ingen direktpush eller force-push
- [ ] Arbets-worktreet behålls tills PR:n är mergad eller stängd

## Påverkan från `npm run verify:pr -- --plan`

- Protected paths:
- Backoffice-sidor:
- Schemas/policies (`runtimeStatus`):
- Genererade projektioner:

## Verifiering

- [ ] `npm run verify:pr -- --plan`
- [ ] Oberoende readonly review på aktuell head-SHA
- [ ] Statusen `buggranskning` är satt för aktuell head-SHA (`docs/buggranskning.md`, `npm run review:status`)
- [ ] Nödvändiga ownerbeslut för säkerhet/betalning/databas/CI-behörigheter är registrerade i GitHub-review eller PR-kommentar
- [ ] Alla P0/P1 är fixade eller verifierbart avfärdade
- [ ] Backoffice-/schema-/dokumentföljder ovan är uppdaterade eller uttryckligen ej träffade
- [ ] Required GitHub-checks (`quality`, Backoffice, schema, build, dossier-acceptance) är gröna för aktuell head-SHA

Körda riktade kontroller:

-

## Risk och återställning

- Kvarvarande risk:
- Återställning/rollback:

> PR:er mot `preview` kör standard-CI (typecheck, lint, quality-core, build,
> schema-drift, kontrakt). Tung svit (alla tester, persistence, Backoffice,
> dead-code, berörda dossiers) körs bara med etiketten `ci-tung`, vid promote
> mot `master`, push till `master` och veckokörningen. Sätt `ci-tung` för
> djupare eller riskabla ändringar (DB, CI, beroenden, preview-host).
>
> Lämna som draft medan arbete, CI-fixar eller reviewtriage återstår. GitHubs
> ruleset, required checks, reviews och trådstatus äger mergebarheten.
> Mandat, `--admin`-förbud och promote-bekräftelse: `.cursor/rules/pr-merge.mdc`.
