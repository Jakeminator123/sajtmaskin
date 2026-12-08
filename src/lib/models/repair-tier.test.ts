import { afterEach, describe, expect, it, vi } from "vitest";

import { CANONICAL_MODEL_IDS, type CanonicalModelId } from "./catalog";
import { resolvePhaseModel } from "./phase-routing";
import { resolveRepairTierPlan } from "./repair-tier";

function chatOnTier(tier: CanonicalModelId) {
  return { model: "gpt-6.2-sol", orchestration_snapshot: { modelTier: tier } };
}

describe("resolveRepairTierPlan", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["test-key", ""])(
    "prices the preflight on a tier whose fixer is the model the fixer runs (key %j)",
    (key) => {
      vi.stubEnv("ANTHROPIC_API_KEY", key);
      for (const tier of CANONICAL_MODEL_IDS) {
        const plan = resolveRepairTierPlan(chatOnTier(tier));
        expect(resolvePhaseModel(plan.preflightTier, "fixer").modelId, tier).toBe(plan.fixerModel);
        expect(resolvePhaseModel(plan.fixerTier, "fixer").modelId, tier).toBe(plan.fixerModel);
      }
    },
  );

  it.each([
    ["pro", "max"],
    ["max", "max"],
    ["premium", "max"],
    ["codex", "max"],
    ["ultra", "ultra"],
    ["ultra-opus", "ultra-opus"],
    ["super", "super"],
    ["anthropic", "anthropic"],
  ] as const)("with the Claude key, %s preflights on %s", (tier, preflightTier) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const plan = resolveRepairTierPlan(chatOnTier(tier));
    expect(plan.fixerTier).toBe(tier);
    expect(plan.preflightTier).toBe(preflightTier);
  });

  it.each([
    ["super", "ultra", "ultra"],
    ["ultra-opus", "ultra", "ultra"],
    ["anthropic", "max", "max"],
  ] as const)("without the Claude key, %s runs %s and preflights on %s", (tier, fixerTier, preflightTier) => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const plan = resolveRepairTierPlan(chatOnTier(tier));
    expect(plan.fixerTier).toBe(fixerTier);
    expect(plan.preflightTier).toBe(preflightTier);
  });

  it("keeps Mellan for a chat without a readable tier and treats an old Astra row as Extra hög", () => {
    expect(resolveRepairTierPlan(null).preflightTier).toBe("max");
    expect(resolveRepairTierPlan({ model: "unknown-legacy-model" }).preflightTier).toBe("max");
    expect(resolveRepairTierPlan({ model: "gpt-6.2-astra" }).preflightTier).toBe("ultra");
  });
});
