import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import type { ChatMessagingParams, ChatMessagingReturn, SendMessageOutcome } from "./types";

const handleSseStream = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => Object.assign(vi.fn(), {
  success: vi.fn(), warning: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(),
}));

vi.mock("sonner", () => ({ toast }));
vi.mock("./stream-handlers", () => ({ handleSseStream }));
vi.mock("./useAutoFix", () => ({ useAutoFix: () => ({ cancelPendingAutoFix: () => {} }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));

import { useChatMessaging } from "./useChatMessaging";
import { dismissBuildRetry, STALLED_BUILD_MESSAGES } from "./build-request";
import { useBuilderPromptActions } from "@/app/builder/useBuilderPromptActions";

/**
 * H24: a build runs on on the server when its customer leaves. Only Avbryt
 * tells the server to stop it, and a customer who comes back to the chat
 * follows it to its version or its «Försök igen».
 */
const fetchMock = vi.fn();
const stream = () => new Response("event: meta\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
type Call = [string, RequestInit | undefined];
const calls = () => fetchMock.mock.calls as Call[];
const posts = () => calls().filter(([, init]) => init?.method === "POST");
const stops = () => calls().filter(([, init]) => init?.method === "DELETE");
const orderIdOf = ([, init]: Call) => (init?.headers as Record<string, string> | undefined)?.["x-build-request-id"];
const orderId = "44444444-4444-4444-8444-444444444444";

function chatParams(overrides: Partial<ChatMessagingParams> = {}) {
  const box = { messages: [] as ChatMessage[] };
  const params: ChatMessagingParams = {
    chatId: "chat_1", setChatId: vi.fn(), chatIdParam: null, router: { replace: vi.fn() },
    appProjectId: "project_1", selectedModelTier: DEFAULT_MODEL_TIER, enableImageGenerations: false,
    enableThinking: false, mutateVersions: vi.fn(), setCurrentPreviewUrl: vi.fn(),
    setMessages: vi.fn((next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
      box.messages = typeof next === "function" ? next(box.messages) : next;
    }),
    resetBeforeCreateChat: vi.fn(), ...overrides,
  };
  return { box, params };
}

function harness(overrides: Partial<ChatMessagingParams> = {}, options: { reactStrictMode?: boolean } = {}) {
  const { box, params } = chatParams(overrides);
  return { ...renderHook(() => useChatMessaging(params), options), box, params };
}

/** The builder's template picker during a build in chat_1, wired to the real stop. */
function templatePicker(
  cancelActiveGeneration: ChatMessagingReturn["cancelActiveGeneration"],
  router: { replace: (url: string) => void; push: (url: string) => void },
): Parameters<typeof useBuilderPromptActions>[0] {
  return {
    chatId: "chat_1", templateId: null, scaffoldMode: "auto", customInstructions: "", applyInstructionsOnce: false,
    promptAssistModel: "openai/gpt-5.4", themeColors: null, selectedModelTier: DEFAULT_MODEL_TIER,
    isCreatingChat: false, isAnyStreaming: true, isTemplateLoading: false, isPreparingPrompt: false,
    buildMethod: "freeform", designTheme: "off", appProjectId: "project_1",
    pendingBriefRef: { current: null }, pendingInstructionsRef: { current: null },
    pendingInstructionsOnceRef: { current: null }, templateInitAttemptKeyRef: { current: null },
    router, searchParams: new URLSearchParams(), setChatId: vi.fn(), setMessages: vi.fn(),
    setCurrentPreviewUrl: vi.fn(), setSelectedVersionId: vi.fn(), setEntryIntentActive: vi.fn(),
    setIsPreparingPrompt: vi.fn(), setCustomInstructions: vi.fn(), setDesignTheme: vi.fn(),
    generateDynamicInstructions: vi.fn(async () => null), createNewChat: vi.fn(async () => true),
    cancelActiveGeneration, resetBeforeCreateChat: vi.fn(), applyAppProjectId: vi.fn(),
  };
}

/** A build stream that stays open until the client lets go of it. */
function openStream() {
  handleSseStream.mockImplementationOnce((_response: Response, _context: unknown, signal: AbortSignal) =>
    new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }));
}

function serve(routes: (url: string, init?: RequestInit) => Response | undefined | Promise<Response | undefined>) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return stream();
    if (init?.method === "DELETE") return Response.json({ state: "stopped" });
    const answer = await routes(url, init);
    if (answer) return answer;
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url}`);
  });
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
};

beforeEach(() => {
  dismissBuildRetry();
  vi.clearAllMocks();
  handleSseStream.mockReset();
  fetchMock.mockReset();
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("leaving a build and pressing Avbryt", () => {
  it("leaves the build running when the customer switches chat or closes the builder", async () => {
    serve(() => undefined);
    openStream();
    openStream();
    const { result, unmount } = harness();
    let first!: Promise<SendMessageOutcome>;
    await act(async () => { first = result.current.sendMessage("Byt färg på knappen"); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    // Another chat or a template switch lets go of the stream without Avbryt.
    act(() => result.current.cancelActiveGeneration());
    // Not the customer's stop: callers (the quick start) must not treat it as one.
    expect(await first).toStrictEqual({ status: "aborted", by: "client" });
    let second!: Promise<SendMessageOutcome>;
    await act(async () => { second = result.current.sendMessage("Gör rubriken större"); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledTimes(2));
    unmount(); // the tab closes or the customer leaves the builder
    expect(await second).toStrictEqual({ status: "aborted", by: "client" });
    await flush();
    expect(posts()).toHaveLength(2);
    expect(stops()).toEqual([]);
  });

  it("asks the server to stop exactly this order when the customer presses Avbryt", async () => {
    serve(() => undefined);
    openStream();
    const { result } = harness();
    let first!: Promise<SendMessageOutcome>;
    await act(async () => { first = result.current.sendMessage("Byt färg på knappen"); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    act(() => result.current.cancelActiveGeneration({ stoppedByCustomer: true }));
    expect(await first).toStrictEqual({ status: "aborted", by: "client", stoppedByCustomer: true });
    await vi.waitFor(() => expect(stops()).toHaveLength(1));
    const [url, init] = stops()[0]!;
    expect(url).toBe("/api/engine/chats/chat_1/build-request");
    expect(orderIdOf(stops()[0]!)).toBe(orderIdOf(posts()[0]!));
    // The stop must outlive a navigation right after Avbryt.
    expect(init?.keepalive).toBe(true);
  });

  it("stops a new site through its project before the server has named its chat", async () => {
    serve(() => undefined);
    openStream();
    const { result } = harness({ chatId: null });
    let created!: Promise<boolean>;
    await act(async () => { created = result.current.createNewChat("Bygg en kaffesajt"); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    act(() => result.current.cancelActiveGeneration({ stoppedByCustomer: true }));
    await created.catch(() => {});
    await vi.waitFor(() => expect(stops()).toHaveLength(1));
    expect(stops()[0]![0]).toBe("/api/engine/chats/build-request?appProjectId=project_1");
    expect(orderIdOf(stops()[0]!)).toBe(orderIdOf(posts()[0]!));
  });

  it("stops the build exactly like Avbryt when the customer confirms «Avbryta pågående generering?» for a template", async () => {
    serve(() => undefined);
    openStream();
    const { params } = chatParams();
    const router = { replace: vi.fn(), push: vi.fn() };
    const { result } = renderHook(() => {
      const chat = useChatMessaging(params);
      return { chat, picker: useBuilderPromptActions(templatePicker(chat.cancelActiveGeneration, router)) };
    });
    let first!: Promise<SendMessageOutcome>;
    await act(async () => { first = result.current.chat.sendMessage("Byt färg på knappen"); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    act(() => result.current.picker.handleStartFromTemplate("template_1"));
    act(() => result.current.picker.confirmTemplateSwitchDialog());
    expect(await first).toStrictEqual({ status: "aborted", by: "client", stoppedByCustomer: true });
    // The same stop as Avbryt: the server stops this order and frees its locks at
    // once (route test "frees the account at once for the template's new chat").
    await vi.waitFor(() => expect(stops()).toHaveLength(1));
    const [url, init] = stops()[0]!;
    expect(url).toBe("/api/engine/chats/chat_1/build-request");
    expect(orderIdOf(stops()[0]!)).toBe(orderIdOf(posts()[0]!));
    expect(init?.keepalive).toBe(true);
    // The template starts at once in a new chat, with nothing still building.
    act(() => result.current.picker.confirmTemplateSwitchDialog());
    expect(router.replace).toHaveBeenCalledWith("/builder?templateId=template_1");
    expect(posts()).toHaveLength(1);
  });
});

describe("coming back to a build that ran on", () => {
  const latest = (url: string, init?: RequestInit) =>
    url === "/api/engine/chats/chat_1/build-request" && !orderIdOf([url, init]);
  const followed = (url: string, init?: RequestInit) =>
    url === "/api/engine/chats/chat_1/build-request" && orderIdOf([url, init]) === orderId;

  it("shows the running build and then its version, with the completion a streamed build gets", async () => {
    let finish!: (body: unknown) => void;
    const done = new Promise<unknown>(resolve => { finish = resolve; });
    const snapshot = [
      { id: "m1", role: "user", content: "Byt färg på knappen" },
      { id: "m2", role: "assistant", content: "Klart: knappen är grön." },
    ];
    serve(async (url, init) => {
      if (latest(url, init)) return Response.json({ state: "pending", buildRequestId: orderId, message: "Byt färg på knappen" });
      if (followed(url, init)) return Response.json(await done);
      if (url === "/api/engine/chats/chat_1") return Response.json({ id: "chat_1", messages: snapshot });
      return undefined;
    });
    const onGenerationComplete = vi.fn();
    const { box, params } = harness({ resumeBuildOnOpen: true, onGenerationComplete });
    await vi.waitFor(() => expect(box.messages).toEqual([
      expect.objectContaining({ id: `resumed-build-${orderId}`, role: "assistant", isStreaming: true }),
    ]));
    // Following only reads; nothing is ordered or stopped.
    expect(posts()).toEqual([]);

    finish({ state: "completed", versionId: "ver_9" });
    await vi.waitFor(() => expect(onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_9" }));
    expect(box.messages).toEqual(snapshot);
    expect(params.mutateVersions).toHaveBeenCalled();
    expect(posts()).toEqual([]);
    expect(stops()).toEqual([]);
  });

  it("offers «Försök igen» for a build that failed while the customer was away, once per tab", async () => {
    serve((url, init) => latest(url, init)
      ? Response.json({ state: "failed", buildRequestId: orderId, message: "Byt färg på knappen" })
      : undefined);
    handleSseStream.mockResolvedValueOnce({});
    harness({ resumeBuildOnOpen: true });
    await vi.waitFor(() => expect(toast.message).toHaveBeenCalledOnce());
    const [line, toastOptions] = toast.message.mock.calls[0]!;
    expect(line).toBe(STALLED_BUILD_MESSAGES.failed);
    expect(toastOptions.action.label).toBe("Försök igen");
    await act(async () => { toastOptions.action.onClick(); });
    await vi.waitFor(() => expect(posts()).toHaveLength(1));
    const [url, init] = posts()[0]!;
    expect(url).toBe("/api/engine/chats/chat_1/stream");
    expect(JSON.parse(String(init?.body)).message).toBe("Byt färg på knappen");
    // A new order id: the failed order is never followed again.
    expect(orderIdOf(posts()[0]!)).not.toBe(orderId);

    // A reload in the same tab does not repeat news already given.
    harness({ resumeBuildOnOpen: true });
    await vi.waitFor(() => expect(calls().filter(([u, i]) => latest(u, i))).toHaveLength(2));
    await flush();
    expect(toast.message).toHaveBeenCalledOnce();
  });

  it("reads the same order again, and orders nothing, when the running build could not be reached", async () => {
    let reachable = false;
    const snapshot = [
      { id: "m1", role: "user", content: "Byt färg på knappen" },
      { id: "m2", role: "assistant", content: "Klart: knappen är grön." },
    ];
    serve((url, init) => {
      if (latest(url, init)) return Response.json({ state: "pending", buildRequestId: orderId, message: "Byt färg på knappen" });
      if (followed(url, init)) {
        // The phone was asleep or the network dropped: the read fails, the build runs on.
        if (!reachable) throw new TypeError("Failed to fetch");
        return Response.json({ state: "completed", versionId: "ver_9" });
      }
      if (url === "/api/engine/chats/chat_1") return Response.json({ id: "chat_1", messages: snapshot });
      return undefined;
    });
    const onGenerationComplete = vi.fn();
    const { box } = harness({ resumeBuildOnOpen: true, onGenerationComplete });
    await vi.waitFor(() => expect(toast.message).toHaveBeenCalledOnce());
    const [line, toastOptions] = toast.message.mock.calls[0]!;
    expect(line).toBe(STALLED_BUILD_MESSAGES.unresolved);
    expect(box.messages).toEqual([expect.objectContaining({ content: line, isStreaming: false })]);

    // Meanwhile the build finished. «Försök igen» must find that, not build the order a second time.
    reachable = true;
    await act(async () => { toastOptions.action.onClick(); });
    await vi.waitFor(() => expect(onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_9" }));
    expect(onGenerationComplete).toHaveBeenCalledOnce();
    expect(box.messages).toEqual(snapshot);
    expect(posts()).toEqual([]);
    expect(stops()).toEqual([]);
  });

  it("says nothing about a build the customer stopped with Avbryt", async () => {
    serve((url, init) => latest(url, init)
      ? Response.json({ state: "failed", buildRequestId: orderId, stopped: true, message: "Byt färg på knappen" })
      : undefined);
    harness({ resumeBuildOnOpen: true });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await flush();
    expect(toast.message).not.toHaveBeenCalled();
  });

  it("stops the build it follows when the customer presses Avbryt", async () => {
    serve((url, init) => {
      if (latest(url, init)) return Response.json({ state: "pending", buildRequestId: orderId });
      // Still running: the read waits, and ends as fetch does when its signal aborts.
      if (followed(url, init)) return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
      });
      return undefined;
    });
    const { result, box } = harness({ resumeBuildOnOpen: true });
    await vi.waitFor(() => expect(box.messages).toHaveLength(1));
    act(() => result.current.cancelActiveGeneration({ stoppedByCustomer: true }));
    await vi.waitFor(() => expect(stops()).toHaveLength(1));
    expect(stops()[0]![0]).toBe("/api/engine/chats/chat_1/build-request");
    expect(orderIdOf(stops()[0]!)).toBe(orderId);
    await vi.waitFor(() => expect(box.messages).toEqual([]));
  });

  it("follows nothing, and offers nothing, when the builder closed before the newest order was read", async () => {
    let answer!: (response: Response) => void;
    serve((url, init) => {
      if (latest(url, init)) return new Promise<Response>((resolve) => { answer = resolve; });
      if (followed(url, init)) return Response.json({ state: "failed" });
      return undefined;
    });
    const { unmount, params } = harness({ resumeBuildOnOpen: true });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    // The customer leaves the builder while the read is on its way.
    unmount();
    answer(Response.json({ state: "pending", buildRequestId: orderId, message: "Byt färg på knappen" }));
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await flush();
    // No background follow for a builder that is gone, and no «Försök igen» on
    // another page that would order a build from it.
    expect(calls().filter(([url, init]) => followed(url, init))).toEqual([]);
    expect(params.setMessages).not.toHaveBeenCalled();
    expect(toast.message).not.toHaveBeenCalled();
  });

  it("still follows the running build when React mounts the builder twice (Strict Mode in development)", async () => {
    serve((url, init) => latest(url, init)
      ? Response.json({ state: "pending", buildRequestId: orderId })
      : followed(url, init) ? new Promise<Response>(() => {}) : undefined);
    const { box } = harness({ resumeBuildOnOpen: true }, { reactStrictMode: true });
    await vi.waitFor(() => expect(box.messages).toEqual([
      expect.objectContaining({ id: `resumed-build-${orderId}`, isStreaming: true }),
    ]));
  });

  it("does not look for a running build where the builder did not ask for it", async () => {
    serve(() => undefined);
    harness();
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
