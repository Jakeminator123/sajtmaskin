import { describe, expect, it } from "vitest";

import { DEFAULT_FIRST_BUILD_PAGE_COUNT } from "@/lib/gen/route-plan/page-ceiling";
import {
  ALINA_PLAN_KEYS,
  ALINA_PLAN_PAGE_LIMIT,
  alinaPlanBuildHints,
  alinaPlanDefaults,
  alinaPlanLabels,
  alinaPlanLine,
  alinaPlanPagesLine,
  alinaPlanPartHint,
  alinaPlanUntickedCapabilities,
  buildAlinaPlan,
  normalizeAlinaPlan,
  type AlinaPlanPartId,
} from "./alina-plan";
import { prepareQuickSite } from "./quick-site";
import { QUICK_THEME_IDS, QUICK_THEMES, isQuickThemeId } from "./quick-site-themes";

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

  it("gives a theme's subtype its own plan where the theme's plan does not fit", () => {
    const staffing = prepareQuickSite({ companyName: "Norrbemanning AB", industry: "Bemanning/Rekrytering", businessDescription: "Bemanning och rekrytering av personal." })!;
    expect(staffing).toMatchObject({ template: "utbildning", variant: "bemanning" });
    const labels = buildAlinaPlan(staffing).map((section) => section.label);
    expect(labels).toContain("För arbetsgivare och kandidater");
    expect(labels).not.toContain("Kurser och utbud");
    // An unknown subtype falls back to the theme's plan.
    expect(buildAlinaPlan({ template: "utbildning", variant: "okänd" })).toEqual(buildAlinaPlan({ template: "utbildning" }));
  });

  it("only has plans for themes and subtypes that the theme registry has", () => {
    for (const key of ALINA_PLAN_KEYS) {
      const [theme, variant] = key.split("/");
      expect(isQuickThemeId(theme), key).toBe(true);
      if (!variant || !isQuickThemeId(theme)) continue;
      expect((QUICK_THEMES[theme].variants ?? []).map((item) => item.id), key).toContain(variant);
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

  it("gives a game studio its games first, not a consultancy's customers", () => {
    const labels = buildAlinaPlan({ template: "it", variant: "spel" }).map((section) => section.label);
    expect(labels).toEqual(["Startsida", "Spel och produktioner", "Om oss", "Tjänster", "Vanliga frågor", "Kontakt"]);
    expect(alinaPlanDefaults({ template: "it", variant: "spel" })).toEqual(["start", "projekt", "om-oss", "kontakt"]);
  });

  it("stops saying a section is in once the visitor has taken it out", () => {
    const answers = [{ questionId: "action", choiceId: "offert" }];
    expect(alinaPlanLine(bygg, answers, ["start", "offert", "kontakt"])).toContain("«Offertförfrågan» är med eftersom");
    expect(alinaPlanLine(bygg, answers, ["start", "tjanster", "kontakt"])).not.toContain("eftersom");
  });

  it("reads the route plan's first-build default, not a number of its own", () => {
    expect(ALINA_PLAN_PAGE_LIMIT).toBe(DEFAULT_FIRST_BUILD_PAGE_COUNT);
    expect(alinaPlanPagesLine(ALINA_PLAN_PAGE_LIMIT)).toBe("");
    expect(alinaPlanPagesLine(ALINA_PLAN_PAGE_LIMIT + 1)).toBe(
      "Första bygget gör startsidan. Övriga delar blir avsnitt på den och sparas som förslag på egna sidor, som ni kan bygga efteråt.",
    );
  });

  it("says what the first build does with more parts than it can make into pages", () => {
    // Bygg preselects six parts; the first build makes one page (ägarbeslut 2026-12-10).
    expect(alinaPlanDefaults(bygg)).toHaveLength(6);
    expect(alinaPlanLine(bygg, [])).toContain("Första bygget gör startsidan.");
    expect(alinaPlanLine(bygg, [], ["start", "tjanster", "offert", "kontakt"])).toContain("förslag på egna sidor");
    // The locked parts count even when a stored choice leaves them out.
    expect(alinaPlanLine(bygg, [], ["tjanster", "projekt", "offert"])).toContain("egna sidor");
    // The reason for a part and the page line stand together.
    expect(alinaPlanLine(bygg, [{ questionId: "action", choiceId: "offert" }])).toMatch(/eftersom .*Första bygget gör startsidan/);
  });

  it("asks for real structure in every part, never one or two sentences (SKISSGOLV)", () => {
    const every = buildAlinaPlan({ template: "bygg" }).map((part) => part.id)
      .concat(["utbud", "sortiment", "lediga", "kunder", "arbetssatt", "bokning", "hitta"]) as AlinaPlanPartId[];
    for (const id of every) {
      const hint = alinaPlanPartHint(id);
      expect(hint, id).not.toMatch(/one or two (plain )?sentences|short process/);
      expect(hint.length, id).toBeGreaterThan(120);
    }
    expect(alinaPlanPartHint("tjanster")).toContain("opens on a click");
    expect(alinaPlanPartHint("arbetssatt")).toContain("four or five numbered steps");
    expect(alinaPlanPartHint("offert")).toContain("with validation and a clear confirmation");
    expect(alinaPlanPartHint("faq")).toContain("in an accordion");
  });

  it("asks the hero for the facts the context gives and no more, never a set number (SKISSGOLV2)", () => {
    const hint = alinaPlanPartHint("start");
    expect(hint).toContain("only the short facts the context gives");
    expect(hint).toContain("fewer when fewer are known, none when none are, never a filler fact");
    expect(hint).toContain("where when the place is known");
    expect(hint).not.toMatch(/\b(three|four|3|4)\b/);
  });

  it("preselects every part the sketch shows, and only the defaults change (SKISSGOLV2)", () => {
    // Mat does not preselect «Om oss»; a sketch with an about section does.
    expect(alinaPlanDefaults({ template: "mat" })).not.toContain("om-oss");
    const shown = { template: "mat", draftParts: ["start", "utbud", "hitta", "om-oss", "kontakt"] };
    expect(alinaPlanDefaults(shown)).toEqual(["start", "utbud", "hitta", "bokning", "om-oss", "kontakt"]);
    // A part the plan does not have is not added, and the rows and labels stand.
    expect(buildAlinaPlan({ ...shown, draftParts: ["arbetssatt"] })).toEqual(buildAlinaPlan({ template: "mat" }));
    expect(buildAlinaPlan(shown).map((part) => [part.id, part.label]))
      .toEqual(buildAlinaPlan({ template: "mat" }).map((part) => [part.id, part.label]));
    // What the visitor may choose and what the build gets do not depend on it.
    expect(normalizeAlinaPlan(shown, [], ["utbud"])).toEqual(normalizeAlinaPlan({ template: "mat" }, [], ["utbud"]));
    expect(alinaPlanBuildHints(shown, [], ["start", "om-oss", "kontakt"]))
      .toEqual(alinaPlanBuildHints({ template: "mat" }, [], ["start", "om-oss", "kontakt"]));
  });

  it("keeps each part's rule against invented facts word for word", () => {
    const rules: Array<[AlinaPlanPartId, string]> = [
      ["tjanster", "Never invent company-specific facts; where the company must fill something in, show a clearly marked placeholder."],
      ["om-oss", "Never invent company-specific facts; where the company must fill something in, show a clearly marked placeholder."],
      ["utbud", "Never invent dishes, products or prices."],
      ["sortiment", "Never invent products, brands or prices."],
      ["lediga", "Never invent objects, sizes or rents."],
      ["projekt", "Never invent projects, customers or results."],
      ["kunder", "Never invent customer names, logos or quotes."],
      ["bokning", "Never invent times, prices or availability."],
      ["omrade", "Other towns are placeholders for the company to fill in, never stated as facts."],
      ["hitta", "Never invent an address or opening hours."],
      ["faq", "Answers stay general and are marked for the company to adjust; no invented prices, times or guarantees."],
      ["offert", "In the design stage the form is a demo and must say so discreetly."],
      ["kontakt", "clearly marked placeholders for phone, e-mail and address"],
    ];
    for (const [id, rule] of rules) expect(alinaPlanPartHint(id), id).toContain(rule);
  });

  it("drops a stored choice whole when it names a section the plan no longer has", () => {
    expect(alinaPlanBuildHints(bygg, [], ["start", "tjanster", "kontakt"]).map((section) => section.id)).toEqual(["start", "tjanster", "kontakt"]);
    expect(alinaPlanBuildHints(bygg, [], ["start", "utgangen-del", "kontakt"])).toEqual([]);
    expect(alinaPlanLabels(bygg, [], ["start", "utgangen-del", "kontakt"])).toBe("");
  });

  it("names the block of a part the plan offered and the visitor left unticked (dokument 05 B4)", () => {
    const itSite = { template: "it" };
    const boka = [{ questionId: "action", choiceId: "boka" }];
    expect(alinaPlanUntickedCapabilities(itSite, boka, ["start", "tjanster", "kontakt"])).toEqual(["booking"]);
    expect(alinaPlanUntickedCapabilities(itSite, boka, alinaPlanDefaults(itSite, boka))).toEqual([]);
    // Offered but never preselected and left so: no deselection (review F1 on #2219).
    expect(buildAlinaPlan(itSite, []).find((section) => section.id === "bokning")?.selected).toBe(false);
    expect(alinaPlanUntickedCapabilities(itSite, [], ["start", "tjanster", "kontakt"])).toEqual([]);
    // Preselected because the sketch shows it, then unticked: a deselection.
    expect(alinaPlanUntickedCapabilities({ ...itSite, draftParts: ["bokning"] }, [], ["start", "tjanster", "kontakt"])).toEqual(["booking"]);
    // Never offered, no choice, or a stale choice: nothing was deselected.
    expect(alinaPlanUntickedCapabilities(bygg, [], ["start", "tjanster", "kontakt"])).toEqual([]);
    expect(alinaPlanUntickedCapabilities(itSite, boka, [])).toEqual([]);
    expect(alinaPlanUntickedCapabilities(itSite, boka, ["start", "utgangen-del", "kontakt"])).toEqual([]);
  });
});
