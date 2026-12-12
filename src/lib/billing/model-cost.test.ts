import { describe, expect, it } from "vitest";
import {
  calculateCustomerCharge,
  calculateModelCost,
  DEFAULT_MARKUP_BASIS_POINTS,
  DEFAULT_SEK_PER_CREDIT_ORE,
  DEFAULT_USD_TO_SEK_ORE,
  normalizeServiceTier,
  priceServiceTier,
  resolvePriceModel,
} from "./model-cost";

describe("model-cost", () => {
  it("matches provider-prefixed and dated model ids", () => {
    expect(resolvePriceModel("openai/gpt-5.6-sol")?.key).toBe("gpt-5.6-sol");
    expect(resolvePriceModel("anthropic-direct/claude-haiku-4-5-20251001")?.key).toBe(
      "claude-haiku-4-5",
    );
  });

  it.each([
    ["gpt-6.2-sol", 2, 0.1, 2.5, 10],
    ["gpt-6.2-astra", 8, 0.4, 10, 40],
    ["gpt-6.1-terra", 1, 0.05, 1.25, 5],
    ["gpt-6-astra", 10, 1, 12.5, 50],
  ] as const)("prices %s at its own standard rates", (model, input, cachedInput, cacheWriteInput, output) => {
    const cost = calculateModelCost(model, {
      inputTokens: 1000, cachedInputTokens: 100, cacheWriteTokens: 100, outputTokens: 500,
    });
    expect(cost?.rates).toEqual({ input, cachedInput, cacheWriteInput, output });
  });

  it("prices uncached, cache-read, cache-write and output tokens separately", () => {
    const cost = calculateModelCost("gpt-5.6-sol", {
      inputTokens: 100_000,
      cachedInputTokens: 20_000,
      cacheWriteTokens: 10_000,
      outputTokens: 10_000,
    });

    expect(cost).not.toBeNull();
    // Kampanjpris gpt-5.6-sol (config/ai_models/pricing.json verifiedAt 2026-09-02,
    // samma siffror i 25-pricing.md): $4 / $0.40 cache-read / $5 cache-write / $20.
    // Tidigare listpris $5/$0.50/$6.25/$30 gav $0.7225 för samma mix.
    // 70k*$4 + 20k*$0.40 + 10k*$5 + 10k*$20 = $0.538
    expect(cost?.rates).toEqual({
      input: 4,
      cachedInput: 0.4,
      cacheWriteInput: 5,
      output: 20,
    });
    expect(cost?.costUsd).toBeCloseTo(0.538, 6);
    expect(cost?.uncachedInputTokens).toBe(70_000);
  });

  it("applies the GPT-5.6 long-context uplift to the whole request", () => {
    const cost = calculateModelCost("gpt-5.6-terra", {
      inputTokens: 300_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 100_000,
    });
    expect(cost?.longContext).toBe(true);
    // gpt-5.6-terra $2/$12 med 2× input / 1.5× output över 272k input
    // (pricing.json / 25-pricing.md, 2026-09-02). 300k*$4 + 100k*$18 = $3.00.
    // Tidigare Terra-kort $2.50/$15 gav $3.75 för samma volym.
    expect(cost?.costUsd).toBeCloseTo(3, 6);
  });

  it("does not double-count Anthropic cache counters already included in SDK input", () => {
    const cost = calculateModelCost("claude-haiku-4-5", {
      inputTokens: 70_000,
      cachedInputTokens: 20_000,
      cacheWriteTokens: 10_000,
      outputTokens: 10_000,
    });

    expect(cost?.inputSemantics).toBe("total_includes_cache");
    expect(cost?.uncachedInputTokens).toBe(40_000);
    // 40k*$1 + 20k*$0.1 + 10k*$1.25 + 10k*$5 = $0.1045
    expect(cost?.costUsd).toBeCloseTo(0.1045, 6);
  });

  it("prices an Opus 5.5 tool-loop step that both reads and writes the cache", () => {
    // Steg 2 i en verktygsloop med automatisk cache: läser kärnan och steg 1
    // (30k), skriver det steg 1 lade till (2k), 1k utanför brytpunkten.
    const cost = calculateModelCost("claude-opus-5-5", {
      inputTokens: 33_000,
      cachedInputTokens: 30_000,
      cacheWriteTokens: 2_000,
      outputTokens: 1_000,
    });

    expect(cost?.rates).toEqual({ input: 4, cachedInput: 0.2, cacheWriteInput: 5, output: 20 });
    expect(cost?.uncachedInputTokens).toBe(1_000);
    // 1k*$4 + 30k*$0.20 + 2k*$5 + 1k*$20 = $0.040
    expect(cost?.costUsd).toBeCloseTo(0.04, 6);
  });

  it("turns provider cost into whole credits with markup", () => {
    expect(
      calculateCustomerCharge({
        providerCostMicroUsd: 1_428_571,
        usdToSekOre: 1_050,
        markupBasisPoints: 28_000,
        sekPerCreditOre: 300,
      }),
    ).toEqual({ providerCostOre: 1500, billableOre: 4200, credits: 14 });
  });

  describe("served service tier", () => {
    const usage = {
      inputTokens: 100_000, cachedInputTokens: 20_000, cacheWriteTokens: 10_000, outputTokens: 10_000,
    };

    it.each([
      // OpenAI pricing page, tab Fast, read 2026-12-09.
      ["gpt-6.2-sol", { input: 4, cachedInput: 0.2, cacheWriteInput: 5, output: 20 }],
      ["gpt-6.2-astra", { input: 16, cachedInput: 0.8, cacheWriteInput: 20, output: 80 }],
    ] as const)("prices %s at the Fast rates when the response says priority", (model, rates) => {
      expect(calculateModelCost(model, usage, { tier: "priority" })?.rates).toEqual(rates);
      const standard = calculateModelCost(model, usage)!;
      const served = priceServiceTier(model, usage, "priority");
      expect(served).toEqual({
        serviceTier: "priority",
        priceTier: "priority",
        status: "priced",
        costMicroUsd: Math.round(standard.costUsd * 2 * 1_000_000),
      });
    });

    it("reads OpenAI's newer word fast as the same tier", () => {
      expect(priceServiceTier("gpt-6.2-astra", usage, "fast")).toMatchObject({
        serviceTier: "fast", priceTier: "priority", status: "priced",
      });
      expect(normalizeServiceTier("default")).toBe("standard");
      expect(normalizeServiceTier("auto")).toBeNull();
    });

    it("prices a default response at standard", () => {
      const standard = calculateModelCost("gpt-6.2-sol", usage)!;
      expect(priceServiceTier("gpt-6.2-sol", usage, "default")).toEqual({
        serviceTier: "default", priceTier: "standard", status: "priced",
        costMicroUsd: Math.round(standard.costUsd * 1_000_000),
      });
    });

    it("marks a response without a tier as unknown and counts it at standard", () => {
      const standard = calculateModelCost("gpt-6.2-astra", usage)!;
      expect(priceServiceTier("gpt-6.2-astra", usage, undefined)).toEqual({
        serviceTier: null, priceTier: "unknown", status: "unknown",
        costMicroUsd: Math.round(standard.costUsd * 1_000_000),
      });
    });

    it("marks a tier without a price as unpriced and counts it at standard", () => {
      const standard = calculateModelCost("gpt-6.2-sol", usage)!;
      expect(priceServiceTier("gpt-6.2-sol", usage, "ultrafast")).toEqual({
        serviceTier: "ultrafast", priceTier: "ultrafast", status: "unpriced",
        costMicroUsd: Math.round(standard.costUsd * 1_000_000),
      });
    });

    it("leaves the price without a tier, which customer billing uses, at standard", () => {
      expect(calculateModelCost("gpt-6.2-astra", usage)?.rates).toEqual({
        input: 8, cachedInput: 0.4, cacheWriteInput: 10, output: 40,
      });
    });

    it("has no tier for other providers", () => {
      expect(priceServiceTier("claude-haiku-4-5", usage, "priority")).toBeNull();
    });
  });

  it("H03: charges one credit per krona after markup with the default credit value", () => {
    // 1 USD × 10,50 kr × påslag 2 = 21 kr = 21 credits vid 1 kr per credit.
    expect(
      calculateCustomerCharge({
        providerCostMicroUsd: 1_000_000,
        usdToSekOre: DEFAULT_USD_TO_SEK_ORE,
        markupBasisPoints: DEFAULT_MARKUP_BASIS_POINTS,
        sekPerCreditOre: DEFAULT_SEK_PER_CREDIT_ORE,
      }),
    ).toEqual({ providerCostOre: 1050, billableOre: 2100, credits: 21 });
  });
});
