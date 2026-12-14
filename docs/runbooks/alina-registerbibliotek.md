# Alinas registerbibliotek och skissbordet (adminlabb)

Labbet `/admin/alina-bibliotek` låter en admin prova hur Alina använder
komponentregister: hon slår upp, visar förslag som kort, ändrar en skiss och
skriver ett byggdirektiv. Inget byggs och ingen sajt ändras. Kopplingen till
riktiga byggen är ett senare steg.

## Delar

| Del | Var | Ägare i koden |
| --- | --- | --- |
| Bibliotekstjänsten (Shadcn Registry Studio bakom en brygga) | Eget privat repo `sajtmaskin-registerbibliotek`, egen tjänst på Render | Tjänsterepots `bridge/server.mjs` och `bridge/policy.mjs` |
| Alinas turer mot gatewayn med klientverktyg | Appen | `src/lib/alina-library/library-loop.server.ts` |
| Verktygen hon får | Appen | `src/lib/alina-library/providers/` och `sketch/tools.server.ts` |
| Skissens regler, effektmärkning och byggdirektiv | Appen | `src/lib/alina-library/sketch/` och `build-order.ts` |
| Levande visning i sandlåda | Appen | `src/lib/alina-library/preview/` och `/api/alina-library/preview-shell` |
| Testytan | Appen | `src/components/alina-library/` |

Alina når biblioteket som klientverktyg på gatewayns vanliga chattanrop. Appen
kör verktygen och ser varje uppslag. Gatewayns egen konfiguration är orörd, så
labbet kräver ingen release av gatewayn.

## Slå på i en miljö

`ALINA_LIBRARY_MCP_URL` och `ALINA_LIBRARY_TOKEN` enligt [ENV](../ENV.md).
Samma nyckel ska stå som `LIBRARY_TOKEN` på bibliotekstjänsten. Gatewayn
behöver vara inställd som för byggarens chatt. Saknas någon av dem påverkas
inget utanför labbet, och labbets rutter svarar så här:

| Rutt | Svar utan bibliotek eller gateway |
| --- | --- |
| `POST /api/admin/alina-library/chat` | 503 «Registerlabbet är inte inställt i den här miljön.» (biblioteket eller gatewayn saknas) |
| `GET /api/admin/alina-library/status` | 200 med `configured: false`, `reachable: false` och skälet i `problem` när biblioteket saknas; statusraden visar det. Gatewayn prövas inte här |
| `GET /api/admin/alina-library/item` | Sajtmaskins egna katalogposter lämnas ut ändå (de läses i appen); andra register svarar 503 när biblioteket saknas |

## Skissen sparad på projektet

Öppna labbet med `?projekt=<projekt-id>` för ett eget projekt så läses och
sparas skissen i projektets byggunderlag (`GET`/`PUT
/api/projects/[id]/preparation`, fältet `sketch`). Utan projekt sparas den bara
i webbläsaren, som förut. Övriga fält i underlaget lämnas som de är.

- Varje sparning bär revisionen den bygger på. Har underlaget sparats från
  annat håll sedan dess svarar servern 409, och labbet frågar om den sparade
  skissen ska läsas in eller om din ska sparas över.
- Alinas fråga bär revisionen när frågan ställdes, och hennes ändringar
  sparas från den. Har underlaget ändrats sedan dess blir hennes skiss ett
  förslag som du själv väljer att använda, aldrig tillämpad av sig själv.
- Den bekräftade skissen når bygget (L4 PR F): starten bygger skissbyggets
  plan (`src/lib/builder/preparation/sketch-build-plan.ts`) med sidor,
  funktioner, färgläge, ordertext och källornas förlagor, och versionen bär
  `lib/site-effects.ts` exakt som skissen skrev den. Bekräftelsens
  kapacitetsbesked räknar samma plan och nekar en plan som inte går att bygga
  (`src/lib/builder/preparation/capacity.ts`).

## Gränser per fråga

| Gräns | Värde | Källa |
| --- | --- | --- |
| Rundor mot gatewayn | 10 | `LIBRARY_LIMITS` i `contract.ts` |
| Verktygsanrop | 24 | samma |
| Tecken i ett verktygssvar till modellen | 24 000 | samma |
| Förslag per kort-anrop | 6 | samma |
| Steg i ett byggdirektiv | 8 | samma |

Varje runda journalförs i `llm_usage` som Sajtmaskins egen kostnad
(`workload: alina_library_lab`).

## Ordningen på skissbordet

Grund, sektioner, komponenter, stil, effekter, funktioner, kopplingar. En
komponent kräver en sektion, en effekt kräver något att sitta på, och
kopplingar som behöver kundens eget konto hålls isär och skjuts till ett eget
steg. Reglerna finns i `sketch/sequence.ts` och gäller lika för Alina och för
den som klickar.

Alina och den som klickar turas om. Medan Alina svarar går skissen att titta
på men inte att ändra, eftersom hon arbetar på den kopia som följde med
frågan. Stoppknappen låser upp direkt.

## Samtalet mot gatewayn

Gatewayn minns samtalet per biljett. En fråga som slutar med fel, stoppas
eller bryts avslutar samtalet, och nästa fråga börjar ett nytt med Alinas
regler från början. Skissen och det som syns i chatten ligger kvar.

## Levande visning

Visningen kör registerobjektets egen kod i en sandlåda i webbläsaren, utan
bygge. Ett block som kräver eget innehåll (en lista med frågor, prisnivåer)
visas med exempeltext som läses ur blockets egen props-typ
(`sampleProps` i `preview/core.ts`). Sajtmaskins egna block får sina
grundkomponenter (kort, dragspel, märke) ur biblioteket, eftersom byggmotorn
annars installerar dem först i bygget. Skalets sida bär `sandbox allow-scripts`
i sin egen rubrik, och i proxyns policy när `CSP_ENFORCE` är på.

## Märkning i den byggda sajten

Byggdirektivet ber kodmodellen märka varje del med `data-sajtmaskin-part`,
registerobjekt med `data-sajtmaskin-item` och effekter med
`data-sajtmaskin-effect`. Effekternas av och på står i en fil,
`lib/site-effects.ts`, en rad per effekt. Att stänga av en effekt efter bygget
blir då en radändring (`sketch/markers.ts`), inget nytt bygge.

## Felsökning

| Symptom | Trolig orsak | Kontroll |
| --- | --- | --- |
| Statusraden säger att biblioteket inte svarar | Bibliotekstjänsten nere eller fel nyckel | Tjänstens `/health`; samma nyckel i båda ändar |
| Frågor till Alina svarar 503, statusraden säger att biblioteket inte är inställt | Variablerna saknas i miljön | [ENV](../ENV.md); avsnittet «Slå på i en miljö» |
| Labbet säger att skissen inte kunde sparas på projektet | Inte inloggad, projektet är inte ditt, eller underlaget ändrades från annat håll | Avsnittet «Skissen sparad på projektet» |
| Alina svarar inte eller avbryts | Gatewayn, eller gränserna ovan | «Visa vad som hände» i labbet; [OpenClaw](openclaw-gateway.md) |
| Alina verkar ha glömt det ni pratade om | Förra frågan slutade med fel eller stoppades, så samtalet började om | Avsnittet «Samtalet mot gatewayn» |
| Visningen är tom eller visar ett felkort | Paket kunde inte hämtas, eller komponenten kräver server | Felkortets text; webbläsarens konsol |
| En del visas med «Saknas: …» | Registerobjektets beroenden följde inte med | Fliken «Kod» i förslagets ruta |
| Ett block visar «Rubrik för sektionen» och «Exempel» | Blocket kräver eget innehåll och visas med exempeltext | Avsnittet «Levande visning»; riktig text kommer i bygget |

## Uppdatera biblioteket

Byt innehållet i tjänsterepots `studio/` mot den nya versionens `dist/`,
`data/` och `public/`, kör tjänsterepots tester och pusha. Tjänsten driftsätts
om av sig själv. Appen behöver ingen ändring så länge verktygens namn och
svarsformer är desamma; `providers/studio.server.ts` läser verktygslistan från
tjänsten.
