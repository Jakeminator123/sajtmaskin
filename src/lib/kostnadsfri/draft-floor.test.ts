import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { alinaPlanDefaults, alinaPlanPartHint, buildAlinaPlan } from "./alina-plan";
import {
  alinaPlanSiteFor,
  DRAFT_FEATURE_PART,
  DRAFT_FEATURE_PART_BY_VARIANT,
  DRAFT_KIND_PART,
  DRAFT_OFFER_PART,
  DRAFT_OFFER_PART_BY_VARIANT,
  DRAFT_ONLY_SECTION_HINT,
  draftPlanParts,
  PHOTO_OFFER_PART,
  projectMailSketch,
  startPageFloor,
} from "./draft-floor";
import { prepareQuickSite } from "./quick-site";
import { mailSketch } from "./mail-sketch";
import { parseSketch } from "@/lib/alina-library/sketch/schema";
import { applySketchOp } from "@/lib/alina-library/sketch/operations";
import { compileSketchDirective } from "@/lib/alina-library/sketch/compile";
import { sketchOrderText } from "@/lib/alina-library/build-order";
import { DRAFT_LAYOUTS } from "./draft-look";
import { isThemedQuickSite, quickDraftSections, type ThemedQuickSite } from "./quick-site-themed";
import { QUICK_THEME_IDS, QUICK_THEMES, type QuickThemeId } from "./quick-site-themes";

const bygg = prepareQuickSite({
  companyName: "Norrtälje Snickeri & Bygg AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva byggnadsverksamhet, snickeriarbeten och renovering.",
  city: "Norrtälje",
})!;
if (!isThemedQuickSite(bygg)) throw new Error("the fixture is a themed draft");
const cafe = prepareQuickSite({ companyName: "A&M Café AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;

it("keeps all three header layouts distinct when the palette is unchanged", () => {
  const floor = startPageFloor(bygg, [], []);
  for (const look of [0, 1, 2] as const) {
    const sketch = parseSketch(projectMailSketch(bygg, floor, "Firma", look))!;
    const result = applySketchOp(sketch, { op: "update_part", id: sketch.parts[0].id, note: "Ny anteckning" }, "customer");
    if (!result.ok) throw new Error("Cannot edit header");
    const saved = parseSketch(result.sketch)!;
    expect(saved.parts[0]).toMatchObject({ heroLayout: look, note: "Ny anteckning" });
    expect(sketchOrderText(compileSketchDirective(saved))).toContain(DRAFT_LAYOUTS[look].cue);
  }
});

/**
 * A company whose text draws every section any theme can: events and catering
 * in the activities, two or more audiences and rentals in the about text, and a
 * place. Fictional.
 */
const RICH_ABOUT = "Vi erbjuder utbildning, kurser och workshop för företag, skolor, kommuner, föreningar och privatpersoner. "
  + "Rådgivning, konsult, interim och utredning. AI, maskininlärning, dataanalys, automatisering, integration och molntjänster. "
  + "Fordon, lantbruk, skog, livsmedel och bygg. Uthyrning av lokaler och förvaltning. Bröllop, konferens och julbord.";
const richBase = prepareQuickSite({
  companyName: "Exempel Företag AB",
  industry: "Bygg – Snickeri",
  businessDescription: "Bolaget ska bedriva uthyrning av lokaler och bostäder, förvaltning av fastigheter, restaurang med bröllop, "
    + "konferens, julbord och catering, svetsning, el och energi, plåt, maskiner, transport, utbildning, kurser, behandlingar "
    + "och e-handel samt därmed förenlig verksamhet.",
  city: "Exempelstad",
})!;
if (!isThemedQuickSite(richBase)) throw new Error("the rich fixture is a themed draft");
const rich: ThemedQuickSite = { ...richBase, about: RICH_ABOUT, introduction: RICH_ABOUT, place: "Exempelstad" };

/** One themed draft per theme and subtype, built on the same company. */
function everyThemedDraft(seed: ThemedQuickSite = bygg as ThemedQuickSite): ThemedQuickSite[] {
  return QUICK_THEME_IDS.flatMap((template) => [undefined, ...(QUICK_THEMES[template].variants ?? []).map(({ id }) => id)]
    .map((variant) => ({ ...seed, template, category: QUICK_THEMES[template].label, ...(variant ? { variant } : { variant: undefined }) }) as ThemedQuickSite));
}

const nameOf = (site: ThemedQuickSite) => `${site.template}/${site.variant ?? "-"}`;
const kinds = (site: ThemedQuickSite, chosen: string[]) => startPageFloor(site, [], chosen).sections
  .map((section) => (section.source === "draft" ? `${section.kind}:${section.part ?? "-"}` : `+${section.part}`));
/** The ids the cube preselects for this draft: the theme's defaults and the parts the sketch shows. */
const cubeDefaults = (site: ThemedQuickSite) => alinaPlanDefaults(alinaPlanSiteFor(site));
const partsOnPage = (site: ThemedQuickSite, chosen: string[]) =>
  startPageFloor(site, [], chosen).sections.flatMap((section) => (section.part ? [section.part] : []));

/**
 * Each sketch section and its part (`-`: the sketch's own section, no part), per
 * theme and subtype, decided by what the section shows in `quick-themes/themes`
 * (heading and content), not copied from the code. Features are named by id:
 *
 * - bygg offert «Det här är bra att ha med.»: the quote request's checklist.
 * - fastighet objekt «Lediga lokaler och bostäder.» / «Objekt till salu.»: listing cards;
 *   hyresgaster «Vanliga frågor.»: questions and answers.
 * - handel handla «Så handlar ni.»: the shop's channels, no part.
 * - industri specifikation «Kapacitet och inriktning.» and the like: a spec sheet, no part;
 *   omraden «Det verksamheten berör.»: the company's own areas, not its customers.
 *   The offer of produkt, uthyrning (and transport/bilhandel) is what they have: the plan's «sortiment».
 * - it teknik «Områden vi arbetar inom.»: tech tags, no part.
 * - kreativ arbeten «Utvalda arbeten.»: the reference gallery.
 * - mat evenemang «Tillfällen att samlas.»: event tickets, no part; besok «Välkommen in.» /
 *   «Planera ert besök.»: finding the place; catering's besok «Så beställer ni.» (occasion,
 *   guests, delivery): the quote request.
 * - natur hitta-hit «Hitta till oss i …»: finding the place.
 * - radgivning uppdrag «Så kan ett uppdrag se ut.»: forms of assignment, no part;
 *   forsta-samtalet «Bra att ha tänkt på.»: a checklist before the first meeting, not the booking.
 * - service upplagg «Hur ofta behöver ni hjälp?»: frequency choices, no part.
 * - transport forfragan «Det här behöver vi veta.» / «Bra att ange när ni bokar.» / «Bra att ha
 *   till hands.»: the booking's request slip; bilhandel's «Berätta vad ni söker.» is an
 *   interest form for a car, not the test-drive booking.
 * - utbildning tva-vagar «För arbetsgivare och kandidater.»: the plan's «kunder»; for-vem
 *   «Vi vänder oss till.»: the audiences, «kunder» where nothing else is (bemanning: no part);
 *   forfragan «Bra att berätta när ni hör av er.»: a checklist, no part.
 * - vard for-vem «Vi vänder oss till.»: the audiences; besok «Bra att veta inför besöket.»: the visit.
 */
const BYGG = "hero:start offer:tjanster offert:offert steps:arbetssatt about:om-oss contact:kontakt";
const FASTIGHET = "hero:start offer:tjanster objekt:lediga steps:arbetssatt hyresgaster:faq about:om-oss contact:kontakt";
const HANDEL = "hero:start offer:sortiment handla:- about:om-oss contact:kontakt";
const INDUSTRI = (offer: string) => `hero:start offer:${offer} specifikation:- steps:arbetssatt about:om-oss omraden:- contact:kontakt`;
const IT = "hero:start offer:tjanster teknik:- steps:arbetssatt about:om-oss contact:kontakt";
const KREATIV = "hero:start offer:tjanster arbeten:projekt steps:arbetssatt about:om-oss contact:kontakt";
const MAT = (besok: string) => `hero:start offer:utbud evenemang:- besok:${besok} about:om-oss contact:kontakt`;
const NATUR = "hero:start offer:tjanster steps:arbetssatt about:om-oss hitta-hit:hitta contact:kontakt";
const PLAIN = "hero:start offer:tjanster steps:arbetssatt about:om-oss contact:kontakt";
const RADGIVNING = "hero:start offer:tjanster uppdrag:- steps:arbetssatt forsta-samtalet:- about:om-oss contact:kontakt";
const SERVICE = "hero:start offer:tjanster upplagg:- steps:arbetssatt about:om-oss contact:kontakt";
const TRANSPORT = (offer: string, slip: string) => `hero:start offer:${offer} forfragan:${slip} steps:arbetssatt about:om-oss contact:kontakt`;
const UTBILDNING = "hero:start offer:tjanster for-vem:kunder steps:arbetssatt forfragan:- about:om-oss contact:kontakt";
const VARD = "hero:start offer:tjanster steps:arbetssatt about:om-oss besok:hitta contact:kontakt";
const EXPECTED: Readonly<Record<string, string>> = {
  "bygg/-": BYGG, "bygg/vvs": BYGG, "bygg/el": BYGG, "bygg/maleri": BYGG,
  "fastighet/-": FASTIGHET, "fastighet/formedling": FASTIGHET,
  "handel/-": HANDEL, "handel/e-handel": HANDEL,
  "industri/-": INDUSTRI("tjanster"), "industri/produkt": INDUSTRI("sortiment"),
  "industri/uthyrning": INDUSTRI("sortiment"), "industri/energi": INDUSTRI("tjanster"),
  "it/-": IT, "it/spel": IT,
  "kreativ/-": KREATIV, "kreativ/musik": KREATIV,
  "mat/-": MAT("hitta"), "mat/upplevelse": MAT("hitta"), "mat/catering": MAT("offert"),
  "natur/-": NATUR, "natur/djuromsorg": NATUR, "natur/klinik": NATUR, "natur/konsult": PLAIN, "natur/marin": NATUR,
  "original/-": PLAIN,
  "radgivning/-": RADGIVNING, "radgivning/regulatorisk": RADGIVNING, "radgivning/juridik": RADGIVNING, "radgivning/ekonomi": RADGIVNING,
  "service/-": SERVICE, "service/bevakning": SERVICE,
  "transport/-": TRANSPORT("tjanster", "bokning"), "transport/taxi": TRANSPORT("tjanster", "bokning"),
  "transport/verkstad": TRANSPORT("tjanster", "bokning"), "transport/bilhandel": TRANSPORT("sortiment", "-"),
  "utbildning/-": UTBILDNING, "utbildning/coach": UTBILDNING,
  "utbildning/bemanning": "hero:start offer:tjanster tva-vagar:kunder for-vem:- steps:arbetssatt about:om-oss contact:kontakt",
  "vard/-": VARD, "vard/omsorg": VARD,
  "vard/kurs": "hero:start offer:tjanster for-vem:kunder steps:arbetssatt about:om-oss besok:hitta contact:kontakt",
};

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
    // Every unticked part, preselected or not, so the build adds none of them as a new section (T3).
    expect(floor.unchosen).toEqual(["Offertförfrågan", "Om oss", "Var vi arbetar", "Vanliga frågor"]);
    expect(startPageFloor(bygg, [], []).unchosen).toEqual([]);
  });

  it("preselects on the cube a part the sketch shows, and unticking it takes the section out (SKISSGOLV2)", () => {
    // Mat does not preselect «Om oss», but the sketch has an about section: the cube shows it ticked.
    const mat = { ...bygg, template: "mat", category: QUICK_THEMES.mat.label, variant: undefined } as ThemedQuickSite;
    expect(alinaPlanDefaults(mat)).not.toContain("om-oss");
    expect(draftPlanParts(mat)).toContain("om-oss");
    const cube = cubeDefaults(mat);
    expect(cube).toContain("om-oss");
    expect(kinds(mat, cube)).toContain("about:om-oss");
    expect(startPageFloor(mat, [], cube).removed).toEqual([]);
    // Unticked on the cube, the about section goes, as any part does.
    const without = cube.filter((id) => id !== "om-oss");
    expect(kinds(mat, without)).not.toContain("about:om-oss");
    expect(startPageFloor(mat, [], without).removed).toEqual(["Om oss"]);
  });

  it("puts parts ticked beyond the defaults at the end of their place, in the plan's order", () => {
    const chosen = [...alinaPlanDefaults(bygg), "omrade", "faq"];
    expect(kinds(bygg, chosen)).toEqual([
      "hero:start", "offer:tjanster", "feature:offert", "+projekt", "steps:arbetssatt", "about:om-oss", "+omrade", "+faq", "contact:kontakt",
    ]);
  });

  it("adds the booking after a consultancy's checklist instead of giving the checklist the booking's instruction (F3)", () => {
    const radgivning = { ...rich, template: "radgivning", category: QUICK_THEMES.radgivning.label, variant: undefined } as ThemedQuickSite;
    const floor = startPageFloor(radgivning, [], cubeDefaults(radgivning));
    const checklist = floor.sections.find((section) => section.heading === "Bra att ha tänkt på.");
    expect(checklist).toMatchObject({ source: "draft", hint: DRAFT_ONLY_SECTION_HINT });
    expect(checklist?.part).toBeUndefined();
    const at = floor.sections.indexOf(checklist!);
    expect(floor.sections[at + 1]).toMatchObject({ source: "part", part: "bokning", label: "Boka ett första samtal" });
  });

  it("gives catering's «Så beställer ni.» the quote request, once, and no find-us instruction (F2)", () => {
    const catering = { ...rich, template: "mat", category: QUICK_THEMES.mat.label, variant: "catering" } as ThemedQuickSite;
    const floor = startPageFloor(catering, [], cubeDefaults(catering));
    expect(floor.sections.find((section) => section.heading === "Så beställer ni.")).toMatchObject({
      source: "draft", part: "offert", label: "Offertförfrågan", hint: alinaPlanPartHint("offert"),
    });
    expect(floor.sections.filter((section) => section.part === "offert")).toHaveLength(1);
    expect(floor.sections.some((section) => section.part === "hitta")).toBe(false);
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
    const renamed = startPageFloor(cafe, [], [], { headings: [{ key: "hero-start-1", title: "Priser och öppettider" }] });
    const sketch = projectMailSketch(cafe, renamed, "Kafé")!;
    expect(sketch.parts[0]).toMatchObject({ title: "Priser och öppettider", source: { name: "saas-hero" } });
    expect(sketch.tokens).toMatchObject({ background: "#fbf7ef", primary: "#302b25", fontHeading: "Georgia" });
    expect(projectMailSketch(cafe, renamed, "Kafé", undefined, "minimal")?.tokens.fontHeading).toBeNull();
    const floor = startPageFloor(cafe, [], alinaPlanDefaults(cafe as never));
    expect(floor.sections.slice(0, 2).map((section) => [section.source, section.kind, section.part]))
      .toEqual([["draft", "hero", "start"], ["draft", "offer", "utbud"]]);
    // The offer keeps the sketch's own heading, not the part's name (T1).
    expect(floor.sections[1].heading).toBe("För fikat och den lilla hungern.");
    expect(floor.sections.at(-1)?.part).toBe("kontakt");
    expect(Object.keys(PHOTO_OFFER_PART).sort()).toEqual(["barber", "cafe", "wilderness"]);
    expect(draftPlanParts(cafe)).toEqual(["start", "utbud"]);
  });

  // Dokument 05 §3C (2026-12-12): no count, but no important section lost. Without
  // a choice the plan's locked parts stand, as in every accepted choice.
  it("gives a list without a choice the plan's locked parts, start and contact, for every draft", () => {
    const locked = buildAlinaPlan(alinaPlanSiteFor(cafe)).filter((part) => part.locked).map((part) => part.id);
    expect(locked).toEqual(["start", "kontakt"]);
    for (const template of ["cafe", "barber", "wilderness"] as const) {
      const photo = { ...cafe, template } as typeof cafe;
      const floor = startPageFloor(photo, [], []);
      expect(floor.sections.map((section) => [section.source, section.part]), template)
        .toEqual([["draft", "start"], ["draft", PHOTO_OFFER_PART[template]], ["part", "kontakt"]]);
      expect(floor.sections.at(-1), template).toMatchObject({ label: "Kontakt", hint: alinaPlanPartHint("kontakt"), always: true });
      expect([floor.removed, floor.unchosen], template).toEqual([[], []]);
      // The default choice holds the same parts: no choice loses nothing the cube's own plan gives.
      expect(startPageFloor(photo, [], alinaPlanDefaults(alinaPlanSiteFor(photo))).sections.map((section) => section.part), template)
        .toEqual(expect.arrayContaining(floor.sections.map((section) => section.part)));
    }
    for (const site of everyThemedDraft()) {
      const parts = startPageFloor(site, [], []).sections.map((section) => section.part);
      expect(parts.filter((part) => part === "start"), nameOf(site)).toHaveLength(1);
      expect(parts.filter((part) => part === "kontakt"), nameOf(site)).toHaveLength(1);
    }
  });
});

describe("the table draft section ↔ part, for every theme", () => {
  it("locks each section's part for every theme and subtype, by what the section shows", () => {
    const seen: string[] = [];
    for (const site of everyThemedDraft(rich)) {
      const floor = startPageFloor(site, [], []);
      const got = quickDraftSections(site)
        .map((section, index) => `${section.feature?.id ?? section.kind}:${floor.sections[index].part ?? "-"}`)
        .join(" ");
      expect(got, nameOf(site)).toBe(EXPECTED[nameOf(site)]);
      seen.push(nameOf(site));
    }
    expect(seen.sort()).toEqual(Object.keys(EXPECTED).sort());
    // The fixture draws every section any theme has, so the table covers every kind of section.
    for (const template of QUICK_THEME_IDS) {
      const drawn = new Set(Object.entries(EXPECTED).filter(([key]) => key.startsWith(`${template}/`))
        .flatMap(([, row]) => row.split(" ").map((cell) => cell.split(":")[0])));
      for (const id of Object.keys(DRAFT_FEATURE_PART[template])) expect(drawn, `${template} ${id}`).toContain(id);
    }
  });

  it("lists every feature every theme can draw, and nothing else", () => {
    const themes = join(__dirname, "quick-themes", "themes");
    for (const template of QUICK_THEME_IDS) {
      const source = readFileSync(join(themes, `${template}.ts`), "utf8");
      const ids = new Set([...source.matchAll(/id:\s*"([a-z0-9-]+)",\s*placement:/g)].map((match) => match[1]));
      expect(Object.keys(DRAFT_FEATURE_PART[template]).sort(), template).toEqual([...ids].sort());
    }
    expect(Object.keys(DRAFT_OFFER_PART).sort()).toEqual([...QUICK_THEME_IDS].sort());
  });

  it("only has subtype rows for subtypes and sections the theme registry has", () => {
    for (const key of [...Object.keys(DRAFT_FEATURE_PART_BY_VARIANT), ...Object.keys(DRAFT_OFFER_PART_BY_VARIANT)]) {
      const [theme, variant] = key.split("/") as [QuickThemeId, string];
      expect(QUICK_THEME_IDS, key).toContain(theme);
      expect((QUICK_THEMES[theme].variants ?? []).map(({ id }) => id), key).toContain(variant);
    }
    for (const [key, row] of Object.entries(DRAFT_FEATURE_PART_BY_VARIANT)) {
      for (const id of Object.keys(row)) expect(Object.keys(DRAFT_FEATURE_PART[key.split("/")[0] as QuickThemeId]), key).toContain(id);
    }
  });

  it("never gives one part two sections, for any theme, subtype, company or choice", () => {
    for (const seed of [rich, bygg as ThemedQuickSite]) {
      for (const site of everyThemedDraft(seed)) {
        const plan = buildAlinaPlan(alinaPlanSiteFor(site)).map((part) => part.id);
        for (const chosen of [[], cubeDefaults(site), plan]) {
          const parts = partsOnPage(site, chosen);
          expect(new Set(parts).size, `${nameOf(site)} ${parts.join(",")}`).toBe(parts.length);
          for (const part of parts) expect(alinaPlanPartHint(part).length, nameOf(site)).toBeGreaterThan(40);
        }
      }
    }
    expect(DRAFT_KIND_PART).toEqual({ hero: "start", steps: "arbetssatt", about: "om-oss", contact: "kontakt" });
  });

  it("keeps a part to one section even if a table maps two sections to it (F1)", () => {
    const staffing = { ...rich, template: "utbildning", category: QUICK_THEMES.utbildning.label, variant: "bemanning" } as ThemedQuickSite;
    const table = DRAFT_FEATURE_PART_BY_VARIANT as Record<string, Record<string, string | null>>;
    const saved = table["utbildning/bemanning"];
    // As before the fix: both «För arbetsgivare och kandidater.» and «Vi vänder oss till.» map to «kunder».
    table["utbildning/bemanning"] = {};
    try {
      const floor = startPageFloor(staffing, [], cubeDefaults(staffing));
      expect(floor.sections.filter((section) => section.part === "kunder").map((section) => section.heading))
        .toEqual(["För arbetsgivare och kandidater."]);
      expect(floor.sections.find((section) => section.heading === "Vi vänder oss till."))
        .toMatchObject({ source: "draft", hint: DRAFT_ONLY_SECTION_HINT });
    } finally {
      table["utbildning/bemanning"] = saved;
    }
    // With the table as it is, unticking «kunder» takes out its section and leaves the audiences.
    const without = cubeDefaults(staffing).filter((id) => id !== "kunder");
    const headings = startPageFloor(staffing, [], without).sections.map((section) => section.heading);
    expect(headings).not.toContain("För arbetsgivare och kandidater.");
    expect(headings).toContain("Vi vänder oss till.");
  });

  it("has tables that map no part twice on their own, so the guard is only a safety net (F1)", () => {
    for (const seed of [rich, bygg as ThemedQuickSite]) {
      for (const site of everyThemedDraft(seed)) {
        const key = site.variant ? `${site.template}/${site.variant}` : "";
        const features = { ...DRAFT_FEATURE_PART[site.template], ...(key ? DRAFT_FEATURE_PART_BY_VARIANT[key] : undefined) };
        const offer = (key && DRAFT_OFFER_PART_BY_VARIANT[key]) || DRAFT_OFFER_PART[site.template];
        const mapped = quickDraftSections(site).flatMap((section) => {
          const part = section.kind === "feature" ? features[section.feature?.id ?? ""] ?? null
            : section.kind === "offer" ? offer : DRAFT_KIND_PART[section.kind];
          return part ? [part] : [];
        });
        expect(new Set(mapped).size, `${nameOf(site)} ${mapped.join(",")}`).toBe(mapped.length);
      }
    }
  });

  it("shows on the cube what the build makes: the plan's parts on the page are the ticked ones (SKISSGOLV2)", () => {
    for (const seed of [rich, bygg as ThemedQuickSite]) {
      for (const site of everyThemedDraft(seed)) {
        const plan = buildAlinaPlan(alinaPlanSiteFor(site));
        const inPlan = (ids: string[]) => ids.filter((id) => plan.some((part) => part.id === id)).sort();
        const cube = cubeDefaults(site);
        expect(inPlan(partsOnPage(site, cube)), nameOf(site)).toEqual([...cube].sort());
        // Every part the sketch shows and the plan has is ticked.
        for (const id of inPlan(draftPlanParts(site))) expect(cube, `${nameOf(site)} ${id}`).toContain(id);
        for (const part of plan) {
          if (part.locked) continue;
          const chosen = part.selected ? cube.filter((id) => id !== part.id) : [...cube, part.id];
          expect(inPlan(partsOnPage(site, chosen)), `${nameOf(site)} ${part.id}`).toEqual(inPlan(chosen));
        }
        // The hero leads and the contact section closes.
        const floor = startPageFloor(site, [], cube);
        const sketch = mailSketch(floor, "Test");
        expect(parseSketch(sketch)?.parts.map((p) => p.slot), nameOf(site)).toEqual(floor.sections.map((s) => s.part ?? null));
        expect(floor.sections[0].part, nameOf(site)).toBe("start");
        expect(floor.sections.at(-1)?.part, nameOf(site)).toBe("kontakt");
      }
    }
  });

  it("never takes a draft section away with the cube's defaults, for any theme or subtype", () => {
    for (const site of everyThemedDraft(rich)) {
      const floor = startPageFloor(site, [], cubeDefaults(site));
      const draft = floor.sections.filter((section) => section.source === "draft").map((section) => section.heading);
      expect(draft, nameOf(site)).toEqual(quickDraftSections(site).map((section) => section.heading));
      expect(floor.removed, nameOf(site)).toEqual([]);
    }
  });

  it("knows the plan's parts: every part the plans offer has an instruction", () => {
    for (const site of everyThemedDraft()) {
      for (const part of buildAlinaPlan(site)) expect(alinaPlanPartHint(part.id as never).length).toBeGreaterThan(40);
    }
  });
});
