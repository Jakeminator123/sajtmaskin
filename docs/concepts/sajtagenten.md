# Alina i buildern

Du beskriver, frågar och beställer i samma chatt. Alina kan diskutera en
idé, läsa den aktuella sajten och formulera vad som ska ändras. Byggsystemet
utför snabbändringar, genererar kod och sparar versioner. Resultatet kommer
tillbaka i samma tidslinje. [Körplan för Alina och byggmotorn](../plans/active/2026-12-02-sajtagent-och-byggmotor/00-master-plan.md)

## Vad händer när du skickar?

| Du skriver | Vem svarar | Varför |
|---|---|---|
| En idé, fråga eller granskning i Auto på en befintlig sajt («Jag funderar på en mörkare startsida», «Läs koden») | Alina | Ni kan diskutera förslag medan sajten ligger kvar på samma version. |
| En beställning i Auto («Kan du byta rubriken till Välkommen?») | Alina kan välja snabbändring eller ett bygge när den har rätt att agera. | En snabbändring använder byggarens gemensamma filtjänst och skapar en version. Ett större arbete går till kodgeneratorn. |
| Ett uttryckligt första bygge, eller en ändring som behöver Figma eller markerade delar i förhandsvisningen | Byggmotorn | Ordern går med det underlag du valde. |
| En fråga med en läsbar bild eller ett dokument | Alina | Den kan granska den valda bilagan. Om frågan saknar en tillgänglig läsväg ligger utkastet kvar. |
| Dialog i ett befintligt projekt när agenten är frånkopplad | Utkastet ligger kvar | Du kan fortsätta när anslutningen är tillbaka. |

Lägesväljaren Auto · Fråga · Bygg sitter intill Skicka i komposern och tvingar
mottagaren. Läget gäller per chatt; en ny chatt börjar i Auto. Regeln bor i
[`composer-route.ts`](../../src/lib/builder/composer-route.ts), och en etikett
under komposern («Fråga – ändrar inget», «Till Alina – kan ändra sajten»,
«Ändring – skapar en ny version») visar samma beslut innan du skickar. Den
lovar «ändrar inget» bara när agenten faktiskt inte får agera på texten.

Svarar agenten inte (kallstart eller omstart av gatewayn) görs tre snabba
försök. Därefter visar etiketten «Försök igen», som frågar agenten på nytt
utan omladdning; samma koll görs när fliken blir synlig igen.

När byggmotorn väntar på ett val kan du besvara det i samma chatt. Du kan också
ställa en ny fråga till Alina medan byggfrågan väntar. Om du till exempel
skriver ett företagsnamn som svar finns **Svara på byggfrågan** i Auto.

### Komposerns knappar

Under textrutan finns en rad: plus (**Lägg till underlag**), Markera element,
**Verktyg**, lägesväljaren och Skicka. Allt annat ligger bakom plus eller
Verktyg, så raden får plats på 390 px. På mobil är knapparna 44 px.
Ägare: [`ChatInterface.tsx`](../../src/components/builder/chat/ChatInterface.tsx).

| Knapp | Innehåll |
|---|---|
| Lägg till underlag | **Ladda upp filer**, **Från mediebiblioteket**, **Text eller PDF till bygget**, **Läs en webbsida** och **Figma-länk**. Webbsidan och Figma-fältet öppnas ovanför raden. Text eller PDF är avstängd i Fråga och medan ett bygge pågår, och menyn säger varför. Under ett streck: **Skapa media**, som öppnar video och bild på ett ställe under raden (samma panel som mediebibliotekets **Skapa media**, [`video-generation-panel.tsx`](../../src/components/media/video-generation-panel.tsx)). Video beställs där med priset visat och godkänt före beställningen, som förut, och kräver en startbild så länge `VIDEO_FROM_TEXT_ENABLED` är av. Bild säger att en egen bildgenerator inte finns än och hur bygget skaffar bilder. Utan media finns bara webbsidan och Figma. |
| Verktyg | **Plan**, **Förbättra texten**, **Block**, röst och modellnivå. I byggkuben har Verktyg-sidan modellnivån, så komposern visar den inte där. |

## Alinas bild och röst i samma samtal

Alinas scen (`SajtagentAvatar` → `AlinaStage`) läser upp hennes befintliga
svar med röst och bild. Den skapar ingen egen chatt eller modellförfrågan och
byter inte modellrouting: svaren kommer från samma sajtagent som i text. Text
och mikrofon använder samma input, och historiken ligger kvar i samma
tidslinje. Endast nya, färdiga svar läses upp; action-block, avbrutna, interna
och inlästa svar läses inte upp. «Endast text» och chattbyte tar bort scenen.

`/api/alina/config` är enda brytaren. Den svarar `enabled` när Alinas
talserver är konfigurerad (`ALINA_STUDIO_URL` + `ALINA_BRIDGE_TOKEN`) och
anroparen är admin, eller när den lokala studion körs i dev. Annars syns ingen
Alina-knapp, kubens Alina-sida säger att hon svarar i text, och chatten är ren
text. D-ID-avataren är borttagen.

| Builderns läge | Var Alina syns |
|---|---|
| Chatten dockad till vänster (`lg`, standard) | Knappen **Alina** överst i komposern, ovanför textrutan. Påslagen visar den scenen som en kompakt 16:9-remsa (9rem hög, kan förstoras till 16rem) mellan knappen och textrutan. |
| Byggkuben eller utfällda kort | Kubens översta pol, sidan **Alina** (id `avatar`). I kuben står komposern under scenen när Alina finns, så du skriver eller talar medan du ser henne; Chatt-sidan släpper den så länge. **Fäll ihop Alina** döljer scenen utan att stänga av den och visar det senaste svaret ovanför textrutan; **Fäll ut Alina** tar tillbaka henne. Utkastet följer med. Sidan rullar när komposern växer, och statusraden («Bygger …» eller en blockerande status, med **Visa bygglogg**) står ovanför komposern också här. Som kort ligger scenen överst i högra kolumnen och komposern på Chatt-kortet. Komposern visar ingen egen knapp, så två scener aldrig läser upp samma svar. |
| Hopfälld chatt (flytande inmatning) | Samma knapp och remsa följer komposern in i den flytande rutan, var den än dras. Kubknappen i rutan öppnar Alina-sidan. |
| Mobil | Fliken Chatt: knappen ovanför textrutan. Med byggvyer: fliken **Alina**. Fliken Förhandsvisning visar ingen scen. |
| `/demo`, `/demo/builder` | Ingen Alina, ingen scen och ingen koppling till sajtagenten. Demon har sin egen simulerade samtalsbild. |

## Byggkuben

Chattpanelen kan bytas mot byggkubens sex vyer. Från `lg` visas de i en
flyttbar panel över förhandsvisningen. På mobil fyller de chattytan med sex
flikar under **Byggvyer**, bredvid **Förhandsvisning**. **Vanlig chatt** går
tillbaka till den klassiska chatten. Kubknappen ovanför inmatningen öppnar
vyerna igen, och valet sparas per webbläsare. Utan chatt används den vanliga
inmatningen.

| Sida | Innehåll |
|---|---|
| Chatt | Inmatningen och det senaste svaret som ett kort ([`latest-reply.ts`](../../src/components/builder/cube/latest-reply.ts)); ett tryck på kortet visar Svar. Kortet visar samma text som tidslinjen visar kunden: byggmotorns svar utan resonemang, kod och tekniska detaljer, inget medan bygget strömmar, och aldrig byggutfallets rad med versions-id. Det du skickar vrider fram Svar. Ett svar som kommer medan du skriver märks «1 nytt» på kortet, och kuben vrids inte. |
| Svar | Tidslinjen, och under den en rad som ser ut som inmatningen: **Skriv ett nytt meddelande** vrider fram Chatt med markören i inmatningen. Nytt som kommer medan en annan sida står fram räknas på fliken, och en knapp («1 nytt i Svar») längst ned på den sidan leder hit. Räkningen gäller det som kommit till dig (`countIncomingConversationMessages`), inte det du själv skrev. |
| Bygglogg | F3-ytorna, senaste byggets läge och filer; arbetsloggen bara med full logg (se nedan). |
| Verktyg | Modellnivå, resonemang, AI-bilder och kommentar efter bygge. |
| Alina | Alinas scen som egen yta, med komposern under när hon finns och en knapp som fäller ihop scenen; knappen vid komposern visas då inte. |
| Sajtkarta | Versionens sidor som träd; ett klick visar sidan i förhandsvisningen. |

Kuben kan fällas ut till kort som dras, ändrar storlek och fälls ned till ett
fält. Komposern, tidslinjen och F3-ytorna är samma instanser i panelen och i
kuben: [`relocation.tsx`](../../src/components/builder/cube/relocation.tsx)
flyttar DOM-noden, så ett layoutbyte tappar varken utkast, bilagor eller
rulläge. Ytan ägs av
[`cube-surface.tsx`](../../src/app/builder/builder-shell-content/cube-surface.tsx).

**Samla till vänster** återställer kubens läge, storlek och kortplaceringar och
samlar alla sex vyer i kuben till vänster. Vald vy och pågående utkast finns
kvar. Valet gäller även efter omladdning. **Samla till kub** använder kubens
senast sparade plats. **Sidopanel** öppnar den vanliga chatten till vänster.

## Vad Alina ser

Allt skickas per tur till `/api/openclaw/chat`; servern verifierar att den som
frågar äger chatten innan något versionsbundet läggs till.

| Kontext | När | Ägare |
|---|---|---|
| Builderläge: chatt, aktiv version, previewadress, byggprofil, de åtta senaste meddelandena mellan användaren och byggmotorn (märkta så, utan builderns egna reparations- och F3-promptar), den första briefen när den fallit utanför fönstret, kodutdrag | Alltid i buildern | `context-helpers.ts` → `use-dev-context-effects.ts` → `server-context.ts` |
| **Filmanifest**: sidor, layout och komponenter som sidorna importerar först med typ och storlek, övriga sökvägar utan storlek; rubriken säger «visar X av N» | När en ägd chatt är öppen och hela koden inte skickas | `chat-context-policy.ts` (`navigate`), `resolve-file-context.ts` |
| Full kod | Automatiskt i stället för manifestet när en inloggad ägares aktiva version är liten: högst 40 filer och 60 000 tecken (H23). En tur som bara får kodutdraget från den öppna sidan (frågor med «förklara» eller «koden») får varken manifest eller hel kod. Annars på uttrycklig begäran («läs koden», «hela projektet») eller `OC_DEBUG`. Gäster får aldrig koden. | `server-context.ts` (`OPENCLAW_SMALL_SITE_FULL_CODE_*`), `chat-context-policy.ts` |
| Läsrundor (`[Filinnehåll]`) | Bara rundorna i den pågående frågan skickas i full längd; en registersökning (`[Registerträffar]`) i samma fråga börjar ingen ny. Äldre rundor ersätts i anropet med en kort rad om vad som lästes, och med hela koden i kontexten även den pågående. Över 40 meddelanden släpper klienten de rensade raderna först. Det sparade samtalet ändras inte. | `read-files.ts` (`compactOpenClawReadHistory`), `useOpenClawChat.ts`, chat-routen |
| Verifierings- och reparationsfynd (`[BUGGFYND]`) | Varje tur i en ägd chatt utom en hälsning, när den aktiva versionen har fynd. Utan granskningsavsikt följer en not med: fynden är underlag, till exempel för `request_repair`, inte ett uppdrag. | `review-context.ts`, `findings-context.ts`, chat-routen |
| Tidslinje, live review | Vid gransknings-/felintention, `OC_DEBUG` eller beviljad live review | `review-context.ts`, `live-review-access.ts` |
| Preview-VM:ens logg, bug-hunt-fynd, Sajtmaskins egen källkod | Bara `OC_DEBUG` (källkod kräver dessutom operatörstoken) | `preview-log-context.ts`, `repo-context.ts` |

## Vad Alina kan göra

### Läsa källor och granska utseendet

En uttrycklig webbsökning, en vald sidkälla eller en bild-/textbilaga använder
en lästur. Samma personakärna används i chatt, avatar och lästur. Lästuren
får upp till åtta tidigare meddelanden och byggkontext för den ägarverifierade
aktiva versionen. Avataren får ett kort, pratbart svar med källänkar separat.

Frågor som «Hur ser min sajt ut?» och «Granska designen på sajten» använder
befintliga dator- och mobilskärmbilder från versionskontrollen. Servern
kontrollerar ägarskap, version, filrevision och bildernas giltighetstid före
bildläsningen. Saknas aktuella bilder ska svaret säga vilket bildunderlag som
saknas. Läsningen använder ett modellanrop och kan lämna svar och källor.
Ändringsbegäranden fortsätter genom byggmotorn och dess handlingsmedgivande.
Den vanliga chatten får också den sparade granskningsdomen först när chatt,
version, filrevision och giltighetstid stämmer.

Ägarna är `read-task.ts`, `read-task-input.ts` och `persona.ts` under
`src/lib/openclaw/`. Gatewayns direkta verktygskonfiguration ägs av
`infra/openclaw/generate-config.mjs`.

Alina kan också välja webbsökning, sidläsning och domänkoll själv
(`search_web`, `read_source_page`, `check_domain`, ägarbeslut B1 och B5
2026-12-08). Kundens fraser ovan är kvar som genvägar. Uppslagen gäller bara
inloggade ägare i ägd chatt och körs av
[`agent-lookup`](../../src/app/api/engine/chats/[chatId]/agent-lookup/route.ts).
Text från webben märks som extern i
[`web-lookup.ts`](../../src/lib/openclaw/web-lookup.ts) och rensas ur samtalet
när kunden ställer nästa fråga.

### Ta fram block åt kunden

Kunden beskriver vad den vill ha, till exempel ”en graf med tre staplar i
blått, gult och vitt” eller ”Visa två menyblock för en kvällskrog”. Alina
söker då i registren med `search_components` och får de riktiga träffarna
(register-id, titel, kategori, installationssätt) tillbaka som en intern tur
`[Registerträffar]`. Därefter svarar hon med `propose_components`: exakta
kandidater med skäl, sida, plats och kundens detaljönskemål som `customization`.
Servern löser det till ett förslag med ett till fyra registerblock.
[Sökningen](../../src/lib/openclaw/component-search.ts) ·
[Förslagskatalogen](../../src/lib/openclaw/component-proposal-catalog.server.ts)

Instruktionen ([`component-proposal-prompt.ts`](../../src/lib/openclaw/component-proposal-prompt.ts))
listar de påslagna registren med vad var och ett innehåller. Listan byggs ur
`config/community-registries.json` för miljön, så ett register som läggs till
där lärs ut utan kodändring. Alina kan begränsa en sökning till vissa register
(`registries`). Ett namn som inte är påslaget söks inte, och träffturen säger
det.

shadcn listar också runt 650 andra register i en katalog
(`https://ui.shadcn.com/r/registries.json`). Med `search_registries` ser Alina
namn, beskrivning, antal poster och om registret är påslaget här. Servern läser
bara katalogens fasta adress och cachar den i sex timmar. Svaret innehåller
ingen kod och inga adresser. Ett register som inte är påslaget kan Alina bara
berätta om; hon erbjuder då ett eget bygge. Beskrivningarna är skrivna av
registrens ägare. Därför märks de som extern text, och ett svar efter turen
ärver inte kundens byggmedgivande.
[Katalogen](../../src/lib/shadcn/registry-directory.ts) ·
[Turen](../../src/lib/openclaw/registry-directory-search.ts)

I förslagsytan kan kunden:

| Kunden vill | Gör så | Vad händer |
|---|---|---|
| Modellera om blocket | Skriv i **Anpassa blocket** (Alinas utkast står förifyllt). | Texten följer med ordern för det block som väljs. |
| Bestämma platsen | Välj **Sida** och **Plats**, eller **Peka på sajten** och klicka i förhandsvisningen. | Rutan stängs medan kunden pekar och öppnas igen med platsen ifylld. Byter kunden sida följer läget med, men inte sektionsnamnet från den förra sidan. |
| Se något annat | Skriv under **Inte rätt?** och välj **Visa andra förslag**. | Alina får en ny fråga och söker igen. Utan Alina söker servern om i samma sektion. |
| Avvisa | **Inget av dem** eller stäng rutan. | Inget ändras. |
| Lägga in | **Lägg in det här** på ett kort. | Valet blir en byggorder och en ny version. |

Sajtmaskins egna block installeras exakt bara när platsen är **I stället för
den befintliga sektionen** och kunden inte har skrivit om anpassningen. En
exakt installation byter ut sidans motsvarande sektion på plats och tar inte
emot något sektionsnamn. Automatisk plats, överst, längst ner, efter en sektion
eller i stället för en namngiven sektion bygger därför blocket som förlaga,
också när platsen är Alinas orörda förslag. Kortets märkning visar vägen före
valet. Alinas orörda utkast till anpassning räknas inte som en ändring: den
exakta installationen fylls med kundens egen fråga.

Vald sida och plats är bindande hela vägen till den sparade versionen.
Ordertexten bär dem i klartext, och ordern sparas på kundraden som versionen
hör till. Motorn slår upp sidans fil i versionen som byggs om, fäster den i
modellens filkontext och skriver sida och läge som en entydig instruktion i
stället för registerpromptens standardrad om startsidans slut.
[Referensinstruktionen](../../src/lib/openclaw/registry-reference.server.ts)

Plusknappens Föreslå använder samma förslag och samma yta. Att
söka, visa, anpassa, peka eller avstå skapar noll versioner; bara ett val
skickar en byggorder.

I byggkuben är förslagsytan en egen sida som vrids fram över sidan som står
fram ([`cube-sheet.tsx`](../../src/components/builder/cube/cube-sheet.tsx)).
Sidorna under nås inte medan den visas. Escape, **Stäng** eller ett tryck på en
flik stänger den. **Visa större** öppnar samma innehåll som dialog, och
**Visa i kuben** tar tillbaka det; det kunden skrivit ligger kvar. I den
vanliga chatten, i kortläget och i förhandsvisningens Föreslå är ytan en
dialog som förut.

### Åtgärdsblocken

Agenten svarar med text och högst ett `<openclaw-action>`-block per svar.
Parsern i [`text-field-actions.ts`](../../src/lib/openclaw/text-field-actions.ts)
är enda vägen in; allt den inte känner igen blir ett synligt «kunde inte tolkas».

| Action | Vad händer | Körs direkt när |
|---|---|---|
| `read_files` | Klienten hämtar de begärda filerna (ägarverifierat) och skickar tillbaka dem som en intern `[Filinnehåll]`-tur; agenten svarar med koden framför sig. Högst 4 filer per runda, 3 rundor per fråga; hela turen ryms under chat-transportens tak per meddelande. Stora filer klipps på hela rader och huvudet säger «rad a–b av N» och var nästa runda börjar; agenten läser vidare med `{"path","startLine","endLine"}`. Begärda filer som inte rymdes står som «Ej lästa». | Alltid — läsning kräver ingen befogenhet. |
| `search_code` | Klienten söker i samma ägarverifierade filer som `read_files` (samma filer-API, version och filrevision) och skickar tillbaka högst 20 träffar som `sökväg:rad: utdrag` i en `[Filinnehåll]`-tur. Ren text utan skiftläge; `paths` kan begränsa till filer eller mappar. Delar rundtaket med `read_files`. | Alltid — sökning kräver ingen befogenhet. |
| `search_components` | Klienten söker i förslagskatalogen (ägarverifierat, utan modellanrop) och skickar tillbaka träffarna som en intern `[Registerträffar]`-tur. Högst 3 sökfraser per runda; rundorna delar taket på 3 per fråga med `read_files` och `search_code`. `registries` begränsar till upp till 6 påslagna register. | Alltid — sökning kräver ingen befogenhet. |
| `search_registries` | Servern söker i shadcn:s registerkatalog (fast adress, cache 6 h, utan modellanrop) och skickar tillbaka upp till 5 register per sökfras som en intern `[Registerkatalog]`-tur: namn, påslaget eller inte, antal poster och registrets egen beskrivning som extern text. Högst 2 sökfraser; delar rundtaket. | Alltid — läsning kräver ingen befogenhet. Ett svar efter turen blir ett kort i stället för en direkt åtgärd. |
| `view_component` | Servern läser källan för ett block ur förslagskatalogen och skickar tillbaka den som en intern `[Blockkälla]`-tur, så att Alina kan anpassa blocket. Ett licensierat register (registernyckel krävs, i dag shadcnblocks Pro) ger bara blockets uppbyggnad: källtexten lämnar inte servern. Delar rundtaket. [`component-source.ts`](../../src/lib/openclaw/component-source.ts) | Alltid — läsning kräver ingen befogenhet. |
| `search_web` | Servern gör en OpenAI-webbsökning med bara sökfrasen och skickar tillbaka en sammanfattning med källor som en intern `[Webbsökning]`-tur, märkt som extern text. Högst 2 webbsökningar eller sidläsningar per fråga, inom rundtaket på 3. | Alltid för inloggad ägare — betald läsning med tak per fråga och per timme. |
| `read_source_page` | Servern läser en publik sida (SSRF-skyddad) och skickar tillbaka texten som en intern `[Webbsida]`-tur, märkt som extern text. | Direkt när kunden själv skrivit exakt den adressen (samma värd och sökväg, ingen ny frågesträng) i samtalet eller adressen är projektets egen domän utan frågesträng. Annars visar ett kort **Läs sidan** och **Hoppa över**. |
| `check_domain` | Upp till 3 namn, valfri toppdomän, bara namn.toppdomän utan underdomän (ingen modellvald etikett når en främmande namnserver). Registrarens besked, annars RDAP via IANA:s bootstrap. Ledigt sägs bara med verifierat besked; `null` betyder okänt. Svaret kommer som en intern `[Domänkoll]`-tur. | Alltid för inloggad ägare — köp och koppling sker i byggaren. |
| `propose_components` | Kortet hämtar det serverlösta förslaget och öppnar förslagsytan. | Alltid — visning ändrar ingenting; bara kundens val blir en order. |
| `propose_video_generation` | Ett kort öppnar **Skapa media** med Alinas videoprompt, pris och val av startbild. Förslaget bär inget köpmandat. [`video-proposal.ts`](../../src/lib/openclaw/video-proposal.ts) | Aldrig — kunden beställer och godkänner priset i panelen. |
| `start_build` | Startar en byggtur genom builder-bryggan (samma `sendMessage` som Skicka-knappen). `references.capabilities` är Alinas val ur kapabilitetskatalogen, som hon ser i ägd chatt med Agerar direkt. Planeraren prövar dem mot katalogen och behandlar dem som begärda: kundens uttryckliga bortval vinner, F2-mute gäller och 3D och bokning kräver kundens egna ord (Alina föreslår dem annars). `references.components` är högst två registerblock som motorn läser på servern och bygger om som förlaga. | **Agerar direkt** är beviljad och turen bär handlingsmedgivande. |
| `request_repair` | Startar den befintliga autofix-vägen på aktiva versionen. Bara på den senaste versionen. | **Agerar direkt** är beviljad och turen bär handlingsmedgivande. |
| `apply_quick_edit` | Exakta filoperationer genom Fast Edit Lane till en minor-version, bundna till versionen modellen såg. | **Snabbändringar** är beviljad och turen bär handlingsmedgivande. |
| `fill_text_field` | Fyller komposern med en föreslagen prompt. Med `submit:true` under ett armerat follow-up-mandat skickas den också. | Aldrig utan mandat: ett kort att godkänna. |
| `start_bug_hunt` | Bekräftar ett mandat användaren själv armerat («gör 3 follow-ups och buggranska»). | **Agerar direkt** är beviljad. |

När en åtgärd inte körs direkt visas den som ett kort med en knapp — samma
åtgärd, ett klick.

### Handlingsmedgivande och uppdrag

En regel avgör om en åtgärd körs direkt, och servern skriver samma besked till
modellen som `[BYGGMEDGIVANDE]`, så agenten aldrig lovar något som bara blir
ett kort ([`agent-action-consent.ts`](../../src/lib/openclaw/agent-action-consent.ts)).

| Fråga | Svar |
|---|---|
| Vilka turer bär medgivande? | En uttrycklig ändringsorder kan ge Alina rätt att agera. Ett svar på ett agentförslag behöver kunna knytas till en konkret åtgärd på den valda versionen. Befogenheterna för chatten gäller fortfarande. |
| När kan jag prata fritt? | Läget Fråga ger en lästur. I Auto behandlas också frågor, läsning och oklara idéer i ett befintligt projekt som samtal. [Komposerns medgivanderegel](../../src/lib/builder/composer-route.ts) |
| Hur långt får agenten gå? | Ett **uppdrag** = ditt meddelande. Högst tre automatiska åtgärder per uppdrag, och högst en per besvarad tur. Nästa åtgärd blir ett kort som säger varför. |
| Får den fortsätta efter ett bygge? | Bara efter ett bygge den själv startade inom uppdraget: då säger `[Byggresultat]` att den får laga eller ta nästa uttalade steg. Efter ett bygge du själv beställde ger den bara ett besked. |
| Hur stoppar jag? | Skriv «stopp», tryck Stoppa eller headerns Avbryt, eller välj Fråga. Alla återkallar medgivandet: inget mer körs förrän du ber om något nytt. |
| Vad händer efter en omladdning? | Ingenting körs igen. Rader från historiken är kvitton utan knappar. |
| Kan ett gammalt förslag köra i efterhand? | Nej. Beslutet fattas en gång, när kortet först visas. Ett förslag som visades med befogenheten av förblir ett förslag även om du slår på den igen. |

Agenten har ingen egen skrivväg: varje ändring går genom builderns ordinarie
pipeline eller Fast Edit Lane (ägarbeslut 2026-08-14), med samma creditgrind,
versionsbindning och stale-base-skydd som när du gör den själv. Byggkommandon
går via
[`builder-bridge.ts`](../../src/lib/openclaw/builder-bridge.ts); DOM-ifyllning
är fallback utanför buildern.

## Befogenheter

`OC_EDIT` är env-grinden. Ovanpå den finns sköldknappen i komposern med tre
befogenheter: **Agerar direkt** (`armed_autonomy`: byggen, reparationer och
armerade follow-up-serier), **Snabbändringar** och **Granskar sajten live**.
En ny builderchatt utan persisterad grant får alla tre
(`OPENCLAW_BUILDER_DEFAULT_POWERS`), och befintliga chattar med grant får det
nya beteendet utan att göra något. Sköldknappen stänger av per chatt och ett
uttryckligt av-val respekteras: utan den ger agenten bara råd och förslag.
Läsning (`read_files`, `search_code`, manifest) är inte en befogenhet. Matrisen bor i
[`powers.ts`](../../src/lib/openclaw/powers.ts).

## Efter ett bygge

När en builder-tur når ett terminalt läge väcks agenten en gång med
`[Byggresultat]` och svarar kort. Efter en lyckad version ger hon ett konkret
beröm för något som blev bra och ställer en eller två korta frågor om det som
fortfarande ser svagt ut («Ska vi inte också rätta …?»), högst fyra meningar
och utan att göra något själv. Efter ett misslyckat eller stoppat bygge
beskriver hon utfallet och erbjuder ett nästa steg. Orden i beskedet undviker
dem som `chat-context-policy.ts` läser, så turen behåller sin vanliga routning
och kostnad. Styrs av
inställningen «Alina kommenterar efter varje bygge». Startade agenten
själv bygget inom ett uppdrag med steg kvar väcks den oavsett inställningen,
och får då agera direkt: laga ett misslyckat bygge eller ta nästa uttalade
steg ([`post-build-digest.ts`](../../src/lib/openclaw/post-build-digest.ts)).
Under ett armerat mandat äger continuation-slingan väckningen i stället
([`armed-continuation.ts`](../../src/lib/openclaw/debug/armed-continuation.ts)).

## Vad som syns i chatten

| Innehåll | Visas som |
|---|---|
| Din fråga och agentens svar | Vanliga rader med etiketten «Alina» / «Till Alina». |
| `[Automatisk fortsättning]`, `[Automatisk väckning]`, `[Byggresultat]`, `[Filinnehåll]`, `[Registerträffar]`, `[Registerkatalog]` | En kort statusrad — aldrig en användarbubbla. |
| Byggen, reparationer och småändringar | En kvittens när de kört direkt («Direktbygg», «Reparation», «Snabbändring»), annars ett kort med en knapp. |
| Byggmotorns svar, kontroller och filer | Byggkortet som förut; detaljer under «Visa detaljer». |
| Builderns körordrar: reparationsprompten, integrationsbyggets start och Alinas byggorder | En rad som säger vad som kördes. Ordertexten finns bara i den fulla loggen. Byggunderlag från kundens egna svar och audit går fortfarande att visa för alla. |

**Full logg.** Modellens resonemang, arbetsloggen, råtexten och körordrarnas
text visas bara för admin, och bara när admin har slagit på full logg med
fem snabba tryck på byggkubens flik **Bygglogg**, eller på **Visa detaljer**
i ett byggkort i den vanliga chatten. Samma gest stänger av. Valet sparas per
webbläsare. För alla andra gör gesten ingenting, och servern skickar samma
data som förut. Ägare:
[`full-build-log.ts`](../../src/lib/builder/full-build-log.ts).

Agentens samtal persisteras i `agent_messages` per chatt
([`agent-history.ts`](../../src/lib/openclaw/agent-history.ts)); byggmotorns
`engine_messages` förblir dess LLM-historik. Rader från historiken kan aldrig
köra kommandon igen efter en omladdning.

## Utanför buildern

På landnings- och kampanjytor är Alina fortfarande den flytande bubblan
(`OpenClawChat`) med text, och med Alinas scen när `/api/alina/config` svarar `enabled`. Där finns ingen builderchatt, inga
filer och inga byggkommandon — bara samtal.

## Inte nu

Creditmodell per agentuppdrag (chat-routen debiteras inte), sajtägarens agent
efter publicering och projektminne är följduppdrag.
