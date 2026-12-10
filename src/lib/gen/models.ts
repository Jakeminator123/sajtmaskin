import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { DEFAULT_OWN_MODEL_ID, resolveOwnEngineModelId } from "@/lib/models/catalog";
import { getOpenAIModelCapabilities } from "@/lib/models/openai-capabilities";
import { withOpenAIServiceTier } from "@/lib/openai/service-tier";

/** Default model for code generation. Aligned with the shared model catalog. */
export const DEFAULT_MODEL = DEFAULT_OWN_MODEL_ID;

const ANTHROPIC_PREFIX_RE = /^claude-/;

export function isAnthropicModel(id: string): boolean {
  return ANTHROPIC_PREFIX_RE.test(id);
}

/**
 * Claude API id for an internal or "provider/model" id: drops the provider
 * prefix and turns a trailing `5.5` into `5-5` (`claude-opus-5.5` →
 * `claude-opus-5-5`).
 */
export function toAnthropicApiModelId(id: string): string {
  return id
    .trim()
    .replace(/^anthropic(?:-direct)?\//, "")
    .replace(/(\d+)\.(\d+)$/g, "$1-$2");
}

/**
 * Claude 5 models (Opus 5.5, Fable 5.2 and the rest of the 5 family) accept
 * effort `xhigh`. Older models keep the previous `xhigh` → `max` mapping.
 */
export function supportsAnthropicXhighEffort(id: string): boolean {
  return /^claude-[a-z]+-5(?:-|$)/.test(toAnthropicApiModelId(id));
}

/**
 * Server-side refusal fallback per Claude model (`providerOptions.anthropic.fallbacks`).
 * When the primary model's safety classifier declines a turn, the Claude API
 * reruns it on the next model in the same call. Fable 5.2 → Opus 5.5 → Opus 4.8.
 */
const ANTHROPIC_FALLBACK_CHAIN: Record<string, readonly string[]> = {
  "claude-fable-5-2": ["claude-opus-5-5", "claude-opus-4-8"],
  "claude-opus-5-5": ["claude-opus-4-8"],
};

export function getAnthropicFallbackModels(id: string): readonly string[] {
  return ANTHROPIC_FALLBACK_CHAIN[toAnthropicApiModelId(id)] ?? [];
}

export type LanguageModelProvider = "openai" | "anthropic";

/**
 * The single direct-provider LanguageModel factory. Both the engine path
 * (`getOpenAIModel`) and the "provider/model" path (`createDirectModel` in
 * `@/lib/builder/direct-model`) end here, so key handling, Anthropic id
 * normalization and the Responses pin live in one place.
 */
export function createProviderLanguageModel(
  provider: LanguageModelProvider,
  modelId: string,
) {
  if (provider === "anthropic") {
    const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "ANTHROPIC_API_KEY is not configured. Set it in your environment to use Anthropic models.",
      );
    }
    return createAnthropic({ apiKey })(toAnthropicApiModelId(modelId));
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "OPENAI_API_KEY is not configured. Set it in your environment to use OpenAI models.",
    );
  }

  // Every OpenAI call states its service tier (`@/lib/openai/service-tier`),
  // so the project's own setting never decides the price.
  const openai = createOpenAI({ apiKey, fetch: withOpenAIServiceTier() });
  // In @ai-sdk/openai v3 the default provider call `openai(id)` IS the
  // Responses API model (createLanguageModel === createResponsesModel), so
  // every OpenAI model here talks to /v1/responses. Registered models are
  // pinned to `.responses()` explicitly: GPT-6.1 Sol needs Responses for tool
  // calls and reasoningMode is Responses-only, so a future SDK default change
  // must not move them to Chat Completions.
  if (getOpenAIModelCapabilities(modelId)) {
    return openai.responses(modelId);
  }
  return openai(modelId);
}

/**
 * Returns an AI SDK LanguageModel for code generation from a bare engine id.
 * `claude-*` ids use ANTHROPIC_API_KEY; everything else uses OPENAI_API_KEY.
 */
export function getOpenAIModel(modelId?: string) {
  const id = resolveOwnEngineModelId(modelId ?? DEFAULT_MODEL);
  return createProviderLanguageModel(isAnthropicModel(id) ? "anthropic" : "openai", id);
}
