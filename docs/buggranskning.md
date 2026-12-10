# Buggranskning före merge

Commit-statusen `buggranskning` är den gröna/röda knappen för extern
buggranskning. Den sitter på en exakt commit-SHA och blir krävd check på
`preview` och `master` när rulesetet fått den. GitHubs live rulesets avgör
mergebarheten; mandat och övriga grindar står i
[`pr-merge.mdc`](../.cursor/rules/pr-merge.mdc).

## 1. Varför

Den som skrev koden ser sina egna antaganden. Innan merge ska en extern
granskare ha läst diffen och sagt ja. Statusen gör det beslutet synligt och
krävt: grön = granskad utan blockerande fynd, röd = fynd som måste hanteras.

## 2. Kör en oberoende granskare

- Annan modell eller agent än den som skrev koden, i ny kontext. Ge inte
  författarchattens historik, bara uppdraget, PR-nummer, head- och bas-SHA.
- Read-only: granskaren läser `git diff <bas>...<head>` och relevanta callers
  och tester, men ändrar, kör eller publicerar inget.
- Svar per fynd: fil:rad, kort scenario, sannolikhet i procent och impact 1–5
  (samma skala som [Buggpass](runbooks/buggpass.md#fynd-och-uppföljning)).
  Verdikt: `MERGE`, `FIX FIRST` eller `BLOCK`.
- Giltiga vägar: readonly-subagent (Claude, Codex), Cursor Bugbot,
  [bug-koll i ChatGPT](../.agents/skills/bug-koll/SKILL.md) eller Buggpass.
  Bugbot körs en gång per PR ([`bugbot.yaml`](../.cursor/config/bugbot.yaml));
  ny körning på begäran med PR-kommentaren `bugbot run` eller `cursor review`.

Grönt kräver att inga öppna fynd med impact 3–5 finns. Fynd med impact 1–2 får
skjutas upp med spårbar uppföljning.

## 3. Sätt statusen

Hämta head-SHA med `gh pr view <nr> --json headRefOid --jq .headRefOid`.
Skriptet [`scripts/review/post-buggranskning-status.mjs`](../scripts/review/post-buggranskning-status.mjs)
validerar fälten, trunkerar beskrivningen till 140 tecken och vägrar en
granskad SHA som inte längre är PR:ens head:

```text
npm run review:status -- --pr <nr> --sha <granskad head> --state success --reviewer "Sonnet 5.5" --summary "inga fynd över impact 2" --url <rapportlänk>
npm run review:status -- --pr <nr> --state failure --reviewer "Sonnet 5.5" --summary "F1 impact 4: src/a.ts:12 nullcheck saknas"
npm run review:status -- --pr <nr> --state pending --summary "granskning pågår"
npm run review:status -- --help
```

`success` kräver `--sha`; `--dry-run` visar anropet utan att skriva. Token tas
från `GITHUB_TOKEN`/`GH_TOKEN`, annars `gh auth token`.

Ren `gh api`-variant (full SHA, samma fält):

```text
gh api --method POST repos/Jakeminator123/sajtmaskin/statuses/<full head-SHA> -f state=success -f context=buggranskning -f "description=Sonnet 5.5: inga blockerande fynd" -f target_url=<rapportlänk>
```

## 4. Ny push kräver ny granskning

Statusen hör till en SHA. Varje ny push, även en merge av basen in i grenen,
ger en ny head utan status. Granska igen och sätt statusen på den nya SHA:n.
Efter en ren basuppdatering räcker en kort koll av delta och integration.
Mot `preview` behövs ingen basuppdatering före merge när grenen saknar
textkonflikt (ägarbeslut 2026-12-09); `master` kräver uppdaterad gren.

## 5. Vem fixar

Den som utlöste granskningen fixar själv buggarna som hittas, kör riktade
kontroller och begär ny granskning. Undantag: är fixen störande eller riskabel,
eller buggen mycket allvarlig (säkerhet, dataförlust, betalning,
cross-tenant), eskaleras till Jakob innan merge. Ett fynd kan också avfärdas
med konkret bevis i PR:en.

## 6. Inget dödläge

- Rulesetet listar `buggranskning` utan app-bindning (`integration_id`), så vem
  som helst med skrivrätt till repot kan sätta statusen: människa, agent via
  `gh` eller Grok Bot.
- Senaste statusen för en SHA gäller. En röd status ersätts med grön efter fix
  och ny granskning, eller när fyndet avfärdats med bevis.
- Nödläge: Jakobs admin-bypass finns kvar i rulesetet. Agenter använder aldrig
  `--admin`.
- Dependabot: [controllern](../.github/workflows/dependabot-automerge.yml) sätter
  `success` med beskrivningen `dependabot patch – auto` på allowlistade
  patch-PR:er som den redan validerat och armerar för auto-merge. Saknar
  `DEPENDABOT_AUTOMERGE_TOKEN` skrivrätt till commit-statusar varnar körningen
  och PR:en väntar på manuell status. Övriga Dependabot-PR:er granskas som
  vanliga PR:er.
- Promote-PR mot `master` och synk-PR behöver egen status på sin head.
  Granskningen kan fokusera på integrationen eftersom varje ingående PR redan
  granskats.
- Direktpush till `preview` går som förut via Jakobs adminundantag
  ([Buggpass](runbooks/buggpass.md#github-och-pr-vägen)).

## SAJTMASKIN-BUGGRANSKARE

Den befintliga boten SAJTMASKIN-BUGGRANSKARE skriver bara rapporter. Den mergar
aldrig och sätter ingen status. Dess rapport räcker som underlag för `success`
när den gäller exakt aktuell head-SHA och saknar öppna fynd med impact 3–5. Den
som mergar sätter då statusen med `--reviewer "SAJTMASKIN-BUGGRANSKARE"` och
`--url` till rapporten. Fynd över tröskeln ger `failure` och hanteras enligt
punkt 5.

## Ruleset

Grok Bot lägger in `buggranskning` i rulesetet för `preview` och `master`. Den
versionerade master-projektionen finns i
[`protect-master.expected.json`](../.github/rulesets/protect-master.expected.json)
och jämförs av [`master-ruleset-drift.yml`](../.github/workflows/master-ruleset-drift.yml).
