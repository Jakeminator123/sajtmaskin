"use client";

import { builderResetHref } from "@/lib/builder/studio-ui";
import { engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { ChatMessage } from "@/lib/builder/types";
import type { PaletteState } from "@/lib/builder/palette";
import {
  DEFAULT_IMAGE_GENERATIONS,
  DEFAULT_MODEL_TIER,
  DEFAULT_PROMPT_ASSIST,
  DEFAULT_SCAFFOLD_ID,
  DEFAULT_SCAFFOLD_MODE,
} from "@/lib/builder/defaults";
import { DEFAULT_DESIGN_THEME, type DesignTheme } from "@/lib/builder/theme-presets";
import { clearPersistedMessages } from "@/lib/builder/messages-storage";
import {
  isDefaultProjectName,
  projectNameFromPrompt,
} from "@/lib/builder/project-name-suggestion";
import { createProject, saveProjectData } from "@/lib/projects/project-client";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction, type TransitionStartFunction } from "react";
import { toast } from "sonner";

type Args = {
  chatId: string | null;
  chatIdParam: string | null;
  projectParam: string | null;
  appProjectId: string | null;
  appProjectName: string | null;
  pendingProjectName: string | null;
  isAuthenticated: boolean;
  isSavingProject: boolean;
  messages: ChatMessage[];
  resolvedPrompt: string | null;
  currentPreviewUrl: string | null;
  activeVersionId: string | null;
  paletteState: PaletteState;
  pendingInstructionsRef: MutableRefObject<string | null>;
  pendingInstructionsOnceRef: MutableRefObject<boolean | null>;
  pendingBriefRef: MutableRefObject<Record<string, unknown> | null>;
  hasLoadedInstructions: MutableRefObject<boolean>;
  hasLoadedInstructionsOnce: MutableRefObject<boolean>;
  router: { replace: (url: string) => void; push: (url: string) => void };
  searchParams: { toString: () => string; get: (key: string) => string | null };
  startUiTransition: TransitionStartFunction;
  setChatId: Dispatch<SetStateAction<string | null>>;
  setAppProjectId: Dispatch<SetStateAction<string | null>>;
  setAppProjectName: Dispatch<SetStateAction<string | null>>;
  setPendingProjectName: Dispatch<SetStateAction<string | null>>;
  setCurrentPreviewUrl: Dispatch<SetStateAction<string | null>>;
  setPreviewRefreshToken: Dispatch<SetStateAction<number>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setIsImportModalOpen: Dispatch<SetStateAction<boolean>>;
  setIsSavingProject: Dispatch<SetStateAction<boolean>>;
  setSelectedModelTier: Dispatch<SetStateAction<ModelTier>>;
  setPromptAssistModel: Dispatch<SetStateAction<string>>;
  setPromptAssistDeep: Dispatch<SetStateAction<boolean>>;
  setEnableImageGenerations: Dispatch<SetStateAction<boolean>>;
  setDesignTheme: Dispatch<SetStateAction<DesignTheme>>;
  setScaffoldMode: Dispatch<SetStateAction<"off" | "auto" | "manual">>;
  setScaffoldId: Dispatch<SetStateAction<string | null>>;
  setCustomInstructions: Dispatch<SetStateAction<string>>;
  setApplyInstructionsOnce: Dispatch<SetStateAction<boolean>>;
  setDeployNameInput: Dispatch<SetStateAction<string>>;
  setDeployNameDialogOpen: Dispatch<SetStateAction<boolean>>;
  setExternalProjectId: Dispatch<SetStateAction<string | null>>;
  setIsIntentionalReset: Dispatch<SetStateAction<boolean>>;
  setAuthModalReason: Dispatch<SetStateAction<"builder" | "save" | "generation" | "refine" | null>>;
};

export function useBuilderProjectActions({
  chatId,
  chatIdParam,
  projectParam,
  appProjectId,
  appProjectName: _appProjectName,
  pendingProjectName,
  isAuthenticated: _isAuthenticated,
  isSavingProject,
  messages,
  resolvedPrompt,
  currentPreviewUrl,
  activeVersionId,
  paletteState,
  pendingInstructionsRef,
  pendingInstructionsOnceRef,
  pendingBriefRef,
  hasLoadedInstructions,
  hasLoadedInstructionsOnce,
  router,
  searchParams,
  startUiTransition,
  setChatId,
  setAppProjectId,
  setAppProjectName,
  setPendingProjectName,
  setCurrentPreviewUrl,
  setPreviewRefreshToken,
  setMessages,
  setIsImportModalOpen,
  setIsSavingProject,
  setSelectedModelTier,
  setPromptAssistModel,
  setPromptAssistDeep,
  setEnableImageGenerations,
  setDesignTheme,
  setScaffoldMode,
  setScaffoldId,
  setCustomInstructions,
  setApplyInstructionsOnce,
  setDeployNameInput,
  setDeployNameDialogOpen,
  setExternalProjectId,
  setIsIntentionalReset,
  setAuthModalReason: _setAuthModalReason,
}: Args) {
  const applyAppProjectId = useCallback(
    (nextProjectId: string | null, options: { chatId?: string | null } = {}) => {
      if (!nextProjectId) return;
      setAppProjectId((prev) => (prev === nextProjectId ? prev : nextProjectId));
      const resolvedChatId = options.chatId ?? chatId;
      if (!resolvedChatId) return;
      if (projectParam === nextProjectId && chatIdParam === resolvedChatId) return;
      const params = new URLSearchParams(searchParams.toString());
      params.delete("new");
      params.set("chatId", resolvedChatId);
      params.set("project", nextProjectId);
      router.replace(`/builder?${params.toString()}`);
    },
    [chatId, chatIdParam, projectParam, router, searchParams, setAppProjectId],
  );

  const resolveSuggestedProjectName = useCallback(
    (hostingFallback?: string | null) => {
      // An explicitly chosen name is used verbatim — never truncated.
      const preferred = pendingProjectName?.trim();
      if (preferred && !isDefaultProjectName(preferred)) return preferred;
      const firstUserMessage = messages.find(
        (m) => m.role === "user" && typeof m.content === "string",
      );
      // The business name or a short description from the prompt, never its
      // first words: "Bygg en hemsida för Café Lindgren, ett" became the
      // publish name and address in the rig test 2026-11-11 (V-03).
      const promptBase = firstUserMessage?.content?.trim() || resolvedPrompt?.trim();
      if (promptBase) {
        const suggestion = projectNameFromPrompt(promptBase);
        if (suggestion) return suggestion;
      }
      const hostingName = hostingFallback?.trim();
      if (hostingName) return hostingName;
      return chatId ? `sajtmaskin-${chatId}` : "sajtmaskin";
    },
    [pendingProjectName, messages, resolvedPrompt, chatId],
  );

  const handleSaveProject = useCallback(async () => {
    if (isSavingProject) return;
    if (!chatId) {
      toast.error("Ingen chat att spara ännu.");
      return;
    }

    setIsSavingProject(true);
    try {
      if (!activeVersionId) {
        throw new Error("Ingen aktiv version att spara. Välj en version och försök igen.");
      }
      const response = await fetch(
        `${engineChatBaseUrl(chatId)}/files?versionId=${encodeURIComponent(activeVersionId)}`,
      );
      const data = (await response.json().catch(() => null)) as {
        files?: Array<{ name: string; content: string }>;
      } | null;
      if (
        !response.ok ||
        !Array.isArray(data?.files) ||
        data.files.length === 0 ||
        !data.files.every(
          (file) => file && typeof file.name === "string" && file.name.trim().length > 0 &&
            typeof file.content === "string",
        )
      ) {
        throw new Error("Kunde inte hämta versionens filer. Projektet har inte sparats. Försök igen.");
      }
      const files = data.files;
      let targetProjectId = appProjectId;
      if (!targetProjectId) {
        const firstUserMessage = messages.find(
          (m) => m.role === "user" && typeof m.content === "string",
        );
        const preferredName = pendingProjectName?.trim();
        const name =
          preferredName ||
          projectNameFromPrompt(firstUserMessage?.content ?? "") ||
          `Projekt ${new Date().toLocaleDateString("sv-SE")}`;
        const description = firstUserMessage?.content?.trim().slice(0, 100);

        const created = await createProject(name, undefined, description);
        targetProjectId = created.id;
        setAppProjectId(created.id);
        setAppProjectName(created.name);

        const params = new URLSearchParams(searchParams.toString());
        params.set("project", created.id);
        params.set("chatId", chatId);
        router.replace(`/builder?${params.toString()}`);
      }

      await saveProjectData(targetProjectId, {
        chatId,
        ...(currentPreviewUrl ? { previewUrl: currentPreviewUrl } : {}),
        files,
        messages,
        meta: { palette: paletteState },
      });
      toast.success("Projekt sparat.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Kunde inte spara projektet.");
    } finally {
      setIsSavingProject(false);
    }
  }, [
    isSavingProject,
    chatId,
    appProjectId,
    activeVersionId,
    currentPreviewUrl,
    messages,
    paletteState,
    pendingProjectName,
    router,
    searchParams,
    setAppProjectId,
    setAppProjectName,
    setIsSavingProject,
  ]);

  const resetToNewChat = useCallback(() => {
    setIsIntentionalReset(true);
    if (typeof window !== "undefined") {
      localStorage.removeItem("sajtmaskin:lastChatId");
      localStorage.removeItem("sajtmaskin:lastProjectId");
    }
    if (chatId) {
      clearPersistedMessages(chatId);
    }
    pendingInstructionsRef.current = null;
    pendingInstructionsOnceRef.current = null;
    pendingBriefRef.current = null;
    hasLoadedInstructions.current = false;
    hasLoadedInstructionsOnce.current = false;

    setChatId(null);
    setMessages([]);
    setCurrentPreviewUrl(null);
    setAppProjectId(null);

    router.replace(builderResetHref(searchParams));
    startUiTransition(() => {
      setAppProjectId(null);
      setAppProjectName(null);
      setPendingProjectName(null);
      setDeployNameInput("");
      setDeployNameDialogOpen(false);
      setExternalProjectId(null);
      setCurrentPreviewUrl(null);
      setPreviewRefreshToken(0);
      setMessages([]);
      setIsImportModalOpen(false);
      setSelectedModelTier(DEFAULT_MODEL_TIER);
      setPromptAssistModel(DEFAULT_PROMPT_ASSIST.model);
      setPromptAssistDeep(DEFAULT_PROMPT_ASSIST.deep);
      setEnableImageGenerations(DEFAULT_IMAGE_GENERATIONS);
      setDesignTheme(DEFAULT_DESIGN_THEME);
      setScaffoldMode(DEFAULT_SCAFFOLD_MODE);
      setScaffoldId(DEFAULT_SCAFFOLD_ID);
      setCustomInstructions("");
      setApplyInstructionsOnce(false);
    });
  }, [
    router,
    searchParams,
    chatId,
    startUiTransition,
    pendingInstructionsRef,
    pendingInstructionsOnceRef,
    pendingBriefRef,
    hasLoadedInstructions,
    hasLoadedInstructionsOnce,
    setChatId,
    setAppProjectId,
    setAppProjectName,
    setPendingProjectName,
    setDeployNameInput,
    setDeployNameDialogOpen,
    setExternalProjectId,
    setCurrentPreviewUrl,
    setPreviewRefreshToken,
    setMessages,
    setIsImportModalOpen,
    setSelectedModelTier,
    setPromptAssistModel,
    setPromptAssistDeep,
    setEnableImageGenerations,
    setDesignTheme,
    setScaffoldMode,
    setScaffoldId,
    setCustomInstructions,
    setApplyInstructionsOnce,
    setIsIntentionalReset,
  ]);

  return {
    applyAppProjectId,
    resolveSuggestedProjectName,
    handleSaveProject,
    resetToNewChat,
  };
}
