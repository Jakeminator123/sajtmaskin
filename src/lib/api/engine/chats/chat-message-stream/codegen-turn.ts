/**
 * Codegen turn of the follow-up stream handler: request-kind short-circuit,
 * orchestration resolve, prompt finalization and the own-engine
 * pipeline/generation stream. Extracted verbatim from
 * `chat-message-stream-post.ts`.
 */
import { normalizeStoredBuildSpec } from "@/lib/gen/build-spec/normalize-stored";
import type { FollowUpCapabilityDetection } from "@/lib/builder/follow-up-capability-detection";
import { getAiModelsManifest } from "@/lib/ai-models/load-manifest";
import { ENGINE_ROUTE_MAX_DURATION_SECONDS } from "@/lib/gen/defaults";
import { loadBusinessFactsForProject } from "@/lib/projects/business-facts-loader";
import type { BusinessFactsPersisted } from "@/lib/projects/business-facts-schema";
import type { orchestratePromptMessage } from "@/lib/builder/prompt-orchestration";
import type { ChatWithMessages } from "@/lib/db/chat-repository-pg";
import * as chatRepo from "@/lib/db/chat-repository-pg";
import type { FollowUpIntentMode } from "@/lib/gen/follow-up-intent-types";
import {
  buildGenerationInputPackage,
  finalizeOrchestrationPrompts,
  resolveOrchestrationBase,
  writeOrchestrationDynamicDump,
} from "@/lib/gen/orchestrate";
import type { CodeFile } from "@/lib/gen/parser";
import type { createPreviewPrewarmLeaseKey } from "@/lib/gen/preview/preview-prewarm";
import { prewarmPreviewSession } from "@/lib/gen/preview/preview-prewarm";
import { dumpOwnEngineCodegenFromFullSystem } from "@/lib/gen/prompt-dump";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";
import { logRequestKindClassification } from "../request-kind-log";
import type {
  normalizeRequestAttachments,
  summarizeDesignReferences,
} from "@/lib/gen/request-metadata";
import { getSystemPromptLengths } from "@/lib/gen/system-prompt";
import { compressUrls } from "@/lib/gen/url-compress";
import type { Tier3BuildSpec } from "@/lib/integrations/tier3-build-spec";
import { devLogAppend, devLogStartGeneration } from "@/lib/logging/dev-log";
import type { BuildProfileId, CanonicalModelId } from "@/lib/models/catalog";
import { canonicalModelIdToOwnModelId, MODEL_LABELS } from "@/lib/models/catalog";
import { resolvePhaseModel, resolvePhaseThinking } from "@/lib/models/phase-routing";
import { resolveEngineModelId } from "@/lib/models/selection";
import { wrapStreamForPromptToDoneMetric } from "@/lib/observability/prompt-to-done-stream";
import { resolveOwnEngineMaxSteps } from "@/lib/own-engine/resolve-max-steps";
import {
  buildOwnEngineGenerationStreamMeta,
} from "@/lib/own-engine/session/own-engine-build-session";
import { createOwnEnginePipelineAndGenerationStream } from "@/lib/own-engine/session/own-engine-pipeline-generation";
import { createSSEHeaders } from "@/lib/streaming";
import { debugLog } from "@/lib/utils/debug";
import { buildEngineStreamResponse } from "../stream-error-response";
import { resolveConfiguredEnvKeys } from "../configured-env-keys";
import type { createCommitCreditsOnce } from "../credits-handler";
import type { UnbilledOrderKind } from "@/lib/db/services/unbilled-order-block";
import { buildFollowUpOrchestrationInput } from "../follow-up-orchestration-input";
import { describeInitHero, type ConfirmedHeroOrder } from "@/lib/builder/init-build-choices";
import { readVersionDesignPlan } from "@/lib/builder/design-plan";
import { pendingMarketDataOrder } from "@/lib/gen/verify/market-data-order";
import type { AcceptedRegistryBlock } from "@/lib/openclaw/registry-choice.server";
import { buildBoundedChatHistory } from "../follow-up-history";
import { buildFollowUpVersionContext, explicitlyRequestsHistoricalSource } from "../follow-up-version-context";
import { campaignDraftReferenceAttachments, type ParsedChatRequestMeta } from "../parse-chat-request-meta";
import type { F3ContinuationDecision } from "./f3-continuation-phase";
import { buildQaShortCircuitStream, generateQaShortCircuitText } from "./qa-short-circuit";

/** Runs the codegen turn end-to-end and returns the streaming Response. */
export async function runCodegenTurn(params: {
  acceptedRegistryBlock?: AcceptedRegistryBlock | null;
  /** The customer chose a registry block as the reference for this build. */
  registryReferenceOrder?: boolean;
  confirmedHeroOrder?: ConfirmedHeroOrder;
  req: Request;
  onGenerationStarted?: () => void;
  /** The turn failed because of our provider or infrastructure (`generation-stream.ts`). */
  onOurFault?: () => void;
  /** F07 step 5: counts an order that ended without a version at cost 0. */
  onUnbilledWithoutVersion?: (reason: string, kind: UnbilledOrderKind) => Promise<void>;
  onConfirmedNoArtifact?: () => Promise<void>;
  onCompleted?: (versionId?: string) => Promise<void>;
  chatId: string;
  promptStartedAt: number;
  attachSessionCookie: (response: Response) => Response;
  engineChat: ChatWithMessages;
  message: string;
  system: string | undefined;
  optimizedMessage: string;
  followUpIntentMessage: string;
  originalCustomerPrompt?: string;
  customerIntent?: import("@/lib/builder/customer-intent").CustomerIntent | null;
  /** Raw interpretation for the capabilityDetection shadow; unset at `keyword`. */
  interpretationCandidate?: import("@/lib/gen/orchestrate").OrchestrationInput["interpretationCandidate"];
  /** A turn that skips the customer interpretation on purpose (F1 on #2068). */
  interpretationExempt?: boolean;
  metaBuildIntent: string | null;
  metaBuildMethod: string | null;
  metaPromptSourceKind: string | null;
  metaEngineBaseVersionId: string | null;
  parsedMeta: ParsedChatRequestMeta;
  metaBrief: Record<string, unknown> | null;
  /**
   * Företagsuppgifter already read for this turn (the campaign's first build,
   * B9), so the block shows the same value as the brief and the context. Unset:
   * the turn reads them here.
   */
  confirmedBusinessFacts?: BusinessFactsPersisted | null;
  /**
   * `"structured_prompt"` when the clear-redesign delta-brief LLM pass was
   * skipped by the OpenClaw prepared-prompt fast lane (see
   * `delta-brief-phase.ts`). Surfaced as an additive `briefSkipReason` field
   * on the existing `comm.request.followup` timeline event.
   */
  deltaBriefSkipReason: "structured_prompt" | null;
  hasPersistedBrief: boolean;
  resolvedModelId: CanonicalModelId;
  resolvedModelTier: CanonicalModelId;
  resolvedThinking: boolean;
  resolvedImageGenerations: boolean;
  /** Validated request choice, already fail-closed on unknown/imported lineage. */
  materializeImages?: boolean;
  buildProfileId: BuildProfileId;
  requestAttachments: ReturnType<typeof normalizeRequestAttachments>;
  designReferences: ReturnType<typeof summarizeDesignReferences>;
  promptOrchestration: ReturnType<typeof orchestratePromptMessage>;
  previousFiles: CodeFile[];
  /** Same resolved base as `previousFiles` — threaded into finalize, no latest re-read. */
  previousVersionId?: string | null;
  previousFilesRevision?: string | null;
  versionExcerptBudget?: number;
  previousSelectedDossierEnvKeys?: string[];
  hasFollowUpBase: boolean;
  existingRoutePaths: string[];
  existingShellRoutePaths: string[];
  followUpCapabilityDetection: FollowUpCapabilityDetection;
  followUpIntent: FollowUpIntentMode;
  persistedScaffoldId: string | null;
  /** Chat started from a verbatim repo import (`edit_kind="imported_repo"`). */
  importedRepoMode: boolean;
  ignorePersistedScaffoldForMatch: boolean;
  f3ContinuationDecision: F3ContinuationDecision | null;
  f3ApprovalBuildRound: boolean;
  f3ApprovedDossierCapabilities: string[];
  f3EffectiveApprovedProviders: string[];
  fileDerivedTier3BuildSpec: Tier3BuildSpec | null;
  /**
   * The base version the F3 readiness gate resolved and the build actually
   * forks from (explicit chat-scoped `engineBaseVersionId`, else preferred).
   * Persisted as lineage instead of the raw client `parentVersionId` so
   * `parent_version_id` can never point at a version that was not the build
   * base (Codex P2 on #352). Null outside integrations rounds.
   */
  f3ResolvedBaseVersionId: string | null;
  commitCreditsOnce: ReturnType<typeof createCommitCreditsOnce>;
  prewarmLeaseKey: ReturnType<typeof createPreviewPrewarmLeaseKey>;
  versionsQuerySucceeded: boolean;
  existingVersionsForChat: Awaited<ReturnType<typeof chatRepo.getVersionsByChat>>;
}): Promise<Response> {
  const {
    req,
    chatId,
    promptStartedAt,
    attachSessionCookie,
    engineChat,
    message,
    system,
    optimizedMessage,
    followUpIntentMessage,
    metaBuildIntent,
    metaBuildMethod,
    metaPromptSourceKind,
    metaEngineBaseVersionId,
    parsedMeta,
    metaBrief,
    deltaBriefSkipReason,
    hasPersistedBrief,
    resolvedModelId,
    resolvedModelTier,
    resolvedThinking,
    resolvedImageGenerations,
    buildProfileId,
    requestAttachments,
    designReferences,
    promptOrchestration,
    previousFiles,
    previousVersionId,
    previousFilesRevision,
    versionExcerptBudget,
    previousSelectedDossierEnvKeys,
    hasFollowUpBase,
    existingRoutePaths,
    existingShellRoutePaths,
    followUpCapabilityDetection,
    followUpIntent,
    persistedScaffoldId,
    importedRepoMode,
    ignorePersistedScaffoldForMatch,
    f3ContinuationDecision,
    f3ApprovalBuildRound,
    f3ApprovedDossierCapabilities,
    f3EffectiveApprovedProviders,
    fileDerivedTier3BuildSpec,
    f3ResolvedBaseVersionId,
    commitCreditsOnce,
    prewarmLeaseKey,
    versionsQuerySucceeded,
    existingVersionsForChat,
  } = params;

  const engineIntent = parsedMeta.buildIntent;
  const trimmedSystem = typeof system === "string" ? system.trim() : "";
  const snapshotRecord =
    engineChat.orchestration_snapshot && typeof engineChat.orchestration_snapshot === "object"
      ? (engineChat.orchestration_snapshot as Record<string, unknown>)
      : null;
  const snapshotVariantId =
    snapshotRecord && typeof snapshotRecord.variantId === "string"
      ? (snapshotRecord.variantId as string)
      : null;
  // TODO(plan-01/failsafe): if snapshotVariantId is null, consider reading
  // latest resolved `orchestration.styleDirection` for this chat from the
  // persisted event history as a continuity fallback. Not implemented here
  // yet because this call-site currently has no local event-history reader.
  // P22b: ärv qualityTarget från senaste accepterad versions buildSpec
  // (lagrad i orchestration_snapshot). `inheritQualityTargetFromPriorVersion`
  // i orchestrate.ts är no-op om värdet saknas eller redan matchar baseSpec.
  const snapshotBuildSpec = normalizeStoredBuildSpec(snapshotRecord?.buildSpec);
  const PRIOR_QUALITY_TARGETS = ["standard", "premium"] as const;
  const rawPriorQualityTarget =
    snapshotBuildSpec && typeof snapshotBuildSpec.qualityTarget === "string"
      ? snapshotBuildSpec.qualityTarget
      : null;
  const priorQualityTarget =
    rawPriorQualityTarget &&
    (PRIOR_QUALITY_TARGETS as readonly string[]).includes(rawPriorQualityTarget)
      ? (rawPriorQualityTarget as (typeof PRIOR_QUALITY_TARGETS)[number])
      : null;
  const versionContext = hasFollowUpBase && previousVersionId && !params.confirmedHeroOrder
    ? buildFollowUpVersionContext({
        chatId,
        activeVersionId: previousVersionId,
        activeFilesRevision: previousFilesRevision,
        versions: existingVersionsForChat,
        messages: engineChat.messages,
        activeFiles: previousFiles,
        userRequest: followUpIntentMessage,
        maxChars: versionExcerptBudget ?? 0,
      })
    : "";
  const respondWithoutGeneration = async (assistantText: string) => {
    const persisted = await chatRepo.addMessage(chatId, "assistant", assistantText).then(() => true, () => false);
    if (persisted) await params.onCompleted?.().catch(() => {});
    return attachSessionCookie(
      new Response(
        wrapStreamForPromptToDoneMetric(buildQaShortCircuitStream({ chatId, text: assistantText }), {
          kind: "followup",
          promptStartedAt,
          signal: generationAbortSignal(req),
          chatId,
        }),
        { headers: createSSEHeaders() },
      ),
    );
  };
  if (!params.confirmedHeroOrder && explicitlyRequestsHistoricalSource(followUpIntentMessage) && !versionContext) {
    return respondWithoutGeneration(
      "Jag kunde inte verifiera källan i en tidigare version. Beskriv vad du vill återställa eller öppna rätt version i versionshistoriken. Den aktuella sajten är kvar som den var.",
    );
  }
  const operation = parsedMeta.lifecycleStage === "integrations" ? "build" : parsedMeta.engineOperation;
  const requestKindResult = hasFollowUpBase
    ? logRequestKindClassification({
        message: parsedMeta.buildOrder ? message : followUpIntentMessage,
        operation,
        generationKind: "followup",
        chatId,
      })
    : null;
  // Only an unmarked legacy send lets text choose the answer-only path. A
  // submitted build remains a build even if the classifier reports a question.
  if (operation !== "build" && requestKindResult?.kind === "qa-or-score") {
    devLogAppend("in-progress", {
      type: "request.kind.shortcircuit",
      chatId,
      kind: requestKindResult.kind,
      reason: "qa-or-score-no-codegen",
    });
    try {
      const assistantText = (
        await generateQaShortCircuitText({
          optimizedMessage,
          signal: generationAbortSignal(req),
        })
      ).trim();
      if (!assistantText) {
        throw new Error("QA short-circuit returned empty text");
      }
      return await respondWithoutGeneration(assistantText);
    } catch (err) {
      devLogAppend("in-progress", {
        type: "request.kind.shortcircuit.failed",
        chatId,
        kind: requestKindResult.kind,
        reason: err instanceof Error ? err.message : String(err),
      });
      // The follow-up POST catch (chat-message-stream-post.ts) already
      // normalizes this into HTTP. Falling through would start codegen.
      throw err;
    }
  }
  const engineModel = resolveEngineModelId(resolvedModelTier);
  // MB-3: the actual codegen + telemetry model is the generator-phase
  // model (manifest phaseRouting). In the current default config it equals
  // `engineModel` on every tier (the anthropic tier's build-default is now
  // Claude Opus 4.8 too after Sonnet was retired 2026-06-28). The chat's
  // persisted `chat.model` (set at init) stays the tier build model so
  // repair/server-verify round-trip the tier via ownModelIdToCanonicalModelId.
  const generatorModel = resolvePhaseModel(resolvedModelTier, "generator").modelId;
  // fix-isconfigured: resolve the project's stored env keys so the
  // hard-dossier `configured` prompt signal reflects the PROJECT'S env,
  // not the platform process.env.
  const configuredEnvKeys = await resolveConfiguredEnvKeys(engineChat.project_id);
  // Företagsuppgifter from the portal: the follow-up must keep the owner's
  // hours/contact and the `lib/business-facts.ts` import contract.
  const businessFacts = params.confirmedBusinessFacts !== undefined
    ? params.confirmedBusinessFacts
    : await loadBusinessFactsForProject(engineChat.project_id);
  // P32 Fas B next step: external-fetch needs web-search integration
  // before it can short-circuit safely; keep it on normal codegen for now.
  const designSource = hasFollowUpBase && previousVersionId
    ? existingVersionsForChat.find((version) =>
        version.id === previousVersionId && version.chat_id === chatId &&
        version.files_revision === previousFilesRevision,
      )
    : undefined;
  const designMessage = designSource?.message_id
    ? engineChat.messages.find((entry) =>
        entry.id === designSource.message_id && entry.chat_id === chatId && entry.role === "assistant",
      )
    : undefined;
  const priorDesignPlan = designSource?.message_id === null && designSource.lifecycle_stage === "integrations" &&
      previousFilesRevision
    ? await import("@/lib/db/chat-repository/versions")
      .then(({ readStoredVersionDesignPlan }) => readStoredVersionDesignPlan(chatId, designSource.id, previousFilesRevision))
    : designMessage && designSource ? readVersionDesignPlan(designMessage.ui_parts, designSource.id) : null;
  if (params.acceptedRegistryBlock && priorDesignPlan?.revision !== params.acceptedRegistryBlock.choice.planRevision) {
    throw new Error("Sparad designplan för menyvalet saknas.");
  }
  const orchestrationInput = buildFollowUpOrchestrationInput({
    mode: "codegen",
    optimizedMessage,
    message: followUpIntentMessage,
    originalCustomerPrompt: params.originalCustomerPrompt,
    customerIntent: params.customerIntent,
    interpretationCandidate: params.interpretationCandidate,
    interpretationExempt: params.interpretationExempt,
    priorDesignPlan,
    buildIntent: engineIntent,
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
    additionalDossierCapabilities: f3ApprovedDossierCapabilities,
    // Codex P1 (#445): keep the approved provider identity through
    // sibling selection — the approval text has no provider keyword.
    // Durable (fix 5a): includes the persisted-approval fallback when
    // the marker itself carried zero providers.
    approvedProviders:
      f3ApprovalBuildRound && f3EffectiveApprovedProviders.length > 0
        ? f3EffectiveApprovedProviders
        : null,
    orchestrationSnapshot: engineChat.orchestration_snapshot as Record<string, unknown> | null,
    // Q5a + MB-3: budget scales to the generator-phase model's context
    // window (Opus 4.8 on the anthropic tier), not the tier build-default.
    engineModelId: generatorModel,
    snapshotVariantId,
    customInstructions: trimmedSystem || undefined,
    businessFacts,
    chatId,
    priorQualityTarget,
    requestKind: requestKindResult?.kind ?? null,
    configuredEnvKeys,
    tier3BuildSpec: fileDerivedTier3BuildSpec,
  });
  const orchestrationStartedAt = Date.now();
  const order = params.confirmedHeroOrder;
  if (order) orchestrationInput.confirmedHeroCorrection = order.choice;
  // The customer's chosen block is the order: catalog browsing would invite the
  // generator to pick another one.
  const orchestrationBase = await (params.acceptedRegistryBlock || params.registryReferenceOrder
    ? resolveOrchestrationBase(orchestrationInput, { includeRemoteUiRecipes: false })
    : resolveOrchestrationBase(orchestrationInput));
  if (params.acceptedRegistryBlock && priorDesignPlan) orchestrationBase.buildSpec.designPlan = priorDesignPlan;
  debugLog("orchestration", "Follow-up orchestration base resolved", {
    chatId,
    durationMs: Date.now() - orchestrationStartedAt,
    qualityTarget: orchestrationBase.buildSpec.qualityTarget,
    contextPolicy: orchestrationBase.buildSpec.contextPolicy,
    scaffoldId: orchestrationBase.resolvedScaffold?.id ?? null,
    serializeMode: orchestrationBase.serializeMode,
    routeCount: orchestrationBase.routePlan.routes.length,
    requestKind: requestKindResult?.kind ?? null,
  });
  devLogAppend("in-progress", {
    type: "orchestration.resolved",
    chatId,
    scaffoldId: orchestrationBase.resolvedScaffold?.id ?? null,
    serializeMode: orchestrationBase.serializeMode,
    qualityTarget: orchestrationBase.buildSpec.qualityTarget,
    contextPolicy: orchestrationBase.buildSpec.contextPolicy,
  });
  const { resolvedScaffold, preGenerationContracts } = orchestrationBase;
  devLogAppend("in-progress", {
    type: "contracts.inferred",
    chatId,
    dataMode: preGenerationContracts.contracts.dataMode,
    databaseProvider: preGenerationContracts.contracts.databaseProvider ?? null,
    authProvider: preGenerationContracts.contracts.authProvider ?? null,
    paymentProvider: preGenerationContracts.contracts.paymentProvider ?? null,
    integrations: preGenerationContracts.contracts.integrations.map((entry) => entry.provider),
    envVars: preGenerationContracts.contracts.envVars.map((entry) => entry.key),
    unresolvedDecisions: preGenerationContracts.unresolvedDecisions.map((entry) => entry.kind),
  });

  const chatHistory = buildBoundedChatHistory(engineChat.messages);

  debugLog("build", "Follow-up chat stream request", {
    chatId,
    buildProfileId,
    buildProfileLabel: MODEL_LABELS[resolvedModelTier],
    internalModelSelection: resolvedModelTier,
    enginePath: "own-engine",
    engineModel: canonicalModelIdToOwnModelId(resolvedModelTier),
    promptLength: optimizedMessage.length,
    originalPromptLength: message.length,
    attachments: requestAttachments.length,
    thinking: resolvedThinking,
    imageGenerations: resolvedImageGenerations,
    promptStrategy: promptOrchestration.strategyMeta.strategy,
    promptType: promptOrchestration.strategyMeta.promptType,
  });
  debugLog("engine", "Own engine model resolved", {
    resolvedModelTier,
    engineModel,
    generatorModel,
    fallback: false,
  });
  devLogStartGeneration({
    message: optimizedMessage,
    modelId: resolvedModelId,
    thinking: resolvedThinking,
    imageGenerations: resolvedImageGenerations,
    projectId: engineChat.project_id ?? undefined,
    slug: metaBuildMethod || metaBuildIntent || undefined,
    chatId,
    generationKind: "followup",
  });
  devLogAppend("in-progress", {
    type: "comm.request.followup",
    chatId,
    modelId: resolvedModelId,
    modelTier: resolvedModelTier,
    buildProfileId,
    buildProfileLabel: MODEL_LABELS[resolvedModelTier],
    buildIntent: metaBuildIntent,
    buildMethod: metaBuildMethod,
    message: optimizedMessage,
    // P26: also surface the raw user message (truncated to 500 chars)
    // so devs can see exactly what the user typed without scrolling
    // through the wrapped optimizedMessage. Bekräftar samtidigt att
    // LLM:en faktiskt får råa intentet — det ligger sist i
    // optimizedMessage under rubriken "Begärda ändringar".
    rawMessage: message.length > 500 ? `${message.slice(0, 500)}…` : message,
    rawMessageLength: message.length,
    slug: metaBuildMethod || metaBuildIntent || undefined,
    promptType: promptOrchestration.strategyMeta.promptType,
    // Plan 03 (short): observability/backoffice can now filter
    // auto-repair passes out of follow-up statistics by reading
    // `promptSource` directly from the comm.request.followup row.
    promptSource: promptOrchestration.strategyMeta.promptSource,
    promptStrategy: promptOrchestration.strategyMeta.strategy,
    promptBudgetTarget: promptOrchestration.strategyMeta.budgetTarget,
    originalLength: promptOrchestration.strategyMeta.originalLength,
    optimizedLength: promptOrchestration.strategyMeta.optimizedLength,
    reductionRatio: promptOrchestration.strategyMeta.reductionRatio,
    strategyReason: promptOrchestration.strategyMeta.reason,
    attachmentsCount: requestAttachments.length,
    thinking: resolvedThinking,
    imageGenerations: resolvedImageGenerations,
    followUpIntent,
    baseVersionId: metaEngineBaseVersionId,
    // OpenClaw prepared-prompt fast lane: additive skip marker on the
    // EXISTING follow-up request event (no new signal surface) so the
    // timeline shows that the delta-brief pass was skipped and why.
    ...(deltaBriefSkipReason ? { briefSkipReason: deltaBriefSkipReason } : {}),
  });
  // Persist scaffold only when this round actually generates. Imported-repo
  // chats never persist a scaffold id — the repo is the project, and a pinned
  // scaffold would poison every later follow-up.
  if (
    resolvedScaffold &&
    !importedRepoMode &&
    (!persistedScaffoldId || ignorePersistedScaffoldForMatch)
  ) {
    try {
      await chatRepo.updateChatScaffoldId(chatId, resolvedScaffold.id);
    } catch {
      /* best-effort persist */
    }
  }
  const finalizePromptStartedAt = Date.now();
  const finalized = await finalizeOrchestrationPrompts(orchestrationBase, orchestrationInput);
  const { engineSystemPrompt } = finalized;
  debugLog("orchestration", "Follow-up system prompt finalized", {
    chatId,
    durationMs: Date.now() - finalizePromptStartedAt,
    routeCount: orchestrationBase.routePlan.routes.length,
    qualityTarget: orchestrationBase.buildSpec.qualityTarget,
    contextPolicy: orchestrationBase.buildSpec.contextPolicy,
    scaffoldVariant: finalized.variantId,
  });
  if (finalized.variantId) {
    devLogAppend("in-progress", {
      type: "orchestration.styleDirection",
      chatId,
      styleDirection: finalized.variantId,
    });
  }
  const generationInputPackage = buildGenerationInputPackage(
    orchestrationBase,
    {
      ...orchestrationInput,
      confirmedHeroOrder: order,
      materializeImages: params.materializeImages === true && versionsQuerySucceeded && !importedRepoMode,
      imageGenerations: resolvedImageGenerations,
    },
    finalized,
  );
  if (params.acceptedRegistryBlock) generationInputPackage.acceptedRegistryBlock = params.acceptedRegistryBlock;
  // FOTO: only the campaign's first-build phase sets these (server-only meta).
  // Its draft's opening leads, so finalize orders no AI image for it, and the
  // version carries a photo draft's photo files.
  if (!hasFollowUpBase && parsedMeta.campaignFirstBuild) {
    generationInputPackage.campaignFirstBuild = true;
    if (parsedMeta.campaignEffects) generationInputPackage.campaignEffects = parsedMeta.campaignEffects;
    if (parsedMeta.campaignDraftPhotos?.length) generationInputPackage.campaignDraftPhotos = parsedMeta.campaignDraftPhotos;
  }
  writeOrchestrationDynamicDump(generationInputPackage);
  dumpOwnEngineCodegenFromFullSystem(engineSystemPrompt, {
    route: "POST /api/engine/chats/[chatId]/stream",
    planMode: false,
  });
  const promptLengths = getSystemPromptLengths(engineSystemPrompt);
  debugLog("prompt-cache", "System prompt lengths", promptLengths);

  const marketOrder = parsedMeta.lifecycleStage === "integrations" && designSource &&
    designSource.id === f3ResolvedBaseVersionId
    ? pendingMarketDataOrder(engineChat.messages, designSource, previousFiles, engineChat.quick_edit_version_ids)
    : undefined;
  const marketTask = marketOrder && [
    "Build the live market-data integration in the selected design's customer order:",
    JSON.stringify(marketOrder),
    "Wire a documented provider to the displayed quotes and charts. Keep provider credentials server-side. Show the provider timestamp and label unavailable, delayed or demo data accurately. Use the existing integration setup for any required key.",
  ].join("\n");
  const promptForLlm = [versionContext, optimizedMessage, marketTask].filter(Boolean).join("\n\n");
  const { compressed, urlMap } = compressUrls(promptForLlm);
  const enginePrompt = order
    ? `${compressed}\n\n${describeInitHero(order.choice)}`
    : compressed;
  const generatorThinking = resolvePhaseThinking(resolvedModelTier, "generator");
  const effectiveGeneratorThinking = resolvedThinking && generatorThinking.thinking;
  // Preview prewarm (FEATURES.previewPrewarm, default OFF): fire ONLY here,
  // where real codegen is about to start — every non-generating early
  // return (plan mode, contract clarification, 409 guard, credit gate) is
  // already behind us, so a plan-only/clarification-only request never
  // boots a VM or burns the dedup slot. Gated on a CONFIRMED-empty version
  // query (`versionsQuerySucceeded`): a follow-up whose lookup merely
  // threw is never mistaken for a new chat (that would restart its warm
  // workspace). The primary init flow is prewarmed in
  // create-chat-stream-post.ts; this covers the versionless first
  // generation (e.g. after the create-path contract-gate). Fire-and-forget
  // + self-gating (flag / tier-2 / dedup). `hasFollowUpBase` is the
  // authoritative file-backed guard; even an inconsistent empty version
  // list must not prewarm an established follow-up workspace. Pass the
  // dossiers orchestration already selected so the skeleton's `package.json`
  // is the baseline plus their manifest dependencies.
  if (!hasFollowUpBase && versionsQuerySucceeded && existingVersionsForChat.length === 0) {
    void prewarmPreviewSession(chatId, {
      leaseKey: prewarmLeaseKey,
      selectedDossierIds: orchestrationBase.dossierSelection?.selected.map((selected) => selected.entry.id) ?? [],
    });
  }
  const engineStream = createOwnEnginePipelineAndGenerationStream({
    onGenerationStarted: params.onGenerationStarted,
    onOurFault: params.onOurFault,
    onUnbilledWithoutVersion: params.onUnbilledWithoutVersion,
    onConfirmedNoArtifact: params.onConfirmedNoArtifact,
    onCompleted: params.onCompleted,
    requestDeadlineEpochMs: promptStartedAt + Math.min(
      getAiModelsManifest().routeTimeouts.engineRouteMaxDurationSeconds.default,
      ENGINE_ROUTE_MAX_DURATION_SECONDS,
    ) * 1000,
    chatId,
    resolvedTier: resolvedModelTier,
    // Integration tools (`requestEnvVar`, `suggestIntegration`) are
    // only useful in F3 ("bygg integrationer") where the user is
    // wiring real keys. Stays off in F2 follow-ups so design-iteration
    // chats never surface env-var prompts. P2 F3-loop (åtgärd 1a):
    // ALSO off in the F3 APPROVAL round — the proposal phase is over,
    // and leaving the tools in let the model re-propose instead of
    // building (prod chat fa6515bc: three approval rounds, zero code).
    includeIntegrationSignals:
      parsedMeta.lifecycleStage === "integrations" && !f3ApprovalBuildRound,
    pipeline: {
      prompt: enginePrompt,
      systemPrompt: engineSystemPrompt,
      model: generatorModel,
      chatHistory,
      thinking: effectiveGeneratorThinking,
      abortSignal: generationAbortSignal(req),
      maxSteps: resolveOwnEngineMaxSteps({
        buildSpec: orchestrationBase.buildSpec,
        userMessage: followUpIntentMessage,
        isFollowUp: hasFollowUpBase,
      }),
      referenceAttachments: [
        // The campaign draft's picture when it leads the first build; then the
        // template picture is not resolved (`campaignDraftLeads` in orchestration).
        ...campaignDraftReferenceAttachments(parsedMeta),
        ...finalized.variantTemplateReferenceAttachments,
        ...requestAttachments,
      ],
    },
    meta: buildOwnEngineGenerationStreamMeta({
      routeVariant: "follow-up",
      engineModel: generatorModel,
      resolvedModelTier,
      buildProfileId,
      buildProfileLabel: MODEL_LABELS[resolvedModelTier],
      resolvedThinking: effectiveGeneratorThinking,
      resolvedImageGenerations,
      strategyMeta: promptOrchestration.strategyMeta,
      orchestrationBase,
      buildSpec: orchestrationBase.buildSpec,
      engineSystemPromptLength: engineSystemPrompt.length,
      metaBriefApplied: Boolean(metaBrief) || hasPersistedBrief,
      metaBrief: metaBrief ? generationInputPackage.brief : null,
      customInstructionsLength: trimmedSystem?.length ?? 0,
      scaffoldId: resolvedScaffold?.id ?? null,
      variantId: finalized.variantId,
      variantSelection: finalized.variantSelection,
      variantTemplateId: finalized.variantTemplateId,
      sources: finalized.sources,
      dynamicContextPruning: finalized.dynamicContextPruning,
    }),
    engineModel: generatorModel,
    optimizedMessage,
    rawPrompt: params.originalCustomerPrompt ?? followUpIntentMessage,
    engineIntent,
    generationInput: generationInputPackage,
    urlMap,
    commitCredits: commitCreditsOnce,
    previousFiles: hasFollowUpBase ? previousFiles : undefined,
    previousVersionId: hasFollowUpBase ? (previousVersionId ?? null) : null,
    previousFilesRevision: hasFollowUpBase ? previousFilesRevision : null,
    previousSelectedDossierEnvKeys: hasFollowUpBase
      ? previousSelectedDossierEnvKeys
      : undefined,
    targetVersionId:
      metaPromptSourceKind === "autofix" && metaEngineBaseVersionId
        ? metaEngineBaseVersionId
        : undefined,
    // Lineage from the SAME resolution as the gate/build base (Codex P2 on
    // #352): a direct F3 caller sending only `parentVersionId` is gated and
    // built against preferred — persisting the raw client id would record a
    // parent that never was the build base. Falls back to the client id only
    // if the gate did not resolve a base (defensive; the gate fails closed).
    lifecycleParentVersionId:
      parsedMeta.lifecycleStage === "integrations"
        ? (f3ResolvedBaseVersionId ?? parsedMeta.parentVersionId)
        : null,
    // P2 F3-loop (åtgärd 3): forward the marker's tool-only round
    // counter so a repeated tool-only outcome escalates (round 2 →
    // closure-offering question; round 3 → terminal close, no marker).
    f3PriorToolOnlyRounds:
      f3ApprovalBuildRound && f3ContinuationDecision
        ? f3ContinuationDecision.markerToolOnlyRounds
        : 0,
    // Bugbot HIGH (PR #383): a SILENT approval round signals no
    // providers itself — forward the consumed marker's providers so
    // the re-persisted marker keeps its provider→dossier mapping for
    // the next retry-approval.
    f3PriorSuggestedProviders:
      f3ApprovalBuildRound && f3ContinuationDecision
        ? f3ContinuationDecision.markerSuggestedProviders
        : null,
    f3PriorRequestedEnvKeys:
      f3ApprovalBuildRound && f3ContinuationDecision
        ? f3ContinuationDecision.markerRequestedEnvKeys
        : null,
  });

  return buildEngineStreamResponse({
    engineStream,
    req,
    promptStartedAt,
    kind: "followup",
    attachSessionCookie,
    chatId,
  });
}
