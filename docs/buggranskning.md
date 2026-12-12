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
från `GITHUB_TOKEN`/`GH_TOKEN`, annars `gh auth token`. Med `--pr` vägrar
skriptet `success` på en PR som är yngre än 3 minuter och listar PR:ens
`[SAJTMASKIN]`-inlägg (se [Tre minuter och Grokbotten](#tre-minuter-och-grokbotten)).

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

## Tre minuter och Grokbotten

Ägarbeslut 2026-12-12 ([`pr-merge.mdc`](../.cursor/rules/pr-merge.mdc) punkt 6):
ingen agent mergar en PR förrän 3 minuter efter att den skapades, oavsett vem
som har mergeuppdraget och oavsett vad den egna granskningen sa. Skälet är
Jakobs lokala buggbot (Grokbotten): den startar av sig själv när en PR öppnas,
oftast inom ett par minuter, och träffar ofta rätt när den flaggar en bugg.

Efter de 3 minuterna läser den som mergar botens två ställen:

- `[SAJTMASKIN]`-inlägg på PR:n: fynd över spärren (Bugg-% × Impact minst
  240), med fil, rad och förslag på rättning. Boten skriver ibland en vanlig
  PR-kommentar, ibland en review med kommentarer på kodrader.
- `C:\Users\jakem\dev\grok-buggranskning\PR-<nr>.txt` på Jakobs dator: skrivs
  alltid när boten är klar, också när inget nådde spärren («inga fynd över
  spärren»). Saknas filen är boten inte klar än: enligt botens egna siffror tar
  en granskning 1,6 minuter i median, men var tionde närmare 7 minuter.

Ett fynd från boten är en misstanke, inte en dom. Pröva det mot koden. Stämmer
det: rätta, och ny head kräver ny granskning (avsnitt 4). Stämmer det inte:
avfärda det med konkret bevis i en PR-kommentar. Har boten inte skrivit något
efter 3 minuter och den oberoende granskningen gett MERGE får PR:n mergas; titta
ändå efter en gång till innan merge om granskningen dragit ut. Boten granskar
varje PR högst två gånger och hoppar över rena synk-PR:er mellan `master` och
`preview`. Dependabots native auto-merge är ingen agentmerge och omfattas inte.

`review:status` med `--pr` håller tidsgränsen mekaniskt: `success` vägras på en
PR som är yngre än 3 minuter. Skriptet listar också PR:ens `[SAJTMASKIN]`-inlägg
ur kommentarer, reviews och kodradskommentarer. En tom lista är inget
klartecken (boten kan vara på väg), och skriptet läser inte `PR-<nr>.txt`.
Skriptet bedömer inga fynd; det gör den som granskar.

## Ruleset

Grok Bot lägger in `buggranskning` i rulesetet för `preview` och `master`. Den
versionerade master-projektionen finns i
[`protect-master.expected.json`](../.github/rulesets/protect-master.expected.json)
och jämförs av [`master-ruleset-drift.yml`](../.github/workflows/master-ruleset-drift.yml).
