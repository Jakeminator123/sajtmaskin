/**
 * Uppskattad förbrukning per nivå, räknad med tarifferna i koden (H03, 2026-12-06).
 *
 * Tokenprofilerna är antaganden, inte uppmätt produktionsdata. De är
 * kalibrerade mot granskningens uppskattning att ett Mellan-bygge kostar
 * 0,50-1,02 USD. "build" är generatorn på nivåns byggmodell; "support" är
 * brief, verifierare och fixare. Varje del prissätts på den OpenAI-nivå dess
 * arbetslaster går på i preview och produktion (manifestets `serviceTier`),
 * eftersom avräkningen sedan ägarbeslutet 2026-12-11 tar betalt för den nivå
 * OpenAI serverade anropet på. Ett test räknar om profilerna med samma
 * prisfunktion som avräkningen (`priceServiceTier`) och `calculateCustomerCharge`
 * och kräver att `TYPICAL_GENERATION_CREDITS` stämmer och att startkravet plus
 * övertrasseringen täcker det övre värdet, för Super även helt utan
 * cacheträffar (ägarbeslut 2026-12-08). Ersätt profilerna med uppmätt
 * 90:e percentil från `/admin/genereringar` när det finns data vid 1 kr per credit.
 */
import { getWorkloadServiceTierFromManifest } from "@/lib/ai-models/load-manifest";
import {
  calculateCustomerCharge,
  calculateModelCost,
  costUsdToMicroUsd,
  DEFAULT_MARKUP_BASIS_POINTS,
  DEFAULT_SEK_PER_CREDIT_ORE,
  DEFAULT_USD_TO_SEK_ORE,
  priceServiceTier,
} from "@/lib/billing/model-cost";
import type { ModelTier, TypicalCreditRange } from "./pricing";

type TokenBucket = { inputTokens: number; cachedInputTokens: number; outputTokens: number };
type BuildUsage = { build: TokenBucket; support: TokenBucket };
type UsageRange = { low: BuildUsage; high: BuildUsage };

/** Modell per nivå: byggmodell och den modell verifierare och fixare kör. */
export const TYPICAL_TIER_MODELS: Record<ModelTier, { build: string; support: string }> = {
  pro: { build: "gpt-6.2-sol", support: "gpt-6.2-sol" },
  max: { build: "gpt-6.2-sol", support: "gpt-6.2-sol" },
  codex: { build: "gpt-6.2-sol", support: "gpt-6.2-sol" },
  premium: { build: "gpt-6.2-astra", support: "gpt-6.2-sol" },
  ultra: { build: "gpt-6.2-astra", support: "gpt-6.2-astra" },
  "ultra-opus": { build: "claude-opus-5.5", support: "claude-opus-5.5" },
  anthropic: { build: "claude-opus-5.5", support: "claude-opus-5.5" },
  super: { build: "claude-fable-5.2", support: "claude-fable-5.2" },
};

function bucket(inputTokens: number, cachedInputTokens: number, outputTokens: number): TokenBucket {
  return { inputTokens, cachedInputTokens, outputTokens };
}

// Inputtotalen inkluderar cachade tokens, som i SDK:ns usage.
const CREATE_LOW_SUPPORT = bucket(60_000, 20_000, 5_000);
const CREATE_HIGH_SUPPORT = bucket(120_000, 50_000, 12_000);
const REFINE_LOW_SUPPORT = bucket(40_000, 20_000, 3_000);
const REFINE_HIGH_SUPPORT = bucket(80_000, 40_000, 8_000);

/**
 * Låg resonerar på "high", Mellan, Hög och båda Extra hög-valen på "xhigh".
 * Dolda Anthropic kör Opus på "high" och räknas med samma profil. Super kör
 * Fable 5.2 på "high" men skriver längre svar än Opus och Astra (ungefär som
 * Astra på "max"), så Super räknas med den längre utdataprofilen.
 */
const MID_CREATE: UsageRange = {
  low: { build: bucket(100_000, 40_000, 20_000), support: CREATE_LOW_SUPPORT },
  high: { build: bucket(210_000, 100_000, 50_000), support: CREATE_HIGH_SUPPORT },
};
const MID_REFINE: UsageRange = {
  low: { build: bucket(120_000, 80_000, 10_000), support: REFINE_LOW_SUPPORT },
  high: { build: bucket(200_000, 150_000, 30_000), support: REFINE_HIGH_SUPPORT },
};
/** Längre utdata per bygge: Fable 5.2 på "high" (tidigare Astra på "max"). */
const LONG_OUTPUT_CREATE: UsageRange = {
  low: { build: bucket(100_000, 40_000, 30_000), support: CREATE_LOW_SUPPORT },
  high: { build: bucket(240_000, 120_000, 70_000), support: CREATE_HIGH_SUPPORT },
};
const LONG_OUTPUT_REFINE: UsageRange = {
  low: { build: bucket(120_000, 80_000, 15_000), support: REFINE_LOW_SUPPORT },
  high: { build: bucket(200_000, 150_000, 40_000), support: REFINE_HIGH_SUPPORT },
};

export const TYPICAL_GENERATION_USAGE: {
  promptCreate: Record<ModelTier, UsageRange>;
  promptRefine: Record<ModelTier, UsageRange>;
} = {
  promptCreate: {
    pro: {
      low: { build: bucket(100_000, 40_000, 15_000), support: CREATE_LOW_SUPPORT },
      high: { build: bucket(170_000, 80_000, 30_000), support: bucket(100_000, 40_000, 10_000) },
    },
    max: MID_CREATE,
    codex: MID_CREATE,
    premium: MID_CREATE,
    anthropic: MID_CREATE,
    ultra: MID_CREATE,
    "ultra-opus": MID_CREATE,
    super: LONG_OUTPUT_CREATE,
  },
  promptRefine: {
    pro: {
      low: { build: bucket(120_000, 80_000, 8_000), support: REFINE_LOW_SUPPORT },
      high: { build: bucket(200_000, 150_000, 20_000), support: REFINE_HIGH_SUPPORT },
    },
    max: MID_REFINE,
    codex: MID_REFINE,
    premium: MID_REFINE,
    anthropic: MID_REFINE,
    ultra: MID_REFINE,
    "ultra-opus": MID_REFINE,
    super: LONG_OUTPUT_REFINE,
  },
};

export type GenerationChargeSettings = {
  usdToSekOre: number;
  markupBasisPoints: number;
  sekPerCreditOre: number;
};

export const DEFAULT_GENERATION_CHARGE_SETTINGS: GenerationChargeSettings = {
  usdToSekOre: DEFAULT_USD_TO_SEK_ORE,
  markupBasisPoints: DEFAULT_MARKUP_BASIS_POINTS,
  sekPerCreditOre: DEFAULT_SEK_PER_CREDIT_ORE,
};

/**
 * Manifestets arbetslaster bakom varje del av profilen. På Vercels preview- och
 * production-deployer skickas arbetslastens `serviceTier` (`resolveOpenAIServiceTier`),
 * och det är där kunderna bygger. Ett satt `OPENAI_SERVICE_TIER` överstyr den
 * och räknas inte in här.
 */
export const TYPICAL_BUCKET_WORKLOADS = {
  build: ["own_engine_codegen"],
  support: ["brief_structured", "post_generation_verifier", "autofix_llm"],
} as const satisfies Record<keyof BuildUsage, readonly string[]>;

/**
 * OpenAI-nivån en del av profilen går på i preview och produktion. Delens
 * arbetslaster måste dela nivå; annars måste profilen delas upp först.
 */
export function typicalBucketServiceTier(bucket: keyof BuildUsage): string {
  const tiers = new Set<string>(
    TYPICAL_BUCKET_WORKLOADS[bucket].map(
      (workload) => getWorkloadServiceTierFromManifest(workload) ?? "default",
    ),
  );
  if (tiers.size !== 1) {
    throw new Error(`Arbetslasterna i ${bucket} går på olika nivåer (${[...tiers].join(", ")})`);
  }
  return [...tiers][0];
}

/**
 * Vår kostnad för en del av profilen, med samma prisfunktion som fryser
 * kostnaden när ett anrop loggas (`priceServiceTier`). Andra leverantörer än
 * OpenAI har ingen nivå och räknas på standardpris.
 */
function bucketCostMicroUsd(model: string, tokens: TokenBucket, serviceTier: string): number {
  const usage = { ...tokens, cacheWriteTokens: 0 };
  const served = priceServiceTier(model, usage, serviceTier);
  if (served) {
    if (served.status !== "priced") {
      throw new Error(`Modellen ${model} saknar pris för nivån ${serviceTier} i config/ai_models/pricing.json`);
    }
    return served.costMicroUsd;
  }
  const cost = calculateModelCost(model, usage);
  if (!cost) throw new Error(`Modellen ${model} saknar pris i config/ai_models/pricing.json`);
  return costUsdToMicroUsd(cost.costUsd);
}

/** Credits som avräkningen skulle ta ut för en tokenprofil på en nivå. */
export function estimateGenerationCredits(
  tier: ModelTier,
  usage: BuildUsage,
  settings: GenerationChargeSettings = DEFAULT_GENERATION_CHARGE_SETTINGS,
): number {
  const models = TYPICAL_TIER_MODELS[tier];
  const providerCostMicroUsd =
    bucketCostMicroUsd(models.build, usage.build, typicalBucketServiceTier("build")) +
    bucketCostMicroUsd(models.support, usage.support, typicalBucketServiceTier("support"));
  return calculateCustomerCharge({ providerCostMicroUsd, ...settings }).credits;
}

export function estimateTypicalCreditRange(
  group: "promptCreate" | "promptRefine",
  tier: ModelTier,
  settings: GenerationChargeSettings = DEFAULT_GENERATION_CHARGE_SETTINGS,
): TypicalCreditRange {
  const range = TYPICAL_GENERATION_USAGE[group][tier];
  return {
    low: estimateGenerationCredits(tier, range.low, settings),
    high: estimateGenerationCredits(tier, range.high, settings),
  };
}
