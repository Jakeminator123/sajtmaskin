"use client";

import type { ChatMessage } from "@/lib/builder/types";
import type { BuildMethod } from "@/lib/builder/build-intent";
import type { ScaffoldMode } from "@/lib/gen/scaffolds/types";
import type { DesignTheme, ThemeColors } from "@/lib/builder/theme-presets";
import type { InitBriefOptions } from "@/lib/hooks/prompt-assist-types";
import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { toast } from "sonner";
import type { CreateChatOptions } from "./types";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import type { AuditComposerToken } from "@/lib/builder/audit-handoff";
import {
  pendingInitDraftChoices,
  savePendingBuilderDraft,
  serializeAttachmentUrls,
} from "@/lib/builder/pending-builder-draft";
import {
  BriefUsageReceiptError,
  isBuilderAuthRequiredError,
  ProjectLimitRefusalError,
} from "@/lib/hooks/chat/helpers-errors";
import { debugLog } from "@/lib/utils/debug";
import { pendingInitialBuild } from "@/lib/hooks/chat/build-request";
import { isImageRequestAttachment, isVideoRequestAttachment } from "@/lib/gen/request-metadata";
import { BUILD_CONTINUES_AFTER_LEAVING } from "@/lib/builder/chat-collapse-status";
import { revokeOpenClawBuildConsent } from "@/lib/openclaw/openclaw-store";

export type TemplateSwitchDialogState =
  | null
  | { kind: "abort-gen" | "new-chat"; templateId: string };

type Args = {
  chatId: string | null;
  templateId: string | null;
  scaffoldMode: ScaffoldMode;
  customInstructions: string;
  applyInstructionsOnce: boolean;
  promptAssistModel: string;
  themeColors: ThemeColors | null;
  selectedModelTier: ModelTier;
  /** SM-144: the level the customer chose for this new build; `null` for the default. */
  customerModelTier?: ModelTier | null;
  enableImageGenerations?: boolean;
  enableImageMaterialization?: boolean;
  blobMediaPreference?: boolean;
  imageGenerationPreference?: boolean;
  scaffoldSelectionChangedRef?: MutableRefObject<boolean>;
  enableThinking?: boolean;
  scaffoldId?: string | null;
  isCreatingChat: boolean;
  isAnyStreaming: boolean;
  isTemplateLoading: boolean;
  isPreparingPrompt: boolean;
  buildMethod: BuildMethod | null;
  designTheme: DesignTheme;
  appProjectId: string | null;
  linkedProjectId?: string | null;
  pendingBriefRef: MutableRefObject<Record<string, unknown> | null>;
  promptHandoffId?: string | null;
  auditHandoff?: AuditComposerToken | null;
  pendingInstructionsRef: MutableRefObject<string | null>;
  pendingInstructionsOnceRef: MutableRefObject<boolean | null>;
  templateInitAttemptKeyRef: MutableRefObject<string | null>;
  router: { replace: (url: string) => void; push: (url: string) => void };
  searchParams: { toString: () => string };
  setChatId: Dispatch<SetStateAction<string | null>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setCurrentPreviewUrl: Dispatch<SetStateAction<string | null>>;
  setSelectedVersionId: Dispatch<SetStateAction<string | null>>;
  setEntryIntentActive: Dispatch<SetStateAction<boolean>>;
  setIsPreparingPrompt: Dispatch<SetStateAction<boolean>>;
  setCustomInstructions: Dispatch<SetStateAction<string>>;
  setDesignTheme: Dispatch<SetStateAction<DesignTheme>>;
  generateDynamicInstructions: (
    message: string,
    options?: InitBriefOptions,
  ) => Promise<Record<string, unknown> | null>;
  createNewChat: (message: string, options?: CreateChatOptions, systemOverride?: string) => Promise<boolean>;
  /** `stoppedByCustomer`: the customer stopped the build (H24), and the server stops it too. */
  cancelActiveGeneration: (options?: { stoppedByCustomer?: boolean }) => void;
  resetBeforeCreateChat: () => void;
  applyAppProjectId: (nextProjectId: string | null, options?: { chatId?: string | null }) => void;
  isAuthReady?: boolean;
  isAuthenticated?: boolean;
  onAuthRequired?: (reason: "generation" | "refine") => void;
};

export function useBuilderPromptActions({
  chatId,
  templateId,
  scaffoldMode,
  customInstructions,
  applyInstructionsOnce,
  promptAssistModel,
  themeColors,
  selectedModelTier,
  customerModelTier = null,
  enableImageGenerations,
  enableImageMaterialization,
  blobMediaPreference,
  imageGenerationPreference,
  scaffoldSelectionChangedRef,
  enableThinking,
  scaffoldId,
  isCreatingChat,
  isAnyStreaming,
  isTemplateLoading,
  isPreparingPrompt,
  buildMethod,
  designTheme,
  appProjectId,
  linkedProjectId,
  pendingBriefRef,
  promptHandoffId = null,
  auditHandoff = null,
  pendingInstructionsRef,
  pendingInstructionsOnceRef,
  templateInitAttemptKeyRef,
  router,
  searchParams,
  setChatId,
  setMessages,
  setCurrentPreviewUrl,
  setSelectedVersionId,
  setEntryIntentActive,
  setIsPreparingPrompt,
  setCustomInstructions,
  setDesignTheme: _setDesignTheme,
  generateDynamicInstructions,
  createNewChat,
  cancelActiveGeneration,
  resetBeforeCreateChat: _resetBeforeCreateChat,
  applyAppProjectId: _applyAppProjectId,
  isAuthReady,
  isAuthenticated,
  onAuthRequired,
}: Args) {
  const [templateSwitchDialog, setTemplateSwitchDialog] = useState<TemplateSwitchDialogState>(null);
  const createPreparationInFlightRef = useRef(false);

  const applyTemplateSwitch = useCallback(
    (templateId: string) => {
      setTemplateSwitchDialog(null);
      pendingBriefRef.current = null;
      setChatId(null);
      setMessages([]);
      setCurrentPreviewUrl(null);
      setSelectedVersionId(null);
      setEntryIntentActive(false);
      templateInitAttemptKeyRef.current = null;
      const params = new URLSearchParams(searchParams.toString());
      params.delete("chatId");
      params.delete("prompt");
      params.delete("promptId");
      params.delete("source");
      params.set("templateId", templateId);
      router.replace(`/builder?${params.toString()}`);
    },
    [
      router,
      searchParams,
      setChatId,
      setCurrentPreviewUrl,
      setEntryIntentActive,
      setMessages,
      setSelectedVersionId,
      templateInitAttemptKeyRef,
      pendingBriefRef,
    ],
  );

  const confirmTemplateSwitchDialog = useCallback(() => {
    if (!templateSwitchDialog) return;
    if (templateSwitchDialog.kind === "abort-gen") {
      // The customer confirmed «Avbryta pågående generering?»: a stop exactly
      // like Avbryt (shell-content `handleCancelGeneration`). The server stops
      // the build and frees its locks at once, so the template's chat can build.
      revokeOpenClawBuildConsent();
      cancelActiveGeneration({ stoppedByCustomer: true });
      const tid = templateSwitchDialog.templateId;
      if (chatId) {
        setTemplateSwitchDialog({ kind: "new-chat", templateId: tid });
      } else {
        applyTemplateSwitch(tid);
      }
      return;
    }
    applyTemplateSwitch(templateSwitchDialog.templateId);
  }, [applyTemplateSwitch, cancelActiveGeneration, chatId, templateSwitchDialog]);

  const cancelTemplateSwitchDialog = useCallback(() => {
    setTemplateSwitchDialog(null);
  }, []);

  const captureInstructionSnapshot = useCallback(() => {
    pendingInstructionsRef.current = customInstructions.trim() || null;
    pendingInstructionsOnceRef.current = applyInstructionsOnce;
  }, [customInstructions, applyInstructionsOnce, pendingInstructionsRef, pendingInstructionsOnceRef]);

  const applyDynamicInstructionsForNewChat = useCallback(
    async (message: string, attachments?: CreateChatOptions["attachments"]): Promise<string | null> => {
      if (chatId) return null;
      const trimmed = message.trim();
      if (!trimmed) return null;
      if (auditHandoff?.payloadKind === "audit") {
        pendingBriefRef.current = null;
        const baseInstructions = customInstructions.trim();
        const combined = baseInstructions;
        if (combined) {
          setCustomInstructions(combined);
        }
        pendingInstructionsRef.current = combined || null;
        pendingInstructionsOnceRef.current = false;
        return combined || null;
      }
      setIsPreparingPrompt(true);
      // H09: an attached document (not a mood image or video) holds the content,
      // so the brief must not expand a short order. Same rule as the server brief.
      const attachedDocument = (attachments ?? []).some(
        (attachment) => !isImageRequestAttachment(attachment) && !isVideoRequestAttachment(attachment),
      );
      try {
        pendingBriefRef.current = await generateDynamicInstructions(trimmed, {
          forceDeepBrief: true,
          ...(attachedDocument ? { attachedDocument: true } : {}),
        });

        const baseInstructions = customInstructions.trim();
        const combined = baseInstructions;
        if (combined) {
          setCustomInstructions(combined);
        }
        pendingInstructionsRef.current = combined || null;
        pendingInstructionsOnceRef.current = false;
        return combined || null;
      } catch (error) {
        if (error instanceof BriefUsageReceiptError || error instanceof ProjectLimitRefusalError) {
          pendingBriefRef.current = null;
          throw error;
        }
        if (isBuilderAuthRequiredError(error)) throw error;
        debugLog("builder", "Dynamic instructions failed", error);
        return null;
      } finally {
        setIsPreparingPrompt(false);
      }
    },
    [
      chatId,
      customInstructions,
      generateDynamicInstructions,
          pendingBriefRef,
      auditHandoff,
      pendingInstructionsRef,
      pendingInstructionsOnceRef,
      setIsPreparingPrompt,
      setCustomInstructions,
    ],
  );

  const requestCreateChat = useCallback(
    async (message: string, options?: CreateChatOptions) => {
      const isNewChat = !chatId;
      // Template entries receive their chat + imported files from
      // POST /api/template (useBuilderEffects), never from a blank init. While
      // that import is still running — or after it failed — chatId is null.
      // Creating a chat here would run a full from-scratch init that silently
      // discards the template and generates an unrelated site (the "allt pajjar"
      // report). Block it: the template import re-runs on reload while
      // templateId stays in the URL.
      if (isNewChat && templateId) {
        toast.error(
          "Templaten laddas fortfarande eller kunde inte startas. Vänta ett ögonblick, eller använd «Försök igen» i förhandsvisningen.",
        );
        return false;
      }
      if (isAuthReady && isAuthenticated === false) {
        savePendingBuilderDraft({
          text: message,
          attachmentUrls: serializeAttachmentUrls(options?.attachments),
          ...pendingInitDraftChoices(customerModelTier),
        });
        onAuthRequired?.("generation");
        return false;
      }
      // The create callback captures the ids from this render. Waiting for the
      // brief cannot fill them in. Keep the draft until the server can resolve
      // either the app project or the linked project (resolveAppProjectIdForRequest).
      if (isNewChat && !appProjectId && !linkedProjectId) {
        toast.error("Projektet är inte redo än. Din text finns kvar. Försök igen om en stund.");
        return false;
      }
      if (
        isNewChat &&
        (createPreparationInFlightRef.current || isPreparingPrompt || isCreatingChat || isAnyStreaming)
      ) {
        toast("En skapning förbereds redan. Vänta en stund och försök igen.");
        return false;
      }

      if (isNewChat) {
        createPreparationInFlightRef.current = true;
      }

      setEntryIntentActive(false);
      // The deep brief before the create takes 10-20 s. Without these rows the
      // chat read "Ingen chat vald ännu" the whole time (prod 2026-11-11).
      // `createNewChat` replaces the list with its own rows; a create that
      // never starts removes them again below.
      const optimisticTurn = isNewChat && auditHandoff?.payloadKind !== "audit";
      const optimisticKey = Date.now();
      const optimisticIds = new Set([
        `user-pending-${optimisticKey}`,
        `assistant-pending-${optimisticKey}`,
      ]);
      let created = false;
      if (optimisticTurn) {
        setMessages([
          {
            id: `user-pending-${optimisticKey}`,
            role: "user",
            content: message,
            uiParts:
              buildMethod === "kostnadsfri" && promptHandoffId
                ? [{ type: "prompt-source", sourceKind: "kostnadsfri" }]
                : undefined,
          },
          {
            id: `assistant-pending-${optimisticKey}`,
            role: "assistant",
            content: "",
            thinking: "",
            isStreaming: true,
            uiParts: [],
          },
        ]);
      }
      try {
        const pending = isNewChat ? pendingInitialBuild(`${appProjectId ?? "new-chat"}:new`, message, options, {
          selectedModelTier, designThemePreset: designTheme, themeColors, scaffoldMode, buildMethod, promptAssistModel, promptHandoffId,
          systemPrompt: customInstructions.trim() || undefined,
          ...(enableImageGenerations !== undefined && { enableImageGenerations }),
          ...(enableImageMaterialization !== undefined && { enableImageMaterialization }),
          ...(blobMediaPreference !== undefined && { blobMediaPreference }),
          ...(imageGenerationPreference !== undefined && { imageGenerationPreference }),
          ...(enableThinking !== undefined && { enableThinking }),
          ...(scaffoldId !== undefined && { scaffoldId }),
        }, { projectId: appProjectId, scaffoldSelectionChanged: scaffoldSelectionChangedRef?.current }) : null;
        // A dropped build already has its immutable brief/body in storage. Reopen
        // it before calling /api/ai/brief again, including after a page reload.
        // L5b PR M: a start from the confirmed build basis runs no client brief;
        // the server writes its brief from the frozen revision.
        const prepared = Boolean(options?.preparation);
        if (prepared) pendingBriefRef.current = null;
        const userInstructions = pending || prepared ? null : await applyDynamicInstructionsForNewChat(message, options?.attachments);
        // Dynamic path sets pendingInstructionsRef synchronously to `combined`; captureInstructionSnapshot
        // would overwrite it with stale `customInstructions` from the previous render (setState is async).
        if (userInstructions == null) {
          captureInstructionSnapshot();
        }
        const systemOverride = userInstructions?.trim() ? userInstructions.trim() : undefined;
        created = await createNewChat(message, options, systemOverride);
        return created;
      } catch (error) {
        // SM-156: projekttaket nekade starten före briefen. Samma besked som
        // byggstartens 403; `false` låter rutan behålla texten och byggvalen
        // ligger kvar, eftersom inget bygge startade.
        if (error instanceof BriefUsageReceiptError || error instanceof ProjectLimitRefusalError) {
          toast.error(error.message);
          return false;
        }
        if (isBuilderAuthRequiredError(error)) {
          savePendingBuilderDraft({
            text: message,
            attachmentUrls: serializeAttachmentUrls(options?.attachments),
            ...pendingInitDraftChoices(customerModelTier),
          });
          onAuthRequired?.("generation");
          return false;
        }
        throw error;
      } finally {
        if (isNewChat) {
          createPreparationInFlightRef.current = false;
        }
        if (optimisticTurn && !created) {
          setMessages((prev) => prev.filter((m) => !optimisticIds.has(m.id)));
        }
      }
    },
    [
      applyDynamicInstructionsForNewChat,
      auditHandoff,
      buildMethod,
      captureInstructionSnapshot,
      chatId,
      promptHandoffId,
      setMessages,
      templateId,
      createNewChat,
      isAnyStreaming,
      isCreatingChat,
      isPreparingPrompt,
      isAuthReady,
      isAuthenticated,
      onAuthRequired,
      setEntryIntentActive,
      appProjectId,
      linkedProjectId,
      selectedModelTier,
      customerModelTier,
      designTheme,
      themeColors,
      scaffoldMode,
      customInstructions,
      enableImageGenerations,
      enableImageMaterialization,
      blobMediaPreference,
      imageGenerationPreference,
      scaffoldSelectionChangedRef,
      enableThinking,
      scaffoldId,
      promptAssistModel,
      pendingBriefRef,
    ],
  );

  const handleStartFromTemplate = useCallback(
    (templateId: string) => {
      if (!templateId) return;
      if (isTemplateLoading || isPreparingPrompt) {
        toast.error("Vänta tills nuvarande process är klar innan du väljer en ny v0-template.");
        return;
      }

      const hasActiveGeneration = isCreatingChat || isAnyStreaming;
      if (hasActiveGeneration) {
        setTemplateSwitchDialog({ kind: "abort-gen", templateId });
        return;
      }

      if (chatId) {
        setTemplateSwitchDialog({ kind: "new-chat", templateId });
        return;
      }

      applyTemplateSwitch(templateId);
    },
    [
      applyTemplateSwitch,
      chatId,
      isAnyStreaming,
      isCreatingChat,
      isPreparingPrompt,
      isTemplateLoading,
    ],
  );

  const handleGoHome = useCallback(() => {
    const buildRunning = isCreatingChat || isAnyStreaming;
    if (buildRunning || isTemplateLoading || isPreparingPrompt) {
      // Leaving is not a stop (H24): this tab lets go, and the build finishes on the server.
      cancelActiveGeneration();
      if (buildRunning) toast(BUILD_CONTINUES_AFTER_LEAVING);
    }
    router.push("/");
  }, [
    isAnyStreaming,
    isCreatingChat,
    isPreparingPrompt,
    isTemplateLoading,
    cancelActiveGeneration,
    router,
  ]);

  return {
    templateSwitchDialog,
    confirmTemplateSwitchDialog,
    cancelTemplateSwitchDialog,
    captureInstructionSnapshot,
    requestCreateChat,
    handleStartFromTemplate,
    handleGoHome,
  };
}
