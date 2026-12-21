import { stepCountIs, streamText, type ModelMessage, type SystemModelMessage, type ToolSet } from "ai";

import { workloadOpenAIServiceTierOption } from "@/lib/ai-models/workload-reasoning";
import { resolveOwnEngineModelId } from "@/lib/models/catalog";
import {
  clampOpenAIReasoningEffort,
  minimumOpenAIReasoningEffort,
} from "@/lib/models/openai-capabilities";
import { ENGINE_MAX_OUTPUT_TOKENS } from "./defaults";
import { getDefaultThinkingEnabled } from "./default-thinking";
import {
  getAnthropicFallbackModels,
  getOpenAIModel,
  DEFAULT_MODEL,
  isAnthropicModel,
  supportsAnthropicXhighEffort,
} from "./models";
import { buildUserPromptContent, type RequestAttachment } from "./request-metadata";
import { splitCacheableSystemPrompt } from "./system-prompt/compose";
import { createCodeGenSSEStream, type StreamMeta } from "./stream/stream-format";
import {
  assertSystemPromptShape,
  logAndMaybeThrowOnSystemPromptAssert,
} from "./system-prompt-assert";

export type { StreamMeta };
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type ReasoningMode = "standard" | "pro";
type JsonValue = null | string | number | boolean | JsonObject | JsonValue[];
type JsonObject = { [key: string]: JsonValue | undefined };
type ProviderOptionsRecord = Record<string, JsonObject>;
type ReasoningClampReason =
  | "thinking_disabled_minimum"
  | "model_capability_clamp"
  | "provider_effort_mapping"
  | "default_effort"
  | null;

function readEffectiveReasoningEffort(
  providerOptions: ProviderOptionsRecord | undefined,
): string | null {
  const anthropicEffort = providerOptions?.anthropic?.effort;
  if (typeof anthropicEffort === "string") return anthropicEffort;
  const openaiEffort = providerOptions?.openai?.reasoningEffort;
  if (typeof openaiEffort === "string") return openaiEffort;
  return null;
}

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

/**
 * Maps the shared effort ladder onto the Claude model's own levels. Claude 5
 * models (Opus 5.5, Fable 5.2) take `xhigh` as is; older models without it
 * keep `xhigh` → `max`.
 */
export function toAnthropicEffort(effort: ReasoningEffort, modelId: string): AnthropicEffort {
  switch (effort) {
    case "none":
    case "low":
      return "low";
    case "medium":
      return "medium";
    case "xhigh":
      return supportsAnthropicXhighEffort(modelId) ? "xhigh" : "max";
    case "max":
      return "max";
    case "high":
    default:
      return "high";
  }
}

/**
 * Anthropic provider options shared by the engine, fixer and verifier. The AI
 * SDK drops `thinking: disabled` for models that always think (Opus 5.5,
 * Fable 5.2) and keeps `effort` as the lever. Models with a refusal fallback
 * chain get it as `fallbacks`.
 */
export function buildAnthropicProviderOptions(params: {
  modelId: string;
  thinking: boolean;
  effort: ReasoningEffort;
}): { anthropic: JsonObject } {
  const fallbacks = getAnthropicFallbackModels(params.modelId);
  return {
    anthropic: {
      thinking: params.thinking ? { type: "adaptive" } : { type: "disabled" },
      effort: toAnthropicEffort(params.effort, params.modelId),
      ...(fallbacks.length > 0 ? { fallbacks: fallbacks.map((model) => ({ model })) } : {}),
    },
  };
}

export interface GenerateOptions {
  prompt: string;
  systemPrompt: string;
  model?: string;
  chatHistory?: ModelMessage[];
  thinking?: boolean;
  /** Display the provider's reasoning summary in the chat stream. */
  showReasoningSummary?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningMode?: ReasoningMode;
  maxTokens?: number;
  abortSignal?: AbortSignal;
  tools?: ToolSet;
  maxSteps?: number;
  referenceAttachments?: RequestAttachment[];
  /**
   * Invoked once the underlying SSE stream completes (success, abort,
   * or error) with the concatenated reasoning emitted by the model
   * during the run. Callers wire this into the finalize step so the
   * chain-of-thought is persisted alongside the assistant message.
   */
  onAccumulatedThinking?: (thinkingText: string | null) => void;
  /**
   * Fas för llm_usage-ledgern. Default `codegen`; plan-läget skickar
   * `planner` så planeringskörningar inte bokförs som byggen.
   */
  usagePhase?: "codegen" | "planner";
}

/**
 * Generates code from a prompt using AI SDK wrappers over direct
 * OpenAI/Anthropic provider calls.
 *
 * After this stream completes, `finalizeAndSaveVersion` prepares the complete
 * project before semantic verification and reprepares repairs before confirmation.
 * Runtime order lives in `finalize-version/fast-path.ts`; UI/telemetry phase ids
 * live in `finalize-pipeline-contract.ts`.
 *
 * Returns a ReadableStream of SSE events:
 *  `meta`     — chat/version metadata
 *  `thinking` — model reasoning (when thinking=true)
 *  `content`  — generated code/text
 *  `tool-call` — when the model invokes an agent tool
 *  `done`     — completion with token usage
 *  `error`    — if generation fails
 */
export function generateCode(
  options: GenerateOptions,
  meta?: StreamMeta,
): ReadableStream<Uint8Array> {
  const defaultThinkingEnabled = getDefaultThinkingEnabled();
  const {
    prompt,
    systemPrompt,
    model: modelId,
    chatHistory,
    thinking,
    reasoningEffort = "high",
    reasoningMode,
    maxTokens,
    abortSignal,
    tools,
    maxSteps,
    referenceAttachments,
    onAccumulatedThinking,
    usagePhase,
  } = options;
  const resolvedThinking = thinking ?? defaultThinkingEnabled;
  const showReasoningSummary = resolvedThinking && (options.showReasoningSummary ?? true);
  const resolvedId = resolveOwnEngineModelId(modelId ?? DEFAULT_MODEL);
  const model = getOpenAIModel(resolvedId);

  const messages = [
    ...(chatHistory ?? []),
    { role: "user" as const, content: buildUserPromptContent(prompt, referenceAttachments) },
  ];

  const anthropic = isAnthropicModel(resolvedId);
  const internalAbortController = abortSignal ? null : new AbortController();
  const resolvedAbortSignal = abortSignal ?? internalAbortController!.signal;

  let providerOptions: ProviderOptionsRecord | undefined;
  let reasoningClampReason: ReasoningClampReason = null;
  const requestedReasoningEffort = options.reasoningEffort ?? null;
  if (anthropic) {
    // Anthropic `effort` applies even without extended thinking, and for
    // Opus 4.8 an omitted effort defaults to `high`. The fixer/verifier phases
    // run with thinking:false to stay cheap/fast, so we must still pass `effort`
    // explicitly (with thinking disabled) — otherwise those calls silently run
    // at high effort/latency instead of the configured tier. (Codex P2, #283.)
    const effort = toAnthropicEffort(reasoningEffort, resolvedId);
    providerOptions = buildAnthropicProviderOptions({
      modelId: resolvedId,
      thinking: resolvedThinking,
      effort: reasoningEffort,
    });
    if (effort !== reasoningEffort) {
      reasoningClampReason = "provider_effort_mapping";
    } else if (requestedReasoningEffort === null) {
      reasoningClampReason = "default_effort";
    }
  } else if (resolvedThinking) {
    const effort = clampOpenAIReasoningEffort(resolvedId, reasoningEffort);
    providerOptions = {
      openai: {
        reasoningEffort: effort,
        // OpenAI exposes no raw chain-of-thought; without this opt-in the
        // Responses API sends zero reasoning text and the chat's Reasoning
        // box stays empty. AI SDK maps `reasoningSummary` 1:1 onto Responses
        // `reasoning.summary`. `"auto"` is the condensed summarizer in the
        // SDK docs and produced one-line summaries in prod; `"detailed"` is
        // the comprehensive summarizer. Non-reasoning models only get a
        // warning from @ai-sdk/openai (the param is omitted). Anthropic
        // never reaches this branch.
        ...(showReasoningSummary ? { reasoningSummary: "detailed" } : {}),
        ...(reasoningMode ? { reasoningMode } : {}),
      },
    };
    if (effort !== reasoningEffort) {
      reasoningClampReason = "model_capability_clamp";
    } else if (requestedReasoningEffort === null) {
      reasoningClampReason = "default_effort";
    }
  } else {
    // Thinking off = the model's lowest effort. Omitting the field would run
    // the registered models at OpenAI's `medium` default instead.
    const minimumEffort = minimumOpenAIReasoningEffort(resolvedId);
    if (minimumEffort) {
      providerOptions = { openai: { reasoningEffort: minimumEffort } };
      reasoningClampReason = "thinking_disabled_minimum";
    }
  }
  if (!anthropic) {
    // OpenAI service tier from the manifest: code generation runs on Fast
    // (owner decision 2026-12-10); plan mode keeps its own workload's tier.
    const serviceTier = workloadOpenAIServiceTierOption(
      usagePhase === "planner" ? "plan_mode_planner" : "own_engine_codegen",
    );
    if (serviceTier.serviceTier) {
      providerOptions = { ...providerOptions, openai: { ...providerOptions?.openai, ...serviceTier } };
    }
  }

  // Pre-LLM systemprompt assertion — catches JSON-double-encoded leakage,
  // missing separator, unbalanced fences, etc. before we burn tokens on
  // a poisoned prompt. Soft by default (warns); set
  // `SAJTMASKIN_STRICT_SYSTEM_PROMPT_ASSERT=1` to fail loud.
  logAndMaybeThrowOnSystemPromptAssert(assertSystemPromptShape(systemPrompt), {
    chatId: meta?.chatId,
    phase: "engine.generateCode",
  });

  // Public `maxSteps` is the tool budget. AI SDK 6 reads it from `stopWhen`.
  const stepBudget = maxSteps ?? 4;
  const parts = anthropic ? splitCacheableSystemPrompt(systemPrompt) : null;
  const system: string | SystemModelMessage[] = parts ? [
    { role: "system", content: parts.core, providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } } },
    { role: "system", content: parts.request },
  ] : systemPrompt;
  // Request-level `cache_control` (Anthropic automatic caching) caches the whole
  // request up to its last block, so the next step of the same tool loop reads
  // the dynamic context and history instead of paying full price again. Only
  // when the loop can take another step: a tool must execute and the budget
  // must allow it. A one-step call would pay the write premium for nothing.
  // Only on the shared codegen core, never for the planner: it answers in one
  // step and has no shared core, so the marker would write its whole input at
  // the premium without reading any of it back.
  const canTakeAnotherStep = stepBudget > 1 &&
    Object.values(tools ?? {}).some((tool) => typeof tool.execute === "function");
  if (parts && usagePhase !== "planner" && providerOptions?.anthropic && canTakeAnotherStep) {
    providerOptions = {
      ...providerOptions,
      anthropic: { ...providerOptions.anthropic, cacheControl: { type: "ephemeral" } },
    };
  }
  const result = streamText({
    model,
    system,
    messages: messages as ModelMessage[],
    maxOutputTokens: maxTokens ?? ENGINE_MAX_OUTPUT_TOKENS,
    abortSignal: resolvedAbortSignal,
    ...(tools ? { tools, stopWhen: stepCountIs(stepBudget) } : {}),
    ...(tools?.browseUiRecipes && {
      // A catalog can always offer another page. Reserve the last turn for the build.
      prepareStep: ({ stepNumber }: { stepNumber: number }) =>
        stepNumber >= stepBudget - 1 ? { toolChoice: "none" as const } : {},
    }),
    ...(providerOptions ? { providerOptions } : {}),
  });

  return createCodeGenSSEStream(result, {
    thinking: showReasoningSummary,
    meta,
    abortController: internalAbortController ?? undefined,
    onAccumulatedThinking,
    usagePhase,
    usageModelId: resolvedId,
    usageMeta: {
      requestedModelId: modelId ?? null,
      resolvedModelId: resolvedId,
      requestedReasoningEffort,
      effectiveReasoningEffort: readEffectiveReasoningEffort(providerOptions),
      reasoningClampReason,
    },
  });
}

export interface PipelineOptions {
  prompt: string;
  systemPrompt: string;
  model?: string;
  chatHistory?: GenerateOptions["chatHistory"];
  thinking?: boolean;
  /** Display the provider's reasoning summary in the chat stream. */
  showReasoningSummary?: boolean;
  reasoningEffort?: ReasoningEffort;
  reasoningMode?: ReasoningMode;
  maxTokens?: number;
  abortSignal?: AbortSignal;
  tools?: ToolSet;
  maxSteps?: number;
  referenceAttachments?: GenerateOptions["referenceAttachments"];
  meta?: StreamMeta;
  onAccumulatedThinking?: GenerateOptions["onAccumulatedThinking"];
  usagePhase?: GenerateOptions["usagePhase"];
}

export function createGenerationPipeline(options: PipelineOptions): ReadableStream<Uint8Array> {
  return generateCode(
    {
      prompt: options.prompt,
      systemPrompt: options.systemPrompt,
      model: options.model,
      chatHistory: options.chatHistory,
      thinking: options.thinking,
      showReasoningSummary: options.showReasoningSummary,
      reasoningEffort: options.reasoningEffort,
      reasoningMode: options.reasoningMode,
      maxTokens: options.maxTokens,
      abortSignal: options.abortSignal,
      tools: options.tools,
      maxSteps: options.maxSteps,
      referenceAttachments: options.referenceAttachments,
      onAccumulatedThinking: options.onAccumulatedThinking,
      usagePhase: options.usagePhase,
    },
    options.meta,
  );
}
