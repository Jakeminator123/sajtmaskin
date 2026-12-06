// @vitest-environment node
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { detectSectionTypes } from "../data/shadcn-recipe-search";
import { THEME_CLUSTERS } from "@/lib/builder/theme-presets";
import type { DesignPlan } from "@/lib/builder/design-plan";

const mira =
  "Bygg en svensk portfolio för fotografen Mira Sand. Hon arbetar med kustlandskap och analoga porträtt. Startsidan ska öppna med ett stort fotografi och en kort rubrik. Visa tre namngivna projekt i ett bildgalleri. Besökaren ska kunna öppna ett projekt och hitta kontaktuppgifter via menyn. Använd varmvit bakgrund, kolsvart text och roströd accent. Skriv inga påhittade priser, omdömen eller kundsiffror.";
const runa =
  "Bygg en svensk landningssida för Runa Signal, en tjänst för små körer att planera repetitioner. Välj stilvariant bold-startup. Använd varmvit bakgrund, plommonfärgade rubriker och fotografier från repetitionsrum. Visa tre funktioner, en veckovy och en knapp ”Se veckovyn” som fungerar. Utelämna siffersektioner, kundloggor och påståenden om användarantal.";
const bakery =
  "Visa bageriets prislista. Ta med Karins godkända omdöme. Inga påhittade priser eller kundsiffror.";
const palette = { background: "#fffcf5", text: "#121212", accent: "#a3432c" };
const pickedHeroes = [
  { kind: "video", placement: "after-title", url: "https://assets.test/selected.mp4?v=2" },
  { kind: "image", placement: "before-title", url: "https://assets.test/selected.webp" },
  { kind: "none" },
] as const;
const inputs = [
  { prompt: mira },
  { prompt: mira, brief: { visualDirection: { colorPalette: palette } } },
  {
    prompt: mira,
    brief: { visualDirection: { colorPalette: palette } },
    designThemePreset: "red",
    colorModeHint: "light",
  },
  { prompt: runa, scaffoldMode: "manual", scaffoldId: "landing-page" },
  {
    prompt: bakery,
    brief: { mustHave: ["Rågbröd 58 kr", "Karin: Brödet håller sig saftigt hela veckan."] },
  },
  {
    prompt: "Portfolio photography gallery. Välj stilvariant showcase-bold.",
    scaffoldMode: "manual",
    scaffoldId: "portfolio",
  },
  ...pickedHeroes.map(heroChoice => ({
    prompt: "Bygg en portfoliosida.",
    scaffoldMode: "manual", scaffoldId: "portfolio", styleChoiceHint: "minimal",
    initBuildChoices: {
      variantId: "showcase-bold", heroChoice,
      dossierIds: ["gallery-lightbox", "resend-contact-form"], primaryDossierId: "gallery-lightbox",
    },
  })),
  {
    prompt: "Bygg en enkel svensk webbplats för kvällskrogen Kajkrogen. Visa menyn och öppettiderna. Ingen bokning.",
    buildMethod: "freeform",
    scaffoldMode: "manual",
    scaffoldId: "landing-page",
    styleChoiceHint: "minimal",
    brief: {
      brandName: "Kajkrogen",
      primaryCallToAction: "Se menyn",
      visualDirection: { colorPalette: palette, typography: { headings: "Inter", body: "Inter" } },
      pages: [{ path: "/", sections: [{ heading: "Meny" }, { heading: "Öppettider" }] }],
    },
  },
];

// Exercise the real CJS static core loader, scaffold serializer, variant pick,
// pruning, and final composer together. No model or registry HTTP calls.
const output = execFileSync(
  process.execPath,
  [
    "--import",
    "tsx",
    "-e",
    `
  const { resolveOrchestrationBase, finalizeOrchestrationPrompts } = require("./src/lib/gen/orchestrate.ts");
  const { buildFollowUpContract } = require("./src/lib/gen/orchestration-snapshot.ts");
  const { buildVersionDesignPlanPart, readVersionDesignPlan } = require("./src/lib/builder/design-plan.ts");
  const { buildOwnEngineGenerationStreamMeta } = require("./src/lib/own-engine/session/own-engine-build-session.ts");
  (async () => {
    const result = [];
    for (const item of JSON.parse(process.argv[1])) {
      const input = { buildIntent: "website", generationMode: "init", scaffoldMode: "auto",
        embeddingScaffoldMatch: false, rawPrompt: item.prompt, ...item };
      const base = await resolveOrchestrationBase(input, { includeRemoteUiRecipes: false });
      const final = await finalizeOrchestrationPrompts(base, input);
      result.push({ variant: final.variantId, prompt: final.engineSystemPrompt, designPlan: base.buildSpec.designPlan });
    }
    const first = result.at(-1);
    for (const priorDesignPlan of [first.designPlan, null]) {
      const request = "Ändra fredagens öppettid till 20.00.";
      const input = {
        buildIntent: "website", generationMode: "followUp",
        scaffoldMode: "manual", scaffoldId: "landing-page", persistedScaffoldId: "landing-page",
        embeddingScaffoldMatch: false, prompt: request, rawPrompt: request,
        priorDesignPlan, previousFilesCount: 2, previousFilePaths: ["app/page.tsx", "app/globals.css"],
        existingRoutePaths: ["/"], followUpContract: buildFollowUpContract({
          snapshot: { removedCapabilities: ["booking"] }, existingRoutePaths: ["/"], existingShellRoutePaths: [],
        }),
      };
      const base = await resolveOrchestrationBase(input, { includeRemoteUiRecipes: false });
      const final = await finalizeOrchestrationPrompts(base, input);
      result.push({ variant: final.variantId, prompt: final.engineSystemPrompt, designPlan: base.buildSpec.designPlan });
    }
    const request = "Bygg en kvällskrog. Visa menyn och öppettiderna. Ingen bokning. Använd Garamond för rubriker. Använd Inter för brödtext.";
    const option = { direction: "image-led", opening: "Placera bokningsformuläret överst i restaurangbilden",
      primaryAction: "Boka bord", visualRole: "Bokningsknappen dominerar fotot", mobile: "Helskärmsbild före rubriken i mobilen",
      sectionOrder: ["Meny", "Boka bord"], rhythm: "Leda ögat mot bokningsformuläret", signature: "En Boka bord-knapp" };
    const business = "Vi utvecklar bokningssystem åt restauranger.";
    const customerFact = "Vår kund Kajkrogen berättar att gäster kan boka bord på deras egen webbplats.";
    const phone = "Boka bord via telefon 08-123 45 67.";
    const sharedChannels = ["Boka bord via telefon 08-123 45 67 eller på webben.", "Boka bord på webben eller via telefon 08-123 45 67."];
    const productSection = { type: "features", heading: "Våra bokningssystem",
      bullets: ["Integration med kassasystem", "Support dygnet runt", business] };
    const bookingCta = { type: "cta", heading: "Boka bord i kväll", bullets: ["Välj ditt bord"] };
    const shortCta = { type: "cta", heading: "Boka", bullets: ["Välj tid"] };
    const hostedScheduler = { type: "custom", heading: "Bokningskalender", bullets: ["Bädda in cal.com/kajkrogen"] };
    const pitchActions = ["Boka bord till kvällens meny.", "För kvällens meny: Boka bord på webben.", "Gäster kan enkelt boka bord på webben."];
    const badBrief = { brandName: "Kajkrogen", domainProfile: "restaurant", primaryCallToAction: "Boka bord",
      oneSentencePitch: [business, ...pitchActions, customerFact].join(" "),
      mustHave: ["E-post: bokning@kajkrogen.se", "Lägg till ett bokningsformulär"],
      pages: [{ path: "/", sections: [{ type: "kontakt", heading: "Kontakt", bullets: ["Email: booking@example.com", phone + " Boka bord på webben.", ...sharedChannels] },
        { ...productSection, bullets: [...productSection.bullets, "Bokningsknapp", "Cal.com", "Lägg till ett bokningsformulär"] },
        bookingCta, shortCta, hostedScheduler] }],
      uiNotes: { interactions: ["Knapp i menyn: Boka bord.", "Öppna veckans meny."], components: ["Bokningsknapp"] },
      avoid: ["Boka bord-knappar"],
      imagery: { needsImages: true, suggestedSubjects: ["Matsalen i kvällsljus"] },
      designCompositions: [option], visualDirection: { typography: { headings: "Inter", body: "Inter" } } };
    const typography = { action: "change", aspect: "typography", route: null, section: null, direction: null,
      evidence: "Använd Garamond för rubriker", description: "Använd Garamond för rubriker" };
    const bodyFont = { ...typography, evidence: "Använd Inter för brödtext", description: "Använd Inter för brödtext" };
    const intent = { subject: null, requested: [], excluded: [], preserve: [], references: [], designDecisions: [typography, bodyFont] };
    const initial = { buildIntent: "website", generationMode: "init", scaffoldMode: "manual", scaffoldId: "landing-page",
      buildMethod: "freeform", embeddingScaffoldMatch: false, prompt: request, rawPrompt: request, brief: badBrief, customerIntent: intent };
    const sharedFont = "Använd Garamond för både rubriker och brödtext.";
    async function run(input) {
      const base = await resolveOrchestrationBase(input, { includeRemoteUiRecipes: false });
      const final = await finalizeOrchestrationPrompts(base, input);
      const meta = buildOwnEngineGenerationStreamMeta({ orchestrationBase: base, buildSpec: base.buildSpec, strategyMeta: {},
        metaBrief: input.brief, routeVariant: input.generationMode === "init" ? "new-chat" : "follow-up" });
      const plan = readVersionDesignPlan([buildVersionDesignPlanPart("v", meta.buildSpec.designPlan)], "v");
      return { plan, matchesSse: final.engineSystemPrompt.includes(plan.revision), briefCTA: meta.briefSummary?.primaryCTA,
        proposesBooking: ["Placera bokningsformuläret", '"Boka bord"', "Knapp i menyn: Boka bord.",
          "Boka bord till kvällens meny.", "a single Reserve / Boka bord button", "contact, booking/reservation, opening hours"].some(
          (line) => final.engineSystemPrompt.toLowerCase().includes(line.toLowerCase())),
        pitchActionsInPrompt: pitchActions.filter(line => final.engineSystemPrompt.includes(line)),
        factsInPrompt: [business, customerFact].filter(line => final.engineSystemPrompt.includes(line)),
        pitchActionsInMetadata: pitchActions.filter(line => JSON.stringify(meta).includes(line)),
        keptBusiness: base.effectiveBrief.oneSentencePitch,
        keptInteraction: base.effectiveBrief.uiNotes.interactions,
        keptVeto: base.effectiveBrief.avoid,
        contacts: ["bokning@kajkrogen.se", "booking@example.com"].filter(email => final.engineSystemPrompt.includes(email)),
        phoneInPrompt: final.engineSystemPrompt.includes(phone),
        primaryCtaLine: final.engineSystemPrompt.split("\\n").find(line => line.includes("**Primary CTA:**")),
        phoneBullets: base.effectiveBrief.pages[0].sections.find(s => s.heading === "Kontakt")?.bullets.slice(1),
        sharedWebInPrompt: sharedChannels.filter(line => final.engineSystemPrompt.includes(line)),
        inheritedCrop: final.engineSystemPrompt.includes("subject-aware image crop"),
        inheritedOpening: final.engineSystemPrompt.includes("Lead with the relevant customer or brief image"),
        suggestsDiningPhoto: final.engineSystemPrompt.includes("Matsalen i kvällsljus"),
        productSectionInPrompt: final.engineSystemPrompt.includes(
          "features — " + productSection.heading + ": " + productSection.bullets.join("; ")),
        productBullets: base.effectiveBrief.pages[0].sections.find(s => s.type === "features")?.bullets,
        bookingSectionsInPrompt: [bookingCta, shortCta, hostedScheduler].filter(section =>
          final.engineSystemPrompt.includes(section.heading + ": " + section.bullets.join("; "))).map(section => section.heading),
        includesJointFontOrder: final.engineSystemPrompt.includes(sharedFont),
        includesBookingForm: final.engineSystemPrompt.includes("Lägg till ett bokningsformulär"),
        storedDecisionsInPrompt: plan.sectionDecisions.filter(d => final.engineSystemPrompt.includes(d.description)).map(d => d.description),
        sseBlueprint: meta.deepBriefBlueprint,
        locksWrongFont: final.engineSystemPrompt.includes("headings Inter, body Inter"),
        keepsFont: final.engineSystemPrompt.includes("Garamond"),
        oldMobile: final.engineSystemPrompt.includes(option.mobile) };
    }
    const ordered = await run(initial);
    const rawVeto = "Vi säljer bokningssystem. Ingen bokningsfunktion på vår sajt.";
    const withoutIntent = await run({ ...initial, prompt: rawVeto, rawPrompt: rawVeto, customerIntent: null });
    const positiveRequest = "Gäster ska kunna boka bord på webben.";
    const allowed = await run({ ...initial, prompt: positiveRequest, rawPrompt: positiveRequest,
      brief: { ...badBrief, avoid: [] } });
    const prior = { ...ordered.plan, primaryAction: "Boka bord", composition: option };
    const facts = "Ändra fredagens öppettid till 20.00.";
    const follow = { ...initial, generationMode: "followUp", prompt: facts, rawPrompt: facts, customerIntent: null,
      priorDesignPlan: prior, previousFilesCount: 2, previousFilePaths: ["app/page.tsx", "app/globals.css"],
      existingRoutePaths: ["/"], followUpContract: buildFollowUpContract({ snapshot: { removedCapabilities: ["booking"] },
      existingRoutePaths: ["/"], existingShellRoutePaths: [] }) };
    const change = "Byt bara startsidans öppning till en typografisk komposition utan bild.";
    const refine = { action: "change", aspect: "composition", route: "/", section: "öppning", direction: "type-led",
      description: "En typografisk öppning utan bild", evidence: change };
    const upgraded = await run(follow);
    const older = await run({ ...follow, priorDesignPlan: null });
    const redesigned = await run({ ...follow, rawPrompt: change, prompt: change, followUpIntent: "clear-refine",
      customerIntent: { ...intent, designDecisions: [refine] } });
    const footerOrder = "Gör bara sidfoten innehållsdriven.";
    const footerDecision = { ...refine, section: "sidfoten", direction: "content-led", evidence: footerOrder, description: footerOrder };
    const footer = await run({ ...follow, priorDesignPlan: ordered.plan, rawPrompt: footerOrder, prompt: footerOrder,
      customerIntent: { ...intent, designDecisions: [footerDecision] } });
    const newFont = "Byt brödtextens typsnitt till Lora.";
    const replacement = { ...bodyFont, evidence: newFont, description: newFont };
    const afterFont = await run({ ...follow, priorDesignPlan: footer.plan, rawPrompt: newFont, prompt: newFont,
      customerIntent: { ...intent, designDecisions: [replacement] } });
    const later = await run({ ...follow, priorDesignPlan: afterFont.plan });
    const quote = "Bygg bara om sidfoten till en innehållsdriven komposition.";
    const unscopedFooter = await run({ ...follow, priorDesignPlan: ordered.plan, prompt: quote, rawPrompt: quote,
      customerIntent: { ...intent, designDecisions: [{ ...footerDecision, description: quote, evidence: quote, section: null }] } });
    const jointRequest = "Bygg en kvällskrog. Ingen bokning. " + sharedFont;
    const joint = await run({ ...initial, prompt: jointRequest, rawPrompt: jointRequest,
      customerIntent: { ...intent, designDecisions: [{ ...typography, description: sharedFont, evidence: sharedFont }] } });
    const partial = await run({ ...follow, priorDesignPlan: joint.plan, rawPrompt: newFont, prompt: newFont,
      customerIntent: { ...intent, designDecisions: [replacement] } });
    const neutral = await run({ ...follow, priorDesignPlan: partial.plan });
    const chooseImage = "Använd en bildledd öppning på startsidan.";
    const chooseDecision = { ...refine, direction: "image-led", evidence: chooseImage, description: chooseImage };
    const imageBase = await run({ ...initial, prompt: chooseImage, rawPrompt: chooseImage, brief: { ...badBrief, designCompositions: [] },
      customerIntent: { ...intent, designDecisions: [chooseDecision] } });
    async function removeImages(route, section, request) {
      return run({ ...follow, priorDesignPlan: imageBase.plan, prompt: request, rawPrompt: request,
        customerIntent: { ...intent, designDecisions: [{ action: "remove", aspect: "imagery", route, section,
          description: request, evidence: request, direction: null }] } });
    }
    const removed = await removeImages(null, null, "Ta bort alla bilder från sajten.");
    const afterRemoval = await run({ ...follow, priorDesignPlan: removed.plan });
    const otherRoute = await removeImages("/besok", null, "Ta bort alla bilder på /besok.");
    const footerImages = await removeImages("/", "sidfoten", "Ta bara bort bilderna i sidfoten.");
    const menuBrief = { ...badBrief, primaryCallToAction: "Se menyn" };
    const menuBase = await run({ ...initial, brief: menuBrief });
    const ctaOrder = "Byt huvudknappen från ”Se menyn” till ”Ring oss”.";
    const replaceCta = { action: "change", aspect: "section", route: "/", section: "Huvudknappen", direction: null,
      evidence: ctaOrder, description: "Huvudknappen ska heta Ring oss." };
    const ctaFollow = { ...follow, priorDesignPlan: menuBase.plan, brief: { ...menuBrief, primaryCallToAction: "Ring oss" },
      prompt: ctaOrder, rawPrompt: ctaOrder, customerIntent: { ...intent, designDecisions: [replaceCta] } };
    const newCta = await run(ctaFollow);
    const nextCta = await run({ ...follow, priorDesignPlan: newCta.plan, brief: menuBrief });
    const unquotedOrder = "Byt huvudknappen från Se menyn till Ring oss.";
    const unquoted = await run({ ...ctaFollow, brief: menuBrief, prompt: unquotedOrder, rawPrompt: unquotedOrder,
      customerIntent: { ...intent, designDecisions: [{ ...replaceCta, evidence: unquotedOrder }] } });
    const nextUnquoted = await run({ ...follow, priorDesignPlan: unquoted.plan, brief: menuBrief });
    const localOrder = "Byt huvudknappen på /besok till Ring oss.";
    const localCta = await run({ ...ctaFollow, prompt: localOrder, rawPrompt: localOrder,
      customerIntent: { ...intent, designDecisions: [{ ...replaceCta, route: "/besok", evidence: localOrder }] } });
    console.log(JSON.stringify({ result, designChecks: { ordered, withoutIntent, upgraded, older, redesigned, allowed, footer, afterFont, later, unscopedFooter, partial, neutral, imageBase, removed, afterRemoval, otherRoute, footerImages, menuBase, newCta, nextCta, unquoted, nextUnquoted, localCta } }));
  })().catch(error => { console.error(error); process.exitCode = 1; });
`,
    JSON.stringify(inputs),
  ],
  {
    cwd: process.cwd(),
    encoding: "utf8",
    env: { ...process.env, OPENAI_API_KEY: "", NODE_ENV: "test" },
  },
);
const [raw, brief, locked, choir, bread, defaults, videoHero, photoHero, noHero, creative, factual, legacy]:
  Array<{ variant: string; prompt: string; designPlan?: DesignPlan }> =
  JSON.parse(output.trimEnd().split("\n").at(-1)!).result;
const { designChecks } = JSON.parse(output.trimEnd().split("\n").at(-1)!);
const heroBuilds = [videoHero, photoHero, noHero];

describe("design and content precedence in the final init system prompt", () => {
  it("keeps a booking veto across contaminated model suggestions, a saved plan and an older base", () => {
    for (const turn of [designChecks.ordered, designChecks.withoutIntent, designChecks.upgraded, designChecks.older]) {
      expect(turn.matchesSse).toBe(true);
      expect(turn.plan.excludedCapabilities).toContain("booking");
      expect(turn.briefCTA).not.toBe("Boka bord");
      expect(turn.proposesBooking).toBe(false);
      const facts = ["Vi utvecklar bokningssystem åt restauranger.", "Vår kund Kajkrogen berättar att gäster kan boka bord på deras egen webbplats."];
      expect(turn.keptBusiness).toBe(facts.join(" "));
      expect(turn.factsInPrompt).toEqual(facts);
      expect(turn.pitchActionsInPrompt).toEqual([]);
      expect(turn.pitchActionsInMetadata).toEqual([]);
      expect(turn.keptInteraction).toEqual(["Öppna veckans meny."]);
      expect(turn.keptVeto).toContain("Boka bord-knappar");
      expect(turn.contacts).toEqual(["bokning@kajkrogen.se", "booking@example.com"]);
      expect(turn.phoneInPrompt).toBe(true);
      expect(turn.phoneBullets).toEqual(Array(3).fill("Boka bord via telefon 08-123 45 67."));
      expect(turn.sharedWebInPrompt).toEqual([]);
      expect(turn.includesBookingForm).toBe(false);
      expect(turn.productSectionInPrompt).toBe(true);
      expect(turn.productBullets).toEqual(["Integration med kassasystem", "Support dygnet runt", facts[0]]);
      expect(turn.bookingSectionsInPrompt).toEqual([]);
    }
    expect(designChecks.ordered.keepsFont).toBe(true);
    expect(designChecks.ordered.sseBlueprint).toContain("Vi utvecklar bokningssystem åt restauranger.");
    expect(designChecks.ordered.sseBlueprint).toContain("Vår kund Kajkrogen berättar att gäster kan boka bord på deras egen webbplats.");
    expect(designChecks.ordered.sseBlueprint).not.toContain("Boka bord till kvällens meny.");
    expect(designChecks.ordered.sseBlueprint).not.toContain("rubriker Inter");
    expect(designChecks.ordered.locksWrongFont).toBe(false);
    expect(designChecks.ordered.plan.composition.sectionOrder).toContain("Meny");
  });

  it("keeps explicitly requested booking in the final pitch and stream blueprint", () => {
    const allowed = designChecks.allowed;
    expect(allowed.plan.excludedCapabilities).not.toContain("booking");
    expect(allowed.briefCTA).toBe("Boka bord");
    expect(allowed.pitchActionsInPrompt).toHaveLength(3);
    expect(allowed.pitchActionsInMetadata).toEqual(allowed.pitchActionsInPrompt);
    expect(allowed.phoneBullets[0]).toBe("Boka bord via telefon 08-123 45 67. Boka bord på webben.");
    expect(allowed.sharedWebInPrompt).toEqual(allowed.phoneBullets.slice(1));
    expect(allowed.productSectionInPrompt).toBe(true);
    expect(allowed.productBullets).toContain("Bokningsknapp");
    expect(allowed.productBullets).toContain("Cal.com");
    expect(allowed.bookingSectionsInPrompt).toEqual(["Boka bord i kväll", "Boka", "Bokningskalender"]);
  });

  it("revises the saved home composition after a site-wide image removal and keeps a scoped removal local", () => {
    const { imageBase, removed, afterRemoval, otherRoute, footerImages } = designChecks;
    expect(imageBase.plan.composition.direction).toBe("image-led");
    for (const turn of [removed, afterRemoval]) {
      expect(turn.matchesSse).toBe(true);
      expect(turn.plan.composition.direction).toBe("type-led");
      expect(turn.plan.composition.primaryAction).toBe(imageBase.plan.composition.primaryAction);
      expect(turn.plan.composition.sectionOrder).toEqual(imageBase.plan.composition.sectionOrder);
      expect(turn.inheritedOpening).toBe(false);
      expect(turn.inheritedCrop).toBe(false);
      expect(turn.suggestsDiningPhoto).toBe(false);
      expect(turn.plan.sectionDecisions).not.toContainEqual(expect.objectContaining({ direction: "image-led" }));
    }
    expect(afterRemoval.plan.revision).toBe(removed.plan.revision);
    for (const turn of [otherRoute, footerImages]) {
      expect(turn.plan.composition).toEqual(imageBase.plan.composition);
      expect(turn.suggestsDiningPhoto).toBe(true);
      expect(turn.inheritedCrop).toBe(true);
    }
  });

  it("updates the ordered main CTA in the saved design, stream and next factual prompt while keeping its composition", () => {
    const { menuBase, newCta, nextCta, unquoted, nextUnquoted, localCta } = designChecks;
    expect(menuBase.plan.primaryAction).toBe("Se menyn");
    for (const turn of [newCta, nextCta, unquoted, nextUnquoted]) {
      expect(turn.matchesSse).toBe(true);
      expect(turn.plan.primaryAction).toBe("Ring oss");
      expect(turn.plan.composition).toEqual({ ...menuBase.plan.composition, primaryAction: "Ring oss" });
      expect(turn.primaryCtaLine).toContain("Ring oss");
      expect(turn.briefCTA).toBe("Ring oss");
    }
    expect(nextCta.plan.revision).toBe(newCta.plan.revision);
    expect(nextUnquoted.plan.revision).toBe(unquoted.plan.revision);
    expect(localCta.plan.primaryAction).toBe("Se menyn");
    expect(localCta.plan.composition).toEqual(menuBase.plan.composition);
  });

  it("revises the mobile and visual direction together after a scoped composition change", () => {
    expect(designChecks.redesigned.plan.composition).toMatchObject({ direction: "type-led", sectionOrder: ["Meny"] });
    expect(designChecks.redesigned.oldMobile).toBe(false);
    expect(designChecks.redesigned.matchesSse).toBe(true);
  });

  it("carries a footer-only composition and independent heading/body font choices through a later fact edit", () => {
    const { ordered, footer, afterFont, later } = designChecks;
    expect(footer.plan.composition).toEqual(ordered.plan.composition);
    expect(footer.storedDecisionsInPrompt).toEqual(["Använd Garamond för rubriker", "Använd Inter för brödtext", "Gör bara sidfoten innehållsdriven."]);
    for (const turn of [afterFont, later]) {
      expect(turn.plan.composition).toEqual(ordered.plan.composition);
      expect(turn.matchesSse).toBe(true);
      expect(turn.storedDecisionsInPrompt).toEqual(["Använd Garamond för rubriker", "Gör bara sidfoten innehållsdriven.", "Byt brödtextens typsnitt till Lora."]);
    }
    expect(later.plan.revision).toBe(afterFont.plan.revision);
  });

  it("uses the quoted footer scope and retires only the replaced half of a joint font order", () => {
    const { ordered, unscopedFooter, partial, neutral } = designChecks;
    expect(unscopedFooter.plan.composition).toEqual(ordered.plan.composition);
    expect(unscopedFooter.plan.sectionDecisions.at(-1).section).toBe("sidfoten");
    expect(unscopedFooter.storedDecisionsInPrompt).toContain("Bygg bara om sidfoten till en innehållsdriven komposition.");
    for (const turn of [partial, neutral]) {
      expect(turn.matchesSse).toBe(true);
      expect(turn.includesJointFontOrder).toBe(false);
      expect(turn.storedDecisionsInPrompt).toEqual(["Använd Garamond för rubriker.", "Byt brödtextens typsnitt till Lora."]);
      expect(turn.plan.sectionDecisions[0].evidence).toBe("Använd Garamond för både rubriker och brödtext.");
    }
    expect(neutral.plan.revision).toBe(partial.plan.revision);
  });
  it("uses the chosen design revision and distinguishes freely suggested styling from a customer lock", () => {
    expect(creative.designPlan).toMatchObject({
      site: "Kajkrogen",
      origin: "model",
      primaryAction: "Se menyn",
      excludedCapabilities: ["booking"],
      composition: { direction: "type-led", sectionOrder: ["Meny", "Öppettider"] },
    });
    expect(creative.prompt).toContain(creative.designPlan?.revision);
    expect(creative.prompt).toContain("Palette suggestion");
    expect(creative.prompt).toContain("Typography suggestion");
  });

  it("carries the restaurant design and booking exclusion through the regular follow-up prompt", () => {
    expect(factual.designPlan).toEqual(creative.designPlan);
    expect(legacy.designPlan).toMatchObject({ origin: "version", composition: null, excludedCapabilities: ["booking"] });
    expect(factual.prompt).toContain(creative.designPlan?.revision);
    expect(factual.prompt).toContain("Keep their typography, palette, media, composition and section order");
    expect(legacy.prompt).toContain("Use the existing page and stylesheet");
  });
  it.each([raw, brief, locked])(
    "keeps Mira's photo composition and removes conflicting fallback cues",
    (result) => {
      expect(result.variant).toBe("showcase-bold");
      expect(result.prompt).toContain("dominant full-bleed project image");
      expect(result.prompt).not.toMatch(
        /Dark charcoal surfaces|occasional green accent|needs dark contrast|vivid, on-theme palette/i,
      );
      expect(result.prompt).not.toMatch(
        /Add social proof blocks|stats row, logo wall|business type calls for it|cards with borders, soft shadows, glassy panels/,
      );
      expect(result.prompt).not.toContain("oklch(0.7 0.12 155)");
    },
  );

  it.each(pickedHeroes.map((hero, i) => [hero, heroBuilds[i]] as const))(
    "renders an explicit hero and variant in the final generator payload", (hero, build) => {
      expect(build.variant).toBe("showcase-bold");
      expect(build.prompt).toContain("data-sajtmaskin-hero");
      expect(build.prompt).toContain("Link the main call to action in the homepage hero to the visitor-facing section or page for gallery-lightbox.");
      expect(build.prompt).not.toContain("compact intro overlaid on the photograph");
      if (hero.kind === "none") {
        expect(build.prompt).toContain("Display no image or video in the hero");
      } else {
        expect(build.prompt).toContain(hero.url);
        expect(build.prompt).toContain(hero.placement === "after-title" ? "after the main heading" : "before the main heading");
        expect(build.prompt).toContain("data-sajtmaskin-hero-media");
        if (hero.kind === "video") expect(build.prompt).toContain("native <video>");
      }
    },
  );

  it("uses the brief palette and the explicit Byggval override at their respective levels", () => {
    expect(brief.prompt).toContain(`--color-background: ${palette.background}`);
    expect(brief.prompt).toContain(`--color-accent: ${palette.accent}`);
    expect(locked.prompt).toContain(`--color-background: ${THEME_CLUSTERS.red.light.background}`);
    expect(locked.prompt).not.toContain(palette.background);
  });

  it("keeps the requested startup variant without prescribing proof stats or prices for Runa", () => {
    expect(choir.variant).toBe("bold-startup");
    expect(choir.prompt).toContain("Use an asymmetric hero");
    expect(choir.prompt).not.toMatch(
      /three horizontal proof stats|tight logo strip|migration wins|rapid metric chips|three-tier pricing block|compressed social proof badges/i,
    );
    expect(choir.prompt).not.toMatch(/electric magenta|near-black surfaces|erase the dark/i);
  });

  it("keeps real prices and attributed reviews and only nominates positive UI requests", () => {
    expect(bread.prompt).toContain("Rågbröd 58 kr");
    expect(bread.prompt).toContain("Karin: Brödet håller sig saftigt hela veckan.");
    expect(detectSectionTypes(bakery)).toEqual(expect.arrayContaining(["pricing", "testimonials"]));
    expect(detectSectionTypes(mira)).not.toContain("pricing");
    expect(detectSectionTypes(mira)).not.toContain("testimonials");
    expect(detectSectionTypes(runa)).not.toContain("logo-cloud");
    expect(detectSectionTypes("Utelämna statistik.")).not.toContain("stats");
  });

  it("keeps registry color direction when the photographer left the palette open", () => {
    expect(defaults.prompt).toContain("Dark charcoal surfaces");
    expect(defaults.prompt).toContain("oklch(0.7 0.12 155)");
  });
});
