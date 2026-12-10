import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alinaPlanDefaults, alinaPlanPartHint, buildAlinaPlan } from "./alina-plan";
import {
  DRAFT_FEATURE_PART,
  DRAFT_KIND_PART,
  DRAFT_OFFER_PART,
  DRAFT_ONLY_SECTION_HINT,
  PHOTO_OFFER_PART,
  startPageFloor,
} from "./draft-floor";
import { prepareQuickSite } from "./quick-site";
import { isThemedQuickSite, quickDraftSections, type ThemedQuickSite } from "./quick-site-themed";
import { QUICK_THEME_IDS, QUICK_THEMES } from "./quick-site-themes";

const bygg = prepareQuickSite({
  companyName: "Norrtälje Snickeri & Bygg AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  city: "Norrtälje",
})!;
if (!isThemedQuickSite(bygg)) throw new Error("the fixture is a themed draft");
const cafe = prepareQuickSite({ companyName: "A&M Café AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;

/** One themed draft per theme and subtype, built on the same company. */
function everyThemedDraft(): ThemedQuickSite[] {
  return QUICK_THEME_IDS.flatMap((template) => [undefined, ...(QUICK_THEMES[template].variants ?? []).map(({ id }) => id)]
    .map((variant) => ({ ...bygg, template, category: QUICK_THEMES[template].label, ...(variant ? { variant } : { variant: undefined }) }) as ThemedQuickSite));
}

const kinds = (site: ThemedQuickSite, chosen: string[]) => startPageFloor(site, [], chosen).sections
  .map((section) => (section.source === "draft" ? `${section.kind}:${section.part ?? "-"}` : `+${section.part}`));

describe("the draft's sections as the start page's floor", () => {
  it("keeps every section of the draft in the draft's order, and adds the chosen parts the draft lacks where they belong", () => {
    const floor = startPageFloor(bygg, [], alinaPlanDefaults(bygg));
    expect(kinds(bygg, alinaPlanDefaults(bygg))).toEqual([
      "hero:start", "offer:tjanster", "feature:offert", "+projekt", "steps:arbetssatt", "about:om-oss", "contact:kontakt",
    ]);
    // The draft's headings in the draft's order, «Inför offerten» and «Så går det till» among them.
    expect(floor.sections.filter((section) => section.source === "draft").map((section) => section.heading))
      .toEqual(quickDraftSections(bygg).map((section) => section.heading));
    expect(floor.removed).toEqual([]);
  });

  it("takes out only the section whose part the company took out on the cube", () => {
    const chosen = alinaPlanDefaults(bygg).filter((id) => id !== "offert" && id !== "om-oss");
    const floor = startPageFloor(bygg, [], chosen);
    expect(kinds(bygg, chosen)).toEqual(["hero:start", "offer:tjanster", "+projekt", "steps:arbetssatt", "contact:kontakt"]);
    expect(floor.removed).toEqual(["Offertförfrågan", "Om oss"]);
  });

  it("keeps a draft section whose part was never preselected, ticked or not", () => {
    // Mat does not preselect «Om oss»: the draft's about section stands all the same.
    const mat = { ...bygg, template: "mat", category: QUICK_THEMES.mat.label, variant: undefined } as ThemedQuickSite;
    expect(alinaPlanDefaults(mat)).not.toContain("om-oss");
    expect(kinds(mat, alinaPlanDefaults(mat))).toContain("about:om-oss");
    expect(startPageFloor(mat, [], alinaPlanDefaults(mat)).removed).toEqual([]);
  });

  it("puts parts ticked beyond the defaults at the end of their place, in the plan's order", () => {
    const chosen = [...alinaPlanDefaults(bygg), "omrade", "faq"];
    expect(kinds(bygg, chosen)).toEqual([
      "hero:start", "offer:tjanster", "feature:offert", "+projekt", "steps:arbetssatt", "about:om-oss", "+omrade", "+faq", "contact:kontakt",
    ]);
  });

  it("is the draft alone when there is no choice, or a stored choice the plan no longer accepts", () => {
    const draftOnly = quickDraftSections(bygg).map((section) => section.heading);
    for (const chosen of [[], ["start", "utgangen-del", "kontakt"]]) {
      const floor = startPageFloor(bygg, [], chosen);
      expect(floor.sections.map((section) => section.heading)).toEqual(draftOnly);
      expect(floor.removed).toEqual([]);
    }
  });

  it("gives every section the part's own instruction, and a section no part covers the draft's own", () => {
    const floor = startPageFloor(bygg, [], alinaPlanDefaults(bygg));
    for (const section of floor.sections) {
      expect(section.hint).toBe(section.part ? alinaPlanPartHint(section.part) : DRAFT_ONLY_SECTION_HINT);
    }
    // The label is the one the company saw; a part outside the theme's plan has none.
    expect(floor.sections.find((section) => section.part === "projekt")?.label).toBe("Tidigare jobb");
    expect(floor.sections.find((section) => section.part === "arbetssatt")?.label).toBeUndefined();
  });

  it("covers a photo template: its hero and its offer, then the chosen parts", () => {
    const floor = startPageFloor(cafe, [], alinaPlanDefaults(cafe as never));
    expect(floor.sections.slice(0, 2).map((section) => [section.source, section.kind, section.part]))
      .toEqual([["draft", "hero", "start"], ["draft", "offer", "utbud"]]);
    expect(floor.sections.at(-1)?.part).toBe("kontakt");
    expect(Object.keys(PHOTO_OFFER_PART).sort()).toEqual(["barber", "cafe", "wilderness"]);
  });
});

describe("the table draft section ↔ part, for every theme", () => {
  it("lists every feature every theme can draw, and nothing else", () => {
    const themes = join(__dirname, "quick-themes", "themes");
    for (const template of QUICK_THEME_IDS) {
      const source = readFileSync(join(themes, `${template}.ts`), "utf8");
      const ids = new Set([...source.matchAll(/id:\s*"([a-z0-9-]+)",\s*placement:/g)].map((match) => match[1]));
      expect(Object.keys(DRAFT_FEATURE_PART[template]).sort(), template).toEqual([...ids].sort());
    }
    expect(Object.keys(DRAFT_OFFER_PART).sort()).toEqual([...QUICK_THEME_IDS].sort());
  });

  it("maps no part to two sections of one draft, and every mapped part to a real part", () => {
    for (const site of everyThemedDraft()) {
      const name = `${site.template}/${site.variant ?? "-"}`;
      const parts = startPageFloor(site, [], []).sections.flatMap((section) => (section.part ? [section.part] : []));
      expect(new Set(parts).size, name).toBe(parts.length);
      for (const part of parts) expect(alinaPlanPartHint(part).length, name).toBeGreaterThan(40);
    }
    expect(DRAFT_KIND_PART).toEqual({ hero: "start", steps: "arbetssatt", about: "om-oss", contact: "kontakt" });
  });

  it("never takes a draft section away with the cube's defaults, for any theme or subtype", () => {
    for (const site of everyThemedDraft()) {
      const name = `${site.template}/${site.variant ?? "-"}`;
      const defaults = alinaPlanDefaults(site);
      const floor = startPageFloor(site, [], defaults);
      const draft = floor.sections.filter((section) => section.source === "draft").map((section) => section.heading);
      expect(draft, name).toEqual(quickDraftSections(site).map((section) => section.heading));
      // Every chosen part stands on the page, once.
      const onPage = floor.sections.flatMap((section) => (section.part ? [section.part] : []));
      for (const id of defaults) expect(onPage, `${name} ${id}`).toContain(id);
      // The hero leads and the contact section closes.
      expect(floor.sections[0].part, name).toBe("start");
      expect(floor.sections.at(-1)?.part, name).toBe("kontakt");
    }
  });

  it("knows the plan's parts: every part the plans offer has an instruction", () => {
    for (const site of everyThemedDraft()) {
      for (const part of buildAlinaPlan(site)) expect(alinaPlanPartHint(part.id as never).length).toBeGreaterThan(40);
    }
  });
});
