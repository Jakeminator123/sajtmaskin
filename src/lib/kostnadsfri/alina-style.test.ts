import { describe, expect, it } from "vitest";
import {
  buildInitBuildChoicesMeta,
  DEFAULT_INIT_BUILD_CHOICES,
  STYLE_CHOICE_LABELS,
} from "@/lib/builder/init-build-choices";
import { ALINA_STYLE_ID_PATTERN, ALINA_STYLES, readAlinaStyle } from "./alina-style";

describe("Alinas stilar", () => {
  it("är byggarens egna stilval, med byggarens etiketter", () => {
    expect(ALINA_STYLES.map((style) => style.id)).toEqual(Object.keys(STYLE_CHOICE_LABELS));
    for (const style of ALINA_STYLES) {
      expect(style.label).toBe(STYLE_CHOICE_LABELS[style.id]);
      expect(style.about.length).toBeGreaterThan(0);
      expect(style.about.length).toBeLessThanOrEqual(30);
      expect(style.cue).toMatch(/^[a-z ,:-]+$/);
      expect(ALINA_STYLE_ID_PATTERN.test(style.id)).toBe(true);
    }
  });

  it("ger byggets designval något att gå på för varje stil", () => {
    for (const style of ALINA_STYLES) {
      const meta = buildInitBuildChoicesMeta({ ...DEFAULT_INIT_BUILD_CHOICES, style: style.id });
      expect(meta.styleChoiceHint).toBe(style.id);
      expect(meta.styleKeywordsHint?.length).toBeGreaterThan(0);
    }
  });

  it("läser bara serverns egna id:n", () => {
    expect(readAlinaStyle("editorial")?.label).toBe("Redaktionell");
    for (const value of ["Redaktionell", "EDITORIAL", "editorial ", "auto", "", "sneaky", 3, null, undefined, { id: "warm" }]) {
      expect(readAlinaStyle(value)).toBeUndefined();
    }
  });
});
