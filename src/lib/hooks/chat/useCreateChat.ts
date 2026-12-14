import { useCallback, useRef, useState } from "react";
import { announceBuildBusy, announceStalledBuild, bindPendingBuildChat, buildRequestIntent, ConfirmedBuildFailure, dismissBuildRetry, finishBuildRequest, isBuildRequestPending, isDefiniteBuildRejection, pendingBuildRequest, followReplayedBuildRequest, requestBuildStop, resolveStalledBuildRequest, restorePendingBuildChoices, STALLED_BUILD_MESSAGES, startBuildCheck } from "./build-request";
import { toast } from "sonner";
import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  getCurrentInitBuildChoices,
  readInitCompositionChoices,
  resetInitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { applyBriefColorPalette } from "@/lib/builder/brief-build-choices";
import { getThemeColors, normalizeDesignTheme, resolveThemePalette } from "@/lib/builder/theme-presets";
import { appendStreamWarning, splitTrailingStreamWarning } from "@/lib/builder/stream-warning";
import { normalizePlanArtifact } from "@/lib/gen/plan/schema";
import { isCompatibilityShimPreviewUrl } from "@/lib/gen/preview/legacy/compatibility-shim";
import { MODEL_LABELS, canonicalizeModelId, canonicalModelIdToOwnModelId, getBuildProfileId } from "@/lib/models/catalog";
import { debugLog } from "@/lib/utils/debug";
import type { MessageOptions, ChatMessagingParams, RetryBuildRef } from "./types";
import { dispatchBuilderVersionSaved } from "@/lib/builder/builder-version-saved-event";
import {
  appendAttachmentPrompt,
  appendModelInfoPart,
  appendPromptStrategyPart,
  resolveDeepBriefModelInfoFields,
  resolveDeepBriefVisibilityFields,
  buildApiErrorMessage,
  isSajtmaskinAuthRequired,
  buildCreateChatKey,
  clearCreateChatLock,
  CREATE_CHAT_CONNECTION_BROKEN_MESSAGE,
  getActiveCreateChatLock,
  isAbortLikeError,
  isBrokenStream,
  isBuildCancelled,
  isClientInitiatedAbort,
  isInsufficientCreditsRefusal,
  isNetworkError,
  isStreamStalled,
  updateCreateChatLockChatId,
  writeCreateChatLock,
} from "./helpers";
import { handleSseStream } from "./stream-handlers";
import { SITE_SAVED_TOAST_OPTIONS, SITE_SAVED_TOAST_TITLE } from "./site-saved-toast";
import { ENGINE_CHATS_API_PREFIX } from "@/lib/api/engine-chats-path";
import { resolveInboundPreviewUrl } from "@/lib/api/preview-url-contract";
import {
  clearPendingBuilderDraft,
  pendingInitDraftChoices,
  savePendingBuilderDraft,
  serializeAttachmentUrls,
} from "@/lib/builder/pending-builder-draft";
import { reportPreparationStartRefusal } from "@/lib/builder/preparation/preparation-session";

/** The project's chat (`project-restore` reads the same route), or null. Never throws. */
async function readProjectChatId(projectId: string, signal: AbortSignal): Promise<string | null> {
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/chat`, { signal });
    if (!response.ok) return null;
    const data = (await response.json()) as { chatId?: unknown };
    return typeof data.chatId === "string" && data.chatId.trim() ? data.chatId : null;
  } catch {
    return null;
  }
}

export function useCreateChat(
  params: ChatMessagingParams,
  deps: {
    buildBuilderParams: (entries: Record<string, string | null | undefined>) => URLSearchParams;
    streamAbortRef: React.MutableRefObject<AbortController | null>;
    lastSentSystemPromptRef: React.MutableRefObject<string | null>;
    startStreamSafetyTimer: () => void;
    touchStreamSafetyTimer: () => void;
    clearStreamSafetyTimer: () => void;
    /** The public send or create, for a toast's «Försök igen» after a given-up build. */
    retryBuildRef?: RetryBuildRef;
  },
) {
  const {
    chatId: _chatId,
    setChatId,
    onChatCreated,
    chatIdParam,
    router,
    appProjectId,
    linkedProjectId,
    selectedModelTier,
    customerModelTier,
    enableImageGenerations,
    enableImageMaterialization = false,
    blobMediaPreference,
    imageGenerationPreference,
    scaffoldSelectionChangedRef,
    enableThinking,
    chatPrivacy,
    designThemePreset,
    systemPrompt,
    promptAssistModel,
    promptAssistDeep,
    buildIntent,
    setBuildIntent,
    buildMethod,
    scaffoldMode,
    scaffoldId,
    themeColors,
    pendingBriefRef,
    promptHandoffId,
    isAuditHandoff = false,
    auditHandoffDomain,
    mutateVersions,
    setCurrentPreviewUrl,
    setPreviewBuildError,
    setPreviewProdBuild,
    setPreviewPending,
    applyPreviewHandoff,
    onVersionStatusRefresh,
    onGenerationComplete,
    onPreviewSessionMeta,
    onLinkedProjectId,
    setMessages,
    resetBeforeCreateChat,
    isAuthReady,
    isAuthenticated,
    onAuthRequired,
    onCreditsRequired,
  } = params;

  const {
    buildBuilderParams,
    streamAbortRef,
    lastSentSystemPromptRef,
    startStreamSafetyTimer,
    touchStreamSafetyTimer,
    clearStreamSafetyTimer,
    retryBuildRef,
  } = deps;

  const [isCreatingChat, setIsCreatingChat] = useState(false);
  const createChatInFlightRef = useRef(false);
  const pendingCreateKeyRef = useRef<string | null>(null);

  const createNewChat = useCallback(
    async (initialMessage: string, options: MessageOptions = {}, systemPromptOverride?: string,
      onVersionSaved?: (id: string) => void) => {
      if (isCreatingChat || createChatInFlightRef.current) return false;
      if (!initialMessage?.trim()) {
        toast.error("Please enter a message to start a new chat");
        return false;
      }
      // A new send makes an older failure's «Försök igen» stale.
      dismissBuildRetry();
      if (isAuthReady && isAuthenticated === false) {
        savePendingBuilderDraft({
          text: initialMessage,
          attachmentUrls: serializeAttachmentUrls(options.attachments),
          ...pendingInitDraftChoices(customerModelTier),
        });
        onAuthRequired?.("generation");
        return false;
      }

      const baseSystemPrompt = systemPromptOverride ?? systemPrompt;
      const baseScaffoldMode = options.scaffoldModeOverride ?? scaffoldMode;
      const baseScaffoldId = options.scaffoldIdOverride ?? scaffoldId;
      const orderScope = `${appProjectId ?? linkedProjectId ?? "new-chat"}:new`;
      const orderControls = { selectedModelTier, enableImageGenerations, enableImageMaterialization, enableThinking,
        systemPrompt: baseSystemPrompt?.trim() || undefined, designThemePreset, themeColors, scaffoldMode, scaffoldId, buildMethod, promptHandoffId, promptAssistModel,
        ...(blobMediaPreference !== undefined && { blobMediaPreference }),
        ...(imageGenerationPreference !== undefined && { imageGenerationPreference }) };
      const recovery = restorePendingBuildChoices(orderScope, initialMessage, options, orderControls, undefined,
        { projectId: appProjectId, scaffoldSelectionChanged: scaffoldSelectionChangedRef?.current });

      // Byggval (init controls): strukturerade signaler för denna skapning,
      // lästa från den delade storen (samma källa som panelens UI-state).
      // Sajttypsvalet blir manuellt scaffold-val ENDAST när varken explicit
      // override eller header-valet redan pekat ut en scaffold — prioritet:
      // explicit override > header-manual > Byggval > auto.
      const activeInitChoices = getCurrentInitBuildChoices();
      const initChoicesMeta = buildInitBuildChoicesMeta(activeInitChoices);
      // Auto surfaces depend on the final server-side variant. The three
      // chosen brand colors are already known, as are surfaces for a pinned mode.
      const initTheme = normalizeDesignTheme(designThemePreset);
      const palette = initChoicesMeta.colorModeHint
        ? resolveThemePalette(initTheme, initChoicesMeta.colorModeHint)
        : getThemeColors(initTheme);
      const requestBrief = applyBriefColorPalette(pendingBriefRef?.current ?? null, palette ?? themeColors ?? null);
      // Komplexitet går strukturerat (meta.complexityHint → BuildSpec) OCH
      // som sektionsdirektiv; färgläge/ton saknar pipeline-fält och åker som
      // svenska direktiv i custom-instructions-kanalen (body.system →
      // customInstructions → dynamic context) — aldrig i chattens input.
      const initChoicesInstructions = buildInitBuildChoicesInstructions(activeInitChoices);
      const effectiveSystemPrompt = [baseSystemPrompt?.trim(), initChoicesInstructions]
        .filter(Boolean)
        .join("\n\n");
      let effectiveScaffoldMode = baseScaffoldMode;
      let effectiveScaffoldId = baseScaffoldId;
      if (
        initChoicesMeta.scaffoldId &&
        (baseScaffoldMode ?? "auto") === "auto" &&
        !baseScaffoldId
      ) {
        effectiveScaffoldMode = "manual";
        effectiveScaffoldId = initChoicesMeta.scaffoldId;
      }
      // Byggval's Hemsida/App choice is a deliberate act and outranks the intent
      // derived from the landing entry the user happened to arrive through.
      const effectiveBuildIntent = initChoicesMeta.buildIntent ?? buildIntent;
      // Persist into builder state + URL so follow-ups keep the same intent.
      // Without this, auth-pages (allowed for both) can flip back to website.
      if (
        initChoicesMeta.buildIntentExplicit &&
        (effectiveBuildIntent === "website" || effectiveBuildIntent === "app")
      ) {
        setBuildIntent?.(effectiveBuildIntent);
      }

      const guidedHandoffId = promptHandoffId?.startsWith("guided_") ? promptHandoffId : null;
      // L5b PR M: a start from the confirmed build basis has one key per
      // project and revision, like the guided start's.
      const preparedRevision = options.preparation?.revision ?? null;
      const createKey = guidedHandoffId ? `guided:${appProjectId}:${guidedHandoffId}`
        : preparedRevision !== null ? `prep:${appProjectId}:${preparedRevision}` : buildCreateChatKey(
        initialMessage,
        options,
        selectedModelTier,
        enableImageGenerations,
        effectiveSystemPrompt,
        {
          scaffoldMode: effectiveScaffoldMode,
          scaffoldId: effectiveScaffoldId,
          buildMethod,
          buildIntent: effectiveBuildIntent,
          buildIntentExplicit: Boolean(initChoicesMeta.buildIntentExplicit),
          planMode: options.planMode,
          promptAssistModel,
          promptAssistDeep,
          ...readInitCompositionChoices(initChoicesMeta),
          // Byggval-hints skiljer jobb åt även när text/system är identiska.
          pageCountHint: initChoicesMeta.pageCountHint ?? null,
          styleKeywordsHint: initChoicesMeta.styleKeywordsHint ?? null,
          styleChoiceHint: initChoicesMeta.styleChoiceHint ?? null,
          toneKeywordsHint: initChoicesMeta.toneKeywordsHint ?? null,
          colorModeHint: initChoicesMeta.colorModeHint ?? null,
        },
      );
      // A duplicated tab inherits sessionStorage. Let the server reopen the bound guided chat.
      const existingLock = guidedHandoffId ? null : getActiveCreateChatLock(createKey);
      if (existingLock) {
        if (existingLock.chatId) {
          setChatId(existingLock.chatId);
          if (chatIdParam !== existingLock.chatId) {
            const p = buildBuilderParams({
              chatId: existingLock.chatId,
              project: appProjectId ?? undefined,
              buildIntent: effectiveBuildIntent,
            });
            router.replace(`/builder?${p.toString()}`);
          }
          toast.success("Återansluter till pågående skapning");
          // Ingen store-reset här: den URSPRUNGLIGA skapningen läste storen
          // synkront och äger livscykeln — den nollställer själv när (och
          // bara när) den gav en riktig artefakt. En eager reset vid
          // reconnect kunde annars tömma valen medan originalet fortfarande
          // streamar eller slutade tomt.
        } else {
          toast("En skapning med samma prompt pågår redan. Vänta en stund och försök igen.");
        }
        return false;
      }

      pendingCreateKeyRef.current = createKey;
      writeCreateChatLock({ key: createKey, createdAt: Date.now() });
      createChatInFlightRef.current = true;
      resetBeforeCreateChat();

      const now = Date.now();
      const createdAt = new Date(now).toISOString();
      const userMessageId = `user-${now}`;
      const assistantMessageId = `assistant-${now}`;
      const canonicalTier = canonicalizeModelId(selectedModelTier) ?? "max";
      let createdChatId: string | null = null;
      let pendingOrder: ReturnType<typeof pendingBuildRequest> | undefined;
      const setCreatedChatId = (id: string | null) => {
        createdChatId = id;
        if (id && pendingOrder) bindPendingBuildChat(pendingOrder.scope, pendingOrder.id, id);
        if (id) onChatCreated?.(id, { modelTier: canonicalTier, imageGenerations: enableImageGenerations });
        setChatId(id);
      };
      const engineModel = canonicalModelIdToOwnModelId(canonicalTier);
      const buildProfileId = getBuildProfileId(canonicalTier);

      debugLog("AI", "Create chat requested", {
        messageLength: initialMessage.length,
        attachments: options.attachments?.length ?? 0,
        imageGenerations: enableImageGenerations,
        buildProfile: MODEL_LABELS[canonicalTier],
        buildProfileId,
        internalModelSelection: canonicalTier,
        engine: engineModel,
        systemPromptProvided: Boolean(effectiveSystemPrompt?.trim()),
      });

      setMessages([
        {
          id: userMessageId,
          createdAt,
          role: "user",
          content: initialMessage,
          uiParts: isAuditHandoff
            ? [
                {
                  type: "prompt-source",
                  sourceKind: "audit",
                  domain: auditHandoffDomain ?? null,
                },
              ]
            : buildMethod === "kostnadsfri" && promptHandoffId
              ? [{ type: "prompt-source", sourceKind: "kostnadsfri" }]
              : undefined,
        },
        {
          id: assistantMessageId,
          createdAt,
          role: "assistant",
          content: "",
          thinking: "",
          isStreaming: true,
          uiParts: [],
        },
      ]);
      setIsCreatingChat(true);

      // Snapshot taken when the request is CONSTRUCTED (promptMeta.brief).
      // `pendingBriefRef` is mutable and cleared on success, so reading it
      // again when the response arrives can label the turn from another state
      // (pr-ai-review F-b8b873f9385a on PR #1048).
      let requestIncludedBrief = false;

      // Returns whether a version was persisted — Byggval resets only then.
      const handleNonStreamingCreate = async (
        data: Record<string, unknown>,
      ): Promise<{ hasRecoveredArtifact: boolean; versionId: string | null }> => {
        const meta =
          data?.meta && typeof data.meta === "object"
            ? (data.meta as Record<string, unknown>)
            : null;
        const briefUsedThisTurn = requestIncludedBrief || meta?.briefApplied === true;
        const deepBrief = resolveDeepBriefModelInfoFields({
          isInitTurn: true,
          briefUsedThisTurn,
          promptAssistModel,
          promptAssistDeep,
        });
        const deepBriefVisibility = resolveDeepBriefVisibilityFields({
          briefUsedThisTurn,
          meta,
          initBrief: requestBrief,
        });
        appendModelInfoPart(setMessages, assistantMessageId, {
          modelId:
            (typeof meta?.modelId === "string" && meta?.modelId) || engineModel || null,
          modelTier:
            (typeof meta?.modelTier === "string" && meta?.modelTier) || selectedModelTier || null,
          buildProfileId:
            typeof meta?.buildProfileId === "string" ? (meta.buildProfileId as string) : null,
          buildProfileLabel:
            typeof meta?.buildProfileLabel === "string" ? (meta.buildProfileLabel as string) : null,
          enginePath: typeof meta?.enginePath === "string" ? (meta.enginePath as string) : null,
          thinking: typeof meta?.thinking === "boolean" ? (meta.thinking as boolean) : null,
          imageGenerations:
            typeof meta?.imageGenerations === "boolean"
              ? (meta.imageGenerations as boolean)
              : null,
          chatPrivacy: typeof meta?.chatPrivacy === "string" ? (meta.chatPrivacy as string) : null,
          promptAssistProvider: deepBrief.promptAssistProvider,
          promptAssistModel: deepBrief.promptAssistModel,
          promptAssistDeep: deepBrief.promptAssistDeep,
          deepBriefReasoning: deepBriefVisibility.deepBriefReasoning,
          deepBriefBlueprint: deepBriefVisibility.deepBriefBlueprint,
          deepBriefAssumptions: deepBriefVisibility.deepBriefAssumptions,
          mutedCapabilityLabels: Array.isArray(meta?.mutedCapabilityLabels)
            ? (meta.mutedCapabilityLabels as string[])
            : null,
          fileEvidenceCapabilities: Array.isArray(meta?.fileEvidenceCapabilities)
            ? (meta.fileEvidenceCapabilities as string[])
            : null,
          contractDataMode:
            typeof meta?.contractDataMode === "string" ? (meta.contractDataMode as string) : null,
          contractDatabaseProvider:
            typeof meta?.contractDatabaseProvider === "string"
              ? (meta.contractDatabaseProvider as string)
              : null,
          contractAuthProvider:
            typeof meta?.contractAuthProvider === "string" ? (meta.contractAuthProvider as string) : null,
          contractPaymentProvider:
            typeof meta?.contractPaymentProvider === "string"
              ? (meta.contractPaymentProvider as string)
              : null,
          contractIntegrations:
            Array.isArray(meta?.contractIntegrations)
              ? (meta.contractIntegrations as Array<{ provider?: string; name?: string; status?: string; envVars?: string[] }>)
              : null,
          contractEnvVars:
            Array.isArray(meta?.contractEnvVars)
              ? (meta.contractEnvVars as Array<{ key?: string; reason?: string; required?: boolean }>)
              : null,
          unresolvedContractDecisions:
            Array.isArray(meta?.unresolvedContractDecisions)
              ? (meta.unresolvedContractDecisions as Array<{ kind?: string; reason?: string } | string>)
              : null,
        });
        const promptStrategy =
          meta?.promptStrategy === "direct" ||
          meta?.promptStrategy === "phase_plan_build_refine" ||
          meta?.promptStrategy === "preserved"
            ? meta.promptStrategy
            : null;
        const promptType =
          meta?.promptType === "audit" ||
          meta?.promptType === "wizard" ||
          meta?.promptType === "freeform" ||
          meta?.promptType === "template" ||
          meta?.promptType === "followup_general" ||
          meta?.promptType === "followup_technical" ||
          meta?.promptType === "unknown"
            ? meta.promptType
            : null;
        const promptBudgetTarget =
          typeof meta?.promptBudgetTarget === "number" ? (meta.promptBudgetTarget as number) : null;
        const promptOriginalLength =
          typeof meta?.promptOriginalLength === "number" ? (meta.promptOriginalLength as number) : null;
        const promptOptimizedLength =
          typeof meta?.promptOptimizedLength === "number" ? (meta.promptOptimizedLength as number) : null;
        if (promptStrategy && promptType && promptBudgetTarget !== null && promptOriginalLength !== null &&
          promptOptimizedLength !== null) {
          // Plan 03 (short): "user" | "auto_repair" — default to "user" so
          // legacy non-streaming responses without the field render as
          // user-driven follow-ups (the previous behaviour).
          const promptSource =
            meta?.promptSource === "auto_repair" ? "auto_repair" : "user";
          appendPromptStrategyPart(setMessages, assistantMessageId, {
            strategy: promptStrategy,
            promptType,
            promptSource,
            budgetTarget: promptBudgetTarget,
            originalLength: promptOriginalLength,
            optimizedLength: promptOptimizedLength,
            reductionRatio:
              typeof meta?.promptReductionRatio === "number" ? (meta.promptReductionRatio as number) : 0,
            reason: typeof meta?.promptStrategyReason === "string" ? (meta.promptStrategyReason as string) : "",
            phaseHints: [],
            complexityScore:
              typeof meta?.promptComplexityScore === "number" ? (meta.promptComplexityScore as number) : 0,
            wasChanged: promptOriginalLength !== promptOptimizedLength,
          });
        }
        const newChatId =
          data.id || data.chatId || (data.chat as Record<string, unknown>)?.id;
        const newLinkedProjectId =
          data.projectId || data.v0ProjectId || data.v0_project_id || null;
        const latestVersion = data.latestVersion as Record<string, unknown> | undefined;
        const resolvedVersionId =
          data.versionId || latestVersion?.id || latestVersion?.versionId || null;
        const previewPending =
          data?.previewPending === true ||
          latestVersion?.previewPending === true;
        const fromDual =
          resolveInboundPreviewUrl(data as { previewUrl?: unknown; demoUrl?: unknown }) ||
          resolveInboundPreviewUrl(latestVersion as { previewUrl?: unknown; demoUrl?: unknown } | undefined);
        const resolvedDemoUrl = fromDual || null;

        if (!newChatId) {
          throw new Error("No chat ID returned from API");
        }

        setCreatedChatId(String(newChatId));
        if (newLinkedProjectId) {
          onLinkedProjectId?.(String(newLinkedProjectId));
        }
        {
          const p = buildBuilderParams({
            chatId: String(newChatId),
            project: appProjectId ?? undefined,
            buildIntent: effectiveBuildIntent,
          });
          router.replace(`/builder?${p.toString()}`);
        }
        if (pendingCreateKeyRef.current) {
          updateCreateChatLockChatId(pendingCreateKeyRef.current, String(newChatId));
        }
        toast.success(SITE_SAVED_TOAST_TITLE, SITE_SAVED_TOAST_OPTIONS);

        if (resolvedDemoUrl) {
          if (applyPreviewHandoff) {
            applyPreviewHandoff({
              url: resolvedDemoUrl,
              versionId: resolvedVersionId ? String(resolvedVersionId) : null,
            });
          } else {
            setCurrentPreviewUrl(resolvedDemoUrl);
          }
        }
        setPreviewPending?.(previewPending);
        onGenerationComplete?.({
          chatId: String(newChatId),
          versionId: resolvedVersionId ? String(resolvedVersionId) : undefined,
          previewUrl: resolvedDemoUrl ?? undefined,
        });
        mutateVersions();
        onVersionStatusRefresh?.();

        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMessageId ? { ...m, isStreaming: false } : m)),
        );
        // Spegla SSE-vägens "riktig artefakt"-signal för empty-output-hantering,
        // men Byggval-reset styrs separat via version (se createProducedVersion).
        const planArtifact = normalizePlanArtifact(data.planArtifact);
        const hasPlanArtifact = Boolean(
          planArtifact && (planArtifact.steps.length > 0 || planArtifact.blockers.length > 0),
        );
        const canonicalDemoUrl =
          resolvedDemoUrl && !isCompatibilityShimPreviewUrl(resolvedDemoUrl)
            ? resolvedDemoUrl
            : null;
        return {
          hasRecoveredArtifact: Boolean(
            resolvedVersionId ||
              canonicalDemoUrl ||
              data.awaitingInput === true ||
              hasPlanArtifact,
          ),
          versionId: resolvedVersionId ? String(resolvedVersionId) : null,
        };
      };

      let requestBody: Record<string, unknown> | null = null;
      // Hoisted so the catch block can distinguish between client-initiated
      // aborts (we cancelled this controller) vs server/provider-initiated
      // aborts (controller still un-aborted but `fetch` rejected).
      let streamController: AbortController | null = null;
      // The server accepted the order and its stream began: from here a broken
      // connection is read from the receipt instead of reported as an error.
      let streamOpened = false;
      const releaseCreateState = () => {
        clearStreamSafetyTimer();
        pendingCreateKeyRef.current = null;
        clearCreateChatLock();
        createChatInFlightRef.current = false;
        setIsCreatingChat(false);
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMessageId ? { ...m, isStreaming: false } : m)),
        );
      };

      /**
       * The new chat's stream went silent and was given up, or its connection
       * broke. Release the create state at once and read, in the background,
       * what the order became in the chat the server already made. A new send,
       * Avbryt or leaving the chat ends the check.
       */
      const recoverStalledCreate = (order: { scope: string; id: string }) => {
        const showLine = (line: string) => setMessages((prev) => prev.map((m) => m.id === assistantMessageId
          ? { ...m, content: appendStreamWarning(splitTrailingStreamWarning(m.content ?? "").body, line), isStreaming: false }
          : m));
        releaseCreateState();
        const stalledChatId = createdChatId;
        // A new site is retried as a new site: a follow-up in the versionless
        // chat its failed build left behind would skip the brief and Byggval.
        const retry = { chatId: stalledChatId, run: () => retryBuildRef?.current?.({
          chatId: stalledChatId, message: initialMessage, options, newSite: true,
        }) };
        if (!stalledChatId) {
          // Nothing to read before the server named the chat; the kept order reconnects.
          showLine(announceStalledBuild("unresolved", retry));
          return;
        }
        const recovery = startBuildCheck();
        streamAbortRef.current = recovery;
        showLine(STALLED_BUILD_MESSAGES.checking);
        void resolveStalledBuildRequest(stalledChatId, order, recovery.signal, setMessages,
          () => showLine(STALLED_BUILD_MESSAGES.running))
          .then((outcome) => {
            mutateVersions();
            if (outcome.state !== "completed") {
              showLine(announceStalledBuild(outcome.state, retry));
              return;
            }
            clearPendingBuilderDraft();
            if (pendingBriefRef?.current) pendingBriefRef.current = null;
            const versionId = outcome.versionId;
            onGenerationComplete?.({ chatId: stalledChatId, ...(versionId && { versionId }) });
            if (!versionId) return;
            resetInitBuildChoices();
            onVersionSaved?.(versionId);
            dispatchBuilderVersionSaved({
              chatId: stalledChatId, versionId,
              actionId: options.buildOrder?.agentActionId ?? options.agentActionId,
              turnId: options.buildOrder?.agentCustomerTurnId ?? options.agentCustomerTurnId,
            });
          }, () => { /* A new send or Avbryt ended the check. */ })
          .finally(() => {
            if (streamAbortRef.current === recovery) streamAbortRef.current = null;
          });
      };

      try {
        // Deep Brief carries semantic expansion through meta.brief →
        // buildDynamicContext(). If it is absent, keep the raw user text;
        // Core Rules already carry the base constraints, so a mechanical
        // Prompt Assist wrapper would only add noise.
        const hasBrief = Boolean(requestBrief);
        const formattedMessage = initialMessage;
        debugLog("AI", "Prompt formatting result", {
          originalLength: initialMessage.length,
          finalLength: formattedMessage.length,
          changed: formattedMessage.trim() !== initialMessage.trim(),
          briefActive: hasBrief,
        });
        const finalMessage = appendAttachmentPrompt(
          formattedMessage,
          options.attachmentPrompt,
          options.attachments,
        );
        const thinkingForTier = enableThinking;
        const trimmedSystemPrompt = effectiveSystemPrompt?.trim();
        const promptMeta: Record<string, unknown> = {
          ...(options.buildOrder && { buildOrder: options.buildOrder }),
          ...readInitCompositionChoices(initChoicesMeta),
          promptOriginal: initialMessage,
          promptFormatted: formattedMessage,
          formattedChanged: formattedMessage.trim() !== initialMessage.trim(),
          promptLength: initialMessage.length,
          formattedLength: formattedMessage.length,
          attachmentsCount: options.attachments?.length ?? 0,
          isFirstPrompt: true,
        };
        if (promptAssistModel) promptMeta.promptAssistModel = promptAssistModel;
        if (typeof promptAssistDeep === "boolean") promptMeta.promptAssistDeep = promptAssistDeep;
        if (effectiveBuildIntent) promptMeta.buildIntent = effectiveBuildIntent;
        if (initChoicesMeta.buildIntentExplicit) promptMeta.buildIntentExplicit = true;
        if (buildMethod) promptMeta.buildMethod = buildMethod;
        if (effectiveScaffoldMode) promptMeta.scaffoldMode = effectiveScaffoldMode;
        if (effectiveScaffoldMode !== "off" && effectiveScaffoldId) {
          promptMeta.scaffoldId = effectiveScaffoldId;
        }
        if (appProjectId) promptMeta.appProjectId = appProjectId;
        if (designThemePreset && designThemePreset !== "off") promptMeta.designTheme = designThemePreset;
        if (themeColors) promptMeta.themeColors = themeColors;
        if (initChoicesMeta.pageCountHint) {
          promptMeta.pageCountHint = initChoicesMeta.pageCountHint;
        }
        if (initChoicesMeta.styleKeywordsHint?.length) {
          promptMeta.styleKeywordsHint = initChoicesMeta.styleKeywordsHint;
        }
        if (initChoicesMeta.styleChoiceHint) {
          promptMeta.styleChoiceHint = initChoicesMeta.styleChoiceHint;
        }
        if (initChoicesMeta.toneKeywordsHint?.length) {
          promptMeta.toneKeywordsHint = initChoicesMeta.toneKeywordsHint;
        }
        if (initChoicesMeta.colorModeHint) {
          promptMeta.colorModeHint = initChoicesMeta.colorModeHint;
        }
        if (initChoicesMeta.complexityHint) {
          promptMeta.complexityHint = initChoicesMeta.complexityHint;
        }
        if (options.planMode) promptMeta.planMode = true;
        else promptMeta.engineOperation = "build";
        if (options.promptSourceMeta && options.promptSourceMeta.sourceKind !== "f3-kick") {
          promptMeta.promptSourceKind = options.promptSourceMeta.sourceKind;
          promptMeta.promptSourceTechnical = options.promptSourceMeta.isTechnical;
          promptMeta.promptSourcePreservePayload = options.promptSourceMeta.preservePayload;
        }
        // The prepared start never carries a client brief: the server writes
        // one from the frozen revision (contract §6 p. 4, §8).
        if (requestBrief && preparedRevision === null) {
          promptMeta.brief = requestBrief;
          promptMeta.promptAssistDeep = true;
        }
        if (preparedRevision !== null) promptMeta.preparation = { revision: preparedRevision };
        if (promptHandoffId && (isAuditHandoff || buildMethod === "kostnadsfri" || guidedHandoffId)) {
          promptMeta.promptHandoffId = promptHandoffId;
        }
        requestIncludedBrief = Boolean(promptMeta.brief);
        promptMeta.modelId = engineModel;
        promptMeta.modelTier = selectedModelTier;
        promptMeta.modelTierId = canonicalTier;
        promptMeta.buildProfile = MODEL_LABELS[canonicalTier];
        promptMeta.buildProfileId = buildProfileId;

        requestBody = {
          message: finalMessage,
          modelId: selectedModelTier,
          thinking: thinkingForTier,
          imageGenerations: enableImageGenerations,
          materializeImages: enableImageMaterialization,
          chatPrivacy: chatPrivacy || "private",
          meta: promptMeta,
        };
        if (linkedProjectId) requestBody.projectId = linkedProjectId;
        if (trimmedSystemPrompt) {
          requestBody.system = trimmedSystemPrompt;
          lastSentSystemPromptRef.current = trimmedSystemPrompt;
        } else {
          lastSentSystemPromptRef.current = null;
        }
        if (options.attachments && options.attachments.length > 0) {
          requestBody.attachments = options.attachments;
        }

        streamAbortRef.current?.abort();
        streamController = new AbortController();
        streamAbortRef.current = streamController;
        startStreamSafetyTimer();

        const recoveredIntent = recovery && buildRequestIntent(initialMessage, { options, ...recovery.controls, buildIntent: effectiveBuildIntent });
        const intent = recovery && recoveredIntent === recovery.order.intent && isBuildRequestPending(recovery.order.scope, recovery.order.id)
          ? recovery.order.intent : buildRequestIntent(initialMessage, { options, ...orderControls, buildIntent: effectiveBuildIntent });
        const order = pendingBuildRequest(orderScope, intent, `${ENGINE_CHATS_API_PREFIX}/stream`, requestBody);
        pendingOrder = order;
        const response = await fetch(order.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-build-request-id": order.id },
          body: JSON.stringify(order.body),
          signal: streamController.signal,
        });
        streamController.signal.throwIfAborted();

        if (!response.ok) {
          let errorData: Record<string, unknown> | null = null;
          try {
            errorData = (await response.json()) as Record<string, unknown>;
          } catch {
            // ignore
          }
          streamController.signal.throwIfAborted();
          // L5b PR M: the server refused the start from the confirmed basis
          // (#2251). It wrote no receipt, so the order is done; the welcome's
          // panel opens again with the reason and offers the next step. An
          // already started build is offered as a link, never opened by itself:
          // a build the customer stopped holds the confirmation until it has
          // ended, and its chat is not where the customer wants to land.
          const preparationReason = preparedRevision === null ? null
            : typeof errorData?.reason === "string" && errorData.reason.startsWith("preparation_") ? errorData.reason
              : response.status === 404 ? "preparation_not_found" : null;
          if (preparationReason) {
            finishBuildRequest(orderScope, order.id);
            const startedChatId = preparationReason === "preparation_already_started" && appProjectId
              ? await readProjectChatId(appProjectId, streamController.signal) : null;
            streamController.signal.throwIfAborted();
            setMessages([]);
            reportPreparationStartRefusal({
              reason: preparationReason,
              message: typeof errorData?.message === "string" && errorData.message.trim()
                ? errorData.message : "Bygget kunde inte startas från byggunderlaget.",
              startedBy: typeof errorData?.startedBy === "string" ? errorData.startedBy : null,
              chatId: startedChatId,
              chatHref: startedChatId
                ? `/builder?${buildBuilderParams({ chatId: startedChatId, project: appProjectId ?? undefined, buildIntent: effectiveBuildIntent }).toString()}`
                : null,
            });
            return false;
          }
          if (isDefiniteBuildRejection(response.status, errorData)) {
            finishBuildRequest(orderScope, order.id);
          }
          const recoveredChatId =
            typeof errorData?.chatId === "string" ? errorData.chatId.trim() : "";
          if (recoveredChatId) {
            setChatId(recoveredChatId);
            const params = buildBuilderParams({
              chatId: recoveredChatId,
              project: appProjectId ?? undefined,
              buildIntent: effectiveBuildIntent,
            });
            router.replace(`/builder?${params.toString()}`);
            if (pendingCreateKeyRef.current) {
              updateCreateChatLockChatId(pendingCreateKeyRef.current, recoveredChatId);
            }
          }
          const lockReason = errorData?.reason;
          if (lockReason === "generation_in_progress") {
            // A recovered chat opens and its caller lets go of the text, so the
            // retry must stay on screen; otherwise the caller keeps the text.
            announceBuildBusy(recoveredChatId
              ? { chatId: recoveredChatId, run: () => retryBuildRef?.current?.({ chatId: recoveredChatId, message: initialMessage, options }) }
              : undefined);
            return Boolean(recoveredChatId);
          }
          if (lockReason === "generation_lock_unavailable") {
            toast.error(
              typeof errorData?.message === "string" && errorData.message.trim()
                ? errorData.message
                : "Kunde inte starta generationen just nu. Försök igen om en stund.",
            );
            return Boolean(recoveredChatId);
          }
          if (isSajtmaskinAuthRequired(errorData)) {
            savePendingBuilderDraft({
              text: initialMessage,
              attachmentUrls: serializeAttachmentUrls(options.attachments),
              ...pendingInitDraftChoices(customerModelTier),
            });
            onAuthRequired?.("generation");
            setMessages([]);
            return false;
          }
          // H25 D3: kreditgrinden nekade bygget innan någon chatt skapades.
          // `false` låter rutan behålla kundens text, och byggarens modal
          // visar vägen till «Köp credits».
          if (isInsufficientCreditsRefusal(response.status, errorData)) {
            savePendingBuilderDraft({
              text: initialMessage,
              attachmentUrls: serializeAttachmentUrls(options.attachments),
              ...pendingInitDraftChoices(customerModelTier),
            });
            toast.error(
              buildApiErrorMessage({
                response,
                errorData,
                fallbackMessage: "Du behöver fler credits för att bygga.",
              }),
            );
            onCreditsRequired?.();
            setMessages([]);
            return false;
          }
          throw new Error(
            buildApiErrorMessage({ response, errorData, fallbackMessage: "Failed to create chat" }),
          );
        }

        const contentType = response.headers.get("content-type") || "";
        // Byggval nollställs först när en riktig version landat — awaitingInput
        // och planartefakt behåller valen till det första bygget.
        let createdVersionId: string | null = null;
        let savedVersionId: string | undefined;
        if (contentType.includes("text/event-stream")) {
          streamOpened = true;
          const streamResult = await handleSseStream(
            response,
            {
              streamType: "create",
              assistantMessageId,
              selectedModelTier,
              chatId: null,
              setMessages,
              touchStreamSafetyTimer,
              setChatId: setCreatedChatId,
              chatIdParam,
              // Force Byggval-effective intent into SSE URL writes. Without this
              // the shared builder falls back to stale React state (landing
              // website) while setBuildIntent is still settling — reload then
              // restores the wrong mode.
              buildBuilderParams: (entries) =>
                buildBuilderParams({
                  ...entries,
                  buildIntent: effectiveBuildIntent,
                }),
              router,
              appProjectId,
              pendingCreateKeyRef,
              onLinkedProjectId,
              setCurrentPreviewUrl,
              setPreviewBuildError,
              setPreviewProdBuild,
              setPreviewPending,
              applyPreviewHandoff,
              onVersionStatusRefresh,
              onGenerationComplete,
              onPreviewSessionMeta,
              mutateVersions,
              promptAssistModel,
              promptAssistDeep,
              briefUsedThisTurn: requestIncludedBrief,
              initBrief: requestBrief,
            },
            streamController.signal,
          );
          streamController.signal.throwIfAborted();
          createdVersionId = streamResult.versionIdFromStream;
          savedVersionId = streamResult.savedVersionId;
        } else {
          const data = await response.json();
          streamController.signal.throwIfAborted();
          if ((data.reusedGuidedChat === true || data.reusedBuildRequest === true) && typeof data.id === "string" && data.id) {
            let replayedVersionId: string | undefined;
            if (data.reusedBuildRequest === true) {
              bindPendingBuildChat(orderScope, order.id, data.id);
              const replayed = await followReplayedBuildRequest(data.id, order.id, streamController.signal, setMessages, touchStreamSafetyTimer);
              replayedVersionId = replayed.versionId;
              streamController.signal.throwIfAborted();
            } else setMessages([]);
            setChatId(data.id);
            const params = buildBuilderParams({ chatId: data.id, project: appProjectId ?? undefined, buildIntent: effectiveBuildIntent });
            router.replace(`/builder?${params.toString()}`);
            clearPendingBuilderDraft();
            finishBuildRequest(orderScope, order.id);
            mutateVersions();
            if (data.reusedBuildRequest === true) onGenerationComplete?.({ chatId: data.id, ...(replayedVersionId && { versionId: replayedVersionId }) });
            if (replayedVersionId) {
              resetInitBuildChoices();
              onVersionSaved?.(replayedVersionId);
              dispatchBuilderVersionSaved({
                chatId: data.id, versionId: replayedVersionId,
                actionId: options.buildOrder?.agentActionId ?? options.agentActionId,
                turnId: options.buildOrder?.agentCustomerTurnId ?? options.agentCustomerTurnId,
              });
            }
            return true;
          }
          const nonStreamResult = await handleNonStreamingCreate(data);
          streamController.signal.throwIfAborted();
          createdVersionId = nonStreamResult.versionId;
          if (typeof data.versionId === "string" && !data.awaitingInput) savedVersionId = data.versionId;
        }
        // Brief consumed by server — clear only on success so retries can reuse it.
        finishBuildRequest(orderScope, order.id);
        if (pendingBriefRef?.current) {
          pendingBriefRef.current = null;
        }
        // Byggval consumed — clear only after the first real version so plan /
        // clarifying rounds keep scaffold, style, tone, pages, and color mode.
        if (createdVersionId) {
          resetInitBuildChoices();
        }
        if (savedVersionId && createdChatId) {
          onVersionSaved?.(savedVersionId);
          dispatchBuilderVersionSaved({
            chatId: createdChatId, versionId: savedVersionId,
            actionId: options.buildOrder?.agentActionId ?? options.agentActionId,
            turnId: options.buildOrder?.agentCustomerTurnId ?? options.agentCustomerTurnId,
          });
        }
        clearPendingBuilderDraft();
      } catch (error) {
        if (error instanceof ConfirmedBuildFailure && pendingOrder) finishBuildRequest(pendingOrder.scope, pendingOrder.id);
        // Avbryt stops the build on the server (H24) and the same text orders anew; leaving keeps both.
        if (pendingOrder && isBuildCancelled(streamController?.signal)) {
          finishBuildRequest(pendingOrder.scope, pendingOrder.id);
          void requestBuildStop({ appProjectId, projectId: linkedProjectId }, pendingOrder.id);
        }
        if (pendingOrder && isBuildRequestPending(pendingOrder.scope, pendingOrder.id) &&
            (isStreamStalled(streamController?.signal) || (streamOpened && isBrokenStream(error, streamController?.signal)))) {
          recoverStalledCreate(pendingOrder);
          return true;
        }
        if (isClientInitiatedAbort(error, streamController)) {
          debugLog("AI", "Create chat stream aborted by client");
          return true;
        }
        if (isAbortLikeError(error)) {
          debugLog("AI", "Create chat stream aborted by server/provider");
          toast.error(
            "Strömmen avbröts av servern eller modellen. Försök igen — om det upprepas, prova en annan modell.",
          );
          return true;
        }

        const message = isNetworkError(error)
          ? CREATE_CHAT_CONNECTION_BROKEN_MESSAGE
          : error instanceof Error
            ? error.message
            : "Failed to create chat";
        if (isNetworkError(error)) {
          debugLog("AI", "Create chat stream disconnected; not retrying via non-streaming POST");
        } else {
          console.error("Error creating chat:", error);
        }
        toast.error(message);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMessageId
              ? {
                  ...m,
                  content: appendStreamWarning(m.content, message),
                  isStreaming: false,
                }
              : m,
          ),
        );
      } finally {
        // Cancellation cleans its own flags synchronously. An older request
        // settling afterwards must not clear a newer request's lock or timer.
        if (!streamController || streamAbortRef.current === streamController) releaseCreateState();
      }
      return true;
    },
    [
      isCreatingChat,
      resetBeforeCreateChat,
      selectedModelTier,
      customerModelTier,
      enableImageGenerations,
      enableImageMaterialization,
      blobMediaPreference,
      imageGenerationPreference,
      scaffoldSelectionChangedRef,
      enableThinking,
      designThemePreset,
      systemPrompt,
      setMessages,
      setChatId,
      onChatCreated,
      chatIdParam,
      router,
      appProjectId,
      linkedProjectId,
      setCurrentPreviewUrl,
      setPreviewBuildError,
      setPreviewProdBuild,
      applyPreviewHandoff,
      onVersionStatusRefresh,
      onGenerationComplete,
      onPreviewSessionMeta,
      onLinkedProjectId,
      mutateVersions,
      buildBuilderParams,
      buildIntent,
      setBuildIntent,
      buildMethod,
      scaffoldMode,
      scaffoldId,
      themeColors,
      pendingBriefRef,
      promptHandoffId,
      isAuditHandoff,
      auditHandoffDomain,
      promptAssistModel,
      promptAssistDeep,
      chatPrivacy,
      startStreamSafetyTimer,
      touchStreamSafetyTimer,
      clearStreamSafetyTimer,
      retryBuildRef,
      streamAbortRef,
      lastSentSystemPromptRef,
      setPreviewPending,
      isAuthReady,
      isAuthenticated,
      onAuthRequired,
      onCreditsRequired,
    ],
  );

  return { isCreatingChat, createNewChat, pendingCreateKeyRef, createChatInFlightRef, setIsCreatingChat };
}
