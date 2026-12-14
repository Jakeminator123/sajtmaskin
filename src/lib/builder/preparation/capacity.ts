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
 *   `START_BUILD_PROMPT_MAX_CHARS`. That transport rejects an order over
 *   them whole (`agent_order_capacity`), never cut.
 *
 * Effects are carried by the site's effects module and never count as
 * functions; an effect tied to a capability counts once among the functions.
 * A hard connection is always deferred and never counted or built (F2 mute).
 *
 * The sketch (PR B) is counted for `"agent-order"` from the sketch itself, and
 * for `"init-choices"` (L4 PR F) from the sketch build's plan
 * (`sketchPlanCapacity`), which the confirmation computes with the same
 * revision and dossier catalogue as the start: pages, functions, connections
 * and the order text as the start sends them, and one `sketch` item with what
 * the plan reports. A basis without a sketch gets the same report as before.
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
import type { SketchPlanCapacity, SketchPlanReportItem } from "./sketch-build-plan";
import type { CapacityItem, CapacityReport, CapacityTransport, FrozenSourcesV1, PreparationBasisV1 } from "./types";

/**
 * What a start with a sketch sends the model, in characters (L4 PR F): the
 * customer's text with the requirements and the route line (the chat message),
 * then the sketch's order text and the sources' seeds (after the
 * orchestration). Counted the same way at confirmation and at the start, and
 * held to `MAX_CHAT_MESSAGE_CHARS`, the init start's ceiling for its order.
 * The two-character joins are counted too.
 */
export function sketchStartChars(parts: { customer: number; routeLine: number; order: number; seeds: number }): number {
  const pieces = [parts.customer, parts.routeLine, parts.order, parts.seeds].filter((chars) => chars > 0);
  return pieces.reduce((sum, chars) => sum + chars, 0) + 2 * Math.max(0, pieces.length - 1);
}

/** Per used source item: its heading, packages and notes [antag: rymmer rubrik, paket och noter]. */
const SOURCE_SEED_ITEM_RESERVE_CHARS = 1_000;
/** Per frozen file: its fence and path. */
const SOURCE_SEED_FILE_RESERVE_CHARS = 200;
/** The seeds' two introductions. */
const SOURCE_SEED_INTRO_RESERVE_CHARS = 1_000;

/**
 * What the seeds may take at the start, reserved at confirmation, where only
 * the frozen facts are known: each used item's code and a reserve for its
 * heading and files. A `structure` item sends names only, so its code is an
 * overcount. The start counts the seeds it read (`sketchStartChars`) and
 * refuses before admission if they still do not fit.
 */
export function sourceSeedReserveChars(sources: FrozenSourcesV1 | null): number {
  const used = sources?.items.filter((source) => source.use !== "none") ?? [];
  if (!used.length) return 0;
  return used.reduce((sum, source) => sum + source.chars + SOURCE_SEED_ITEM_RESERVE_CHARS
    + SOURCE_SEED_FILE_RESERVE_CHARS * Object.keys(source.fileDigests).length, SOURCE_SEED_INTRO_RESERVE_CHARS);
}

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

/** The plan's report items that have their own capacity item (`pages`, `softFunctions`, `hardConnections`). */
const PLAN_KEYS_WITH_OWN_ITEM: ReadonlySet<SketchPlanReportItem["key"]> = new Set(["pages", "functions", "connections"]);

/**
 * `init-choices` with a sketch (L4 PR F): what the sketch build's plan says
 * besides pages, functions and connections, so the customer sees exactly what
 * the start will do before confirming. The worst outcome decides; a `note`
 * loses nothing and fits.
 */
function sketchPlanItem(parts: number, plan: SketchPlanCapacity): CapacityItem {
  const rest = plan.report.filter((item) => !PLAN_KEYS_WITH_OWN_ITEM.has(item.key));
  const outcome: CapacityItem["outcome"] = rest.some((item) => item.outcome === "rejected") ? "rejected"
    : rest.some((item) => item.outcome === "reduced") ? "reduced"
    : rest.some((item) => item.outcome === "deferred") ? "deferred"
    : "fits";
  const lead = "Skissen följer med i bygget: sidorna, sektionerna och delarna i skissens ordning, och effekterna som ni ställt dem.";
  return {
    key: "sketch", limit: null, requested: parts, outcome,
    ids: unique(rest.filter((item) => item.outcome !== "note").flatMap((item) => item.ids)),
    customerText: [lead, ...rest.map((item) => item.customerText)].join(" "),
  };
}

/** `init-choices` with a sketch: the library parts travel in the order text, their code as the sources item says. */
function sketchComponentsItem(components: string[]): CapacityItem {
  return {
    key: "components", limit: null, requested: components.length, outcome: "fits", ids: [],
    customerText: components.length === 0
      ? "Inga komponenter valda."
      : `${components.length} ${components.length === 1 ? "komponent följer" : "komponenter följer"} med i byggordern.`,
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
  // The start reads the frozen sources again and gives the build exactly these (L4 PR F).
  const referenceLine = `${reference.length} ${reference.length === 1 ? "del följer" : "delar följer"} med i bygget med sin källkod som förlaga.`;
  if (!structure.length && !none.length) {
    return { key: "sources", limit: sources.budgetChars, requested, outcome: "fits", ids: [], customerText: referenceLine };
  }
  const lines = [
    ...(reference.length ? [referenceLine] : []),
    ...structure.map((source) => `${source.item} följer med som uppbyggnad utan kod: ${source.reason}`),
    ...none.map((source) => `${source.item} följer med utan källa och byggs från delens namn och anteckning: ${source.reason}`),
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
 * parts) the report is exactly what it was before L4 PR E. `sketchPlan` is the
 * sketch build's plan for `init-choices` (`sketchPlanCapacity`), required
 * there when the basis has a sketch.
 */
export function evaluatePreparationCapacity(
  basis: PreparationBasisV1,
  transport: CapacityTransport,
  sources: FrozenSourcesV1 | null = null,
  sketchPlan: SketchPlanCapacity | null = null,
): CapacityReport {
  if (transport === "init-choices" && basis.sketch) {
    if (!sketchPlan) throw new Error("The init start of a sketch needs the sketch build's plan.");
    return sketchStartCapacity(basis, basis.sketch.parts.length, sources, sketchPlan);
  }
  const limits = limitsFor(transport);
  // Here `init-choices` has no sketch (the case above), so only the agent order counts one.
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
  ];
  return { transport, items, digest: preparationDigest({ transport, items }) };
}

/**
 * `init-choices` with a sketch (L4 PR F): the report of what the start does
 * with it, from the plan the start runs. Functions are the confirmed clicks
 * with the sketch's (`choices.dossierIds`); connections and the plan's other
 * findings as the plan reports them; the order text as `sketchStartChars`
 * counts it, with the sources' seeds reserved (`sourceSeedReserveChars`).
 */
function sketchStartCapacity(
  basis: PreparationBasisV1,
  parts: number,
  sources: FrozenSourcesV1 | null,
  plan: SketchPlanCapacity,
): CapacityReport {
  const transport: CapacityTransport = "init-choices";
  const limits = limitsFor(transport);
  const sketch = sketchCapacityInput(basis.sketch);
  const routes = unique(sketch.routes);
  const hard = unique(plan.report.find((item) => item.key === "connections")?.ids ?? []);
  const orderChars = sketchStartChars({
    customer: preparedOrderText(basis).length,
    routeLine: plan.routeLineChars,
    order: plan.orderChars,
    seeds: sourceSeedReserveChars(sources),
  });
  const items: CapacityItem[] = [
    // The sketch's routes decide the pages (the plan replaces `choices.pageCount`).
    pagesItem(routes.length, routes, limits.pages),
    softFunctionsItem(unique(plan.dossierIds), limits.softFunctions),
    {
      key: "effects", limit: null, requested: sketch.effects.length, outcome: "fits", ids: [],
      customerText: sketch.effects.length === 0 ? "Inga effekter valda." : `${sketch.effects.length} effekter följer med.`,
    },
    hardConnectionsItem(hard),
    sketchComponentsItem(unique(sketch.components)),
    orderTextItem(orderChars, limits.orderText, "sketch"),
    ...(sources?.items.length ? [sourcesItem(sources)] : []),
    sketchPlanItem(parts, plan),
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
