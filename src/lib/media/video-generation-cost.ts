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
 */
export const RUNWAY_CREDITS_PER_SECOND: Record<VideoGenerationModel, number> = {
  gen4_turbo: 5,
  "veo3.1_fast": 10,
  "gen4.5": 12,
};
const MICRO_USD_PER_RUNWAY_CREDIT = 10_000;

export function videoProviderCostMicroUsd(model: VideoGenerationModel): number {
  return VIDEO_GENERATION_OPTIONS[model].durationSeconds *
    RUNWAY_CREDITS_PER_SECOND[model] * MICRO_USD_PER_RUNWAY_CREDIT;
}

type BillingSettings = Awaited<ReturnType<typeof getGenerationBillingSettings>>;

function priceFor(model: VideoGenerationModel, settings: BillingSettings) {
  // Samma påslag och växelkurs som bygget (generation billing settings).
  const charge = calculateCustomerCharge({
    providerCostMicroUsd: videoProviderCostMicroUsd(model),
    ...settings,
  });
  const option = VIDEO_GENERATION_OPTIONS[model];
  const quote: VideoGenerationQuote = {
    credits: charge.credits,
    durationSeconds: option.durationSeconds,
    model,
    requiresSourceImage: option.requiresSourceImage,
  };
  return { ...charge, quote };
}

export type VideoGenerationPrice = ReturnType<typeof priceFor>;

export async function getVideoGenerationPrice(model: VideoGenerationModel): Promise<VideoGenerationPrice> {
  return priceFor(model, await getGenerationBillingSettings());
}

export async function getVideoGenerationQuotes(): Promise<VideoGenerationQuote[]> {
  const settings = await getGenerationBillingSettings();
  return VIDEO_GENERATION_MODELS.map((model) => priceFor(model, settings).quote);
}
