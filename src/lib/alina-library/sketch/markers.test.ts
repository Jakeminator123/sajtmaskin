import { describe, expect, it } from "vitest";
import { createEmptySketch } from "./operations";
import {
  EFFECT_ATTRIBUTE,
  PART_ATTRIBUTE,
  SITE_EFFECTS_PATH,
  ITEM_ATTRIBUTE,
  markerInstructions,
  parseSiteEffectsModule,
  renderSiteEffectsModule,
  setSiteEffectInModule,
  setSiteMotionInModule,
} from "./markers";
import { BASE_OPS, buildSketch } from "./test-helpers";

const sketch = buildSketch([
  ...BASE_OPS, // p2 carries marquee from its code
  { op: "add_part", kind: "component", title: "Omdömen", parentId: "p3", effects: [{ id: "marquee", origin: "source", enabled: false }] }, // p5
  { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: true, level: 0.35 },
  { op: "set_effect", partId: "p1", effect: "hover-motion", enabled: true },
  { op: "add_part", kind: "effect", title: "Mjuk scroll", effects: [{ id: "smooth-scroll" }] }, // p6
]);
const rendered = renderSiteEffectsModule(sketch);

/** The entries as data, read with a regex, never evaluated. */
function entries(content: string) {
  return parseSiteEffectsModule(content)!.entries.map(({ part, effect, enabled, level }) => ({ part, effect, enabled, level }));
}

describe("renderSiteEffectsModule", () => {
  it("writes one entry per line, in sketch order, deterministically", () => {
    expect(renderSiteEffectsModule(sketch)).toBe(rendered);
    expect(rendered).toContain('export const siteEffects = {\n  motion: "moderate",\n  effects: [\n');
    expect(rendered).toContain('    { part: "p1", effect: "scroll-parallax", enabled: true, level: 0.35 },\n');
    expect(entries(rendered)).toEqual([
      { part: "p1", effect: "scroll-parallax", enabled: true, level: 0.35 },
      { part: "p1", effect: "hover-motion", enabled: true, level: null },
      { part: "p2", effect: "marquee", enabled: true, level: null },
      { part: "p5", effect: "marquee", enabled: false, level: null },
      { part: "p6", effect: "smooth-scroll", enabled: true, level: null },
    ]);
    expect(rendered).toContain("export function effectEnabled(part: string, effect: string): boolean {");
    expect(rendered).toContain('if (motion === "off") return false;');
    expect(rendered).toContain("export function effectLevel(part: string, effect: string, fallback: number): number {");
  });

  it("writes a strength the line reader accepts, also for a number the operations would never store", () => {
    const tiny = structuredClone(sketch);
    tiny.parts.find((part) => part.id === "p1")!.effects[0].level = 1e-7;
    tiny.parts.find((part) => part.id === "p2")!.effects[0].level = 0.3333333;
    const content = renderSiteEffectsModule(tiny);
    expect(entries(content).slice(0, 3)).toEqual([
      { part: "p1", effect: "scroll-parallax", enabled: true, level: 0 },
      { part: "p1", effect: "hover-motion", enabled: true, level: null },
      { part: "p2", effect: "marquee", enabled: true, level: 0.33 },
    ]);
    expect(setSiteEffectInModule(content, "p1", "scroll-parallax", false)?.changed).toBe(1);
  });

  it("writes an empty list for a sketch without effects", () => {
    const empty = renderSiteEffectsModule(createEmptySketch());
    expect(parseSiteEffectsModule(empty)).toMatchObject({ motion: "moderate", entries: [] });
  });
});

describe("setSiteEffectInModule", () => {
  it("switches one effect on one part with a single line edit", () => {
    const result = setSiteEffectInModule(rendered, "p1", "scroll-parallax", false)!;
    expect(result.changed).toBe(1);
    const before = rendered.split("\n");
    const after = result.content.split("\n");
    expect(after.filter((line, index) => line !== before[index])).toEqual([
      '    { part: "p1", effect: "scroll-parallax", enabled: false, level: 0.35 },',
    ]);
    expect(entries(result.content)[0]).toEqual({ part: "p1", effect: "scroll-parallax", enabled: false, level: 0.35 });
  });

  it("switches an effect on every part that carries it", () => {
    const result = setSiteEffectInModule(rendered, null, "marquee", false)!;
    expect(result.changed).toBe(1);
    expect(entries(result.content).filter((entry) => entry.effect === "marquee").every((entry) => !entry.enabled)).toBe(true);
    const back = setSiteEffectInModule(result.content, null, "marquee", true)!;
    expect(back.changed).toBe(2);
    expect(parseSiteEffectsModule(back.content)).not.toBeNull();
  });

  it("changes nothing when no entry matches", () => {
    expect(setSiteEffectInModule(rendered, "p9", "marquee", false)).toEqual({ content: rendered, changed: 0 });
    expect(setSiteEffectInModule(rendered, "p1", "scroll-parallax", true)).toEqual({ content: rendered, changed: 0 });
  });

  it("keeps Windows line endings", () => {
    const crlf = rendered.replace(/\n/g, "\r\n");
    const result = setSiteEffectInModule(crlf, "p6", "smooth-scroll", false)!;
    expect(result.changed).toBe(1);
    expect(result.content).toContain('{ part: "p6", effect: "smooth-scroll", enabled: false, level: null },\r\n');
    expect(result.content.split("\r\n")).toHaveLength(crlf.split("\r\n").length);
  });

  it.each([
    ["an unrelated file", "export const x = 1;\n"],
    ["a hand-written entry", rendered.replace('{ part: "p2", effect: "marquee", enabled: true, level: null },', '{ part: "p2", effect: "marquee", enabled: !off, level: null },')],
    ["two entries on one line", rendered.replace(" },\n    { part: \"p1\", effect: \"hover-motion\"", " }, { part: \"p1\", effect: \"hover-motion\"")],
    ["an unknown motion level", rendered.replace('motion: "moderate"', 'motion: "wild"')],
    ["a second siteEffects block", `${rendered}\nexport const siteEffects = {\n`],
    ["a missing closing line", rendered.replace("} as const;", "};")],
  ])("returns null for %s", (_name, content) => {
    expect(setSiteEffectInModule(content, null, "marquee", false)).toBeNull();
    expect(setSiteMotionInModule(content, "off")).toBeNull();
  });
});

describe("setSiteMotionInModule", () => {
  it("sets the site's motion level in place", () => {
    const off = setSiteMotionInModule(rendered, "off")!;
    expect(parseSiteEffectsModule(off)!.motion).toBe("off");
    expect(off.split("\n").filter((line, index) => line !== rendered.split("\n")[index])).toEqual(['  motion: "off",']);
    expect(setSiteMotionInModule(off, "lively")).toContain('  motion: "lively",');
    expect(setSiteMotionInModule(rendered, "moderate")).toBe(rendered);
    expect(setSiteMotionInModule(rendered, "wild" as never)).toBeNull();
  });
});

describe("markerInstructions", () => {
  it("names the attributes, the rendered and the gate", () => {
    const text = markerInstructions();
    for (const needle of [PART_ATTRIBUTE, ITEM_ATTRIBUTE, EFFECT_ATTRIBUTE, SITE_EFFECTS_PATH, "effectEnabled(", "effectLevel(", '"@/lib/site-effects"', "prefers-reduced-motion", "Never delete"]) {
      expect(text).toContain(needle);
    }
    expect(SITE_EFFECTS_PATH).toBe("lib/site-effects.ts");
  });
});
