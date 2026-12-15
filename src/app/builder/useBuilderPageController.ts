"use client";

import type { ChatMessage } from "@/lib/builder/types";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { explicitBuilderUi } from "@/lib/builder/studio-ui";
import { useChat } from "@/lib/hooks/useChat";
import { useCssValidation } from "@/lib/hooks/useCssValidation";
import { usePersistedChatMessages } from "@/lib/hooks/usePersistedChatMessages";
import { useSketchRenderRefresh } from "@/lib/hooks/useSketchRenderRefresh";
import { useInitBrief } from "@/lib/hooks/useInitBrief";
import { useChatMessaging } from "@/lib/hooks/chat/useChatMessaging";
import { useVersions } from "@/lib/hooks/useVersions";
import { useChatReadiness } from "@/lib/hooks/useChatReadiness";
import { useAuth, useAuthStore } from "@/lib/auth/auth-store";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import type { ChatGenerationSettings, CreatedChatGenerationSettings } from "@/lib/builder/chat-generation-settings";

import { useBuilderCallbacks } from "./useBuilderCallbacks";
import { useBuilderDeployActions } from "./useBuilderDeployActions";
import { useBuilderDerivedState, type ChatData } from "./useBuilderDerivedState";
import { useBuilderEffects } from "./useBuilderEffects";
import { useBuilderProjectActions } from "./useBuilderProjectActions";
import { useBuilderPromptActions } from "./useBuilderPromptActions";
import { useBuilderState } from "./useBuilderState";
import { useDeploymentHistory } from "./useDeploymentHistory";
import { useProjectThumbnail } from "./useProjectThumbnail";
import { useBuilderVmPreview } from "./useBuilderVmPreview";
import { usePreviewSession } from "./usePreviewSession";
import { isShimOrMissingPreviewUrl } from "@/lib/gen/preview/legacy/compatibility-shim";
import { presentReadinessFailure } from "@/lib/gen/preview/readiness-failure";
import { useBuilderActiveVersionInfo } from "./page-controller/useBuilderActiveVersionInfo";
import { useBuilderAutoStartGeneration } from "./page-controller/useBuilderAutoStartGeneration";
import { useQuickStartFollowup } from "./page-controller/useQuickStartFollowup";
import { useBuilderDeploymentStatusSync } from "./page-controller/useBuilderDeploymentStatusSync";
import { useBuilderEntryHydration } from "./page-controller/useBuilderEntryHydration";
import { useBuilderFeatureFlags } from "./page-controller/useBuilderFeatureFlags";
import { useBuilderFilesContext } from "./page-controller/useBuilderFilesContext";
import { useBuilderGenerationPreferences } from "./page-controller/useBuilderGenerationPreferences";
import { useNewBuildDefaultTier } from "./page-controller/useNewBuildDefaultTier";
import { useBuilderUserVersionSelection } from "./page-controller/useBuilderUserVersionSelection";
import { useBuilderInstructionPreferences } from "./page-controller/useBuilderInstructionPreferences";
import { useBuilderPreviewVersionSync } from "./page-controller/useBuilderPreviewVersionSync";
import { useBuilderProjectHydration } from "./page-controller/useBuilderProjectHydration";
import { useNameProjectOnFirstBuild } from "./page-controller/project-naming";
import { useBuilderRouteFeedback } from "./page-controller/useBuilderRouteFeedback";
import { useBuilderVersionNotices } from "./page-controller/useBuilderVersionNotices";
import {
  markPendingCreatedVersion,
  useBuilderVersionSelectionSync,
  type PendingCreatedVersion,
} from "./page-controller/useBuilderVersionSelectionSync";
import { usePreviewHandoff } from "./page-controller/usePreviewHandoff";
import { planImportedProjectHandoff } from "./import-project-handoff";
import type { ImportInitSuccess } from "@/lib/import/import-init-contract";

/**
 * Builder page facade. Owns the shared wiring between the builder's hooks and
 * the view model handed to `BuilderShellContent`; the per-responsibility
 * effects live in `./page-controller/*` and are composed here in a fixed order.
 */
export function useBuilderPageController(workspaceRouter?: ReturnType<typeof useRouter>) {
  const appRouter = useRouter();
  const router = workspaceRouter ?? appRouter;
  const searchParams = useSearchParams();
  const [, startUiTransition] = useTransition();
  // V-07 (2026-11-11): «Ny chatt» frågar i en vanlig dialog, inte i
  // webbläsarens confirm(), och texten säger det som stämmer: den nuvarande
  // chatten finns kvar i historiken.
  const [newChatConfirmOpen, setNewChatConfirmOpen] = useState(false);
  const { user: authUser, fetchUser, isAuthenticated, isLoading: isAuthLoading, isInitialized } = useAuth();
  // H19: förvalets hämtning av kontot loggar inte ut kunden på ett tillfälligt fel.
  const refreshAccount = useAuthStore((state) => state.refreshAccount);
  const [authModalReason, setAuthModalReason] = useState<
    "builder" | "save" | "generation" | "refine" | "credits" | null
  >(null);
  const [tipsEnabled, setTipsEnabled] = useState(false);

  const state = useBuilderState(searchParams);

  // Destructure state for clean effect dependency tracking.
  // Setters (from useState) and refs (from useRef) are stable across
  // renders — including them in dep arrays is safe and avoids the need
  // for eslint-disable comments.
  const {
    appProjectId, applyInstructionsOnce, buildIntentParam, buildMethod,
    chatId, chatIdParam, currentPreviewUrl, customInstructions,
    designTheme, enableBlobMedia, enableImageGenerations, enableThinking,
    entry, entryIntentActive, hasEntryParams, isIntentionalReset,
    projectParam, promptId, promptParam, resolvedPrompt, selectedModelTier,
    selectedVersionId, serverProjectChatId, serverProjectDemoUrl,
    serverProjectPreviewOverrideUrl, serverProjectPreviewOverrideVersionId,
    clearedPreviewVersionId,
    showStructuredChat, templateId, externalProjectId,
    setApplyInstructionsOnce, setAppProjectId, setAppProjectName,
    setAuditPromptLoaded, setBuildIntent, setBuildMethod, setChatId,
    setCurrentPreviewUrl, setCurrentPageCode, setCustomInstructions,
    setDesignTheme, setEnableBlobMedia,
    setEnableImageGenerations, setEnableThinking, setEntryIntentActive,
    setExistingUiComponents,
    setIsImageGenerationsSupported, setIsIntentionalReset, setIsMediaEnabled,
    setMessages, setPreviewRefreshToken,
    setResolvedPrompt, setSelectedModelTier, setSelectedVersionId,
    setServerProjectChatId, setServerProjectDemoUrl, setServerProjectMessages,
    setServerProjectPreviewOverrideUrl, setServerProjectPreviewOverrideVersionId,
    setClearedPreviewVersionId,
    setShowStructuredChat, setExternalProjectId,
    autoProjectInitRef, featureWarnedRef,
    hasLoadedInstructions, hasLoadedInstructionsOnce, lastActiveVersionIdRef,
    lastProjectIdRef,
    pendingBriefRef,
    pendingInstructionsOnceRef, pendingInstructionsRef,
    filesContextKeyRef, promptFetchDoneRef,
    promptFetchInFlightRef,
  } = state;
  const effectiveImageGenerations = state.enableImageGenerations && state.isImageGenerationsSupported;

  const {
    bumpPreviewRefreshToken,
    applyPreviewHandoff,
    currentPreviewUrlRef,
    lastPreviewHandoffKeyRef,
    appliedPreviewHandoffKeysRef,
  } = usePreviewHandoff({
    currentPreviewUrl,
    setCurrentPreviewUrl,
    setPreviewRefreshToken,
  });

  // Read-only status refresh after generation and explicit user actions.
  const [versionStatusNonce, setVersionStatusNonce] = useState(0);
  const bumpVersionStatusRefresh = useCallback(() => {
    setVersionStatusNonce((n) => n + 1);
  }, []);

  const resetRecoverAfterBootstrapRef = useRef<(() => void) | null>(null);
  // Fresh-version grace for ids THIS client just created (generation done, F3
  // settle, quick edit). Owned here because `useBuilderDeployActions` runs
  // before `useBuilderVersionSelectionSync` in the hook order; both need it.
  const pendingCreatedVersionRef = useRef<PendingCreatedVersion | null>(null);
  const pendingImportHandoffRef = useRef<{ chatId: string; projectId: string } | null>(null);
  const shouldHoldChatHooksForFreshEntry = Boolean(
    chatId && !chatIdParam && !templateId && hasEntryParams && entryIntentActive,
  );
  const readyForChatHooks = Boolean(chatId) && !shouldHoldChatHooksForFreshEntry;
  const chatHooksChatId = readyForChatHooks ? chatId : null;

  // ── External data hooks ──────────────────────────────────────────────
  const { chat, modelTier: serverModelTier, projectId: hydratedChatProjectId, mutate: mutateChat, isError: isChatError, isLoading: isChatLoading } =
    useChat(chatHooksChatId);

  const isAnyStreamingEarly = useMemo(
    () => state.messages.some((m) => Boolean(m.isStreaming)),
    [state.messages],
  );

  const { versions, chatStatus, mutate: mutateVersions, isLoading: isVersionsLoading } = useVersions(chatHooksChatId, {
    isGenerating: isAnyStreamingEarly,
    pauseWhileGenerating: true,
  });
  // A saved chat being opened (a return visit via the mail link, a project
  // link): the chat, its versions and the session are still being read, so a
  // missing preview is not known yet. SWR reports `isLoading` from the first
  // render, also on the server, until the first answer or error.
  const isOpeningChat = Boolean(chatHooksChatId) && (isChatLoading || isVersionsLoading || !isInitialized);

  const { versionlessAborted, chatHasNoVersion } = useBuilderVersionNotices({ versions, chatStatus });

  // ── Derived / memoized state ─────────────────────────────────────────
  const derived = useBuilderDerivedState({
    chatId: state.chatId,
    messages: state.messages,
    selectedVersionId: state.selectedVersionId,
    chat: chat as ChatData,
    versions,
    templateId: state.templateId,
    resolvedPrompt: state.resolvedPrompt,
    auditPromptLoaded: state.auditPromptLoaded,
    isMediaEnabled: state.isMediaEnabled,
    enableBlobMedia: state.enableBlobMedia,
  });

  const {
    selectedVersionIdRef,
    latestVersionIdRef,
    activeVersionFailedWithoutPreviewUrl,
  } = useBuilderActiveVersionInfo({
    selectedVersionId: state.selectedVersionId,
    latestVersionId: derived.latestVersionId,
    activeVersionId: derived.activeVersionId,
    effectiveVersionsList: derived.effectiveVersionsList,
  });

  const {
    readiness: deployReadiness,
    isLoading: isDeployReadinessLoading,
    isError: deployReadinessError,
    mutate: mutateDeployReadiness,
  } = useChatReadiness(chatHooksChatId, derived.activeVersionId, {
    isGenerating: isAnyStreamingEarly,
    pauseWhileGenerating: true,
  });
  const handleDeterministicF3Settled = useCallback(
    (payload: { versionId: string; selectVersion: boolean }) => {
      if (payload.selectVersion) {
        // Same fresh-version grace as generation done: the forked F3 row is
        // not in `/versions` yet when we select it.
        markPendingCreatedVersion(pendingCreatedVersionRef, payload.versionId);
        setSelectedVersionId(payload.versionId);
      }
      void mutateVersions();
      bumpVersionStatusRefresh();
      void mutateDeployReadiness();
    },
    [
      bumpVersionStatusRefresh,
      mutateDeployReadiness,
      mutateVersions,
      setSelectedVersionId,
    ],
  );

  // ── CSS validation ───────────────────────────────────────────────────
  const { validateAndFix: validateCss } = useCssValidation({ autoFix: true, showToasts: true });

  // ── Project actions ──────────────────────────────────────────────────
  const projectActions = useBuilderProjectActions({
    chatId: state.chatId,
    chatIdParam: state.chatIdParam,
    projectParam: state.projectParam,
    appProjectId: state.appProjectId,
    appProjectName: state.appProjectName,
    pendingProjectName: state.pendingProjectName,
    isAuthenticated,
    isSavingProject: state.isSavingProject,
    messages: state.messages,
    resolvedPrompt: state.resolvedPrompt,
    currentPreviewUrl: state.currentPreviewUrl,
    activeVersionId: derived.activeVersionId,
    pendingInstructionsRef: state.pendingInstructionsRef,
    pendingInstructionsOnceRef: state.pendingInstructionsOnceRef,
    pendingBriefRef: state.pendingBriefRef,
    hasLoadedInstructions: state.hasLoadedInstructions,
    hasLoadedInstructionsOnce: state.hasLoadedInstructionsOnce,
    router,
    searchParams,
    startUiTransition,
    setChatId: state.setChatId,
    setAppProjectId: state.setAppProjectId,
    setAppProjectName: state.setAppProjectName,
    setPendingProjectName: state.setPendingProjectName,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setPreviewRefreshToken: state.setPreviewRefreshToken,
    setMessages: state.setMessages,
    setIsImportModalOpen: state.setIsImportModalOpen,
    setIsSavingProject: state.setIsSavingProject,
    setSelectedModelTier: state.setSelectedModelTier,
    setPromptAssistModel: state.setPromptAssistModel,
    setPromptAssistDeep: state.setPromptAssistDeep,
    setEnableImageGenerations: state.setEnableImageGenerations,
    setDesignTheme: state.setDesignTheme,
    setScaffoldMode: state.setScaffoldMode,
    setScaffoldId: state.setScaffoldId,
    setCustomInstructions: state.setCustomInstructions,
    setApplyInstructionsOnce: state.setApplyInstructionsOnce,
    setDeployNameInput: state.setDeployNameInput,
    setDeployNameDialogOpen: state.setDeployNameDialogOpen,
    setExternalProjectId: state.setExternalProjectId,
    setIsIntentionalReset: state.setIsIntentionalReset,
    setAuthModalReason,
  });

  // ── Publish-state hydration (DB) ────────────────────────────────────
  // Rehydrate the "published"/"publish changes" state on mount so a reload
  // knows the live deployment + hosting project. The SSE stream (below) still
  // drives the in-session build/ready transitions and takes precedence.
  const {
    deployments: projectDeployments,
    project: hydratedProject,
    liveDeployment,
    latestFailedDeployment,
    hydrationFailed: deploymentHistoryHydrationFailed,
    refetch: refetchDeploymentHistory,
  } = useDeploymentHistory(chatHooksChatId);
  const hydratedVercelProjectName = hydratedProject?.vercelProjectName ?? null;

  // ── Project thumbnail (Mina projekt) ─────────────────────────────────
  // Fire-and-forget: screenshot the live preview → app_projects.thumbnail_path.
  useProjectThumbnail({
    appProjectId: state.appProjectId,
    previewUrl: state.currentPreviewUrl,
    versionId: derived.activeVersionId,
  });

  // ── Deploy actions ───────────────────────────────────────────────────
  const deployActions = useBuilderDeployActions({
    selectedVersionIdRef,
    latestVersionIdRef,
    pendingCreatedVersionRef,
    chatId: state.chatId,
    activeVersionId: derived.activeVersionId,
    activeDeploymentId: state.activeDeploymentId,
    deployReadiness,
    isDeploying: state.isDeploying,
    isMediaEnabled: state.isMediaEnabled,
    enableBlobMedia: state.enableBlobMedia,
    domainQuery: state.domainQuery,
    deployNameInput: state.deployNameInput,
    isDeployNameSaving: state.isDeployNameSaving,
    appProjectId: state.appProjectId,
    appProjectName: state.appProjectName,
    hydratedProjectName: hydratedVercelProjectName,
    applyInstructionsOnce: state.applyInstructionsOnce,
    pendingInstructionsRef: state.pendingInstructionsRef,
    pendingInstructionsOnceRef: state.pendingInstructionsOnceRef,
    setSelectedVersionId: state.setSelectedVersionId,
    setIsDeploying: state.setIsDeploying,
    setDomainManagerOpen: state.setDomainManagerOpen,
    setSeoReport: state.setSeoReport,
    setLastDeployVercelProjectId: state.setLastDeployVercelProjectId,
    setActiveDeploymentId: state.setActiveDeploymentId,
    setDomainResults: state.setDomainResults,
    setIsDomainSearching: state.setIsDomainSearching,
    setDeployNameDialogOpen: state.setDeployNameDialogOpen,
    setDeployNameError: state.setDeployNameError,
    setDeployNameInput: state.setDeployNameInput,
    setIsDeployNameSaving: state.setIsDeployNameSaving,
    setPendingProjectName: state.setPendingProjectName,
    setAppProjectName: state.setAppProjectName,
    setCustomInstructions: state.setCustomInstructions,
    setApplyInstructionsOnce: state.setApplyInstructionsOnce,
    resolveSuggestedProjectName: projectActions.resolveSuggestedProjectName,
    mutateChat,
    mutateVersions,
    validateCss,
  });
  const fetchHealthFeatures = deployActions.fetchHealthFeatures;

  // ── Deployment status SSE + publish-state hydration ──────────────────
  const deploymentStatus = useBuilderDeploymentStatusSync({
    activeDeploymentId: state.activeDeploymentId,
    setActiveDeploymentId: state.setActiveDeploymentId,
    latestFailedDeployment,
    refetchDeploymentHistory,
  });

  // ── Sandbox preview (Vercel VM) + session recover ───────────────────
  const vmPreview = useBuilderVmPreview({
    isAuthenticated,
    chatId: state.chatId,
    appProjectId: state.appProjectId,
    activeVersionId: derived.activeVersionId,
    effectiveVersionsList: derived.effectiveVersionsList,
    chat: chat as ChatData,
    isAnyStreamingEarly,
    isChatLoading,
    currentPreviewUrl: state.currentPreviewUrl,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    bumpPreviewRefreshToken,
    applyPreviewHandoff,
    mutateChat,
    mutateVersions,
    isShimOrMissingPreviewUrl,
    onBootstrapRecoverSucceeded: () => resetRecoverAfterBootstrapRef.current?.(),
  });

  const {
    previewBuildError,
    previewProdBuild,
    previewPending,
    previewSessionRecovering,
    activePreviewSessionMeta,
    setPreviewBuildError,
    setPreviewProdBuild,
    setPreviewPending,
    onPreviewSessionMeta,
    clearPreviewBuildError,
    clearPreviewSessionState,
    resetPreviewForNewChat,
  } = vmPreview;

  // Stabil identitet med flit (prod 2026-08-31): som inline-arrow byggdes den
  // om varje render och kaskadade genom usePreviewSession →
  // handlePreviewSessionSuspect → usePreviewIframe, vars kvitto-kedja då rev
  // sina egna /preview-status-frågor på varje builder-render. Vakten är numera
  // ref-immun mot instabila callbacks, men källan ska inte churna i onödan —
  // handlePreviewSessionSuspect matar även heartbeat och inspector.
  const handlePreviewRecoverFailed = useCallback(
    ({ reason, detail }: { reason: string; detail?: string | null }) => {
      if (reason === "build_error") {
        // The host verdict text is diagnostic material, not UI copy. Prod
        // chat 28af0778 saw "Live-preview stoppade på ett byggfel:" followed
        // by 30 lines of `GET / 200 in 3xms` for a page that simply rendered
        // client-side. `presentReadinessFailure` decides severity and wording;
        // the raw text survives only as collapsed detail.
        const presented = presentReadinessFailure(detail);
        setPreviewBuildError({
          stage:
            presented.severity === "info" ? "preview-unverified" : "preview-build-error",
          severity: presented.severity,
          title: presented.title,
          message: presented.message,
          detail: presented.detail,
        });
        setPreviewPending(false);
        return;
      }
      setPreviewBuildError({
        stage: "preview-recover",
        severity: "error",
        message:
          reason === "status_unavailable"
            ? "Live-preview kunde inte verifieras mot servern efter flera försök."
            : "Live-preview kunde inte återansluta efter flera försök.",
      });
      setPreviewPending(false);
    },
    [setPreviewBuildError, setPreviewPending],
  );

  // SM-074 (reviderad rotorsak): VM:en kan nyckla om preview-sessionen när en
  // follow-up bootar en hibernerad maskin — servern rapporterar då `running`
  // för rätt version under NY session/lifecycle. Adoptera identiteten via
  // samma onPreviewSessionMeta-ägare som SSE-handoffen använder; det ersätter
  // den stale identiteten och låter iframe-kedjan starta om och verifiera.
  const handlePreviewSessionRotated = useCallback(
    (meta: {
      previewSessionId: string;
      versionId: string;
      lifecycleToken: string | null;
      previewUrl?: string;
    }) => {
      onPreviewSessionMeta({
        previewSessionId: meta.previewSessionId,
        versionId: meta.versionId,
        lifecycleToken: meta.lifecycleToken,
      });
      // M03: same chat on the host's other origin form. Showing that URL keeps
      // the bridges' exact origin checks true for the document in the frame.
      if (meta.previewUrl) applyPreviewHandoff({ url: meta.previewUrl, versionId: meta.versionId });
    },
    [onPreviewSessionMeta, applyPreviewHandoff],
  );

  const { handlePreviewSessionSuspect, forcePreviewResync, resetRecoverAttempts, versionMismatchPayload } = usePreviewSession({
    chatId: state.chatId,
    activeVersionId: derived.activeVersionId,
    activeVersionFailedWithoutPreviewUrl,
    currentPreviewUrl: state.currentPreviewUrl,
    activePreviewSessionMeta,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setPreviewSessionRecovering: vmPreview.setPreviewSessionRecovering,
    previewBootstrapDoneKeysRef: vmPreview.previewBootstrapDoneKeysRef,
    setForcedPreviewRestartKey: vmPreview.setForcedPreviewRestartKey,
    setPreviewBootstrapRetryNonce: vmPreview.setPreviewBootstrapRetryNonce,
    onRecoverFailed: handlePreviewRecoverFailed,
  });
  /* eslint-disable react-hooks/refs -- wire bootstrap success callback without putting resetRecoverAttempts in effect deps */
  resetRecoverAfterBootstrapRef.current = resetRecoverAttempts;
  /* eslint-enable react-hooks/refs */

  const handleImportedRepoSuccess = useCallback(
    (result: ImportInitSuccess) => {
      const plan = planImportedProjectHandoff(result);
      pendingImportHandoffRef.current = {
        chatId: plan.nextChatId,
        projectId: plan.nextProjectId,
      };
      markPendingCreatedVersion(pendingCreatedVersionRef, plan.nextVersionId);
      setSelectedVersionId(plan.nextVersionId);
      setChatId(plan.nextChatId);
      projectActions.applyAppProjectId(plan.nextProjectId, { chatId: plan.nextChatId });
      setMessages([]);
      clearPreviewSessionState(plan.nextVersionId);
      setClearedPreviewVersionId(plan.nextVersionId);
      if (plan.nextPreviewUrl) {
        applyPreviewHandoff({
          url: plan.nextPreviewUrl,
          versionId: plan.nextVersionId,
          force: true,
        });
      } else {
        setCurrentPreviewUrl(null);
      }
      void mutateVersions();
    },
    [
      applyPreviewHandoff,
      clearPreviewSessionState,
      mutateVersions,
      projectActions,
      setChatId,
      setClearedPreviewVersionId,
      setCurrentPreviewUrl,
      setMessages,
      setSelectedVersionId,
    ],
  );

  const resetBeforeCreateChat = useCallback(() => {
    setCurrentPreviewUrl(null);
    currentPreviewUrlRef.current = null;
    lastPreviewHandoffKeyRef.current = null;
    appliedPreviewHandoffKeysRef.current.clear();
    setPreviewRefreshToken(0);
    resetPreviewForNewChat();
  }, [
    setCurrentPreviewUrl,
    setPreviewRefreshToken,
    resetPreviewForNewChat,
    currentPreviewUrlRef,
    lastPreviewHandoffKeyRef,
    appliedPreviewHandoffKeysRef,
  ]);

  // ── Chat messaging ───────────────────────────────────────────────────
  const createdChatSettingsRef = useRef<CreatedChatGenerationSettings | null>(null);
  const rememberCreatedChatSettings = useCallback((id: string, settings: ChatGenerationSettings) => {
    createdChatSettingsRef.current = { chatId: id, ...settings, imageGenerations: enableImageGenerations };
  }, [enableImageGenerations]);
  const requestedUi = explicitBuilderUi(searchParams.get("ui"));
  const { userVersionSelection, onUserVersionSelect } = useBuilderUserVersionSelection(state.chatId, state.appProjectId);
  const { isModelTierReady, setCustomerDesignTheme, setCustomerScaffoldMode, setCustomerScaffoldId, scaffoldSelectionChangedRef } = useBuilderGenerationPreferences({
    chatId,
    appProjectId: state.appProjectId,
    serverModelTier,
    createdChatSettingsRef,
    enableThinking,
    setEnableThinking,
    selectedModelTier,
    setSelectedModelTier,
    enableImageGenerations,
    setEnableImageGenerations,
    enableBlobMedia,
    setEnableBlobMedia,
    designTheme,
    setDesignTheme,
    setScaffoldMode: state.setScaffoldMode,
    setScaffoldId: state.setScaffoldId,
  });
  // H19 D3: ett nytt bygge förväljer Hög när kunden kan starta på Hög.
  const { setCustomerModelTier, resetNewBuildTier, isNewBuildTierReady, customerModelTier } = useNewBuildDefaultTier({
    chatId,
    templateId,
    buildMethod,
    user: authUser,
    isAuthInitialized: isInitialized,
    refreshAccount,
    selectedModelTier,
    setSelectedModelTier,
  });
  const { isCreatingChat, createNewChat, sendMessage: rawSendMessage, cancelActiveGeneration } =
    useChatMessaging({
      chatId: state.chatId,
      builderUi: requestedUi,
      activeVersionId: derived.activeVersionId,
      userVersionSelection,
      // 5-2 stale-base gate: the client's current notion of the newest version,
      // distinct from `activeVersionId` (which can be a deliberately-selected
      // older version). Forwarded as `meta.engineLatestKnownVersionId`.
      latestKnownVersionId: derived.latestVersionId,
      setChatId: state.setChatId,
      onChatCreated: rememberCreatedChatSettings,
      chatIdParam: state.chatIdParam,
      router,
      appProjectId: state.appProjectId,
      linkedProjectId: state.externalProjectId,
      selectedModelTier: state.selectedModelTier,
      customerModelTier,
      isModelTierReady,
      enableImageGenerations: effectiveImageGenerations,
      imageGenerationPreference: state.enableImageGenerations,
      enableImageMaterialization: derived.mediaEnabled,
      blobMediaPreference: state.enableBlobMedia,
      scaffoldSelectionChangedRef,
      enableThinking: state.effectiveThinking,
      chatPrivacy: state.chatPrivacy,
      designThemePreset: state.designTheme,
      systemPrompt: state.customInstructions,
      promptAssistModel: state.promptAssistModel,
      promptAssistDeep: state.promptAssistDeep,
      buildIntent: state.resolvedBuildIntent,
      setBuildIntent: state.setBuildIntent,
      buildMethod: state.buildMethod,
      scaffoldMode: state.scaffoldMode,
      scaffoldId: state.scaffoldId,
      themeColors: state.themeColors,
      pendingBriefRef: state.pendingBriefRef,
      promptHandoffId: state.promptHandoffId,
      isAuditHandoff: state.auditHandoff?.payloadKind === "audit",
      auditHandoffDomain: state.auditHandoff?.domain ?? null,
      mutateVersions,
      setCurrentPreviewUrl: state.setCurrentPreviewUrl,
      setPreviewBuildError,
      setPreviewProdBuild,
      setPreviewPending,
      applyPreviewHandoff,
      onVersionStatusRefresh: bumpVersionStatusRefresh,
      onDeterministicF3Settled: handleDeterministicF3Settled,
      onGenerationComplete: deployActions.handleGenerationComplete,
      onPreviewSessionMeta,
      onLinkedProjectId: (nextId) => state.setExternalProjectId(nextId),
      setMessages: state.setMessages,
      resetBeforeCreateChat,
      isAuthReady: isInitialized,
      isAuthenticated,
      onAuthRequired: (reason) => setAuthModalReason(reason),
      // H25 D3: kreditgrindens 402 öppnar köpvägen; texten i rutan ligger kvar.
      onCreditsRequired: () => setAuthModalReason("credits"),
      // H24: a build left running on the server is followed when its chat opens.
      resumeBuildOnOpen: true,
    });

  const sendMessage = rawSendMessage;

  // V-02 (2026-11-11): a build started in the builder left the project as
  // "Namnlöst projekt". The first build of a chat names a placeholder project
  // after the prompt; a name the user chose is never touched.
  const nameProjectOnFirstBuild = useNameProjectOnFirstBuild({
    appProjectId: state.appProjectId,
    appProjectName: state.appProjectName,
    setAppProjectName: state.setAppProjectName,
  });
  const createNewChatNamingProject = useCallback(
    (...args: Parameters<typeof createNewChat>) => {
      nameProjectOnFirstBuild(args[0]);
      return createNewChat(...args);
    },
    [createNewChat, nameProjectOnFirstBuild],
  );

  // ── Init brief (Deep Brief) ─────────────────────────────────────────
  const { generateDynamicInstructions } = useInitBrief({
    model: state.promptAssistModel,
    deep: state.promptAssistDeep,
    imageGenerations: effectiveImageGenerations,
    buildIntent: state.resolvedBuildIntent,
    themeColors: state.themeColors,
    designThemePreset: state.designTheme,
    appProjectId: state.appProjectId,
  });

  // ── Prompt actions ───────────────────────────────────────────────────
  const promptActions = useBuilderPromptActions({
    chatId: state.chatId,
    templateId: state.templateId,
    scaffoldMode: state.scaffoldMode,
    customInstructions: state.customInstructions,
    applyInstructionsOnce: state.applyInstructionsOnce,
    promptAssistModel: state.promptAssistModel,
    themeColors: state.themeColors,
    selectedModelTier: state.selectedModelTier,
    customerModelTier,
    enableImageGenerations: effectiveImageGenerations,
    imageGenerationPreference: state.enableImageGenerations,
    enableImageMaterialization: derived.mediaEnabled,
    blobMediaPreference: state.enableBlobMedia,
    scaffoldSelectionChangedRef,
    enableThinking: state.effectiveThinking,
    scaffoldId: state.scaffoldId,
    isCreatingChat,
    isAnyStreaming: derived.isAnyStreaming,
    isTemplateLoading: state.isTemplateLoading,
    isPreparingPrompt: state.isPreparingPrompt,
    buildMethod: state.buildMethod,
    designTheme: state.designTheme,
    appProjectId: state.appProjectId,
    linkedProjectId: state.externalProjectId,
    pendingBriefRef: state.pendingBriefRef,
    promptHandoffId: state.promptHandoffId,
    auditHandoff: state.auditHandoff,
    pendingInstructionsRef: state.pendingInstructionsRef,
    pendingInstructionsOnceRef: state.pendingInstructionsOnceRef,
    templateInitAttemptKeyRef: state.templateInitAttemptKeyRef,
    router,
    searchParams,
    setChatId: state.setChatId,
    setMessages: state.setMessages,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setSelectedVersionId: state.setSelectedVersionId,
    setEntryIntentActive: state.setEntryIntentActive,
    setIsPreparingPrompt: state.setIsPreparingPrompt,
    setCustomInstructions: state.setCustomInstructions,
    setDesignTheme: state.setDesignTheme,
    generateDynamicInstructions,
    createNewChat: createNewChatNamingProject,
    cancelActiveGeneration,
    resetBeforeCreateChat,
    applyAppProjectId: projectActions.applyAppProjectId,
    isAuthReady: isInitialized,
    isAuthenticated,
    onAuthRequired: (reason) => setAuthModalReason(reason),
  });

  // ── Preview / version callbacks ──────────────────────────────────────
  const builderCallbacks = useBuilderCallbacks({
    chatId: state.chatId,
    currentPreviewUrl: state.currentPreviewUrl,
    sendMessage,
    effectiveVersionsList: derived.effectiveVersionsList,
    bumpPreviewRefreshToken,
    lastPreviewHandoffKeyRef,
    appliedPreviewHandoffKeysRef,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setSelectedVersionId: state.setSelectedVersionId,
    onUserVersionSelect,
    setIsVersionPanelCollapsed: state.setIsVersionPanelCollapsed,
  });

  const routeMessages = Array.isArray((chat as { messages?: unknown[] } | null)?.messages)
    ? (((chat as { messages?: ChatMessage[] }).messages) ?? [])
    : [];
  const restoreMessages = routeMessages.length > 0 ? routeMessages : state.serverProjectMessages;
  const restoreMessagesChatId = routeMessages.length > 0 ? state.chatId : state.serverProjectChatId;

  // ── Persisted messages ───────────────────────────────────────────────
  usePersistedChatMessages({
    chatId: state.chatId,
    appProjectId: state.appProjectId,
    chatIdParam: state.chatIdParam,
    cancelActiveGeneration,
    isCreatingChat,
    isAnyStreaming: derived.isAnyStreaming,
    messages: state.messages,
    setMessages: state.setMessages,
    serverMessages: restoreMessages,
    serverMessagesChatId: restoreMessagesChatId,
  });
  // Leverans 4 §5 B: the rendered sketch check lands on the server's message after the turn.
  useSketchRenderRefresh({
    messages: state.messages,
    versions,
    isStreaming: derived.isAnyStreaming,
    refresh: mutateChat,
  });

  // ── Template init effects ────────────────────────────────────────────
  const { templateInitError, retryTemplateInit } = useBuilderEffects({
    auditPromptLoaded: state.auditPromptLoaded,
    templateId: state.templateId,
    chatId: state.chatId,
    isCreatingChat,
    isAnyStreaming: derived.isAnyStreaming,
    selectedModelTier: state.selectedModelTier,
    isModelTierReady: isNewBuildTierReady,
    enableImageGenerations: effectiveImageGenerations,
    onChatCreated: rememberCreatedChatSettings,
    appProjectId: state.appProjectId,
    applyAppProjectId: projectActions.applyAppProjectId,
    searchParams,
    router,
    setChatId: state.setChatId,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setIsTemplateLoading: state.setIsTemplateLoading,
    templateInitAttemptKeyRef: state.templateInitAttemptKeyRef,
  });

  // =====================================================================
  // EFFECTS — cross-cutting concerns, localStorage sync, URL sync
  // =====================================================================

  useBuilderEntryHydration({
    entry,
    chatId,
    chatIdParam,
    promptId,
    promptParam,
    projectParam,
    buildIntentParam,
    isAuthenticated,
    isAuthLoading,
    isCreatingChat,
    pendingImportHandoffRef,
    fetchUser,
    cancelActiveGeneration,
    pendingBriefRef,
    promptFetchDoneRef,
    promptFetchInFlightRef,
    router,
    searchParams,
    setAppProjectId,
    setAuditPromptLoaded,
    setAuthModalReason,
    setBuildIntent,
    setBuildMethod,
    setChatId,
    setCurrentPreviewUrl,
    setEntryIntentActive,
    setExternalProjectId,
    setMessages,
    setResolvedPrompt,
    setSelectedVersionId,
    setPromptHandoffId: state.setPromptHandoffId,
    setAuditHandoff: state.setAuditHandoff,
  });

  useBuilderProjectHydration({
    appProjectId,
    chatId,
    chatIdParam,
    entryKind: entry.entryKind,
    forceNew: entry.forceNew,
    hasEntryParams,
    isAuthLoading,
    projectParam,
    autoProjectInitRef,
    lastProjectIdRef,
    router,
    searchParams,
    setAppProjectId,
    setAppProjectName,
    setAuthModalReason,
    setClearedPreviewVersionId,
    setEntryIntentActive,
    setServerProjectChatId,
    setServerProjectDemoUrl,
    setServerProjectMessages,
    setServerProjectPreviewOverrideUrl,
    setServerProjectPreviewOverrideVersionId,
  });

  useBuilderInstructionPreferences({
    chatId,
    showStructuredChat,
    setShowStructuredChat,
    tipsEnabled,
    setTipsEnabled,
    customInstructions,
    setCustomInstructions,
    applyInstructionsOnce,
    setApplyInstructionsOnce,
    hasLoadedInstructionsRef: hasLoadedInstructions,
    hasLoadedInstructionsOnceRef: hasLoadedInstructionsOnce,
    pendingInstructionsRef,
    pendingInstructionsOnceRef,
  });

  useBuilderFeatureFlags({
    fetchHealthFeatures,
    featureWarnedRef,
    setIsImageGenerationsSupported,
    setIsMediaEnabled,
  });

  useBuilderRouteFeedback({
    chatId,
    isAuditEntry: entry.isAuditEntry,
    isChatError,
    promptId,
    pendingBriefRef,
    router,
    searchParams,
    setAuditPromptLoaded,
    setChatId,
    setCurrentPreviewUrl,
    setIsIntentionalReset,
    setMessages,
  });

  useBuilderVersionSelectionSync({
    chatId,
    chatIdParam,
    chatExternalProjectId: derived.chatExternalProjectId,
    entryIntentActive,
    externalProjectId,
    hasEntryParams,
    isIntentionalReset,
    selectedVersionId,
    versionIdSet: derived.versionIdSet,
    pendingCreatedVersionRef,
    pendingChatHandoffRef: pendingImportHandoffRef,
    router,
    setChatId,
    setExternalProjectId,
    setIsIntentionalReset,
    setSelectedVersionId,
  });

  const previewLifecycle = useBuilderPreviewVersionSync({
    activeVersionId: derived.activeVersionId,
    latestVersionId: derived.latestVersionId,
    effectiveVersionsList: derived.effectiveVersionsList,
    selectedVersionId,
    chat: chat as ChatData,
    chatId,
    clearedPreviewVersionId,
    currentPreviewUrl,
    currentPreviewUrlRef,
    lastActiveVersionIdRef,
    previewBuildError,
    previewPending,
    previewSessionRecovering,
    serverProjectChatId,
    serverProjectDemoUrl,
    serverProjectPreviewOverrideUrl,
    serverProjectPreviewOverrideVersionId,
    applyPreviewHandoff,
    appliedPreviewHandoffKeysRef,
    setClearedPreviewVersionId,
    setCurrentPreviewUrl,
    setPreviewPending,
    setPreviewRefreshToken,
  });

  const handleFilesSaved = useBuilderFilesContext({
    chatId,
    activeVersionId: derived.activeVersionId,
    previewRefreshToken: state.previewRefreshToken,
    filesContextKeyRef,
    promptFetchDoneRef,
    pendingCreatedVersionRef,
    mutateVersions,
    onVersionStatusRefresh: bumpVersionStatusRefresh,
    onRetryPreview: forcePreviewResync,
    onPreviewSessionMeta,
    setCurrentPageCode,
    setExistingUiComponents,
    setPreviewRefreshToken,
    setSelectedVersionId,
    state,
    vmPreview,
  });

  useBuilderAutoStartGeneration({
    isAuthenticated,
    templateId,
    buildMethod,
    resolvedPrompt,
    chatId,
    promptId,
    promptParam,
    guidedProjectId: entry.source === GUIDED_BUILD_SOURCE ? projectParam : null,
    hydratedPromptId: state.promptHandoffId,
    isModelTierReady: isNewBuildTierReady,
    setSelectedModelTier,
    promptActions,
  });

  // Alina start (2026-12-07): the quick proposal's first follow-up, on the
  // new-build default, Hög again since 2026-12-11.
  useQuickStartFollowup({
    isAuthenticated,
    chatId: state.chatId,
    appProjectId: state.appProjectId,
    latestVersionId: derived.latestVersionId,
    isStreaming: isAnyStreamingEarly,
    templateId,
    promptParam,
    isModelTierReady,
    selectedModelTier: state.selectedModelTier,
    setSelectedModelTier,
    sendMessage,
  });

  // =====================================================================
  // Return view model
  // =====================================================================
  return {
    // Auth
    authModalReason,
    setAuthModalReason,
    isAuthenticated,

    // Router
    router,
    searchParams,

    // State (pass through what the shell needs)
    chatId: state.chatId,
    messages: state.messages,
    buildMethod: state.buildMethod,
    selectedModelTier: state.selectedModelTier,
    promptAssistModel: state.promptAssistModel,
    promptAssistDeep: state.promptAssistDeep,
    customInstructions: state.customInstructions,
    applyInstructionsOnce: state.applyInstructionsOnce,
    enableImageGenerations: effectiveImageGenerations,
    enableThinking: state.enableThinking,
    chatPrivacy: state.chatPrivacy,
    setChatPrivacy: state.setChatPrivacy,
    isImageGenerationsSupported: state.isImageGenerationsSupported,
    isMediaEnabled: state.isMediaEnabled,
    enableBlobMedia: state.enableBlobMedia,
    showStructuredChat: state.showStructuredChat,
    tipsEnabled,
    designTheme: state.designTheme,
    scaffoldMode: state.scaffoldMode,
    scaffoldId: state.scaffoldId,
    isImportModalOpen: state.isImportModalOpen,
    isDeploying: state.isDeploying,
    isSavingProject: state.isSavingProject,
    isTemplateLoading: state.isTemplateLoading,
    templateInitError,
    retryTemplateInit,
    isPreparingPrompt: state.isPreparingPrompt,
    deployNameDialogOpen: state.deployNameDialogOpen,
    deployNameInput: state.deployNameInput,
    deployNameError: state.deployNameError,
    domainSearchOpen: state.domainSearchOpen,
    domainManagerOpen: state.domainManagerOpen,
    domainQuery: state.domainQuery,
    domainResults: state.domainResults,
    isDomainSearching: state.isDomainSearching,
    lastDeployVercelProjectId: state.lastDeployVercelProjectId,
    activeDeploymentId: state.activeDeploymentId,
    deploymentStatus: deploymentStatus.status,
    deploymentUrl: deploymentStatus.url,
    deploymentInspectorUrl: deploymentStatus.inspectorUrl,
    // Hydrated publish state (survives reloads; see useDeploymentHistory).
    projectDeployments,
    liveDeploymentUrl: liveDeployment?.url ?? null,
    liveDeploymentVersionId: liveDeployment?.versionId ?? null,
    liveDeploymentId: liveDeployment?.deploymentId ?? null,
    deploymentHistoryHydrationFailed,
    refetchDeploymentHistory,
    hydratedVercelProjectId: hydratedProject?.vercelProjectId ?? null,
    hydratedVercelProjectName,
    deployReadiness,
    isDeployReadinessLoading,
    isDeployReadinessError: Boolean(deployReadinessError),
    externalProjectId: state.externalProjectId,
    currentPreviewUrl: state.currentPreviewUrl,
    previewBuildError,
    previewProdBuild,
    previewPending,
    activePreviewSessionId: activePreviewSessionMeta?.previewSessionId ?? null,
    activePreviewLifecycleToken: activePreviewSessionMeta?.lifecycleToken,
    previewLifecycle,
    handleDeterministicF3Settled,
    handlePreviewSessionSuspect,
    handlePreviewSessionRotated,
    forcePreviewResync,
    versionMismatchPayload,
    clearPreviewBuildError,
    clearPreviewSessionState,
    serverProjectPreviewOverrideVersionId: state.serverProjectPreviewOverrideVersionId,
    previewRefreshToken: state.previewRefreshToken,
    bumpPreviewRefreshToken,
    versionStatusNonce,
    isVersionPanelCollapsed: state.isVersionPanelCollapsed,
    currentPageCode: state.currentPageCode,
    existingUiComponents: state.existingUiComponents,
    appProjectId: state.appProjectId,
    appProjectName: state.appProjectName,
    setAppProjectName: state.setAppProjectName,
    mediaProjectId: hydratedChatProjectId ?? state.appProjectId,

    // Setters the shell needs for onChange handlers. The tier slider is the
    // customer's own choice, which the new-build default never overrides (H19).
    setSelectedModelTier: setCustomerModelTier,
    /** SM-144: the composer's draft keeps the level only when the customer chose it. */
    customerModelTier,
    setPromptAssistDeep: state.setPromptAssistDeep,
    setCustomInstructions: state.setCustomInstructions,
    setApplyInstructionsOnce: state.setApplyInstructionsOnce,
    setEnableImageGenerations: state.setEnableImageGenerations,
    setEnableThinking: state.setEnableThinking,
    setEnableBlobMedia: state.setEnableBlobMedia,
    setShowStructuredChat: state.setShowStructuredChat,
    setTipsEnabled,
    setDesignTheme: setCustomerDesignTheme,
    setScaffoldMode: setCustomerScaffoldMode,
    setScaffoldId: setCustomerScaffoldId,
    setIsImportModalOpen: state.setIsImportModalOpen,
    setDeployNameDialogOpen: state.setDeployNameDialogOpen,
    setDeployNameInput: state.setDeployNameInput,
    setDeployNameError: state.setDeployNameError,
    setDomainSearchOpen: state.setDomainSearchOpen,
    setDomainManagerOpen: state.setDomainManagerOpen,
    seoReport: state.seoReport,
    setSeoReport: state.setSeoReport,
    setDomainQuery: state.setDomainQuery,
    setCurrentPreviewUrl: state.setCurrentPreviewUrl,
    setPreviewPending,
    setServerProjectPreviewOverrideUrl: state.setServerProjectPreviewOverrideUrl,
    setServerProjectPreviewOverrideVersionId: state.setServerProjectPreviewOverrideVersionId,
    setClearedPreviewVersionId: state.setClearedPreviewVersionId,
    setChatId: state.setChatId,
    setMessages: state.setMessages,

    // Derived
    isAnyStreaming: derived.isAnyStreaming,
    isAwaitingInput: derived.isAwaitingInput,
    isAwaitingPlanApproval: derived.isAwaitingPlanApproval,
    activeVersionId: derived.activeVersionId,
    latestVersionId: derived.latestVersionId,
    mediaEnabled: derived.mediaEnabled,
    initialPrompt: derived.initialPrompt,
    auditPromptLoaded: state.auditPromptLoaded,
    auditHandoff: state.auditHandoff,

    // External data
    versions,
    effectiveVersionsList: derived.effectiveVersionsList,
    versionIdSet: derived.versionIdSet,
    mutateVersions,

    // Messaging
    isCreatingChat,
    sendMessage,
    cancelActiveGeneration,

    // Project actions
    applyAppProjectId: projectActions.applyAppProjectId,
    handleImportedRepoSuccess,
    handleSaveProject: projectActions.handleSaveProject,
    resetToNewChat: useCallback(() => {
      if (state.chatId && state.messages.length > 0) {
        setNewChatConfirmOpen(true);
        return;
      }
      autoProjectInitRef.current = false;
      projectActions.resetToNewChat();
      resetNewBuildTier();
    }, [projectActions, autoProjectInitRef, state.chatId, state.messages.length, resetNewBuildTier]),
    newChatConfirmOpen,
    cancelNewChat: useCallback(() => setNewChatConfirmOpen(false), []),
    confirmNewChat: useCallback(() => {
      setNewChatConfirmOpen(false);
      autoProjectInitRef.current = false;
      projectActions.resetToNewChat();
      resetNewBuildTier();
    }, [projectActions, autoProjectInitRef, resetNewBuildTier]),

    // Deploy actions
    handleOpenDeployDialog: deployActions.handleOpenDeployDialog,
    handleDomainSearch: deployActions.handleDomainSearch,
    handleConfirmDeploy: deployActions.handleConfirmDeploy,
    // A3: manuell deploy-repair ("Publicera om med fix") + dess laddningsstate.
    republishWithFix: deployActions.republishWithFix,
    isRepublishRepairing: deployActions.isRepublishRepairing,

    // Prompt actions
    requestCreateChat: promptActions.requestCreateChat,
    handleStartFromTemplate: promptActions.handleStartFromTemplate,
    templateSwitchDialog: promptActions.templateSwitchDialog,
    confirmTemplateSwitchDialog: promptActions.confirmTemplateSwitchDialog,
    cancelTemplateSwitchDialog: promptActions.cancelTemplateSwitchDialog,
    handleGoHome: promptActions.handleGoHome,

    // Preview / version callbacks
    handleFixPreview: builderCallbacks.handleFixPreview,
    handleRestartGeneration: builderCallbacks.handleRestartGeneration,
    handleVersionSelect: builderCallbacks.handleVersionSelect,
    handleToggleVersionPanel: builderCallbacks.handleToggleVersionPanel,
    handleFilesSaved,
    versionlessAborted,
    chatHasNoVersion,
    isOpeningChat,

  };
}

export type BuilderViewModel = ReturnType<typeof useBuilderPageController>;
