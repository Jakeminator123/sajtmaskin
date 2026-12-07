# H29: Kuben snyggare och smidigare

Del av [masterplanen](../00-master-plan.md). Underlag: ägarens önskemål
2026-12-07 om byggkuben, komposern och svarsflödet, och en genomgång av
`cube-surface.tsx`, `ChatInterface.tsx` och förslagsytan samma dag.

| | |
|---|---|
| Våg | Efter våg 3. Raden i masterplanen läggs till separat. |
| Insats | L |
| Påverkan (1-5) | 3 |
| Gäller | Komposerns knappar, byggloggen och builderns körordrar i tidslinjen |
| Ägarbeslut | 2026-12-07, ordagrant: «Massa, elelr några kanske onödiga knappar typ som "media"/"text/pdf" och andra saker kanske kan slås samamn elelr ta bort.» och «e till att byggloggar oh körordrar och annatläggs in propert om det ens sak synas.. Kanke kan en hemlig inställning med att man typ klickar 5 gångr snabbt på ett vist ställe ta fram all den logg som finns elelr ngr. men för varnliga användare ska det inte det..» Inga priser, credits, startkrav eller kvoter ändras. Ingen migration och inga nya beroenden. |

## Mål

Komposern ska ha färre knappar utan att någon funktion försvinner. Loggar och
körordrar syns bara för admin som ber om dem.

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| A. Färre knappar i komposern | Ett plus, **Lägg till underlag**, samlar uppladdning, mediebiblioteket, text eller PDF, webbsidan och Figma-länken. Knapparna Media och Text/PDF och uppladdningszonens egen plusknapp är borta ur komposern; webbsidans panel ligger inte längre i Verktyg-raden. Blockknappen heter **Block**. I byggkuben visar komposern inte modellnivån, som redan finns på kubens Verktyg-sida (`modelTierElsewhere`). Knapparna är 44 px på mobil. | `ChatInterface.preview-modes.test.tsx` (ingen funktion försvann, menyn utan media, Text eller PDF avstängd i Fråga, modellnivån i kuben), `SourcePagePanel.test.tsx` |
| D. Full logg bakom en dold gest | `src/lib/builder/full-build-log.ts`: fem snabba tryck (inom 2 s) på kubens flik Bygglogg (`CubeFaceSpec.onTabPress`, även kortfältets knapp) eller på «Visa detaljer» i ett byggkort slår på eller av full logg. Bara admin (`useAuthStore` `user.isAdmin`); för alla andra räknas inga tryck och ett sparat val gäller inte. Valet sparas per webbläsare och en toast säger läget. Full logg styr arbetsloggen i Bygglogg, resonemang, arbetslogg och råtext under «Visa detaljer», och ordertexten i körordrarnas rader (reparationsprompten, integrationsbyggets start, Alinas byggorder). Admin ser det kunden ser tills gesten är gjord. Servern skickar samma data som förut. | `cube-surface.test.tsx` (admin på och av, icke-admin ingenting även med sparat val, för långsamma tryck), `MessageList.test.tsx` (gesten på «Visa detaljer» för admin och kund, körordrar), `MessageList.sajtagent.test.tsx`, `CubeBuildLogFace.test.tsx`, `BuilderCube.test.tsx` |

## Risk

- Uppladdning tar nu två klick (plus, sedan **Ladda upp filer**) i stället
  för ett. Mediebiblioteket, text eller PDF och webbsidan tar två klick som
  förut (då via Verktyg).
- Admin ser inte längre arbetsloggen förrän gesten är gjord i den webbläsaren.
  I den vanliga chatten kräver gesten ett byggkort med «Visa detaljer».
- Kunden kan inte längre läsa texten i Alinas byggorder, reparationsprompten
  eller integrationsbyggets start; raden som säger att den kördes finns kvar.
