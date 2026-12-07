import { describe, expect, it } from "vitest";
import manifest from "../../../config/ai_models/manifest.json";
import { CANONICAL_MODEL_IDS } from "@/lib/models/catalog";
import {
  GENERATION_OVERDRAFT_CREDITS,
  GENERATION_START_CREDITS,
  getCreditCost,
  getCreditStartRequirement,
  TYPICAL_GENERATION_CREDITS,
} from "./pricing";
import { estimateTypicalCreditRange, TYPICAL_TIER_MODELS } from "./typical-generation-cost";

const GROUPS = ["promptCreate", "promptRefine"] as const;

describe("H03: startkrav och typisk kostnad följer tarifferna", () => {
  it.each(GROUPS)("recomputes the published typical %s range from the code tariffs", (group) => {
    for (const tier of CANONICAL_MODEL_IDS) {
      expect({ tier, ...estimateTypicalCreditRange(group, tier) }).toEqual({
        tier,
        ...TYPICAL_GENERATION_CREDITS[group][tier],
      });
    }
  });

  it.each(GROUPS)(
    "keeps the %s gap between start requirement and typical high within the overdraft",
    (group) => {
      for (const tier of CANONICAL_MODEL_IDS) {
        const start = GENERATION_START_CREDITS[group][tier];
        const typical = TYPICAL_GENERATION_CREDITS[group][tier];
        expect({ tier, covered: start + GENERATION_OVERDRAFT_CREDITS >= typical.high }).toEqual({
          tier,
          covered: true,
        });
        expect(typical.low).toBeLessThanOrEqual(typical.high);
      }
    },
  );

  it("gates builds on the start requirement but never below the fixed price", () => {
    for (const tier of CANONICAL_MODEL_IDS) {
      const context = { modelId: tier };
      expect(getCreditStartRequirement("prompt.create", context)).toBe(
        Math.max(getCreditCost("prompt.create", context), GENERATION_START_CREDITS.promptCreate[tier]),
      );
      expect(getCreditStartRequirement("prompt.refine", context)).toBe(
        Math.max(getCreditCost("prompt.refine", context), GENERATION_START_CREDITS.promptRefine[tier]),
      );
    }
    expect(
      getCreditStartRequirement("prompt.create", { modelId: "ultra" }, { promptCreate: { ultra: 120 } }),
    ).toBe(120);
    expect(getCreditStartRequirement("prompt.template", { modelId: "premium" })).toBe(
      getCreditCost("prompt.template", { modelId: "premium" }),
    );
    expect(getCreditStartRequirement("deploy.production")).toBe(getCreditCost("deploy.production"));
  });

  it("prices each tier with the models the manifest actually routes to", () => {
    const { defaults } = manifest.buildProfiles;
    const routing = manifest.phaseRouting.defaultByTier as Record<
      string,
      Record<string, string>
    >;
    for (const tier of CANONICAL_MODEL_IDS) {
      const build = defaults[tier];
      const resolve = (phase: string) =>
        routing[tier]?.[phase] === "selected_build_model" ? build : routing[tier]?.[phase];
      expect({ tier, build, verifier: resolve("verifier"), fixer: resolve("fixer") }).toEqual({
        tier,
        build: TYPICAL_TIER_MODELS[tier].build,
        verifier: TYPICAL_TIER_MODELS[tier].support,
        fixer: TYPICAL_TIER_MODELS[tier].support,
      });
    }
  });
});
