/**
 * Backoffice 2.0 fas 6 — matchStrategy router for follow-up intent.
 *
 * Thin async wrapper around the deterministic {@link classifyFollowUpIntent}.
 * It reads `getMatchStrategy("followUpIntent")` from the manifest (plus the
 * deployment-scoped {@link MATCH_FOLLOW_UP_INTENT_ENV_KEY} override) and:
 *
 * - `keyword` (default): deterministic only — never calls the LLM
 * - `small-llm`: LLM authoritative; ANY failure falls back to deterministic
 * - `shadow` (env only): deterministic authoritative, LLM still runs so we can
 *   log agree/disagree against the word list without changing user behaviour
 *
 * The deterministic classifier lives in `follow-up-clarification.ts` and is
 * intentionally left untouched (sync, pure, fully regression-tested).
 */
import {
  getMatchStrategy,
  readFollowUpIntentEnvMode,
} from "@/lib/ai-models/load-manifest";
import { debugLog } from "@/lib/utils/debug";
import { type FollowUpIntentMode } from "@/lib/gen/follow-up-intent-types";
import { classifyFollowUpIntent } from "./follow-up-clarification";
import { llmClassifyFollowUpIntent } from "./follow-up-intent-llm-classifier";

/**
 * Strategy-aware follow-up intent classification.
 */
export async function classifyFollowUpIntentWithStrategy(
  message: string,
): Promise<FollowUpIntentMode> {
  const envMode = readFollowUpIntentEnvMode();
  const strategy = getMatchStrategy("followUpIntent");
  const deterministic = classifyFollowUpIntent(message);

  if (envMode === "shadow") {
    try {
      const llmResult = await llmClassifyFollowUpIntent(message);
      debugLog("AI", "match:followUpIntent shadow measure", {
        keyword: deterministic,
        llm: llmResult,
        agree: llmResult === deterministic,
      });
    } catch (err) {
      debugLog("AI", "match:followUpIntent shadow measure failed", {
        keyword: deterministic,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return deterministic;
  }

  if (strategy === "small-llm") {
    try {
      const llmResult = await llmClassifyFollowUpIntent(message);
      debugLog("AI", "match:followUpIntent strategy=small-llm", {
        result: llmResult,
        keywordWouldHave: deterministic,
        agree: llmResult === deterministic,
      });
      return llmResult;
    } catch (err) {
      debugLog("AI", "match:followUpIntent small-llm failed → keyword fallback", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (strategy !== "keyword") {
    debugLog("AI", "match:followUpIntent deterministic result", {
      strategy,
      result: deterministic,
    });
  }
  return deterministic;
}
