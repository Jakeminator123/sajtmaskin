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
import { splitContextIntoBudgetBlocks } from "@/lib/gen/system-prompt/budget";
import { buildPromptAtlasPreview } from "./prompt-atlas";
import { PROMPT_ATLAS_EXAMPLES } from "./prompt-atlas-registry";

/** Review fix 2026-12-10: the atlas must render the look blocks exactly as a real first build does. */
describe("prompt atlas against the production composer", () => {
  it.each(["look-vega", "look-sera"])("matches production's look-driven blocks for %s", async (look) => {
    const example = PROMPT_ATLAS_EXAMPLES[0]!;
    const input = {
      prompt: example.prompt,
      brief: example.brief,
      buildIntent: "website" as const,
      generationMode: "init" as const,
      scaffoldMode: "manual" as const,
      scaffoldId: "landing-page",
      variantHintId: "editorial-lux",
      designThemePreset: look,
      embeddingScaffoldMatch: false,
      capabilities: inferCapabilities(example.prompt),
    };
    const production = await finalizeOrchestrationPrompts(await resolveOrchestrationBase(input), input);
    const atlas = buildPromptAtlasPreview({
      scaffoldId: "landing-page",
      variantId: production.variantId ?? "",
      lookId: look,
      exampleId: example.id,
    });
    const productionText = new Map(
      splitContextIntoBudgetBlocks(production.dynamicContext).map(({ key, text }) => [key, text]),
    );
    const atlasText = new Map(atlas.blocks.map(({ key, text }) => [key, text]));
    for (const key of ["brief_locked_design_values", "locked_color_palette", "locked_look", "visual_identity"]) {
      expect(atlasText.get(key), key).toBeTruthy();
      expect(atlasText.get(key), key).toBe(productionText.get(key));
    }
    expect(atlasText.get("brief_locked_design_values")).toMatch(/Palette/);
    expect(atlasText.get("brief_locked_design_values")).toMatch(/Typography/);
    expect(atlasText.get("visual_identity")).toMatch(/Typography/);
    expect(modelCalls.count).toBe(0);
  });
});
