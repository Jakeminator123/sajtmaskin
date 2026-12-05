import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { DEFAULT_OWN_MODEL_ID, resolveOwnEngineModelId } from "@/lib/models/catalog";
import { getOpenAIModelCapabilities } from "@/lib/models/openai-capabilities";

/** Default model for code generation. Aligned with the shared model catalog. */
export const DEFAULT_MODEL = DEFAULT_OWN_MODEL_ID;

const ANTHROPIC_PREFIX_RE = /^claude-/;

export function isAnthropicModel(id: string): boolean {
  return ANTHROPIC_PREFIX_RE.test(id);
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
    const normalizedId = modelId.replace(/(\d+)\.(\d+)$/g, "$1-$2");
    return createAnthropic({ apiKey })(normalizedId);
  }

  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "OPENAI_API_KEY is not configured. Set it in your environment to use OpenAI models.",
    );
  }

  const openai = createOpenAI({ apiKey });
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
