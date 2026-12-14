/**
 * What one build can carry of a prepared basis, told to the customer before
 * they confirm instead of cut silently in a transport. The limits belong to
 * the transport the start actually uses and are imported from their owners:
 *
 * - `"init-choices"` (L2's start, `InitBuildChoices`): pages
 *   `MAX_PAGE_COUNT_CHOICE`, dossier ids `MAX_INIT_DOSSIER_IDS`, the order as
 *   the chat message (`MAX_CHAT_MESSAGE_CHARS`), counted with the customer's
 *   requirements block (`preparedOrderText`), as the start sends it. The
 *   choices have no component field, so a component only travels as
 *   description.
 * - `"agent-order"` (the agent's `start_build`, the sketch's order in PR B and
 *   L4): `MAX_AGENT_CAPABILITIES`, `MAX_AGENT_COMPONENTS` and
 *   `START_BUILD_PROMPT_MAX_CHARS`, which that transport cuts silently today.
 *
 * Effects are carried by the site's effects module and never count as
 * functions; an effect tied to a capability counts once among the functions.
 * A hard connection is always deferred and never counted or built (F2 mute).
 */
import { MAX_INIT_DOSSIER_IDS, MAX_PAGE_COUNT_CHOICE } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { MAX_AGENT_CAPABILITIES, MAX_AGENT_COMPONENTS } from "@/lib/openclaw/agent-build-order";
import { START_BUILD_PROMPT_MAX_CHARS } from "@/lib/openclaw/text-field-actions";
import { preparationDigest } from "./digest";
import { preparedOrderText } from "./order-text";
import { sketchCapacityInput } from "./sketch-basis";
import type { CapacityItem, CapacityReport, CapacityTransport, PreparationBasisV1 } from "./types";

type TransportLimits = { pages: number; softFunctions: number; components: number; orderText: number };

function limitsFor(transport: CapacityTransport): TransportLimits {
  return transport === "agent-order"
    ? {
        pages: MAX_PAGE_COUNT_CHOICE,
        softFunctions: MAX_AGENT_CAPABILITIES,
        components: MAX_AGENT_COMPONENTS,
        orderText: START_BUILD_PROMPT_MAX_CHARS,
      }
    : {
        pages: MAX_PAGE_COUNT_CHOICE,
        softFunctions: MAX_INIT_DOSSIER_IDS,
        // `InitBuildChoices` has no component field (init-build-choices.ts).
        components: 0,
        orderText: MAX_CHAT_MESSAGE_CHARS,
      };
}

const unique = (ids: string[]) => [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
const list = (ids: string[]) => ids.join(", ");

function pagesItem(requested: number, routes: string[], limit: number): CapacityItem {
  if (requested <= limit) {
    return {
      key: "pages", limit, requested, outcome: "fits", ids: [],
      customerText: requested === 0
        ? "Antalet sidor väljs automatiskt i första bygget."
        : `${requested} ${requested === 1 ? "sida" : "sidor"} ryms i första bygget.`,
    };
  }
  const deferred = routes.slice(limit);
  return {
    key: "pages", limit, requested, outcome: "deferred", ids: deferred,
    customerText: `Första bygget gör ${limit} sidor. ${list(deferred)} blir förslag till senare sidor.`,
  };
}

function softFunctionsItem(soft: string[], limit: number): CapacityItem {
  if (soft.length <= limit) {
    return {
      key: "softFunctions", limit, requested: soft.length, outcome: "fits", ids: [],
      customerText: soft.length === 0 ? "Inga funktioner valda." : `${soft.length} funktioner ryms i bygget.`,
    };
  }
  return {
    key: "softFunctions", limit, requested: soft.length, outcome: "rejected", ids: soft.slice(limit),
    customerText: `Ni har valt ${soft.length} funktioner, och ett bygge tar högst ${limit}. ` +
      "Välj vilka som ska med innan ni bekräftar.",
  };
}

function hardConnectionsItem(hard: string[]): CapacityItem {
  return hard.length === 0
    ? { key: "hardConnections", limit: null, requested: 0, outcome: "fits", ids: [],
        customerText: "Inga kopplingar som kräver ert eget konto." }
    : { key: "hardConnections", limit: null, requested: hard.length, outcome: "deferred", ids: hard,
        customerText: `Kopplas senare med ert eget konto: ${list(hard)}.` };
}

function componentsItem(components: string[], limit: number): CapacityItem {
  if (components.length <= limit) {
    return {
      key: "components", limit, requested: components.length, outcome: "fits", ids: [],
      customerText: components.length === 0 ? "Inga komponenter valda." : `${components.length} komponenter följer med som förlaga.`,
    };
  }
  const described = components.slice(limit);
  return {
    key: "components", limit, requested: components.length, outcome: "reduced", ids: described,
    customerText: limit === 0
      ? `Komponenterna följer bara med som beskrivning: ${list(described)}.`
      : `Högst ${limit} komponenter följer med som förlaga. ${list(described)} följer bara med som beskrivning.`,
  };
}

function orderTextItem(length: number, limit: number, withRequirements: boolean): CapacityItem {
  return length <= limit
    ? { key: "orderText", limit, requested: length, outcome: "fits", ids: [], customerText: "Beställningstexten ryms." }
    : { key: "orderText", limit, requested: length, outcome: "rejected", ids: [],
        customerText: withRequirements
          ? `Beställningen med era krav är ${length} tecken, och bygget tar högst ${limit}. Korta texten eller kraven innan ni bekräftar.`
          : `Beställningen är ${length} tecken, och bygget tar högst ${limit}. Korta den innan ni bekräftar.` };
}

/** The `init-choices` start sends the requirements in its order text; without them the item is as before. */
function orderTextOf(basis: PreparationBasisV1, transport: CapacityTransport, limit: number, sketchOrderChars: number | null): CapacityItem {
  if (transport === "init-choices") {
    const text = preparedOrderText(basis);
    return orderTextItem(text.length, limit, text !== basis.prompt);
  }
  // PR B: the agent order is compiled from the sketch, so neither that order nor the customer's text may pass the limit.
  return orderTextItem(Math.max(basis.prompt.length, sketchOrderChars ?? 0), limit, false);
}

/**
 * The capacity report for one basis and transport. Pure: the same basis and
 * transport always give the same report and digest. Nothing is cut here; the
 * outcome tells the confirmation what the customer must see or change.
 */
export function evaluatePreparationCapacity(
  basis: PreparationBasisV1,
  transport: CapacityTransport,
): CapacityReport {
  const limits = limitsFor(transport);
  const sketch = sketchCapacityInput(basis.sketch);
  const hard = unique(sketch.hard);
  const hardSet = new Set(hard);
  const soft = unique([
    ...(basis.choices.dossierIds ?? []),
    ...sketch.soft,
    ...sketch.effects.flatMap((effect) => (effect.capabilityId ? [effect.capabilityId] : [])),
  ]).filter((id) => !hardSet.has(id));
  const routes = unique(sketch.routes);
  const items: CapacityItem[] = [
    pagesItem(Math.max(basis.choices.pageCount, routes.length), routes, limits.pages),
    softFunctionsItem(soft, limits.softFunctions),
    {
      key: "effects", limit: null, requested: sketch.effects.length, outcome: "fits", ids: [],
      customerText: sketch.effects.length === 0 ? "Inga effekter valda." : `${sketch.effects.length} effekter följer med.`,
    },
    hardConnectionsItem(hard),
    componentsItem(unique(sketch.components), limits.components),
    orderTextOf(basis, transport, limits.orderText, sketch.orderChars ?? null),
  ];
  return { transport, items, digest: preparationDigest({ transport, items }) };
}

/** A rejected class: the customer must change the basis before confirming. */
export function capacityRejects(report: CapacityReport): boolean {
  return report.items.some((item) => item.outcome === "rejected");
}

/** Something is deferred or reduced: the customer must have seen exactly this report. */
export function capacityNeedsAcknowledgement(report: CapacityReport): boolean {
  return report.items.some((item) => item.outcome === "deferred" || item.outcome === "reduced");
}
