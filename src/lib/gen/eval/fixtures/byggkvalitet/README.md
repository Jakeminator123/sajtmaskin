# Föreprov för byggkvalitet och kundorder

`data.json` låser beställningar, körvillkor och historiska utfall för fem fall. `previewSha` är integrationsbasen före stoppregeln. Varje historisk körning anger den Preview-revision som faktiskt användes när den är känd. Bilder och sparade utfall hör till versionsraden för den körningen.

`versions/<versions-id>.json` innehåller sajtens källfiler för Tenn v1–v4, Linje och Lyktrutan v1–v3 och Runa v1. Vid uttag från Preview DEV stämdes hela originalets MD5 av mot `fileRevision`. Projektets `env.example` utelämnades. `replayFilesSha256` identifierar exakt de återstående filerna. Kör `npm run eval` från projektroten för att spela upp de sex följdorderna genom motorns kontextberedning mot respektive version. Evalen kontrollerar källfilernas SHA-256, använder orderns ordalydelse och rapporterar scaffold, variant, valda filer och promptstorlek. Detta steg är avgiftsfritt. De historiska besökarutfallen i tabellen kommer från de sparade körningarna.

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

Bildfilerna ligger under `images/`. Kontrollsummor, pixelmått, rutt, ursprung och version finns i varje bildpost. En skärmbild dokumenterar utseendet. Interaktionsresultaten kommer från respektive körlogg. För Tenns v3–v4 är de båda mobilfilerna identiska byte för byte. Runa-bildens filmått överstiger den observerade 1280 px-vyn.

Historiska källor för Tenn, Linje och Lyktrutan är de namngivna filerna i den lokala leveransen `jamforelse`. Ändringarna före integrationsbasen kom via [#1872](https://github.com/Jakeminator123/sajtmaskin/pull/1872) och [#1873](https://github.com/Jakeminator123/sajtmaskin/pull/1873). Runas order och historiska resultat finns i projektets [provprotokoll](../../../../../../docs/plans/active/2026-11-30-initgenerering/prov/provprotokoll.md) och [resultat](../../../../../../docs/plans/active/2026-11-30-initgenerering/prov/resultat.md).
