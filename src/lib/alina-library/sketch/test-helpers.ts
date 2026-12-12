import type { LibrarySketch, SketchOp } from "./model";
import { applySketchOps, createEmptySketch } from "./operations";

/** Builds a sketch from operations and fails loudly when one is refused. Test-only helper. */
export function buildSketch(ops: SketchOp[], name = "Testbolaget"): LibrarySketch {
  const result = applySketchOps(createEmptySketch(name), ops, "alina");
  if (result.failed) throw new Error(`op ${result.failed.index} refused: ${result.failed.reason}`);
  return result.sketch;
}

export function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/** Start page with a hero (p1) holding a logo row (p2), a menu section (p3), and a contact page with one section (p4). */
export const BASE_OPS: SketchOp[] = [
  { op: "add_part", kind: "section", title: "Hero", slot: "start", source: { registry: "@shadcn", name: "hero-01" } },
  { op: "add_part", kind: "component", title: "Logotyper", parentId: "p1", source: { registry: "@magicui", name: "marquee" }, effects: [{ id: "marquee", origin: "source" }] },
  { op: "add_part", kind: "section", title: "Meny", slot: "utbud" },
  { op: "add_route", path: "/kontakt", title: "Kontakt" },
  { op: "add_part", kind: "section", title: "Kontaktformulär", route: "/kontakt", slot: "kontakt" },
];

/** Two pages, children, every kind of effect, soft and hard functions, part and site tokens. */
export const COMPILE_SKETCH = buildSketch([
  ...BASE_OPS, // p1 Hero (p2 Logotyper, marquee in its code), p3 Meny, /kontakt p4
  { op: "add_part", kind: "chart", title: "Öppettider i siffror", parentId: "p3" }, // p5
  { op: "add_part", kind: "modal", title: "Allergener", parentId: "p3", note: "Visa när man klickar på en rätt" }, // p6
  { op: "set_effect", partId: "p2", effect: "marquee", enabled: false },
  { op: "add_part", kind: "effect", title: "Parallax", parentId: "p1", effects: [{ id: "scroll-parallax", level: 0.4 }] }, // p7
  { op: "set_effect", partId: "p3", effect: "scroll-reveal", enabled: true },
  { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }] }, // p8
  { op: "add_part", kind: "capability", title: "Bokningsförfrågan", capabilityId: "booking-request", parentId: "p4" }, // p9
  { op: "add_part", kind: "capability", title: "Betalning", capabilityId: "payments", hard: true }, // p10
  { op: "add_part", kind: "capability", title: "Sök", capabilityId: "site-search" }, // p11
  { op: "update_part", id: "p5", tokens: { primary: "#ff0000" } },
  { op: "set_tokens", tokens: { primary: "#0f766e", radius: "lg" } },
], "Kafé Linnea");
