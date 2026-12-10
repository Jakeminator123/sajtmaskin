// @vitest-environment node
import { expect, it, vi } from "vitest";

const { getGenerationBillingSettings } = vi.hoisted(() => ({ getGenerationBillingSettings: vi.fn() }));
vi.mock("@/lib/db/services/generation-billing", () => ({ getGenerationBillingSettings }));

import { getVideoGenerationPrice } from "./video-generation-cost";
import {
  getImageGenerationPrice,
  getImageGenerationQuotes,
  imagePromptAllowanceMicroUsd,
  imageProviderCostMicroUsd,
} from "./image-generation-cost";

it("prices the longest allowed prompt at the gpt-image-2 text rate in pricing.json", () => {
  // 1000 tokens × $5 per million.
  expect(imagePromptAllowanceMicroUsd()).toBe(5_000);
  expect(imageProviderCostMicroUsd("landscape")).toBe(46_000);
  expect(imageProviderCostMicroUsd("portrait")).toBe(46_000);
  expect(imageProviderCostMicroUsd("square")).toBe(58_000);
});

it("uses the same billing settings and markup as the video price", async () => {
  // The owner's current setting: 2x markup, 10.50 kr/USD, 1 kr per credit.
  getGenerationBillingSettings.mockResolvedValue({ markupBasisPoints: 20_000, usdToSekOre: 1_050, sekPerCreditOre: 100 });
  expect(await getImageGenerationPrice("landscape")).toEqual({ providerCostOre: 48, billableOre: 96, credits: 1 });
  expect(await getImageGenerationQuotes()).toEqual({ landscape: 1, portrait: 1, square: 2 });

  // A changed markup moves image and video prices together.
  getGenerationBillingSettings.mockResolvedValue({ markupBasisPoints: 30_000, usdToSekOre: 1_200, sekPerCreditOre: 300 });
  const video = await getVideoGenerationPrice("gen4_turbo", true);
  expect(video.billableOre / video.providerCostOre).toBe(3);
  const image = await getImageGenerationPrice("square");
  expect(image.billableOre / image.providerCostOre).toBe(3);
});
