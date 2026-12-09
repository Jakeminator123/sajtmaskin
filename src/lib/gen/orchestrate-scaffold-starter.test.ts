import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./scaffolds/scaffold-search", () => ({
  searchScaffoldsWithDiagnostics: vi.fn(async () => ({ results: [], diagnostics: {} })),
}));
vi.mock("./data/shadcn-ui-recipes", () => ({
  resolveShadcnUiRecipes: vi.fn(async () => []),
}));

import { resolveOrchestrationBase } from "./orchestrate";
import type { InferredCapabilities } from "./capability-inference";

const noCapabilities = {
  needsMotion: false, needs3D: false, needsPhysics: false, needsParallax: false, needsPayments: false,
  needsCharts: false, needsDatabase: false, needsAuth: false, needsAppShell: false, needsDataUI: false,
  needsForms: false, needsEcommerce: false, needsCarousel: false, needsPremiumVisuals: false,
  needsCalendar: false, needsCommandSearch: false, needsThemeToggle: false,
} satisfies InferredCapabilities;

// A word the keyword matcher reads as a store: "butik" and "produkter".
const PROMPT = "Hemsida för min keramikbutik med produkter, men ingen webbshop: visa verken.";
const BRIEF = {
  projectTitle: "Ateljé",
  brandName: "Ateljé",
  pages: [],
  starter: { scaffoldId: "portfolio", variantId: null, reason: "Verken ska synas först." },
};

function resolve(overrides: Record<string, unknown> = {}) {
  return resolveOrchestrationBase({
    prompt: PROMPT,
    rawPrompt: PROMPT,
    buildIntent: "website",
    generationMode: "init",
    scaffoldMode: "auto",
    embeddingScaffoldMatch: false,
    capabilities: noCapabilities,
    brief: BRIEF,
    ...overrides,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("scaffoldSelection starter (tolkningsplanen PR-7)", () => {
  it("lets today's matcher decide on the default path and ignores the brief's starter", async () => {
    const base = await resolve();
    expect(base.scaffoldSelection?.selectionMethod).not.toBe("interpretation");
  });

  it("uses the brief's starter in interpretation", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", "interpretation");
    const base = await resolve();
    expect(base.resolvedScaffold?.id).toBe("portfolio");
    expect(base.scaffoldSelection).toMatchObject({ selectionMethod: "interpretation", selectedScaffold: "portfolio" });
  });

  it("falls back to the matcher when the starter is invalid, without reading it as words", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", "interpretation");
    const base = await resolve({ brief: { ...BRIEF, starter: { scaffoldId: "webshop", variantId: null } } });
    expect(base.resolvedScaffold).not.toBeNull();
    expect(base.scaffoldSelection?.selectionMethod).not.toBe("interpretation");
  });

  it("keeps the matcher's choice in shadow and logs the difference as ids", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", "shadow");
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const today = await resolve({ brief: { ...BRIEF, starter: undefined } });
    const base = await resolve();
    expect(base.resolvedScaffold?.id).toBe(today.resolvedScaffold?.id);
    const diffs = info.mock.calls
      .filter(([message, payload]) => message === "[interpretation] diff" &&
        (payload as { point?: string }).point === "scaffoldSelection")
      .map(([, payload]) => payload);
    expect(diffs.at(-1)).toMatchObject({ source: "brief" });
    expect(JSON.stringify(diffs)).not.toContain("keramik");
  });

  it("does not read a starter on follow-ups", async () => {
    vi.stubEnv("SAJTMASKIN_MATCH_SCAFFOLD_SELECTION", "interpretation");
    const base = await resolve({ generationMode: "followUp", persistedScaffoldId: "landing-page" });
    expect(base.scaffoldSelection?.selectionMethod).not.toBe("interpretation");
  });
});
