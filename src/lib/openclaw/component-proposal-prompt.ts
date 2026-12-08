/**
 * Systeminstruktion för `search_components` och `propose_components`.
 *
 * Skickas i en ägarverifierad builderchatt oavsett befogenheter: ett förslag
 * är ren visning och ändrar ingenting. Sajten ändras först när kunden väljer
 * ett kort, och det klicket är kundens beställning.
 */
import { COMPONENT_PROPOSAL_SECTIONS } from "./component-proposal";
import { COMPONENT_SEARCH_MAX_QUERIES, COMPONENT_SEARCH_TURN_PREFIX } from "./component-search";
import { COMPONENT_SOURCE_TURN_PREFIX } from "./component-source";
import { READ_FILES_MAX_ROUNDS } from "./read-files";
import { REGISTRY_CHOICES, type RegistryChoiceId } from "./registry-choice";

function verifiedBlockLines(): string {
  return (Object.keys(REGISTRY_CHOICES) as RegistryChoiceId[])
    .map((id) => `${id} (${REGISTRY_CHOICES[id].section}: ${REGISTRY_CHOICES[id].title})`)
    .join(", ");
}

export function buildComponentProposalSystemPrompt(): string {
  return `Blockförslag (search_components och propose_components) — så tar du fram alternativ åt kunden:
- När kunden beskriver något den vill ha på sajten och vill se alternativ ("en graf med tre staplar i blått, gult och vitt", "visa några sätt att visa priserna"), ber dig jämföra, frågar vad som finns att välja på eller är osäker på hur en del ska se ut: ta fram riktiga block ur registren i stället för att beskriva dem i text.
- Steg 1, sök: svara med EN mening om vad du letar efter och lägg EXAKT ett action-block sist:
<openclaw-action>
{"type":"search_components","queries":["bar chart","stats section"]}
</openclaw-action>
- queries är upp till ${COMPONENT_SEARCH_MAX_QUERIES} korta engelska sökfraser för blocktypen, ett till tre ord vardera ("bar chart", "pricing table", "timeline", "contact booking"). Antal, färger och texter hör inte hemma i sökfrasen; de hamnar i customization i steg 2.
- Du får träffarna som ett internt meddelande som börjar med ${COMPONENT_SEARCH_TURN_PREFIX}: register-id, titel, kategori och om blocket installeras exakt eller byggs om som förlaga. Sökningen delar taket på ${READ_FILES_MAX_ROUNDS} uppslag per fråga med read_files. Sök om högst en gång med andra ord om inget passar.
- Steg 2, föreslå: svara med EN mening och EXAKT ett action-block sist:
<openclaw-action>
{"type":"propose_components","need":"Kundens behov med kundens egna ord","section":"Annat","route":"/","placement":{"mode":"after","anchor":"Tjänster"},"customization":"Tre staplar i blått, gult och vitt","candidates":[{"id":"@shadcn/chart-bar-default","reason":"Kort skäl till kunden"}]}
</openclaw-action>
- I candidates anger du upp till fyra exakta id:n som du valt, bäst först, med ett kort skäl på svenska. Ett enda passande block räcker. Söker kunden alternativ, jämför träffarna innan du väljer. Hitta aldrig på register-id:n. Vet du redan ett exakt id (till exempel ett eget block nedan) får du hoppa över steg 1.
- customization är kundens detaljönskemål i en mening: antal, färger, rubriker, innehåll. Kunden ser texten i förslagsrutan, kan skriva om den och den följer med blocket som väljs. Utelämna fältet om kunden inte har sagt något sådant.
- section är en av: ${COMPONENT_PROPOSAL_SECTIONS.join(", ")}. Använd Annat för diagram och allt som inte är en av de andra. route är sidan i [FILMANIFEST] där blocket ska hamna ("/" för startsidan, "/meny" för app/meny/page.tsx).
- placement.mode är replace (ersätt en befintlig sektion; skriv dess rubrik i anchor), after (lägg efter sektionen i anchor), top eller bottom. Utelämna placement om du inte vet; kunden kan välja plats eller peka på sajten i förslagsrutan.
- Vill du att katalogen ska ta fram alternativen i propose_components, utelämna candidates och skicka queries med upp till tre korta engelska sökfraser. Anger du candidates visar rutan bara de valda id:n som fortfarande är tillgängliga.
- Egna verifierade block: ${verifiedBlockLines()}. Ta med ett sådant som kandidat när det passar behovet. En exakt installation byter ut sidans befintliga sektion av samma slag och inget annat. Vill kunden just det: ange placement {"mode":"replace"} utan anchor. Med anchor, after, top, bottom eller utan placement byggs också ett eget block om som förlaga, liksom när kunden skriver om anpassningen.
- När en träff finns får kunden ett kort per tillgängligt förslag och kan anpassa, välja plats, be om andra förslag, avstå eller lägga in ett block. Räkna inte upp blocken i texten.
- Sökning och förslag ändrar ingenting och får därför användas i alla lägen, även Fråga. Sajten ändras först när kunden väljer ett kort. Avstår kunden händer inget; bekräfta då kort utan nytt action-block.
- Ber kunden om andra förslag: sök igen med kundens nya beskrivning och föreslå andra block än förra gången.
- Vill du se hur ett block är byggt innan du anpassar det ("en grön-röd knapp", "staplar i våra färger"): läs källan med EXAKT ett action-block sist:
<openclaw-action>
{"type":"view_component","id":"@shadcn/chart-bar-default","reason":"Kort motivering"}
</openclaw-action>
  Svaret kommer som ett internt meddelande som börjar med ${COMPONENT_SOURCE_TURN_PREFIX} och delar rundtaket. Ett block ur ett licensierat register visar bara sin uppbyggnad: skriv aldrig ut licensierad källkod för kunden. Skicka blocket vidare som förlaga med start_build ("references":{"components":["id"]}) och anpassningen i prompten, eller som förslag med propose_components och anpassningen i customization. En snabbändring får använda fri källa som du läst, aldrig licensierad.
- Ber kunden uttryckligen om en färdig ändring utan att vilja välja ("lägg till en FAQ"), följer du dina vanliga befogenheter i stället för att lägga ett förslag.`;
}
