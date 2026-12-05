import { describe, expect, it } from "vitest";

import { DESIGN_LOOKS } from "@/lib/builder/design-looks";
import { inheritLookThemeTokens, namesReplacedTypeface } from "./variant-look";

const neon = DESIGN_LOOKS["look-nova-neon"];
const sera = DESIGN_LOOKS["look-sera"];

describe("inheritLookThemeTokens", () => {
  it("fills every missing token from the look's palette for the variant's mode", () => {
    expect(inheritLookThemeTokens(undefined, sera, "dark")).toEqual({ ...sera.dark, radius: sera.radius });
    expect(inheritLookThemeTokens({}, sera, "light")).toEqual({ ...sera.light, radius: sera.radius });
    // `either` has no surface of its own to match, so it takes the light palette.
    expect(inheritLookThemeTokens({}, sera, "either").background).toBe(sera.light.background);
  });

  it("lets the variant's own tokens win, including radius and the body wash", () => {
    const merged = inheritLookThemeTokens(
      { background: "oklch(0.12 0.035 265)", radius: "0.5rem", bodyBackgroundImage: "none" },
      neon,
      "dark",
    );
    expect(merged.background).toBe("oklch(0.12 0.035 265)");
    expect(merged.radius).toBe("0.5rem");
    expect(merged.bodyBackgroundImage).toBe("none");
    expect(merged.card).toBe(neon.dark.card);
  });

  /**
   * The trap this guards: `look-sera` pairs a dark primary with light text. A
   * variant that overrides `primary` with a bright color and inherits that
   * light text would ship white-on-yellow buttons.
   */
  it("re-picks the text color when the variant overrides the surface under it", () => {
    const bright = inheritLookThemeTokens({ primary: "oklch(0.8 0.13 88)" }, sera, "dark");
    expect(bright.primaryForeground).toBe(sera.light.foreground);
    const deep = inheritLookThemeTokens({ primary: "oklch(0.3 0.1 260)" }, neon, "dark");
    expect(deep.primaryForeground).toBe(neon.dark.foreground);
    expect(bright.ring).toBe("oklch(0.8 0.13 88)");
  });

  it("keeps an explicit text color the variant chose itself", () => {
    const merged = inheritLookThemeTokens(
      { primary: "oklch(0.8 0.13 88)", primaryForeground: "oklch(0.1 0 0)", ring: "oklch(0.5 0 0)" },
      sera,
      "dark",
    );
    expect(merged.primaryForeground).toBe("oklch(0.1 0 0)");
    expect(merged.ring).toBe("oklch(0.5 0 0)");
  });
});

describe("namesReplacedTypeface", () => {
  const pairings = [{ heading: "DM Serif Display", body: "DM Sans" }, { heading: "Lora", body: "Inter" }];

  it("flags prose that names a typeface the look replaces", () => {
    expect(namesReplacedTypeface("DM Serif Display headlines with a simple body", pairings, sera.fonts)).toBe(true);
    expect(namesReplacedTypeface("Set captions in Lora italics", pairings, sera.fonts)).toBe(true);
  });

  it("keeps prose about a typeface the look also uses, and unrelated words", () => {
    // `look-sera` keeps Inter as body.
    expect(namesReplacedTypeface("Inter body copy at 17px", pairings, sera.fonts)).toBe(false);
    expect(namesReplacedTypeface("Interactive map with a floral motif", pairings, neon.fonts)).toBe(false);
    expect(namesReplacedTypeface("Warm cards on a paper surface", pairings, sera.fonts)).toBe(false);
  });
});
