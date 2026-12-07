import { trackGenerationWork } from "./generation-work";
import {
  BUILDER_STREAM_PING_INTERVAL_MS,
  createBuilderStreamEvent,
  type BuilderMetaPayload,
  type BuilderStreamEvent,
  type BuilderToolCallPayload,
} from "@/lib/gen/stream/builder-stream-contract";
import { planArtifactHasSubstance } from "@/lib/gen/plan/review";
import { parseSSEBuffer } from "@/lib/gen/stream/sse-parser";
import { formatSSEEvent } from "@/lib/streaming";

type ToolCallRecord = Record<string, unknown>;
type PlanArtifact = Record<string, unknown>;

/**
 * Vad strömmen faktiskt löste ut. Persist-callbacken behöver det för att kunna
 * skilja en riktig plan från en icke-plan-utdata: `planData` är alltid ett
 * objekt (tomt när inget plan-artifact fanns), så den ensam går inte att läsa
 * som "blev det en plan?".
 */
export type PlanModeResolvedContext = {
  /**
   * True bara när artifacten har substans (`planArtifactHasSubstance`):
   * planner-utdata som parsas till ett tomt objekt (t.ex. `{}`) ska
   * persisteras som prosa, inte som en påhittad plansummering.
   */
  hasPlanArtifact: boolean;
  /** Ackumulerad text från planner-strömmens `content`-event. */
  accumulatedContent: string;
  upstreamErrorMessage: string | null;
};

function getToolName(toolData: ToolCallRecord): string {
  return typeof toolData.toolName === "string" ? toolData.toolName : "";
}

function getToolArgs(toolData: ToolCallRecord): Record<string, unknown> {
  const args = toolData.args;
  return args && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : {};
}

function encodeBuilderEvent(
  encoder: TextEncoder,
  streamEvent: BuilderStreamEvent,
): Uint8Array {
  return encoder.encode(formatSSEEvent(streamEvent.event, streamEvent.data));
}

export function createPlanModeStream(params: {
  pipelineStream: ReadableStream<Uint8Array>;
  chatId?: string;
  meta: BuilderMetaPayload;
  resolvePlanArtifact: (
    accumulatedContent: string,
    toolPlanArtifact: PlanArtifact | null,
  ) => PlanArtifact | null;
  enrichPlanArtifact?: (toolArgs: Record<string, unknown>) => PlanArtifact | null;
  persistAssistantSummary: (
    planData: PlanArtifact,
    hasBlockers: boolean,
    context: PlanModeResolvedContext,
  ) => Promise<void>;
  buildDonePayload: (planData: PlanArtifact, hasBlockers: boolean) => Record<string, unknown>;
  commitCredits: () => Promise<void>;
  commitCreditsPosition?: "before-done" | "after-done";
  onResolved?: (
    planData: PlanArtifact,
    hasBlockers: boolean,
    accumulatedContent: string,
  ) => Promise<void> | void;
  normalizeQuestionToolCallIds?: boolean;
}) {
  const {
    pipelineStream,
    chatId,
    meta,
    resolvePlanArtifact,
    enrichPlanArtifact,
    persistAssistantSummary,
    buildDonePayload,
    commitCredits,
    commitCreditsPosition = "after-done",
    onResolved,
    normalizeQuestionToolCallIds = false,
  } = params;

  let pipelineReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  const stopPing = () => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      return trackGenerationWork(async () => {
      const encoder = new TextEncoder();
      pipelineReader = pipelineStream.getReader();
      const reader = pipelineReader;
      const decoder = new TextDecoder();
      let sseBuffer = "";
      let accumulatedContent = "";
      let controllerClosed = false;
      let toolPlanArtifact: PlanArtifact | null = null;
      let upstreamErrorMessage: string | null = null;

      const safeEnqueue = (streamEvent: BuilderStreamEvent) => {
        if (controllerClosed) return;
        try {
          controller.enqueue(encodeBuilderEvent(encoder, streamEvent));
        } catch {
          controllerClosed = true;
          stopPing();
        }
      };

      if (chatId) {
        safeEnqueue(createBuilderStreamEvent("chatId", { id: chatId }));
      }
      safeEnqueue(createBuilderStreamEvent("meta", meta));
      // A planner can reason silently for minutes. Without pings the client's
      // silence window would give up a plan that is still being written.
      pingTimer = setInterval(() => {
        safeEnqueue(createBuilderStreamEvent("ping", { ts: Date.now() }));
      }, BUILDER_STREAM_PING_INTERVAL_MS);

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          const { events, remaining } = parseSSEBuffer(sseBuffer);
          sseBuffer = remaining;

          let haltAfterEvents = false;
          for (const evt of events) {
            if (controllerClosed) break;

            switch (evt.event) {
              case "thinking": {
                const d = evt.data as Record<string, unknown> | string;
                const text =
                  typeof d === "string"
                    ? d
                    : typeof d?.text === "string"
                      ? d.text
                      : "";
                if (text) {
                  safeEnqueue(createBuilderStreamEvent("thinking", { text }));
                }
                break;
              }
              case "content": {
                const d = evt.data as Record<string, unknown> | string;
                const text =
                  typeof d === "string"
                    ? d
                    : typeof d?.text === "string"
                      ? d.text
                      : "";
                if (text) {
                  accumulatedContent += text;
                  safeEnqueue(createBuilderStreamEvent("content", { text }));
                }
                break;
              }
              case "tool-call": {
                const toolData =
                  evt.data && typeof evt.data === "object"
                    ? (evt.data as ToolCallRecord)
                    : {};
                const toolName = getToolName(toolData);
                const toolArgs = getToolArgs(toolData);

                if (toolName === "emitPlanArtifact") {
                  const emittedPlanArtifact = enrichPlanArtifact
                    ? enrichPlanArtifact(toolArgs)
                    : toolArgs;
                  toolPlanArtifact = emittedPlanArtifact;
                  safeEnqueue(
                    createBuilderStreamEvent("tool-call", {
                      toolName,
                      toolCallId:
                        typeof toolData.toolCallId === "string"
                          ? toolData.toolCallId
                          : `plan-${Date.now()}`,
                      args: emittedPlanArtifact ?? undefined,
                    }),
                  );
                } else if (
                  toolName === "suggestIntegration" ||
                  toolName === "requestEnvVar" ||
                  toolName === "askClarifyingQuestion"
                ) {
                  const forwarded: BuilderToolCallPayload =
                    toolName === "askClarifyingQuestion" &&
                    normalizeQuestionToolCallIds &&
                    typeof toolData.toolCallId !== "string"
                      ? {
                          ...toolData,
                          toolName,
                          toolCallId: `q-${Date.now()}`,
                          args: toolArgs,
                        }
                      : {
                          ...toolData,
                          toolName,
                          args: toolArgs,
                        };
                  safeEnqueue(createBuilderStreamEvent("tool-call", forwarded));
                }
                break;
              }
              case "error": {
                const raw = evt.data as Record<string, unknown> | string | null | undefined;
                const message =
                  raw && typeof raw === "object" && typeof raw.message === "string"
                    ? raw.message
                    : typeof raw === "string"
                      ? raw
                      : "Plan pipeline error";
                upstreamErrorMessage = message;
                safeEnqueue(
                  createBuilderStreamEvent("error", {
                    message,
                  }),
                );
                haltAfterEvents = true;
                break;
              }
              case "done":
                haltAfterEvents = true;
                break;
            }

            if (haltAfterEvents) {
              break;
            }
          }

          if (haltAfterEvents || upstreamErrorMessage) {
            break;
          }
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Plan generation failed";
        // Utan detta ser persist-callbacken och exit-klassningen turen som
        // felfri, och krediterna committas trots att strömmen kastade.
        upstreamErrorMessage = message;
        if (!controllerClosed) {
          safeEnqueue(createBuilderStreamEvent("error", { message }));
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
        pipelineReader = null;
      }

      const resolvedPlanArtifact = resolvePlanArtifact(accumulatedContent, toolPlanArtifact);
      const planData = resolvedPlanArtifact ?? {};
      const hasBlockers =
        upstreamErrorMessage !== null ||
        (Array.isArray(planData?.blockers) && (planData.blockers as unknown[]).length > 0);

      await onResolved?.(planData, hasBlockers, accumulatedContent);
      await persistAssistantSummary(planData, hasBlockers, {
        hasPlanArtifact: planArtifactHasSubstance(resolvedPlanArtifact),
        accumulatedContent,
        upstreamErrorMessage,
      });

      const shouldCommitCredits = upstreamErrorMessage === null;

      if (shouldCommitCredits && commitCreditsPosition === "before-done") {
        await commitCredits();
      }

      safeEnqueue(createBuilderStreamEvent("done", buildDonePayload(planData, hasBlockers)));

      if (shouldCommitCredits && commitCreditsPosition === "after-done") {
        await commitCredits();
      }

      // A thrown step errors the stream instead; the next ping's failed
      // enqueue then stops the timer.
      stopPing();
      if (!controllerClosed) {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
      });
    },

    cancel(reason) {
      stopPing();
      return pipelineReader?.cancel(reason);
    },
  });
}
