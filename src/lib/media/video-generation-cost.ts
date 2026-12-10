import { calculateCustomerCharge } from "@/lib/billing/model-cost";
import { getGenerationBillingSettings } from "@/lib/db/services/generation-billing";
import {
  VIDEO_GENERATION_MODELS,
  VIDEO_GENERATION_OPTIONS,
  type VideoGenerationModel,
  type VideoGenerationQuote,
} from "./video-generation-contract";

/**
 * Runways listpris i Runway-credits per sekund video, och en Runway-credit
 * kostar $0.01 (docs.dev.runwayml.com/guides/pricing, läst 2026-12-10).
 * `veo3.1_fast` beställs utan ljud (`audio: false`), därav 10 i stället för 15.
 * `grok_imagine_1_5_lite` beställs i 720p (3 per sekund).
 */
export const RUNWAY_CREDITS_PER_SECOND: Record<VideoGenerationModel, number> = {
  gen4_turbo: 5,
  "veo3.1_fast": 10,
  "gen4.5": 12,
  grok_imagine_1_5_lite: 3,
};
/** Runway-credits per beställning när en startbild skickas (image_to_video). */
export const RUNWAY_SOURCE_IMAGE_CREDITS: Partial<Record<VideoGenerationModel, number>> = {
  grok_imagine_1_5_lite: 1,
};
const MICRO_USD_PER_RUNWAY_CREDIT = 10_000;

export function videoProviderCostMicroUsd(model: VideoGenerationModel, hasSourceImage: boolean): number {
  const sourceImageCredits = hasSourceImage ? RUNWAY_SOURCE_IMAGE_CREDITS[model] ?? 0 : 0;
  return (VIDEO_GENERATION_OPTIONS[model].durationSeconds * RUNWAY_CREDITS_PER_SECOND[model] +
    sourceImageCredits) * MICRO_USD_PER_RUNWAY_CREDIT;
}

type BillingSettings = Awaited<ReturnType<typeof getGenerationBillingSettings>>;

function chargeFor(model: VideoGenerationModel, hasSourceImage: boolean, settings: BillingSettings) {
  // Samma påslag och växelkurs som bygget (generation billing settings).
  return calculateCustomerCharge({
    providerCostMicroUsd: videoProviderCostMicroUsd(model, hasSourceImage),
    ...settings,
  });
}

function quoteFor(model: VideoGenerationModel, settings: BillingSettings): VideoGenerationQuote {
  const option = VIDEO_GENERATION_OPTIONS[model];
  return {
    credits: chargeFor(model, option.requiresSourceImage, settings).credits,
    creditsWithSourceImage: chargeFor(model, true, settings).credits,
    durationSeconds: option.durationSeconds,
    model,
    requiresSourceImage: option.requiresSourceImage,
  };
}

function priceFor(model: VideoGenerationModel, hasSourceImage: boolean, settings: BillingSettings) {
  return { ...chargeFor(model, hasSourceImage, settings), quote: quoteFor(model, settings) };
}

export type VideoGenerationPrice = ReturnType<typeof priceFor>;

/** Priset för just den här ordern: startbilden kan kosta extra hos Runway. */
export async function getVideoGenerationPrice(
  model: VideoGenerationModel,
  hasSourceImage: boolean,
): Promise<VideoGenerationPrice> {
  return priceFor(model, hasSourceImage, await getGenerationBillingSettings());
}

export async function getVideoGenerationQuotes(): Promise<VideoGenerationQuote[]> {
  const settings = await getGenerationBillingSettings();
  return VIDEO_GENERATION_MODELS.map((model) => quoteFor(model, settings));
}
