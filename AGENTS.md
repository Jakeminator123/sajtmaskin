# Agent entry — Sajtmaskin

Börja hos uppgiftens kodägare. Kod, manifest och policy styr beteendet.
Genererade docs speglar koden. Git bevarar [historiken](docs/documentation-lifecycle.md).

## Kodägare

[Kodägare per uppgift](docs/README.md#kodägare-per-uppgift) pekar på körbar kod.
Vid skrivarbete följ `.agents/skills/pr-workflow/SKILL.md`. Läs `pr-merge.mdc`
och [buggranskning](docs/buggranskning.md) först efter PR eller mergeuppdrag.
Kör bara `npm run eval` för eval.

Kodändring: närliggande kod, tester och matchande `.cursor/rules/*.mdc`.
`templates_v0`/`v0` kan vara legacy eller API-versionering; verifiera mot kod.
Verktyg: [Cursor](.cursor/README.md), [Codex](.codex/README.md), [Claude](.claude/README.md).

## Arbetsregel

- Ny chatt: `npm run handoff:list`, `npm run access`. Träff: [runbook](docs/runbooks/agent-handoff.md).
- `npm run inbox` rensar/skriver. Read-only: läs inkorgen.
- `npm run hooks:install` vid ny clone/hookändring; främmande hookkonflikt stoppar.
- Jobba i den öppna checkouten och bevara andras arbete. Git-mandat, förbud och
  worktree: `git.mdc`. Ändringsflöde: `workflow.mdc`.
- Före push: `npm run verify:pr -- --plan` + riktade kontroller; full regression
  ägs av CI.
- Pausa vid dataförlust, security/cross-tenant, oklar owner eller stort scope.
- Svara kort på svenska: punkter, tabeller, %/poäng; skilj bevis från antagande.

Review: false-green, saknad verifiering och kontraktsbrott är fynd; smak och
hypotetiska nits är inte blockers.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
