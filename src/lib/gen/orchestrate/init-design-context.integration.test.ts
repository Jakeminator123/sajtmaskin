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
    console.log(JSON.stringify(result));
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
  JSON.parse(output.trimEnd().split("\n").at(-1)!);
const heroBuilds = [videoHero, photoHero, noHero];

describe("design and content precedence in the final init system prompt", () => {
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
