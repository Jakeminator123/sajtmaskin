import { useCallback, useEffect, useRef } from "react";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { warnLog } from "@/lib/utils/debug";
import {
  STREAM_RESPONSE_TIMEOUT_MS,
  STREAM_RESUME_GRACE_MS,
  STREAM_SILENCE_TIMEOUT_MS,
  STREAM_TIMER_LATE_MS,
} from "./constants";
import type {
  BuildRetryRequest,
  ChatMessagingParams,
  ChatMessagingReturn,
  MessageOptions,
  SendMessageOutcome,
} from "./types";
import {
  announceStalledBuild,
  ConfirmedBuildFailure,
  dismissBuildRetry,
  finishBuildRequest,
  followReplayedBuildRequest,
  isBuildCheck,
  readChatBuild,
  requestBuildStop,
  startBuildCheck,
  UnknownBuildOutcome,
} from "./build-request";
import { BuildCancelledError, clearCreateChatLock, isBuildCancelled, StreamStalledError } from "./helpers";
import { useCreateChat } from "./useCreateChat";
import { useSendMessage } from "./useSendMessage";
import { useAutoFix } from "./useAutoFix";

const ANNOUNCED_BUILD_PREFIX = "sajtmaskin:announced-build:";
/** True the first time this tab tells about an order's end; a reload does not repeat it. */
function firstAnnouncement(buildRequestId: string): boolean {
  try {
    if (sessionStorage.getItem(ANNOUNCED_BUILD_PREFIX + buildRequestId)) return false;
    sessionStorage.setItem(ANNOUNCED_BUILD_PREFIX + buildRequestId, "1");
  } catch { /* storage unavailable: tell once now */ }
  return true;
}

/**
 * Shared chat messaging hook — handles both the own engine (OpenAI direct)
 * and the v0 Platform API fallback.
 */
export function useChatMessaging(params: ChatMessagingParams): ChatMessagingReturn {
  const { chatId, setMessages } = params;

  // Live ref to the active chatId so a scheduled autofix can verify the user
  // hasn't switched chats before it streams (see useAutoFix getActiveChatId).
  const activeChatIdRef = useRef<string | null | undefined>(chatId);
  useEffect(() => {
    activeChatIdRef.current = chatId;
  }, [chatId]);
  const getActiveChatId = useCallback(() => activeChatIdRef.current, []);

  const streamAbortRef = useRef<AbortController | null>(null);
  const lastSentSystemPromptRef = useRef<string | null>(null);
  const streamingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timerDueAtRef = useRef(0);
  // "response": waiting for the first byte (no pings yet). "stream": every
  // event, pings included, proves the stream alive.
  const streamPhaseRef = useRef<"idle" | "response" | "stream">("idle");
  const lastStreamActivityAtRef = useRef(0);

  /**
   * The stream-safety timer. A started stream that stays silent for a few
   * missed pings is given up with `StreamStalledError`; the sender then reads
   * the build's state instead of showing an error or "Bygger …" forever.
   */
  const armStreamTimer = useCallback((delayMs: number) => {
    if (streamingTimerRef.current) clearTimeout(streamingTimerRef.current);
    timerDueAtRef.current = Date.now() + delayMs;
    const fire = () => {
      streamingTimerRef.current = null;
      // Hidden pages show the customer nothing and, on mobile, have their
      // network suspended. Decide when the page is looked at again.
      const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
      // A late timer means JavaScript was suspended; buffered events may be
      // about to arrive. Give the stream one ping to prove itself.
      if (hidden || Date.now() - timerDueAtRef.current > STREAM_TIMER_LATE_MS) {
        timerDueAtRef.current = Date.now() + STREAM_RESUME_GRACE_MS;
        streamingTimerRef.current = setTimeout(fire, STREAM_RESUME_GRACE_MS);
        return;
      }
      warnLog("builder", "Stream gave no sign of life — giving it up and reading the build state", {
        phase: streamPhaseRef.current,
      });
      streamPhaseRef.current = "idle";
      streamAbortRef.current?.abort(new StreamStalledError());
    };
    streamingTimerRef.current = setTimeout(fire, delayMs);
  }, []);

  const touchStreamSafetyTimer = useCallback(() => {
    streamPhaseRef.current = "stream";
    lastStreamActivityAtRef.current = Date.now();
    armStreamTimer(STREAM_SILENCE_TIMEOUT_MS);
  }, [armStreamTimer]);

  const startStreamSafetyTimer = useCallback(() => {
    streamPhaseRef.current = "response";
    armStreamTimer(STREAM_RESPONSE_TIMEOUT_MS);
  }, [armStreamTimer]);

  const clearStreamSafetyTimer = useCallback(() => {
    if (streamingTimerRef.current) {
      clearTimeout(streamingTimerRef.current);
      streamingTimerRef.current = null;
    }
    streamPhaseRef.current = "idle";
  }, []);

  // Back on screen or back online: a stream that has been silent longer than
  // one ping must prove it is alive within the grace, or it is given up.
  useEffect(() => {
    const checkStreamAlive = () => {
      if (document.visibilityState === "hidden" || streamPhaseRef.current !== "stream") return;
      if (Date.now() - lastStreamActivityAtRef.current <= STREAM_RESUME_GRACE_MS) return;
      if (timerDueAtRef.current - Date.now() <= STREAM_RESUME_GRACE_MS && streamingTimerRef.current) return;
      armStreamTimer(STREAM_RESUME_GRACE_MS);
    };
    document.addEventListener("visibilitychange", checkStreamAlive);
    window.addEventListener("online", checkStreamAlive);
    return () => {
      document.removeEventListener("visibilitychange", checkStreamAlive);
      window.removeEventListener("online", checkStreamAlive);
    };
  }, [armStreamTimer]);

  useEffect(() => {
    if (!chatId) {
      lastSentSystemPromptRef.current = null;
    }
  }, [chatId]);

  // Leaving a chat ("Ny chatt", another chat) ends what still belongs to it:
  // its «Försök igen», and the background check of a build that was given up,
  // which would otherwise write that chat's messages into the one now open.
  // A new site getting its first chat id (null → id) is the same chat.
  const previousChatIdRef = useRef(chatId ?? null);
  useEffect(() => {
    const previous = previousChatIdRef.current;
    previousChatIdRef.current = chatId ?? null;
    if (previous === (chatId ?? null)) return;
    dismissBuildRetry(chatId ?? null);
    const check = streamAbortRef.current;
    if (previous !== null && isBuildCheck(check)) {
      check!.abort();
      streamAbortRef.current = null;
    }
  }, [chatId]);

  const buildBuilderParams = useCallback(
    (entries: Record<string, string | null | undefined>) => {
      const p = new URLSearchParams();
      Object.entries(entries).forEach(([key, value]) => {
        if (value) p.set(key, value);
      });
      // Entries win: create-chat may pass the Byggval-effective intent before
      // React state has caught up.
      if (params.buildIntent && !p.has("buildIntent")) p.set("buildIntent", params.buildIntent);
      if (params.buildMethod && !p.has("buildMethod")) p.set("buildMethod", params.buildMethod);
      if (params.builderUi) p.set("ui", params.builderUi);
      const current = new URLSearchParams(window.location.search);
      if (p.has("project") && current.get("project") === p.get("project") && current.get("source") === GUIDED_BUILD_SOURCE) {
        p.set("source", GUIDED_BUILD_SOURCE);
      }
      return p;
    },
    [params.buildIntent, params.buildMethod, params.builderUi],
  );

  // A toast's «Försök igen» must go through the public send below, so a retry
  // keeps the autofix bookkeeping of a normal send.
  const retryBuildRef = useRef<((request: BuildRetryRequest) => void) | null>(null);
  const sharedDeps = {
    streamAbortRef,
    lastSentSystemPromptRef,
    startStreamSafetyTimer,
    touchStreamSafetyTimer: touchStreamSafetyTimer as () => void,
    clearStreamSafetyTimer,
    retryBuildRef,
  };

  const {
    isCreatingChat,
    createNewChat,
    pendingCreateKeyRef,
    createChatInFlightRef,
    setIsCreatingChat,
  } = useCreateChat(params, { buildBuilderParams, ...sharedDeps });

  const { sendMessage: sendMessageRaw } = useSendMessage(params, { createNewChat, ...sharedDeps });

  // Fast-edit robustness (2026-07-23): a queued client autofix must never
  // collide with a generation the user just started. Two shared signals:
  //   - `generationActiveRef` is true for the whole lifetime of a send
  //     (fetch + SSE stream). useAutoFix consults it before scheduling AND
  //     right before firing, because an autofix `sendMessage` would abort the
  //     in-flight stream via `streamAbortRef` — the "versionen hoppar när jag
  //     editerar snabbt" failure mode.
  //   - a USER-initiated send cancels any still-pending scheduled autofix:
  //     the fix targeted a version the new generation supersedes anyway.
  const generationActiveRef = useRef(false);
  const cancelPendingAutoFixRef = useRef<() => void>(() => {});

  const sendMessage = useCallback(
    async (
      messageText: string,
      options: MessageOptions = {},
    ): Promise<SendMessageOutcome> => {
      const isAutofixSend = options.promptSourceMeta?.sourceKind === "autofix";
      if (!isAutofixSend) {
        cancelPendingAutoFixRef.current();
      }
      generationActiveRef.current = true;
      try {
        return await sendMessageRaw(messageText, options);
      } finally {
        generationActiveRef.current = false;
      }
    },
    [sendMessageRaw],
  );
  useEffect(() => {
    retryBuildRef.current = ({ chatId: failedInChat, message, options, newSite }) => {
      // The retry belongs to the chat its build failed in; never resend into another.
      if ((activeChatIdRef.current ?? null) !== failedInChat) return;
      void (newSite ? createNewChat(message, options) : sendMessage(message, options));
    };
  }, [sendMessage, createNewChat]);

  // H24: a build runs on on the server after its customer leaves. Opening its
  // chat again (a reload, the chat list, the next day) follows that build:
  // "Bygger …" while it runs, its version when it is done, «Försök igen» when
  // it failed. Avbryt stops it like any build; leaving the chat ends only the
  // following (a build check, see above).
  const resumeDepsRef = useRef(params);
  resumeDepsRef.current = params;
  const resumedChatRef = useRef<string | null>(null);
  // The builder may close while the newest order is still being read. What
  // that read finds belongs to nobody then: no follow in the background and no
  // «Försök igen» on another page that would order a build from this builder.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    if (!params.resumeBuildOnOpen || !chatId) return;
    if (resumedChatRef.current === chatId) return;
    resumedChatRef.current = chatId;
    // This tab is sending, creating or already following: that owns the build.
    if (streamAbortRef.current || generationActiveRef.current) return;
    const openedChatId = chatId;
    const check = startBuildCheck();
    const deps = () => resumeDepsRef.current;
    const finishOrder = (id: string) => {
      const { appProjectId, linkedProjectId } = deps();
      finishBuildRequest(`${appProjectId ?? "project"}:${openedChatId}`, id);
      const newSiteScope = appProjectId ?? linkedProjectId;
      if (newSiteScope) finishBuildRequest(`${newSiteScope}:new`, id);
    };
    const retry = (found: { newSite?: boolean; message?: string }) => ({
      chatId: openedChatId,
      run: () => {
        if (found.message) retryBuildRef.current?.({ chatId: openedChatId, message: found.message, newSite: found.newSite });
      },
    });
    /** Follow one running order to its end. `following` belongs to this run alone. */
    const follow = async (found: { newSite?: boolean; message?: string }, key: string, following: AbortController) => {
      streamAbortRef.current = following;
      const rowId = `resumed-build-${key}`;
      const row = { id: rowId, role: "assistant" as const, content: "", thinking: "", isStreaming: true, uiParts: [] };
      setMessages((prev) => prev.some((message) => message.id === rowId)
        ? prev.map((message) => message.id === rowId ? { ...message, content: "", isStreaming: true } : message)
        : [...prev, row]);
      const dropRow = () => setMessages((prev) => prev.filter((message) => message.id !== rowId));
      try {
        const replayed = await followReplayedBuildRequest(openedChatId, key, following.signal, setMessages, () => {});
        finishOrder(key);
        deps().mutateVersions();
        // An added call site (H24): the completion a streamed build gets, for
        // a build that finished while its customer was away.
        deps().onGenerationComplete?.({ chatId: openedChatId, ...replayed });
      } catch (error) {
        if (isBuildCancelled(following.signal)) {
          dropRow();
          finishOrder(key);
          void requestBuildStop({ chatId: openedChatId }, key);
          return;
        }
        if (following.signal.aborted) {
          dropRow();
          return;
        }
        deps().mutateVersions();
        const state = error instanceof ConfirmedBuildFailure ? "failed"
          : error instanceof UnknownBuildOutcome ? "unknown" : "unresolved";
        if (state === "failed") {
          finishOrder(key);
          firstAnnouncement(key);
        }
        // Only a build the server knows saved nothing may be ordered again.
        // One that could not be reached may still be running, or be done by
        // the time «Försök igen» is pressed: that retry reads the same order
        // again and orders nothing.
        const line = announceStalledBuild(state, state === "unresolved" ? {
          chatId: openedChatId,
          run: () => {
            if ((activeChatIdRef.current ?? null) !== openedChatId) return;
            if (streamAbortRef.current || generationActiveRef.current) return;
            void follow(found, key, startBuildCheck());
          },
        } : retry(found));
        setMessages((prev) => prev.map((message) => message.id === rowId
          ? { ...message, content: line, isStreaming: false } : message));
      } finally {
        if (streamAbortRef.current === following) streamAbortRef.current = null;
      }
    };
    void (async () => {
      const found = await readChatBuild(openedChatId, check.signal);
      if (!found || check.signal.aborted || !mountedRef.current || activeChatIdRef.current !== openedChatId) return;
      if (found.state === "failed") {
        if (!found.buildRequestId) return;
        finishOrder(found.buildRequestId);
        // Once per order and tab: a reload must not repeat news already given.
        if (!found.stopped && found.message && firstAnnouncement(found.buildRequestId)) {
          announceStalledBuild("failed", retry(found));
        }
        return;
      }
      if (found.state !== "pending" || !found.buildRequestId || streamAbortRef.current) return;
      await follow(found, found.buildRequestId, check);
    })();
  }, [chatId, params.resumeBuildOnOpen, setMessages]);

  const isGenerationActive = useCallback(() => generationActiveRef.current, []);

  const { cancelPendingAutoFix } = useAutoFix(
    sendMessage,
    getActiveChatId,
    isGenerationActive,
  );
  useEffect(() => {
    cancelPendingAutoFixRef.current = cancelPendingAutoFix;
  }, [cancelPendingAutoFix]);

  const cancelActiveGeneration = useCallback((options?: { stoppedByCustomer?: boolean }) => {
    // Avbryt: the sender finishes its order (BuildCancelledError). Leaving the chat keeps it.
    streamAbortRef.current?.abort(options?.stoppedByCustomer ? new BuildCancelledError() : undefined);
    streamAbortRef.current = null;
    generationActiveRef.current = false;
    // The user explicitly stopped — a queued autofix for the stopped/previous
    // version must not sneak in afterwards.
    cancelPendingAutoFixRef.current();
    clearStreamSafetyTimer();
    pendingCreateKeyRef.current = null;
    clearCreateChatLock();
    createChatInFlightRef.current = false;
    setIsCreatingChat(false);
    setMessages((prev) =>
      prev.map((message) =>
        message.isStreaming ? { ...message, isStreaming: false } : message,
      ),
    );
  }, [
    clearStreamSafetyTimer,
    setMessages,
    pendingCreateKeyRef,
    createChatInFlightRef,
    setIsCreatingChat,
  ]);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
      streamAbortRef.current = null;
      clearStreamSafetyTimer();
      // Leaving the builder: no sender is left for a «Försök igen» on screen.
      dismissBuildRetry();
    };
  }, [clearStreamSafetyTimer]);

  return { isCreatingChat, createNewChat, sendMessage, cancelActiveGeneration };
}
