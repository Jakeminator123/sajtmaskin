// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// The sketch's metrics are `sketch-basis.ts`'s (tested there with real
// sketches). Here they are set per test, so the policy is proven on its own.
// Only the agent order counts them: the init start does not carry the sketch.
const sketch = vi.hoisted(() => ({
  input: { routes: [] as string[], soft: [] as string[], hard: [] as string[],
    effects: [] as { id: string; capabilityId?: string | null }[], components: [] as string[] },
}));
vi.mock("./sketch-basis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sketch-basis")>()),
  sketchCapacityInput: () => sketch.input,
}));

import { DEFAULT_INIT_BUILD_CHOICES, MAX_INIT_DOSSIER_IDS, MAX_PAGE_COUNT_CHOICE } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { MAX_AGENT_CAPABILITIES, MAX_AGENT_COMPONENTS } from "@/lib/openclaw/agent-build-order";
import { START_BUILD_PROMPT_MAX_CHARS } from "@/lib/openclaw/text-field-actions";
import { capacityNeedsAcknowledgement, capacityRejects, evaluatePreparationCapacity } from "./capacity";
import { preparedOrderText } from "./order-text";
import type { CapacityItemKey, CapacityReport, PreparationBasisV1 } from "./types";

function basis(overrides: Partial<PreparationBasisV1> = {}): PreparationBasisV1 {
  return {
    version: 1, entry: "builder", prompt: "En sajt för en frisör.",
    choices: { ...DEFAULT_INIT_BUILD_CHOICES },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
    ...overrides,
  };
}

const item = (report: CapacityReport, key: CapacityItemKey) => report.items.find((entry) => entry.key === key)!;
const ids = (count: number, prefix = "function") => Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);

beforeEach(() => {
  sketch.input = { routes: [], soft: [], hard: [], effects: [], components: [] };
});

describe("the limits come from their owners", () => {
  it("uses the owners' numbers, not copies", () => {
    expect([MAX_PAGE_COUNT_CHOICE, MAX_INIT_DOSSIER_IDS, MAX_AGENT_CAPABILITIES, MAX_AGENT_COMPONENTS, START_BUILD_PROMPT_MAX_CHARS])
      .toEqual([3, 64, 6, 2, 6_000]);
    const init = evaluatePreparationCapacity(basis(), "init-choices");
    const agent = evaluatePreparationCapacity(basis(), "agent-order");
    expect(init.items.map((entry) => [entry.key, entry.limit])).toEqual([
      ["pages", MAX_PAGE_COUNT_CHOICE], ["softFunctions", MAX_INIT_DOSSIER_IDS], ["effects", null],
      ["hardConnections", null], ["components", 0], ["orderText", MAX_CHAT_MESSAGE_CHARS],
    ]);
    expect(agent.items.map((entry) => [entry.key, entry.limit])).toEqual([
      ["pages", MAX_PAGE_COUNT_CHOICE], ["softFunctions", MAX_AGENT_CAPABILITIES], ["effects", null],
      ["hardConnections", null], ["components", MAX_AGENT_COMPONENTS], ["orderText", START_BUILD_PROMPT_MAX_CHARS],
    ]);
  });
});

// §5 prov 14.
describe("the capacity policy", () => {
  it("defers pages beyond the first build's three as suggestions for later pages", () => {
    sketch.input.routes = ["/", "/tjanster", "/om-oss", "/kontakt"];
    const report = evaluatePreparationCapacity(basis(), "agent-order");

    expect(item(report, "pages")).toMatchObject({ outcome: "deferred", requested: 4, limit: 3, ids: ["/kontakt"] });
    expect(item(report, "pages").customerText).toContain("förslag till senare sidor");
    expect(capacityRejects(report)).toBe(false);
    expect(capacityNeedsAcknowledgement(report)).toBe(true);
  });

  it("rejects seven soft functions on the agent's order, so the customer chooses; never cuts them", () => {
    const seven = ids(7);
    const report = evaluatePreparationCapacity(basis({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: seven } }), "agent-order");

    expect(item(report, "softFunctions")).toMatchObject({ outcome: "rejected", requested: 7, limit: 6, ids: ["function-7"] });
    expect(capacityRejects(report)).toBe(true);
  });

  it("lets the same seven functions through on the init start, where the limit is the choices' 64", () => {
    const report = evaluatePreparationCapacity(basis({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ids(7) } }), "init-choices");

    expect(item(report, "softFunctions")).toMatchObject({ outcome: "fits", requested: 7, limit: 64 });
    expect(capacityRejects(report)).toBe(false);
    expect(capacityNeedsAcknowledgement(report)).toBe(false);
  });

  it("defers a hard connection and never counts it as a function", () => {
    sketch.input.hard = ["stripe-checkout"];
    sketch.input.soft = ids(6);
    const report = evaluatePreparationCapacity(
      basis({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["stripe-checkout"] } }), "agent-order");

    expect(item(report, "hardConnections")).toMatchObject({ outcome: "deferred", requested: 1, ids: ["stripe-checkout"] });
    expect(item(report, "softFunctions")).toMatchObject({ outcome: "fits", requested: 6 });
  });

  it("counts an effect tied to a capability once among the functions, and effects never against the limit", () => {
    sketch.input.effects = [{ id: "parallax-hero" }, { id: "booking-pulse", capabilityId: "booking" }];
    const report = evaluatePreparationCapacity(
      basis({ choices: { ...DEFAULT_INIT_BUILD_CHOICES, dossierIds: ["booking", "contact-form"] } }), "agent-order");

    expect(item(report, "softFunctions")).toMatchObject({ outcome: "fits", requested: 2 });
    expect(item(report, "effects")).toMatchObject({ outcome: "fits", requested: 2, limit: null });
  });

  it("reduces components beyond the transport's limit to description", () => {
    sketch.input.components = ["hero-split", "pricing-table", "testimonial-wall"];
    const agent = evaluatePreparationCapacity(basis(), "agent-order");
    const init = evaluatePreparationCapacity(basis(), "init-choices");

    expect(item(agent, "components")).toMatchObject({ outcome: "reduced", ids: ["testimonial-wall"] });
    // The init start does not carry the sketch, so its components are not promised there.
    expect(item(init, "components")).toMatchObject({ outcome: "fits", requested: 0, limit: 0 });
  });

  it("rejects an order text over the agent order's limit instead of cutting it", () => {
    const report = evaluatePreparationCapacity(basis({ prompt: "x".repeat(START_BUILD_PROMPT_MAX_CHARS + 1) }), "agent-order");

    expect(item(report, "orderText")).toMatchObject({ outcome: "rejected", requested: START_BUILD_PROMPT_MAX_CHARS + 1 });
    expect(item(evaluatePreparationCapacity(basis({ prompt: "x".repeat(START_BUILD_PROMPT_MAX_CHARS + 1) }), "init-choices"), "orderText"))
      .toMatchObject({ outcome: "fits" });
  });

  // Review of #2251, F1: the start sends the requirements in its order text, so they count at confirmation.
  it("counts the customer's requirements in the start's order text, and only for that transport", () => {
    const requirements = { goals: ["Fler bokningar"], tone: "Varm", include: ["Prislista"], exclude: ["Blogg"] };
    const prompt = "x".repeat(MAX_CHAT_MESSAGE_CHARS - 20);
    const withRequirements = basis({ prompt, requirements });
    const init = item(evaluatePreparationCapacity(withRequirements, "init-choices"), "orderText");
    expect(init).toMatchObject({ outcome: "rejected", requested: preparedOrderText(withRequirements).length });
    expect(init.customerText).toContain("med era krav");
    expect(capacityRejects(evaluatePreparationCapacity(withRequirements, "init-choices"))).toBe(true);
    expect(item(evaluatePreparationCapacity(basis({ prompt }), "init-choices"), "orderText"))
      .toMatchObject({ outcome: "fits", requested: prompt.length });
    expect(item(evaluatePreparationCapacity(basis({ prompt: "Kort", requirements }), "agent-order"), "orderText"))
      .toMatchObject({ outcome: "fits", requested: 4 });
  });

  it("keeps the order text item, and so the digest, of a basis without requirements", () => {
    expect(item(evaluatePreparationCapacity(basis(), "init-choices"), "orderText")).toEqual({
      key: "orderText", limit: MAX_CHAT_MESSAGE_CHARS, requested: basis().prompt.length, outcome: "fits", ids: [],
      customerText: "Beställningstexten ryms.",
    });
  });

  it("gives the same digest for the same report and another for a changed one", () => {
    const a = evaluatePreparationCapacity(basis(), "init-choices");
    expect(evaluatePreparationCapacity(basis(), "init-choices").digest).toBe(a.digest);
    const agent = evaluatePreparationCapacity(basis(), "agent-order");
    expect(agent.digest).not.toBe(a.digest);
    sketch.input.hard = ["stripe-checkout"];
    expect(evaluatePreparationCapacity(basis(), "agent-order").digest).not.toBe(agent.digest);
    expect(evaluatePreparationCapacity(basis(), "init-choices").digest).toBe(a.digest);
  });
});
