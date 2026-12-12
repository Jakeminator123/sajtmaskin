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
import {
  calculateCustomerCharge,
  calculateModelCost,
  costUsdToMicroUsd,
} from "@/lib/billing/model-cost";
import {
  DEFAULT_GENERATION_CHARGE_SETTINGS,
  estimateGenerationCredits,
  estimateTypicalCreditRange,
  TYPICAL_BUCKET_WORKLOADS,
  TYPICAL_GENERATION_USAGE,
  TYPICAL_TIER_MODELS,
  typicalBucketServiceTier,
} from "./typical-generation-cost";

const GROUPS = ["promptCreate", "promptRefine"] as const;
const roundUpToFive = (credits: number) => Math.ceil(credits / 5) * 5;

describe("ägarbeslut 2026-12-11: förhandsvisningen räknar på den nivå OpenAI tar betalt för", () => {
  it("prices both parts of a build at Fast, the tier their workloads run on in preview and production", () => {
    const workloads = manifest.workloads as Array<{ id: string; serviceTier?: string }>;
    for (const bucket of ["build", "support"] as const) {
      for (const id of TYPICAL_BUCKET_WORKLOADS[bucket]) {
        expect({ id, tier: workloads.find((workload) => workload.id === id)?.serviceTier }).toEqual({
          id,
          tier: "priority",
        });
      }
      expect(typicalBucketServiceTier(bucket)).toBe("priority");
    }
  });

  it("shows Mellan and Hög at the Fast price, twice what the standard price gave", () => {
    const fastCredits = (tier: "max" | "premium", bound: "low" | "high") => {
      const { build, support } = TYPICAL_GENERATION_USAGE.promptCreate[tier][bound];
      const micro = (model: string, tokens: typeof build, rateTier?: string) =>
        costUsdToMicroUsd(
          calculateModelCost(model, { ...tokens, cacheWriteTokens: 0 }, rateTier ? { tier: rateTier } : undefined)!.costUsd,
        );
      const charge = (rateTier?: string) =>
        calculateCustomerCharge({
          providerCostMicroUsd:
            micro(TYPICAL_TIER_MODELS[tier].build, build, rateTier) +
            micro(TYPICAL_TIER_MODELS[tier].support, support, rateTier),
          ...DEFAULT_GENERATION_CHARGE_SETTINGS,
        }).credits;
      return { fast: charge("priority"), standard: charge() };
    };
    // Before 2026-12-11 the range was the standard price: Mellan 10–21, Hög 30–67.
    expect(fastCredits("max", "low")).toEqual({ fast: 20, standard: 10 });
    expect(fastCredits("max", "high")).toEqual({ fast: 42, standard: 21 });
    expect(fastCredits("premium", "low")).toEqual({ fast: 60, standard: 30 });
    expect(fastCredits("premium", "high")).toEqual({ fast: 134, standard: 67 });
    expect(TYPICAL_GENERATION_CREDITS.promptCreate.max).toEqual({ low: 20, high: 42 });
    expect(TYPICAL_GENERATION_CREDITS.promptCreate.premium).toEqual({ low: 60, high: 134 });
  });

  it("sets the start requirement of every Fast tier to the typical high minus the overdraft, rounded up to 5", () => {
    for (const group of GROUPS) {
      for (const tier of ["pro", "max", "codex", "premium", "ultra"] as const) {
        expect({ group, tier, start: GENERATION_START_CREDITS[group][tier] }).toEqual({
          group,
          tier,
          start: roundUpToFive(TYPICAL_GENERATION_CREDITS[group][tier].high - GENERATION_OVERDRAFT_CREDITS),
        });
      }
    }
    expect(GENERATION_START_CREDITS.promptCreate).toMatchObject({ pro: 20, max: 35, premium: 125, ultra: 160 });
    expect(GENERATION_START_CREDITS.promptRefine).toMatchObject({ pro: 15, max: 15, premium: 70, ultra: 90 });
  });
});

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

  it("sizes the Super start requirement for a heavy run without cache hits (ägarbeslut 2026-12-08)", () => {
    const withoutCacheHits = Object.fromEntries(
      GROUPS.map((group) => {
        const { build, support } = TYPICAL_GENERATION_USAGE[group].super.high;
        return [
          group,
          estimateGenerationCredits("super", {
            build: { ...build, cachedInputTokens: 0 },
            support: { ...support, cachedInputTokens: 0 },
          }),
        ];
      }),
    );
    expect(withoutCacheHits).toEqual({ promptCreate: 130, promptRefine: 88 });
    for (const group of GROUPS) {
      expect({ group, start: GENERATION_START_CREDITS[group].super }).toEqual({
        group,
        start: roundUpToFive(withoutCacheHits[group] - GENERATION_OVERDRAFT_CREDITS),
      });
    }
  });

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
      getCreditStartRequirement("prompt.create", { modelId: "ultra" }, { promptCreate: { ultra: 200 } }),
    ).toBe(200);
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
