import { describe, expect, it } from "vitest";
import { SKETCH_LIMITS, type SketchOp } from "./model";
import {
  applySketchOp,
  applySketchOps,
  canonicalizeParts,
  createEmptySketch,
  sketchChildren,
  sketchPart,
  sketchRouteLooseParts,
  sketchRouteSections,
  sketchSiteParts,
} from "./operations";
import { BASE_OPS, buildSketch, deepFreeze } from "./test-helpers";

const ids = (parts: { id: string }[]) => parts.map((part) => part.id);

function applyOk(sketch: ReturnType<typeof createEmptySketch>, op: SketchOp, by: "alina" | "customer" = "alina") {
  const result = applySketchOp(sketch, op, by);
  if (!result.ok) throw new Error(result.reason);
  return result;
}

describe("createEmptySketch", () => {
  it("starts with the start page, default tokens and nothing else", () => {
    expect(createEmptySketch()).toEqual({
      version: 1,
      name: "",
      routes: [{ path: "/", title: "Startsida" }],
      parts: [],
      tokens: {
        mode: "light", primary: null, accent: null, background: null, radius: null,
        fontHeading: null, fontBody: null, density: null, motion: "moderate",
      },
      revision: 0,
      nextPartNumber: 1,
      log: [],
    });
    expect(createEmptySketch("  Kafé   Linnea ").name).toBe("Kafé Linnea");
  });
});

describe("applySketchOp", () => {
  it("adds routes and parts, bumps the revision and logs a Swedish line per operation", () => {
    const sketch = buildSketch(BASE_OPS);
    expect(sketch.revision).toBe(BASE_OPS.length);
    expect(sketch.nextPartNumber).toBe(5);
    expect(sketch.routes).toEqual([{ path: "/", title: "Startsida" }, { path: "/kontakt", title: "Kontakt" }]);
    expect(sketch.log.map((entry) => entry.label)).toEqual([
      "Lade till sektionen «Hero» på sidan «Startsida»",
      "Lade till komponenten «Logotyper» i «Hero»",
      "Lade till sektionen «Meny» på sidan «Startsida»",
      "Lade till sidan «Kontakt» (/kontakt)",
      "Lade till sektionen «Kontaktformulär» på sidan «Kontakt»",
    ]);
    expect(sketch.log.map((entry) => entry.revision)).toEqual([1, 2, 3, 4, 5]);
    expect(sketchPart(sketch, "p2")).toMatchObject({ kind: "component", route: "/", parentId: "p1", addedBy: "alina" });
    expect(sketchPart(sketch, "p9")).toBeNull();
  });

  it("keeps parts in canonical order: routes, sections with their children, loose parts, site parts last", () => {
    const sketch = buildSketch([
      { op: "add_route", path: "/priser", title: "Priser" },
      { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }, // p1, site
      { op: "add_part", kind: "section", title: "Prislista", route: "/priser" }, // p2
      { op: "add_part", kind: "section", title: "Hero" }, // p3 on /
      { op: "add_part", kind: "chart", title: "Diagram", parentId: "p2" }, // p4 in p2
      { op: "add_part", kind: "capability", title: "Formulär", capabilityId: "contact-form", route: "/priser" }, // p5 loose
      { op: "add_part", kind: "component", title: "Knapp", parentId: "p3" }, // p6 in p3
      { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }] }, // p7 site
    ]);
    expect(ids(sketch.parts)).toEqual(["p3", "p6", "p2", "p4", "p5", "p1", "p7"]);
    expect(ids(sketchRouteSections(sketch, "/priser"))).toEqual(["p2"]);
    expect(ids(sketchChildren(sketch, "p2"))).toEqual(["p4"]);
    expect(ids(sketchRouteLooseParts(sketch, "/priser"))).toEqual(["p5"]);
    expect(ids(sketchSiteParts(sketch))).toEqual(["p1", "p7"]);
  });

  it("places a new section first, last, after a section, or after the section of a child", () => {
    let sketch = buildSketch(BASE_OPS);
    sketch = applyOk(sketch, { op: "add_part", kind: "section", title: "Först", after: "start" }).sketch; // p5
    sketch = applyOk(sketch, { op: "add_part", kind: "section", title: "Efter hero", after: "p2" }).sketch; // p6 after p1
    sketch = applyOk(sketch, { op: "add_part", kind: "section", title: "Sist", after: "end" }).sketch; // p7
    expect(ids(sketchRouteSections(sketch, "/"))).toEqual(["p5", "p1", "p6", "p3", "p7"]);
    expect(ids(sketch.parts).slice(0, 6)).toEqual(["p5", "p1", "p2", "p6", "p3", "p7"]);
  });

  it("places a child first in its section, or after a sibling", () => {
    let sketch = buildSketch(BASE_OPS);
    const first = applyOk(sketch, { op: "add_part", kind: "modal", title: "Ruta", parentId: "p1", after: "start" });
    expect(first.label).toBe("Lade till modalen «Ruta» i «Hero» först");
    sketch = first.sketch; // p5
    sketch = applyOk(sketch, { op: "add_part", kind: "chart", title: "Siffror", parentId: "p1", after: "p5" }).sketch; // p6
    sketch = applyOk(sketch, { op: "add_part", kind: "component", title: "Knapp", parentId: "p1", after: "p1" }).sketch; // p7 first
    expect(ids(sketchChildren(sketch, "p1"))).toEqual(["p7", "p5", "p6", "p2"]);
  });

  it("never reuses an id", () => {
    let sketch = buildSketch([{ op: "add_part", kind: "section", title: "Hero" }]);
    sketch = applyOk(sketch, { op: "remove_part", id: "p1" }).sketch;
    sketch = applyOk(sketch, { op: "add_part", kind: "section", title: "Ny hero" }).sketch;
    expect(ids(sketch.parts)).toEqual(["p2"]);
    expect(sketch.nextPartNumber).toBe(3);
  });

  it("removes a section with everything in it and reports what went", () => {
    const sketch = buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "effect", title: "Parallax", parentId: "p1", effects: [{ id: "scroll-parallax" }] }, // p5
    ]);
    const result = applyOk(sketch, { op: "remove_part", id: "p1" }, "customer");
    expect(result.removed).toEqual(["p1", "p2", "p5"]);
    expect(result.label).toBe("Tog bort sektionen «Hero» och 2 delar i den");
    expect(ids(result.sketch.parts)).toEqual(["p3", "p4"]);
    expect(result.sketch.log.at(-1)).toMatchObject({ by: "customer" });
  });

  it("removes a page with its parts; the start page stays", () => {
    const sketch = buildSketch([...BASE_OPS, { op: "add_part", kind: "component", title: "Karta", parentId: "p4" }]);
    const result = applyOk(sketch, { op: "remove_route", path: "/kontakt" });
    expect(result.removed).toEqual(["p4", "p5"]);
    expect(result.label).toBe("Tog bort sidan «Kontakt» (/kontakt) med 2 delar");
    expect(result.sketch.routes).toEqual([{ path: "/", title: "Startsida" }]);
    expect(applySketchOp(sketch, { op: "remove_route", path: "/" }, "alina")).toMatchObject({ ok: false, reason: "Startsidan kan inte tas bort." });
  });

  it("moves a section with its children, and a child within its section", () => {
    let sketch = buildSketch([...BASE_OPS, { op: "add_part", kind: "component", title: "Knapp", parentId: "p1" }]); // p5
    const moved = applyOk(sketch, { op: "move_part", id: "p1", after: "p3" });
    expect(moved.label).toBe("Flyttade «Hero» efter «Meny»");
    expect(ids(moved.sketch.parts)).toEqual(["p3", "p1", "p2", "p5", "p4"]);
    sketch = moved.sketch;
    const child = applyOk(sketch, { op: "move_part", id: "p5", after: "start" });
    expect(child.label).toBe("Flyttade «Knapp» först");
    expect(ids(sketchChildren(child.sketch, "p1"))).toEqual(["p5", "p2"]);
    expect(applyOk(child.sketch, { op: "move_part", id: "p5", after: "end" }).label).toBe("Flyttade «Knapp» sist");
  });

  it("updates a part; a new source drops the effects read from the old code", () => {
    const sketch = buildSketch([
      ...BASE_OPS,
      { op: "set_effect", partId: "p2", effect: "hover-motion", enabled: true },
    ]);
    const result = applyOk(sketch, {
      op: "update_part",
      id: "p2",
      title: "  Kundlogotyper ",
      note: "Bara svartvita",
      source: { registry: "@magicui", name: "logo-cloud" },
      tokens: { primary: "#112233", radius: "sm" },
    });
    expect(result.label).toBe("Ändrade «Kundlogotyper»: namn, anteckning, källa och stil");
    const part = sketchPart(result.sketch, "p2")!;
    expect(part).toMatchObject({ title: "Kundlogotyper", note: "Bara svartvita", tokens: { primary: "#112233", radius: "sm" } });
    expect(part.effects.map((effect) => `${effect.id}:${effect.origin}`)).toEqual(["hover-motion:added"]);
    const cleared = applyOk(result.sketch, { op: "update_part", id: "p2", tokens: { primary: null } });
    expect(sketchPart(cleared.sketch, "p2")!.tokens).toEqual({ radius: "sm" });
  });

  it("switches one effect, every carrier of an effect, adds a new one and clamps the level", () => {
    let sketch = buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "component", title: "Omdömen", parentId: "p3", effects: [{ id: "marquee", origin: "source" }] }, // p5
    ]);
    const all = applyOk(sketch, { op: "set_effect", partId: null, effect: "marquee", enabled: false });
    expect(all.label).toBe("Stängde av «Rullande rad» på 2 delar");
    expect(all.sketch.parts.flatMap((part) => part.effects).every((effect) => !effect.enabled)).toBe(true);
    sketch = all.sketch;

    const added = applyOk(sketch, { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true, level: 1.7 });
    expect(added.label).toBe("Lade till «Parallax» på «Hero», styrka 100 %");
    expect(sketchPart(added.sketch, "p1")!.effects).toEqual([{ id: "scroll-parallax", enabled: true, level: 1, origin: "added" }]);

    const lower = applyOk(added.sketch, { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true, level: -2 });
    expect(lower.label).toBe("Ändrade styrkan för «Parallax» på «Hero», styrka 0 %");
    expect(sketchPart(lower.sketch, "p1")!.effects[0].level).toBe(0);

    const reset = applyOk(lower.sketch, { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: false, level: null });
    expect(reset.label).toBe("Stängde av «Parallax» på «Hero», standardstyrka");
    expect(sketchPart(reset.sketch, "p1")!.effects[0]).toMatchObject({ enabled: false, level: null });

    const keep = applyOk(reset.sketch, { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true });
    expect(keep.label).toBe("Slog på «Parallax» på «Hero»");
  });

  it("sets tokens and refuses a change that changes nothing", () => {
    const sketch = createEmptySketch();
    const result = applyOk(sketch, { op: "set_tokens", tokens: { primary: " #0f766e ", radius: "lg", motion: "off" } });
    expect(result.label).toBe("Ändrade stilen: huvudfärg, rundning och rörelse");
    expect(result.sketch.tokens).toMatchObject({ primary: "#0f766e", radius: "lg", motion: "off" });
    expect(applySketchOp(result.sketch, { op: "set_tokens", tokens: { radius: "lg" } }, "alina")).toMatchObject({ ok: false });
  });

  it("renames the sketch, bumps the revision and logs it; parts and tokens stay", () => {
    const sketch = buildSketch(BASE_OPS);
    const result = applyOk(sketch, { op: "set_name", name: "  Kafé   Linnea " }, "customer");
    expect(result.sketch.name).toBe("Kafé Linnea");
    expect(result.label).toBe("Döpte skissen till «Kafé Linnea»");
    expect(result.removed).toEqual([]);
    expect(result.sketch.revision).toBe(sketch.revision + 1);
    expect(result.sketch.log.at(-1)).toEqual({ revision: sketch.revision + 1, by: "customer", label: "Döpte skissen till «Kafé Linnea»" });
    expect(result.sketch.parts).toBe(sketch.parts);
    expect(result.sketch.tokens).toBe(sketch.tokens);
    expect(applySketchOp(result.sketch, { op: "set_name", name: "Kafé Linnea" }, "customer")).toMatchObject({ ok: false });
  });

  it("caps the log and keeps the newest entries", () => {
    let sketch = createEmptySketch();
    for (let index = 0; index < SKETCH_LIMITS.logEntries + 5; index++) {
      sketch = applyOk(sketch, { op: "set_tokens", tokens: { mode: index % 2 === 0 ? "dark" : "light" } }).sketch;
    }
    expect(sketch.log).toHaveLength(SKETCH_LIMITS.logEntries);
    expect(sketch.log[0].revision).toBe(6);
    expect(sketch.log.at(-1)!.revision).toBe(SKETCH_LIMITS.logEntries + 5);
    expect(sketch.revision).toBe(SKETCH_LIMITS.logEntries + 5);
  });

  it("never mutates its input", () => {
    const sketch = deepFreeze(buildSketch(BASE_OPS));
    const snapshot = JSON.stringify(sketch);
    const ops: SketchOp[] = [
      { op: "add_part", kind: "chart", title: "Siffror", parentId: "p3", after: "start" },
      { op: "move_part", id: "p3", after: "start" },
      { op: "update_part", id: "p1", title: "Ny rubrik", tokens: { accent: "#ff0000" } },
      { op: "set_effect", partId: null, effect: "marquee", enabled: false },
      { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true },
      { op: "set_tokens", tokens: { primary: "#000000" } },
      { op: "remove_part", id: "p1" },
      { op: "remove_route", path: "/kontakt" },
      { op: "add_route", path: "/om-oss", title: "Om oss" },
      { op: "set_name", name: "Nytt namn" },
    ];
    const result = applySketchOps(sketch, ops, "customer");
    expect(result.failed).toBeNull();
    expect(JSON.stringify(sketch)).toBe(snapshot);
    expect(result.sketch).not.toBe(sketch);
  });
});

describe("applySketchOps", () => {
  it("stops at the first refused operation and keeps what was applied before it", () => {
    const result = applySketchOps(createEmptySketch(), [
      { op: "add_part", kind: "section", title: "Hero" },
      { op: "add_part", kind: "chart", title: "Diagram" },
      { op: "add_part", kind: "section", title: "Aldrig" },
    ], "alina");
    expect(result.applied).toEqual([{ label: "Lade till sektionen «Hero» på sidan «Startsida»", removed: [] }]);
    expect(result.failed).toEqual({ index: 1, reason: "Välj vilken sektion diagrammet ska ligga i.", needs: "sections" });
    expect(ids(result.sketch.parts)).toEqual(["p1"]);
    expect(result.sketch.revision).toBe(1);
  });
});

describe("canonicalizeParts", () => {
  it("keeps a part that fits nowhere instead of dropping it", () => {
    const sketch = buildSketch(BASE_OPS);
    const stray = { ...sketch.parts[0], id: "p99", route: "/borta" };
    expect(ids(canonicalizeParts(sketch.routes, [stray, ...sketch.parts]))).toEqual(["p1", "p2", "p3", "p4", "p99"]);
  });
});
