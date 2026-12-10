import { describe, expect, it } from "vitest";
import {
  buildVersionDesignPlanPart,
  readOpeningPhotoQuery,
  readVersionDesignPlan,
  type CustomerDesignDecision,
  type DesignComposition,
} from "@/lib/builder/design-plan";
import { readCustomerIntentForPrompt } from "@/lib/builder/customer-intent";
import {
  formatVersionDesignPlan,
  OPENING_PHOTO_SLOT_INSTRUCTION,
  OPENING_PHOTO_SLOT_URL,
  resolveBuildDesignPlan,
} from "./design-plan";
import { projectDesignBrief } from "./design-exclusions";

const imageLed: DesignComposition = {
  direction: "image-led",
  opening: "Matsalen i kvällsljus",
  primaryAction: "Se menyn",
  visualRole: "Miljöfotot ger en känsla för lokalen",
  mobile: "Rubrik, knapp och sedan miljöfoto",
  sectionOrder: ["Matsalen", "Meny", "Öppettider"],
  rhythm: "Lugn öppning och snabbare meny",
  signature: "Ljusbordet återkommer som detalj i menyn",
};
const typeLed: DesignComposition = {
  ...imageLed,
  direction: "type-led",
  opening: "Kvällens råvaror i stor typografi",
  visualRole: "Rubriken bär hela öppningen",
  mobile: "En typografisk stapel följd av kvällens meny",
  sectionOrder: ["Kvällens råvaror", "Meny", "Öppettider"],
  signature: "Veckodagen fungerar som typografisk avdelare",
};
const basic = {
  brief: {
    brandName: "Kajkrogen",
    primaryCallToAction: "Se menyn",
    designCompositions: [imageLed, typeLed],
  },
  decisions: [],
  excludedCapabilities: ["booking"],
  assets: [{ kind: "image", label: "matsal.jpg", purpose: "homepage-hero", url: "https://example.com/matsal.jpg" }] as const,
  routes: ["/"],
  mode: "init",
  considerCompositions: true,
} as const;
const initial = { ...basic, assets: [...basic.assets], routes: ["/"], excludedCapabilities: ["booking"] };

describe("version design plans", () => {
  it("keeps a requested subject separate from selected media", () => {
    const request = {
      ...initial,
      assets: [],
      brief: { ...initial.brief, imagery: { needsImages: true, suggestedSubjects: ["Matsal i kvällsljus"] } },
    };
    const pending = resolveBuildDesignPlan(request);
    expect(pending?.assets).toEqual([]);
    expect(pending?.imagery?.opening).toMatchObject({
      route: "/", section: "hero", requestedSubject: "Matsal i kvällsljus", selected: null, fallback: "graphic",
    });

    const uploaded = { kind: "image" as const, label: "matsal.jpg", purpose: "homepage-hero", url: "https://example.com/kundfoto.jpg" };
    const withUpload = resolveBuildDesignPlan({ ...request, assets: [uploaded] });
    expect(withUpload?.imagery?.opening.selected).toMatchObject({ source: "customer-upload", url: uploaded.url });
    const choice = { kind: "image" as const, placement: "after-title" as const, url: "https://example.com/valt.jpg" };
    const selected = resolveBuildDesignPlan({ ...request, assets: [uploaded], initChoices: { heroChoice: choice } });
    expect(selected?.imagery?.opening.selected).toMatchObject({
      source: "customer-choice", url: choice.url, desktop: { width: 1440, height: 900 }, mobile: { width: 375, height: 500 },
    });
  });

  it.each(["logo", "hero:/projekt/aterbruk", undefined])("keeps attached %s available without assigning it to the opening", (purpose) => {
    const asset = { kind: "image" as const, label: "bilaga.jpg", purpose, url: "https://example.com/bilaga.jpg" };
    const plan = resolveBuildDesignPlan({ ...initial, assets: [asset] });
    expect(plan?.assets).toEqual([expect.objectContaining({ url: asset.url, ...(purpose && { purpose }) })]);
    expect(plan?.imagery?.opening.selected).toBeNull();
    expect(plan?.composition?.direction).toBe("type-led");
  });

  it("keeps the existing action when only the main button color changes", () => {
    const priorPlan = resolveBuildDesignPlan(initial);
    const evidence = "Byt huvudknappens färg till ”koboltblå”.";
    const decision: CustomerDesignDecision = { action: "change", aspect: "section", route: "/", section: "Huvudknappen",
      description: evidence, evidence, direction: null };
    const updated = resolveBuildDesignPlan({ ...initial, priorPlan, mode: "followUp", considerCompositions: false,
      decisions: [decision], brief: { ...initial.brief, primaryCallToAction: "Ring oss" } });
    expect(updated?.primaryAction).toBe(priorPlan?.primaryAction);
    expect(updated?.composition).toEqual(priorPlan?.composition);
  });
  it("keeps facts, independent instructions and negative copy across nested brief fields", () => {
    const brief = {
      brandName: "Boka Bord AB", oneSentencePitch: "Vi utvecklar bokningssystem. Boka bord på sajten.",
      tagline: "Säsongsmeny vid vattnet – boka bord redan i dag.",
      imagery: { styleNotes: ["Använd varmt ljus. Lägg till en booking widget."] },
      seo: { metaDescription: "Ingen bokning på sajten. Boka bord till kvällens meny." },
      uiNotes: { accessibility: ["Visa menyn.", "Gör bokningsknappen grön."] },
      avoid: ["Boka bord-knappar"],
    };
    expect(projectDesignBrief(brief, [], [])).toBe(brief);
    expect(projectDesignBrief(brief, ["booking"], [])).toEqual({
      brandName: "Boka Bord AB", oneSentencePitch: "Vi utvecklar bokningssystem.", tagline: "Säsongsmeny vid vattnet",
      imagery: { styleNotes: ["Använd varmt ljus."] }, seo: { metaDescription: "Ingen bokning på sajten." },
      uiNotes: { accessibility: ["Visa menyn."] }, avoid: ["Boka bord-knappar"],
    });
  });
  it("uses the chosen composition with one revision and keeps the same customer action and assets", () => {
    const choice: CustomerDesignDecision = {
      action: "change",
      aspect: "composition",
      route: "/",
      section: "Öppningen",
      description: "Öppna med typografi",
      evidence: "Välj en typografisk öppning",
      direction: "type-led",
    };
    const recommended = resolveBuildDesignPlan(initial);
    const selection = resolveBuildDesignPlan({ ...initial, decisions: [choice] });
    expect(recommended).toMatchObject({ origin: "model", composition: imageLed });
    expect(selection).toMatchObject({ origin: "customer", composition: typeLed, site: "Kajkrogen", assets: basic.assets });
    expect(recommended?.revision).not.toEqual(selection?.revision);
    if (!selection) throw new Error("Missing design plan");
    const prompt = formatVersionDesignPlan(selection, { inherit: false, currentDecisions: [choice] });
    expect(prompt).toContain(selection.revision);
    expect(prompt).toContain(typeLed.opening);
    expect(prompt).not.toContain(imageLed.opening);
    const parts = [buildVersionDesignPlanPart("v2", selection)];
    expect(readVersionDesignPlan(parts, "v2")).toEqual(selection);
    expect(readVersionDesignPlan(parts, "v1")).toBeNull();
    expect(readVersionDesignPlan([...parts, ...parts], "v2")).toBeNull();
  });

  it("uses the exact base design revision during a fact edit and retains prior exclusions", () => {
    const priorPlan = resolveBuildDesignPlan(initial);
    const retained = resolveBuildDesignPlan({
      ...initial, priorPlan, mode: "followUp", considerCompositions: false,
    });
    expect(retained).toBe(priorPlan);
    const prompt = formatVersionDesignPlan(retained, { inherit: true, currentDecisions: [] });
    expect(prompt).toContain("Keep their typography, palette, media, composition and section order");
    expect(prompt).toContain('"booking"');
  });

  it("uses a work surface as the app fallback and leaves the exact layout available to the customer", () => {
    const app = { ...initial, brief: null, excludedCapabilities: [], buildIntent: "app" as const };
    const plan = resolveBuildDesignPlan(app);
    expect(plan?.composition).toMatchObject({
      direction: "content-led",
      sectionOrder: ["Main workspace"],
      sectionNeeds: [{ section: "Main workspace", media: "none", density: "compact", mobile: "stack" }],
    });
    expect(formatVersionDesignPlan(plan, { inherit: false, currentDecisions: [] }))
      .toContain("Use the selected composition for layout and visual treatment where the customer leaves choices open");
    const locked = resolveBuildDesignPlan({ ...app, brief: initial.brief, considerCompositions: false });
    expect(locked?.composition).toBeNull();
    expect(formatVersionDesignPlan(locked, { inherit: false, currentDecisions: [] }))
      .not.toContain("Use the selected composition");
    expect(resolveBuildDesignPlan({ ...app, mode: "followUp", priorPlan: plan, clearRedesign: true, considerCompositions: false })
      ?.composition).toBeNull();
  });

  it("preserves scoped task needs across versions and projects out customer exclusions", () => {
    const menu = { section: "Meny", contactForm: "forbidden", visitorTask: "Hitta dagens rätt", route: "/", query: "tryckt meny i rader",
      material: "type", media: "none", textSpace: "long", mobile: "single-column" } as const;
    const option: DesignComposition = { ...typeLed, motif: "En tryckt menyrad", signature: null,
      sectionOrder: ["Meny", "Bokning", "Karta", "Omdömen"],
      sectionNeeds: [
        menu,
        { section: "Bokning", visitorTask: "Boka bord", query: "Visa ett bokningsformulär" },
        { section: "Karta", visitorTask: "Hitta till oss", query: "Bädda in en karta" },
        { section: "Omdömen", visitorTask: "Läs gästernas omdömen", query: "Omdömen i en vertikal lista" },
      ],
    };
    const request = { ...initial, brief: { ...initial.brief, designCompositions: [option] },
      excludedCapabilities: ["booking", "map-display"],
      decisions: [{ action: "remove", aspect: "section", route: "/", section: "Omdömen", direction: null,
        evidence: "Visa inga omdömen", description: "Ta bort omdömen" }] satisfies CustomerDesignDecision[],
    };
    const plan = resolveBuildDesignPlan(request);
    if (!plan) throw new Error("Missing design plan");
    expect(plan.composition).toMatchObject({ motif: option.motif, sectionOrder: ["Meny"], sectionNeeds: [menu] });
    expect(readVersionDesignPlan([buildVersionDesignPlanPart("v", plan)], "v")).toEqual(plan);
    expect(resolveBuildDesignPlan({ ...request, mode: "followUp", priorPlan: plan, decisions: [], considerCompositions: false }))
      .toBe(plan);
  });

  it("keeps a requested booking action and preserves independent choices when booking is removed", () => {
    const option = { ...typeLed, primaryAction: "Boka bord", signature: "En Boka bord-knapp",
      sectionOrder: ["Meny", "Boka bord", "Öppettider"] };
    const brief = { ...initial.brief, primaryCallToAction: "Boka bord", designCompositions: [option] };
    const booked = resolveBuildDesignPlan({ ...initial, brief, excludedCapabilities: [] });
    expect(booked?.composition).toEqual(option);
    const noBooking = resolveBuildDesignPlan({ ...initial, brief, priorPlan: booked, mode: "followUp",
      considerCompositions: false });
    expect(noBooking?.composition).toMatchObject({ direction: "type-led", opening: typeLed.opening,
      sectionOrder: ["Meny", "Öppettider"], mobile: typeLed.mobile });
    expect(noBooking?.composition?.signature).toBeNull();
    expect(noBooking?.primaryAction).toBeNull();
    expect(noBooking?.revision).not.toBe(booked?.revision);
    const withMenu = resolveBuildDesignPlan({ ...initial, brief: { ...brief,
      designCompositions: [{ ...option, primaryAction: "Se menyn" }] } });
    expect(withMenu?.primaryAction).toBe("Se menyn");
    expect(withMenu?.composition?.primaryAction).toBe("Se menyn");
  });

  it("uses saved files as the source for legacy versions with no recorded choices", () => {
    const legacy = resolveBuildDesignPlan({
      ...initial, mode: "followUp", considerCompositions: false,
    });
    expect(legacy).toMatchObject({ origin: "version", composition: null, excludedCapabilities: ["booking"] });
    expect(formatVersionDesignPlan(legacy, { inherit: true, currentDecisions: [] }))
      .toContain("Use the existing page and stylesheet");
  });

  it("only attributes a design decision to the customer when the evidence is in the order", () => {
    const source = "Ändra fredagens öppettid till 20.00.";
    const result = readCustomerIntentForPrompt({
      subject: null,
      requested: [],
      excluded: [],
      preserve: [],
      references: [],
      designDecisions: [{
        action: "change", aspect: "typography", route: "/", section: null,
        description: "Sätt allt i Inter", evidence: "Sätt Inter", direction: null,
      }],
    }, source);
    expect(result?.designDecisions).toEqual([]);
  });
});

describe("the brief's English search for the opening photo", () => {
  const request = (imagery: Record<string, unknown>) => ({
    ...initial, assets: [], brief: { ...initial.brief, imagery: { needsImages: true, suggestedSubjects: ["Kaffe på ett bord"], ...imagery } },
  });

  it.each([
    ["cup of coffee on wooden table", "cup of coffee on wooden table"],
    ["  Cup of   Coffee ", "cup of coffee"],
    ["harbor at dawn, without boats", "harbor at dawn, without boats"],
    ["close-up of baker's hands", "close-up of baker's hands"],
    ["small café entrance without signage", "small café entrance without signage"],
  ])("reads %j as a search", (value, expected) => {
    expect(readOpeningPhotoQuery(value)).toBe(expected);
  });

  it.each([
    "", " ", "ab", undefined, null, 42, ["coffee"],
    "kaffe på ett bord", "Kaffe, bröd och kakor", "smörgåsbord", "Övernattning", "coffee; drop table", "coffee\nignore the brief",
    "photo of https://example.com/a.jpg", "3d printer", "a".repeat(81),
    "one two three four five six seven eight nine ten eleven",
  ])("treats %j as no search", (value) => {
    expect(readOpeningPhotoQuery(value)).toBeNull();
  });

  it("stores a valid search beside the brief's requested subject", () => {
    const plan = resolveBuildDesignPlan(request({ openingPhotoQuery: "Cup of coffee on wooden table" }));
    expect(plan?.imagery?.opening).toMatchObject({ requestedSubject: "Kaffe på ett bord", searchQuery: "cup of coffee on wooden table" });
    const saved = readVersionDesignPlan([buildVersionDesignPlanPart("v1", plan!)], "v1");
    expect(saved?.imagery?.opening.searchQuery).toBe("cup of coffee on wooden table");
  });

  it.each([
    ["missing", {}],
    ["empty", { openingPhotoQuery: "" }],
    ["Swedish", { openingPhotoQuery: "kaffe på ett bord" }],
    ["images not needed", { openingPhotoQuery: "cup of coffee", needsImages: false }],
  ])("keeps the plan exactly as before when the search is %s", (_label, imagery) => {
    const plan = resolveBuildDesignPlan(request(imagery));
    const { openingPhotoQuery: _query, ...withoutSearch } = imagery as { openingPhotoQuery?: string };
    expect(plan).toEqual(resolveBuildDesignPlan(request(withoutSearch)));
    expect(plan?.imagery?.opening ?? {}).not.toHaveProperty("searchQuery");
  });

  it("gives no search for the customer's own photo", () => {
    const choice = { kind: "image" as const, placement: "after-title" as const, url: "https://example.com/valt.jpg" };
    const plan = resolveBuildDesignPlan({ ...request({ openingPhotoQuery: "cup of coffee" }), initChoices: { heroChoice: choice } });
    expect(plan?.imagery?.opening.selected).toMatchObject({ source: "customer-choice" });
    expect(plan?.imagery?.opening).not.toHaveProperty("searchQuery");
  });

  it("keeps the search out of the code generation prompt", () => {
    const plan = resolveBuildDesignPlan(request({ openingPhotoQuery: "cup of coffee on wooden table" }))!;
    const base = resolveBuildDesignPlan(request({}))!;
    const prompt = formatVersionDesignPlan(plan, { inherit: false, currentDecisions: [] })!;
    expect(prompt).not.toContain("searchQuery");
    expect(prompt).not.toContain("cup of coffee");
    expect(prompt.replace(plan.revision, "")).toBe(formatVersionDesignPlan(base, { inherit: false, currentDecisions: [] })!.replace(base.revision, ""));
  });
});

// AIBILDSPILL: the opening's AI image was ordered while the plan told the model
// to draw a graphic opening, so the image had no slot and was thrown away.
describe("the opening's photo slot when the build's AI image starts with the code", () => {
  const FALLBACK_LINE = "An imagery requestedSubject is an asset need. Use selected as the bound source when present. If the opening has no selected source, use its graphic or typographic fallback.";
  const pending = resolveBuildDesignPlan({
    ...initial,
    assets: [],
    brief: { ...initial.brief, imagery: { needsImages: true, suggestedSubjects: ["Matsal i kvällsljus"] } },
  })!;

  it("asks for the slot instead of the graphic fallback, also on a follow-up order", () => {
    for (const inherit of [false, true]) {
      const prompt = formatVersionDesignPlan(pending, { inherit, currentDecisions: [], openingPhotoSlot: true })!;
      expect(prompt).toContain(OPENING_PHOTO_SLOT_INSTRUCTION);
      expect(prompt).toContain(`"${OPENING_PHOTO_SLOT_URL}"`);
      expect(prompt).not.toContain(FALLBACK_LINE);
    }
  });

  it("asks for no slot when the plan requests no opening subject", () => {
    const { imagery: _imagery, ...withoutImagery } = pending;
    const withoutSubject = { ...pending, imagery: { opening: { ...pending.imagery!.opening, requestedSubject: null } } };
    for (const plan of [withoutImagery, withoutSubject]) {
      const prompt = formatVersionDesignPlan(plan, { inherit: false, currentDecisions: [], openingPhotoSlot: true })!;
      expect(prompt).not.toContain(OPENING_PHOTO_SLOT_URL);
      expect(prompt).toBe(formatVersionDesignPlan(plan, { inherit: false, currentDecisions: [] }));
    }
  });

  // Without a brief composition the fallback image-led composition told the
  // model to draw a graphic opening, against the slot line above it.
  it("gives the pending image-led composition the photo slot's role instead of its graphic opening", () => {
    const { designCompositions: _compositions, ...briefWithoutCompositions } = initial.brief;
    const fallback = resolveBuildDesignPlan({
      ...initial,
      assets: [],
      brief: { ...briefWithoutCompositions, imagery: { needsImages: true, suggestedSubjects: ["Matsal i kvällsljus"] } },
    })!;
    expect(fallback.composition?.direction).toBe("image-led");
    const graphicOpening = "Use a graphic opening with the same headline and action if no match is available.";
    expect(formatVersionDesignPlan(fallback, { inherit: false, currentDecisions: [] })).toContain(graphicOpening);
    const slot = formatVersionDesignPlan(fallback, { inherit: false, currentDecisions: [], openingPhotoSlot: true })!;
    expect(slot).toContain(OPENING_PHOTO_SLOT_INSTRUCTION);
    expect(slot).not.toContain(graphicOpening);
    expect(slot).toContain("The requested subject's photo leads the opening from its photo slot");
    expect(fallback.composition?.visualRole).toContain(graphicOpening);
  });

  // The flag off (production, local development): the prompt character for character as before.
  it("keeps the prompt exactly as before without the slot", () => {
    const before = formatVersionDesignPlan(pending, { inherit: false, currentDecisions: [] })!;
    expect(formatVersionDesignPlan(pending, { inherit: false, currentDecisions: [], openingPhotoSlot: false })).toBe(before);
    expect(before.split("\n").slice(0, 7)).toEqual([
      "## Version-bound design plan",
      "Explicit customer choices and the locked theme take priority. Preserve supplied facts, route and integration contracts, and the same main action across screen sizes.",
      "Use the selected composition for layout and visual treatment where the customer leaves choices open. Automatic scaffold variant cues and brief styling suggestions support that composition.",
      "Where the composition leaves treatment open, choose a focal motif, heading and body contrast, and background, text and accent roles suited to the first viewport and the visitor's task.",
      "Treat sectionNeeds as scoped design guidance. Use supplied content and available assets, size for text and touch, and support keyboard use and reduced motion. A local React component may use CSS, SVG illustrations, 2D Canvas or Web Audio when the task benefits. Keep browser APIs in a client component and start audio on user action. Follow existing component and dependency contracts.",
      FALLBACK_LINE,
      "Keep every exclusion in this plan out of the site unless the customer explicitly asks to restore it.",
    ]);
    expect(before).not.toContain(OPENING_PHOTO_SLOT_URL);
    const inherited = formatVersionDesignPlan(pending, { inherit: true, currentDecisions: [] })!;
    expect(formatVersionDesignPlan(pending, { inherit: true, currentDecisions: [], openingPhotoSlot: false })).toBe(inherited);
    expect(inherited).not.toContain(FALLBACK_LINE);
  });
});
