import type { ChatMessage } from "@/lib/builder/types";
import { sanitizeChatMessageContentForDisplay } from "@/lib/builder/message-adapter";
import { loadPersistedMessages, persistMessages } from "@/lib/builder/messages-storage";
import { recoverableBuildRequestId } from "./chat/build-request";
import { graftSketchRenderParts } from "@/lib/gen/verify/sketch-render-receipt";
import { useEffect, useRef } from "react";

function normalizeServerMessages(input: ChatMessage[] | undefined, local?: { projectId?: string | null; chatId: string }): ChatMessage[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter(
      (msg) =>
        msg &&
        typeof msg.id === "string" &&
        (msg.role === "user" || msg.role === "assistant") &&
        typeof msg.content === "string",
    )
    .map((msg) => ({
      id: msg.id,
      role: msg.role,
      createdAt: typeof msg.createdAt === "string" ? msg.createdAt : undefined,
      content: sanitizeChatMessageContentForDisplay({
        role: msg.role,
        content: msg.content,
      }),
      thinking: typeof msg.thinking === "string" ? msg.thinking : null,
      uiParts: Array.isArray(msg.uiParts)
        ? msg.uiParts.filter((part: unknown) => part && typeof part === "object")
        : undefined,
      isStreaming: false,
      ...(local && recoverableBuildRequestId(local.projectId, local.chatId, msg) && { pendingBuildRequestId: msg.pendingBuildRequestId }),
    }));
}

function preferServer(local: ChatMessage[], server: ChatMessage[]): boolean {
  if (!local.some((message) => message.pendingBuildRequestId)) {
    const lastServerId = server.at(-1)?.id;
    const anchor = lastServerId ? local.findIndex((message) => message.id === lastServerId) : -1;
    if (anchor >= 0 && local.slice(anchor + 1).some((message) => message.role === "user")) return false;
    return server.length > local.length || countUiParts(server) > countUiParts(local);
  }
  // A real answer after the shared question settles an optimistic local row,
  // even when a local network warning makes the cache longer than the server.
  return local.some((message, index) => {
    if (!message.pendingBuildRequestId) return false;
    let localStart = 0;
    let serverStart = 0;
    for (let before = index - 1; before >= 0; before -= 1) {
      const anchor = server.findIndex((entry) => entry.id === local[before].id);
      if (anchor >= 0) { localStart = before + 1; serverStart = anchor + 1; break; }
    }
    const preceding = local.slice(localStart, index);
    if (!preceding.length) return localStart > 0 ? server[serverStart]?.role === "user"
      : server.some((entry) => entry.role === "user" && entry.id === message.id);
    // SSE question ids may differ from the database ids. In that case require
    // the whole intervening ordered history and a unique alignment, never an
    // older text-identical question/answer alone.
    const alignments: number[] = [];
    for (let start = serverStart; start + preceding.length <= server.length; start += 1) {
      if (preceding.every((entry, offset) => entry.role === server[start + offset].role &&
          entry.content.trim() === server[start + offset].content.trim())) alignments.push(start);
      if (localStart > 0) break; // a shared database id fixes the position
    }
    return alignments.length === 1 && server[alignments[0] + preceding.length]?.role === "user";
  });
}

// A kept local copy still takes what the server wrote after the turn: its
// dates, and the rendered sketch receipt (Leverans 4 §5 B).
function withServerFacts(messages: ChatMessage[], server: ChatMessage[]): ChatMessage[] {
  return graftSketchRenderParts(restoreMissingDates(messages, server), server);
}

// An older local snapshot may carry richer tool output but lack the server's dates.
function restoreMissingDates(messages: ChatMessage[], server: ChatMessage[]): ChatMessage[] {
  if (!server.length || !messages.some((message) => !message.createdAt)) return messages;
  const dates = new Map(server.map((message) => [message.id, message.createdAt]));
  let changed = false;
  const restored = messages.map((message) => {
    const date = dates.get(message.id);
    if (message.createdAt || !date) return message;
    changed = true;
    return { ...message, createdAt: date };
  });
  return changed ? restored : messages;
}

function countUiParts(messages: ChatMessage[]): number {
  return messages.reduce(
    (total, message) => total + (Array.isArray(message.uiParts) ? message.uiParts.length : 0),
    0,
  );
}

export function usePersistedChatMessages(params: {
  chatId: string | null;
  chatIdParam: string | null;
  appProjectId?: string | null;
  cancelActiveGeneration: () => void;
  isCreatingChat: boolean;
  isAnyStreaming: boolean;
  messages: ChatMessage[];
  setMessages: (next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => void;
  serverMessages?: ChatMessage[];
  serverMessagesChatId?: string | null;
}) {
  const {
    chatId,
    chatIdParam,
    appProjectId,
    cancelActiveGeneration,
    isCreatingChat,
    isAnyStreaming,
    messages,
    setMessages,
    serverMessages,
    serverMessagesChatId,
  } = params;
  const messagesChatIdRef = useRef(chatId);
  const routeChatIdRef = useRef(chatIdParam);
  const navigationTargetRef = useRef<string | null>(null);
  const pendingRestoreRef = useRef<ChatMessage[] | null>(null);
  const wasCreatingChatRef = useRef(isCreatingChat);

  useEffect(() => {
    const routeChanged = routeChatIdRef.current !== chatIdParam;
    routeChatIdRef.current = chatIdParam;
    // A generation assigns its id before (or together with) its URL update.
    // An external URL change arrives while state still belongs to the old chat.
    const navigatedChatId = routeChanged && chatIdParam && chatIdParam !== chatId
      ? chatIdParam
      : null;
    if (navigatedChatId) {
      navigationTargetRef.current = navigatedChatId;
      cancelActiveGeneration();
    }
    const targetChatId = navigationTargetRef.current ?? chatId;
    const chatChanged = messagesChatIdRef.current !== chatId;
    const creationAssignedId = chatChanged && !navigationTargetRef.current &&
      (isCreatingChat || wasCreatingChatRef.current);
    wasCreatingChatRef.current = isCreatingChat;
    if (!targetChatId) {
      messagesChatIdRef.current = null;
      pendingRestoreRef.current = null;
      return;
    }
    const restore = (next: ChatMessage[]) => {
      // The persistence effect below still sees this render's old messages.
      // Wait until React has applied the replacement before writing this key.
      pendingRestoreRef.current = next;
      setMessages(next);
    };
    if (navigatedChatId || (chatChanged && !creationAssignedId && !navigationTargetRef.current)) {
      messagesChatIdRef.current = targetChatId;
      const cached = normalizeServerMessages(loadPersistedMessages(targetChatId, appProjectId), { projectId: appProjectId, chatId: targetChatId });
      const server = serverMessagesChatId === targetChatId
        ? normalizeServerMessages(serverMessages)
        : [];
      const next = preferServer(cached, server)
        ? server
        : withServerFacts(cached, server);
      restore(next);
      return;
    }
    if (navigationTargetRef.current) {
      if (chatId !== navigationTargetRef.current) return;
      navigationTargetRef.current = null;
    }
    if (!chatId) return;
    messagesChatIdRef.current = chatId;
    if (creationAssignedId) pendingRestoreRef.current = null;
    if (pendingRestoreRef.current && pendingRestoreRef.current !== messages) return;
    if (isCreatingChat) return;
    if (isAnyStreaming) return;

    let invalidMarker = false;
    const validated = messages.map((message) => {
      if (message.pendingBuildRequestId === undefined || recoverableBuildRequestId(appProjectId, chatId, message)) return message;
      invalidMarker = true;
      return { ...message, pendingBuildRequestId: undefined };
    });
    if (invalidMarker) { restore(validated); return; }

    const normalizedServerMessages = normalizeServerMessages(serverMessages);

    if (messages.length > 0) {
      if (
        serverMessagesChatId === chatId &&
        normalizedServerMessages.length > 0 &&
        preferServer(messages, normalizedServerMessages)
      ) {
        restore(normalizedServerMessages);
        persistMessages(chatId, normalizedServerMessages, appProjectId);
      } else if (serverMessagesChatId === chatId) {
        const dated = withServerFacts(messages, normalizedServerMessages);
        if (dated !== messages) restore(dated);
      }
      return;
    }

    const restored = normalizeServerMessages(loadPersistedMessages(chatId, appProjectId), { projectId: appProjectId, chatId });

    if (serverMessagesChatId && serverMessagesChatId !== chatId) {
      if (restored.length > 0) {
        restore(restored);
      }
      return;
    }

    const shouldUseServer =
      normalizedServerMessages.length > 0 &&
      (restored.length === 0 || preferServer(restored, normalizedServerMessages));

    if (shouldUseServer) {
      console.info(
        "[usePersistedChatMessages] Restoring %d messages from server",
        normalizedServerMessages.length,
      );
      restore(normalizedServerMessages);
      persistMessages(chatId, normalizedServerMessages, appProjectId);
      return;
    }

    if (restored.length > 0) {
      restore(withServerFacts(restored, normalizedServerMessages));
    }
  }, [
    chatId,
    chatIdParam,
    appProjectId,
    cancelActiveGeneration,
    isCreatingChat,
    isAnyStreaming,
    messages,
    setMessages,
    serverMessages,
    serverMessagesChatId,
  ]);

  useEffect(() => {
    if (!chatId) return;
    if (navigationTargetRef.current && navigationTargetRef.current !== chatId) return;
    if (pendingRestoreRef.current && pendingRestoreRef.current !== messages) return;
    pendingRestoreRef.current = null;
    if (messages.length === 0) return;
    persistMessages(chatId, messages, appProjectId);
  }, [chatId, messages, appProjectId]);
}
