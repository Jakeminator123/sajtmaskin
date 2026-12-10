// @vitest-environment node
import { expect, it, vi } from "vitest";

const { getGenerationBillingSettings } = vi.hoisted(() => ({ getGenerationBillingSettings: vi.fn() }));
vi.mock("@/lib/db/services/generation-billing", () => ({ getGenerationBillingSettings }));

import {
  getVideoGenerationPrice,
  getVideoGenerationQuotes,
  videoProviderCostMicroUsd,
} from "./video-generation-cost";
import { defaultVideoGenerationModel, videoQuoteCredits } from "./video-generation-contract";

const settings = { markupBasisPoints: 30_000, usdToSekOre: 1_200, sekPerCreditOre: 300 };
// The owner's current setting: 2x markup, 10.50 kr/USD, 1 kr per credit.
const ownerSettings = { markupBasisPoints: 20_000, usdToSekOre: 1_050, sekPerCreditOre: 100 };

it("prices each Runway option from its list price per second at $0.01 per Runway credit", () => {
  expect(videoProviderCostMicroUsd("gen4_turbo", true)).toBe(250_000); // 5 s x 5 credits
  expect(videoProviderCostMicroUsd("veo3.1_fast", false)).toBe(400_000); // 4 s x 10 credits, no audio
  expect(videoProviderCostMicroUsd("veo3.1_fast", true)).toBe(400_000); // no start image charge
  expect(videoProviderCostMicroUsd("gen4.5", false)).toBe(600_000); // 5 s x 12 credits
  expect(videoProviderCostMicroUsd("gen4.5", true)).toBe(600_000);
});

it("adds Runway's one credit for Grok Imagine 1.5 Lite's start image on top of 720p's 3 per second", () => {
  expect(videoProviderCostMicroUsd("grok_imagine_1_5_lite", false)).toBe(150_000); // 5 s x 3 credits
  expect(videoProviderCostMicroUsd("grok_imagine_1_5_lite", true)).toBe(160_000); // + 1 credit
});

it("charges Grok Imagine 1.5 Lite with and without a start image at the owner's markup", async () => {
  getGenerationBillingSettings.mockResolvedValue(ownerSettings);
  const quote = {
    credits: 4, creditsWithSourceImage: 4, durationSeconds: 5,
    model: "grok_imagine_1_5_lite", requiresSourceImage: false,
  };
  expect(await getVideoGenerationPrice("grok_imagine_1_5_lite", false)).toEqual({
    providerCostOre: 158, billableOre: 316, credits: 4, quote,
  });
  expect(await getVideoGenerationPrice("grok_imagine_1_5_lite", true)).toEqual({
    providerCostOre: 168, billableOre: 336, credits: 4, quote,
  });
  // The standard model for a text-only order is unchanged, and costs more.
  expect(defaultVideoGenerationModel(false)).toBe("veo3.1_fast");
  expect(defaultVideoGenerationModel(true)).toBe("gen4_turbo");
  expect((await getVideoGenerationPrice("veo3.1_fast", false)).credits).toBe(9);
});

it("quotes a separate price with a start image when the start image changes the credits", async () => {
  getGenerationBillingSettings.mockResolvedValue({ ...ownerSettings, sekPerCreditOre: 10 });
  const quotes = await getVideoGenerationQuotes();
  const lite = quotes.find((quote) => quote.model === "grok_imagine_1_5_lite");
  expect(lite).toMatchObject({ credits: 32, creditsWithSourceImage: 34 });
  expect(videoQuoteCredits(lite!, false)).toBe(32);
  expect(videoQuoteCredits(lite!, true)).toBe(34);
  expect((await getVideoGenerationPrice("grok_imagine_1_5_lite", true)).credits).toBe(34);
});

it("quotes the image model with the account's current billing settings", async () => {
  getGenerationBillingSettings.mockResolvedValue(settings);
  expect(await getVideoGenerationPrice("gen4_turbo", true)).toEqual({
    providerCostOre: 300,
    billableOre: 900,
    credits: 3,
    quote: { credits: 3, creditsWithSourceImage: 3, durationSeconds: 5, model: "gen4_turbo", requiresSourceImage: true },
  });
});

it("uses the same markup for text to video and lists one quote per option", async () => {
  getGenerationBillingSettings.mockResolvedValue(settings);
  expect(await getVideoGenerationPrice("veo3.1_fast", false)).toEqual({
    providerCostOre: 480,
    billableOre: 1_440,
    credits: 5,
    quote: { credits: 5, creditsWithSourceImage: 5, durationSeconds: 4, model: "veo3.1_fast", requiresSourceImage: false },
  });
  expect(await getVideoGenerationQuotes()).toEqual([
    { credits: 3, creditsWithSourceImage: 3, durationSeconds: 5, model: "gen4_turbo", requiresSourceImage: true },
    { credits: 5, creditsWithSourceImage: 5, durationSeconds: 4, model: "veo3.1_fast", requiresSourceImage: false },
    { credits: 8, creditsWithSourceImage: 8, durationSeconds: 5, model: "gen4.5", requiresSourceImage: false },
    {
      credits: 2, creditsWithSourceImage: 2, durationSeconds: 5,
      model: "grok_imagine_1_5_lite", requiresSourceImage: false,
    },
  ]);
});
