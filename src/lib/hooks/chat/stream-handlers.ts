import { consumeSseResponse } from "@/lib/builder/sse";
import type { StreamQualitySignal } from "./types";
import {
  finalizeStreamStats,
  initStreamStats,
} from "./helpers";
import { StreamEndedEarlyError } from "./helpers-errors";
import {
  handleContentEvent,
  handleIntegrationEvent,
  handlePartsEvent,
  handleProgressEvent,
  handleThinkingEvent,
  handleToolCallEvent,
  handleTurnSummaryEvent,
} from "./stream-handlers-content";
import { handleDoneEvent } from "./stream-handlers-done";
import {
  handleBuildErrorEvent,
  handleChatIdEvent,
  handleErrorEvent,
  handleMetaEvent,
  handlePreviewReadyEvent,
  handleProjectIdEvent,
  handleVersionRepairAvailableEvent,
} from "./stream-handlers-lifecycle";
import { createPreviewUrlDeliverer } from "./stream-handlers-preview-delivery";
import { appendProgressPart } from "./stream-handlers-progress";
import { createStreamingTextBatcher } from "./stream-handlers-text-batch";
import type {
  StreamContext,
  StreamHandlerResult,
  StreamRunState,
} from "./stream-handlers-types";

export type { StreamContext } from "./stream-handlers-types";
export { resolveProgressPartState } from "./stream-handlers-progress";

export async function handleSseStream(
  response: Response,
  ctx: StreamContext,
  signal: AbortSignal,
): Promise<StreamHandlerResult> {
  const state: StreamRunState = {
    chatIdFromStream: null,
    versionIdFromStream: null,
    recoveredArtifactSignal: false,
    linkedProjectIdFromStream: null,
    accumulatedThinking: "",
    accumulatedContent: "",
    didReceiveDone: false,
    generationProgressStarted: false,
    generationDoneProgressReceived: false,
    pendingStreamErrorMessage: null,
    streamStats: initStreamStats(ctx.streamType, ctx.assistantMessageId),
  };

  let streamQuality: StreamQualitySignal = { hasCriticalAnomaly: false, reasons: [] };

  const deliverPreviewUrl = createPreviewUrlDeliverer(ctx);
  const boundAppendProgressPart = (
    step: string,
    phase: string,
    payload: Record<string, unknown> = {},
  ) => appendProgressPart(ctx.setMessages, ctx.assistantMessageId, step, phase, {
    ...payload,
    ...(step === "preview" ? {
      chatId: payload.chatId ?? state.chatIdFromStream ?? ctx.chatId,
      versionId: payload.versionId ?? state.versionIdFromStream,
      assistantMessageId: ctx.assistantMessageId,
    } : {}),
  });

  const { requestStreamingTextFlush, flushStreamingTextNow } = createStreamingTextBatcher({
    setMessages: (next) => {
      if (!signal.aborted) ctx.setMessages(next);
    },
    assistantMessageId: ctx.assistantMessageId,
    getAccumulatedContent: () => state.accumulatedContent,
    getAccumulatedThinking: () => state.accumulatedThinking,
  });

  const contentDeps = {
    appendProgressPart: boundAppendProgressPart,
    requestStreamingTextFlush,
  };
  const lifecycleDeps = {
    appendProgressPart: boundAppendProgressPart,
    deliverPreviewUrl,
  };
  const doneDeps = {
    appendProgressPart: boundAppendProgressPart,
    deliverPreviewUrl,
  };

  try {
    await consumeSseResponse(
      response,
      (event, data) => {
        // reader.read() may resolve after cancellation with an already-buffered event.
        signal.throwIfAborted();
        ctx.touchStreamSafetyTimer();
        // Commit any batched streaming text before a non-text event so its
        // handler (done/parts/error/preview-ready/…) sees and can overwrite the
        // exact message state it would have in the pre-batch synchronous flow.
        if (event !== "content" && event !== "thinking") {
          flushStreamingTextNow();
        }
        switch (event) {
          case "meta": {
            handleMetaEvent(data, state, ctx);
            break;
          }
          case "thinking": {
            handleThinkingEvent(data, state, ctx, contentDeps);
            break;
          }
          case "content": {
            handleContentEvent(data, state, ctx, contentDeps);
            break;
          }
          case "turn-summary": {
            handleTurnSummaryEvent(data, state, ctx, contentDeps);
            break;
          }
          case "parts": {
            handlePartsEvent(data, state, ctx);
            break;
          }
          case "integration": {
            handleIntegrationEvent(data, state, ctx);
            break;
          }
          case "tool-call": {
            handleToolCallEvent(data, state, ctx);
            break;
          }
          case "progress": {
            handleProgressEvent(data, state, ctx, contentDeps);
            break;
          }
          case "chatId": {
            handleChatIdEvent(data, state, ctx);
            break;
          }
          case "projectId": {
            handleProjectIdEvent(data, state, ctx);
            break;
          }
          case "preview-ready": {
            handlePreviewReadyEvent(data, state, ctx, lifecycleDeps);
            break;
          }
          case "build-error": {
            handleBuildErrorEvent(data, state, ctx, lifecycleDeps);
            break;
          }
          case "version-repair-available": {
            handleVersionRepairAvailableEvent(data, state, ctx);
            break;
          }
          case "done": {
            handleDoneEvent(data, state, ctx, doneDeps);
            break;
          }
          case "error": {
            handleErrorEvent(data, state);
            break;
          }
        }
      },
      { signal },
    );
  } finally {
    // Guaranteed final flush: commit any streaming text that arrived after the
    // last non-text event (incl. success/error/abort paths) before the stream
    // winds down, so the last delta is never dropped.
    flushStreamingTextNow();
    if (!signal.aborted) {
      ctx.setMessages((prev) =>
        prev.map((message) =>
          message.id === ctx.assistantMessageId ? { ...message, isStreaming: false } : message,
        ),
      );
    }
    state.streamStats.chatId =
      state.streamStats.chatId ?? state.chatIdFromStream ?? ctx.chatId ?? null;
    state.streamStats.didReceiveDone =
      state.streamStats.didReceiveDone || state.didReceiveDone;
    state.streamStats.abortedByClient = signal.aborted;
    streamQuality = finalizeStreamStats(state.streamStats);
  }

  if (!state.didReceiveDone) {
    if (signal.aborted) {
      const abortErr = new Error("Streaming aborted by client");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    // The server reported its own error before the body stopped: show that.
    if (state.pendingStreamErrorMessage) throw new Error(state.pendingStreamErrorMessage);
    // Otherwise the body just stopped; the sender reads the order's receipt.
    throw new StreamEndedEarlyError();
  }
  if (ctx.streamType === "create" && !state.chatIdFromStream) {
    throw new Error("No chat ID returned from stream");
  }

  signal.throwIfAborted();
  ctx.onVersionStatusRefresh?.();

  return {
    streamQuality,
    chatIdFromStream: state.chatIdFromStream,
    hasRecoveredArtifact: state.recoveredArtifactSignal,
    versionIdFromStream: state.versionIdFromStream,
    ...(state.savedVersionId && { savedVersionId: state.savedVersionId }),
    ...(!state.savedVersionId && state.changeNotApplied && { changeNotApplied: state.changeNotApplied }),
  };
}
