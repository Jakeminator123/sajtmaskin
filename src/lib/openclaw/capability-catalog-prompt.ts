/**
 * B3 (ägarbeslut 2026-12-08): Alina ser kapabilitetskatalogen i ägd chatt med
 * Agerar direkt, så att hon väljer `start_build`-referenser genom resonemang
 * i stället för att gissa id:n.
 *
 * Samma katalog som planeraren (`customer-intent-capabilities.ts`). Valen går
 * in i planeraren som begärda kapabiliteter (`OrchestrationInput.agentCapabilityIds`)
 * och prövas där: kundens uttryckliga bortval vinner, integrationer muteras i
 * designläget och 3D och bokning kräver kundens egna ord (bokning sedan
 * ägarbeslutet 2026-12-08 om katalogval).
 */
import { getCustomerCapabilityCatalog } from "@/lib/builder/customer-intent-capabilities";

/** Uteslutningsid:n som aldrig är en beställning. */
const EXCLUSION_ONLY = new Set(["fabricated-testimonials"]);

export function buildAgentCapabilityCatalogPrompt(): string {
  const lines = getCustomerCapabilityCatalog()
    .filter(({ id }) => !EXCLUSION_ONLY.has(id))
    .map(({ id, label }) => `- ${id}: ${label}`);
  return [
    "[KAPABILITETSKATALOG]",
    "Funktioner byggmotorn kan lägga till (id: beskrivning). När kunden beställer en funktion som finns här: lägg dess id i start_build under \"references\":{\"capabilities\":[\"id\"]}. " +
      "Välj genom att resonera över hela ordern, inte efter enstaka ord. Ta inte med det kunden inte bett om eller valt bort. " +
      "Motorn prövar valet: kundens uttryckliga bortval vinner, integrationer (betalning, inloggning, databas, e-post) byggs som planerade i designläget, och 3D och bokning kräver kundens egna ord; föreslå dem annars.",
    ...lines,
    "[/KAPABILITETSKATALOG]",
  ].join("\n");
}
