import { describe, expect, it, vi } from "vitest";

// No network or model: embeddings come from nothing, and any AI SDK call is counted.
const modelCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  const counted = <T extends (...args: never[]) => unknown>(fn: T) =>
    ((...args: Parameters<T>) => {
      modelCalls.count += 1;
      return fn(...args);
    }) as T;
  return {
    ...actual,
    generateObject: counted(actual.generateObject),
    generateText: counted(actual.generateText),
    streamText: counted(actual.streamText),
    streamObject: counted(actual.streamObject),
  };
});
// The composer's require() of the static core does not resolve under Vitest; only the dynamic part is compared.
vi.mock("@/lib/gen/system-prompt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/system-prompt")>();
  return { ...actual, composeEngineSystemPrompt: (dynamicContext: string) => dynamicContext };
});
vi.mock("@/lib/gen/embeddings/embeddings-storage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gen/embeddings/embeddings-storage")>();
  return { ...actual, loadEmbeddingsArtifact: vi.fn(async () => null) };
});

import { inferCapabilities } from "@/lib/gen/capability-inference";
import { finalizeOrchestrationPrompts } from "@/lib/gen/orchestrate/finalize-prompts";
import { resolveOrchestrationBase } from "@/lib/gen/orchestrate/resolve-base";
import { getVariantsForScaffold } from "@/lib/gen/scaffold-variants";
import { getAllScaffolds } from "@/lib/gen/scaffolds/registry";
import { splitContextIntoBudgetBlocks } from "@/lib/gen/system-prompt/budget";
import { buildPromptAtlasPreview, NO_LOOK, PROMPT_ATLAS_SCENARIO } from "./prompt-atlas";
import { PROMPT_ATLAS_EXAMPLES } from "./prompt-atlas-registry";

/**
 * Blocks production sends in this scenario that the atlas leaves out on
 * purpose, by budget key. Everything else must match in both directions.
 */
const PRODUCTION_ONLY: Readonly<Record<string, string>> = {
  version_bound_design_plan:
    "Förblock från formatVersionDesignPlan i finalize-prompts.ts, före buildDynamicContext. Atlasen listar förblocken i PRE_BLOCKS i stället.",
};

/** Blocks the atlas shows that production does not send in this scenario. */
const ATLAS_ONLY: Readonly<Record<string, string>> = {};

interface Case {
  scaffoldId: string;
  variantId: string;
  lookId: string;
  exampleId: string;
}

/** Every scaffold with each of its variants, every example, and two looks. */
function cases(): Case[] {
  const list: Case[] = [];
  for (const scaffold of getAllScaffolds()) {
    const variants = getVariantsForScaffold(scaffold.id).map(({ id }) => id);
    for (const variantId of variants.length > 0 ? variants : [""]) {
      for (const example of PROMPT_ATLAS_EXAMPLES) {
        list.push({ scaffoldId: scaffold.id, variantId, lookId: NO_LOOK, exampleId: example.id });
      }
    }
  }
  for (const lookId of ["look-vega", "look-sera"]) {
    list.push({ scaffoldId: "landing-page", variantId: "editorial-lux", lookId, exampleId: PROMPT_ATLAS_EXAMPLES[0]!.id });
  }
  return list;
}

async function compare(testCase: Case) {
  const example = PROMPT_ATLAS_EXAMPLES.find(({ id }) => id === testCase.exampleId)!;
  const input = {
    prompt: example.prompt,
    brief: example.brief,
    buildIntent: PROMPT_ATLAS_SCENARIO.buildIntent,
    generationMode: PROMPT_ATLAS_SCENARIO.generationMode,
    scaffoldMode: PROMPT_ATLAS_SCENARIO.scaffoldMode,
    lifecycleStage: PROMPT_ATLAS_SCENARIO.lifecycleStage,
    scaffoldId: testCase.scaffoldId,
    // The owner's variant click in Byggval, which the atlas's variant choice stands for.
    ...(testCase.variantId && { initBuildChoices: { variantId: testCase.variantId } }),
    ...(testCase.lookId !== NO_LOOK && { designThemePreset: testCase.lookId }),
    embeddingScaffoldMatch: false,
    capabilities: inferCapabilities(example.prompt),
  };
  const production = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
  if (testCase.variantId) expect(production.variantId).toBe(testCase.variantId);
  const atlas = buildPromptAtlasPreview(testCase);
  return { atlas, production };
}

describe("prompt atlas against the production composer", () => {
  it("renders every block production sends for the scenario, and nothing else", async () => {
    const differences: string[] = [];
    const seenProductionOnly = new Set<string>();
    const seenAtlasOnly = new Set<string>();
    for (const testCase of cases()) {
      const label = `${testCase.scaffoldId}/${testCase.variantId || "standard"}/${testCase.lookId}/${testCase.exampleId}`;
      const { atlas, production } = await compare(testCase);
      const productionText = new Map(
        splitContextIntoBudgetBlocks(production.dynamicContext).map(({ key, text }) => [key, text]),
      );
      const atlasText = new Map(atlas.blocks.filter(({ kept }) => kept).map(({ key, text }) => [key, text]));

      for (const [key, text] of productionText) {
        if (!atlasText.has(key)) {
          if (key in PRODUCTION_ONLY) seenProductionOnly.add(key);
          else differences.push(`${label}: saknas i atlasen: ${key}`);
        } else if (atlasText.get(key) !== text) {
          differences.push(`${label}: annan text: ${key}`);
        }
      }
      for (const key of atlasText.keys()) {
        if (productionText.has(key)) continue;
        if (key in ATLAS_ONLY) seenAtlasOnly.add(key);
        else differences.push(`${label}: bara i atlasen: ${key}`);
      }

      // The budget trace (dropped blocks included) is the same builder output.
      expect(atlas.blocks.map(({ key, kept }) => `${key}:${kept}`), label).toEqual(
        production.dynamicContextBlocks.map(({ key, kept }) => `${key}:${kept}`),
      );
    }
    expect(differences).toEqual([]);
    // A listed difference no case produces is stale and must go.
    expect([...seenProductionOnly].sort()).toEqual(Object.keys(PRODUCTION_ONLY).sort());
    expect([...seenAtlasOnly].sort()).toEqual(Object.keys(ATLAS_ONLY).sort());
    expect(modelCalls.count).toBe(0);
  }, 240_000);

  it.each(["look-vega", "look-sera"])("keeps the look-driven blocks for %s", async (lookId) => {
    const { atlas } = await compare({ scaffoldId: "landing-page", variantId: "editorial-lux", lookId, exampleId: PROMPT_ATLAS_EXAMPLES[0]!.id });
    const atlasText = new Map(atlas.blocks.map(({ key, text }) => [key, text]));
    for (const key of ["brief_locked_design_values", "locked_color_palette", "locked_look", "visual_identity"]) {
      expect(atlasText.get(key), key).toBeTruthy();
    }
    expect(atlasText.get("brief_locked_design_values")).toMatch(/Palette/);
    expect(atlasText.get("visual_identity")).toMatch(/Typography/);
  });
});
