import { describe, expect, it } from "vitest";
import { SKETCH_LIMITS, SKETCH_PHASES, type LibrarySketch, type SketchOp, type SketchPhase } from "./model";
import { applySketchOp, createEmptySketch, sketchPart } from "./operations";
import {
  checkSketchOp,
  normalizeSketchRoutePath,
  sketchBuildReadiness,
  sketchPartPhase,
  sketchPhaseStatus,
} from "./sequence";
import { BASE_OPS, buildSketch } from "./test-helpers";

const empty = createEmptySketch();
const base = buildSketch(BASE_OPS); // p1 Hero (p2 Logotyper inside), p3 Meny, /kontakt with p4

function refused(sketch: LibrarySketch, op: SketchOp): { reason: string; needs: SketchPhase | null } {
  const result = checkSketchOp(sketch, op);
  if (result.ok) throw new Error(`expected a refusal for ${JSON.stringify(op)}`);
  return { reason: result.reason, needs: result.needs };
}

describe("checkSketchOp: refusals", () => {
  const cases: Array<[string, LibrarySketch, SketchOp, SketchPhase | null, RegExp]> = [
    ["component on a page without sections", empty, { op: "add_part", kind: "component", title: "Knapp" }, "sections", /^Lägg först till en sektion på sidan «Startsida» som komponenten ska ligga i\.$/],
    ["chart without a chosen section", base, { op: "add_part", kind: "chart", title: "Diagram" }, "sections", /^Välj vilken sektion diagrammet ska ligga i\.$/],
    ["modal on the whole site", base, { op: "add_part", kind: "modal", title: "Ruta", route: "*" }, "sections", /^Lägg först till en sektion på en sida som modalen ska ligga i\.$/],
    ["component in a component", base, { op: "add_part", kind: "component", title: "Knapp", parentId: "p2" }, "sections", /«Logotyper» är ingen sektion/],
    ["component in a missing section", base, { op: "add_part", kind: "component", title: "Knapp", parentId: "p40" }, "sections", /finns inte på skissen/],
    ["section on a missing page", base, { op: "add_part", kind: "section", title: "Pris", route: "/priser" }, "structure", /Lägg till sidan först/],
    ["section for the whole site", base, { op: "add_part", kind: "section", title: "Pris", route: "*" }, null, /måste ligga på en sida/],
    ["section inside a section", base, { op: "add_part", kind: "section", title: "Pris", parentId: "p1" }, null, /kan inte ligga i en annan sektion/],
    ["parent on another page than asked", base, { op: "add_part", kind: "component", title: "Knapp", parentId: "p4", route: "/" }, null, /ligger på en annan sida/],
    ["effect before any section", empty, { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }] }, "sections", /Effekter kommer efter sektionerna/],
    ["section effect without a section", base, { op: "add_part", kind: "effect", title: "Parallax", effects: [{ id: "scroll-parallax" }] }, "sections", /^Välj sektionen som «Parallax» ska verka på\.$/],
    ["site effect on a section", base, { op: "add_part", kind: "effect", title: "Mjuk", parentId: "p1", effects: [{ id: "smooth-scroll" }] }, null, /gäller hela sajten/],
    ["section and site effect in one part", base, { op: "add_part", kind: "effect", title: "Allt", effects: [{ id: "smooth-scroll" }, { id: "scroll-parallax" }] }, null, /Lägg till dem var för sig/],
    ["either-effect loose on a page", base, { op: "add_part", kind: "effect", title: "Tona", route: "/kontakt", effects: [{ id: "scroll-reveal" }] }, null, /på en sektion eller på hela sajten/],
    ["effect part without an effect", base, { op: "add_part", kind: "effect", title: "Något", parentId: "p1" }, null, /Säg vilken effekt/],
    ["unknown effect id", base, { op: "add_part", kind: "effect", title: "X", parentId: "p1", effects: [{ id: "wobble" as never }] }, null, /ingen känd effekt/],
    ["added site effect on a section", base, { op: "add_part", kind: "section", title: "S", effects: [{ id: "page-transition" }] }, null, /gäller hela sajten/],
    ["same library item twice in a section", base, { op: "add_part", kind: "component", title: "Igen", parentId: "p1", source: { registry: "@magicui", name: "marquee", style: "x" } }, null, /^«@magicui\/marquee» finns redan i sektionen «Hero»\.$/],
    ["the section's own item inside it", base, { op: "add_part", kind: "component", title: "Igen", parentId: "p1", source: { registry: "@shadcn", name: "hero-01" } }, null, /finns redan i sektionen/],
    ["function without an id", base, { op: "add_part", kind: "capability", title: "Bokning" }, null, /Säg vilken funktion/],
    ["slot on a component", base, { op: "add_part", kind: "component", title: "K", parentId: "p1", slot: "faq" }, null, /Bara en sektion/],
    ["unknown slot", base, { op: "add_part", kind: "section", title: "S", slot: "blogg" }, null, /ingen del av planen/],
    ["slot already taken on the page", base, { op: "add_part", kind: "section", title: "S", slot: "start" }, null, /redan en sektion för den delen av planen: «Hero»/],
    ["empty title", base, { op: "add_part", kind: "section", title: "   " }, null, /Ge delen ett namn/],
    ["bad part colour", base, { op: "add_part", kind: "section", title: "S", tokens: { primary: "red; background: url(x)" } }, null, /ingen färg/],
    ["unknown part to remove", base, { op: "remove_part", id: "p40" }, null, /finns inte på skissen/],
    ["move after itself", base, { op: "move_part", id: "p1", after: "p1" }, null, /efter sig själv/],
    ["move a section after its own child", base, { op: "move_part", id: "p1", after: "p2" }, null, /efter sig själv/],
    ["move a section after one on another page", base, { op: "move_part", id: "p1", after: "p4" }, null, /inte på samma sida/],
    ["move a child out of its section", base, { op: "move_part", id: "p2", after: "p3" }, null, /inte i sektionen «Hero»/],
    ["update with nothing new", base, { op: "update_part", id: "p1", title: "Hero" }, null, /^Inget att ändra\.$/],
    ["site effect switched onto a section", base, { op: "set_effect", partId: "p1", effect: "smooth-scroll", enabled: true }, null, /gäller hela sajten/],
    ["no part has the effect", base, { op: "set_effect", partId: null, effect: "three-d", enabled: false }, null, /Ingen del på skissen har «3D»/],
    ["start page removal", base, { op: "remove_route", path: "/" }, null, /Startsidan kan inte tas bort/],
    ["unknown page removal", base, { op: "remove_route", path: "/finns-inte" }, null, /finns inte på skissen/],
    ["bad page address", base, { op: "add_route", path: "/Priser & mer", title: "Priser" }, null, /små bokstäver/],
    ["page twice", base, { op: "add_route", path: "kontakt/", title: "Kontakt" }, null, /finns redan/],
    ["page without a name", base, { op: "add_route", path: "/om", title: " " }, null, /Ge sidan ett namn/],
    ["bad font", base, { op: "set_tokens", tokens: { fontBody: "Inter\"; x" } }, null, /inget typsnitt/],
    ["empty token change", base, { op: "set_tokens", tokens: {} }, null, /Inget att ändra/],
    ["empty sketch name", empty, { op: "set_name", name: "  " }, null, /^Ge skissen ett namn\.$/],
    ["the same sketch name", { ...empty, name: "Kafé Linnea" }, { op: "set_name", name: " Kafé  Linnea " }, null, /^Inget att ändra: skissen heter redan så\.$/],
  ];

  it.each(cases)("%s", (_name, sketch, op, needs, reason) => {
    const result = refused(sketch, op);
    expect(result.needs).toBe(needs);
    expect(result.reason).toMatch(reason);
  });

  it("refuses beyond the limits", () => {
    let sketch = createEmptySketch();
    for (let index = 2; index <= SKETCH_LIMITS.routes; index++) {
      const result = applySketchOp(sketch, { op: "add_route", path: `/sida-${index}`, title: `Sida ${index}` }, "alina");
      if (!result.ok) throw new Error(result.reason);
      sketch = result.sketch;
    }
    expect(refused(sketch, { op: "add_route", path: "/en-till", title: "En till" }).reason).toMatch(/redan 8 sidor/);

    let full = createEmptySketch();
    for (let index = 0; index < SKETCH_LIMITS.sectionsPerRoute; index++) {
      const result = applySketchOp(full, { op: "add_part", kind: "section", title: `S${index}` }, "alina");
      if (!result.ok) throw new Error(result.reason);
      full = result.sketch;
    }
    expect(refused(full, { op: "add_part", kind: "section", title: "En till" }).reason).toMatch(/redan 14 sektioner/);

    let crowded = full;
    while (crowded.parts.length < SKETCH_LIMITS.parts) {
      const result = applySketchOp(crowded, { op: "add_part", kind: "component", title: `K${crowded.parts.length}`, parentId: "p1" }, "alina");
      if (!result.ok) throw new Error(result.reason);
      crowded = result.sketch;
    }
    expect(refused(crowded, { op: "add_part", kind: "capability", title: "F", capabilityId: "contact-form" }).reason).toMatch(/redan 60 delar/);
  });

  it("refuses a duplicate effect on a section or on the site, unless the new part brings its own library item", () => {
    const sketch = buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "effect", title: "Parallax", parentId: "p1", effects: [{ id: "scroll-parallax" }] },
      { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }] },
    ]);
    expect(refused(sketch, { op: "add_part", kind: "effect", title: "Mer", parentId: "p1", effects: [{ id: "scroll-parallax" }] }).reason)
      .toBe("Sektionen «Hero» har redan «Parallax». Slå på eller av den i stället.");
    expect(refused(sketch, { op: "add_part", kind: "effect", title: "Mer", effects: [{ id: "smooth-scroll" }] }).reason)
      .toBe("Hela sajten har redan «Mjuk scroll». Slå på eller av den i stället.");
    expect(checkSketchOp(sketch, {
      op: "add_part", kind: "effect", title: "Partiklar", parentId: "p1",
      source: { registry: "@magicui", name: "particles" }, effects: [{ id: "scroll-parallax", origin: "source" }],
    })).toEqual({ ok: true });
  });

  it("refuses an effect on a connection, which is built later in its own step", () => {
    const reason = "En koppling byggs senare i ett eget steg och kan inte bära effekter. Lägg effekten på en sektion.";
    expect(refused(base, {
      op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true, effects: [{ id: "smooth-scroll" }],
    }).reason).toBe(reason);
    const withPayments = buildSketch([...BASE_OPS, { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }]);
    expect(refused(withPayments, { op: "set_effect", partId: "p5", effect: "smooth-scroll", enabled: true }).reason).toBe(reason);
  });

  it("refuses to take the library item from an effect part that has nothing else to show", () => {
    const sketch = buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "effect", title: "Bakgrund", parentId: "p1", source: { registry: "@magicui", name: "meteors" }, effects: [{ id: "animated-background", origin: "source" }] },
      { op: "add_part", kind: "effect", title: "Parallax", parentId: "p3", source: { registry: "@magicui", name: "parallax" }, effects: [{ id: "scroll-parallax" }] },
    ]);
    expect(refused(sketch, { op: "update_part", id: "p5", source: null }).reason)
      .toBe("Utan sin källa har effekten inget kvar att visa. Ta bort delen i stället.");
    // An effect someone added stays when the item goes, so that part still has something to show.
    expect(checkSketchOp(sketch, { op: "update_part", id: "p6", source: null })).toEqual({ ok: true });
  });

  it("refuses the same function twice in one place but not on another page", () => {
    const sketch = buildSketch([...BASE_OPS, { op: "add_part", kind: "capability", title: "Formulär", capabilityId: "contact-form", parentId: "p4" }]);
    expect(refused(sketch, { op: "add_part", kind: "capability", title: "Igen", capabilityId: "contact-form", parentId: "p4" }).reason)
      .toBe("Funktionen «Formulär» finns redan där.");
    expect(checkSketchOp(sketch, { op: "add_part", kind: "capability", title: "Igen", capabilityId: "contact-form", parentId: "p1" })).toEqual({ ok: true });
  });
});

describe("checkSketchOp: what is allowed", () => {
  it("merges the same effect twice on one part; source origin wins", () => {
    const result = applySketchOp(base, {
      op: "add_part", kind: "component", title: "Kort", parentId: "p3",
      effects: [{ id: "hover-motion", enabled: false }, { id: "hover-motion", level: 0.3, origin: "source" }],
    }, "alina");
    if (!result.ok) throw new Error(result.reason);
    expect(sketchPart(result.sketch, "p5")!.effects).toEqual([{ id: "hover-motion", enabled: false, level: 0.3, origin: "source" }]);
  });

  it("keeps effects read from the code even where an added one would not fit", () => {
    const result = applySketchOp(base, {
      op: "add_part", kind: "section", title: "Med lenis", effects: [{ id: "smooth-scroll", origin: "source" }],
    }, "alina");
    expect(result.ok).toBe(true);
  });

  it("puts a hard function in the connections lane and never blocks it on missing sections", () => {
    const result = applySketchOp(empty, {
      op: "add_part", kind: "capability", title: "Betalning", capabilityId: "Payments", hard: true, route: "/",
    }, "customer");
    if (!result.ok) throw new Error(result.reason);
    expect(result.sketch.parts[0]).toMatchObject({ route: "*", parentId: null, hard: true, capabilityId: "payments" });
    expect(result.label).toBe("Lade till kopplingen «Betalning» på hela sajten");
    expect(sketchBuildReadiness(result.sketch).ready).toBe(false);
  });

  it("lets a soft function sit on the site, on a page or in a section before or after sections", () => {
    expect(checkSketchOp(empty, { op: "add_part", kind: "capability", title: "Sök", capabilityId: "site-search" })).toEqual({ ok: true });
    const page = applySketchOp(base, { op: "add_part", kind: "capability", title: "Karta", capabilityId: "map", route: "/kontakt" }, "alina");
    if (!page.ok) throw new Error(page.reason);
    expect(sketchPart(page.sketch, "p5")).toMatchObject({ route: "/kontakt", parentId: null });
    expect(page.label).toBe("Lade till funktionen «Karta» på sidan «Kontakt»");
  });

  it("puts an either-scope effect part on the whole site when it has no section", () => {
    const result = applySketchOp(base, { op: "add_part", kind: "effect", title: "Tona in", effects: [{ id: "scroll-reveal" }] }, "alina");
    if (!result.ok) throw new Error(result.reason);
    expect(sketchPart(result.sketch, "p5")).toMatchObject({ route: "*", parentId: null });
  });

  it("keeps a title on one line and a note free of control characters", () => {
    const result = applySketchOp(base, {
      op: "add_part", kind: "section", title: "Om\noss\t\u0000här", note: "Rad ett\r\n\u0007Rad  två\n\n",
    }, "alina");
    if (!result.ok) throw new Error(result.reason);
    expect(sketchPart(result.sketch, "p5")).toMatchObject({ title: "Om oss här", note: "Rad ett\nRad två" });
  });

  it("trims and caps titles and notes", () => {
    const result = applySketchOp(base, {
      op: "add_part", kind: "section", title: `  ${"Å".repeat(100)}  `, note: `  ${"n".repeat(700)} `,
    }, "alina");
    if (!result.ok) throw new Error(result.reason);
    const part = sketchPart(result.sketch, "p5")!;
    expect(part.title).toHaveLength(SKETCH_LIMITS.titleChars);
    expect(part.note).toHaveLength(SKETCH_LIMITS.noteChars);
  });

  it("renames the sketch in any phase", () => {
    expect(checkSketchOp(empty, { op: "set_name", name: "Kafé Linnea" })).toEqual({ ok: true });
    expect(checkSketchOp(base, { op: "set_name", name: "Kafé Linnea" })).toEqual({ ok: true });
  });

  it("normalises page addresses", () => {
    expect(normalizeSketchRoutePath("Priser/")).toBe("/priser");
    expect(normalizeSketchRoutePath("//om-oss//team")).toBe("/om-oss/team");
    expect(normalizeSketchRoutePath("/")).toBe("/");
    expect(normalizeSketchRoutePath("/a b")).toBeNull();
    expect(normalizeSketchRoutePath("*")).toBeNull();
  });
});

describe("sketchPhaseStatus", () => {
  const states = (sketch: LibrarySketch) =>
    Object.fromEntries(sketchPhaseStatus(sketch).map((status) => [status.phase, `${status.state}:${status.count}`]));

  it("lists all seven phases in order with labels and hints", () => {
    const statuses = sketchPhaseStatus(empty);
    expect(statuses.map((status) => status.phase)).toEqual([...SKETCH_PHASES]);
    expect(statuses.map((status) => status.label)).toEqual(["Grund", "Sektioner", "Komponenter", "Stil", "Effekter", "Funktioner", "Kopplingar"]);
    expect(statuses.every((status) => status.hint.length > 10)).toBe(true);
  });

  it("opens and completes phases as the sketch grows", () => {
    let sketch = createEmptySketch();
    expect(states(sketch)).toEqual({
      structure: "open:1", sections: "open:0", components: "locked:0", style: "open:0",
      effects: "locked:0", functions: "open:0", connections: "open:0",
    });
    expect(states(createEmptySketch("Kafé Linnea")).structure).toBe("done:1");

    const steps: SketchOp[] = [
      { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true },
      { op: "add_part", kind: "section", title: "Hero" },
      { op: "add_part", kind: "component", title: "Knapp", parentId: "p2" },
      { op: "set_tokens", tokens: { primary: "#0f766e", mode: "dark" } },
      { op: "add_part", kind: "effect", title: "Parallax", parentId: "p2", effects: [{ id: "scroll-parallax", enabled: false }] },
      { op: "add_part", kind: "capability", title: "Formulär", capabilityId: "contact-form", parentId: "p2" },
    ];
    const seen: Record<string, string>[] = [];
    for (const op of steps) {
      const result = applySketchOp(sketch, op, "alina");
      if (!result.ok) throw new Error(result.reason);
      sketch = result.sketch;
      seen.push(states(sketch));
    }
    expect(seen[0]).toMatchObject({ connections: "done:1", components: "locked:0", structure: "open:1" });
    expect(seen[1]).toMatchObject({ structure: "done:1", sections: "done:1", components: "open:0", effects: "open:0" });
    expect(seen[2]).toMatchObject({ components: "done:1" });
    expect(seen[3]).toMatchObject({ style: "done:2" });
    expect(seen[4]).toMatchObject({ effects: "done:1" });
    expect(seen[5]).toMatchObject({ functions: "done:1", connections: "done:1" });
    const effects = sketchPhaseStatus(sketch).find((status) => status.phase === "effects")!;
    expect(effects.hint).toBe("1 effekt, varav 1 avstängd.");
    const style = sketchPhaseStatus(sketch).find((status) => status.phase === "style")!;
    expect(style.hint).toBe("Bestämt: ljust eller mörkt och huvudfärg.");
  });

  it("says when the start page still lacks a section", () => {
    const sketch = buildSketch([
      { op: "add_route", path: "/priser", title: "Priser" },
      { op: "add_part", kind: "section", title: "Lista", route: "/priser" },
    ]);
    expect(sketchPhaseStatus(sketch).find((status) => status.phase === "sections")!.hint).toMatch(/Startsidan har ingen sektion/);
    expect(sketchBuildReadiness(sketch)).toEqual({ ready: false, reason: "Startsidan behöver minst en sektion innan bygget kan starta." });
    expect(sketchBuildReadiness(base)).toEqual({ ready: true, reason: null });
  });
});

describe("sketchPartPhase", () => {
  it("maps every kind to its phase; hard functions to connections", () => {
    const sketch = buildSketch([
      ...BASE_OPS,
      { op: "add_part", kind: "chart", title: "C", parentId: "p1" },
      { op: "add_part", kind: "modal", title: "M", parentId: "p1" },
      { op: "add_part", kind: "effect", title: "E", parentId: "p1", effects: [{ id: "scroll-reveal" }] },
      { op: "add_part", kind: "capability", title: "F", capabilityId: "contact-form" },
      { op: "add_part", kind: "capability", title: "H", capabilityId: "payments", hard: true },
    ]);
    expect(sketch.parts.map((part) => `${part.id}:${sketchPartPhase(part)}`)).toEqual([
      "p1:sections", "p2:components", "p5:components", "p6:components", "p7:effects", "p3:sections", "p4:sections",
      "p8:functions", "p9:connections",
    ]);
  });
});
