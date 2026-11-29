# Builderstudion

På utveckling och preview öppnar `/builder-lab` det riktiga projektet i `/builder?ui=studio`. Projekt- och chattparametrar följer med. Både studion och den klassiska byggaren använder `useBuilderPageController` och samma chatt, versioner, förhandsvisning, filer, publiceringskontroller och domändialoger.

| Ingång | Beteende |
| --- | --- |
| `/builder` | Följer `DEFAULT_BUILDER_UI` i `src/lib/builder/studio-ui.ts`. Standard är `classic`. |
| `/builder?ui=classic` | Öppnar klassiska vyn även om standarden senare ändras. |
| `/builder-lab?demo=1` | Visar den ursprungliga lokala prototypen med simulerade byggen, publicering och videosamtal. |
| `/builder-lab` i Vercel Production | Svarar 404. Produktionsbyggaren kräver ett separat beslut om byte av standard. |

## Funktioner i studion

- Välj färgtema och byggförval i startvyn. Exempelknapparna fyller i samma komposer som hanterar filer, webbkällor och riktiga byggen.
- Panel, kub och fokus visar den vanliga builderns chatt och preview. Dator, surfplatta och mobil ändrar ramens bredd. Kommandomenyn öppnas med Ctrl/Cmd+K.
- Under ett bygge kan användaren skriva kommande textändringar i byggkön. Den skickar en ändring i taget mot en färdig vald senaste version. Man kan ta bort väntande ändringar. Avbryt, chattbyte och omladdning tömmer den lokala kön.
- Versionshistoriken hämtar projektets riktiga filer. Före/efter-reglaget använder hostingtjänstens separata publiceringsadresser när båda versionerna är publicerade. Opublicerade versioner jämförs på filnivå. En löpande previewadress kan visa flera olika versioner över tid.
- **Prata med Alina** öppnar samtalet vid telefonknappen. Kubens avatarsida öppnar samma panel. Inspelat tal transkriberas med builderns mikrofon. Text och tal går till projektets befintliga Sajtagent och använder dess inställningar för byggmedgivande. En färdig svarstext går till Alinas befintliga scen.
- Talservern måste vara tillgänglig och Alina aktiverad. Hostad bild och röst kräver administratörsåtkomst. När talservern är avstängd visar panelen detta. Text och mikrofon har egna tjänsteberoenden.

Den ursprungliga skissen visar sektioner som växer fram stegvis. Det riktiga bygget rapporterar filer och byggfaser. Studion visar dessa i byggloggen. Mobilprovet av ljud och de två läppsynkarna kräver en fysisk telefon och en tillgänglig talserver.
