/**
 * Plan-mode turn of the follow-up stream handler. Extracted verbatim from
 * `chat-message-stream-post.ts`.
 */
import type { FollowUpCapabilityDetection } from "@/lib/builder/follow-up-capability-detection";
import { agentBuildOrderPart } from "@/lib/openclaw/agent-build-order";
import type { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";
import type { ChatWithMessages } from "@/lib/db/chat-repository-pg";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import type { FollowUpIntentMode } from "@/lib/gen/follow-up-intent-types";
import { prepareGenerationContext } from "@/lib/gen/orchestrate";
import type { CodeFile } from "@/lib/gen/parser";
import type {
  normalizeRequestAttachments,
  summarizeDesignReferences,
} from "@/lib/gen/request-metadata";
import type { ScaffoldMode } from "@/lib/gen/scaffolds/types";
import { previewUrlField } from "@/lib/api/preview-url-contract";
import { withPromptToDoneMetricResponse } from "@/lib/observability/prompt-to-done-stream";
import { resolveEngineModelId } from "@/lib/models/selection";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import type { BuildProfileId, CanonicalModelId } from "@/lib/models/catalog";
import { MODEL_LABELS } from "@/lib/models/catalog";
import {
  computePlanModePlannerPrompts,
  createPlanModePipelineStream,
  dumpPlanModePlannerPrompts,
  logPlanModeGenerationStart,
  resolvePlanModePlannerSettings,
} from "@/lib/own-engine/session/own-engine-plan-mode";
import { createOwnEnginePlanModeResponse } from "@/lib/providers/own-engine/plan-mode-response";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { debugLog } from "@/lib/utils/debug";
import { buildFollowUpOrchestrationInput } from "../follow-up-orchestration-input";
import { buildBoundedChatHistory } from "../follow-up-history";
import type { createCommitCreditsOnce } from "../credits-handler";
import type { ParsedChatRequestMeta } from "../parse-chat-request-meta";
import { persistPlanModeAssistantAndRecordExit } from "./plan-mode-persist";
import { recordPlanModeTurnEntry } from "./plan-mode-trace";

/** Plan-mode follow-up turn — runs the planner pipeline and returns the SSE response. */
export async function runPlanModeTurn(params: {
  chatId: string;
  engineChat: ChatWithMessages;
  message: string;
  optimizedMessage: string;
  followUpIntentMessage: string;
  originalCustomerPrompt?: string;
  customerIntent?: import("@/lib/builder/customer-intent").CustomerIntent | null;
  /** A turn that skips the customer interpretation on purpose (F1 on #2068). */
  interpretationExempt?: boolean;
  /**
   * Why the turn's interpretation call gave no answer (`interpretation` only).
   * The plan turn gets no candidate, only the reason, so its decision is as
   * before and its log names the real cause (F3 on #2163).
   */
  interpretationFailure?: import("@/lib/gen/orchestrate/types").InterpretationFailure;
  metaBuildIntent: string | null;
  metaScaffoldMode: ScaffoldMode;
  parsedMeta: ParsedChatRequestMeta;
  resolvedImageGenerations: boolean;
  resolvedModelTier: CanonicalModelId;
  resolvedThinking: boolean;
  buildProfileId: BuildProfileId;
  designReferences: ReturnType<typeof summarizeDesignReferences>;
  persistedScaffoldId: string | null;
  /** Chat started from a verbatim repo import (`edit_kind="imported_repo"`). */
  importedRepoMode: boolean;
  previousFiles: CodeFile[];
  hasFollowUpBase: boolean;
  ignorePersistedScaffoldForMatch: boolean;
  promptOrchestration: ReturnType<typeof orchestratePromptMessage>;
  existingRoutePaths: string[];
  existingShellRoutePaths: string[];
  followUpCapabilityDetection: FollowUpCapabilityDetection;
  followUpIntent: FollowUpIntentMode;
  requestAttachments: ReturnType<typeof normalizeRequestAttachments>;
  commitCreditsOnce: ReturnType<typeof createCommitCreditsOnce>;
  onCompleted?: () => Promise<void>;
  promptStartedAt: number;
  /** Ägare för spårraderna (`plan-mode-trace.ts`). */
  sessionId: string;
  usageOwnerId: string | null;
  req: Request;
  attachSessionCookie: (response: Response) => Response;
}): Promise<Response> {
  const {
    chatId,
    engineChat,
    message,
    optimizedMessage,
    followUpIntentMessage,
    metaScaffoldMode,
    parsedMeta,
    resolvedImageGenerations,
    resolvedModelTier,
    resolvedThinking,
    buildProfileId,
    designReferences,
    persistedScaffoldId,
    importedRepoMode,
    previousFiles,
    hasFollowUpBase,
    ignorePersistedScaffoldForMatch,
    promptOrchestration,
    existingRoutePaths,
    existingShellRoutePaths,
    followUpCapabilityDetection,
    followUpIntent,
    requestAttachments,
    commitCreditsOnce,
    promptStartedAt,
    sessionId,
    usageOwnerId,
    req,
    attachSessionCookie,
  } = params;
  await chatRepo.addMessage(engineChat.id, "user", message, undefined,
    parsedMeta.buildOrder ? [agentBuildOrderPart(parsedMeta.buildOrder)] : undefined);

  // Same Företagsuppgifter as codegen, so the plan cannot promise other hours.
  const businessFacts = await loadBusinessFactsForProject(engineChat.project_id);
  const planOrchestrationStartedAt = Date.now();
  const planOrchestration = await prepareGenerationContext(
    buildFollowUpOrchestrationInput({
      mode: "plan",
      optimizedMessage,
      message: followUpIntentMessage,
      originalCustomerPrompt: params.originalCustomerPrompt,
      customerIntent: params.customerIntent,
      interpretationExempt: params.interpretationExempt,
      ...(params.interpretationFailure && {
        interpretationCandidate: { value: null, source: "intent" as const, failure: params.interpretationFailure },
      }),
      buildIntent: parsedMeta.buildIntent,
      parsedMeta,
      resolvedImageGenerations,
      designReferences,
      requestAttachments,
      persistedScaffoldId,
      importedRepoMode,
      previousFilesCount: previousFiles.length,
      hasFollowUpBase,
      ignorePersistedScaffoldForMatch,
      promptStrategyMeta: promptOrchestration.strategyMeta,
      existingRoutePaths,
      existingShellRoutePaths,
      previousFilePaths: hasFollowUpBase ? previousFiles.map((file) => file.path) : [],
      previousFiles: hasFollowUpBase ? previousFiles : [],
      followUpCapabilityDetection,
      followUpIntent,
      orchestrationSnapshot: engineChat.orchestration_snapshot as Record<string, unknown> | null,
      engineModelId: resolveEngineModelId(resolvedModelTier),
      businessFacts,
    }),
    { includeRemoteUiRecipes: false },
  );
  debugLog("orchestration", "Follow-up plan orchestration prepared", {
    chatId,
    durationMs: Date.now() - planOrchestrationStartedAt,
    qualityTarget: planOrchestration.buildSpec.qualityTarget,
    contextPolicy: planOrchestration.buildSpec.contextPolicy,
    scaffoldId: planOrchestration.resolvedScaffold?.id ?? null,
  });
  const planResolvedScaffold = planOrchestration.resolvedScaffold;
  // Imported-repo chats never persist a scaffold id (see codegen-turn).
  if (
    planResolvedScaffold &&
    !importedRepoMode &&
    (!persistedScaffoldId || ignorePersistedScaffoldForMatch)
  ) {
    try {
      await chatRepo.updateChatScaffoldId(chatId, planResolvedScaffold.id);
    } catch {
      /* best-effort persist */
    }
  }

  const { planPreamble, planSystemPrompt } = computePlanModePlannerPrompts(planOrchestration);
  dumpPlanModePlannerPrompts(
    planPreamble,
    planOrchestration,
    planSystemPrompt,
    "POST /api/engine/chats/[chatId]/stream",
  );
  const planChatHistory = buildBoundedChatHistory(engineChat.messages);
  const plannerSettings = resolvePlanModePlannerSettings(resolvedModelTier, resolvedThinking);
  const planModel = plannerSettings.modelId;
  logPlanModeGenerationStart({
    planModel,
    promptLength: optimizedMessage.length,
    scaffoldId: planResolvedScaffold?.id ?? null,
    resolvedThinking: plannerSettings.thinking,
  });
  // Spårägare: samma fält för entry och exit, så raderna kan paras ihop per chat.
  const traceOwner = {
    chatId,
    sessionId,
    userId: usageOwnerId,
    appProjectId: parsedMeta.appProjectId,
    modelTier: resolvedModelTier,
  };
  // Skrivs FÖRE planner-anropet: kastar pipeline-skapandet finns raden ändå, och
  // en entry utan exit är exakt det avtryck en tyst sändning ska lämna.
  await recordPlanModeTurnEntry({
    ...traceOwner,
    plannerModel: planModel,
    plannerThinking: plannerSettings.thinking,
    scaffoldId: planResolvedScaffold?.id ?? null,
    followUpIntent,
    promptSourceKind: parsedMeta.promptSourceKind,
    hasFollowUpBase,
    previousFilesCount: previousFiles.length,
    promptChars: message.length,
    optimizedPromptChars: optimizedMessage.length,
  });

  let resultPersisted = false;
  const planPipelineStream = createPlanModePipelineStream({
    optimizedMessage,
    planSystemPrompt,
    planModel,
    plannerThinking: plannerSettings.thinking,
    showReasoningSummary: plannerSettings.showReasoningSummary,
    plannerReasoningEffort: plannerSettings.reasoningEffort,
    plannerReasoningMode: plannerSettings.reasoningMode,
    abortSignal: generationAbortSignal(req),
    chatHistory: planChatHistory,
    referenceAttachments: [
      ...planOrchestration.variantTemplateReferenceAttachments,
      ...requestAttachments,
    ],
  });

  return attachSessionCookie(
    withPromptToDoneMetricResponse(
      createOwnEnginePlanModeResponse({
        pipelineStream: planPipelineStream,
        chatId,
        modelTier: resolvedModelTier,
        buildProfileId,
        buildProfileLabel: MODEL_LABELS[resolvedModelTier],
        thinking: plannerSettings.showReasoningSummary,
        promptStrategyMeta: promptOrchestration.strategyMeta,
        buildSpec: planOrchestration.buildSpec,
        resolvedScaffold: planResolvedScaffold,
        variantTemplateId: planOrchestration.variantTemplateId,
        scaffoldMode: metaScaffoldMode,
        persistAssistantSummary: async (planData, hasBlockers, context) => {
          // Varje planner-tur ska lämna EN assistentrad efter sig, plan eller inte
          // (prod chat 785c8d7a): utan den försvinner svaret vid reload.
          resultPersisted = await persistPlanModeAssistantAndRecordExit({
            chatId,
            traceOwner,
            planData,
            hasBlockers,
            context,
            promptStartedAt,
          });
        },
        buildDonePayload: (planData, hasBlockers) => ({
          chatId,
          versionId: null,
          messageId: null,
          ...previewUrlField(null),
          awaitingInput: hasBlockers,
          planArtifact: planData,
          planMode: true,
        }),
        commitCredits: async () => {
          await commitCreditsOnce();
          // Receipt observation cannot invalidate a saved plan or restart billing.
          if (resultPersisted) await params.onCompleted?.().catch(() => {});
        },
        commitCreditsPosition: "before-done",
        normalizeQuestionToolCallIds: true,
      }),
      {
        kind: "followup",
        promptStartedAt,
        signal: generationAbortSignal(req),
        chatId,
      },
    ),
  );
}
