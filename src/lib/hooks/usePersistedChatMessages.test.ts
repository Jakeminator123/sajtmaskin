import { useEffect, useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { loadPersistedMessages, persistMessages } from "@/lib/builder/messages-storage";
import { usePersistedChatMessages } from "./usePersistedChatMessages";
import { buildRequestIntent, finishBuildRequest, pendingBuildRequest } from "./chat/build-request";
import { getLatestPendingReply } from "@/components/builder/chat/tooling/pending-replies";
import { toAIElementsFormat } from "@/lib/builder/message-adapter";
import { sketchReceiptPart } from "@/lib/gen/verify/sketch-receipt";
import { readSketchRenderReceipt, sketchRenderReceiptPart } from "@/lib/gen/verify/sketch-render-receipt";

const message = (content: string): ChatMessage => ({ id: content, role: "user", content });
const noop = () => {};

function useNavigationHarness(props: {
  urlChatId: string;
  serverMessages?: ChatMessage[];
  serverMessagesChatId?: string;
  cancelGeneration?: () => void;
}) {
  const [chatId, setChatId] = useState<string | null>("A");
  const [messages, setMessages] = useState<ChatMessage[]>([message("A TEXT")]);
  const [isCreatingChat, setIsCreatingChat] = useState(false);
  usePersistedChatMessages({
    chatId, chatIdParam: props.urlChatId,
    cancelActiveGeneration: props.cancelGeneration ?? noop,
    messages, setMessages, isCreatingChat, isAnyStreaming: messages.some((m) => m.isStreaming),
    serverMessages: props.serverMessages, serverMessagesChatId: props.serverMessagesChatId,
  });
  // Same order as the controller: persistence runs before URL -> chat state sync.
  useEffect(() => {
    // Production URL sync deliberately runs after persistence; preserve that race in this harness.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChatId(props.urlChatId);
  }, [props.urlChatId]);
  return { messages, setMessages, setChatId, setIsCreatingChat };
}

describe("chat message cache ownership", () => {
  beforeEach(() => localStorage.clear());

  it("restores B on an explicit SPA URL switch without writing A into B", () => {
    persistMessages("B", [message("B TEXT")]);
    const { result, rerender } = renderHook(useNavigationHarness, { initialProps: { urlChatId: "A" } });
    rerender({ urlChatId: "B" });
    expect(result.current.messages.map((m) => m.content)).toEqual(["B TEXT"]);
    expect(loadPersistedMessages("B").map((m) => m.content)).toEqual(["B TEXT"]);
    expect(loadPersistedMessages("A").map((m) => m.content)).toEqual(["A TEXT"]);
  });

  it("clears A when the next chat has neither a cache nor matching server messages", () => {
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", serverMessages: [message("A TEXT")], serverMessagesChatId: "A" },
    });
    rerender({ urlChatId: "B", serverMessages: [message("A TEXT")], serverMessagesChatId: "A" });
    expect(result.current.messages).toEqual([]);
    expect(loadPersistedMessages("B")).toEqual([]);
  });

  it("restores matching server messages even when no longer than the previous chat", () => {
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", serverMessages: [message("A TEXT")], serverMessagesChatId: "A" },
    });
    rerender({ urlChatId: "B", serverMessages: [message("SERVER B")], serverMessagesChatId: "B" });
    expect(result.current.messages.map((m) => m.content)).toEqual(["SERVER B"]);
    expect(loadPersistedMessages("B").map((m) => m.content)).toEqual(["SERVER B"]);
  });

  it("recovers server dates on an older cache while keeping its richer tool data", () => {
    const date = "2026-11-27T11:14:33.859Z";
    const cached = { ...message("b1"), uiParts: [{ type: "tool:engine-generation" }] };
    persistMessages("B", [cached]);
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", serverMessages: [message("A TEXT")], serverMessagesChatId: "A" },
    });
    rerender({ urlChatId: "B", serverMessages: [{ ...message("b1"), createdAt: date }], serverMessagesChatId: "B" });
    expect(result.current.messages[0]).toMatchObject({ ...cached, createdAt: date });
    expect(loadPersistedMessages("B")[0]).toMatchObject({ ...cached, createdAt: date });
  });

  it("keeps the richer local turn and takes the rendered sketch receipt the server wrote after it (Leverans 4 §5 B)", () => {
    const receipt = sketchReceiptPart({
      v: 1, preparation: { id: "prep:1", revision: 1, digest: "d".repeat(64) }, checked: true,
      parts: [], effects: [], functions: [], pinned: [], sourcesDigest: null,
    });
    const rendered = sketchRenderReceiptPart({
      v: 1, versionId: "v1", filesRevision: "rev1", checked: true, reason: null, parts: [], functions: [],
    });
    const local: ChatMessage = { id: "assistant-req1", role: "assistant", content: "Klart",
      uiParts: [{ type: "tool:engine-generation" }, { type: "tool:progress" }, receipt] as never };
    persistMessages("B", [local]);
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", serverMessages: [message("A TEXT")], serverMessagesChatId: "A" },
    });
    rerender({ urlChatId: "B", serverMessagesChatId: "B", serverMessages: [
      { id: "m1", role: "assistant", content: "Klart", uiParts: [receipt, rendered] as never },
    ] });
    expect(result.current.messages[0].id).toBe("assistant-req1");
    expect(result.current.messages[0].uiParts?.map((part) => part.type))
      .toEqual(["tool:engine-generation", "tool:progress", "sketch-build-receipt", "sketch-render-receipt"]);
    expect(readSketchRenderReceipt(loadPersistedMessages("B")[0].uiParts)?.filesRevision).toBe("rev1");
  });

  it("keeps newly generated messages when creation assigns a new chat id", () => {
    const { result } = renderHook(useNavigationHarness, { initialProps: { urlChatId: "A" } });
    act(() => {
      result.current.setIsCreatingChat(true);
      result.current.setMessages([message("NEW PROMPT")]);
      result.current.setChatId("CREATED");
    });
    act(() => result.current.setIsCreatingChat(false));
    expect(result.current.messages.map((m) => m.content)).toEqual(["NEW PROMPT"]);
    expect(loadPersistedMessages("CREATED").map((m) => m.content)).toEqual(["NEW PROMPT"]);
  });

  it("cancels an old creation on explicit URL navigation and preserves B's original cache", () => {
    const cancelGeneration = vi.fn();
    persistMessages("B", [message("B ORIGINAL")]);
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", cancelGeneration },
    });
    act(() => {
      result.current.setIsCreatingChat(true);
      result.current.setMessages([{ ...message("A STREAMING"), isStreaming: true }]);
    });
    rerender({ urlChatId: "B", cancelGeneration });
    expect(cancelGeneration).toHaveBeenCalledOnce();
    // H24: switching chat lets go of the build; only Avbryt is the customer's stop.
    expect(cancelGeneration).toHaveBeenCalledWith();
    expect(result.current.messages.map((m) => m.content)).toEqual(["B ORIGINAL"]);
    expect(loadPersistedMessages("B").map((m) => m.content)).toEqual(["B ORIGINAL"]);
    // A canceled stream's finally may still map its assistant id; it cannot append old content.
    act(() => result.current.setMessages((previous) => previous.map((m) =>
      m.id === "A STREAMING" ? { ...m, content: "A LATE" } : m)));
    expect(loadPersistedMessages("B").map((m) => m.content)).toEqual(["B ORIGINAL"]);
  });

  it("does not cancel creation when the URL catches up with its own assigned id", () => {
    const cancelGeneration = vi.fn();
    const { result, rerender } = renderHook(useNavigationHarness, {
      initialProps: { urlChatId: "A", cancelGeneration },
    });
    act(() => {
      result.current.setIsCreatingChat(true);
      result.current.setMessages([message("NEW PROMPT")]);
      result.current.setChatId("CREATED");
    });
    rerender({ urlChatId: "CREATED", cancelGeneration });
    expect(cancelGeneration).not.toHaveBeenCalled();
    expect(loadPersistedMessages("CREATED").map((m) => m.content)).toEqual(["NEW PROMPT"]);
  });
});

const recoveryQuestion: ChatMessage = { id: "client-question", role: "assistant", content: "Vad heter företaget?",
  uiParts: [{ type: "tool:awaiting-input", output: { question: "Vad heter företaget?" } }],
};
function useRecoveryHydration(props: { projectId: string; server: ChatMessage[] }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  usePersistedChatMessages({ chatId: "recovery", chatIdParam: "recovery", appProjectId: props.projectId,
    messages, setMessages, serverMessages: props.server, serverMessagesChatId: "recovery",
    cancelActiveGeneration: noop, isCreatingChat: false, isAnyStreaming: false,
  });
  return messages;
}

describe("restored build receipt ownership", () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });
  function cacheAttempt(projectId: string) {
    const order = pendingBuildRequest(`${projectId}:recovery`, buildRequestIntent("Solrosen AB", { options: {} }),
      "/api/engine/chats/recovery/stream", { message: "Solrosen AB" });
    const user: ChatMessage = { id: "optimistic-user", role: "user", content: "Solrosen AB", pendingBuildRequestId: order.id };
    persistMessages("recovery", [recoveryQuestion, user, { id: "network-warning", role: "assistant", content: "Anslutningen bröts" }], projectId);
    return order;
  }
  it("keeps the session-owned marker through actual persistence and a fresh hydration", () => {
    const projectId = crypto.randomUUID();
    const order = cacheAttempt(projectId);
    const { result } = renderHook(useRecoveryHydration, { initialProps: { projectId, server: [recoveryQuestion] } });
    expect(result.current[1].pendingBuildRequestId).toBe(order.id);
    expect(getLatestPendingReply(result.current.map(toAIElementsFormat))?.messageId).toBe(recoveryQuestion.id);
  });
  it.each(["finished", "missing", "malformed", "empty-marker", "invalid-marker", "new-project", "new-order",
    "wrong-endpoint", "wrong-scope", "wrong-intent", "wrong-body", "invalid-choices", "changed-choices"])(
    "does not reopen an old question for %s", (change) => {
      let projectId = crypto.randomUUID();
      const order = cacheAttempt(projectId);
      if (change === "finished") finishBuildRequest(order.scope, order.id);
      if (change === "missing") sessionStorage.removeItem(`sajtmaskin:pending-build:${order.scope}`);
      if (change === "malformed") sessionStorage.setItem(`sajtmaskin:pending-build:${order.scope}`, "{");
      if (change === "new-project") projectId = crypto.randomUUID();
      if (change === "new-order") {
        finishBuildRequest(order.scope, order.id);
        pendingBuildRequest(order.scope, order.intent, order.url, order.body);
      }
      if (change.startsWith("wrong-") || change.endsWith("choices")) {
        const saved = JSON.parse(sessionStorage.getItem(`sajtmaskin:pending-build:${order.scope}`)!);
        if (change === "wrong-endpoint") saved.url = "/api/engine/chats/other/stream";
        if (change === "wrong-scope") saved.scope = "other-project:recovery";
        if (change === "wrong-body") saved.body.message = "Annat AB";
        const intent = JSON.parse(saved.intent);
        if (change === "wrong-intent") intent[0] = "Annat AB";
        if (change === "invalid-choices") intent[2] = null;
        if (change === "changed-choices") intent[2].extra = "not-restorable";
        saved.intent = JSON.stringify(intent);
        sessionStorage.setItem(`sajtmaskin:pending-build:${order.scope}`, JSON.stringify(saved));
      }
      if (change.endsWith("marker")) {
        const rows = JSON.parse(localStorage.getItem("sajtmaskin:messages:recovery")!);
        rows[1].pendingBuildRequestId = change === "empty-marker" ? "" : "not-a-receipt";
        localStorage.setItem("sajtmaskin:messages:recovery", JSON.stringify(rows));
      }
      const { result } = renderHook(useRecoveryHydration, { initialProps: { projectId, server: [recoveryQuestion] } });
      expect(result.current[1].pendingBuildRequestId).toBeUndefined();
      expect(getLatestPendingReply(result.current.map(toAIElementsFormat))).toBeNull();
    },
  );
  it.each([false, true])("prefers a shorter confirmed server history with different question ids: %s", (differentId) => {
    const projectId = crypto.randomUUID();
    cacheAttempt(projectId);
    const server = [{ ...recoveryQuestion, id: differentId ? "server-question" : recoveryQuestion.id },
      { id: "server-user", role: "user" as const, content: "Solrosen AB" }];
    const { result } = renderHook(useRecoveryHydration, { initialProps: { projectId, server } });
    expect(result.current.map((row) => row.id)).toEqual(server.map((row) => row.id));
    expect(result.current.some((row) => row.pendingBuildRequestId)).toBe(false);
    expect(getLatestPendingReply(result.current.map(toAIElementsFormat))).toBeNull();
  });
  it("does not mistake an older text-identical server answer for the current attempt", () => {
    const projectId = crypto.randomUUID();
    cacheAttempt(projectId);
    const cached = loadPersistedMessages("recovery", projectId);
    const older = [{ ...recoveryQuestion, id: "older-question" },
      { id: "older-user", role: "user" as const, content: "Solrosen AB" }];
    persistMessages("recovery", [...older, ...cached], projectId);
    const { result } = renderHook(useRecoveryHydration, { initialProps: { projectId, server: older } });
    expect(result.current.some((row) => row.pendingBuildRequestId)).toBe(true);
    expect(getLatestPendingReply(result.current.map(toAIElementsFormat))?.messageId).toBe(recoveryQuestion.id);
  });
});
