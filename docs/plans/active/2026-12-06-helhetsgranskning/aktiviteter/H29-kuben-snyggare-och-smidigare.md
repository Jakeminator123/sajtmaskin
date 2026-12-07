# H29: Kuben snyggare och smidigare

Del av [masterplanen](../00-master-plan.md). Underlag: ägarens önskemål
2026-12-07 om byggkuben, komposern och svarsflödet, och en genomgång av
`cube-surface.tsx`, `ChatInterface.tsx` och förslagsytan samma dag.

| | |
|---|---|
| Våg | Efter våg 3. Raden i masterplanen läggs till separat. |
| Insats | L |
| Påverkan (1-5) | 3 |
| Gäller | Komposerns knappar, byggloggen, builderns körordrar i tidslinjen, förslagsytan, svarsflödet och Alinas sida i kuben, Alinas kommentar efter ett bygge, Skapa media |
| Ägarbeslut | 2026-12-07, ordagrant: «Massa, elelr några kanske onödiga knappar typ som "media"/"text/pdf" och andra saker kanske kan slås samamn elelr ta bort.» och «e till att byggloggar oh körordrar och annatläggs in propert om det ens sak synas.. Kanke kan en hemlig inställning med att man typ klickar 5 gångr snabbt på ett vist ställe ta fram all den logg som finns elelr ngr. men för varnliga användare ska det inte det..» Inga priser, credits, startkrav eller kvoter ändras. Ingen migration och inga nya beroenden. |

## Mål

Komposern ska ha färre knappar utan att någon funktion försvinner. Loggar och
körordrar syns bara för admin som ber om dem. Förslagsytan är en del av kuben,
inte en ruta över allt. Den som skriver ser vad som kom utan att vrida kuben,
och kan ha Alina framme medan hen chattar. Efter ett bygge berömmer Alina det
som blev bra och frågar kort om vad som kan rättas. Video och bild skapas från
ett ställe, «Skapa media».

## Klart när

| Del | Vad ändrades | Test |
|---|---|---|
| A. Färre knappar i komposern | Ett plus, **Lägg till underlag**, samlar uppladdning, mediebiblioteket, text eller PDF, webbsidan och Figma-länken. Knapparna Media och Text/PDF och uppladdningszonens egen plusknapp är borta ur komposern; webbsidans panel ligger inte längre i Verktyg-raden. Blockknappen heter **Block**. I byggkuben visar komposern inte modellnivån, som redan finns på kubens Verktyg-sida (`modelTierElsewhere`). Knapparna är 44 px på mobil. | `ChatInterface.preview-modes.test.tsx` (ingen funktion försvann, menyn utan media, Text eller PDF avstängd i Fråga, modellnivån i kuben), `SourcePagePanel.test.tsx` |
| D. Full logg bakom en dold gest | `src/lib/builder/full-build-log.ts`: fem snabba tryck (inom 2 s) på kubens flik Bygglogg (`CubeFaceSpec.onTabPress`, även kortfältets knapp) eller på «Visa detaljer» i ett byggkort slår på eller av full logg. Bara admin (`useAuthStore` `user.isAdmin`); för alla andra räknas inga tryck och ett sparat val gäller inte. Valet sparas per webbläsare och en toast säger läget. Full logg styr arbetsloggen i Bygglogg, resonemang, arbetslogg och råtext under «Visa detaljer», och ordertexten i körordrarnas rader (reparationsprompten, integrationsbyggets start, Alinas byggorder). Admin ser det kunden ser tills gesten är gjord. Servern skickar samma data som förut. | `cube-surface.test.tsx` (admin på och av, icke-admin ingenting även med sparat val, för långsamma tryck), `MessageList.test.tsx` (gesten på «Visa detaljer» för admin och kund, körordrar), `MessageList.sajtagent.test.tsx`, `CubeBuildLogFace.test.tsx`, `BuilderCube.test.tsx` |
| C. Förslagsytan som en sida i kuben | `src/components/builder/cube/cube-sheet.tsx`: skalet lägger `CubeSheetProvider` runt chattpanelen och kuben lägger ett utlopp över sidan som står fram (`BuilderCube.overlay`). `ComponentProposalSurface` visar sig där som en egen sida som vrids fram (Web Animations, ingen rörelse vid `prefers-reduced-motion`), med Stäng, Escape och **Visa större** (dialogen, med **Visa i kuben** tillbaka). Sidorna under är `inert` medan den visas, och ett flikbyte stänger den. Fokus flyttas in och tillbaka till knappen som öppnade den. Den döljs medan kunden pekar på sajten, som förut. Kolumnerna följer ytans bredd (`@container`), och i dialogen rullar allt mellan rubrik och fot tillsammans så korten inte kläms på mobil. Vanlig chatt, kortläget och förhandsvisningens Föreslå har dialogen. | `cube-sheet.test.tsx` (sida i kuben, fokus in och tillbaka, Escape, Stäng, större och tillbaka med texten kvar, dialog utan kub), `cube-surface.test.tsx` (sidorna inert, flikbyte stänger), `ComponentProposalSurface.test.tsx`, `PreviewPanelProposeTab.test.tsx` |
| F. Svarsflödet i kuben | Chatt-sidan visar det senaste svaret (Alinas eller byggmotorns, i tidslinjens ordning, utan markdown och action-block) som ett kort i stället för den tomma vägvisningen; vägvisningen finns kvar tills något svar finns (`src/components/builder/cube/latest-reply.ts`). Ett svar som kommer medan kunden skriver märks «1 nytt» på kortet utan att kuben vrids eller fokus flyttas. Står en annan sida fram visas en knapp «N nya i Svar» längst ned på den, i en statusregion som läses upp; den döljs under förslagsytan. **Skriv ett nytt meddelande** på Svar ser ut som inmatningen och vrider fram Chatt med markören i komposern. Knapparna är 44 px på mobil. | `cube-surface.test.tsx` (senaste svaret och vägen till Svar, vägvisningen utan svar, Alina som avsändare, «1 nytt» medan kunden skriver, knappen över en annan sida, inte under förslagsytan, markören i komposern), `latest-reply.test.ts` |
| E. Alina medan man chattar | När Alina finns (`/api/alina/config` säger `enabled` och sajtagenten är tillgänglig) står komposern under scenen på kubens Alina-sida, så kunden ser henne medan hen skriver. Komposern har ett enda utlopp åt gången; Chatt släpper den så länge, och utkastet följer med. **Fäll ihop Alina** döljer scenen utan att avmontera den och visar det senaste svaret ovanför textrutan; **Fäll ut Alina** tar tillbaka henne. Scenen ligger kvar på samma plats i trädet, så ett sidbyte startar inte om henne. Ett utskick därifrån vrider inte kuben, och ingen knapp läggs över komposern. Utan Alina är sidan som förut. `/api/alina/config` är oförändrad, och komposern visar ingen egen scen i kuben. | `cube-surface.test.tsx` (ett utlopp, utkastet kvar, tillbaka till Chatt utan omstart, fäll ihop och ut, ingen vridning eller knapp efter utskick, utan Alina som förut), `SajtagentAvatar.test.tsx` (texten pekar på textrutan nedanför) |
| G. Alinas kommentar efter ett bygge | `buildPostBuildDigestPrompt` (`src/lib/openclaw/post-build-digest.ts`): efter en klar, godkänd eller anmärkt version ber `[Byggresultat]` om en kort genomläsning, ett konkret beröm för något som blev bra och en eller två frågor i formen «Ska vi inte också rätta …?», bara när byggkontexten visar något konkret. Högst fyra meningar, och hon gör inget själv (inget bygge, inget fält, inget action-block). En anmärkt version nämner anmärkningen. Ett misslyckat eller stoppat bygge utan verifierad diagnos får samma besked som förut, och reparationsvägen är oförändrad. Orden undviker termerna i `chat-context-policy.ts`, så turen behåller routningen `general` och ingen kodkontext. Systemprompten (`edit-system-prompt.ts`) säger samma sak. | `post-build-digest.test.ts` (beröm och frågor efter klar, godkänd och anmärkt, misslyckad och stoppad som förut, samma routning och kodkontext) |
| B. Skapa media | Plusmenyn har **Skapa media** under ett streck, och mediebibliotekets knapp heter likadant. Båda öppnar samma panel (`src/components/media/video-generation-panel.tsx`) med valet Video eller Bild. Video beställs som förut: priset visas och godkänns före beställningen, och samma tak skickas till servern. Bild säger att en egen bildgenerator inte finns än och hur bygget skaffar bilder. Video från bara en beskrivning ligger bakom `VIDEO_FROM_TEXT_ENABLED` (`video-generation-contract.ts`), som är av: påslagen gör den startbilden valfri i panelen, men servern kräver fortfarande en startbild (`videoOrderSchema`, `source_media_id`) tills ägaren beslutat modell och pris. Inga priser, krediter eller leverantörsanrop ändrades. | `video-generation-panel.test.tsx` (Video och Bild på ett ställe, startbild krävs med flaggan av, beställning utan startbild till visat pris med flaggan på), `ChatInterface.preview-modes.test.tsx` (Skapa media i plusmenyn, en i taget), `media-drawer.test.tsx` |

## Risk

- Uppladdning tar nu två klick (plus, sedan **Ladda upp filer**) i stället
  för ett. Mediebiblioteket, text eller PDF och webbsidan tar två klick som
  förut (då via Verktyg).
- Admin ser inte längre arbetsloggen förrän gesten är gjord i den webbläsaren.
  I den vanliga chatten kräver gesten ett byggkort med «Visa detaljer».
- Kunden kan inte längre läsa texten i Alinas byggorder, reparationsprompten
  eller integrationsbyggets start; raden som säger att den kördes finns kvar.
- Alinas kommentar efter ett lyckat bygge är upp till fyra meningar i stället
  för tre. Modellen kan ändå ställa en fråga som inte passar; hon gör inget
  förrän kunden ber om det.
- Video från bara en beskrivning är inte påslagen. Den kräver ägarbeslut om
  modell och pris (Runways modeller för text till video kostar annat eller har
  inget dokumenterat pris), en serverväg och en kolumn som tillåter jobb utan
  startbild. Fliken Bild beskriver bara hur bygget skaffar bilder.
