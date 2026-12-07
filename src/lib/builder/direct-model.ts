/**
 * Direct-provider LanguageModel factory for prompt-assist flows.
 *
 * Replaces the older `gateway-policy` module name (the AI Gateway itself is
 * gone from runtime). All prompt-assist model calls go directly to
 * OpenAI or Anthropic.
 */

import type { LanguageModel } from "ai";
import { createProviderLanguageModel } from "@/lib/gen/models";
import { aliasRetiredModelId } from "@/lib/models/catalog";
import { isOpenAIReasoningModelId } from "@/lib/models/openai-capabilities";

/**
 * Parse a "provider/model" string into provider and model ID.
 * Falls back to OpenAI if no provider prefix.
 */
function parseModelString(model: string): { provider: string; modelId: string } {
  const slashIdx = model.indexOf("/");
  if (slashIdx <= 0) return { provider: "openai", modelId: model };
  return { provider: model.slice(0, slashIdx), modelId: model.slice(slashIdx + 1) };
}

/**
 * Create a LanguageModel from a "provider/model" string using direct API keys.
 * Provider construction is shared with the engine via
 * `createProviderLanguageModel` in `@/lib/gen/models`.
 */
export function createDirectModel(model: string): LanguageModel {
  const { provider, modelId } = parseModelString(aliasRetiredModelId(model));
  const isAnthropic = provider === "anthropic" || provider === "anthropic-direct";
  return createProviderLanguageModel(isAnthropic ? "anthropic" : "openai", modelId);
}

function isReasoningModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  const { modelId } = parseModelString(normalized);
  return (
    isOpenAIReasoningModelId(modelId) ||
    normalized.includes("thinking") ||
    normalized.includes("reasoning")
  );
}

/**
 * Claude Opus rejects custom sampling on the structured brief path
 * (generateObject), so temperature/top-p/top-k must be omitted. Every Opus id
 * variant contains the `claude-opus` token: gateway (`anthropic/claude-opus-4.8`),
 * direct (`anthropic-direct/claude-opus-4-8`) and the version-normalized form
 * sent to the API (`claude-opus-4-8`). Fable rejects sampling too. Haiku is
 * unaffected and keeps the caller-provided temperature. (Sonnet is retired →
 * aliased to Opus upstream.)
 */
function isClaudeOpusModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized.includes("claude-opus") || normalized.includes("claude-fable");
}

export function getTemperatureConfig(
  model: string,
  temperature?: number,
): { temperature?: number } {
  if (typeof temperature !== "number") return {};
  if (isReasoningModel(model) || isClaudeOpusModel(model)) return {};
  return { temperature };
}
