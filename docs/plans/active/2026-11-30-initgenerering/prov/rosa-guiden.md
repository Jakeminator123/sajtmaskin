# Kafé Linnea genom den rosa guiden

Detta är ett eget prov av den guidade byggordern. De sex jämförande Cursor-byggena redovisas i [fallrapporten](./resultat.md).

**Beställning.** Ett fiktivt kvarterskafé ville ha en svensk webbplats med en redaktionell miljöbild i öppningen, meny och ett galleri där besökaren kan öppna fotografier, bläddra och stänga.

| Stopp | Kundens val | Observation i demobyggaren |
|---|---|---|
| Sidstruktur | En sammanhängande sida | Samma beställning följde med från `/demo` till den rosa guiden. |
| Besökarfunktion | Bläddra bland bilder | Bildvisaren öppnade, visade nästa foto och gick att stänga. |
| Utseende | Varm och personlig, därefter video efter rubriken | Alinas råd i gränssnittet var **Bild före rubriken**. Efter att rådet accepterats valde kunden video och drog den till andra sidan av rubriken i Chromium. |

Rådet kom via OpenClaws textväg med HTTP 200. En separat avläsning av svarskroppen hann inte slutföras. Källan för bildförslaget är det visade och accepterade rådet. [Godtaget råd i guiden](./rosa-alinas-bild.png)

Skissen och beställningen använde samma HTTPS-adress till Sajtmaskins befintliga MP4. Kunden klickade **Bygg kundsajten** en gång. Det skapade projekt `zoXRvIaXOmDOGyhpZeKom` via `/api/prompts`, följt av ett anrop till `/api/engine/chats/stream`.

## Första kundversionen

Beställningen gjordes på `0c20a4556`. Chatten `5d377c91-8618-4ddd-ab01-b9bf28071580` fick version `7bfc2545-4d34-41f4-a235-fe18ee43a778` med filrevision `b54d1f480d92f48846c306d2b715663a`. [Öppna kundprojektets Fly-preview](https://p-c6c0fbf73a5b7b7d44be.vm.sajtmaskin.com/5d377c91-8618-4ddd-ab01-b9bf28071580)

| Kontrollerat på kundsajten | Dator, 1600 × 1080 | Mobil, 390 × 844 |
|---|---|---|
| Placering | Rubriken låg på y 177–365 och filmen på y 192–543. De visades bredvid varandra. | Rubriken slutade på y 258. Filmen började på y 473, som beställt. |
| Film | Klick på spelarens knapp flyttade tidslinjen från 0 till 1,48 s. | Tryck på spelaren flyttade tidslinjen från 0 till 1,30 s. |
| Galleri | Öppna, nästa bild och stäng fungerade. | Samma tre besökarhandlingar fungerade. |

I båda vyerna spelades den valda 24 sekunder långa exempelfilmen. Filmen visar Sajtmaskin. En kund med egen film kan ange sin video-URL i guiden. [Första versionen på dator](./rosa-v1-dator.png)

I den sparade filen `app/page.tsx` delade rubriken och filmen en behållare med `lg:grid-cols-[0.88fr_1.12fr]`. Filmen följde rubriken i HTML även när bägge syntes i samma rad. Den första automatiska kontrollen saknade en installerad Chromium-version och registrerade `playwright_unavailable`. Versionsdiagnostiken visade **Kan ej verifieras**. Mätningarna i tabellen kommer från separata kundprov i Chrome.

Efter bygget besvarade **Fråga Alina** en fråga om denna version via OpenClaw. Hon hänvisade till `app/page.tsx`, som även hämtades från den sparade versionens filer.

När utvecklingsserverns Chromium hade installerats startades förhandsvisningen om från byggaren. Vid omprovet 04.58 UTC returnerade ordinarie Product Postcheck **Avviker** med `wrong_placement` för samma version och filrevision. Den hittade rätt film med spelarkontroller och uppspelning. Filmen följde rubriken i DOM men låg bredvid den i datorvyn.

## Kundens korrigering

Klockan 05.15 UTC valde kunden **Tillämpa mitt heroval** i v1:s versionsdiagnostik på `31bef8900`. En uppföljning i samma chatt skapade version `facc3de3-a279-4259-8678-cf115725eb93` med filrevision `e26f8526977f5f31c4093dacff44d0de`. Fly levererade v2 och v1 fanns kvar.

| Besökarprov i Chrome | Dator, 1600 × 1080 | Mobil, 390 × 844 |
|---|---|---|
| Rätt mediefil under rubriken | Rubriken slutade på y 271 och videon började på y 479. Hela filmens bredd syntes. | Rubriken slutade på y 258 och videon började på y 473. Hela filmens bredd syntes. |
| Uppspelning från besökarens knapp | Tidslinjen gick från 0 till 1,58 s. | Tidslinjen gick från 0 till 0,79 s. |
| Galleri | Öppna, nästa och stäng fungerade. | Öppna, nästa och stäng fungerade. |

[Korrigerad kundsajt på dator](./rosa-v2-dator.png) · [Korrigerad kundsajt på mobil](./rosa-v2-mobil.png).

V2:s första automatiska kvitto visade **Kan ej verifieras**. En läsning begränsad till provchatten visade en telemetrirad för vardera versionens aktuella revision. Källan och placeringen fanns i v1:s byggorder. V2:s rad innehöll en BuildSpec men saknade det strukturerade herovalet. Därför kan Chrome-provet ovan belägga besökarens upplevelse även när den automatiska jämförelsen saknar underlag.
