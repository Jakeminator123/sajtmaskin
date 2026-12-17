"use client";

import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { useEffect, useState } from "react";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { toast } from "sonner";
import { normalizeBuildIntent, type BuildIntent, type BuildMethod } from "@/lib/builder/build-intent";
import { hydrateGuidedInitBuildChoices, resetInitBuildChoices } from "@/lib/builder/init-build-choices";
import { GUIDED_BUILD_SOURCE, readGuidedChoices } from "@/lib/builder/guided-build-choices";
import type { ChatMessage } from "@/lib/builder/types";
import { debugLog } from "@/lib/utils/debug";
import type { BuilderEntryState } from "../builder-entry";
import type { AuditComposerToken } from "@/lib/builder/audit-handoff";
import { shouldSkipFreshEntryChatReset } from "../import-project-handoff";

/** Max non-404 failures before stopping prompt handoff retries (avoids toast/network spam). */
const MAX_PROMPT_HANDOFF_RETRIES = 5;

type Params = {
  entry: BuilderEntryState;
  chatId: string | null;
  chatIdParam: string | null;
  promptId: string | null;
  promptParam: string | null;
  projectParam: string | null;
  buildIntentParam: BuildIntent;
  isAuthenticated: boolean;
  isAuthLoading: boolean;
  isCreatingChat: boolean;
  pendingImportHandoffRef?: MutableRefObject<{ chatId: string; projectId: string } | null>;
  fetchUser: () => Promise<unknown>;
  cancelActiveGeneration: () => void;
  pendingBriefRef: MutableRefObject<Record<string, unknown> | null>;
  promptFetchDoneRef: MutableRefObject<string | null>;
  promptFetchInFlightRef: MutableRefObject<string | null>;
  router: { replace: (url: string) => void };
  searchParams: ReadonlyURLSearchParams;
  setAppProjectId: Dispatch<SetStateAction<string | null>>;
  setAuditPromptLoaded: Dispatch<SetStateAction<boolean>>;
  setAuthModalReason: Dispatch<SetStateAction<"builder" | "save" | "generation" | "refine" | "credits" | null>>;
  setBuildIntent: Dispatch<SetStateAction<BuildIntent>>;
  setBuildMethod: Dispatch<SetStateAction<BuildMethod | null>>;
  setChatId: Dispatch<SetStateAction<string | null>>;
  setCurrentPreviewUrl: Dispatch<SetStateAction<string | null>>;
  setEntryIntentActive: Dispatch<SetStateAction<boolean>>;
  setExternalProjectId: Dispatch<SetStateAction<string | null>>;
  setMessages: Dispatch<SetStateAction<ChatMessage[]>>;
  setResolvedPrompt: Dispatch<SetStateAction<string | null>>;
  setSelectedVersionId: Dispatch<SetStateAction<string | null>>;
  setPromptHandoffId: Dispatch<SetStateAction<string | null>>;
  setAuditHandoff: Dispatch<SetStateAction<AuditComposerToken | null>>;
};

/**
 * Route/entry hydration on mount: prompt-handoff fetch, auth bootstrap,
 * build intent/method from the URL, and the resets that keep a fresh builder
 * entry from inheriting the previous session's chat state.
 */
export function useBuilderEntryHydration({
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
  setPromptHandoffId,
  setAuditHandoff,
}: Params) {
  const [promptFetchRetryNonce, setPromptFetchRetryNonce] = useState(0);
  const guidedProject = entry.source === GUIDED_BUILD_SOURCE ? projectParam : null;

  useEffect(() => {
    if (guidedProject) return () => resetInitBuildChoices();
  }, [guidedProject]);

  // Reset handoff retry counter when navigating to a different prompt id.
  useEffect(() => {
    setPromptFetchRetryNonce(0);
  }, [promptId]);

  // Prompt fetch
  useEffect(() => {
    if (entry.isTemplateEntry) return;
    if (!entry.shouldFetchPromptHandoff || !promptId) return;
    if (promptFetchDoneRef.current === promptId) return;
    if (promptFetchInFlightRef.current === promptId) return;
    promptFetchInFlightRef.current = promptId;
    let isActive = true;
    const controller = new AbortController();
    let retryTimer: number | null = null;

    const fetchPrompt = async () => {
      let shouldClearPromptId = false;
      try {
        const response = await fetch(`/api/prompts/${encodeURIComponent(promptId)}`, {
          signal: controller.signal,
        });
        const data = (await response.json().catch(() => null)) as {
          success?: boolean;
          prompt?: string;
          error?: string;
          projectId?: string | null;
          chatId?: string | null;
          source?: string;
          guidedChoices?: unknown;
          payloadKind?: string | null;
          domain?: string | null;
        } | null;
        if (!response.ok || !data?.prompt) {
          const failure = new Error(data?.error || "Prompten hittades inte") as Error & {
            status?: number;
          };
          failure.status = response.status;
          throw failure;
        }
        if (!isActive) return;
        promptFetchDoneRef.current = promptId;
        if (guidedProject || data.source === GUIDED_BUILD_SOURCE) {
          const choices = readGuidedChoices(data.source, data);
          if (!guidedProject || data.projectId !== guidedProject || !choices || chatIdParam || promptParam) {
            toast.error("De sparade byggvalen hör inte till den här beställningen.");
            setResolvedPrompt(null);
            setPromptHandoffId(null);
            setEntryIntentActive(false);
            shouldClearPromptId = true;
            return;
          }
          if (data.chatId) {
            const params = new URLSearchParams(searchParams.toString());
            params.delete("promptId");
            params.delete("new");
            params.set("chatId", data.chatId);
            setEntryIntentActive(false);
            setResolvedPrompt(null);
            setPromptHandoffId(null);
            router.replace(`/builder?${params.toString()}`);
            return;
          }
          hydrateGuidedInitBuildChoices(choices, guidedProject);
        }
        setEntryIntentActive(true);
        setResolvedPrompt(data.prompt);
        setPromptHandoffId(promptId);
        if (data.payloadKind === "audit") {
          setAuditHandoff({
            payloadKind: "audit",
            domain: typeof data.domain === "string" && data.domain.trim() ? data.domain : null,
          });
        }
        if (data.projectId) {
          setAppProjectId((prev) => prev ?? data.projectId!);
        }
        // The first accepted generation replaces this URL with its chat id.
        // Until then the saved choices can be restored after a reload.
        shouldClearPromptId = !guidedProject;
      } catch (error) {
        if (!isActive) return;
        if (controller.signal.aborted) return;
        if (error instanceof Error && error.name === "AbortError") return;
        const status = typeof (error as { status?: unknown })?.status === "number"
          ? ((error as { status?: number }).status ?? null)
          : null;
        if (status === 404 || (guidedProject && status === 409)) {
          debugLog("builder", "Prompt handoff missing", error);
          toast.error(status === 409 ? "De sparade byggvalen gick inte att läsa." : "Prompten hittades inte eller har redan använts.");
          setResolvedPrompt(null);
          setEntryIntentActive(false);
          promptFetchDoneRef.current = promptId;
          shouldClearPromptId = true;
          return;
        }
        debugLog("builder", "Prompt handoff fetch failed", error);
        if (promptFetchRetryNonce >= MAX_PROMPT_HANDOFF_RETRIES) {
          toast.error("Kunde inte hämta prompten efter flera försök. Ladda om sidan eller försök senare.", {
            id: "prompt-handoff-gave-up",
          });
          promptFetchDoneRef.current = promptId;
          shouldClearPromptId = true;
          return;
        }
        toast.error("Kunde inte hämta prompten just nu. Försök igen.", {
          id: "prompt-handoff-retry",
        });
        const delayMs = Math.min(1500 * 2 ** promptFetchRetryNonce, 12_000);
        retryTimer = window.setTimeout(() => {
          if (!isActive) return;
          setPromptFetchRetryNonce((value) => value + 1);
        }, delayMs);
      } finally {
        if (promptFetchInFlightRef.current === promptId) {
          promptFetchInFlightRef.current = null;
        }
        if (isActive) {
          setAuditPromptLoaded(true);
          if (shouldClearPromptId) {
            const nextParams = new URLSearchParams(searchParams.toString());
            nextParams.delete("promptId");
            nextParams.delete("new");
            const query = nextParams.toString();
            router.replace(query ? `/builder?${query}` : "/builder");
          }
        }
      }
    };

    void fetchPrompt();
    return () => {
      isActive = false;
      if (retryTimer) {
        window.clearTimeout(retryTimer);
      }
      controller.abort();
      if (promptFetchInFlightRef.current === promptId) {
        promptFetchInFlightRef.current = null;
      }
    };
  }, [
    entry.isTemplateEntry,
    entry.shouldFetchPromptHandoff,
    guidedProject,
    chatIdParam,
    promptParam,
    promptId,
    promptFetchDoneRef,
    promptFetchInFlightRef,
    promptFetchRetryNonce,
    setEntryIntentActive,
    setResolvedPrompt,
    setPromptHandoffId,
    setAuditHandoff,
    setAppProjectId,
    setAuditPromptLoaded,
    router,
    searchParams,
  ]);

  // Auth fetch
  useEffect(() => {
    fetchUser().catch(() => {});
  }, [fetchUser]);

  // Build intent / method sync
  useEffect(() => {
    setBuildIntent(normalizeBuildIntent(buildIntentParam));
  }, [buildIntentParam, setBuildIntent]);

  useEffect(() => {
    setBuildMethod(entry.buildMethodParam);
  }, [entry.buildMethodParam, setBuildMethod]);

  // Auth modal
  useEffect(() => {
    if (isAuthLoading) return;
    if (isAuthenticated) setAuthModalReason(null);
  }, [isAuthLoading, isAuthenticated, setAuthModalReason]);

  // Project param -> appProjectId
  useEffect(() => {
    if (projectParam) {
      setAppProjectId(projectParam);
    }
  }, [projectParam, setAppProjectId]);

  // Route entries without an explicit chatId must not inherit stale chat state
  // from the previous builder session. This is especially important when we
  // arrive via prompt handoff (`promptId`) or a fresh project URL.
  // Skip this reset if a create-chat request is in flight (chatId will arrive via SSE).
  useEffect(() => {
    if (
      shouldSkipFreshEntryChatReset({
        chatIdParam,
        isCreatingChat,
        pendingImportedChatId: pendingImportHandoffRef?.current?.chatId ?? null,
        currentChatId: chatId,
      })
    ) {
      if (chatIdParam && pendingImportHandoffRef?.current?.chatId === chatIdParam) {
        pendingImportHandoffRef.current = null;
      }
      return;
    }

    const routeRepresentsFreshBuilderEntry =
      entry.entryKind === "prompt-handoff" ||
      entry.entryKind === "template" ||
      entry.entryKind === "audit" ||
      Boolean(projectParam);
    if (!routeRepresentsFreshBuilderEntry) return;

    const shouldResetChatState = Boolean(chatId);
    const shouldResetResolvedPrompt = promptId !== null || promptParam !== null;
    if (!shouldResetChatState && !shouldResetResolvedPrompt) return;

    pendingBriefRef.current = null;

    if (shouldResetChatState) {
      // Drop abandoned Byggval from the previous chat session so a later new
      // chat cannot inherit plan/contract choices that never produced a version.
      // Only here — not on prompt-handoff re-fetch alone — so a failed create
      // can still retry with the same Byggval store.
      resetInitBuildChoices();
      // PR #355-triage #7 (backlog): en pågående generation-stream från den
      // förra sessionen måste avbrytas INNAN chat-state nollställs — annars
      // fortsätter den gamla streamen skriva meddelanden/versioner in i den
      // färska sessionens tomma state. Abort är idempotent (no-op utan
      // aktiv stream) och triggar client-abort-vägen, inte ett fel-svar.
      cancelActiveGeneration();
      setChatId(null);
      setMessages([]);
      setCurrentPreviewUrl(null);
      setSelectedVersionId(null);
      setExternalProjectId(null);
    }

    if (shouldResetResolvedPrompt) {
      promptFetchDoneRef.current = null;
      setResolvedPrompt(promptParam?.trim() || null);
    }
  }, [
    chatIdParam,
    projectParam,
    entry.entryKind,
    chatId,
    isCreatingChat,
    pendingImportHandoffRef,
    promptId,
    promptParam,
    pendingBriefRef,
    promptFetchDoneRef,
    cancelActiveGeneration,
    setChatId,
    setMessages,
    setCurrentPreviewUrl,
    setSelectedVersionId,
    setExternalProjectId,
    setResolvedPrompt,
  ]);

  // Load latest chat for project when project is in URL but chatId is not
  useEffect(() => {
    if (!projectParam || chatIdParam || chatId) return;
    // A sketch bookmark targets preparation even when this project also has a chat.
    if (entry.entryKind !== "project-restore" || searchParams.get("skiss") === "1") return;
    let isActive = true;
    const controller = new AbortController();

    const loadProjectChat = async () => {
      try {
        const res = await fetch(
          `/api/projects/${encodeURIComponent(projectParam!)}/chat`,
          { signal: controller.signal },
        );
        if (!res.ok || !isActive) return;
        const data = (await res.json()) as {
          chatId?: string | null;
        };
        const restoredChatId =
          typeof data.chatId === "string" && data.chatId.trim().length > 0
            ? data.chatId
            : null;

        if (restoredChatId && isActive) {
          setChatId(restoredChatId);
          const params = new URLSearchParams(searchParams.toString());
          params.delete("new");
          params.set("project", projectParam!);
          params.set("chatId", restoredChatId);
          router.replace(`/builder?${params.toString()}`);
        }
      } catch (error) {
        if (!isActive) return;
        if (error instanceof Error && error.name === "AbortError") return;
        debugLog("builder", "Failed to load project chat", error);
      }
    };

    void loadProjectChat();
    return () => {
      isActive = false;
      controller.abort();
    };
  }, [projectParam, chatIdParam, chatId, entry.entryKind, setChatId, router, searchParams]);
}
