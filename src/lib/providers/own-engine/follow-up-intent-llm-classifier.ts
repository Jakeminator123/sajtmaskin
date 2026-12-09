/**
 * Backoffice 2.0 fas 6 — small-LLM follow-up intent classifier.
 *
 * Self-contained `generateObject` classifier that maps a follow-up message
 * onto a single {@link FollowUpIntentMode} label. It is ONLY reached when the
 * `followUpIntent` strategy is explicitly `"small-llm"`: in
 * `config/ai_models/manifest.json` `matching.followUpIntent`, or for one
 * deployment through `SAJTMASKIN_MATCH_FOLLOW_UP_INTENT`
 * (see {@link classifyFollowUpIntentWithStrategy}). The caller
 * always wraps this in a try/catch and falls back to the deterministic keyword
 * classifier, so any throw here (missing API key, timeout, schema mismatch,
 * provider error) is fail-safe.
 *
 * Model is manifest-controlled via the `match_classifier` workload
 * (`defaultModel`). A missing default uses GPT-6.2 Sol. The call stays on a
 * short timeout and a short input. 8192 is the total output ceiling, including
 * reasoning, not a measured cost.
 */
import { z } from "zod";
import { generateObject } from "ai";
import { createDirectModel } from "@/lib/builder/direct-model";
import { workloadOpenAIProviderOptions } from "@/lib/ai-models/workload-reasoning";
import { aliasRetiredModelId } from "@/lib/models/catalog";
import { getWorkloadDefaultModelFromManifest } from "@/lib/ai-models/load-manifest";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import {
  FOLLOW_UP_INTENT_MODES,
  type FollowUpIntentMode,
} from "@/lib/gen/follow-up-intent-types";

const MATCH_CLASSIFIER_WORKLOAD_ID = "match_classifier";
/** Used only if the manifest workload is missing a defaultModel. */
const FALLBACK_MODEL = "openai/gpt-6.2-sol";
const DEFAULT_TIMEOUT_MS = 4000;
/** Follow-ups are short; cap input so a pasted wall of text stays cheap. */
const MAX_PROMPT_CHARS = 2000;
/** Total output budget, including reasoning tokens. A ceiling, not a measured cost. */
const MAX_OUTPUT_TOKENS = 8192;

// Mirrors FollowUpIntentMode in src/lib/gen/follow-up-intent-types.ts. The
// runtime guard below cross-checks the parsed label against the canonical set
// so a drift between this enum and the shared type fails safe (throws → caller
// falls back) instead of returning a bogus mode.
const FollowUpIntentLlmSchema = z.object({
  intent: z.enum([
    "clear-refine",
    "clear-redesign",
    "ambiguous-redesign",
    "ambiguous-followup",
    "capability-add",
    "capability-modify",
    "neutral",
  ]),
});

const SYSTEM_PROMPT = [
  "You classify a single follow-up message about an already-generated website into exactly one intent label.",
  "Return only the label, nothing else. Labels:",
  '- "clear-refine": explicit small edit to the current site (change text/color, move an element, swap an image). Keep the current design.',
  '- "clear-redesign": user wants a redesign / rebrand / restyle / start over / a clearly different visual direction.',
  '- "ambiguous-redesign": mentions building a new site but without an explicit redesign verb — unclear if it is a refine or a full redesign.',
  '- "ambiguous-followup": vague request with no concrete target ("make it better", "improve it").',
  '- "capability-add": asks to ADD a feature/section that is a distinct capability (contact form, booking, 3D scene, payments, gallery).',
  '- "capability-modify": references an existing on-page element/feature and asks to change/transform it ("turn the dot into a coffee cup", "ändra den befintliga scenen").',
  '- "neutral": no classifiable signal.',
  "Design and layout mentioned in a keep/preserve instruction are constraints. A redesign or new style must be separately requested. Preserve unrelated elements when an explicit redesign is requested.",
  "If multiple could apply, pick the most specific one. Prefer capability-modify over capability-add when the user points at something that already exists.",
].join("\n");

export interface LlmClassifyFollowUpIntentOptions {
  timeoutMs?: number;
  /** Override the manifest workload model (mainly for tests/tuning). */
  model?: string;
  /**
   * What the deterministic keyword classifier says about the same message.
   * Stored on this call's `llm_usage` row together with the LLM label, so the
   * disagreement rate can be read from the database before the classifier is
   * trusted anywhere else. Labels only — never message text.
   */
  keywordIntent?: FollowUpIntentMode;
}

/**
 * Comparison fields for the usage row. Both values come from the closed label
 * set, so free model text can never reach `meta`.
 */
function intentComparisonMeta(
  llmIntent: FollowUpIntentMode | null,
  keywordIntent: FollowUpIntentMode | undefined,
): Record<string, string> | null {
  const meta: Record<string, string> = {};
  if (llmIntent) meta.llmIntent = llmIntent;
  if (keywordIntent && FOLLOW_UP_INTENT_MODES.has(keywordIntent)) meta.keywordIntent = keywordIntent;
  return Object.keys(meta).length > 0 ? meta : null;
}

/**
 * Classify a follow-up message via the small-LLM. Throws on any failure so the
 * caller can fall back to the deterministic classifier (fail-safe contract).
 */
export async function llmClassifyFollowUpIntent(
  message: string,
  opts: LlmClassifyFollowUpIntentOptions = {},
): Promise<FollowUpIntentMode> {
  const trimmed = String(message ?? "").trim();
  if (!trimmed) return "neutral";

  const modelId = aliasRetiredModelId(
    opts.model ??
    getWorkloadDefaultModelFromManifest(MATCH_CLASSIFIER_WORKLOAD_ID) ??
    FALLBACK_MODEL,
  );

  // Throws when the required API key is missing → fail-safe fallback.
  const model = createDirectModel(modelId);

  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );

  const classifierStartedAt = Date.now();
  let responseUsage: unknown;
  let responseProviderMetadata: unknown;
  try {
    const result = await generateObject({
      model,
      schema: FollowUpIntentLlmSchema,
      system: SYSTEM_PROMPT,
      prompt: trimmed.slice(0, MAX_PROMPT_CHARS),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      // Read-only classification; the deterministic fallback already covers
      // failures, so don't burn latency retrying non-transient errors.
      maxRetries: 1,
      abortSignal: controller.signal,
      // Manifest effort (low on Sol 6.2). Classic/unregistered ids omit the
      // field — do not invent `low` when the model has no registered support.
      ...workloadOpenAIProviderOptions(MATCH_CLASSIFIER_WORKLOAD_ID, modelId),
    });

    responseUsage = result.usage;
    responseProviderMetadata = result.providerMetadata;
    const intent = result.object.intent;
    if (!FOLLOW_UP_INTENT_MODES.has(intent)) {
      const error = new Error("[match_classifier] unexpected intent label");
      error.name = "UnexpectedFollowUpIntent";
      throw error;
    }
    const meta = intentComparisonMeta(intent, opts.keywordIntent);
    recordLlmUsage({
      phase: "classifier",
      workload: "match_classifier",
      model: modelId,
      usage: responseUsage,
      providerMetadata: responseProviderMetadata,
      retainWithoutTokens: Boolean(meta?.keywordIntent),
      durationMs: Date.now() - classifierStartedAt,
      meta,
    });
    return intent;
  } catch (err) {
    // Timeout, schemafel och providerfel har ändå kostat tokens (och AI SDK:s
    // NoObjectGeneratedError bär usage). Anroparen faller tillbaka på den
    // deterministiska klassificeraren; kostnaden ska ändå synas.
    const errorObject =
      err && typeof err === "object" ? (err as { usage?: unknown; name?: unknown }) : null;
    recordLlmUsage({
      phase: "classifier",
      workload: "match_classifier",
      model: modelId,
      usage: responseUsage ?? errorObject?.usage,
      // Set when the call answered but the label was invalid: that call was served on a tier too.
      providerMetadata: responseProviderMetadata,
      durationMs: Date.now() - classifierStartedAt,
      ok: false,
      errorCode:
        typeof errorObject?.name === "string" ? errorObject.name : "classifier_failed",
      // The label the caller falls back to, so failed calls stay countable
      // per keyword outcome.
      meta: intentComparisonMeta(null, opts.keywordIntent),
    });
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}
