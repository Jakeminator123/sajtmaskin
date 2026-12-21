import { useCallback } from "react";
import {
  buildRequestIntent,
  ConfirmedBuildFailure,
  finishBuildRequest,
  isBuildRequestPending,
  isDefiniteBuildRejection,
  pendingBuildRequest,
  followReplayedBuildRequest,
  announceBuildBusy,
  announcePaidRepairOffer,
  announceStalledBuild,
  dismissBuildRetry,
  REPAIR_CAP_REACHED_REASON,
  UNCONFIRMED_REGISTER_ADDRESS_MESSAGE,
  UNCONFIRMED_REGISTER_ADDRESS_REASON,
  resolveStalledBuildRequest,
  requestBuildStop,
  restorePendingBuildChoices,
  STALLED_BUILD_MESSAGES,
  startBuildCheck,
  SYSTEM_AUTOFIX_UNVERIFIED_REASON,
  VERSION_REPAIR_CAP_CODE,
} from "./build-request";
import { toast } from "sonner";
import { MODEL_LABELS, canonicalizeModelId, canonicalModelIdToOwnModelId, getBuildProfileId } from "@/lib/models/catalog";
import { debugLog, errorLog } from "@/lib/utils/debug";
import { PROMPT_SOURCE_UI_PART_TYPE } from "@/lib/builder/types";
import type {
  MessageOptions,
  ChatMessagingParams,
  RetryBuildRef,
  SendMessageOutcome,
} from "./types";
import {
  appendAttachmentPrompt,
  buildApiErrorMessage,
  CREATE_CHAT_CONNECTION_BROKEN_MESSAGE,
  isSajtmaskinAuthRequired,
  isAbortLikeError,
  isBrokenStream,
  isBuildCancelled,
  isClientInitiatedAbort,
  isInsufficientCreditsRefusal,
  isNetworkError,
  isStreamStalled,
} from "./helpers";
import { handleSseStream } from "./stream-handlers";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import {
  clearPendingBuilderDraft,
  pendingInitDraftChoices,
  savePendingBuilderDraft,
  serializeAttachmentUrls,
} from "@/lib/builder/pending-builder-draft";
import { runF3FinalizeAction } from "@/lib/builder/f3-finalize-action";
import { appendStreamWarning, splitTrailingStreamWarning } from "@/lib/builder/stream-warning";
import { dispatchF3Requirements, dispatchF3Status } from "@/lib/builder/project-env-events";
import {
  buildInitBuildChoicesInstructions,
  buildInitBuildChoicesMeta,
  getCurrentInitBuildChoices,
  readInitCompositionChoices,
  resetInitBuildChoices,
} from "@/lib/builder/init-build-choices";

import { dispatchBuilderVersionSaved } from "@/lib/builder/builder-version-saved-event";
import { agentBuildOrderPart } from "@/lib/openclaw/agent-build-order";
import { QUICK_START_TAKEN_MESSAGE, QUICK_START_TAKEN_REASON } from "@/lib/kostnadsfri/quick-start";

let nextOptimisticSendId = 0;

export function useSendMessage(
  params: ChatMessagingParams,
  deps: {
    createNewChat: (
      initialMessage: string,
      options?: MessageOptions,
      systemPromptOverride?: string,
      onVersionSaved?: (id: string) => void,
    ) => Promise<boolean>;
    streamAbortRef: React.MutableRefObject<AbortController | null>;
    lastSentSystemPromptRef: React.MutableRefObject<string | null>;
    startStreamSafetyTimer: () => void;
    touchStreamSafetyTimer: () => void;
    clearStreamSafetyTimer: () => void;
    /** The public send (with its autofix bookkeeping) for a toast's «Försök igen». */
    retryBuildRef?: RetryBuildRef;
  },
) {
  const {
    chatId,
    activeVersionId,
    userVersionSelection,
    latestKnownVersionId,
    appProjectId,
    selectedModelTier,
    isModelTierReady,
    enableImageGenerations,
    enableImageMaterialization = false,
    blobMediaPreference,
    imageGenerationPreference,
    scaffoldSelectionChangedRef,
    enableThinking,
    designThemePreset,
    systemPrompt,
    promptAssistModel,
    promptAssistDeep,
    buildIntent,
    setBuildIntent,
    buildMethod,
    promptHandoffId,
    scaffoldMode,
    scaffoldId,
    themeColors,
    pendingBriefRef: _pendingBriefRef,
    mutateVersions,
    setCurrentPreviewUrl,
    setPreviewBuildError,
    setPreviewProdBuild,
    setPreviewPending,
    applyPreviewHandoff,
    onVersionStatusRefresh,
    onDeterministicF3Settled,
    onGenerationComplete,
    onPreviewSessionMeta,
    setMessages,
    isAuthReady,
    isAuthenticated,
    onAuthRequired,
    onCreditsRequired,
  } = params;

  const {
    createNewChat,
    streamAbortRef,
    lastSentSystemPromptRef,
    startStreamSafetyTimer,
    touchStreamSafetyTimer,
    clearStreamSafetyTimer,
    retryBuildRef,
  } = deps;

  const sendMessage = useCallback(
    async (
      messageText: string,
      options: MessageOptions = {},
    ): Promise<SendMessageOutcome> => {
      if (!messageText?.trim()) {
        return { status: "rejected", reason: "empty_message", turnRecorded: false };
      }
      // A new send makes an older failure's «Försök igen» stale.
      dismissBuildRetry();

      if (isAuthReady && isAuthenticated === false) {
        savePendingBuilderDraft({
          text: messageText,
          attachmentUrls: serializeAttachmentUrls(options.attachments),
          // SM-182: before the first version the order keeps its Byggval.
          ...(!activeVersionId && pendingInitDraftChoices()),
        });
        onAuthRequired?.(chatId ? "refine" : "generation");
        return { status: "rejected", reason: "auth_required", turnRecorded: false };
      }

      if (!chatId) {
        let versionId: string | undefined;
        if (!(await createNewChat(messageText, options, undefined, (id) => { versionId = id; }))) {
          return { status: "rejected", reason: "create_chat_failed", turnRecorded: false };
        }
        clearPendingBuilderDraft();
        return { status: "started", via: "new_chat", ...(versionId && { versionId }) };
      }

      const orderScope = `${appProjectId ?? "project"}:${chatId}`;
      const orderControls = { selectedModelTier, enableImageGenerations, enableImageMaterialization, enableThinking,
        systemPrompt: systemPrompt?.trim() || undefined, designThemePreset, themeColors, scaffoldMode, scaffoldId, buildMethod, promptHandoffId, promptAssistModel,
        ...(blobMediaPreference !== undefined && { blobMediaPreference }),
        ...(imageGenerationPreference !== undefined && { imageGenerationPreference }) };
      const recovery = restorePendingBuildChoices(orderScope, messageText, options, orderControls,
        appProjectId ? { scope: `${appProjectId}:new`, chatId } : undefined,
        { projectId: appProjectId, chatId, scaffoldSelectionChanged: scaffoldSelectionChangedRef?.current, versionSelection: userVersionSelection });

      const now = Date.now();
      const createdAt = new Date(now).toISOString();
      const requestId = `${now}-${++nextOptimisticSendId}`;
      const userMessageId = `user-${requestId}`;
      const assistantMessageId = `assistant-${requestId}`;

      /**
       * Settle a rejection the server did NOT write down (`turnRecorded:
       * false`): the stale-base 409 and the tier-3 412 both return ahead of
       * `addMessage`, so the optimistic user row is a client-only ghost. It is
       * dropped and only the assistant notice explaining the refusal stays,
       * because the caller keeps its draft for that outcome — the prompt must
       * live in exactly ONE place. Keeping both copies invites a duplicate
       * turn; hiding a row the server DID persist reappears on reload. Both
       * were reported on #610, which is why the two decisions derive from the
       * one `turnRecorded` field instead of being judged per call site.
       */
      const settleRejectedTurn = (assistantContent: string) => {
        setMessages((prev) =>
          prev
            .filter((m) => m.id !== userMessageId)
            .map((m) =>
              m.id === assistantMessageId
                ? {
                    ...m,
                    content: m.content?.trim() || assistantContent,
                    isStreaming: false,
                  }
                : m,
            ),
        );
      };

      // 5-2 stale-base gate (client half): servern har redan en nyare version
      // än den requesten byggdes mot — visa reload-UX:en + refresha
      // versionslistan i stället för generiskt fel.
      const handleStaleBaseVersion = (
        status: number,
        errorData: Record<string, unknown> | null,
      ): boolean => {
        if (status !== 409 || errorData?.reason !== "stale_base_version") return false;
        toast.error(
          "En nyare version finns. Ladda om sidan för att fortsätta från den senaste versionen.",
        );
        mutateVersions();
        settleRejectedTurn(
          "En nyare version finns – ladda om för att bygga vidare på den senaste versionen.",
        );
        return true;
      };
      const handleGenerationInProgress = (
        status: number,
        errorData: Record<string, unknown> | null,
      ): boolean => {
        if (status !== 409 || errorData?.reason !== "generation_in_progress") return false;
        if (options.quickStartId) {
          // Alina's start: its hook asks the server again and says so. A resend
          // from here would bypass the server's one-build-per-start decision.
          setMessages((prev) => prev.filter((m) => m.id !== userMessageId && m.id !== assistantMessageId));
          return true;
        }
        // The composer keeps its draft for this outcome (`turnRecorded: false`),
        // so its Skicka is the retry. Laga and repairs have no draft to resend.
        settleRejectedTurn(announceBuildBusy(options.onTurnAccepted
          ? undefined
          : { chatId, run: () => retryBuildRef?.current?.({ chatId, message: messageText, options }) }));
        return true;
      };
      /** A turn of Alina's start already reached the build route: told once, nothing to retry. */
      const handleQuickStartTaken = (
        status: number,
        errorData: Record<string, unknown> | null,
      ): boolean => {
        if (status !== 409 || errorData?.reason !== QUICK_START_TAKEN_REASON) return false;
        const message = typeof errorData.message === "string" && errorData.message.trim()
          ? errorData.message
          : QUICK_START_TAKEN_MESSAGE;
        toast(message);
        settleRejectedTurn(message);
        return true;
      };
      const handleGenerationLockUnavailable = (
        status: number,
        errorData: Record<string, unknown> | null,
      ): boolean => {
        if (status !== 503 || errorData?.reason !== "generation_lock_unavailable") return false;
        toast.error("Kunde inte starta generationen just nu. Försök igen om en stund.");
        settleRejectedTurn("Kunde inte starta generationen just nu — försök igen om en stund.");
        return true;
      };
      const modelTierReady = isModelTierReady?.() ?? true;
      const canonicalTier = canonicalizeModelId(selectedModelTier) ?? "max";
      const engineModel = canonicalModelIdToOwnModelId(canonicalTier);
      const buildProfileId = getBuildProfileId(canonicalTier);

      debugLog("AI", "Send message requested", {
        messageLength: messageText.length,
        attachments: options.attachments?.length ?? 0,
        ...(modelTierReady
          ? { buildProfile: MODEL_LABELS[canonicalTier], buildProfileId, internalModelSelection: canonicalTier, engineModel }
          : { modelSelection: "server" }),
      });

      // Synthetic sends (auto-repair, F3 kick) carry a `prompt-source`
      // discriminator. Mirror it onto the optimistic row's uiParts so the
      // message renders as a collapsed system row instead of a user bubble
      // even before the server round-trip. Autofix is also persisted by the
      // server (chat-message-stream/handler.ts); F3 kick is UI-only and
      // falls back to the content-prefix classifier after reload.
      const promptSourceKind = options.promptSourceMeta?.sourceKind;
      const promptSourceUiPart =
        promptSourceKind === "autofix" || promptSourceKind === "f3-kick"
          ? { type: PROMPT_SOURCE_UI_PART_TYPE, sourceKind: promptSourceKind }
          : undefined;
      // Sajtagentens byggorder: prompten är agentens, inte kundens. Servern
      // sparar samma del på raden (`agentBuildOrderPart`), så den renderas som
      // en systemrad både nu och efter en omladdning.
      const buildOrderUiPart = options.buildOrder ? agentBuildOrderPart(options.buildOrder) : undefined;
      const optimisticUserParts = [promptSourceUiPart, buildOrderUiPart].filter(
        (part): part is NonNullable<typeof part> => Boolean(part),
      );
      setPreviewBuildError?.(null);
      setPreviewProdBuild?.(null);
      setMessages((prev) => [
        ...prev,
        {
          id: userMessageId,
          createdAt,
          role: "user",
          content: messageText,
          uiParts: optimisticUserParts.length > 0 ? optimisticUserParts : undefined,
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

      let requestBody: Record<string, unknown> | null = null;
      let pendingOrder: ReturnType<typeof pendingBuildRequest> | undefined;
      // Hoisted so the catch block can distinguish between client-initiated
      // aborts (we cancelled this controller) vs server/provider-initiated
      // aborts (controller still un-aborted but `fetch` rejected).
      let streamController: AbortController | null = null;
      // The server accepted the order and its stream began: from here a broken
      // connection is read from the receipt instead of reported as an error.
      let streamOpened = false;
      let sentBaseVersionId: string | undefined;
      const isFirstBuildAfterGate = !activeVersionId;

      /** A followed order finished on the server: show it like a streamed one. */
      const completeFollowedOrder = (
        order: { scope: string; id: string },
        replayed: { versionId?: string },
      ): SendMessageOutcome => {
        finishBuildRequest(order.scope, order.id);
        mutateVersions();
        onGenerationComplete?.({ chatId, ...replayed });
        clearPendingBuilderDraft();
        if (isFirstBuildAfterGate && replayed.versionId) resetInitBuildChoices();
        const versionId = replayed.versionId !== sentBaseVersionId ? replayed.versionId : undefined;
        if (versionId) dispatchBuilderVersionSaved({
          chatId, versionId, baseVersionId: sentBaseVersionId || undefined,
          actionId: options.buildOrder?.agentActionId ?? options.agentActionId,
          turnId: options.buildOrder?.agentCustomerTurnId ?? options.agentCustomerTurnId,
        });
        return { status: "started", via: "stream", ...(versionId && { versionId }) };
      };

      /**
       * The stream went silent and was given up, or the connection broke.
       * Release "Bygger …" at once and read what the order became, instead of
       * an error or a spinner that never ends. A new send, Avbryt or leaving
       * the chat ends the check.
       */
      const recoverStalledStream = async (
        order: { scope: string; id: string },
      ): Promise<SendMessageOutcome> => {
        const recovery = startBuildCheck();
        streamAbortRef.current = recovery;
        const showLine = (line: string) => setMessages((prev) => prev.map((m) => m.id === assistantMessageId
          ? { ...m, content: appendStreamWarning(splitTrailingStreamWarning(m.content ?? "").body, line), isStreaming: false }
          : m));
        showLine(STALLED_BUILD_MESSAGES.checking);
        try {
          const outcome = await resolveStalledBuildRequest(chatId, order, recovery.signal, setMessages,
            () => showLine(STALLED_BUILD_MESSAGES.running));
          if (outcome.state === "completed") {
            return completeFollowedOrder(order, outcome.versionId ? { versionId: outcome.versionId } : {});
          }
          mutateVersions();
          // A failed order is finished, so a retry builds anew; an unresolved one reconnects.
          const message = announceStalledBuild(outcome.state, {
            chatId, run: () => retryBuildRef?.current?.({ chatId, message: messageText, options }),
          });
          showLine(message);
          return { status: "failed", message, stalledBuild: outcome.state };
        } catch {
          return { status: "aborted", by: "client" };
        } finally {
          if (streamAbortRef.current === recovery) streamAbortRef.current = null;
        }
      };

      try {
        // Follow-ups are delta operations; keep the user's wording intact.
        // Shared requirements live in Core Rules and snapshot context.
        const formattedMessage = messageText;
        const finalMessage = appendAttachmentPrompt(
          formattedMessage,
          options.attachmentPrompt,
          options.attachments,
        );
        // First codegen after plan/contract: chat exists but no version yet.
        // Re-forward Byggval hints so the answering turn does not ignore the
        // welcome-panel choices kept in the store until the first version.
        const activeInitChoices = isFirstBuildAfterGate
          ? getCurrentInitBuildChoices()
          : null;
        const initChoicesMeta = activeInitChoices
          ? buildInitBuildChoicesMeta(activeInitChoices)
          : null;
        const initChoicesInstructions = activeInitChoices
          ? buildInitBuildChoicesInstructions(activeInitChoices)
          : "";
        let effectiveScaffoldMode = options.scaffoldModeOverride ?? scaffoldMode;
        let effectiveScaffoldId = options.scaffoldIdOverride ?? scaffoldId;
        if (
          initChoicesMeta?.scaffoldId &&
          (effectiveScaffoldMode ?? "auto") === "auto" &&
          !effectiveScaffoldId
        ) {
          effectiveScaffoldMode = "manual";
          effectiveScaffoldId = initChoicesMeta.scaffoldId;
        }
        const effectiveBuildIntent = initChoicesMeta?.buildIntent ?? buildIntent;
        if (
          initChoicesMeta?.buildIntentExplicit &&
          (effectiveBuildIntent === "website" || effectiveBuildIntent === "app")
        ) {
          setBuildIntent?.(effectiveBuildIntent);
        }
        const thinkingForTier = enableThinking;
        const promptMeta: Record<string, unknown> = {
          ...readInitCompositionChoices(initChoicesMeta),
          promptOriginal: messageText,
          promptFormatted: formattedMessage,
          formattedChanged: formattedMessage.trim() !== messageText.trim(),
          promptLength: messageText.length,
          formattedLength: formattedMessage.length,
          attachmentsCount: options.attachments?.length ?? 0,
          isFirstPrompt: false,
        };
        if (effectiveBuildIntent) promptMeta.buildIntent = effectiveBuildIntent;
        if (initChoicesMeta?.buildIntentExplicit) promptMeta.buildIntentExplicit = true;
        if (buildMethod) promptMeta.buildMethod = buildMethod;
        if (effectiveScaffoldMode) promptMeta.scaffoldMode = effectiveScaffoldMode;
        if (effectiveScaffoldMode !== "off" && effectiveScaffoldId) {
          promptMeta.scaffoldId = effectiveScaffoldId;
        }
        if (appProjectId) promptMeta.appProjectId = appProjectId;
        if (designThemePreset && designThemePreset !== "off") promptMeta.designTheme = designThemePreset;
        if (themeColors) promptMeta.themeColors = themeColors;
        if (initChoicesMeta?.pageCountHint) {
          promptMeta.pageCountHint = initChoicesMeta.pageCountHint;
        }
        if (initChoicesMeta?.styleKeywordsHint?.length) {
          promptMeta.styleKeywordsHint = initChoicesMeta.styleKeywordsHint;
        }
        if (initChoicesMeta?.styleChoiceHint) {
          promptMeta.styleChoiceHint = initChoicesMeta.styleChoiceHint;
        }
        if (initChoicesMeta?.toneKeywordsHint?.length) {
          promptMeta.toneKeywordsHint = initChoicesMeta.toneKeywordsHint;
        }
        if (initChoicesMeta?.colorModeHint) {
          promptMeta.colorModeHint = initChoicesMeta.colorModeHint;
        }
        if (initChoicesMeta?.complexityHint) {
          promptMeta.complexityHint = initChoicesMeta.complexityHint;
        }
        if (options.planMode) promptMeta.planMode = true;
        else promptMeta.engineOperation = "build";
        if (options.buildOrder) promptMeta.buildOrder = options.buildOrder;
        if (options.agentAuthored) promptMeta.agentAuthored = true;
        if (options.quickStartId) promptMeta.quickStartId = options.quickStartId;
        if (options.promptSourceMeta && options.promptSourceMeta.sourceKind !== "f3-kick") {
          promptMeta.promptSourceKind = options.promptSourceMeta.sourceKind;
          promptMeta.promptSourceTechnical = options.promptSourceMeta.isTechnical;
          promptMeta.promptSourcePreservePayload = options.promptSourceMeta.preservePayload;
        }
        // Only the customer's click on the paid-repair offer sets this.
        if (options.acceptPaidRepair && options.promptSourceMeta?.sourceKind === "autofix") {
          promptMeta.acceptPaidRepair = true;
        }
        if (promptAssistModel) promptMeta.promptAssistModel = promptAssistModel;
        // Defense-in-depth: never re-send the init brief on follow-ups.
        // The server uses persisted scaffold, orchestration snapshot, and
        // previous files for follow-up context instead.
        if (typeof promptAssistDeep === "boolean") {
          promptMeta.promptAssistDeep = promptAssistDeep;
        }
        const engineBaseVersionIdOverride = options.engineBaseVersionIdOverride;
        const usedEngineBaseVersionOverride =
          typeof engineBaseVersionIdOverride === "string";
        const trimmedVersionId = usedEngineBaseVersionOverride
          ? engineBaseVersionIdOverride.trim()
          : activeVersionId?.trim();
        sentBaseVersionId = trimmedVersionId;
        if (trimmedVersionId) {
          promptMeta.engineBaseVersionId = trimmedVersionId;
        }
        if (usedEngineBaseVersionOverride && (options.postBuildRepairFilesRevision || options.postBuildRepairExecution)) {
          promptMeta.postBuildRepairFilesRevision = options.postBuildRepairFilesRevision;
          promptMeta.postBuildRepairExecution = options.postBuildRepairExecution;
        }
        // The builder's automatic autofix asks the server to verify it as
        // system-started; the server decides (`system-autofix.ts`). A paid
        // repair the customer accepted (the offer resends these options) is
        // the customer's own order, never the system's.
        if (options.systemAutofix && usedEngineBaseVersionOverride && !options.acceptPaidRepair &&
            options.promptSourceMeta?.sourceKind === "autofix") {
          promptMeta.systemAutofix = true;
        }
        if (options.heroCorrectionFilesRevision && usedEngineBaseVersionOverride) {
          promptMeta.heroCorrectionFilesRevision = options.heroCorrectionFilesRevision;
          if (options.heroCorrectionSource) promptMeta.heroCorrectionSource = options.heroCorrectionSource;
        }
        // 5-2 stale-base gate (client half): on a regular follow-up the base is
        // the user's current builder selection, so tell the server which
        // version we believe is newest. The server returns 409 instead of
        // silently building on a base another writer has already superseded.
        // Deliberately editing an older version stays allowed because this
        // known-latest still matches the server's when the user is up to date.
        // Explicit overrides (F3 "Bygg integrationer", autofix) target a
        // specific version on purpose, so they skip the signal and the gate.
        const trimmedLatestKnownVersionId = latestKnownVersionId?.trim();
        if (!usedEngineBaseVersionOverride && trimmedLatestKnownVersionId) {
          promptMeta.engineLatestKnownVersionId = trimmedLatestKnownVersionId;
        }
        if (options.lifecycleStageOverride) {
          promptMeta.lifecycleStage = options.lifecycleStageOverride;
        }
        const trimmedParentVersionId =
          typeof options.parentVersionIdOverride === "string"
            ? options.parentVersionIdOverride.trim()
            : null;
        if (trimmedParentVersionId) {
          promptMeta.parentVersionId = trimmedParentVersionId;
        }
        if (modelTierReady) {
          promptMeta.modelTier = selectedModelTier;
          promptMeta.modelTierId = canonicalTier;
          promptMeta.buildProfile = MODEL_LABELS[canonicalTier];
          promptMeta.buildProfileId = buildProfileId;
          promptMeta.modelId = engineModel;
        }
        promptMeta.imageGenerations = enableImageGenerations;

        requestBody = {
          message: finalMessage,
          ...(modelTierReady ? { modelId: selectedModelTier } : {}),
          thinking: thinkingForTier,
          imageGenerations: enableImageGenerations,
          materializeImages: enableImageMaterialization,
          meta: promptMeta,
        };
        // OpenClaw prepared-prompt fast lane: top-level body tag (NOT meta —
        // the prompt-log meta already has a different `promptSource` key from
        // strategyMeta). Server-side it is honored only when OC_EDIT is on
        // and the prompt passes the deterministic structure check.
        if (options.promptSource) {
          requestBody.promptSource = options.promptSource;
        }
        const effectiveSystemPrompt = [systemPrompt?.trim(), initChoicesInstructions]
          .filter(Boolean)
          .join("\n\n");
        const trimmedSystem = effectiveSystemPrompt.trim();
        const shouldSendSystem =
          Boolean(trimmedSystem) &&
          (isFirstBuildAfterGate || trimmedSystem !== lastSentSystemPromptRef.current);
        if (trimmedSystem && shouldSendSystem) {
          requestBody.system = trimmedSystem;
          lastSentSystemPromptRef.current = trimmedSystem;
        }
        if (options.attachments && options.attachments.length > 0) {
          requestBody.attachments = options.attachments;
        }

        streamAbortRef.current?.abort();
        streamController = new AbortController();
        streamAbortRef.current = streamController;
        startStreamSafetyTimer();

        const streamRequestStartedAt = Date.now();
        const recoveredIntent = recovery && buildRequestIntent(messageText, { options, ...recovery.controls, buildIntent: effectiveBuildIntent });
        const reconnect = recovery && recoveredIntent === recovery.order.intent && isBuildRequestPending(recovery.order.scope, recovery.order.id) ? recovery : undefined;
        const intent = reconnect ? reconnect.order.intent : buildRequestIntent(messageText, { options, ...orderControls, buildIntent: effectiveBuildIntent });
        let order = pendingBuildRequest(reconnect ? reconnect.order.scope : orderScope, intent,
          `${engineChatBaseUrl(chatId)}/stream`, requestBody,
          !reconnect && appProjectId ? { scope: `${appProjectId}:new`, chatId } : undefined, userVersionSelection);
        pendingOrder = order;
        let response = await fetch(order.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-build-request-id": order.id },
          body: JSON.stringify(order.body),
          signal: streamController.signal,
        });
        streamController.signal.throwIfAborted();

        // 5-2 stale-base auto-rebase (fast-edit robustness, 2026-07-23): a 409
        // here means another writer (client autofix, accepted server repair,
        // parallel tab) advanced the chat head after this client's last
        // refresh. Instead of failing the user's prompt with a "reload the
        // page" toast, retry ONCE with the server's latest version as explicit
        // base — pinning the base skips the gate by design (same mechanism the
        // F3/autofix overrides use). If the head moves AGAIN between retry and
        // gate, the second 409 falls through to the reload toast below.
        // Alina's start is never rebuilt on a newer base: its first build is
        // that base, and the server decides one build per start.
        if (response.status === 409 && !usedEngineBaseVersionOverride && !options.quickStartId) {
          const staleData = (await response
            .clone()
            .json()
            .catch(() => null)) as Record<string, unknown> | null;
          streamController.signal.throwIfAborted();
          if (handleGenerationInProgress(response.status, staleData)) {
            return { status: "rejected", reason: "generation_in_progress", turnRecorded: false };
          }
          const latestVersionIdFromServer =
            staleData?.reason === "stale_base_version" &&
            typeof staleData.latestVersionId === "string"
              ? staleData.latestVersionId.trim()
              : "";
          if (latestVersionIdFromServer) {
            promptMeta.engineBaseVersionId = latestVersionIdFromServer;
            promptMeta.engineLatestKnownVersionId = latestVersionIdFromServer;
            debugLog("AI", "Stale base auto-rebase: retrying against latest version", {
              latestVersionId: latestVersionIdFromServer,
            });
            toast.message("Byggde vidare på senaste versionen", {
              description:
                "En nyare version hade hunnit skapas — din ändring appliceras på den i stället.",
            });
            mutateVersions();
            finishBuildRequest(order.scope, order.id);
            order = pendingBuildRequest(orderScope, intent, `${engineChatBaseUrl(chatId)}/stream`, requestBody, undefined, userVersionSelection);
            pendingOrder = order;
            response = await fetch(`${engineChatBaseUrl(chatId)}/stream`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-build-request-id": order.id },
              body: JSON.stringify(requestBody),
              signal: streamController.signal,
            });
            streamController.signal.throwIfAborted();
          }
        }

        if (!response.ok) {
          let errorData: Record<string, unknown> | null = null;
          try {
            errorData = (await response.json()) as Record<string, unknown>;
          } catch {
            // ignore
          }
          streamController.signal.throwIfAborted();
          if (isDefiniteBuildRejection(response.status, errorData)) {
            finishBuildRequest(order.scope, order.id);
          }
          if (handleGenerationLockUnavailable(response.status, errorData)) {
            return { status: "rejected", reason: "generation_lock_unavailable", turnRecorded: false };
          }
          if (
            response.status === 412 &&
            errorData?.error === "tier3_env_not_ready" &&
            typeof errorData.parentVersionId === "string" &&
            Array.isArray(errorData.missingByIntegration)
          ) {
            dispatchF3Requirements({
              parentVersionId: errorData.parentVersionId,
              chatId,
              requestStartedAt: streamRequestStartedAt,
              projectId:
                typeof errorData.projectId === "string"
                  ? errorData.projectId
                  : null,
              missingByIntegration: errorData.missingByIntegration.filter(
                (entry): entry is {
                  key: string;
                  name: string;
                  missing: string[];
                } =>
                  Boolean(
                    entry &&
                      typeof entry === "object" &&
                      typeof (entry as Record<string, unknown>).key === "string" &&
                      typeof (entry as Record<string, unknown>).name === "string" &&
                      Array.isArray(
                        (entry as Record<string, unknown>).missing,
                      ),
                  ),
              ),
            });
            settleRejectedTurn(
              "Integrationsbygget kräver riktiga build-nycklar. Fyll i dem i kravytan och fortsätt.",
            );
            return {
              status: "rejected",
              reason: "tier3_env_not_ready",
              turnRecorded: false,
            };
          }
          if (
            response.status === 409 &&
            errorData?.error === "f3_deterministic_release_required" &&
            typeof errorData.parentVersionId === "string"
          ) {
            // The nested finalize is its own gate round — its verdict
            // supersedes saves made during the ORIGINAL stream request, so
            // its 412 must carry its own start time (Bugbot on #525).
            const finalizeRequestStartedAt = Date.now();
            // The gate persists the user row only on the approve-continuation
            // path, so it reports which case this is rather than letting the
            // client guess (`f3-readiness-gate.ts`). Absent/false means the
            // optimistic bubble is a ghost, as on the "Bygg integrationer"
            // auto-kick path.
            const userTurnPersisted = errorData?.userTurnPersisted === true;
            const release = await runF3FinalizeAction({
              chatId,
              parentVersionId: errorData.parentVersionId,
            });
            streamController.signal.throwIfAborted();
            // Each finalize verdict gets its own outcome (bugbot on #610): the
            // nested round is NOT uniformly "settled". Only a deterministic
            // release consumed the prompt; `missing_env` is the same situation
            // as the direct 412 above (nothing built, requirements surface
            // opened, user fills keys and retries) and `llm_ready` sends the
            // user to the preview panel — both must keep the draft.
            let content: string;
            let outcome: SendMessageOutcome;
            if (release.kind === "deterministic_release") {
              outcome = { status: "settled", as: "f3_deterministic_release" };
              onDeterministicF3Settled?.({
                versionId: release.versionId,
                selectVersion: !release.superseded,
              });
              if (release.ok) {
                content = release.alreadyPromoted
                  ? "Integrationsversionen var redan godkänd av ReleaseGate."
                  : "Integrationsversionen skapades från exakt samma filer och godkändes av ReleaseGate.";
                toast.success("ReleaseGate godkänd.");
              } else if (release.superseded) {
                content =
                  "Integrationsversionen ersattes av en nyare version innan ReleaseGate kunde promotera den.";
                toast.warning("Integrationsversionen ersattes av en nyare version.");
              } else {
                const failed = release.failedChecks.join(", ");
                content = release.promoteError || release.retryable
                  ? "ReleaseGate kunde inte slutföra promotion. Försök igen."
                  : failed
                    ? `ReleaseGate underkände: ${failed}.`
                    : "ReleaseGate blev inte godkänd. Se versionsdiagnostiken.";
                // Restlistan R1: inget toast-larm för ett underkänt ReleaseGate.
                // Verdiktet står i chattmeddelandet ovan, och den diskreta
                // statusraden bär länken till versionsdiagnostiken — den här
                // lanen har ingen `onStatus`-callback, så den går via eventet.
                debugLog("engine", "ReleaseGate underkänd", {
                  chatId,
                  versionId: release.versionId,
                  failedChecks: release.failedChecks,
                  promoteError: release.promoteError ?? null,
                  retryable: release.retryable,
                });
                dispatchF3Status({
                  chatId,
                  versionId: release.versionId,
                  tone: release.promoteError || release.retryable ? "warning" : "error",
                  title:
                    release.promoteError || release.retryable
                      ? "ReleaseGate väntar på ett nytt försök"
                      : "ReleaseGate behöver åtgärdas",
                  description: content,
                });
              }
            } else if (release.kind === "missing_env") {
              dispatchF3Requirements({
                parentVersionId: release.parentVersionId,
                chatId,
                requestStartedAt: finalizeRequestStartedAt,
                projectId: release.projectId,
                missingByIntegration: release.missingByIntegration,
              });
              content =
                "Integrationsbygget kräver riktiga build-nycklar. Fyll i dem i kravytan och försök igen.";
              toast.warning("Integrationsbygget saknar obligatoriska env-värden.");
              outcome = {
                status: "rejected",
                reason: "tier3_env_not_ready",
                turnRecorded: userTurnPersisted,
              };
            } else if (release.kind === "llm_ready") {
              content =
                "Specen kräver nu ett vanligt integrationsbygge. Starta det igen från previewpanelen.";
              toast.warning("Integrationskontrollen kunde inte slutföras.");
              outcome = {
                status: "rejected",
                reason: "f3_build_required",
                turnRecorded: userTurnPersisted,
              };
            } else {
              content = release.message;
              toast.warning("Integrationskontrollen kunde inte slutföras.");
              outcome = { status: "failed", message: release.message };
            }
            // Same single rule as everywhere else: a rejection the server did
            // not write down drops the ghost row so the prompt lives only in the
            // caller's draft; anything else keeps the bubble.
            if (outcome.status === "rejected" && !outcome.turnRecorded) {
              settleRejectedTurn(content);
            } else {
              setMessages((prev) =>
                prev.map((message) =>
                  message.id === assistantMessageId
                    ? { ...message, content, isStreaming: false }
                    : message,
                ),
              );
            }
            return outcome;
          }
          // 5-2 stale-base gate (client half) — delad hanterare, se ovan.
          if (handleGenerationLockUnavailable(response.status, errorData)) {
            return { status: "rejected", reason: "generation_lock_unavailable", turnRecorded: false };
          }
          if (handleGenerationInProgress(response.status, errorData)) {
            return { status: "rejected", reason: "generation_in_progress", turnRecorded: false };
          }
          if (handleQuickStartTaken(response.status, errorData)) {
            return { status: "rejected", reason: "quick_start_taken", turnRecorded: false };
          }
          if (handleStaleBaseVersion(response.status, errorData)) {
            return { status: "rejected", reason: "stale_base_version", turnRecorded: false };
          }
          // B9: Alinas tur förde in registrets obekräftade gatuadress. Inget
          // sparades; beskedet säger vad kunden gör (bekräfta under
          // Företagsuppgifter eller skriva adressen själv).
          if (response.status === 409 && errorData?.reason === UNCONFIRMED_REGISTER_ADDRESS_REASON) {
            const message = typeof errorData.message === "string" && errorData.message.trim()
              ? errorData.message
              : UNCONFIRMED_REGISTER_ADDRESS_MESSAGE;
            toast(message);
            settleRejectedTurn(message);
            return { status: "rejected", reason: UNCONFIRMED_REGISTER_ADDRESS_REASON, turnRecorded: false };
          }
          // Ägarbeslut 2026-12-12: a repair past the two free ones on a
          // version waived after our fault. Nothing ran; the offer says what
          // it costs and only the customer's click resends it as paid.
          if (response.status === 409 && errorData?.reason === REPAIR_CAP_REACHED_REASON) {
            const message = typeof errorData.error === "string" && errorData.error.trim()
              ? errorData.error
              : "De två kostnadsfria reparationerna av den här versionen är använda.";
            settleRejectedTurn(announcePaidRepairOffer(message, {
              chatId,
              run: () => retryBuildRef?.current?.({
                chatId, message: messageText, options: { ...options, acceptPaidRepair: true },
              }),
            }));
            return { status: "rejected", reason: "repair_cap_reached", turnRecorded: false };
          }
          // SM-204: the version's repair cap (SM-200) refused the repair before
          // any work. The server's text is shown once; the reason and the time
          // the cap lifts let the automatic fix leave the version alone.
          if (response.status === 403 && errorData?.code === VERSION_REPAIR_CAP_CODE) {
            const message = typeof errorData.error === "string" && errorData.error.trim()
              ? errorData.error
              : "Den här versionen kan inte repareras igen just nu. Inga credits drogs.";
            const reopensAt = typeof errorData.reopensAt === "string" ? errorData.reopensAt : undefined;
            toast.error(message);
            settleRejectedTurn(message);
            return { status: "rejected", reason: VERSION_REPAIR_CAP_CODE, turnRecorded: false, ...(reopensAt && { reopensAt }) };
          }
          // SM-201: the server could not verify the automatic fix (a newer
          // version, a second attempt). Nothing ran or was charged; the turn
          // is settled quietly and the versions are read again.
          if (response.status === 409 && errorData?.reason === SYSTEM_AUTOFIX_UNVERIFIED_REASON) {
            const message = typeof errorData.error === "string" && errorData.error.trim()
              ? errorData.error
              : "Den automatiska rättningen startades inte. Inget debiterades.";
            mutateVersions();
            settleRejectedTurn(message);
            return { status: "rejected", reason: SYSTEM_AUTOFIX_UNVERIFIED_REASON, turnRecorded: false };
          }
          if (response.status === 409 && errorData?.code === "hero_correction_unavailable") {
            const message = "Öppna versionsdiagnostiken igen för att kontrollera det aktuella herovalet.";
            toast.error(message);
            mutateVersions();
            settleRejectedTurn(message);
            return { status: "rejected", reason: "hero_correction_unavailable", turnRecorded: false };
          }
          // SM-182: before the first version (plan mode) the gated turn is the
          // first build, so its draft keeps the customer's Byggval too. The
          // chat's level is kept per chat (`chat-generation-settings`).
          const gatedFirstBuildChoices = isFirstBuildAfterGate ? pendingInitDraftChoices() : {};
          if (isSajtmaskinAuthRequired(errorData)) {
            savePendingBuilderDraft({
              text: messageText,
              attachmentUrls: serializeAttachmentUrls(options.attachments),
              ...gatedFirstBuildChoices,
            });
            onAuthRequired?.("refine");
            setMessages((prev) =>
              prev.filter((m) => m.id !== userMessageId && m.id !== assistantMessageId),
            );
            return { status: "rejected", reason: "auth_required", turnRecorded: false };
          }
          // H25 D3: kreditgrinden nekade före user-raden. Kundens text ligger
          // kvar i rutan (och sparas för återkomsten från köpsidan), och
          // byggarens modal visar vägen till «Köp credits».
          if (isInsufficientCreditsRefusal(response.status, errorData)) {
            const message = buildApiErrorMessage({
              response,
              errorData,
              fallbackMessage: "Du behöver fler credits för att fortsätta.",
            });
            savePendingBuilderDraft({
              text: messageText,
              attachmentUrls: serializeAttachmentUrls(options.attachments),
              ...gatedFirstBuildChoices,
            });
            toast.error(message);
            settleRejectedTurn(message);
            onCreditsRequired?.();
            return { status: "rejected", reason: "insufficient_credits", turnRecorded: false };
          }
          throw new Error(
            buildApiErrorMessage({
              response,
              errorData,
              fallbackMessage: "Failed to send message",
            }),
          );
        }

        if (response.headers.get("content-type")?.includes("application/json")) {
          const reused = await response.json();
          if (reused.reusedBuildRequest === true && reused.id === chatId) {
            options.onTurnAccepted?.();
            const replayed = await followReplayedBuildRequest(chatId, order.id, streamController.signal, setMessages, touchStreamSafetyTimer);
            streamController.signal.throwIfAborted();
            return completeFollowedOrder(order, replayed);
          }
          throw new Error("Ogiltigt svar från byggströmmen");
        }
        // Servern har tagit emot turen: prompten bor i tråden från och med nu.
        // Bygget tar minuter, så den som håller ett utkast får veta det direkt.
        options.onTurnAccepted?.();
        streamOpened = true;
        const streamResult = await handleSseStream(
          response,
          {
            streamType: "send",
            assistantMessageId,
            selectedModelTier,
            chatId,
            setMessages,
            touchStreamSafetyTimer,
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
          },
          streamController.signal,
        );
        streamController.signal.throwIfAborted();
        finishBuildRequest(order.scope, order.id);
        // Byggval consumed on the answering turn — clear once a real version
        // lands so abandoned plan/contract choices cannot leak into the next
        // new chat in the same SPA session.
        if (isFirstBuildAfterGate && streamResult?.versionIdFromStream) {
          resetInitBuildChoices();
        }
        clearPendingBuilderDraft();
        const versionId = streamResult?.savedVersionId !== trimmedVersionId ? streamResult?.savedVersionId : undefined;
        const agentAttribution = {
          actionId: options.buildOrder?.agentActionId ?? options.agentActionId,
          turnId: options.buildOrder?.agentCustomerTurnId ?? options.agentCustomerTurnId,
        };
        if (versionId) dispatchBuilderVersionSaved({
          chatId, versionId, baseVersionId: trimmedVersionId || undefined, ...agentAttribution,
        });
        // The guards reverted the whole change and no version was created
        // (ägarbeslut 2026-12-10): the agent chat reports the base as unchanged.
        const unchanged = !versionId ? streamResult?.changeNotApplied : undefined;
        const unchangedBase = unchanged ? unchanged.baseVersionId || trimmedVersionId : undefined;
        if (unchanged && unchangedBase) dispatchBuilderVersionSaved({
          chatId, versionId: unchangedBase, baseVersionId: unchangedBase, outcomeId: order.id, ...agentAttribution,
          changeNotApplied: { reason: unchanged.reason },
        });
        return { status: "started", via: "stream", ...(versionId && { versionId }) };
      } catch (error) {
        if (error instanceof ConfirmedBuildFailure && pendingOrder) finishBuildRequest(pendingOrder.scope, pendingOrder.id);
        // Avbryt stops the build on the server too: the same text sent again
        // (Laga always is) must order anew, not follow the stopped build.
        // Only Avbryt tells the server (H24); a closed tab or another chat leaves the build running.
        if (pendingOrder && isBuildCancelled(streamController?.signal)) {
          finishBuildRequest(pendingOrder.scope, pendingOrder.id);
          void requestBuildStop({ chatId }, pendingOrder.id);
        }
        if (pendingOrder && isBuildRequestPending(pendingOrder.scope, pendingOrder.id)) {
          const pendingBuildRequestId = pendingOrder.id;
          setMessages((prev) => prev.map((m) => m.id === userMessageId ? { ...m, pendingBuildRequestId } : m));
          if (isStreamStalled(streamController?.signal) || (streamOpened && isBrokenStream(error, streamController?.signal))) {
            return await recoverStalledStream(pendingOrder);
          }
        }
        if (isClientInitiatedAbort(error, streamController)) {
          debugLog("AI", "Streaming send aborted by client");
          // Only Avbryt stops the build on the server; another client abort can leave it running.
          return isBuildCancelled(streamController?.signal)
            ? { status: "aborted", by: "client", stoppedByCustomer: true }
            : { status: "aborted", by: "client" };
        }
        if (isAbortLikeError(error)) {
          // Abort-shaped error that did NOT originate from our controller →
          // server/provider/proxy tore the stream down. Surface as a toast
          // so the user doesn't think the half-rendered output is final.
          debugLog("AI", "Streaming send aborted by server/provider");
          toast.error(
            "Strömmen avbröts av servern eller modellen. Försök igen — om det upprepas, prova en annan modell.",
          );
          return { status: "aborted", by: "server" };
        }

        const message = isNetworkError(error)
          ? CREATE_CHAT_CONNECTION_BROKEN_MESSAGE
          : error instanceof Error
            ? error.message
            : "Failed to send message";
        if (isNetworkError(error)) {
          debugLog("AI", "Send message stream disconnected; not retrying via non-streaming POST");
        } else {
          errorLog("AI", "Error sending streaming message", error);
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
        return { status: "failed", message };
      } finally {
        if (streamController && streamAbortRef.current === streamController) {
          clearStreamSafetyTimer();
        }
        // The timer is shared, but each request owns its own optimistic row.
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantMessageId && m.isStreaming ? { ...m, isStreaming: false } : m)),
        );
      }
    },
    [
      chatId,
      activeVersionId,
      userVersionSelection,
      latestKnownVersionId,
      appProjectId,
      createNewChat,
      enableImageGenerations,
      enableImageMaterialization,
      blobMediaPreference,
      imageGenerationPreference,
      scaffoldSelectionChangedRef,
      enableThinking,
      designThemePreset,
      systemPrompt,
      setMessages,
      setCurrentPreviewUrl,
      setPreviewBuildError,
      setPreviewProdBuild,
      applyPreviewHandoff,
      onVersionStatusRefresh,
      onDeterministicF3Settled,
      onGenerationComplete,
      onPreviewSessionMeta,
      selectedModelTier,
      isModelTierReady,
      buildIntent,
      setBuildIntent,
      buildMethod,
      promptHandoffId,
      scaffoldMode,
      scaffoldId,
      themeColors,
      promptAssistModel,
      promptAssistDeep,
      mutateVersions,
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

  return { sendMessage };
}
