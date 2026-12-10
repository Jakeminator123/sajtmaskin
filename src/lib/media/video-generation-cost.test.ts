// @vitest-environment node
import { expect, it, vi } from "vitest";

const { getGenerationBillingSettings } = vi.hoisted(() => ({ getGenerationBillingSettings: vi.fn() }));
vi.mock("@/lib/db/services/generation-billing", () => ({ getGenerationBillingSettings }));

import {
  getVideoGenerationPrice,
  getVideoGenerationQuotes,
  videoProviderCostMicroUsd,
} from "./video-generation-cost";

const settings = { markupBasisPoints: 30_000, usdToSekOre: 1_200, sekPerCreditOre: 300 };

it("prices each Runway option from its list price per second at $0.01 per Runway credit", () => {
  expect(videoProviderCostMicroUsd("gen4_turbo")).toBe(250_000); // 5 s x 5 credits
  expect(videoProviderCostMicroUsd("veo3.1_fast")).toBe(400_000); // 4 s x 10 credits, no audio
  expect(videoProviderCostMicroUsd("gen4.5")).toBe(600_000); // 5 s x 12 credits
});

it("quotes the image model with the account's current billing settings", async () => {
  getGenerationBillingSettings.mockResolvedValue(settings);
  expect(await getVideoGenerationPrice("gen4_turbo")).toEqual({
    providerCostOre: 300,
    billableOre: 900,
    credits: 3,
    quote: { credits: 3, durationSeconds: 5, model: "gen4_turbo", requiresSourceImage: true },
  });
});

it("uses the same markup for text to video and lists one quote per option", async () => {
  getGenerationBillingSettings.mockResolvedValue(settings);
  expect(await getVideoGenerationPrice("veo3.1_fast")).toEqual({
    providerCostOre: 480,
    billableOre: 1_440,
    credits: 5,
    quote: { credits: 5, durationSeconds: 4, model: "veo3.1_fast", requiresSourceImage: false },
  });
  expect(await getVideoGenerationQuotes()).toEqual([
    { credits: 3, durationSeconds: 5, model: "gen4_turbo", requiresSourceImage: true },
    { credits: 5, durationSeconds: 4, model: "veo3.1_fast", requiresSourceImage: false },
    { credits: 8, durationSeconds: 5, model: "gen4.5", requiresSourceImage: false },
  ]);
});
