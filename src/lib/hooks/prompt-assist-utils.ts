import type { PromptAssistProvider } from "@/lib/builder/prompt-assist";

/** Client abort ceiling — keep aligned with assistRouteMaxDurationSeconds (750). */
export const PROMPT_ASSIST_TIMEOUT_MS = 750_000;

export function extractErrorMessage(value: unknown): string | null {
  if (value && typeof value === "object" && "error" in value) {
    const msg = (value as Record<string, unknown>).error;
    return typeof msg === "string" ? msg : null;
  }
  return null;
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

const STOPWORDS = new Set([
  "och",
  "att",
  "som",
  "det",
  "den",
  "detta",
  "med",
  "for",
  "the",
  "and",
  "you",
  "your",
  "this",
  "that",
  "from",
  "into",
  "with",
  "utan",
  "inte",
  "ska",
  "måste",
  "will",
]);

export function extractTokens(input: string): string[] {
  return input
    .toLowerCase()
    .split(/[^a-z0-9åäö]+/i)
    .map((token) => token.trim())
    .filter((token) => token.length >= 4 && !STOPWORDS.has(token));
}

export function promptAssistDebugFields(provider: PromptAssistProvider) {
  return {
    provider,
    transport: "direct_provider_api" as const,
    sdk: "ai" as const,
  };
}
