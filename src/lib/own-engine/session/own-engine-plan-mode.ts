/**
 * Shared plan-mode planner wiring for POST /chats/stream and POST /chats/[chatId]/stream.
 */
import { buildPlannerSystemPrompt } from "@/lib/gen/plan/prompt";
import { SYSTEM_PROMPT_SEPARATOR } from "@/lib/gen/system-prompt";
import {
  createGenerationPipeline,
  type PipelineOptions,
  type ReasoningEffort,
  type ReasoningMode,
} from "@/lib/gen/engine";
import { getAgentTools } from "@/lib/gen/agent-tools";
import { PROMPT_DUMP_CATEGORY, writeLatestPromptDump } from "@/lib/gen/prompt-dump";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import type { CanonicalModelId } from "@/lib/models/catalog";
import { debugLog } from "@/lib/utils/debug";
import { devLogAppend } from "@/lib/logging/dev-log";

export type PlanModePlannerOrchestrationSlice = {
  dynamicContext: string;
  resolvedScaffold: { id: string } | null;
};

export type PlanModeDumpRoute =
  "POST /api/engine/chats/stream" | "POST /api/engine/chats/[chatId]/stream";

export function computePlanModePlannerPrompts(
  planOrchestration: PlanModePlannerOrchestrationSlice,
): { planPreamble: string; planSystemPrompt: string } {
  const planPreamble = buildPlannerSystemPrompt();
  const planSystemPrompt = `${planPreamble}${SYSTEM_PROMPT_SEPARATOR}${planOrchestration.dynamicContext}`;
  return { planPreamble, planSystemPrompt };
}

export function dumpPlanModePlannerPrompts(
  planPreamble: string,
  planOrchestration: PlanModePlannerOrchestrationSlice,
  planSystemPrompt: string,
  route: PlanModeDumpRoute,
): void {
  writeLatestPromptDump(
    PROMPT_DUMP_CATEGORY.planModePlanner,
    {
      "planner-preamble.md": planPreamble,
      "dynamic-context.md": planOrchestration.dynamicContext,
      "full-system.md": planSystemPrompt,
    },
    { route, planMode: true },
  );
}

export function resolvePlanModePlannerSettings(
  resolvedModelTier: CanonicalModelId,
  requestedThinking: boolean,
): {
  modelId: string;
  thinking: boolean;
  showReasoningSummary: boolean;
  reasoningEffort: ReasoningEffort;
  reasoningMode?: ReasoningMode;
} {
  const modelId = resolvePhaseModel(resolvedModelTier, "planner").modelId;
  const thinkingConfig = resolvePhaseThinking(resolvedModelTier, "planner");
  return {
    modelId,
    thinking: thinkingConfig.thinking,
    showReasoningSummary: requestedThinking && thinkingConfig.thinking,
    reasoningEffort: thinkingConfig.reasoningEffort,
    reasoningMode: thinkingConfig.reasoningMode,
  };
}

export function logPlanModeGenerationStart(params: {
  planModel: string;
  promptLength: number;
  scaffoldId: string | null;
  resolvedThinking: boolean;
}): void {
  debugLog("plan", "Plan mode activated (unified orchestration)", {
    model: params.planModel,
    promptLength: params.promptLength,
    thinking: params.resolvedThinking,
    scaffold: params.scaffoldId,
  });
  devLogAppend("in-progress", {
    type: "plan.generation.start",
    model: params.planModel,
    promptLength: params.promptLength,
    scaffold: params.scaffoldId,
  });
}

export function createPlanModePipelineStream(params: {
  optimizedMessage: string;
  planSystemPrompt: string;
  planModel: string;
  plannerThinking: boolean;
  showReasoningSummary: boolean;
  plannerReasoningEffort: ReasoningEffort;
  plannerReasoningMode?: ReasoningMode;
  abortSignal: AbortSignal;
  chatHistory?: PipelineOptions["chatHistory"];
  referenceAttachments?: PipelineOptions["referenceAttachments"];
}): ReadableStream<Uint8Array> {
  return createGenerationPipeline({
    prompt: params.optimizedMessage,
    systemPrompt: params.planSystemPrompt,
    model: params.planModel,
    thinking: params.plannerThinking,
    showReasoningSummary: params.showReasoningSummary,
    reasoningEffort: params.plannerReasoningEffort,
    reasoningMode: params.plannerReasoningMode,
    abortSignal: params.abortSignal,
    tools: getAgentTools({ includePlanArtifact: true, includeClarifyingQuestion: true }),
    maxSteps: 2,
    chatHistory: params.chatHistory,
    referenceAttachments: params.referenceAttachments,
    // Plan-läget är planner-fasen i llm_usage — inte codegen. Utan denna
    // bokfördes varje planering som ett bygge med model=null.
    usagePhase: "planner",
  });
}
