/**
 * Own-engine pipeline + generation SSE — **route-only** import surface.
 * Kept separate from `own-engine-build-session.ts` so unit tests can import meta/contract helpers without loading `generation-stream` → DB-backed finalize chain.
 */
import type { BuildIntent } from "@/lib/builder/build-intent";
import type { GenerationFinalizeInput, GenerationInputPackage } from "@/lib/gen/generation-input-package";
import { getCompositionRecipeTools, type RecipeDiscoveryTrace } from "@/lib/gen/data/shadcn-composition-recipe-tools";
import type { CodeFile } from "@/lib/gen/parser";
import { createGenerationPipeline, type PipelineOptions } from "@/lib/gen/engine";
import { getAgentTools } from "@/lib/gen/agent-tools";
import { startOpeningImagePrefetch } from "@/lib/gen/post-process/opening-image-prefetch";
import { keepGenerationCleanupAlive } from "@/lib/gen/stream/generation-work";
import { resolvePhaseThinking } from "@/lib/models/phase-routing";
import type { CanonicalModelId } from "@/lib/models/catalog";
import type { UnbilledOrderKind } from "@/lib/db/services/unbilled-order-block";
import {
  createOwnEngineGenerationStream,
  type GenerationStreamMeta,
} from "@/lib/providers/own-engine/generation-stream";

export type OwnEnginePipelineFragment = {
  prompt: string;
  systemPrompt: string;
  model: string;
  thinking: boolean;
  abortSignal: AbortSignal;
  chatHistory?: PipelineOptions["chatHistory"];
  referenceAttachments?: PipelineOptions["referenceAttachments"];
  maxSteps?: number;
  maxTokens?: number;
};

export type OwnEnginePipelineAndGenerationInput = {
  /** Absolute deadline derived by the HTTP caller from its original request start. */
  requestDeadlineEpochMs: number;
  chatId: string;
  resolvedTier: CanonicalModelId;
  pipeline: OwnEnginePipelineFragment;
  meta: GenerationStreamMeta;
  engineModel: string;
  optimizedMessage: string;
  rawPrompt?: string;
  engineIntent: BuildIntent;
  generationInput: GenerationFinalizeInput & Pick<Partial<GenerationInputPackage>, "uiRecipes" | "sources" | "uiRecipeDiscovery">;
  urlMap: Record<string, string>;
  commitCredits: () => Promise<void>;
  /** See `GenerationStreamParams.onOurFault`. */
  onOurFault?: () => void;
  /** See `GenerationStreamParams.onUnbilledWithoutVersion`. */
  onUnbilledWithoutVersion?: (reason: string, kind: UnbilledOrderKind) => Promise<void>;
  onGenerationStarted?: () => void;
  onConfirmedNoArtifact?: () => Promise<void>;
  onCompleted?: (versionId?: string) => Promise<void>;
  previousFiles?: CodeFile[];
  previousVersionId?: string | null;
  previousFilesRevision?: string | null;
  previousSelectedDossierEnvKeys?: string[];
  targetVersionId?: string | null;
  includeIntegrationSignals?: boolean;
  /** F3 only: parent F2 version id (forwarded into `engine_versions.parent_version_id`). */
  lifecycleParentVersionId?: string | null;
  /** F3 loop-breaker: tool-only rounds already produced by this F3 kick. */
  f3PriorToolOnlyRounds?: number | null;
  /** Providers from the consumed F3 marker (forwarded on silent rounds). */
  f3PriorSuggestedProviders?: string[] | null;
  /** Env keys from the consumed F3 marker (forwarded on silent rounds). */
  f3PriorRequestedEnvKeys?: string[] | null;
};

/**
 * `createGenerationPipeline` + `createOwnEngineGenerationStream` with shared tool wiring.
 */
export function createOwnEnginePipelineAndGenerationStream(
  input: OwnEnginePipelineAndGenerationInput,
): ReadableStream<Uint8Array> {
  const discovery: RecipeDiscoveryTrace | undefined = input.generationInput.uiRecipeDiscovery
    ? { browsed: [], sources: [] } : undefined;
  const tools = {
    ...getAgentTools({ includeIntegrationSignals: input.includeIntegrationSignals !== false }),
    ...getCompositionRecipeTools(input.generationInput, { chatId: input.chatId, discovery }),
  };
  const generatorThinking = resolvePhaseThinking(input.resolvedTier, "generator");
  // A saved display preference must not lower the reasoning effort of a build.
  const showReasoningSummary = input.pipeline.thinking === true && generatorThinking.thinking;
  // Finalization stores the summary the user opted to see.
  const accumulatedThinkingRef: { current: string | null } = { current: null };
  input.onGenerationStarted?.();
  // BILD 2 B: when the plan already knows the opening's subject, its AI image
  // runs alongside the code generation instead of inside finalize, and only
  // when the system prompt asked the model for the opening's photo slot.
  const openingAiImageSession = startOpeningImagePrefetch({
    chatId: input.chatId,
    systemPrompt: input.pipeline.systemPrompt,
    imageGenerations: input.generationInput.imageGenerations,
    buildSpec: input.generationInput.buildSpec,
    originalPrompt: input.rawPrompt ?? input.optimizedMessage,
    isFollowUp: input.generationInput.buildSpec?.generationMode === "followUp" || Boolean(input.previousFiles?.length),
    isRepair: Boolean(input.targetVersionId),
    signal: input.pipeline.abortSignal,
  });
  try {
    const pipelineStream = createGenerationPipeline({
      prompt: input.pipeline.prompt,
      systemPrompt: input.pipeline.systemPrompt,
      model: input.pipeline.model,
      thinking: generatorThinking.thinking,
      showReasoningSummary,
      reasoningEffort: generatorThinking.reasoningEffort,
      reasoningMode: generatorThinking.reasoningMode,
      abortSignal: input.pipeline.abortSignal,
      tools,
      maxSteps: input.pipeline.maxSteps ?? 4,
      chatHistory: input.pipeline.chatHistory,
      referenceAttachments: input.pipeline.referenceAttachments,
      maxTokens: input.pipeline.maxTokens,
      meta: {
        chatId: input.chatId,
        versionId: input.targetVersionId ?? undefined,
        modelId: input.engineModel,
      },
      onAccumulatedThinking: (thinkingText) => {
        accumulatedThinkingRef.current = thinkingText;
      },
    });
    return createOwnEngineGenerationStream({
      onConfirmedNoArtifact: input.onConfirmedNoArtifact,
      onCompleted: input.onCompleted,
      requestDeadlineEpochMs: input.requestDeadlineEpochMs,
      chatId: input.chatId,
      pipelineStream,
      abortSignal: input.pipeline.abortSignal,
      meta: { ...input.meta, thinking: showReasoningSummary, ...(discovery && { recipeDiscovery: discovery }) },
      engineModel: input.engineModel,
      optimizedMessage: input.optimizedMessage,
      rawPrompt: input.rawPrompt,
      engineIntent: input.engineIntent,
      generationInput: input.generationInput,
      buildSpec: input.generationInput.buildSpec,
      routePlan: input.generationInput.routePlan,
      orchestrationContract: input.generationInput.orchestrationContract,
      resolvedScaffold: input.generationInput.resolvedScaffold,
      urlMap: input.urlMap,
      commitCredits: input.commitCredits,
      onOurFault: input.onOurFault,
      onUnbilledWithoutVersion: input.onUnbilledWithoutVersion,
      previousFiles: input.previousFiles,
      previousVersionId: input.previousVersionId,
      previousFilesRevision: input.previousFilesRevision,
      previousSelectedDossierEnvKeys: input.previousSelectedDossierEnvKeys,
      lineageHash: input.generationInput.lineageHash,
      targetVersionId: input.targetVersionId,
      lifecycleParentVersionId: input.lifecycleParentVersionId,
      f3PriorToolOnlyRounds: input.f3PriorToolOnlyRounds,
      f3PriorSuggestedProviders: input.f3PriorSuggestedProviders,
      f3PriorRequestedEnvKeys: input.f3PriorRequestedEnvKeys,
      accumulatedThinkingRef,
      ...(openingAiImageSession && { openingAiImageSession }),
    });
  } catch (error) {
    // The stream settles the image when its run ends. A build that never got
    // that far would leave a paid image without a cost row, outside the cap:
    // it is stopped and settled here. Kept alive like the stream's settle,
    // outside the work the build's lock waits for.
    if (openingAiImageSession) keepGenerationCleanupAlive(openingAiImageSession.settle());
    throw error;
  }
}
