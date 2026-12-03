import { describe, expect, it } from "vitest";

import { resolveGoogleFontImportName } from "@/lib/gen/data/google-font-registry";
import {
  WCAG_AA_NORMAL_TEXT,
  contrastRatio,
  parseCssColor,
} from "@/lib/gen/autofix/rules/color-contrast";
import {
  DESIGN_LOOKS,
  DESIGN_LOOK_IDS,
  LOOK_BASE_COLORS,
  SHADCN_STYLES,
  describeDesignLook,
  getDesignLook,
  isDesignLookId,
  type ShadcnStyleId,
} from "./design-looks";
import type { ThemePalette } from "./theme-palette";
import {
  DESIGN_THEME_OPTIONS,
  THEME_CLUSTERS,
  getDesignThemeLabel,
  getThemeColors,
  normalizeDesignTheme,
  resolveThemePalette,
} from "./theme-presets";

const PALETTE_FIELDS: Array<keyof ThemePalette> = [
  "background",
  "foreground",
  "card",
  "cardForeground",
  "primary",
  "primaryForeground",
  "secondary",
  "secondaryForeground",
  "muted",
  "mutedForeground",
  "accent",
  "accentForeground",
  "border",
  "ring",
];

/** Text-on-surface pairs a generated site actually renders. */
const TEXT_PAIRS: Array<[keyof ThemePalette, keyof ThemePalette]> = [
  ["foreground", "background"],
  ["cardForeground", "card"],
  ["primaryForeground", "primary"],
  ["secondaryForeground", "secondary"],
  ["accentForeground", "accent"],
  ["mutedForeground", "background"],
  ["mutedForeground", "muted"],
  ["mutedForeground", "card"],
];

function ratio(palette: ThemePalette, text: keyof ThemePalette, surface: keyof ThemePalette) {
  const a = parseCssColor(palette[text]);
  const b = parseCssColor(palette[surface]);
  expect(a, `${String(text)} parses`).not.toBeNull();
  expect(b, `${String(surface)} parses`).not.toBeNull();
  return contrastRatio(a!, b!);
}

describe("DESIGN_LOOKS", () => {
  it("offers every one of the eight shadcn styles", () => {
    const used = new Set(DESIGN_LOOK_IDS.map((id) => DESIGN_LOOKS[id].style));
    expect([...used].sort()).toEqual((Object.keys(SHADCN_STYLES) as ShadcnStyleId[]).sort());
    expect(Object.keys(SHADCN_STYLES)).toHaveLength(8);
    expect(Object.keys(LOOK_BASE_COLORS)).toHaveLength(9);
  });

  it("gives every look a complete light and dark palette", () => {
    for (const id of DESIGN_LOOK_IDS) {
      const look = DESIGN_LOOKS[id];
      for (const mode of ["light", "dark"] as const) {
        for (const field of PALETTE_FIELDS) {
          expect(look[mode][field], `${id}.${mode}.${String(field)}`).toMatch(
            /^oklch\(\d(?:\.\d+)? \d(?:\.\d+)? \d+(?:\.\d+)?\)$/,
          );
        }
      }
      expect(look.light.background).not.toBe(look.dark.background);
      expect(look.light.foreground).not.toBe(look.dark.foreground);
    }
  });

  it("keeps every text pair at WCAG AA in both modes", () => {
    const failures: string[] = [];
    for (const id of DESIGN_LOOK_IDS) {
      for (const mode of ["light", "dark"] as const) {
        for (const [text, surface] of TEXT_PAIRS) {
          const value = ratio(DESIGN_LOOKS[id][mode], text, surface);
          if (value < WCAG_AA_NORMAL_TEXT) {
            failures.push(`${id}.${mode} ${String(text)} on ${String(surface)}: ${value.toFixed(2)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("keeps the primary button visible against the page in both modes", () => {
    for (const id of DESIGN_LOOK_IDS) {
      for (const mode of ["light", "dark"] as const) {
        expect(ratio(DESIGN_LOOKS[id][mode], "primary", "background"), `${id}.${mode}`).toBeGreaterThan(2);
      }
    }
  });

  /** No new network dependency: a look may only name fonts next/font/google already serves here. */
  it("only uses fonts from the Google font registry", () => {
    for (const id of DESIGN_LOOK_IDS) {
      const { heading, body } = DESIGN_LOOKS[id].fonts;
      expect(resolveGoogleFontImportName(heading), `${id} heading ${heading}`).toBeTruthy();
      expect(resolveGoogleFontImportName(body), `${id} body ${body}`).toBeTruthy();
    }
  });

  it("takes radius from the style and labels every look in Swedish", () => {
    for (const id of DESIGN_LOOK_IDS) {
      const look = DESIGN_LOOKS[id];
      expect(look.radius).toBe(SHADCN_STYLES[look.style].radius);
      expect(look.radius).toMatch(/^\d+(?:\.\d+)?rem$/);
      expect(look.label.length).toBeGreaterThan(3);
    }
    expect(new Set(DESIGN_LOOK_IDS.map((id) => DESIGN_LOOKS[id].label)).size).toBe(DESIGN_LOOK_IDS.length);
  });

  it("ships the plan's reference combination: Sera + stone + Playfair/Inter", () => {
    const sera = DESIGN_LOOKS["look-sera"];
    expect(sera).toMatchObject({
      style: "sera",
      baseColor: "stone",
      fonts: { heading: "Playfair Display", body: "Inter" },
      radius: "0.25rem",
    });
    expect(describeDesignLook(sera)).toBe("Sera · stone · Playfair Display + Inter");
    expect(describeDesignLook(DESIGN_LOOKS["look-vega"])).toBe("Vega · slate · Inter");
  });
});

describe("looks in the designTheme field", () => {
  /** The id is persisted in request meta and session storage and validated as `z.string().max(30)`. */
  it("uses stable, prefixed ids that fit the meta field", () => {
    for (const id of DESIGN_LOOK_IDS) {
      expect(id).toMatch(/^look-[a-z]+(?:-[a-z]+)?$/);
      expect(id.length).toBeLessThanOrEqual(30);
      expect(Object.hasOwn(THEME_CLUSTERS, id)).toBe(false);
    }
  });

  it("round-trips through the normalizer, resolver and label", () => {
    for (const id of DESIGN_LOOK_IDS) {
      expect(isDesignLookId(id)).toBe(true);
      expect(normalizeDesignTheme(id)).toBe(id);
      expect(normalizeDesignTheme(id.toUpperCase())).toBe(id);
      expect(resolveThemePalette(id, "light")).toEqual(DESIGN_LOOKS[id].light);
      expect(resolveThemePalette(id, "dark")).toEqual(DESIGN_LOOKS[id].dark);
      expect(resolveThemePalette(id, "auto", { variantColorMode: "dark" })).toEqual(DESIGN_LOOKS[id].dark);
      expect(resolveThemePalette(id, "auto")).toEqual(DESIGN_LOOKS[id].light);
      expect(getThemeColors(id)).toEqual(DESIGN_LOOKS[id].colors);
      expect(getDesignThemeLabel(id)).toBe(DESIGN_LOOKS[id].label);
    }
  });

  /** Follow-ups lock primary/secondary/accent without knowing the mode. */
  it("keeps brand colors identical in light and dark", () => {
    for (const id of DESIGN_LOOK_IDS) {
      const look = DESIGN_LOOKS[id];
      for (const field of ["primary", "secondary", "accent"] as const) {
        expect(look.light[field]).toBe(look.colors[field]);
        expect(look.dark[field]).toBe(look.colors[field]);
      }
    }
  });

  it("leaves the legacy keys exactly as they were", () => {
    expect(DESIGN_THEME_OPTIONS.map((option) => option.value)).toEqual([
      "blue", "cyan", "teal", "green", "lime", "yellow", "orange", "red", "rose",
      "fuchsia", "violet", "indigo", "slate", "off",
    ]);
    expect(normalizeDesignTheme("off")).toBe("off");
    expect(normalizeDesignTheme("custom")).toBe("off");
    expect(normalizeDesignTheme("look-finns-inte")).toBe("off");
    expect(normalizeDesignTheme("constructor")).toBe("off");
    expect(getDesignLook("blue")).toBeNull();
    expect(getDesignLook(null)).toBeNull();
    expect(getDesignLook("toString")).toBeNull();
    expect(getDesignThemeLabel("blue")).toBe("Havsblå");
    expect(getDesignThemeLabel("off")).toBeNull();
    expect(THEME_CLUSTERS.blue.light.secondaryForeground).toBe("oklch(0.22 0.02 240)");
    expect(THEME_CLUSTERS.blue.dark.border).toBe("oklch(0.30 0.02 240)");
    expect(THEME_CLUSTERS.blue.dark.primaryForeground).toBe("oklch(0.99 0.005 240)");
  });
});
