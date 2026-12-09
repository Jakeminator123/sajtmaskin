# Dokumentation

Börja med uppgiften. Läs den relevanta modellen eller runbooken; ingen fast
dokumentstack krävs. Kod, manifest och policies äger exekverbart beteende —
handskrivna guider förklarar ansvar och stabila kontrakt.

## Hitta rätt

| Behov | Ingång |
| --- | --- |
| Produktens riktning | [Vision och mål](övergripande-vision-och-mål.md) |
| Huvudflöde och kodens placering | [Systemöversikt](architecture/system-overview.md) · [Kodkarta](architecture/code-map.md) |
| Begrepp och arbetsmodell | [Mental modell](concepts/mental-model.md) · [Ordlista](architecture/glossary.md) |
| Init, follow-up, design och integration | [Init/follow-up](concepts/init-and-follow-up.md) · [F2/F3](concepts/f2-and-f3.md) |
| Sajtagenten i builderchatten | [Sajtagenten](concepts/sajtagenten.md) |
| Vad Alina får göra, för vem, vad det kostar och besluten bakom | [Alinas register](generated/alina.generated.md) (genererat ur koden) |
| Byggblock och dossiers | [Kortguide](llm/dossier-cheatsheet.md) · [Dossierkontrakt](contracts/dossier-system.md) · [Migrera kundsajtens OpenAI-chatt](runbooks/openai-model-migration.md) |
| Generering och AI-debitering | [LLM-pipeline](architecture/llm-pipeline.md) |
| Invariants och kvalitetsgrindar | [Runtime-kontrakt](architecture/runtime-contracts.md) · [Quality gate](architecture/quality-gate-flow.md) |
| Schema och maskinägda referenser | [Schemaindex](schemas/README.md) · [Genererat index](generated/README.md) |
| Utveckling, Buggpass, preview, PR och drift | [Runbook-index](runbooks/README.md) |
| Buggranskning före merge (`buggranskning`-status) | [Buggranskning](buggranskning.md) |
| Miljövariabler och DB-identitet | [ENV](ENV.md) |
| Beroendeuppdateringar | [Dependency-policy](dependency-policy.md) |
| Pågående arbete | [Aktiva planer](plans/active/README.md) · [Buggbaklog](../BUG-SWARM-BACKLOG.md) |
| Gällande ägarbeslut | [Beslutsindex](decisions/README.md) |

## Kodägare per uppgift

Sökvägarna utgår från repots rot.

| Uppgift | Börja här |
| --- | --- |
| Okänd yta | [Kodkartan](architecture/code-map.md) och därefter koden för funktionen |
| LLM/generering | `src/lib/gen/` och [LLM-pipelinen](architecture/llm-pipeline.md) |
| Preview/VM | `preview-host/` och `src/lib/gen/preview/` |
| Builder/chatt | `src/app/builder/` och `src/components/builder/` |
| Deploy | `src/lib/deploy/` |
| Env/DB | Sök nyckeln i `config/env-policy.json` eller [ENV](ENV.md). Databasägaren finns i `src/lib/db/`. |
| Scaffolds | `src/lib/gen/scaffolds/` och `config/scaffold-variants/` |
| Dossiers | `src/lib/gen/dossiers/`, `data/dossiers/{hard,soft}/` och [kortguiden](llm/dossier-cheatsheet.md) |
| Eval | `src/lib/gen/eval/`. Kör bara `npm run eval`. |
| Backoffice | `sajtmaskin_backoffice.py` och `backoffice/` |
| Term eller bugg | Sök den exakta termen i [ordlistan](architecture/glossary.md) eller `SM-###` i [buggbakloggen](../BUG-SWARM-BACKLOG.md). |
| Skrivarbete, PR och merge | [PR-arbetsflödet](../.agents/skills/pr-workflow/SKILL.md). Läs `pr-merge.mdc` efter PR eller mergeuppdrag. |

## Dokumentens ansvar

[Dokumentationslivscykeln](documentation-lifecycle.md) äger placering,
canonical-owner-ordning och regler för genererade filer. Runbooks beskriver
hur en uppgift utförs, planer beskriver ännu återstående arbete och Git/GitHub
bevarar leveranshistoriken. Kopiera inte körningsstatus till nya permanenta
handoff-filer och behåll inte en gammal instruktion bredvid dess ersättare.
