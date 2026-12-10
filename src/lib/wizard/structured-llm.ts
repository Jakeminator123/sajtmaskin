import { generateText } from "ai";
import { newOpenAIClient } from "@/lib/openai/client";
import {
  workloadOpenAIProviderOptions,
  workloadResponsesReasoning,
} from "@/lib/ai-models/workload-reasoning";
import { createDirectModel } from "@/lib/builder/direct-model";
import { FEATURES, SECRETS } from "@/lib/config";
import { debugLog } from "@/lib/utils/debug";
import { raceWizardDeadline } from "./route-deadline";

/** Total output ceiling for wizard JSON calls, including reasoning tokens. */
const WIZARD_MAX_OUTPUT_TOKENS = 8_192;

type WizardJsonCallInput = {
  /** Short name for debug logs (`competitors`, `enrich`). */
  label: string;
  workloadId: string;
  signal: AbortSignal;
  /** Responses API with a strict JSON schema (default when `USE_RESPONSES_API` is on). */
  responses: {
    model: string;
    instructions: string;
    input: string;
    schemaName: string;
    schema: Record<string, unknown>;
  };
  /** `generateText` kill-switch path; the prompt must ask for bare JSON. */
  fallback: {
    model: string;
    prompt: string;
  };
};

/**
 * The single wizard LLM call that returns JSON. Returns the parsed value;
 * the caller normalizes it. Responses API output that is not JSON throws
 * (the route maps it to its empty answer); the fallback path returns `{}`
 * when no JSON object can be parsed.
 */
export async function runWizardJsonCall(input: WizardJsonCallInput): Promise<unknown> {
  const { label, workloadId, signal, responses, fallback } = input;

  if (FEATURES.useResponsesApi) {
    const openai = newOpenAIClient({ apiKey: SECRETS.openaiApiKey });
    const response = await raceWizardDeadline(signal, () =>
      openai.responses.create(
        {
          model: responses.model,
          max_output_tokens: WIZARD_MAX_OUTPUT_TOKENS,
          ...workloadResponsesReasoning(workloadId, responses.model),
          instructions: responses.instructions,
          input: responses.input,
          text: {
            format: {
              type: "json_schema",
              name: responses.schemaName,
              schema: responses.schema,
              strict: true,
            },
          },
          store: false,
        },
        { signal },
      ),
    );
    const parsed: unknown = JSON.parse(response.output_text);
    debugLog("WIZARD", `Responses API ${label} completed`, { model: responses.model });
    return parsed;
  }

  const result = await raceWizardDeadline(signal, () =>
    generateText({
      model: createDirectModel(fallback.model),
      prompt: fallback.prompt,
      maxRetries: 1,
      maxOutputTokens: WIZARD_MAX_OUTPUT_TOKENS,
      abortSignal: signal,
      ...workloadOpenAIProviderOptions(workloadId, fallback.model),
    }),
  );

  try {
    const text = result.text?.trim() || "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) return JSON.parse(jsonMatch[0]) as unknown;
  } catch {
    debugLog("WIZARD", `Failed to parse ${label} JSON, using empty response`);
  }
  return {};
}
