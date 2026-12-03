import OpenAI, { type ClientOptions } from "openai";

/**
 * The one place routes build a raw OpenAI SDK client (Chat Completions,
 * Responses with built-in tools, transcription). AI SDK LanguageModels go
 * through `createProviderLanguageModel` in `@/lib/gen/models` instead.
 */
export function getOpenAIApiKey(): string | null {
  return process.env.OPENAI_API_KEY?.trim() || null;
}

/** Returns `null` when OPENAI_API_KEY is missing so callers pick their own fallback. */
export function createOpenAIClient(options: Omit<ClientOptions, "apiKey"> = {}): OpenAI | null {
  const apiKey = getOpenAIApiKey();
  if (!apiKey) return null;
  return new OpenAI({ apiKey, ...options });
}
