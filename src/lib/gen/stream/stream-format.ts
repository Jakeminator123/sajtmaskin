import { trackGenerationWork } from "./generation-work";
import {
  createBuilderStreamEvent,
  type BuilderStreamEvent,
  type BuilderStreamEventName,
} from "@/lib/gen/stream/builder-stream-contract";
import { formatSSEEvent } from "@/lib/streaming";
import { devLogAppend } from "@/lib/logging/dev-log";
import { recordLlmUsage } from "@/lib/observability/llm-usage";
import { debugLog, errorLog } from "@/lib/utils/debug";
import {
  classifyProviderError,
  isInfrastructureError,
  OUTPUT_TRUNCATED_CODE,
  OUTPUT_TRUNCATED_SV,
  STREAM_INCOMPLETE_CODE,
  STREAM_INCOMPLETE_SV,
} from "@/lib/providers/own-engine/provider-error-messages";

export interface StreamMeta {
  chatId?: string;
  versionId?: string;
  [key: string]: unknown;
}

/**
 * Build the `error` SSE payload for a failed provider call.
 *
 * The classifier owns the mapping (`provider-error-messages.ts`); this only
 * shapes the event. Emitting `code`/`permanent`/`providerFault` instead of a
 * bare message is what lets the outer engine stream tell an account problem
 * (revoked key, spent quota) apart from the model simply answering nothing —
 * a distinction the credit charge depends on.
 *
 * `infrastructureFault` marks our own network or database failing inside the
 * model call (undici's `fetch failed` on every attempt, a socket dropped in
 * the middle of the stream). It is not a provider fault: a turn that saves no
 * version is charged as before. The engine stream reads it to keep the turn
 * out of the campaign guard (granskningsfynd P1 på #2120), and a version
 * recovered after it is not charged and takes no free slot
 * (`interruptedByOurFault`, ägarbeslut 2026-12-12).
 */
function providerErrorPayload(
  err: unknown,
  fallback = "Stream error",
): { message: string } & Record<string, unknown> {
  errorLog("engine", "Provider stream failed", err);
  const classified = classifyProviderError(err, fallback);
  return {
    message: classified.userMessage,
    ...(classified.code ? { code: classified.code } : {}),
    ...(classified.permanent ? { permanent: true } : {}),
    ...(classified.providerFault ? { providerFault: true } : {}),
    ...(!classified.providerFault && isInfrastructureError(err) ? { infrastructureFault: true } : {}),
  };
}

type StreamUsageLike = {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
};

/**
 * Structural type covering the subset of a `streamText()` result
 * that the SSE formatter needs.  Using structural typing avoids
 * coupling to the exact generic signature of `StreamTextResult<TOOLS>`.
 *
 * `usage` is the last step. `totalUsage`, when the SDK provides it, is the
 * aggregate across every step for the done event. Billing uses each
 * finish-step's usage because long-context pricing applies per request.
 */
interface StreamTextLike {
  fullStream: AsyncIterable<{
    type: string;
    text?: string;
    textDelta?: string;
    reasoning?: string;
    reasoningDelta?: string;
    error?: unknown;
    toolName?: string;
    toolCallId?: string;
    id?: string;
    delta?: string;
    args?: Record<string, unknown>;
    input?: unknown;
    inputText?: string;
    inputTextDelta?: string;
    finishReason?: string | null;
    usage?: StreamUsageLike;
    response?: { modelId?: string };
    /** finish-step: carries `openai.serviceTier`, the tier the call was served on. */
    providerMetadata?: unknown;
  }>;
  usage: PromiseLike<StreamUsageLike>;
  totalUsage?: PromiseLike<StreamUsageLike>;
  providerMetadata?: PromiseLike<unknown>;
}

function aggregateUsage(result: StreamTextLike): PromiseLike<StreamUsageLike> {
  return result.totalUsage != null ? result.totalUsage : result.usage;
}

/**
 * A step whose stream stopped before the provider's final event. The AI SDK's
 * OpenAI Responses stream starts each call with the reason `other` and no
 * token counts, and replaces both only when `response.completed` or
 * `response.incomplete` arrives (`@ai-sdk/openai` 3.0.147). A model that ends
 * its own answer, even an empty one, reports `stop` (or `tool-calls`) with
 * its counts; a provider error reports `error`.
 */
function stepEndedWithoutFinalEvent(part: {
  finishReason?: string | null;
  usage?: StreamUsageLike;
}): boolean {
  return (
    part.finishReason === "other" &&
    typeof part.usage?.inputTokens !== "number" &&
    typeof part.usage?.outputTokens !== "number"
  );
}

function resolveStreamText(part: { text?: string; textDelta?: string }): string | undefined {
  return part.textDelta ?? part.text;
}

function resolveReasoningText(part: {
  reasoning?: string;
  reasoningDelta?: string;
  text?: string;
  textDelta?: string;
}): string | undefined {
  return part.reasoningDelta ?? part.reasoning ?? part.textDelta ?? part.text;
}

const LEAKED_THINKING_OPEN_TAG = "<thinking>";
const LEAKED_THINKING_CLOSE_TAG = "</thinking>";
const FIRST_CONTENT_TOKEN_SLOW_MS = 120_000;

function isPotentialLeadingThinkingPrefix(value: string): boolean {
  const afterLeadingWhitespace = value.replace(/^\s+/, "");
  if (!afterLeadingWhitespace) return true;
  return LEAKED_THINKING_OPEN_TAG.startsWith(afterLeadingWhitespace.toLowerCase());
}

function createLeadingThinkingLeakFilter(enabled: boolean): (chunk?: string) => string {
  if (!enabled) {
    return (chunk?: string) => chunk ?? "";
  }

  let prefixBuffer = "";
  let suppressedBuffer = "";
  let suppressing = false;
  let filterDone = false;

  const consumeWhileSuppressing = (chunk: string): string => {
    suppressedBuffer += chunk;
    const closeIndex = suppressedBuffer.toLowerCase().indexOf(LEAKED_THINKING_CLOSE_TAG);
    if (closeIndex === -1) return "";
    const trailing = suppressedBuffer.slice(closeIndex + LEAKED_THINKING_CLOSE_TAG.length);
    suppressedBuffer = "";
    suppressing = false;
    filterDone = true;
    return trailing;
  };

  return (chunk?: string): string => {
    if (!chunk) return "";
    if (filterDone) return chunk;

    if (suppressing) {
      return consumeWhileSuppressing(chunk);
    }

    prefixBuffer += chunk;
    const openingMatch = /^\s*<thinking>/i.exec(prefixBuffer);
    if (openingMatch) {
      suppressing = true;
      const afterOpeningTag = prefixBuffer.slice(openingMatch[0].length);
      prefixBuffer = "";
      return afterOpeningTag ? consumeWhileSuppressing(afterOpeningTag) : "";
    }

    if (isPotentialLeadingThinkingPrefix(prefixBuffer)) {
      return "";
    }

    filterDone = true;
    const passthrough = prefixBuffer;
    prefixBuffer = "";
    return passthrough;
  };
}

function parseToolArgs(candidate: unknown): Record<string, unknown> | null {
  if (!candidate) return null;
  if (typeof candidate === "object" && !Array.isArray(candidate)) {
    return candidate as Record<string, unknown>;
  }
  if (typeof candidate !== "string") return null;

  const trimmed = candidate.trim();
  if (!trimmed) return null;

  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function resolveToolInputDelta(part: {
  delta?: string;
  inputTextDelta?: string;
  textDelta?: string;
  text?: string;
}): string {
  return part.delta ?? part.inputTextDelta ?? part.textDelta ?? part.text ?? "";
}

function resolveDirectProviderFromMeta(meta?: StreamMeta): "openai" | "anthropic" | null {
  const modelId = typeof meta?.modelId === "string" ? meta.modelId.trim().toLowerCase() : "";
  if (!modelId) return null;
  return modelId.startsWith("claude-") ? "anthropic" : "openai";
}

/**
 * Wall-clock split of one codegen stream. The three phases are contiguous
 * and sum to `durationMs`:
 *
 * - `waitMs`: stream start → first observed token (reasoning if any, else
 *   content). This is the gap the old calculator dropped, which is why
 *   Slutsteg could show `reasoning 0.3s, output 0.4s` of a 337 s stream.
 * - `reasoningMs`: first reasoning token → first content token. `0` when
 *   the stream emitted no reasoning events (thinking off / no tokens).
 * - `outputMs`: first content token → stream end. `0` when no content
 *   arrived.
 *
 * Timestamps are `Date.now()` when this wrapper *observes* the first event
 * of each kind. If the provider buffers and yields in a burst, `waitMs`
 * absorbs the buffer; reasoning/output then only cover the burst. That is
 * still honest — we do not invent a duration we did not observe.
 *
 * Not the same clock as `generation_telemetry.durationMs`.
 */
export type StreamPhaseTiming = {
  waitMs: number;
  reasoningMs: number;
  outputMs: number;
  durationMs: number;
};

export function computeStreamPhaseTiming(input: {
  streamStartedAt: number;
  firstReasoningTokenAt: number | null;
  firstContentTokenAt: number | null;
  streamEndedAt: number;
}): StreamPhaseTiming {
  const durationMs = Math.max(0, input.streamEndedAt - input.streamStartedAt);
  const reasoningAt = input.firstReasoningTokenAt;
  const contentAt = input.firstContentTokenAt;

  if (reasoningAt === null && contentAt === null) {
    return { waitMs: durationMs, reasoningMs: 0, outputMs: 0, durationMs };
  }

  const firstTokenAt = Math.min(
    reasoningAt ?? Number.POSITIVE_INFINITY,
    contentAt ?? Number.POSITIVE_INFINITY,
  );
  const waitMs = Math.max(0, firstTokenAt - input.streamStartedAt);

  if (reasoningAt !== null && contentAt !== null) {
    if (reasoningAt <= contentAt) {
      return {
        waitMs,
        reasoningMs: Math.max(0, contentAt - reasoningAt),
        outputMs: Math.max(0, input.streamEndedAt - contentAt),
        durationMs,
      };
    }
    // Content arrived first. Later reasoning is not a separate observed
    // phase; it sits inside output so the three numbers stay contiguous.
    return {
      waitMs,
      reasoningMs: 0,
      outputMs: Math.max(0, input.streamEndedAt - contentAt),
      durationMs,
    };
  }

  if (reasoningAt !== null) {
    return {
      waitMs,
      reasoningMs: Math.max(0, input.streamEndedAt - reasoningAt),
      outputMs: 0,
      durationMs,
    };
  }

  return {
    waitMs,
    reasoningMs: 0,
    outputMs: Math.max(0, input.streamEndedAt - (contentAt ?? input.streamEndedAt)),
    durationMs,
  };
}

/**
 * Converts an AI SDK `streamText()` result into an SSE-formatted ReadableStream.
 *
 * Events emitted:
 *  `meta`     — { chatId, versionId }   (if meta is provided)
 *  `thinking` — { text }                reasoning deltas (if thinking=true)
 *  `content`  — { text }                code/text deltas
 *  `done`     — { promptTokens, completionTokens }
 *  `error`    — { message }             on failures
 */
export interface CreateCodeGenSSEStreamOptions {
  thinking?: boolean;
  meta?: StreamMeta;
  abortController?: AbortController;
  /**
   * Fas för llm_usage-raden. Plan-läget återanvänder codegen-strömmen men är
   * `planner` i ledgern — utan denna bokförs planeringskörningar som codegen
   * och fasrollups ljuger om var tokens faktiskt gick.
   */
  usagePhase?: "codegen" | "planner";
  /**
   * Modell-id för usage-raden när `meta.modelId` saknas (t.ex. plan-läget,
   * som inte skickar meta för att inte emitta ett extra `meta`-SSE-event).
   */
  usageModelId?: string;
  /**
   * Snapshot taken from the engine call that produced this stream.
   * Recorded on the single llm_usage row; absent for legacy callers.
   */
  usageMeta?: {
    requestedModelId: string | null;
    resolvedModelId: string;
    requestedReasoningEffort: string | null;
    effectiveReasoningEffort: string | null;
    reasoningClampReason:
      | "thinking_disabled_minimum"
      | "model_capability_clamp"
      | "provider_effort_mapping"
      | "default_effort"
      | null;
  } | null;
  /**
   * Invoked when the stream finishes (success, abort, or error) with
   * the concatenated reasoning/`thinking-delta` text observed during the
   * run, or `null` when the summary is hidden or absent. Callers use this
   * to persist the displayed summary alongside the final assistant
   * message (see `finalizeAndSaveVersion`).
   */
  onAccumulatedThinking?: (thinkingText: string | null) => void;
}

export function createCodeGenSSEStream(
  result: StreamTextLike,
  options: CreateCodeGenSSEStreamOptions = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const { thinking = false, meta, onAccumulatedThinking, usagePhase, usageModelId, usageMeta } =
    options;
  const stripLeadingThinkingLeak = createLeadingThinkingLeakFilter(!thinking);

  return new ReadableStream({
    async start(controller) {
      return trackGenerationWork(async () => {
      const streamStartedAt = Date.now();
      const completedSteps: Array<{
        usage: StreamUsageLike;
        providerMetadata?: unknown;
        model?: string;
        durationMs: number | null;
        errorCode: string | null;
      }> = [];
      let stepStartedAt: number | null = null;
      /**
       * Per-anrops-förbrukning för codegen. `done`-eventet driver fortfarande
       * engine_generation_logs/generation_telemetry — det här är den finkorniga
       * raden som gör codegen jämförbar med brief/verifier/fixer.
       *
       * Anropas på ALLA utgångar (klart, trunkerat, providerabort, fel), för
       * tokens förbrukas även när strömmen inte gav något användbart svar.
       */
      let codegenUsageRecorded = false;
      const recordCodegenUsage = async (
        errorCode: string | null,
        knownUsage?: unknown,
        durationMs?: number,
      ): Promise<void> => {
        // Ett API-anrop = EN rad. Providerabort loggar tidigt men avbryter inte
        // strömmen, så done-vägen skulle annars skriva samma usage igen och
        // dubbla tokensumman för just avbrutna körningar.
        if (codegenUsageRecorded) return;
        codegenUsageRecorded = true;
        const defaultModel = usageModelId ?? (typeof meta?.modelId === "string" ? meta.modelId : null);
        const common = {
          phase: usagePhase ?? "codegen",
          modelTier: typeof meta?.modelTier === "string" ? meta.modelTier : null,
          chatId: typeof meta?.chatId === "string" ? meta.chatId : null,
          versionId: typeof meta?.versionId === "string" ? meta.versionId : null,
          ...(usageMeta ? { meta: usageMeta } : {}),
        } as const;
        if (completedSteps.length) {
          for (const step of completedSteps) {
            recordLlmUsage({
              ...common,
              usage: step.usage,
              providerMetadata: step.providerMetadata,
              model: step.model || defaultModel,
              durationMs: step.durationMs,
              errorCode: step.errorCode,
              ok: step.errorCode === null,
            });
          }
          if (errorCode && (stepStartedAt !== null || !completedSteps.at(-1)?.errorCode)) {
            // A subsequent request may fail before the SDK emits start-step.
            recordLlmUsage({
              ...common,
              usage: null,
              model: defaultModel,
              durationMs: stepStartedAt === null ? null : Date.now() - stepStartedAt,
              errorCode,
              ok: false,
            });
          }
          return;
        }
        const usage = knownUsage === undefined
          ? await Promise.resolve(aggregateUsage(result)).catch(() => null)
          : knownUsage;
        // The served tier when no step reported it. Resolves together with the
        // usage: either awaited just above, or by the done path before it
        // passes knownUsage. The AI SDK getter returns a new promise on every
        // read, and it rejects when the stream was aborted: read it once and
        // catch that same promise, or the rejection goes unhandled.
        const pendingProviderMetadata = result.providerMetadata;
        const providerMetadata = pendingProviderMetadata != null
          ? await Promise.resolve(pendingProviderMetadata).catch(() => null)
          : undefined;
        recordLlmUsage({
          ...common,
          usage,
          providerMetadata,
          model: defaultModel,
          durationMs: durationMs ?? Date.now() - streamStartedAt,
          errorCode,
          ok: errorCode === null,
        });
      };
      const eventCounts = new Map<string, number>();
      const toolCallCounts = new Map<string, number>();
      const toolInputFallbackCounters = new Map<string, number>();
      const activeToolFallbackKeys = new Map<string, string>();
      const pendingToolInputs = new Map<
        string,
        { toolName?: string; toolCallId?: string; inputText: string }
      >();
      let firstReasoningTokenAt: number | null = null;
      let firstContentTokenAt: number | null = null;
      let emittedGenerationStart = false;
      let emittedReasoningWait = false;
      let emittedOutputWait = false;
      let emittedFirstTokenSlow = false;
      let sawContentEvent = false;
      let abortedByProvider = false;
      let truncatedByLength = false;
      let finishedCleanly = false;
      /**
       * Codegen only. Plan mode reads any `error` event as a reason not to
       * charge (`plan-mode-stream.ts`), so a new event there would change the
       * customer's charge.
       */
      const recognizeIncompleteStep = (usagePhase ?? "codegen") === "codegen";
      /** Text or a tool call since the previous finish-step. */
      let stepOutputSeen = false;
      /**
       * The last step stopped before the provider's final event and gave
       * neither text nor a tool call (`stepEndedWithoutFinalEvent`). A step
       * that ends on a tool call stays as before: a question to the customer
       * ends the stream there by design.
       */
      let lastStepIncomplete = false;
      /**
       * Sant så snart strömmen sagt VARFÖR den föll. Klienten behåller bara
       * det sista error-eventet, så en generisk rad efteråt raderar diagnosen.
       */
      let providerErrorEmitted = false;
      let accumulatedThinking = "";
      let reasoningHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
      const reportAccumulatedThinking = () => {
        if (typeof onAccumulatedThinking !== "function") return;
        try {
          onAccumulatedThinking(accumulatedThinking.length > 0 ? accumulatedThinking : null);
        } catch (callbackErr) {
          debugLog("engine", "onAccumulatedThinking callback threw", {
            error: callbackErr instanceof Error ? callbackErr.message : String(callbackErr),
          });
        }
      };
      const enqueue = <TEvent extends BuilderStreamEventName>(
        streamEvent: BuilderStreamEvent<TEvent>,
      ) => {
        controller.enqueue(encoder.encode(formatSSEEvent(streamEvent.event, streamEvent.data)));
      };
      const ensureGenerationStarted = () => {
        if (emittedGenerationStart) return;
        emittedGenerationStart = true;
        enqueue(
          createBuilderStreamEvent("progress", {
            step: "generation",
            phase: "start",
          }),
        );
      };
      const getToolInputKey = (part: {
        type?: string;
        toolCallId?: string;
        id?: string;
        toolName?: string;
      }): string | null => {
        if (part.toolCallId ?? part.id) return part.toolCallId ?? part.id ?? null;
        if (!part.toolName) return null;

        const isStartEvent =
          part.type === "tool-input-start" || part.type === "tool_call_streaming_start";

        if (!isStartEvent) {
          const activeKey = activeToolFallbackKeys.get(part.toolName);
          if (activeKey) return activeKey;
        }

        const nextIndex = (toolInputFallbackCounters.get(part.toolName) ?? 0) + 1;
        toolInputFallbackCounters.set(part.toolName, nextIndex);
        const fallbackKey = `tool:${part.toolName}:${nextIndex}`;
        activeToolFallbackKeys.set(part.toolName, fallbackKey);
        return fallbackKey;
      };
      const rememberToolInput = (
        part: {
          type?: string;
          toolName?: string;
          toolCallId?: string;
          id?: string;
          delta?: string;
          inputText?: string;
          inputTextDelta?: string;
          text?: string;
          textDelta?: string;
        },
        mode: "reset" | "append",
      ) => {
        const key = getToolInputKey(part);
        if (!key) return;
        const previous = pendingToolInputs.get(key);
        const delta = mode === "append" ? resolveToolInputDelta(part) : "";
        const initialText =
          mode === "reset" ? (part.inputText ?? part.text ?? "") : (previous?.inputText ?? "");
        pendingToolInputs.set(key, {
          toolName: part.toolName ?? previous?.toolName,
          toolCallId: part.toolCallId ?? part.id ?? previous?.toolCallId,
          inputText: `${initialText}${delta}`,
        });
      };
      const emitToolCall = (part: {
        type?: string;
        toolName?: string;
        toolCallId?: string;
        id?: string;
        args?: Record<string, unknown>;
        input?: unknown;
      }): boolean => {
        const key = getToolInputKey(part);
        const buffered = key ? pendingToolInputs.get(key) : undefined;
        const args =
          parseToolArgs(part.args) ??
          parseToolArgs(part.input) ??
          parseToolArgs(buffered?.inputText) ??
          {};
        const toolName = part.toolName ?? buffered?.toolName;
        const toolCallId =
          part.toolCallId ??
          buffered?.toolCallId ??
          (key && key.startsWith("tool:") ? key : undefined);
        if (!toolName) return false;
        toolCallCounts.set(toolName, (toolCallCounts.get(toolName) ?? 0) + 1);
        enqueue(
          createBuilderStreamEvent("tool-call", {
            toolName,
            toolCallId,
            args,
          }),
        );
        if (key) pendingToolInputs.delete(key);
        if (key && activeToolFallbackKeys.get(toolName) === key) {
          activeToolFallbackKeys.delete(toolName);
        }
        return true;
      };

      const summarizeStream = (phase: "done" | "error", usage?: StreamUsageLike) => {
        const streamEndedAt = Date.now();
        const streamTiming = computeStreamPhaseTiming({
          streamStartedAt,
          firstReasoningTokenAt,
          firstContentTokenAt,
          streamEndedAt,
        });
        const usageAvailable =
          typeof usage?.inputTokens === "number" || typeof usage?.outputTokens === "number";
        debugLog("engine", "Own-engine stream summary (AI SDK wrapper, direct provider)", {
          provider: resolveDirectProviderFromMeta(meta),
          transport: "direct_provider_api",
          sdk: "ai",
          model: typeof meta?.modelId === "string" ? meta.modelId : null,
          phase,
          chatId: meta?.chatId ?? null,
          versionId: meta?.versionId ?? null,
          eventCounts: Object.fromEntries(eventCounts),
          toolCalls: Object.fromEntries(toolCallCounts),
          tokenUsage: {
            available: usageAvailable,
            inputTokens: usage?.inputTokens ?? null,
            outputTokens: usage?.outputTokens ?? null,
            unavailableReason:
              usageAvailable || phase !== "error"
                ? null
                : "stream_aborted_or_provider_error_before_usage_report",
          },
        });
        debugLog("engine", "LLM stream phases", {
          phase,
          streamStartedAt,
          firstReasoningTokenAt,
          firstContentTokenAt,
          streamEndedAt,
          durationMs: streamTiming.durationMs,
          waitMs: streamTiming.waitMs,
          reasoningMs: streamTiming.reasoningMs,
          outputMs: streamTiming.outputMs,
          chatId: meta?.chatId ?? null,
          versionId: meta?.versionId ?? null,
        });
        return streamTiming;
      };

      try {
        if (meta) {
          enqueue(createBuilderStreamEvent("meta", meta));
        }

        for await (const part of result.fullStream) {
          eventCounts.set(part.type, (eventCounts.get(part.type) ?? 0) + 1);

          switch (part.type) {
            case "start":
            case "start-step":
            case "finish-step":
            case "finish": {
              ensureGenerationStarted();
              if (part.type === "start-step") {
                stepStartedAt = Date.now();
                stepOutputSeen = false;
              }
              if (part.type === "finish-step") {
                lastStepIncomplete =
                  recognizeIncompleteStep && !stepOutputSeen && stepEndedWithoutFinalEvent(part);
                stepOutputSeen = false;
                if (part.usage) {
                  completedSteps.push({
                    usage: part.usage,
                    ...(part.providerMetadata !== undefined
                      ? { providerMetadata: part.providerMetadata }
                      : {}),
                    model: part.response?.modelId,
                    durationMs: stepStartedAt === null ? null : Date.now() - stepStartedAt,
                    // A failed row keeps the call in llm_usage without token
                    // counts; an ok row without counts is dropped.
                    errorCode: part.finishReason === "length" ? "output_truncated"
                      : part.finishReason === "error" ? "provider_stream_error"
                        : lastStepIncomplete ? STREAM_INCOMPLETE_CODE : null,
                  });
                }
                stepStartedAt = null;
              }
              if (part.finishReason === "length") {
                truncatedByLength = true;
              }
              if (part.type === "finish") {
                finishedCleanly =
                  part.finishReason === "stop" || part.finishReason === "tool-calls";
              }
              break;
            }

            case "reasoning-start": {
              ensureGenerationStarted();
              if (firstReasoningTokenAt === null) {
                firstReasoningTokenAt = Date.now();
              }
              if (thinking && !emittedReasoningWait) {
                emittedReasoningWait = true;
                enqueue(
                  createBuilderStreamEvent("progress", {
                    step: "generation",
                    phase: "reasoning",
                  }),
                );
                if (reasoningHeartbeatTimer === null) {
                  reasoningHeartbeatTimer = setInterval(() => {
                    const elapsed = Math.round((Date.now() - (firstReasoningTokenAt ?? streamStartedAt)) / 1000);
                    debugLog("engine", `thinking... ${elapsed}s`);
                    const elapsedMs = Date.now() - (firstReasoningTokenAt ?? streamStartedAt);
                    if (!emittedFirstTokenSlow && firstContentTokenAt === null && elapsedMs >= FIRST_CONTENT_TOKEN_SLOW_MS) {
                      emittedFirstTokenSlow = true;
                      devLogAppend("in-progress", {
                        type: "engine.first_token_slow",
                        chatId: typeof meta?.chatId === "string" ? meta.chatId : null,
                        versionId: typeof meta?.versionId === "string" ? meta.versionId : null,
                        elapsedMs,
                        thresholdMs: FIRST_CONTENT_TOKEN_SLOW_MS,
                        model: typeof meta?.modelId === "string" ? meta.modelId : null,
                      });
                      enqueue(
                        createBuilderStreamEvent("progress", {
                          step: "generation",
                          phase: "reasoning-slow",
                          elapsedMs,
                          thresholdMs: FIRST_CONTENT_TOKEN_SLOW_MS,
                        }),
                      );
                    }
                  }, 15_000);
                }
              }
              break;
            }

            case "reasoning":
            case "reasoning-delta": {
              ensureGenerationStarted();
              const reasoningText = resolveReasoningText(part);
              if (reasoningText && firstReasoningTokenAt === null) {
                firstReasoningTokenAt = Date.now();
              }
              if (thinking && reasoningText) {
                accumulatedThinking += reasoningText;
                enqueue(createBuilderStreamEvent("thinking", { text: reasoningText }));
              }
              break;
            }

            case "reasoning-end": {
              ensureGenerationStarted();
              if (reasoningHeartbeatTimer !== null) {
                clearInterval(reasoningHeartbeatTimer);
                reasoningHeartbeatTimer = null;
              }
              break;
            }

            case "text-start": {
              ensureGenerationStarted();
              if (reasoningHeartbeatTimer !== null) {
                clearInterval(reasoningHeartbeatTimer);
                reasoningHeartbeatTimer = null;
              }
              if (firstContentTokenAt === null) {
                firstContentTokenAt = Date.now();
                if (firstReasoningTokenAt !== null) {
                  const reasoningSec = Math.round((firstContentTokenAt - firstReasoningTokenAt) / 1000);
                  debugLog("engine", `reasoning done (${reasoningSec}s), streaming output...`);
                }
              }
              if (!emittedOutputWait) {
                emittedOutputWait = true;
                enqueue(
                  createBuilderStreamEvent("progress", {
                    step: "generation",
                    phase: "awaiting-output",
                  }),
                );
              }
              break;
            }

            case "text":
            case "text-delta":
            case "output-text":
            case "output-text-delta": {
              ensureGenerationStarted();
              const contentText = stripLeadingThinkingLeak(resolveStreamText(part));
              if (contentText) {
                if (firstContentTokenAt === null) {
                  firstContentTokenAt = Date.now();
                }
                sawContentEvent = true;
                stepOutputSeen = true;
                enqueue(createBuilderStreamEvent("content", { text: contentText }));
              }
              break;
            }

            case "text-end": {
              ensureGenerationStarted();
              break;
            }

            case "tool-input-start":
            case "tool_call_streaming_start": {
              ensureGenerationStarted();
              stepOutputSeen = true;
              rememberToolInput(part, "reset");
              break;
            }

            case "tool-input-delta":
            case "tool_call_delta": {
              ensureGenerationStarted();
              rememberToolInput(part, "append");
              break;
            }

            case "tool-input-end":
            case "tool-input-available": {
              ensureGenerationStarted();
              rememberToolInput(part, "append");
              break;
            }

            case "tool-call": {
              ensureGenerationStarted();
              stepOutputSeen = true;
              emitToolCall(part);
              break;
            }

            case "error": {
              ensureGenerationStarted();
              // Forward the provider's own verdict (code/status/fault), not
              // just a message string. Downstream reads `providerFault` to
              // decide whether the run may spend the user's credits, and the
              // mapped message keeps raw key material out of the chat.
              providerErrorEmitted = true;
              enqueue(createBuilderStreamEvent("error", providerErrorPayload(part.error)));
              break;
            }

            case "abort": {
              // AI SDK 5+ emits an explicit `abort` part when the provider
              // (or an upstream proxy) aborts the stream mid-flight. Without
              // this branch the loop would simply exit silently after the
              // last delta, leaving the UI to assume "done" and the user
              // staring at a half-rendered response. Mark it so the
              // post-loop block can surface a user-visible error instead.
              ensureGenerationStarted();
              abortedByProvider = true;
              break;
            }
          }
        }

        for (const [key, pending] of pendingToolInputs) {
          emitToolCall({ ...pending, toolCallId: pending.toolCallId ?? key });
        }

        if (truncatedByLength) {
          eventCounts.set("finish_reason_length", 1);
          summarizeStream("error");
          // Ett trunkerat svar har förbrukat tokens precis som ett komplett.
          // Utan den här raden blir fas-summan systematiskt för låg för just de
          // körningar som kostade mest.
          await recordCodegenUsage("output_truncated");
          devLogAppend("in-progress", {
            type: "site.aborted",
            chatId: typeof meta?.chatId === "string" ? meta.chatId : null,
            versionId: typeof meta?.versionId === "string" ? meta.versionId : null,
            reason: "stream_error",
            providerFinishReason: "length",
            message:
              "Model stream ended with finishReason=length before a complete response was available.",
          });
          enqueue(
            createBuilderStreamEvent("progress", {
              step: "generation",
              phase: "truncated-output",
              finishReason: "length",
            }),
          );
          enqueue(
            createBuilderStreamEvent("error", {
              code: OUTPUT_TRUNCATED_CODE,
              finishReason: "length",
              message: OUTPUT_TRUNCATED_SV,
            }),
          );
          reportAccumulatedThinking();
          return;
        }

        // The provider stopped mid-answer without saying so: no final event,
        // no error part, no code in the last step. A clean empty answer has
        // the final event and keeps the branches below.
        const streamIncomplete = lastStepIncomplete && !providerErrorEmitted;

        if (abortedByProvider) {
          await recordCodegenUsage("provider_aborted");
          eventCounts.set(
            "aborted_by_provider",
            (eventCounts.get("aborted_by_provider") ?? 0) + 1,
          );
          // P0 stream-abort recovery (2026-04-26). Emit a strict-schema
          // `site.aborted` so generation-log-writer.resolveStatus can flip
          // the run to status=aborted and the backoffice/UI surfaces the
          // run as transport-aborted (not "in_progress" forever, not
          // "failed" — failed is reserved for verifier rejects of a real
          // content payload). Reason distinguishes between "we got nothing"
          // and "we got a partial payload then got cut". Target is
          // "in-progress" so it lands in the active run's timeline.ndjson
          // (alongside the stream.summary that follows).
          devLogAppend("in-progress", {
            type: "site.aborted",
            chatId: typeof meta?.chatId === "string" ? meta.chatId : null,
            versionId: typeof meta?.versionId === "string" ? meta.versionId : null,
            reason: sawContentEvent
              ? "provider_aborted_after_content"
              : "provider_aborted_no_content",
          });
          enqueue(
            createBuilderStreamEvent("progress", {
              step: "generation",
              phase: "empty-output",
            }),
          );
          if (!providerErrorEmitted) {
            enqueue(
              createBuilderStreamEvent("error", {
                message: sawContentEvent
                  ? "Modellens svar avbröts innan en färdig version kunde sparas. Försök igen med samma beställning."
                  : "Modellens svar avbröts innan någon kod kom fram. Försök igen med samma beställning.",
              }),
            );
          }
        } else if (streamIncomplete) {
          // Also after tool calls in earlier steps: that path used to end
          // without any error, so the chat had nothing true to say. The
          // catalog row owns the fault verdict (ägarbeslut 2026-12-12: a
          // provider fault), so the payload carries `providerFault` like
          // `providerErrorPayload`, and `done` still follows.
          eventCounts.set("stream_incomplete", 1);
          enqueue(
            createBuilderStreamEvent("progress", {
              step: "generation",
              phase: "empty-output",
            }),
          );
          enqueue(
            createBuilderStreamEvent("error", {
              code: STREAM_INCOMPLETE_CODE,
              message: STREAM_INCOMPLETE_SV,
              ...(classifyProviderError({ code: STREAM_INCOMPLETE_CODE }).providerFault
                ? { providerFault: true }
                : {}),
            }),
          );
        } else if (!sawContentEvent && toolCallCounts.size === 0) {
          enqueue(
            createBuilderStreamEvent("progress", {
              step: "generation",
              phase: "empty-output",
            }),
          );
          // Bara när vi inte redan vet VARFÖR strömmen var tom. Klienten
          // behåller det sista error-eventet och kastar det på ett
          // versionslöst `done` (`stream-handlers.ts`), så en generisk rad
          // efter en diagnos skriver över diagnosen — och användaren blir av
          // med beskedet att API-nyckeln var ogiltig. (Codex P1 på #641.)
          if (!providerErrorEmitted) {
            enqueue(
              createBuilderStreamEvent("error", {
                message:
                  "Model produced no text events (silent output). No code was emitted for this run.",
                // The model's own outcome, not a failed call: the engine stream
                // counts the ending toward the account's cap (fynd 2, #2237).
                silentModel: true,
              }),
            );
          }
        }

        if (sawContentEvent && (abortedByProvider || (providerErrorEmitted && !finishedCleanly))) {
          // No `done`, like the truncation path: the caller's no-done fallback
          // stores partial output as failed verification instead of a normal
          // version. A provider error followed by a clean finish still ends
          // as designed and keeps `done`. Without content there is nothing to
          // recover, and `done` must still reach the caller's empty-generation
          // handling, which persists the F3 continuation marker.
          await recordCodegenUsage("provider_stream_error");
          summarizeStream("error");
          reportAccumulatedThinking();
          return;
        }

        const usage = await aggregateUsage(result);
        const streamTiming = summarizeStream("done", usage);
        await recordCodegenUsage(
          streamIncomplete ? STREAM_INCOMPLETE_CODE
            : providerErrorEmitted && !finishedCleanly ? "provider_stream_error" : null,
          usage,
          streamTiming.durationMs,
        );
        devLogAppend("in-progress", {
          type: "stream.summary",
          chatId: meta?.chatId ?? null,
          model: typeof meta?.modelId === "string" ? meta.modelId : null,
          waitMs: streamTiming.waitMs,
          reasoningMs: streamTiming.reasoningMs,
          outputMs: streamTiming.outputMs,
          durationMs: streamTiming.durationMs,
          inputTokens: usage?.inputTokens ?? null,
          outputTokens: usage?.outputTokens ?? null,
        });
        enqueue(
          createBuilderStreamEvent("progress", {
            step: "generation",
            phase: "done",
            durationMs: streamTiming.durationMs,
            waitMs: streamTiming.waitMs,
            reasoningMs: streamTiming.reasoningMs,
            outputMs: streamTiming.outputMs,
          }),
        );
        // IMPORTANT: report accumulated thinking BEFORE the `done` event so
        // downstream consumers (generation-stream → finalizeAndSaveVersion)
        // see the populated ref by the time they handle `done` and persist
        // the assistant message. The `finally` block also calls this as a
        // safety net for error/abort paths.
        reportAccumulatedThinking();
        enqueue(
          createBuilderStreamEvent("done", {
            promptTokens: usage?.inputTokens ?? 0,
            completionTokens: usage?.outputTokens ?? 0,
          }),
        );
      } catch (err) {
        if (reasoningHeartbeatTimer !== null) {
          clearInterval(reasoningHeartbeatTimer);
          reasoningHeartbeatTimer = null;
        }
        summarizeStream("error");
        await recordCodegenUsage(
          err instanceof Error && err.name ? err.name : "stream_error",
        );
        // P0 stream-abort recovery (2026-04-26). Same emit as the explicit
        // `abort` part above, but for the generic catch path (provider
        // returned an error, network blip, AI SDK threw mid-iteration). We
        // still want resolveStatus to flip to aborted instead of leaving
        // the run as in_progress until staleness-detection rescues it.
        devLogAppend("in-progress", {
          type: "site.aborted",
          chatId: typeof meta?.chatId === "string" ? meta.chatId : null,
          versionId: typeof meta?.versionId === "string" ? meta.versionId : null,
          reason: "stream_error",
        });
        try {
          enqueue(createBuilderStreamEvent("error", providerErrorPayload(err, "Generation failed")));
        } catch {
          // controller may already be closed
        }
      } finally {
        if (reasoningHeartbeatTimer !== null) {
          clearInterval(reasoningHeartbeatTimer);
          reasoningHeartbeatTimer = null;
        }
        reportAccumulatedThinking();
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
      });
    },
    cancel() {
      options.abortController?.abort();
    },
  });
}
