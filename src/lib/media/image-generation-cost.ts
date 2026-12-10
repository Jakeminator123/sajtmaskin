import { calculateCustomerCharge, calculateModelCost, costUsdToMicroUsd } from "@/lib/billing/model-cost";
import { getGenerationBillingSettings } from "@/lib/db/services/generation-billing";
import {
  IMAGE_GENERATION_FORMATS,
  IMAGE_GENERATION_MODEL,
  IMAGE_GENERATION_PROMPT_MAX_LENGTH,
  type ImageGenerationFormat,
  type ImageGenerationQuotes,
} from "./image-generation-contract";

/**
 * Bildens utdata för `gpt-image-2`, kvalitet medium. Källa: OpenAI:s bildguide,
 * «Historical output costs», läst 2026-12-10
 * (https://developers.openai.com/api/docs/guides/image-generation).
 */
export const IMAGE_OUTPUT_COST_MICRO_USD: Record<ImageGenerationFormat, number> = {
  landscape: 41_000,
  portrait: 41_000,
  square: 53_000,
};

/**
 * Textinput räknas på det längsta tillåtna promptet, en token per tecken, med
 * textpriset för `gpt-image-2` i `pricing.json`. Det är ett tak, inte en
 * uppskattning, så priset blir aldrig för lågt.
 */
export function imagePromptAllowanceMicroUsd(): number {
  const cost = calculateModelCost(IMAGE_GENERATION_MODEL, {
    inputTokens: IMAGE_GENERATION_PROMPT_MAX_LENGTH,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
  });
  if (!cost) throw new Error("gpt-image-2 saknar pris i config/ai_models/pricing.json");
  return costUsdToMicroUsd(cost.costUsd);
}

export function imageProviderCostMicroUsd(format: ImageGenerationFormat): number {
  return IMAGE_OUTPUT_COST_MICRO_USD[format] + imagePromptAllowanceMicroUsd();
}

/**
 * Samma källa och påslag som videons pris (`getVideoGenerationPrice`):
 * leverantörskostnad × påslaget i `generation_billing_settings`.
 */
export async function getImageGenerationPrice(format: ImageGenerationFormat) {
  const settings = await getGenerationBillingSettings();
  return calculateCustomerCharge({ providerCostMicroUsd: imageProviderCostMicroUsd(format), ...settings });
}

export async function getImageGenerationQuotes(): Promise<ImageGenerationQuotes> {
  const settings = await getGenerationBillingSettings();
  const entries = IMAGE_GENERATION_FORMATS.map((format) => [
    format,
    calculateCustomerCharge({ providerCostMicroUsd: imageProviderCostMicroUsd(format), ...settings }).credits,
  ] as const);
  return Object.fromEntries(entries) as ImageGenerationQuotes;
}
