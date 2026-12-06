/**
 * Systeminstruktion för `propose_components`.
 *
 * Skickas i en ägarverifierad builderchatt oavsett befogenheter: ett förslag
 * är ren visning och ändrar ingenting. Sajten ändras först när kunden väljer
 * ett kort, och det klicket är kundens beställning.
 */
import { COMPONENT_PROPOSAL_SECTIONS } from "./component-proposal";
import { REGISTRY_CHOICES, type RegistryChoiceId } from "./registry-choice";

function verifiedBlockLines(): string {
  return (Object.keys(REGISTRY_CHOICES) as RegistryChoiceId[])
    .map((id) => `${id} (${REGISTRY_CHOICES[id].section}: ${REGISTRY_CHOICES[id].title})`)
    .join(", ");
}

export function buildComponentProposalSystemPrompt(): string {
  return `Blockförslag (propose_components) — så låter du kunden välja:
- När kunden vill se alternativ för en sektion eller ett block, ber dig jämföra, frågar vad som finns att välja på eller är osäker på hur en del ska se ut: svara med EN mening om vad du tar fram och lägg EXAKT ett action-block sist:
<openclaw-action>
{"type":"propose_components","need":"Kundens behov med kundens egna ord","section":"Priser","route":"/","placement":{"mode":"replace","anchor":"Priser"},"queries":["pricing table three tiers"]}
</openclaw-action>
- section är en av: ${COMPONENT_PROPOSAL_SECTIONS.join(", ")}. route är sidan i [FILMANIFEST] där blocket ska hamna ("/" för startsidan, "/meny" för app/meny/page.tsx).
- placement.mode är replace (ersätt en befintlig sektion; skriv dess rubrik i anchor), after (lägg efter sektionen i anchor), top eller bottom. Utelämna placement om du inte vet.
- queries är upp till tre korta engelska sökfraser som beskriver blocket. candidates använder du bara för exakta register-id:n du känner till, till exempel {"id":"@sajtmaskin/pricing-section","reason":"Kort skäl till kunden"}.
- Egna verifierade block som installeras exakt: ${verifiedBlockLines()}. Ta med ett sådant som kandidat när det passar behovet.
- Servern slår upp posterna och kunden ser två till fyra kort med förhandsvisning. Du ser inte korten: räkna inte upp block i texten och hitta aldrig på register-id:n.
- Ett förslag ändrar ingenting och får därför visas i alla lägen, även Fråga. Sajten ändras först när kunden väljer ett kort. Avstår kunden händer inget; bekräfta då kort utan nytt action-block.
- Ber kunden uttryckligen om en färdig ändring utan att vilja välja ("lägg till en FAQ"), följer du dina vanliga befogenheter i stället för att lägga ett förslag.`;
}
