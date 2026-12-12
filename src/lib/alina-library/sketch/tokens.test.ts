import { describe, expect, it } from "vitest";
import type { SketchTokens } from "./model";
import { createEmptySketch, sketchPart } from "./operations";
import { BASE_OPS, buildSketch } from "./test-helpers";
import {
  DEFAULT_SKETCH_TOKENS,
  colourLuminance,
  describeSketchTokens,
  isSketchColour,
  isSketchFont,
  readableInk,
  sketchPreviewEffects,
  sketchPreviewTokens,
} from "./tokens";

const LIGHT_INK = "oklch(0.985 0 0)";
const DARK_INK = "oklch(0.205 0 0)";
const tokens = (patch: Partial<SketchTokens>): SketchTokens => ({ ...DEFAULT_SKETCH_TOKENS, ...patch });

describe("colour reading", () => {
  it("reads hex and oklch lightness", () => {
    expect(colourLuminance("#fff")).toBeCloseTo(1, 3);
    expect(colourLuminance("#000000")).toBe(0);
    expect(colourLuminance("oklch(1 0 0)")).toBeCloseTo(1, 2);
    expect(colourLuminance("oklch(0% 0 0)")).toBeCloseTo(0, 5);
    expect(colourLuminance("oklch(0.62 0.19 260 / 80%)")).toBeGreaterThan(0.1);
    expect(colourLuminance("rebeccapurple")).toBeNull();
    expect(colourLuminance("#abcd")).toBeNull();
  });

  it.each([
    ["#ffffff", DARK_INK],
    ["#000", LIGHT_INK],
    ["#0f766e", LIGHT_INK], // teal 700
    ["#facc15", DARK_INK], // yellow 400
    ["oklch(0.97 0.01 90)", DARK_INK],
    ["oklch(0.3 0.1 260)", LIGHT_INK],
  ])("picks the ink with the higher contrast on %s", (colour, ink) => {
    expect(readableInk(colour, "light")).toBe(ink);
  });

  it("accepts CSS colours and font names, and nothing that breaks out of a declaration", () => {
    expect(["#0f766e", "oklch(0.6 0.1 200)", "rgb(10 20 30 / 50%)", "teal"].every(isSketchColour)).toBe(true);
    expect(["", "red;}", "url(x)", "#12", "var(--x)", "a".repeat(65)].some(isSketchColour)).toBe(false);
    expect(isSketchFont("Playfair Display")).toBe(true);
    expect(isSketchFont("Inter\"; x")).toBe(false);
  });
});

describe("sketchPreviewTokens", () => {
  it("gives no entries for undecided tokens", () => {
    expect(sketchPreviewTokens(DEFAULT_SKETCH_TOKENS)).toEqual({ tokens: {}, dark: false });
    expect(sketchPreviewTokens(tokens({ mode: "dark" }))).toEqual({ tokens: {}, dark: true });
  });

  it("writes colours with a readable foreground, the radius and the fonts", () => {
    const result = sketchPreviewTokens(tokens({
      primary: "#0f766e", accent: "#facc15", background: "#111111", radius: "none",
      fontHeading: "Playfair Display", fontBody: "Inter",
    }));
    expect(result.tokens).toEqual({
      "--primary": "#0f766e",
      "--primary-foreground": LIGHT_INK,
      "--accent": "#facc15",
      "--accent-foreground": DARK_INK,
      "--background": "#111111",
      "--foreground": LIGHT_INK,
      "--card": "#111111",
      "--card-foreground": LIGHT_INK,
      "--popover": "#111111",
      "--popover-foreground": LIGHT_INK,
      "--radius": "0rem",
      "--font-sans": "\"Inter\", ui-sans-serif, system-ui, sans-serif",
      "--font-heading": "\"Playfair Display\", ui-sans-serif, system-ui, sans-serif",
    });
  });

  it.each([["sm", "0.375rem"], ["md", "0.625rem"], ["lg", "1rem"], ["xl", "1.5rem"]] as const)("maps radius %s", (radius, css) => {
    expect(sketchPreviewTokens(tokens({ radius })).tokens["--radius"]).toBe(css);
  });

  it("passes an unreadable colour through with the neutral ink for its role and mode", () => {
    expect(sketchPreviewTokens(tokens({ primary: "rebeccapurple" })).tokens["--primary-foreground"]).toBe(LIGHT_INK);
    expect(sketchPreviewTokens(tokens({ primary: "rebeccapurple", mode: "dark" })).tokens["--primary-foreground"]).toBe(DARK_INK);
    expect(sketchPreviewTokens(tokens({ accent: "hsl(200 50% 50%)" })).tokens["--accent-foreground"]).toBe(DARK_INK);
  });

  it("lets a part override colours and radius; an unset override follows the site", () => {
    const site = tokens({ primary: "#000000", radius: "sm", fontBody: "Inter" });
    const result = sketchPreviewTokens(site, { primary: "#ffffff", radius: "xl", accent: null });
    expect(result.tokens["--primary"]).toBe("#ffffff");
    expect(result.tokens["--primary-foreground"]).toBe(DARK_INK);
    expect(result.tokens["--radius"]).toBe("1.5rem");
    expect(result.tokens["--accent"]).toBeUndefined();
    expect(result.tokens["--font-sans"]).toContain("Inter");
  });
});

describe("sketchPreviewEffects", () => {
  const sketch = buildSketch([
    ...BASE_OPS,
    { op: "set_effect", partId: "p1", effect: "scroll-parallax", enabled: false },
    { op: "set_effect", partId: "p3", effect: "pointer-parallax", enabled: true },
  ]);

  it("stops parallax on a part whose parallax is off, and everything when motion is off", () => {
    expect(sketchPreviewEffects(sketch, sketchPart(sketch, "p1"))).toEqual({ motion: true, parallax: false });
    expect(sketchPreviewEffects(sketch, sketchPart(sketch, "p3"))).toEqual({ motion: true, parallax: true });
    expect(sketchPreviewEffects(sketch, sketchPart(sketch, "p2"))).toEqual({ motion: true, parallax: true });
    expect(sketchPreviewEffects(sketch, null)).toEqual({ motion: true, parallax: true });
    const still = { ...sketch, tokens: { ...sketch.tokens, motion: "off" as const } };
    expect(sketchPreviewEffects(still, sketchPart(still, "p3"))).toEqual({ motion: false, parallax: false });
    expect(sketchPreviewEffects(still, null)).toEqual({ motion: false, parallax: false });
  });
});

describe("describeSketchTokens", () => {
  it("names only decided tokens, in Swedish", () => {
    expect(describeSketchTokens(createEmptySketch().tokens)).toEqual([]);
    expect(describeSketchTokens(tokens({
      mode: "dark", primary: "#0f766e", accent: "#facc15", background: "#111", radius: "lg",
      fontHeading: "Playfair Display", fontBody: "Inter", density: "airy", motion: "off",
    }))).toEqual([
      "Mörkt utseende",
      "Huvudfärg: #0f766e",
      "Accentfärg: #facc15",
      "Bakgrundsfärg: #111",
      "Rundade hörn: stora",
      "Typsnitt för rubriker: Playfair Display",
      "Typsnitt för brödtext: Inter",
      "Luft mellan delarna: luftigt",
      "Rörelse: av, inget rör sig",
    ]);
  });
});
