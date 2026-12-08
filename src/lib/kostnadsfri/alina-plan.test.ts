import { describe, expect, it } from "vitest";

import {
  alinaPlanBuildHints,
  alinaPlanDefaults,
  alinaPlanLabels,
  alinaPlanLine,
  buildAlinaPlan,
  normalizeAlinaPlan,
} from "./alina-plan";
import { prepareQuickSite } from "./quick-site";
import { QUICK_THEME_IDS } from "./quick-site-themes";

const bygg = prepareQuickSite({
  companyName: "Norrtälje Snickeri & Bygg AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  city: "Norrtälje",
})!;
const mat = prepareQuickSite({ companyName: "Trattoria Lilla Gränd AB", industry: "Restaurang/Café", city: "Uppsala" })!;
const neutral = prepareQuickSite({ companyName: "Provbygget Direktlänk AB", industry: "Övrigt", city: "Stockholm" })!;

describe("buildAlinaPlan", () => {
  it("frames the theme's sections with a locked start page and contact section", () => {
    const plan = buildAlinaPlan(bygg);

    expect(plan.map((section) => section.id)).toEqual(["start", "tjanster", "projekt", "offert", "om-oss", "omrade", "faq", "kontakt"]);
    expect(plan.filter((section) => section.locked).map((section) => section.id)).toEqual(["start", "kontakt"]);
    expect(alinaPlanDefaults(bygg)).toEqual(["start", "tjanster", "projekt", "offert", "om-oss", "kontakt"]);
  });

  it("has a plan with at least two own sections for every theme, and unique ids", () => {
    for (const template of QUICK_THEME_IDS) {
      const plan = buildAlinaPlan({ ...neutral, template } as typeof neutral);
      const ids = plan.map((section) => section.id);
      expect(new Set(ids).size, template).toBe(ids.length);
      expect(plan.filter((section) => section.selected && !section.locked).length, template).toBeGreaterThanOrEqual(2);
      expect(plan.every((section) => section.label.length > 0 && section.label.length <= 40), template).toBe(true);
    }
  });

  it("turns on the section the visitor's own answer asks for", () => {
    const withQuote = buildAlinaPlan(neutral, [{ questionId: "action", choiceId: "offert" }]);
    expect(withQuote.find((section) => section.id === "offert")?.selected).toBe(true);
    expect(buildAlinaPlan(neutral).find((section) => section.id === "offert")?.selected).toBe(false);
  });

  it("adds the section when the theme does not have it, before the contact section", () => {
    const plan = buildAlinaPlan(mat, [{ questionId: "action", choiceId: "offert" }]);
    const ids = plan.map((section) => section.id);

    expect(ids).toContain("offert");
    expect(ids.at(-1)).toBe("kontakt");
    expect(plan.find((section) => section.id === "offert")?.selected).toBe(true);
  });

  it("ignores a free-text or unknown action", () => {
    expect(buildAlinaPlan(mat, [{ questionId: "action" }])).toEqual(buildAlinaPlan(mat));
    expect(buildAlinaPlan(mat, [{ questionId: "action", choiceId: "constructor" }])).toEqual(buildAlinaPlan(mat));
  });
});

describe("normalizeAlinaPlan", () => {
  it("keeps known ids in the plan's order and always keeps the locked sections", () => {
    expect(normalizeAlinaPlan(bygg, [], ["faq", "tjanster"])).toEqual(["start", "tjanster", "faq", "kontakt"]);
    expect(normalizeAlinaPlan(bygg, [], [])).toEqual(["start", "kontakt"]);
  });

  it("refuses anything that is not a list of the plan's own ids", () => {
    expect(normalizeAlinaPlan(bygg, [], ["tjanster", "utbud"])).toBeNull();
    expect(normalizeAlinaPlan(bygg, [], ["tjanster", 3])).toBeNull();
    expect(normalizeAlinaPlan(bygg, [], "tjanster")).toBeNull();
    expect(normalizeAlinaPlan(bygg, [], undefined)).toBeNull();
    expect(normalizeAlinaPlan(bygg, [], Array.from({ length: 21 }, () => "tjanster"))).toBeNull();
  });

  it("accepts a section that only the visitor's answer added", () => {
    const answers = [{ questionId: "action", choiceId: "offert" }];
    expect(normalizeAlinaPlan(mat, answers, ["offert"])).toEqual(["start", "offert", "kontakt"]);
    expect(normalizeAlinaPlan(mat, [], ["offert"])).toBeNull();
  });
});

describe("the plan's text", () => {
  it("lists the labels the visitor saw, with the theme's own wording", () => {
    const ids = normalizeAlinaPlan(mat, [], ["utbud", "bokning"])!;

    expect(alinaPlanLabels(mat, [], ids)).toBe("Startsida, Meny och utbud, Bokning och Kontakt");
    expect(alinaPlanBuildHints(mat, [], ids).map((section) => section.id)).toEqual(["start", "utbud", "bokning", "kontakt"]);
    expect(alinaPlanBuildHints(mat, [], ids).every((section) => section.hint.length > 20)).toBe(true);
  });

  it("says why a section is in when the answer put it there", () => {
    expect(alinaPlanLine(bygg, [{ questionId: "action", choiceId: "offert" }])).toContain("«Offertförfrågan» är med eftersom");
    expect(alinaPlanLine(bygg, [])).not.toContain("eftersom");
  });
});
