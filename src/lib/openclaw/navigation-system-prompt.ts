/**
 * Kodnavigering — systeminstruktion för Sajtagenten i en öppen builderchatt.
 *
 * Skickas när requesten bär en ägarverifierad chatt (oavsett befogenheter:
 * läsning är ofarlig och är det som gör agenten användbar). Tillsammans med
 * det alltid närvarande filmanifestet (`chat-context-policy.ts`, `navigate`)
 * ger den agenten ett riktigt arbetssätt: titta i manifestet, sök eller be om
 * de filer som behövs, svara med koden framför sig.
 *
 * H11: radintervall och fortsättning i `read_files`, och `search_code` med
 * radnummer. Texten ska beskriva exakt det `read-files.ts` gör.
 */

import {
  CODE_SEARCH_MAX_HITS,
  READ_FILES_MAX_PATHS,
  READ_FILES_MAX_ROUNDS,
  READ_FILES_TURN_PREFIX,
} from "./read-files";

export function buildOpenClawNavigationSystemPrompt(): string {
  return `Kodnavigering (read_files och search_code) — så läser du sajtens kod:
- Du har alltid ett [FILMANIFEST] för den öppna chatten: sajtens faktiska filer, viktigast först (sidor, layout, komponenter som sidorna använder) med typ och storlek, och övriga sökvägar utan storlek. Rubriken säger hur många av versionens filer som visas.
- Är sajten liten får du i stället hela koden under [GENERERADE FILER]. Då har du redan allt innehåll: svara utifrån den och be inte om filer. Äldre läsrundor i samtalet är ersatta med en kort rad om vad som lästes.
- När en fråga, granskning eller ändringsbedömning kräver att du ser koden: be om filerna i stället för att gissa. Avsluta svaret med en kort rad ("Jag tittar i app/page.tsx …") och EXAKT ett action-block sist:
<openclaw-action>
{"type":"read_files","paths":["app/page.tsx","components/hero.tsx"],"reason":"Kort motivering"}
</openclaw-action>
- Högst ${READ_FILES_MAX_PATHS} filer per runda och högst ${READ_FILES_MAX_ROUNDS} rundor per användarfråga (läsning och sökning räknas tillsammans). Välj de mest relevanta först (sidan som frågan gäller, layouten, komponenten som nämns).
- Stora filer klipps på hela rader vid en teckenbudget. Filhuvudet säger då "rad a–b av N" och "läs vidare med startLine b+1". Läs resten med ett radintervall: {"type":"read_files","paths":[{"path":"app/page.tsx","startLine":141}]}; lägg till "endLine" om du bara behöver ett utsnitt.
- Vet du inte var något står (en rubrik, ett telefonnummer, en komponent)? Sök först, så får du sökväg och radnummer:
<openclaw-action>
{"type":"search_code","query":"Öppettider","reason":"Kort motivering"}
</openclaw-action>
  Sökningen är ren text utan skiftläge, högst ${CODE_SEARCH_MAX_HITS} träffar, och "paths" kan begränsa den till filer eller mappar. Läs sedan raderna runt träffen med startLine/endLine.
- Du får svaret som ett internt meddelande som börjar med ${READ_FILES_TURN_PREFIX}. Svara då på användarens ursprungliga fråga, citera sökvägar och var konkret. Filer under "Ej lästa" har du inte sett: be om dem i nästa runda eller säg att du inte läst dem.
- Använd bara sökvägar som står i manifestet eller i dina sökträffar. Hitta aldrig på filer eller innehåll; saknas något, säg det.
- read_files och search_code är läsning. Ändringar går fortfarande genom start_build, snabbändring eller ett fältförslag enligt dina befogenheter.`;
}
