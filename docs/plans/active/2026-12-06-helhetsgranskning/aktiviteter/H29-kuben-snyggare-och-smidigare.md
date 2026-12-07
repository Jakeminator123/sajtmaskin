# H29: Kuben snyggare och smidigare

Del av [masterplanen](../00-master-plan.md). Underlag: ägarens önskemål
2026-12-07 om byggkuben, komposern och svarsflödet, och en genomgång av
`cube-surface.tsx`, `ChatInterface.tsx` och förslagsytan samma dag.

| | |
|---|---|
| Våg | Efter våg 3. Raden i masterplanen läggs till separat. |
| Insats | L |
| Påverkan (1-5) | 3 |
| Gäller | Komposerns knappar i buildern |
| Ägarbeslut | 2026-12-07, ordagrant: «Massa, elelr några kanske onödiga knappar typ som "media"/"text/pdf" och andra saker kanske kan slås samamn elelr ta bort.» Inga priser, credits, startkrav eller kvoter ändras. Ingen migration och inga nya beroenden. |

## Mål

Komposern ska ha färre knappar utan att någon funktion försvinner.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| A. Färre knappar i komposern | Ett plus, **Lägg till underlag**, samlar uppladdning, mediebiblioteket, text eller PDF, webbsidan och Figma-länken. Knapparna Media och Text/PDF och uppladdningszonens egen plusknapp är borta ur komposern; webbsidans panel ligger inte längre i Verktyg-raden. Blockknappen heter **Block**. I byggkuben visar komposern inte modellnivån, som redan finns på kubens Verktyg-sida (`modelTierElsewhere`). Knapparna är 44 px på mobil. | `ChatInterface.preview-modes.test.tsx` (ingen funktion försvann, menyn utan media, Text eller PDF avstängd i Fråga, modellnivån i kuben), `SourcePagePanel.test.tsx` |

## Risk

- Uppladdning tar nu två klick (plus, sedan **Ladda upp filer**) i stället
  för ett. Mediebiblioteket, text eller PDF och webbsidan tar två klick som
  förut (då via Verktyg).
