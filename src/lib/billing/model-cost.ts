import priceTable from "../../../config/ai_models/pricing.json";
import { CREDIT_PACKAGE_SEK_PER_CREDIT_ORE } from "./credit-packages";

type TokenRates = {
  input: number | null;
  cachedInput: number | null;
  cacheWriteInput?: number | null;
  output: number | null;
};

type PriceModel = {
  provider: string;
  label: string;
  match: string[];
  estimated?: boolean;
  contextThreshold?: {
    inputTokens: number;
    aboveMultiplier: { input: number; output: number };
  };
  tiers: { standard: TokenRates } & Partial<Record<string, TokenRates>>;
};

const models = priceTable.models as Record<string, PriceModel>;

export const MODEL_PRICE_VERSION = `${priceTable.schemaVersion}:${priceTable.verifiedAt}`;
/**
 * Price version of an `llm_usage` row whose cost is frozen at the tier OpenAI
 * served the call on (ägarbeslut 2026-12-11: the markup applies to what OpenAI
 * actually charges). A row frozen before that, or without a known tier, keeps
 * {@link MODEL_PRICE_VERSION} and the standard price, and is never repriced.
 */
export const SERVED_TIER_PRICE_VERSION = `${MODEL_PRICE_VERSION}:served-tier`;
export const DEFAULT_USD_TO_SEK_ORE = Math.round(priceTable.fx.usdToSek * 100);
export const DEFAULT_MARKUP_BASIS_POINTS = 20_000;
/**
 * Listpriset för en credit (Startpaketet, 1 kr = 1 credit), inte ett eget
 * antagande. Rabatten i de större paketen ändrar inte vad ett bygge drar.
 */
export const DEFAULT_SEK_PER_CREDIT_ORE = CREDIT_PACKAGE_SEK_PER_CREDIT_ORE;

export type BillableTokenUsage = {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  outputTokens: number | null;
  reasoningTokens?: number | null;
};

export type ModelCost = {
  provider: string;
  model: string;
  priceModel: string;
  label: string;
  estimated: boolean;
  longContext: boolean;
  inputSemantics: "total_includes_cache";
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  rates: {
    input: number;
    cachedInput: number;
    cacheWriteInput: number;
    output: number;
  };
};

function normalizedModelId(raw: string): string {
  const value = raw.trim().toLowerCase();
  const slash = value.lastIndexOf("/");
  return slash >= 0 ? value.slice(slash + 1) : value;
}

export function resolvePriceModel(rawModel: string): { key: string; value: PriceModel } | null {
  const model = normalizedModelId(rawModel);
  const candidates = Object.entries(models)
    .flatMap(([key, value]) =>
      value.match.map((match) => ({ key, value, match: match.toLowerCase() })),
    )
    .sort((a, b) => b.match.length - a.match.length);

  const found = candidates.find(({ match }) => model === match || model.startsWith(`${match}-20`));
  return found ? { key: found.key, value: found.value } : null;
}

function tokens(value: number | null | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value ?? 0)) : 0;
}

/**
 * Beräknar leverantörskostnaden för ett enda LLM-anrop.
 *
 * `inputTokens` är SDK:ns totalsiffra och inkluderar cache read/write. Därför
 * dras cachekategorierna av innan ordinarie input prissätts. Reasoning-tokens
 * ingår redan i output-totalen och ska inte läggas på en gång till.
 */
export function calculateModelCost(
  rawModel: string,
  usage: BillableTokenUsage,
  options?: { tier?: string },
): ModelCost | null {
  const resolved = resolvePriceModel(rawModel);
  if (!resolved) return null;

  // Standard unless a caller asks for another tier. `createLlmUsageRecord`
  // passes the tier OpenAI served the call on, so the frozen cost that
  // customer billing reads follows it.
  const base = resolved.value.tiers[options?.tier ?? "standard"];
  if (!base) return null;
  if (base.input === null && base.output === null) return null;

  const cachedInputTokens = tokens(usage.cachedInputTokens);
  const cacheWriteTokens = tokens(usage.cacheWriteTokens);
  const suppliedInputTokens = tokens(usage.inputTokens);
  // `normalizeUsage` turns every supported provider dialect into the AI SDK
  // convention: inputTokens is the total and cache read/write are nested
  // categories. Pricing can therefore use one rule without double counting.
  const inputTotal = Math.max(suppliedInputTokens, cachedInputTokens + cacheWriteTokens);
  const uncachedInputTokens = Math.max(0, inputTotal - cachedInputTokens - cacheWriteTokens);
  const outputTokens = tokens(usage.outputTokens);
  const longContext = Boolean(
    resolved.value.contextThreshold && inputTotal > resolved.value.contextThreshold.inputTokens,
  );
  const inputMultiplier = longContext
    ? (resolved.value.contextThreshold?.aboveMultiplier.input ?? 1)
    : 1;
  const outputMultiplier = longContext
    ? (resolved.value.contextThreshold?.aboveMultiplier.output ?? 1)
    : 1;

  const inputRate = (base.input ?? 0) * inputMultiplier;
  // Saknas särskild cacherate är ordinarie input den säkra (icke-underdebiterande)
  // fallbacken. Prisfilen har explicita värden för modellerna i live-manifestet.
  const cachedInputRate = (base.cachedInput ?? base.input ?? 0) * inputMultiplier;
  const cacheWriteInputRate =
    (base.cacheWriteInput ?? (base.input === null ? 0 : base.input * 1.25)) * inputMultiplier;
  const outputRate = (base.output ?? 0) * outputMultiplier;
  const costUsd =
    (uncachedInputTokens * inputRate +
      cachedInputTokens * cachedInputRate +
      cacheWriteTokens * cacheWriteInputRate +
      outputTokens * outputRate) /
    1_000_000;

  return {
    provider: resolved.value.provider,
    model: normalizedModelId(rawModel),
    priceModel: resolved.key,
    label: resolved.value.label,
    estimated: resolved.value.estimated === true,
    longContext,
    inputSemantics: "total_includes_cache",
    uncachedInputTokens,
    cachedInputTokens,
    cacheWriteTokens,
    outputTokens,
    costUsd,
    rates: {
      input: inputRate,
      cachedInput: cachedInputRate,
      cacheWriteInput: cacheWriteInputRate,
      output: outputRate,
    },
  };
}

export function costUsdToMicroUsd(costUsd: number): number {
  return Math.max(0, Math.round(costUsd * 1_000_000));
}

/**
 * The tier OpenAI says it served a call on, as a key in `pricing.json`.
 *
 * The response carries `service_tier`; the AI SDK passes it on as
 * `providerMetadata.openai.serviceTier`. OpenAI renamed Priority to Fast and
 * reports either word, so both map to the `priority` rates. `auto` is what we
 * would have asked for, not what was served, so it says nothing.
 */
export function normalizeServiceTier(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (!value || value === "auto") return null;
  if (value === "default" || value === "standard") return "standard";
  if (value === "fast" || value === "priority") return "priority";
  return value;
}

export type ServiceTierPricing = {
  /** What the response said, unchanged. Null when it said nothing. */
  serviceTier: string | null;
  /** The price tier used, or `unknown`. */
  priceTier: string;
  /**
   * `priced`: the cost follows the served tier. `unpriced`: the tier is known
   * but `pricing.json` has no rates for it. `unknown`: the response did not say.
   * The last two are counted at the standard price and so may be too low.
   */
  status: "priced" | "unpriced" | "unknown";
  costMicroUsd: number;
};

/**
 * Our own cost of one OpenAI call at the tier it was served on.
 *
 * Returns null for models without a price and for other providers, where the
 * tier does not exist. `priced` is the only status whose tier
 * `createLlmUsageRecord` freezes the row's cost at; the others stay at the
 * standard price. The typical build cost (`typical-generation-cost.ts`) prices
 * the manifest's tiers with this same function.
 */
export function priceServiceTier(
  rawModel: string,
  usage: BillableTokenUsage,
  rawServiceTier: unknown,
): ServiceTierPricing | null {
  const standard = calculateModelCost(rawModel, usage);
  if (!standard || standard.provider !== "openai") return null;
  const standardMicroUsd = costUsdToMicroUsd(standard.costUsd);
  const serviceTier =
    typeof rawServiceTier === "string" && rawServiceTier.trim() ? rawServiceTier.trim() : null;
  const tier = normalizeServiceTier(rawServiceTier);
  if (!tier) {
    return { serviceTier, priceTier: "unknown", status: "unknown", costMicroUsd: standardMicroUsd };
  }
  const priced = tier === "standard" ? standard : calculateModelCost(rawModel, usage, { tier });
  if (!priced) {
    return { serviceTier, priceTier: tier, status: "unpriced", costMicroUsd: standardMicroUsd };
  }
  return {
    serviceTier,
    priceTier: tier,
    status: "priced",
    costMicroUsd: costUsdToMicroUsd(priced.costUsd),
  };
}

/**
 * What a tier costs against standard for one model, from `pricing.json`
 * (100k input + 100k output tokens, under every long-context threshold).
 * `default` is 1. Null for `auto` (OpenAI decides) and for a tier without rates.
 */
export function serviceTierPriceFactor(rawModel: string, tier: string): number | null {
  const priceTier = normalizeServiceTier(tier);
  if (priceTier === "standard") return 1;
  if (!priceTier) return null;
  const usage: BillableTokenUsage = {
    inputTokens: 100_000,
    cachedInputTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 100_000,
  };
  const standard = calculateModelCost(rawModel, usage);
  const priced = calculateModelCost(rawModel, usage, { tier: priceTier });
  if (!standard || !priced || standard.costUsd <= 0) return null;
  return Math.round((priced.costUsd / standard.costUsd) * 100) / 100;
}

export function calculateCustomerCharge(input: {
  providerCostMicroUsd: number;
  usdToSekOre: number;
  markupBasisPoints: number;
  sekPerCreditOre: number;
}): { providerCostOre: number; billableOre: number; credits: number } {
  const providerCostOre = Math.max(
    0,
    Math.round((input.providerCostMicroUsd * input.usdToSekOre) / 1_000_000),
  );
  const billableOre = Math.max(0, Math.round((providerCostOre * input.markupBasisPoints) / 10_000));
  const credits = billableOre > 0 ? Math.ceil(billableOre / Math.max(1, input.sekPerCreditOre)) : 0;
  return { providerCostOre, billableOre, credits };
}
