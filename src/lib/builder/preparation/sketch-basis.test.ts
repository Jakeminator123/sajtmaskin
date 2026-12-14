// @vitest-environment node
import { describe, expect, it } from "vitest";
import { directiveToBuildOrder } from "@/lib/alina-library/build-order";
import { compileSketchDirective } from "@/lib/alina-library/sketch/compile";
import type { LibrarySketch, SketchOp } from "@/lib/alina-library/sketch/model";
import { buildSketch, COMPILE_SKETCH } from "@/lib/alina-library/sketch/test-helpers";
import { DEFAULT_INIT_BUILD_CHOICES } from "@/lib/builder/init-build-choices";
import { MAX_CHAT_MESSAGE_CHARS } from "@/lib/builder/prompt-limits";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import { capacityNeedsAcknowledgement, capacityRejects, evaluatePreparationCapacity, sketchStartChars } from "./capacity";
import { preparationDigest } from "./digest";
import { preparedOrderText } from "./order-text";
import { preparationBasisSchema, preparationSaveBodySchema } from "./schema";
import { sketchBasisSchema, sketchCapacityInput } from "./sketch-basis";
import { sketchDossierResolver, sketchPlanCapacity } from "./sketch-build-plan";
import type { CapacityItemKey, CapacityReport, PreparationBasisV1 } from "./types";

function basis(overrides: Partial<PreparationBasisV1> = {}): PreparationBasisV1 {
  return {
    version: 1, entry: "lab", prompt: "En sajt för ett kafé.",
    choices: { ...DEFAULT_INIT_BUILD_CHOICES },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
    ...overrides,
  };
}

const item = (report: CapacityReport, key: CapacityItemKey) => report.items.find((entry) => entry.key === key)!;

// L4 PR F: the init start's report with a sketch comes from the plan the start runs (same revision and catalogue).
const dossierFor = sketchDossierResolver(getAllDossiers());
const sketchPlan = (value: PreparationBasisV1) => sketchPlanCapacity(value, 1, { dossierFor })!;
const initReport = (value: PreparationBasisV1) => evaluatePreparationCapacity(value, "init-choices", null, sketchPlan(value));
const initOrderChars = (value: PreparationBasisV1) => sketchStartChars({
  customer: preparedOrderText(value).length, routeLine: sketchPlan(value).routeLineChars,
  order: sketchPlan(value).orderChars, seeds: 0,
});

describe("the sketch in the basis schema", () => {
  it("keeps a basis without a sketch exactly as before: same object, same digest", () => {
    // Pinned by running this test against the PR A stub (`z.null()`): a basis saved or confirmed then keeps its digest.
    const before = basis({
      entry: "builder",
      prompt: "En sajt för en frisör.",
      choices: { buildTarget: "auto", siteType: "auto", pageCount: 1, complexity: "auto", style: "auto", colorMode: "auto", tone: "auto" },
    });
    const parsed = preparationBasisSchema.parse(before);
    expect(parsed).toEqual(before);
    expect(parsed.sketch).toBeNull();
    expect(preparationDigest(parsed)).toBe(preparationDigest(before));
    expect(preparationDigest(parsed)).toBe("249b9bbbb2c2a0dee2909ff45203ec4b44c33e6f768fbf70d1367e3ec724e255");
  });

  it("takes a library sketch, in the sketch's own canonical form", () => {
    const parsed = preparationBasisSchema.parse(basis({ sketch: COMPILE_SKETCH }));
    expect(parsed.sketch).toEqual(COMPILE_SKETCH);
  });

  it("refuses a broken sketch and a missing one, never drops it to null", () => {
    const orphan = { ...COMPILE_SKETCH, parts: COMPILE_SKETCH.parts.map((part) => (part.id === "p2" ? { ...part, parentId: "p99" } : part)) };
    for (const sketch of [orphan, { version: 2 }, "skiss", undefined]) {
      expect(sketchBasisSchema.safeParse(sketch).success).toBe(false);
      expect(preparationBasisSchema.safeParse({ ...basis(), sketch }).success).toBe(false);
    }
    expect(sketchBasisSchema.parse(null)).toBeNull();
  });

  it("is part of the save body, so a PUT stores the sketch", () => {
    const body = preparationSaveBodySchema.parse({
      baseRevision: 1, saveId: "6f1d3c2a-4b5e-4f60-8a71-92b3c4d5e6f7", by: "alina", basis: basis({ sketch: COMPILE_SKETCH }),
    });
    expect(body.basis.sketch?.parts).toHaveLength(COMPILE_SKETCH.parts.length);
  });

  // §5 prov 15, the sketch half.
  it("changes the digest when one sketch part changes, not when keys are reordered", () => {
    const one = preparationDigest(preparationBasisSchema.parse(basis({ sketch: COMPILE_SKETCH })));
    const renamed: LibrarySketch = {
      ...COMPILE_SKETCH,
      parts: COMPILE_SKETCH.parts.map((part) => (part.id === "p3" ? { ...part, title: "Lunchmeny" } : part)),
    };
    expect(preparationDigest(preparationBasisSchema.parse(basis({ sketch: renamed })))).not.toBe(one);
    const reordered = Object.fromEntries(Object.entries(COMPILE_SKETCH).reverse()) as unknown as LibrarySketch;
    expect(preparationDigest(preparationBasisSchema.parse(basis({ sketch: reordered })))).toBe(one);
  });
});

describe("the sketch's metrics", () => {
  it("counts nothing without a sketch", () => {
    expect(sketchCapacityInput(null)).toEqual({
      routes: [], parts: [], soft: [], hard: [], effects: [], components: [], orderChars: null,
    });
  });

  it("counts routes, parts, soft and hard functions, effects per kind, components and the compiled order", () => {
    const input = sketchCapacityInput(COMPILE_SKETCH);
    expect(input).toEqual({
      routes: ["/", "/kontakt"],
      parts: COMPILE_SKETCH.parts.map((part) => part.id),
      soft: ["booking-request", "site-search"],
      hard: ["payments"],
      effects: expect.arrayContaining([
        { id: "marquee", capabilityId: null },
        { id: "scroll-parallax", capabilityId: "scroll-parallax" },
        { id: "scroll-reveal", capabilityId: "motion" },
        { id: "smooth-scroll", capabilityId: null },
      ]),
      components: ["@shadcn/hero-01", "@magicui/marquee"],
      orderChars: directiveToBuildOrder(compileSketchDirective(COMPILE_SKETCH), COMPILE_SKETCH).prompt.length,
    });
    expect(input.effects).toHaveLength(4);
  });
});

// §5 prov 14, the sketch half: the same policy as PR A, now fed by a real sketch.
describe("the capacity report for a sketch", () => {
  const pages: SketchOp[] = [
    ["/tjanster", "Tjänster"], ["/om-oss", "Om oss"], ["/kontakt", "Kontakt"], ["/priser", "Priser"],
  ].map(([path, title]) => ({ op: "add_route", path, title }));

  it("defers routes beyond three as suggestions for later pages", () => {
    const sketch = buildSketch(pages);
    const report = evaluatePreparationCapacity(basis({ sketch }), "agent-order");
    expect(item(report, "pages")).toMatchObject({ outcome: "deferred", requested: 5, ids: sketch.routes.slice(3).map((r) => r.path) });
    expect(capacityNeedsAcknowledgement(report)).toBe(true);
  });

  it("defers a hard connection without counting it, and counts an effect's function once", () => {
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Hero" },
      { op: "set_effect", partId: "p1", effect: "scroll-reveal", enabled: true },
      { op: "add_part", kind: "capability", title: "Rörelse", capabilityId: "motion" },
      { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true },
    ]);
    const report = evaluatePreparationCapacity(basis({ sketch }), "agent-order");
    expect(item(report, "softFunctions")).toMatchObject({ outcome: "fits", requested: 1 });
    expect(item(report, "hardConnections")).toMatchObject({ outcome: "deferred", ids: ["payments"] });
    expect(item(report, "effects")).toMatchObject({ requested: 1 });
  });

  it("follows the transport: seven functions are rejected for the agent order, not for the start's choices", () => {
    const sketch = buildSketch(Array.from({ length: 7 }, (_, i): SketchOp => ({
      op: "add_part", kind: "capability", title: `Funktion ${i + 1}`, capabilityId: `function-${i + 1}`,
    })));
    const agent = evaluatePreparationCapacity(basis({ sketch }), "agent-order");
    expect(item(agent, "softFunctions")).toMatchObject({ outcome: "rejected", ids: ["function-7"] });
    expect(capacityRejects(agent)).toBe(true);
    // L4 PR F: the init start builds a function only from the catalogue; ids it does not know refuse the confirmation.
    const init = initReport(basis({ sketch }));
    expect(item(init, "softFunctions")).toMatchObject({ outcome: "fits", requested: 0 });
    expect(item(init, "sketch")).toMatchObject({ outcome: "rejected",
      ids: Array.from({ length: 7 }, (_, i) => `function-${i + 1}`) });
    expect(capacityRejects(init)).toBe(true);
  });

  it("names the components beyond the agent order's two as description only", () => {
    const sketch = buildSketch(["a", "b", "c"].map((name): SketchOp => ({
      op: "add_part", kind: "section", title: `Block ${name}`, source: { registry: "@magicui", name },
    })));
    const report = evaluatePreparationCapacity(basis({ sketch }), "agent-order");
    expect(item(report, "components")).toMatchObject({ outcome: "reduced", requested: 3, ids: ["@magicui/c"] });
  });

  it("rejects a compiled agent order over the limit, and leaves the start's order text to the customer's prompt", () => {
    const long = "x".repeat(550);
    const sketch = buildSketch(Array.from({ length: 12 }, (_, i): SketchOp => ({
      op: "add_part", kind: "section", title: `Sektion ${i + 1}`, note: long,
    })));
    const agent = evaluatePreparationCapacity(basis({ sketch }), "agent-order");
    expect(sketchCapacityInput(sketch).orderChars).toBeGreaterThan(6_000);
    expect(item(agent, "orderText")).toMatchObject({ outcome: "rejected", requested: sketchCapacityInput(sketch).orderChars });
    // Review F6: the text names the sketch's order, not the customer's own text.
    expect(item(agent, "orderText").customerText).toMatch(/^Byggordern från skissen blir \d+ tecken.*skissen innan ni bekräftar\.$/);
    // L4 PR F: the init start sends the customer's text, the route line and the sketch's order together.
    const init = initReport(basis({ sketch }));
    expect(item(init, "orderText")).toMatchObject({ outcome: "fits", requested: initOrderChars(basis({ sketch })) });
    expect(initOrderChars(basis({ sketch }))).toBeGreaterThan(sketchPlan(basis({ sketch })).orderChars);
  });

  // L4 PR F (S4): the init start carries the sketch, and the customer sees what it does with it before confirming.
  it("tells the init start's customer what the sketch build does with the sketch, before confirming", () => {
    const withSketch = initReport(basis({ sketch: COMPILE_SKETCH }));
    const plan = sketchPlan(basis({ sketch: COMPILE_SKETCH }));
    expect(withSketch.items.map((entry) => entry.key))
      .toEqual(["pages", "softFunctions", "effects", "hardConnections", "components", "orderText", "sketch"]);
    expect(item(withSketch, "pages")).toMatchObject({ outcome: "fits", requested: 2 });
    expect(item(withSketch, "softFunctions")).toMatchObject({ outcome: "fits", requested: plan.dossierIds.length });
    expect(plan.dossierIds.length).toBeGreaterThan(0);
    expect(item(withSketch, "hardConnections")).toMatchObject({ outcome: "deferred", ids: ["payments"] });
    expect(item(withSketch, "effects")).toMatchObject({ requested: sketchCapacityInput(COMPILE_SKETCH).effects.length });
    expect(item(withSketch, "components")).toMatchObject({ outcome: "fits", requested: 2 });
    const sketchItem = item(withSketch, "sketch");
    expect(sketchItem.customerText).toMatch(/^Skissen följer med i bygget: sidorna, sektionerna och delarna i skissens ordning/);
    // Every finding of the plan besides pages, functions and connections is in the text.
    for (const finding of plan.report.filter((entry) => !["pages", "functions", "connections"].includes(entry.key))) {
      expect(sketchItem.customerText).toContain(finding.customerText);
    }
    expect(withSketch.items.some((entry) => /följer inte med/.test(entry.customerText))).toBe(false);
    // The fixture's «Bokningsförfrågan» (booking-request) is not in the catalogue: the plan refuses, so the confirmation does.
    expect(plan.rejects).toBe(true);
    expect(sketchItem).toMatchObject({ outcome: "rejected", ids: ["booking-request"] });
    expect(capacityRejects(withSketch)).toBe(true);
    // A basis without a sketch has no sketch item and needs no plan.
    expect(evaluatePreparationCapacity(basis(), "init-choices").items.some((entry) => entry.key === "sketch")).toBe(false);
    expect(() => evaluatePreparationCapacity(basis({ sketch: COMPILE_SKETCH }), "init-choices")).toThrow(/plan/);
  });

  // Review F1: #2251's requirements block and this PR's sketch order, both at once.
  it("counts the requirements with the sketch order for the init start, and the sketch order for the agent order", () => {
    const requirements = { goals: ["Fler bokningar"], tone: "Varm", include: ["Prislista"], exclude: ["Blogg"] };
    const both = basis({ prompt: "Kort", requirements, sketch: COMPILE_SKETCH });
    const compiled = sketchCapacityInput(COMPILE_SKETCH).orderChars!;
    expect(compiled).toBeGreaterThan(preparedOrderText(both).length);
    const plan = sketchPlan(both);
    expect(item(initReport(both), "orderText").requested).toBe(sketchStartChars({
      customer: preparedOrderText(both).length, routeLine: plan.routeLineChars, order: plan.orderChars, seeds: 0,
    }));
    expect(item(evaluatePreparationCapacity(both, "agent-order"), "orderText").requested).toBe(compiled);
    const longPrompt = basis({ prompt: "y".repeat(compiled + 10), requirements, sketch: COMPILE_SKETCH });
    expect(item(evaluatePreparationCapacity(longPrompt, "agent-order"), "orderText").requested).toBe(compiled + 10);
    expect(item(initReport(longPrompt), "orderText").requested).toBe(initOrderChars(longPrompt));
  });

  // S4: the start's ceiling is held at confirmation, with the seeds reserved; nothing is cut.
  it("refuses at confirmation an init start whose text, sketch order and seeds pass the ceiling", () => {
    const near = basis({ prompt: "z".repeat(MAX_CHAT_MESSAGE_CHARS - 10), sketch: COMPILE_SKETCH });
    const report = initReport(near);
    expect(item(report, "orderText")).toMatchObject({ outcome: "rejected", limit: MAX_CHAT_MESSAGE_CHARS });
    expect(item(report, "orderText").customerText).toMatch(/^Byggordern från skissen blir \d+ tecken/);
    expect(capacityRejects(report)).toBe(true);
    // The same text without a sketch fits, as before.
    expect(item(evaluatePreparationCapacity(basis({ prompt: near.prompt }), "init-choices"), "orderText").outcome).toBe("fits");
  });

  it("gives the same report as before for a basis without a sketch", () => {
    for (const transport of ["init-choices", "agent-order"] as const) {
      const report = evaluatePreparationCapacity(basis(), transport);
      expect(report.items.every((entry) => entry.outcome === "fits")).toBe(true);
      expect(item(report, "orderText").requested).toBe(basis().prompt.length);
    }
  });
});
