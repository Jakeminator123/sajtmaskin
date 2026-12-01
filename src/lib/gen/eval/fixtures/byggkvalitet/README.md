# Föreprov för byggkvalitet och kundorder

`data.json` låser beställningar, körvillkor och historiska utfall för fem fall. `previewSha` är integrationsbasen före stoppregeln. Varje historisk körning anger den Preview-revision som faktiskt användes när den är känd. Bilder och sparade utfall hör till versionsraden för den körningen.

`versions/<versions-id>.json` innehåller sajtens källfiler för Tenn v1–v4, Linje och Lyktrutan v1–v3 och Runa v1. Vid uttag från Preview DEV stämdes hela originalets MD5 av mot `fileRevision`. Projektets `env.example` utelämnades. `replayFilesSha256` identifierar exakt de återstående filerna. Kör `npm run eval` från projektroten för att spela upp de sex följdorderna genom motorns kontextberedning mot respektive version. Evalen kontrollerar källfilernas SHA-256, använder orderns ordalydelse och rapporterar scaffold, variant, valda filer och promptstorlek. Följdorderspåret använder de lokala källfilerna. Det separata scaffoldprovet kan göra debiterbara embeddinganrop när en nyckel är konfigurerad. De historiska besökarutfallen i tabellen kommer från de sparade körningarna.

| Fall | Jämför i samma körning | Kontrollera |
| --- | --- | --- |
| Tenn & Ton | Omprovets v2 → v3 enligt fildiffen samt v3 → v4 i bilder vid 1280 × 900 och 375 × 667 | Huvudrubrik, synlig kontakt, panelväxling och typsnitt på ordmärke, tjänsterubrik och pris. V3 löste ordern. Samma order fick en extra v4 som bytte typsnittet i de tre elementen till Inter på dator. |
| Linje & Eker | Omprovets v1 → v3 på startsidan samt v3 på Besök | Pris och öppettid på båda rutterna. Huvudfotot på startsidan efter faktaändringen. FAQ med klick och tangentbord på Besök. Första snabbändringen avvisades. Samma åtgärd sparades vid kundens omförsök. |
| Ateljé Lyktrutan | De två separata körningarnas slutversioner | Filter ger 3, 2 och 1 tjänst. Huvudlänken har fokusmarkering, leder till prislistan och ger stilla reflex vid reducerad rörelse. Kontrollera manifestet separat. |
| Runa Signal | Det historiska initbyggets datorbild | Veckovyn gick att öppna. Huvudfotot visade publik vid en konsert. En versionsbunden historisk mobilbild saknas. |
| Gnalten | Rekonstruktion inför framtida orsaksprov | Den ursprungliga texten och de renderade vyerna saknas i det tillgängliga underlaget. Originalets kända krav var piano, flygande 3D-objekt och konstnärlig frihet. |

`orders[].baseVersion` avser omprovets utgångsversion när flera körningar finns. Varje utfall anger vilken bas som faktiskt fanns vid den körningen. Tenns ursprungliga F1 avvisades, så F2 utgick då från v1. Beställningen bevarar den ursprungliga formuleringen om att den föregående ändringen inte sparades. Linjes FAQ skickades tidigt i båda körningarna för att fånga verifieringslåset.

Mät sparning, besökarfunktion, skyddad design, byggantal och tid var för sig. `builds` räknar fulla motorbyggen per kundorder. En snabbändring kan ge en sparad version med `builds: 0`. `elapsed.measure` anger vad sekunderna avser. Skilj renderad, sparad och godkänd version från tid i kodmodellen. `null` står för okänd eller ej tillämplig uppgift.

De tre omprovens 39 prissatta modellanrop i Preview DEV kostade sammanlagt 2,003256 USD enligt `llm_usage.cost_microusd`. Tenn stod för 0,924890 USD, Linje för 0,409724 USD och Lyktrutan för 0,668642 USD. Tenns extrabygge v4 kostade 0,211046 USD. Underlaget omfattar anrop knutna till provens chattar eller versioner. Förbrukning i gateway och infrastruktur saknar motsvarande spårning.

## Återspelning på integrationsbasen 597760aa9

De sex följdorderna behöll basversionens scaffold och variant i kontextberedningen. Fem fick hela målfilens kod. Linjes FAQ-order fick filnamnet `app/besok/page.tsx` i inventeringen. Evalen visar den skillnaden i kolumnen `Target source`. För den historiska sparningen av FAQ:n använde Sajtagenten sitt separata snabbändringsflöde.

SajtagentProviderns prov återger den ursprungliga panelordern, kundturen, åtgärds-ID:t och kvittot för v2 → v3. På integrationsbasen skickade providern fortfarande `buildConsent: true` till agentchatten efter v3:s godkännande. Gränsen mellan medgivandet och den observerade extra v4 framgår av körhistoriken ovan. [Providerns prov](../../../../../../src/components/builder/chat/sajtagent/SajtagentProvider.test.tsx)

Sparade sajtkomponenter renderades lokalt med React 19.2.4, Tailwind 4.1.18 och adaptrar för Nexts bild-, länk- och fontkomponenter. Edge provade 1280 × 900 och 375 × 667 med lokalt laddade typsnitt.

För att öppna Tenn v3, kör följande från projektroten. För andra versioner finns motsvarande ID i `data.json`. Kommandot skriver de sparade filerna till en ny temporär mapp och visar sökvägen. Kör sedan `npm install` och `npm run dev` i mappen. Öppna rutten vid båda skärmbredderna och invänta `document.fonts.ready` före typsnittskontrollen.

```sh
node --input-type=module -e "
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const fixture = path.join('src/lib/gen/eval/fixtures/byggkvalitet/versions', process.argv[1] + '.json');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sajtmaskin-'));
for (const file of JSON.parse(fs.readFileSync(fixture, 'utf8'))) {
  const target = path.resolve(directory, file.path);
  if (!target.startsWith(directory + path.sep)) throw Error(file.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, file.content);
}
console.log(directory);
" 76a59352-5cbe-4766-824e-c56e4f045a24
```

| Versioner | Besökarprov |
| --- | --- |
| Tenn v2, v3 och v4 | V3 och v4 växlade synlig status och SVG-kurva med mus, tangentbord och emulerad touch. I v2 och v3 ritade Fraunces ordmärket, ”Tjänster” och ”399 kr” på båda bredderna. V4 ritade alla tre med Inter på dator. Mobilbilderna för v3 och v4 var pixelidentiska. |
| Linje v1 och v3 | Pris och öppettid stämde på båda rutterna i båda bredderna. V3:s FAQ kunde öppnas med mus, Enter och mellanslag. Startsidan behöll fotots URL. |
| Lyktrutan v3 | Mus och tangentbord gav 3 → 2 → 1 → 3 synliga tjänster på båda bredderna. |
| Runa v1 | Länken nådde den sparade veckovyn i båda bredderna. Den historiska datorbilden visar fotomotivet. Det lokala provet mätte bildreferens och alt-text. |

Bildfilerna ligger under `images/`. Kontrollsummor, pixelmått, rutt, ursprung och version finns i varje bildpost. En skärmbild dokumenterar utseendet. Interaktionsresultaten kommer från respektive körlogg. För Tenns v3–v4 är de båda mobilfilerna identiska byte för byte. Runa-bildens filmått överstiger den observerade 1280 px-vyn.

Historiska källor för Tenn, Linje och Lyktrutan är de namngivna filerna i den lokala leveransen `jamforelse`. Ändringarna före integrationsbasen kom via [#1872](https://github.com/Jakeminator123/sajtmaskin/pull/1872) och [#1873](https://github.com/Jakeminator123/sajtmaskin/pull/1873). Runas order och historiska resultat finns i projektets [provprotokoll](../../../../../../docs/plans/active/2026-11-30-initgenerering/prov/provprotokoll.md) och [resultat](../../../../../../docs/plans/active/2026-11-30-initgenerering/prov/resultat.md).
