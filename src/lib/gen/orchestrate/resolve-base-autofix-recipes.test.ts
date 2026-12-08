import { describe, expect, it, vi } from "vitest";

vi.mock("../scaffolds/scaffold-search", () => ({
  searchScaffoldsWithDiagnostics: vi.fn(async () => ({
    results: [],
    diagnostics: {
      attempted: true,
      available: false,
      failed: false,
      unavailableReason: "no_api_key",
      errorMessage: null,
      durationMs: 0,
    },
  })),
}));

import { resolveOrchestrationBase } from "./resolve-base";
import type { InferredCapabilities } from "../capability-inference";
import { isTargetedRepairPrompt } from "../build-spec/prompt-patterns";
import { buildAutoFixPrompt } from "@/lib/hooks/chat/helpers-autofix-prompt";


const noCapabilities: InferredCapabilities = {
  needsMotion: false,
  needs3D: false,
  needsPhysics: false,
  needsParallax: false,
  needsPayments: false,
  needsCharts: false,
  needsDatabase: false,
  needsAuth: false,
  needsAppShell: false,
  needsDataUI: false,
  needsForms: false,
  needsEcommerce: false,
  needsCarousel: false,
  needsPremiumVisuals: false,
  needsCalendar: false,
  needsCommandSearch: false,
  needsThemeToggle: false,
};

function followUpInput(prompt: string, overrides: Record<string, unknown> = {}) {
  return {
    prompt,
    rawPrompt: prompt,
    capabilitiesPrompt: prompt,
    buildIntent: "website" as const,
    generationMode: "followUp" as const,
    persistedScaffoldId: "landing-page",
    previousFilesCount: 8,
    embeddingScaffoldMatch: false,
    capabilities: noCapabilities,
    ...overrides,
  };
}

describe("A4 — freeze UI recipes only on AUTO-FIX / targeted repair", () => {
  it("allows catalog access for an unlocked guided initial build with no brief", async () => {
    const prompt = "Bygg en hemsida för en keramiker";
    const base = await resolveOrchestrationBase(followUpInput(prompt, {
      buildMethod: "wizard", generationMode: "init", previousFilesCount: 0,
    }));
    expect(base.uiRecipeDiscovery).toMatchObject({ hasImages: false });
  });

  it("detects the AUTO-FIX header that buildAutoFixPrompt emits", () => {
    const prompt = buildAutoFixPrompt({
      chatId: "chat_1",
      versionId: "ver_1",
      reasons: ["fake_form"],
    });
    expect(prompt.startsWith("AUTO-FIX REQUEST — TARGETED REPAIR")).toBe(true);
    expect(isTargetedRepairPrompt(prompt)).toBe(true);
    expect(isTargetedRepairPrompt("Lägg till testimonials på startsidan")).toBe(false);
  });

  it("does not resolve new ui-recipes for AUTO-FIX even when the word hero is present", async () => {
    const prompt = [
      "AUTO-FIX REQUEST — TARGETED REPAIR",
      "",
      "Issues detected: fake_form on the hero contact section.",
    ].join("\n");
    const base = await resolveOrchestrationBase(followUpInput(prompt));

    expect(base.uiRecipeDiscovery).toBeUndefined();
    expect(base.uiRecipes).toEqual([]);
  });

  it("still resolves recipes for a regular follow-up that asks for testimonials", async () => {
    const base = await resolveOrchestrationBase(
      followUpInput("Lägg till testimonials under heron"),
    );

    expect(base.uiRecipeDiscovery).toBeDefined();
    expect(base.uiRecipes).toEqual([]);
  });

  it("H07: keeps the catalog away from a small local-layout follow-up", async () => {
    const base = await resolveOrchestrationBase(followUpInput("Gör knapparna i heron rundare"));
    expect(base.buildSpec.changeScope).toBe("local-layout");
    expect(base.uiRecipeDiscovery).toBeUndefined();
  });

  it.each([
    ["a capability addition", "Gör knapparna i heron rundare", { followUpIntent: "capability-add" }],
    ["a clear redesign", "Gör knapparna i heron rundare", { followUpIntent: "clear-redesign" }],
    ["an explicit addition", "Lägg in en karusell under heron", {}],
  ])("H07: opens the catalog for %s", async (_label, prompt, overrides) => {
    const base = await resolveOrchestrationBase(followUpInput(prompt, overrides));
    expect(base.uiRecipeDiscovery).toBeDefined();
  });

  describe("B6: the planner's interpretation replaces the add-verb", () => {
    const intent = (requested: { capability: string | null; description: string; evidence: string }[]) => ({
      subject: null, requested, excluded: [], preserve: [], references: [],
    });

    it("opens the catalog for a planned capability without an add-verb", async () => {
      const prompt = "Jag vill visa kundomdömen under heron";
      const base = await resolveOrchestrationBase(followUpInput(prompt, {
        originalCustomerPrompt: prompt,
        customerIntent: intent([{ capability: "testimonials-section", description: "Show testimonials", evidence: "kundomdömen" }]),
      }));
      expect(base.uiRecipeDiscovery).toBeDefined();
    });

    it("keeps the catalog closed when the add-verb only adds spacing the planner did not read as new UI", async () => {
      const prompt = "Gör knapparna i heron rundare och lägg till lite luft";
      const base = await resolveOrchestrationBase(followUpInput(prompt, {
        originalCustomerPrompt: prompt, customerIntent: intent([]),
      }));
      // Neither copy nor integration, so the old add-verb alone opened the catalog here.
      expect(["copy", "integration"]).not.toContain(base.buildSpec.changeScope);
      expect(base.uiRecipeDiscovery).toBeUndefined();
    });
  });

  it("does not freeze recipes when only the wrapped file context mentions quality gate", async () => {
    const userPrompt = "Lägg till testimonials under heron";
    const wrappedPrompt = [
      "Previous files:",
      "// quality gate failed on the hero contact section",
      "components/hero.tsx",
      userPrompt,
    ].join("\n");
    const base = await resolveOrchestrationBase(
      followUpInput(userPrompt, {
        prompt: wrappedPrompt,
        rawPrompt: userPrompt,
        capabilitiesPrompt: userPrompt,
      }),
    );

    expect(isTargetedRepairPrompt(wrappedPrompt)).toBe(true);
    expect(isTargetedRepairPrompt(userPrompt)).toBe(false);
    expect(base.uiRecipeDiscovery).toBeDefined();
    expect(base.uiRecipes).toEqual([]);
  });
});
