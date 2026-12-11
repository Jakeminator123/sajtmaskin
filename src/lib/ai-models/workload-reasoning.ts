import {
  getWorkloadReasoningEffortFromManifest,
  getWorkloadServiceTierFromManifest,
} from "@/lib/ai-models/load-manifest";
import {
  clampOpenAIReasoningEffort,
  getOpenAIModelCapabilities,
  type OpenAIReasoningEffort,
} from "@/lib/models/openai-capabilities";
import { resolveOpenAIServiceTier, type OpenAIServiceTier } from "@/lib/openai/service-tier";

/**
 * Effort to send for `modelId` on a manifest workload: the workload's
 * `reasoningEffort` clamped to what the model accepts. Returns `undefined` when
 * the workload declares none or the model is not a registered OpenAI model, so
 * env overrides to older ids (or Anthropic) keep their provider defaults and
 * never receive an effort value they reject.
 */
export function resolveWorkloadReasoningEffort(
  workloadId: string,
  modelId: string,
): OpenAIReasoningEffort | undefined {
  const requested = getWorkloadReasoningEffortFromManifest(workloadId);
  if (!requested || !getOpenAIModelCapabilities(modelId)) return undefined;
  return clampOpenAIReasoningEffort(modelId, requested);
}

/**
 * OpenAI service tier for a workload: a valid `OPENAI_SERVICE_TIER` overrides
 * everything, then the manifest's `serviceTier` on a Vercel preview or
 * production deployment, then `default` (`resolveOpenAIServiceTier`).
 */
export function resolveWorkloadServiceTier(
  workloadId: string,
  env: Record<string, string | undefined> = process.env,
): OpenAIServiceTier {
  return resolveOpenAIServiceTier(env, getWorkloadServiceTierFromManifest(workloadId));
}

/**
 * The workload's tier when it differs from the one the fetch wrapper in
 * `@/lib/openai/service-tier` adds to every call; `undefined` otherwise, so
 * requests stay unchanged until the manifest asks for another tier.
 */
export function workloadServiceTierOverride(workloadId: string): OpenAIServiceTier | undefined {
  const tier = resolveWorkloadServiceTier(workloadId);
  return tier === resolveOpenAIServiceTier() ? undefined : tier;
}

/**
 * Raw OpenAI Responses spread: `reasoning` from
 * {@link resolveWorkloadReasoningEffort} and `service_tier` from
 * {@link workloadServiceTierOverride}.
 */
export function workloadResponsesReasoning(
  workloadId: string,
  modelId: string,
): { reasoning?: { effort: OpenAIReasoningEffort }; service_tier?: OpenAIServiceTier } {
  const effort = resolveWorkloadReasoningEffort(workloadId, modelId);
  const serviceTier = workloadServiceTierOverride(workloadId);
  return {
    ...(effort ? { reasoning: { effort } } : {}),
    ...(serviceTier ? { service_tier: serviceTier } : {}),
  };
}

/** Raw OpenAI Chat Completions spread: `reasoning_effort` and `service_tier`. */
export function workloadChatReasoningEffort(
  workloadId: string,
  modelId: string,
): { reasoning_effort?: OpenAIReasoningEffort; service_tier?: OpenAIServiceTier } {
  const effort = resolveWorkloadReasoningEffort(workloadId, modelId);
  const serviceTier = workloadServiceTierOverride(workloadId);
  return {
    ...(effort ? { reasoning_effort: effort } : {}),
    ...(serviceTier ? { service_tier: serviceTier } : {}),
  };
}

/** Keys for an AI SDK `providerOptions.openai` object: `serviceTier` when overridden. */
export function workloadOpenAIServiceTierOption(workloadId: string): {
  serviceTier?: OpenAIServiceTier;
} {
  const serviceTier = workloadServiceTierOverride(workloadId);
  return serviceTier ? { serviceTier } : {};
}

/**
 * AI SDK spread for a generate call: `{ providerOptions }`. Spread it into the
 * call's options; do not pass it as the `providerOptions` value itself.
 */
export function workloadOpenAIProviderOptions(
  workloadId: string,
  modelId: string,
): {
  providerOptions?: {
    openai: { reasoningEffort?: OpenAIReasoningEffort; serviceTier?: OpenAIServiceTier };
  };
} {
  const reasoningEffort = resolveWorkloadReasoningEffort(workloadId, modelId);
  const openai = {
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...workloadOpenAIServiceTierOption(workloadId),
  };
  return Object.keys(openai).length > 0 ? { providerOptions: { openai } } : {};
}
