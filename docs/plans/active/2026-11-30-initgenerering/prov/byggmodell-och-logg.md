# Vad byggmodellen får vid init

Granskningen utgår från den revision som preview.sajtmaskin.se serverade vid studiestarten den 29 november 2026. Vercel rapporterade READY för deployment `dpl_6UiSxCVhc1oes2xsboS3Us8GAge1`. Modelluppgifterna nedan är applikationens konfiguration i revision `da96ce20e41e15dc447ec739f75aa985e792e170`. För en enskild körning är modell-id:t i körkvittot utslagsgivande.

## Från beställning till kod

```text
Beställning / manuella byggval
  -> eventuell Deep Brief och tidiga stilförslag
  -> orkestrering: scaffold, rutter, variant, inspirationsmall, dossiers
  -> textbudget + val av bilder -> systemtext och innehåll till modellen
  -> generatorns kod -> efterbearbetning -> sparad version -> preview

Valfri ingång: OpenClaw kan efter godkännande lämna en byggorder.
```

Deep Brief kan formulera ett designunderlag. Scaffoldens automatik använder bland annat nyckelord och embeddings. Varianten får en egen väljare; inspirationsmallen rangordnas bland variantens registrerade kandidater med prompten och briefen som signaler. Den valda byggprofilens generatormodell tar sedan de fil- och layoutbeslut som fortfarande är öppna. OpenClaw kan hjälpa användaren fram till en byggorder. Kodgenereringen har en separat ägare. [Orkestrering](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/orchestrate/resolve-base.ts) · [Modellprofil](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/config/ai_models/manifest.json) · [Agentens byggåtgärder](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/openclaw/text-field-actions.start-build.test.ts)

| Profil i byggaren | Standard för kod och plan | Resonemang |
|---|---|---|
| Låg | GPT-6.2 Sol | high |
| Mellan (förvald) | GPT-6.2 Sol | xhigh |
| Hög | GPT-6.2 Astra | xhigh |
| Extra hög | GPT-6.2 Astra | max |

Deep Brief på OpenAI-profilerna använder i normalfallet Sol high. Serverns modellinställningar och enskilda anropsvägar kan påverka routningen. Reparation och visuell verifiering kan använda andra roller. [Byggprofiler](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/config/ai_models/10-own-engine.md) · [Deep Brief](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/config/ai_models/20-briefing.md)

## Budget, uppskattning och uppmätt förbrukning

| Mått i nuvarande kod | Light | Normal | Heavy |
|---|---:|---:|---:|
| Grundbudget för dynamiskt systemunderlag, uppskattade tokens | 22 000 | 60 000 | 80 000 |
| Med Sol/Astra och känt modell-id, efter skalning ×3 | 66 000 | 180 000 | 240 000 |

Systemmeddelandet består av den statiska kärnan och det dynamiska underlaget. Appen räknar med 922 000 tokens infönster för dessa modeller och normalt högst 128 000 utdatatokens i huvudgenereringen. Dynamisk budget skalar med infönster/200 000 inom intervallet 0,6–3. Utan angiven BuildSpec finns ett återfall på 30 000 dynamiska tokens. Prioritet avgör vilka textblock som får plats; ett obligatoriskt block kan kortas och ett valfritt block kan falla bort. Palettens 16 respektive 12 är antal önskemål i två olika textbyggare. [Budgetberäkning](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/build-spec/token-budgets.ts) · [Infönster](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/models/context-window.ts) · [Blockprioritet](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/system-prompt/budget.ts) · [Textuppskattning](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/tokens.ts)

### Historiskt stickprov

I DEV-databasen som utveckling och Vercel Preview delar hittades 16 distinkta första sparade designversioner med init-telemetri, mellan 1 november kl. 00.00 UTC och 29 november kl. 22.55 UTC. Uteblivna versioner faller utanför urvalet. För varje version mättes den sparade init-systemtexten med dess kända skiljerad mellan statisk och dynamisk del. Samtliga 16 hade skiljeraden. Statistiken innehåller enbart antal, modellnamn och registrerade mall-id:n.

| Mätning | Antal | Min | Median | Max |
|---|---:|---:|---:|---:|
| Hela systemmeddelandet, tecken | 16 | 59 650 | 69 122,5 | 99 310 |
| Statisk kärna, tecken | 16 | 22 543 | 23 700,5 | 25 171 |
| Dynamisk kontext, tecken | 16 | 34 757 | 45 842,5 | 74 417 |
| Rapporterade indatatokens för modellanropet | 15 | 15 762 | 17 907 | 26 778 |
| Rapporterade utdatatokens | 15 | 6 129 | 15 876 | 29 422 |

Tio använde GPT-6.1 Sol, fem GPT-6.2 Sol och en GPT-6.2 Astra. Åtta hade normal och åtta heavy kontext. Tokenkolumnerna är versionens rapporterade modellförbrukning; de isolerar inte systemrollen. Förbrukningsraderna kan därför inte användas som ett direkt mått på dynamiska budgetens fyllnadsgrad. De tidigare byggena kan ha körts på andra revisioner och med andra modellprofiler än den aktuella previewn. [Mätvärden i JSON](./historisk-logg.json) · [Sparandet av systemtexten](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/api/engine/chats/create-chat-stream-post.ts)

## Varför just dessa filer?

Ett enda av de registrerade addendumen innehöll filen `components/numbers-that-speak.tsx`. Det hör till **Brillance SaaS Landing Page** (`zdiN8dHwaaT`), som i den granskade konfigurationen refereras av `landing-page/bold-startup`. Stillbilden och addendumets uppslag använder samma mall-id. Addendumets arkiv-SHA kontrolleras separat. Extraktorn prioriterar en huvudsida, en lokalt importerad komponent och ett globalt stilblad. Rotlayouten är en reserv. [Mallregister](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/templates/templates.json) · [Variant](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/config/scaffold-variants/landing-page/bold-startup.json) · [Extraktor](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/scaffold-variants/template-structural-extractor.ts)

| Källfil i just detta addendum | Roll | Tecken i utdraget |
|---|---|---:|
| `app/page.tsx` | Huvudsida | 4 200 |
| `components/numbers-that-speak.tsx` | Direktimporterad komponent | 2 700 |
| `app/globals.css` | Global stil | 1 900 |

De totalt 8 800 tecknen är en läsbar referens till mallens källprojekt. Modellen kan använda kompositionen när den skriver en ny kundsajt. Just denna komponent har Figma-standardmått på **482 × 300 px**. Om koden kopieras oförändrad till en 390 px bred mobilvy kan en för bred sektion uppstå. För att konstatera ett faktiskt fel behövs den genererade sidans DOM, bredd och visuella utfall. En separat konflikt uppstår om kunden ber om en sajt utan kundsiffror och mallen inspirerar modellen till en statistiksektion. [Addendumet](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/config/variant-template-addenda.json)

I de 16 historiska kvittona förekom **Brillance 0 gånger**. Den vanligaste var **Interior Design Landing**, vid 8 av 16 byggen. Ett återkommande kort i canvasen visar alltså vilken kandidat som granskas där. Hur vanligt det är att just den når användarbyggen behöver mätas på kvitton.

## Bild, utdrag och scaffold

- Vanlig init kan skicka en mallstillbild som bilddel och upp till tre frontendutdrag i systemtexten. Tillgängliga bildplatser är fyra; användarens bilder prioriteras. Det verkliga urvalet redovisar `stillImageSent`, `inspirationBlockKept` och `addendumTextSent` var för sig. Själva modellen behöver inte öppna ett ZIP eller leta i GitHub. I det historiska urvalet hade 16 av 16 ett mallkvitto med både bild och utdrag markerade som skickade. Kvittot mäter sammansättningen av anropet. Hur modellen använde varje del bedöms först på den byggda versionen. [Bildurval](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/request-metadata.ts) · [Källkvittot](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/orchestrate/source-receipt.ts)
- I normal init ger Auto oftast `inspirational`. En uttryckligen vald innehållsrik scaffold som Portfolio eller Dashboard ger normalt `structural`. Tunga underlag och uppföljningar på scaffoldvägen ger `structural`. Verifieringens `strict` är en separat inställning. Exakt bedömning kräver motorval eller motsvarande unika instruktion i systemtexten för samma version. [Lägesval](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/scaffolds/serialize.ts)
- För en vanlig ny webbplats ger *Scaffold av* den tunna tekniska basen `projekt-bas-app`, och inspirationsgrenen hoppas över. En helimport arbetar från mallens eller repots egna filer med `resolvedScaffold = null` på den importerade vägen. Vid en uppföljning kan den tidigare etablerade scaffolden behöva bevaras. [Scaffold och import](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/orchestrate/resolve-base.ts) · [Inspirationens villkor](https://github.com/Jakeminator123/sajtmaskin/blob/da96ce20e41e15dc447ec739f75aa985e792e170/src/lib/gen/orchestrate/finalize-prompts.ts)
