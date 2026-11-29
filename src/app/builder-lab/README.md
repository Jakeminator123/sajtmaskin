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
- Samma skrivfält tar emot frågor och byggbeställningar. Samtalet före första bygget följer med till den nya projektchatten. I Auto kan användaren be om en ändring eller godkänna ett tydligt förslag från den valda versionen. Vid flera förslag kan användaren välja en punkt. Kubens chattsida visar också svaren.
- Under ett bygge går frågor till Sajtagenten och nya ändringar från skrivfältet läggs i projektets kö. Kön skickar en beställning per ny färdig version. Om en tur avslutas på samma version kan användaren fortsätta där eller ta bort en väntande ändring. Frågeläget pausar kön. Avbryt, chattbyte och omladdning tömmer den.
- Versionshistoriken hämtar projektets riktiga filer. Före/efter-reglaget använder hostingtjänstens separata publiceringsadresser när båda versionerna är publicerade. Opublicerade versioner jämförs på filnivå. En löpande previewadress kan visa flera olika versioner över tid.
- **Prata med Alina** öppnar samtalet vid telefonknappen. Kubens avatarsida öppnar samma panel. Inspelat tal transkriberas med builderns mikrofon. Före första bygget kan du diskutera en sajt och säga ”bygg den” i samma samtal. Beställningen tar med idén till byggmotorn. I ett befintligt projekt använder Alina projektets Sajtagent och dess inställningar för byggmedgivande. En färdig svarstext går till Alinas scen.
- Talservern måste vara tillgänglig och Alina aktiverad. Hostad bild och röst kräver administratörsåtkomst. När talservern är avstängd visar panelen detta. Text och mikrofon har egna tjänsteberoenden.

Den ursprungliga skissen visar sektioner som växer fram stegvis. Det riktiga bygget rapporterar filer och byggfaser. Studion visar dessa i byggloggen. Mobilprovet av ljud och de två läppsynkarna kräver en fysisk telefon och en tillgänglig talserver.
