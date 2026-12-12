# Buggrapport

Uppdatera den enda spårade bugglistan, `BUG-SWARM-BACKLOG.md`. Sök först exakt
`SM-###`, rubrik och 2–4 rotorsaksord; läs inte hela filen. Lokal evidens under
`.cursor/bugs/` är gitignorerat stöd, aldrig en parallell sanning.

## Klassificera

Listan har ett avsnitt, `## Aktiv kö`, och tar bara fel som är visade i
nuvarande kod med fil och rad (ägarbeslut 2026-12-12).

- Visad defekt i aktuell kod → `## Aktiv kö`.
- PR-introducerat fynd → fixa i PR:n, ingen rad.
- Allt annat får ingen rad: fynd som kräver körning eller livebevis innan de är
  visade, ägarfrågor, önskemål, mätuppgifter, testluckor och skuld utan känt
  fel. Säg det i svaret i stället.

Aldrig i listan: körningsbrus (nätverksblipp, CORS/CORB, Fast Refresh,
report-only-CSP), "känns trasigt" utan falsifierbar premiss och ankare, ett
obekräftat Observatörsfynd från `/logg-internet` eller en dublett av samma
rotorsak (uppdatera befintlig rad).

## Bevis och ID

En rad kräver bevis från kod på aktuell `origin/preview` eller `origin/master`
(utan branchbyte: `git show origin/preview:<sökväg>`,
`git grep <symbol> origin/preview`) med fil och rad. En draft, ett lokalt
fynd-ID eller en agents slutsats är inte bevis. Evidenscellen anger sökväg:rad,
vad koden visar och gren plus commit — aldrig `M#`-taggar.

Varje rad har ett `SM-###`. Ta det deklarerade nästa numret, uppdatera räknaren
i samma diff och återanvänd aldrig ett pensionerat nummer (`RETIRED_ID_LEDGER`
i `scripts/dev/check-bug-backlog.mjs`).

## Format

```markdown
| Klar | Status    | Prio | Fynd                              | Bevis på `master`                    | Nästa steg      |
| ---- | --------- | ---- | --------------------------------- | ------------------------------------ | --------------- |
| [ ]  | Öppen bug | P2   | `SM-###` <en falsifierbar defekt> | `<repo/sökväg.ts:rad>` visar <bevis> | <minsta åtgärd> |
```

`Fynd` börjar med ID:t och har en rotorsak. `P0` prod nere/dataförlust/säkerhet;
`P1` kärnflöde utan workaround; `P2` reell bugg med workaround; `P3`
kosmetiskt/edge. Tom, hypotetisk eller enbart `M#`-baserad evidens är förbjuden.

## Fix

PR:en som fixar en rad tar bort den, lägger ID:t sist i `RETIRED_ID_LEDGER` och
uppdaterar `retiredBugIdsSha256` i `scripts/workflow/check-contract.mjs`.
Borttagningen gäller först när PR:n mergas; en stängd omergad PR lämnar raden.
Längre repro får sparas som
`.cursor/bugs/YYYY-MM-DD_HHMM_SM-###_<kort-slug>.md`, men raden bär alltid
beviset.

Kör `npm run check:bug-backlog` och `npm run canvas:build`. Rapportera ID, prio,
bevis och om en dublett uppdaterades. Ändringen persisteras via `pr-workflow`.
