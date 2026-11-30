// @vitest-environment node
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { detectSectionTypes } from "../data/shadcn-recipe-search";
import { THEME_CLUSTERS } from "@/lib/builder/theme-presets";

const mira =
  "Bygg en svensk portfolio för fotografen Mira Sand. Hon arbetar med kustlandskap och analoga porträtt. Startsidan ska öppna med ett stort fotografi och en kort rubrik. Visa tre namngivna projekt i ett bildgalleri. Besökaren ska kunna öppna ett projekt och hitta kontaktuppgifter via menyn. Använd varmvit bakgrund, kolsvart text och roströd accent. Skriv inga påhittade priser, omdömen eller kundsiffror.";
const runa =
  "Bygg en svensk landningssida för Runa Signal, en tjänst för små körer att planera repetitioner. Välj stilvariant bold-startup. Använd varmvit bakgrund, plommonfärgade rubriker och fotografier från repetitionsrum. Visa tre funktioner, en veckovy och en knapp ”Se veckovyn” som fungerar. Utelämna siffersektioner, kundloggor och påståenden om användarantal.";
const bakery =
  "Visa bageriets prislista. Ta med Karins godkända omdöme. Inga påhittade priser eller kundsiffror.";
const palette = { background: "#fffcf5", text: "#121212", accent: "#a3432c" };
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
  (async () => {
    const result = [];
    for (const item of JSON.parse(process.argv[1])) {
      const input = { buildIntent: "website", generationMode: "init", scaffoldMode: "auto",
        embeddingScaffoldMatch: false, rawPrompt: item.prompt, ...item };
      const base = await resolveOrchestrationBase(input, { includeRemoteUiRecipes: false });
      const final = await finalizeOrchestrationPrompts(base, input);
      result.push({ variant: final.variantId, prompt: final.engineSystemPrompt });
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
const [raw, brief, locked, choir, bread, defaults]: Array<{ variant: string; prompt: string }> =
  JSON.parse(output.trimEnd().split("\n").at(-1)!);

describe("design and content precedence in the final init system prompt", () => {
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
