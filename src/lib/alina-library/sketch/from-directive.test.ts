import { describe, expect, it } from "vitest";
import type { LibraryBuildDirective, LibraryDirectiveStep } from "../contract";
import { directiveToSketchOps } from "./from-directive";
import { SKETCH_LIMITS } from "./model";
import { applySketchOps } from "./operations";
import { BASE_OPS, buildSketch, deepFreeze } from "./test-helpers";

// p1 Hero (p2 Logotyper) and p3 Meny on /, /kontakt with p4 Kontaktformulär.
const SKETCH = deepFreeze(buildSketch(BASE_OPS, "Kafé Linnea"));

function step(patch: Partial<LibraryDirectiveStep> & { action?: LibraryDirectiveStep["target"]["action"]; placement?: string; route?: string }): LibraryDirectiveStep {
  const { action = "add", placement = "Startsidan, sist", route = "/", ...rest } = patch;
  return {
    target: { route, placement, action },
    source: null,
    instruction: "Add a pricing table.",
    adaptations: [],
    dependencies: [],
    facts: null,
    part: null,
    effects: [],
    ...rest,
  };
}

function directive(steps: LibraryDirectiveStep[], patch: Partial<LibraryBuildDirective> = {}): LibraryBuildDirective {
  return { version: 1, summary: "Alinas förslag.", steps, design: { notes: null, preset: null }, deferred: [], sketchRevision: null, ...patch };
}

function applied(result: ReturnType<typeof directiveToSketchOps>) {
  const out = applySketchOps(SKETCH, result.ops, "customer");
  expect(out.failed).toBeNull();
  return out.sketch;
}

describe("directiveToSketchOps: one way for Alina's text", () => {
  it("adds a section next to the section the placement names, or a component inside it", () => {
    const result = directiveToSketchOps(directive([
      step({ source: { registry: "@shadcn", name: "pricing-01" }, placement: "Startsidan, efter menyn" }),
      step({ instruction: "A row of happy guests", placement: "Startsidan, i sektionen Hero", effects: ["marquee"] }),
      step({ route: "/kontakt", instruction: "Opening hours: weekdays and weekends.", placement: "Kontakt, under Kontaktformulär" }),
      step({ instruction: "A short intro", placement: "Startsidan, före Meny" }),
      step({ instruction: "Footer note", placement: "Startsidan, sist" }),
    ]), SKETCH);
    expect(result.unmapped).toEqual([]);
    expect(result.ops).toEqual([
      { op: "add_part", kind: "section", title: "Pricing 01", route: "/", after: "p3", source: { registry: "@shadcn", name: "pricing-01" }, effects: [], note: "Add a pricing table." },
      { op: "add_part", kind: "component", title: "A row of happy guests", parentId: "p1", source: null, effects: [{ id: "marquee", origin: "added" }], note: "A row of happy guests" },
      { op: "add_part", kind: "section", title: "Opening hours", route: "/kontakt", after: "p4", source: null, effects: [], note: "Opening hours: weekdays and weekends." },
      { op: "add_part", kind: "section", title: "A short intro", route: "/", after: "p1", source: null, effects: [], note: "A short intro" },
      { op: "add_part", kind: "section", title: "Footer note", route: "/", source: null, effects: [], note: "Footer note\nPlacering (Alina): Startsidan, sist" },
    ]);
    const sketch = applied(result);
    expect(sketch.parts.filter((part) => part.kind === "section" && part.route === "/").map((part) => part.title))
      .toEqual(["Hero", "A short intro", "Meny", "Pricing 01", "Footer note"]);
    expect(sketch.parts.find((part) => part.title === "A row of happy guests")).toMatchObject({ parentId: "p1" });
  });

  it("puts an effect on the named part, or on the section the placement names, or on the whole site", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "effect", part: "p3", effects: ["scroll-reveal"], instruction: "Fade the menu in." }),
      step({ action: "effect", effects: ["scroll-parallax"], placement: "Startsidan, på Hero", instruction: "Parallax on the hero image." }),
      step({ action: "effect", route: "*", effects: ["smooth-scroll"], placement: "Hela sajten", instruction: "Smooth scrolling." }),
    ]), SKETCH);
    expect(result.unmapped).toEqual([]);
    expect(result.ops).toEqual([
      { op: "set_effect", partId: "p3", effect: "scroll-reveal", enabled: true },
      { op: "update_part", id: "p3", note: "Fade the menu in." },
      { op: "add_part", kind: "effect", title: "Parallax", parentId: "p1", effects: [{ id: "scroll-parallax" }], note: "Parallax on the hero image." },
      { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }], note: "Smooth scrolling." },
    ]);
    const sketch = applied(result);
    expect(sketch.parts.find((part) => part.id === "p3")!.effects.map((effect) => effect.id)).toEqual(["scroll-reveal"]);
  });

  it("adds a function only from a structured capability id, never from the words", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "capability", capabilityId: "gallery-lightbox", placement: "Startsidan, i Meny", instruction: "Bildvisare för rätterna." }),
      step({ action: "capability", instruction: "Add the booking form (capability: booking-request)." }),
    ]), SKETCH);
    expect(result.ops).toEqual([
      { op: "add_part", kind: "capability", title: "Bildvisare för rätterna", capabilityId: "gallery-lightbox", parentId: "p3", source: null, effects: [], note: "Bildvisare för rätterna." },
    ]);
    expect(result.unmapped).toEqual([{ step: 2, reason: "Steget säger inte vilken funktion det gäller. Välj funktionen i skissen; en fri text lägger aldrig till en funktion." }]);
  });

  it("changes a named part on replace and restyle", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "replace", part: "p1", source: { registry: "@shadcn", name: "hero-02" }, instruction: "Use the split hero." }),
      step({ action: "restyle", part: "p3", instruction: "Warmer colours.", adaptations: ["Byt till terrakotta"] }),
    ]), SKETCH);
    expect(result.unmapped).toEqual([]);
    expect(result.ops).toEqual([
      { op: "update_part", id: "p1", note: "Use the split hero.", source: { registry: "@shadcn", name: "hero-02" } },
      { op: "update_part", id: "p3", note: "Warmer colours.\nAnpassa: Byt till terrakotta" },
    ]);
    expect(applied(result).parts.find((part) => part.id === "p1")!.source).toEqual({ registry: "@shadcn", name: "hero-02" });
  });

  it("lists an unknown part, an unknown page, an unknown effect and a missing target, with Swedish reasons", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "replace", part: "p99" }),
      step({ route: "/priser" }),
      step({ action: "effect", part: "p3", effects: ["wobble"] }),
      step({ action: "restyle" }),
      step({ action: "effect", effects: ["scroll-parallax"], placement: "Någonstans" }),
    ]), SKETCH);
    expect(result.ops).toEqual([]);
    expect(result.unmapped).toEqual([
      { step: 1, reason: "Delen p99 finns inte på skissen." },
      { step: 2, reason: "Sidan /priser finns inte på skissen. Lägg till sidan först." },
      { step: 3, reason: "Effekten wobble finns inte bland skissens effekter." },
      { step: 4, reason: "Steget säger inte vilken del på skissen som ska ändras." },
      { step: 5, reason: "Steget säger inte vilken sektion effekten ska ligga på." },
    ]);
  });

  it("lists an instruction longer than a note holds, whole and never cut", () => {
    const long = "x".repeat(SKETCH_LIMITS.noteChars + 1);
    const result = directiveToSketchOps(directive([step({ instruction: long }), step({})]), SKETCH);
    expect(result.unmapped).toEqual([{
      step: 1,
      reason: `Anteckningen blir ${SKETCH_LIMITS.noteChars + 1} tecken, och en anteckning på skissen rymmer högst ${SKETCH_LIMITS.noteChars}. Korta instruktionen eller dela upp steget.`,
    }]);
    expect(result.ops).toHaveLength(1);
    // The adaptations and packages count too.
    const near = "y".repeat(SKETCH_LIMITS.noteChars - 5);
    expect(directiveToSketchOps(directive([step({ instruction: near, dependencies: ["motion"] })]), SKETCH).unmapped).toHaveLength(1);
  });

  it("lists a step the sketch's own rules refuse, and keeps the steps after it", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "effect", part: "p3", effects: ["smooth-scroll"], instruction: "Smooth." }),
      step({}),
    ]), SKETCH);
    expect(result.unmapped).toHaveLength(1);
    expect(result.unmapped[0].step).toBe(1);
    expect(result.ops).toHaveLength(1);
    applied(result);
  });

  it("adds the deferred connections and the design tokens, and lists what the sketch cannot hold", () => {
    const result = directiveToSketchOps(directive([], {
      deferred: [
        { title: "Betalning", capabilityId: "payments", reason: "Kräver konto." },
        { title: "Något annat", capabilityId: null, reason: "Kräver konto." },
      ],
      design: { notes: "Varm och lugn.", preset: { primary: "#0f766e", mode: "dark", shadow: "soft" } },
    }), SKETCH);
    expect(result.ops).toEqual([
      { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true },
      { op: "set_tokens", tokens: { primary: "#0f766e", mode: "dark" } },
    ]);
    expect(result.unmapped).toEqual([
      { step: 0, reason: "Kopplingen «Något annat» säger inte vilken funktion det gäller. Lägg till den i skissen." },
      { step: 0, reason: "Designvalet «shadow» finns inte på skissen. Ändra stilen i skissen." },
      { step: 0, reason: "Alinas designanteckning följer inte med av sig själv: «Varm och lugn.». Ändra stilen i skissen." },
    ]);
    const sketch = applied(result);
    expect(sketch.tokens).toMatchObject({ primary: "#0f766e", mode: "dark" });
    expect(sketch.parts.find((part) => part.capabilityId === "payments")).toMatchObject({ hard: true });
  });

  it("is pure and returns no operations for an empty directive", () => {
    expect(directiveToSketchOps(directive([]), SKETCH)).toEqual({ ops: [], labels: [], unmapped: [] });
  });
});

// S6: no part of a step is dropped without a row in `unmapped` or a note on the part.
describe("directiveToSketchOps: nothing dropped silently (S6)", () => {
  it("keeps an effect step's instruction on the part's note, after what the note already says", () => {
    const noted = applySketchOps(SKETCH, [{ op: "update_part", id: "p3", note: "Kundens önskan: lugnt." }], "customer").sketch;
    const result = directiveToSketchOps(directive([
      step({ action: "effect", part: "p3", effects: ["scroll-reveal"], instruction: "Fade the menu in slowly." }),
    ]), noted);
    expect(result.unmapped).toEqual([]);
    expect(result.ops).toContainEqual({ op: "update_part", id: "p3", note: "Kundens önskan: lugnt.\nFade the menu in slowly." });
    // A note that would grow over the limit is listed, never cut.
    const full = applySketchOps(SKETCH, [{ op: "update_part", id: "p3", note: "z".repeat(SKETCH_LIMITS.noteChars - 3) }], "customer").sketch;
    const over = directiveToSketchOps(directive([step({ action: "effect", part: "p3", effects: ["scroll-reveal"], instruction: "Fade in." })]), full);
    expect(over.ops).toEqual([]);
    expect(over.unmapped).toEqual([{ step: 1, reason: expect.stringContaining("Anteckningen blir") }]);
  });

  it("puts a capability step's effects on the function part", () => {
    const result = directiveToSketchOps(directive([
      step({ action: "capability", capabilityId: "gallery-lightbox", placement: "Startsidan, i Meny", effects: ["hover-motion"], instruction: "Bildvisare." }),
    ]), SKETCH);
    expect(result.unmapped).toEqual([]);
    expect(applied(result).parts.find((part) => part.capabilityId === "gallery-lightbox")!.effects.map((effect) => effect.id))
      .toEqual(["hover-motion"]);
  });

  it("lists a function id on an add step: the part is added, the function is not", () => {
    const result = directiveToSketchOps(directive([
      step({ instruction: "Prislista", capabilityId: "payments", placement: "Startsidan, efter Meny" }),
    ]), SKETCH);
    expect(result.ops).toHaveLength(1);
    expect(result.ops[0]).not.toHaveProperty("capabilityId");
    expect(result.unmapped).toEqual([{
      step: 1,
      reason: "Funktionen payments kom inte med när delen lades till. Lägg till funktionen som ett eget val i skissen.",
    }]);
  });

  it("adds replace and restyle notes after the part's own note, and lists a component a restyle cannot swap", () => {
    const noted = applySketchOps(SKETCH, [{ op: "update_part", id: "p1", note: "Kundens bild ska vara kvar." }], "customer").sketch;
    const result = directiveToSketchOps(directive([
      step({ action: "restyle", part: "p1", source: { registry: "@shadcn", name: "hero-02" }, instruction: "Warmer colours." }),
    ]), noted);
    expect(result.ops).toEqual([{ op: "update_part", id: "p1", note: "Kundens bild ska vara kvar.\nWarmer colours." }]);
    expect(result.unmapped).toEqual([{
      step: 1,
      reason: "En stiländring byter inte komponent: «Hero 02» kom inte med. Byt komponenten i skissen.",
    }]);
  });

  it("keeps placement words that name no section in the note", () => {
    const result = directiveToSketchOps(directive([
      step({ instruction: "Öppettider", placement: "Längst ner, nära kartan" }),
    ]), SKETCH);
    expect(result.unmapped).toEqual([]);
    expect(result.ops[0]).toMatchObject({ note: "Öppettider\nPlacering (Alina): Längst ner, nära kartan" });
  });

  it("lists what each operation does for the customer before the click (S7)", () => {
    const result = directiveToSketchOps(directive([
      step({ instruction: "Öppettider", placement: "Startsidan, efter Meny" }),
      step({ action: "effect", part: "p3", effects: ["scroll-reveal"], instruction: "Fade in." }),
    ]), SKETCH);
    expect(result.labels).toHaveLength(result.ops.length);
    for (const label of result.labels) expect(label.trim().length).toBeGreaterThan(0);
  });
});
