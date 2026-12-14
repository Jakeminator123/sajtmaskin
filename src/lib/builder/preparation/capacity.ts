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
 *
 * The sketch (PR B) is counted only for `"agent-order"`, the transport that
 * carries it. The `"init-choices"` start does not read `basis.sketch` (L4 does),
 * so there the sketch adds one deferred item that says so, and nothing else:
 * a basis without a sketch gets the same report as before.
 *
 * The sketch's sources (L4 PR E) are read at confirmation, not here: the
 * confirmation passes them in, and they add one `sources` item only when the
 * sketch has library parts.
 */
import { MAX_INIT_DOSSIER_IDS, MAX_PAGE_COUNT_CHOICE } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { MAX_AGENT_CAPABILITIES, MAX_AGENT_COMPONENTS } from "@/lib/openclaw/agent-build-order";
import { START_BUILD_PROMPT_MAX_CHARS } from "@/lib/openclaw/text-field-actions";
import { preparationDigest } from "./digest";
import { preparedOrderText } from "./order-text";
import { sketchCapacityInput, type SketchCapacityInput } from "./sketch-basis";
import type { CapacityItem, CapacityReport, CapacityTransport, FrozenSourcesV1, PreparationBasisV1 } from "./types";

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

type OrderTextSource = "prompt" | "requirements" | "sketch";

function orderTextItem(length: number, limit: number, source: OrderTextSource): CapacityItem {
  if (length <= limit) {
    return { key: "orderText", limit, requested: length, outcome: "fits", ids: [], customerText: "Beställningstexten ryms." };
  }
  const customerText = {
    prompt: `Beställningen är ${length} tecken, och bygget tar högst ${limit}. Korta den innan ni bekräftar.`,
    requirements: `Beställningen med era krav är ${length} tecken, och bygget tar högst ${limit}. Korta texten eller kraven innan ni bekräftar.`,
    sketch: `Byggordern från skissen blir ${length} tecken, och bygget tar högst ${limit}. ` +
      "Ta bort delar eller korta anteckningarna i skissen innan ni bekräftar.",
  }[source];
  return { key: "orderText", limit, requested: length, outcome: "rejected", ids: [], customerText };
}

/**
 * The order text the transport sends: for `init-choices` the customer's text
 * with the requirements block (#2251); for `agent-order` the longer of the
 * customer's text and the order compiled from the sketch (PR B).
 */
function orderTextOf(basis: PreparationBasisV1, transport: CapacityTransport, limit: number, sketchOrderChars: number | null): CapacityItem {
  if (transport === "init-choices") {
    const text = preparedOrderText(basis);
    return orderTextItem(text.length, limit, text !== basis.prompt ? "requirements" : "prompt");
  }
  const sketchLonger = sketchOrderChars !== null && sketchOrderChars > basis.prompt.length;
  return orderTextItem(sketchLonger ? sketchOrderChars : basis.prompt.length, limit, sketchLonger ? "sketch" : "prompt");
}

/** `init-choices` with a sketch: the start does not carry it, and the customer is told so before confirming. */
function sketchNotCarriedItem(parts: number): CapacityItem {
  return {
    key: "sketch", limit: null, requested: parts, outcome: "deferred", ids: [],
    customerText: "Skissen följer inte med i detta bygge. Dess sidor, delar, funktioner och effekter byggs i ett senare steg.",
  };
}

/**
 * The sketch's frozen sources (L4 PR E): told before confirming which parts
 * travel only as structure or description, and why. Nothing is cut in a file:
 * an item over the source budget, a licence outside the allowlist or an item
 * the library does not have becomes `structure` or `none` here, and the
 * customer acknowledges exactly this report.
 */
function sourcesItem(sources: FrozenSourcesV1): CapacityItem {
  const reference = sources.items.filter((source) => source.use === "reference");
  const structure = sources.items.filter((source) => source.use === "structure");
  const none = sources.items.filter((source) => source.use === "none");
  const requested = sources.items.reduce((sum, source) => sum + (source.use === "none" ? 0 : source.chars), 0);
  // «Fryses inför skissbygget», not «följer med»: the start reads the sources only from L4 PR F on.
  const referenceLine = `${reference.length} ${reference.length === 1 ? "del fryses" : "delar fryses"} inför skissbygget med sin källkod som förlaga.`;
  if (!structure.length && !none.length) {
    return { key: "sources", limit: sources.budgetChars, requested, outcome: "fits", ids: [], customerText: referenceLine };
  }
  const lines = [
    ...(reference.length ? [referenceLine] : []),
    ...structure.map((source) => `${source.item} fryses inför skissbygget som uppbyggnad utan kod: ${source.reason}`),
    ...none.map((source) => `${source.item} fryses inför skissbygget utan källa och byggs från delens namn och anteckning: ${source.reason}`),
  ];
  return {
    key: "sources", limit: sources.budgetChars, requested, outcome: "reduced",
    ids: [...structure, ...none].map((source) => source.item),
    customerText: lines.join(" "),
  };
}

const NO_SKETCH: SketchCapacityInput = {
  routes: [], parts: [], soft: [], hard: [], effects: [], components: [], orderChars: null,
};

/**
 * The capacity report for one basis and transport. Pure: the same basis,
 * transport and sources always give the same report and digest. Nothing is
 * cut here; the outcome tells the confirmation what the customer must see or
 * change. `sources` are the sketch's sources as read at confirmation
 * (`sources.server.ts`); without them (no sketch, or a sketch without library
 * parts) the report is exactly what it was before L4 PR E.
 */
export function evaluatePreparationCapacity(
  basis: PreparationBasisV1,
  transport: CapacityTransport,
  sources: FrozenSourcesV1 | null = null,
): CapacityReport {
  const limits = limitsFor(transport);
  // Only the agent order carries the sketch; the init start does not read it (see the header).
  const sketch = transport === "agent-order" ? sketchCapacityInput(basis.sketch) : NO_SKETCH;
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
    ...(sources?.items.length ? [sourcesItem(sources)] : []),
    ...(transport === "init-choices" && basis.sketch ? [sketchNotCarriedItem(basis.sketch.parts.length)] : []),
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
