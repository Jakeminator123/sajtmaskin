# Bug-swarm — tunt historikindex

Full text för arkiv och omstrukturering ligger i **git-historik**. Rör inte
`BUG-SWARM-BACKLOG.md`s `## Aktiv kö` härifrån.

## Nästa lediga `SM`-ID

Räknaren står i [`BUG-SWARM-BACKLOG.md`](../../../BUG-SWARM-BACKLOG.md)
(«Nästa lediga ID är …»), och varje använt nummer finns antingen som rad där
eller i `RETIRED_ID_LEDGER` i `scripts/dev/check-bug-backlog.mjs`.
`npm run check:bug-backlog` nekar ett nummer som saknas i båda eller som
används igen. Återanvänd aldrig ett nummer.

```powershell
git log -S 'SM-' --oneline -- docs/plans/avklarat/bug-swarm/ BUG-SWARM-BACKLOG.md
```

## Arkivfiler (borttagna 2026-08-10 — återställ via git)

| Tidigare fil                            | Innehåll                            |
| --------------------------------------- | ----------------------------------- |
| `backlog-arkiv-2026-07-25.md`           | Senaste `[x]`-arkivet före trim     |
| `backlog-arkiv-2026-07-24.md`           | Äldre `[x]`                         |
| `backlog-arkiv-2026-07-22.md`           | Äldre `[x]`                         |
| `backlog-arkiv-2026-07-02.md`           | Äldre `[x]`                         |
| `backlog-arkiv-2026-06-27.md`           | Äldre `[x]`                         |
| `backlog-arkiv-2026-06-24.md`           | Äldre `[x]`                         |
| `backlog-omstrukturering-2026-08-05.md` | R1–R55-matris + fryst pre-migration |
| `beslutskluster-arkiv-2026-08-10.md`    | Tidigare beslutskluster (essäform)  |

```powershell
git log --all --full-history -- "docs/plans/avklarat/bug-swarm/backlog-arkiv-2026-07-25.md"
git show <sha>:docs/plans/avklarat/bug-swarm/backlog-arkiv-2026-07-25.md
```

## Nya avslutade rader

Sedan 2026-12-12 finns inget arkiv i
[`BUG-SWARM-BACKLOG.md`](../../../BUG-SWARM-BACKLOG.md). När en `SM-###`-rad
fixas tar PR:en bort raden och lägger ID:t sist i `RETIRED_ID_LEDGER`
(`scripts/dev/check-bug-backlog.mjs`), med ny `retiredBugIdsSha256` i
`scripts/workflow/check-contract.mjs`; git är arkivet. Skapa inte nya
`backlog-arkiv-*.md`-filer.

## Grandmaster B01–B15 (2026-06)

Konsoliderad svärm; detaljtext fanns tidigare i denna fil (~50 KB) och finns i
git-historiken före 2026-08-10-trimmen. Kort status som då gällde:

| ID                                          | Lägesammanfattning                                           |
| ------------------------------------------- | ------------------------------------------------------------ |
| B01, B03, B04, B06, B09–B11, B14, B15, B-GA | Löst (#181/183/184/185/186/187 m.fl.)                        |
| B05                                         | Policy/latent — se aktiv backlog / skuld om den lever vidare |
| B07, B08                                    | Policy (ägarbeslut)                                          |
| B12, B13                                    | Edge / needs-repro historik                                  |

Öppna defekter i dag: bara [`BUG-SWARM-BACKLOG.md`](../../../BUG-SWARM-BACKLOG.md).
