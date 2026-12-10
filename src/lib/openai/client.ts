import OpenAI, { type ClientOptions } from "openai";
import { withOpenAIServiceTier } from "@/lib/openai/service-tier";

/**
 * The one place routes build a raw OpenAI SDK client (Chat Completions,
 * Responses with built-in tools, transcription). AI SDK LanguageModels go
 * through `createProviderLanguageModel` in `@/lib/gen/models` instead.
 */
export function getOpenAIApiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null;
}

/**
 * `new OpenAI(options)` with the service tier from `@/lib/openai/service-tier`
 * on every Responses and Chat Completions call. Use it instead of `new OpenAI`.
 */
export function newOpenAIClient(options: ClientOptions): OpenAI {
  return new OpenAI({ ...options, fetch: withOpenAIServiceTier(options.fetch) });
}

/** Returns `null` when OPENAI_API_KEY is missing so callers pick their own fallback. */
export function createOpenAIClient(options: Omit<ClientOptions, "apiKey"> = {}): OpenAI | null {
  const apiKey = getOpenAIApiKey();
  if (!apiKey) return null;
  return newOpenAIClient({ apiKey, ...options });
}
