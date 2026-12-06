import { describe, expect, it } from "vitest";
import { getAiModelsManifest } from "../../src/lib/ai-models/load-manifest";
import { resolvePhaseModel, resolvePhaseThinking } from "../../src/lib/models/phase-routing";
import { buildAtlas } from "./model-atlas";

describe("modellatlas", () => {
  it("includes every registered workload once and keeps operations separate from model calls", () => {
    const atlas = buildAtlas(process.cwd());
    const ids = atlas.tasks.map((task) => task.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getAiModelsManifest().workloads.every((w) => ids.includes(w.id))).toBe(true);
    for (const task of atlas.tasks) {
      if (task.kind === "operation") {
        expect(task.route).toBeUndefined();
        expect(task.tiers).toBeUndefined();
      }
    }
    const build = atlas.tasks.find((t) => t.id === "own_engine_codegen")!;
    for (const tier of atlas.tiers) {
      expect(build.tiers?.[tier.id].primary).toEqual([
        {
          model: resolvePhaseModel(tier.id, "generator").modelId,
          effort: resolvePhaseThinking(tier.id, "generator").reasoningEffort,
        },
      ]);
    }
  });

  it("reads changed generator policy without changing labels or copying model IDs", () => {
    const manifest = getAiModelsManifest();
    const routing = manifest.phaseRouting.defaultByTier.premium;
    const thinking = manifest.phaseRouting.thinkingByTier!.premium!.generator;
    const original = { model: routing.generator, effort: thinking.reasoningEffort };
    try {
      routing.generator = manifest.buildProfiles.defaults.pro;
      thinking.reasoningEffort = "low";
      const atlas = buildAtlas(process.cwd());
      const generated = atlas.tasks.find((task) => task.id === "own_engine_codegen")!;
      expect(generated.tiers?.premium.primary).toEqual([
        {
          model: resolvePhaseModel("premium", "generator").modelId,
          effort: resolvePhaseThinking("premium", "generator").reasoningEffort,
        },
      ]);
      expect(generated.tiers?.premium.primary[0].effort).toBe("low");
    } finally {
      routing.generator = original.model;
      thinking.reasoningEffort = original.effort;
    }
  });

  it("keeps the screenshot reader's single call distinct from the automatic critic's reserves", () => {
    const atlas = buildAtlas(process.cwd());
    const critic = atlas.tasks.find((t) => t.id === "live_review")!;
    const reader = atlas.tasks.find((t) => t.id === "agent-visual-read");
    expect(reader?.route?.primary[0].model).toBe(critic.route?.primary[0].model);
    expect(reader?.route?.reserve).toEqual([]);
    expect(atlas.tasks.find((t) => t.id === "alina-call")?.kind).toBe("operation");
    const greeting = atlas.tasks.find((t) => t.id === "agent-greeting")!;
    expect(greeting.route?.primary[0].model).toBeTruthy();
    expect(greeting.paths).toContain("infra/openclaw/generate-config.mjs");
  });
});
