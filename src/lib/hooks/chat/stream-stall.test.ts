import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import { ENGINE_CHATS_API_PREFIX, engineChatBaseUrl } from "@/lib/api/engine-chats-path";
import type { ChatMessagingParams, SendMessageOutcome } from "./types";

const handleSseStream = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => Object.assign(vi.fn(), {
  success: vi.fn(), warning: vi.fn(), error: vi.fn(), message: vi.fn(), dismiss: vi.fn(),
}));

vi.mock("sonner", () => ({ toast }));
vi.mock("./stream-handlers", () => ({ handleSseStream }));
vi.mock("./useAutoFix", () => ({ useAutoFix: () => ({ cancelPendingAutoFix: () => {} }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));

import { useChatMessaging } from "./useChatMessaging";
import { dismissBuildRetry, isBuildRequestPending, STALLED_BUILD_MESSAGES } from "./build-request";
import { STREAM_RESUME_GRACE_MS, STREAM_SILENCE_TIMEOUT_MS } from "./constants";

type StreamContext = { touchStreamSafetyTimer: () => void; setChatId?: (id: string) => void };

const fetchMock = vi.fn();
let buildState: Record<string, unknown> = { state: "pending" };
let snapshot: ChatMessage[] = [];
let streamContext: StreamContext | null = null;
let visibility: DocumentVisibilityState = "visible";

function json(body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

function orderIdOf(call: unknown[]) {
  return ((call[1] as RequestInit).headers as Record<string, string>)["x-build-request-id"];
}

const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");
const receiptReads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/build-request"));

/** Like the builder: the chat id the hook reports (a new site's first id, "Ny chatt", another chat) is the one it renders with. */
function harness(overrides: Partial<ChatMessagingParams> = {}) {
  const box = { messages: [] as ChatMessage[] };
  const setMessages = vi.fn((next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
    box.messages = typeof next === "function" ? next(box.messages) : next;
  });
  let current: ChatMessagingParams;
  const setChatId = vi.fn((id: string | null) => {
    current = { ...current, chatId: id };
    hook.rerender(current);
  });
  const params: ChatMessagingParams = {
    chatId: "chat_1", setChatId, chatIdParam: null, router: { replace: vi.fn() },
    appProjectId: "project_1", selectedModelTier: DEFAULT_MODEL_TIER, enableImageGenerations: false,
    enableThinking: false, mutateVersions: vi.fn(), setCurrentPreviewUrl: vi.fn(),
    onGenerationComplete: vi.fn(), setMessages, resetBeforeCreateChat: vi.fn(), ...overrides,
  };
  current = params;
  const hook = renderHook((props: ChatMessagingParams) => useChatMessaging(props), { initialProps: params });
  const assistant = () => box.messages.find((m) => m.role === "assistant");
  const openChat = async (id: string | null) => { await act(async () => { setChatId(id); }); };
  return { ...hook, box, params, assistant, openChat };
}

/** A stream that delivered its first events and then broke the way iOS reports it after the background. */
function breakStreamOnce() {
  handleSseStream.mockImplementationOnce((_response: Response, context: StreamContext) => {
    context.setChatId?.("chat_new");
    context.touchStreamSafetyTimer();
    return Promise.reject(new TypeError("Load failed"));
  });
}

function retryAction() {
  const [, toastOptions] = toast.message.mock.calls.at(-1)!;
  return toastOptions.action as { label: string; onClick: () => void };
}

async function advance(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  vi.useFakeTimers();
  dismissBuildRetry(); // a retry offered by an earlier test is not this test's
  vi.clearAllMocks();
  // clearAllMocks keeps queued one-shot streams; a failing test must not leak them.
  handleSseStream.mockReset();
  sessionStorage.clear();
  buildState = { state: "pending" };
  snapshot = [];
  streamContext = null;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Response("event: meta\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
    if (url.endsWith("/build-request")) return json(buildState);
    const chatId = decodeURIComponent(url.slice(ENGINE_CHATS_API_PREFIX.length + 1));
    return json({ id: chatId, messages: snapshot });
  });
  vi.stubGlobal("fetch", fetchMock);
  // A stream that delivered one event and then fell silent until it is aborted.
  handleSseStream.mockImplementation((_response: Response, context: StreamContext & { setChatId?: (id: string) => void }, signal: AbortSignal) =>
    new Promise((_resolve, reject) => {
      streamContext = context;
      context.setChatId?.("chat_new");
      context.touchStreamSafetyTimer();
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("a follow-up whose stream falls silent", () => {
  it("is given up after three missed pings and shows a failed build with a retry that orders anew", async () => {
    buildState = { state: "failed" };
    const { result, assistant } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS - 1);
    expect(assistant()?.isStreaming).toBe(true);
    expect(receiptReads()).toHaveLength(0);

    await advance(1);
    const outcome = await sent;
    expect(outcome).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });
    expect(assistant()?.isStreaming).toBe(false);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(assistant()?.content).not.toContain(STALLED_BUILD_MESSAGES.checking);
    const [line, toastOptions] = toast.message.mock.calls.at(-1)!;
    expect(line).toBe(STALLED_BUILD_MESSAGES.failed);
    expect(toastOptions.action.label).toBe("Försök igen");

    handleSseStream.mockResolvedValueOnce({});
    await act(async () => { toastOptions.action.onClick(); await vi.advanceTimersByTimeAsync(0); });
    expect(posts()).toHaveLength(2);
    expect(orderIdOf(posts()[1])).not.toBe(orderIdOf(posts()[0]));
  });

  it("shows the finished version when the build completed while the stream was silent", async () => {
    buildState = { state: "completed", versionId: "v2" };
    snapshot = [{ id: "u", role: "user", content: "Byt färg på knappen" }, { id: "a", role: "assistant", content: "Klart" }];
    const { result, box, params } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(await sent).toEqual({ status: "started", via: "stream", versionId: "v2" });
    expect(box.messages).toEqual(snapshot);
    expect(params.onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "v2" });
    expect(toast.message).not.toHaveBeenCalled();
    expect(isBuildRequestPending("project_1:chat_1", orderIdOf(posts()[0]))).toBe(false);
  });

  it("says the build runs on while the receipt is pending, then shows the finished version", async () => {
    snapshot = [{ id: "u", role: "user", content: "Byt färg på knappen" }, { id: "a", role: "assistant", content: "Klart" }];
    const { result, box, params, assistant } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.isStreaming).toBe(false);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.running);
    expect(assistant()?.content).not.toContain(STALLED_BUILD_MESSAGES.checking);
    expect(toast.message).not.toHaveBeenCalled();

    buildState = { state: "completed", versionId: "v2" };
    await advance(20_000);
    expect(await sent).toEqual({ status: "started", via: "stream", versionId: "v2" });
    expect(box.messages).toEqual(snapshot);
    expect(params.onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "v2" });
  });

  it("replaces the running line with the failure when the pending build then fails", async () => {
    const { result, assistant } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.running);

    buildState = { state: "failed" };
    await advance(20_000);
    expect(await sent).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(assistant()?.content).not.toContain(STALLED_BUILD_MESSAGES.running);
    expect(retryAction().label).toBe("Försök igen");
  });

  it("keeps the order of a build with an unknown outcome and offers no rebuild", async () => {
    buildState = { state: "unknown" };
    const { result, assistant } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(await sent).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.unknown, stalledBuild: "unknown" });
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.unknown);
    expect(toast.message).toHaveBeenCalledWith(STALLED_BUILD_MESSAGES.unknown);
    expect(isBuildRequestPending("project_1:chat_1", orderIdOf(posts()[0]))).toBe(true);
  });

  it("waits while the page is hidden and decides once it is looked at again", async () => {
    visibility = "hidden";
    buildState = { state: "failed" };
    const { result, assistant } = harness();
    await act(async () => { void result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS + 5 * STREAM_RESUME_GRACE_MS);
    expect(assistant()?.isStreaming).toBe(true);
    expect(receiptReads()).toHaveLength(0);

    visibility = "visible";
    await advance(STREAM_RESUME_GRACE_MS);
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.isStreaming).toBe(false);
  });

  it.each(["visibilitychange", "online"] as const)("checks a stream that went silent while the page was frozen on %s", async (event) => {
    buildState = { state: "failed" };
    const { result, assistant } = harness();
    await act(async () => { void result.current.sendMessage("Byt färg på knappen"); });
    // Frozen JavaScript: the clock moved, no timer ran.
    vi.setSystemTime(Date.now() + STREAM_SILENCE_TIMEOUT_MS / 2);
    await act(async () => {
      (event === "online" ? window : document).dispatchEvent(new Event(event));
    });
    await advance(STREAM_RESUME_GRACE_MS);
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.isStreaming).toBe(false);
  });

  it("keeps a stream that answers within one ping after a suspension", async () => {
    const { result, assistant } = harness();
    await act(async () => { void result.current.sendMessage("Byt färg på knappen"); });
    // The timer fires long after it was due: JavaScript was suspended.
    vi.setSystemTime(Date.now() + 2 * STREAM_SILENCE_TIMEOUT_MS);
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(assistant()?.isStreaming).toBe(true);
    await act(async () => { streamContext!.touchStreamSafetyTimer(); });
    await advance(STREAM_SILENCE_TIMEOUT_MS - 1);
    expect(assistant()?.isStreaming).toBe(true);
    expect(receiptReads()).toHaveLength(0);
  });
});

describe("a new site whose stream falls silent", () => {
  it("releases the create at once and shows the version the server finished", async () => {
    buildState = { state: "completed", versionId: "v1" };
    snapshot = [{ id: "u", role: "user", content: "Bygg en kaffesajt" }, { id: "a", role: "assistant", content: "Sidan är klar" }];
    const { result, box, params } = harness({ chatId: null });
    let created!: Promise<boolean>;
    await act(async () => { created = result.current.createNewChat("Bygg en kaffesajt"); });
    expect(result.current.isCreatingChat).toBe(true);
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(await created).toBe(true);
    expect(result.current.isCreatingChat).toBe(false);
    expect(String(receiptReads()[0][0])).toBe(`${engineChatBaseUrl("chat_new")}/build-request`);
    expect(box.messages).toEqual(snapshot);
    expect(params.onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_new", versionId: "v1" });
  });

  it("says the build runs on while its receipt is pending, then shows the version", async () => {
    snapshot = [{ id: "u", role: "user", content: "Bygg en kaffesajt" }, { id: "a", role: "assistant", content: "Sidan är klar" }];
    const { result, box, params, assistant } = harness({ chatId: null });
    let created!: Promise<boolean>;
    await act(async () => { created = result.current.createNewChat("Bygg en kaffesajt"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(await created).toBe(true);
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.isStreaming).toBe(false);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.running);
    expect(assistant()?.content).not.toContain(STALLED_BUILD_MESSAGES.checking);

    buildState = { state: "completed", versionId: "v1" };
    await advance(20_000);
    expect(box.messages).toEqual(snapshot);
    expect(params.onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_new", versionId: "v1" });
  });

  it("offers a retry that orders a new site anew when the build failed, not a follow-up in the versionless chat", async () => {
    buildState = { state: "failed" };
    const { result, assistant, params } = harness({ chatId: null });
    await act(async () => { void result.current.createNewChat("Bygg en kaffesajt"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    // The builder opened the chat the server made, as it does in the app.
    expect(params.setChatId).toHaveBeenCalledWith("chat_new");
    expect(assistant()?.isStreaming).toBe(false);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    handleSseStream.mockResolvedValueOnce({});
    await act(async () => { retryAction().onClick(); await vi.advanceTimersByTimeAsync(0); });
    expect(posts()).toHaveLength(2);
    expect(posts()[1][0]).toBe(`${ENGINE_CHATS_API_PREFIX}/stream`);
    expect(orderIdOf(posts()[1])).not.toBe(orderIdOf(posts()[0]));
  });

  it("reads the receipt when the connection breaks instead of reporting a broken connection", async () => {
    buildState = { state: "failed" };
    breakStreamOnce();
    const { result, assistant } = harness({ chatId: null });
    await act(async () => { await result.current.createNewChat("Bygg en kaffesajt"); await vi.advanceTimersByTimeAsync(0); });
    expect(String(receiptReads()[0][0])).toBe(`${engineChatBaseUrl("chat_new")}/build-request`);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(toast.error).not.toHaveBeenCalled();
    expect(retryAction().label).toBe("Försök igen");
  });
});

describe("a follow-up whose connection breaks", () => {
  it("shows the finished version after a broken follow-up stream (iOS Load failed)", async () => {
    buildState = { state: "completed", versionId: "v2" };
    snapshot = [{ id: "u", role: "user", content: "Byt färg på knappen" }, { id: "a", role: "assistant", content: "Klart" }];
    breakStreamOnce();
    const { result, box, params } = harness();
    let outcome!: SendMessageOutcome;
    await act(async () => { outcome = await result.current.sendMessage("Byt färg på knappen"); });
    expect(outcome).toEqual({ status: "started", via: "stream", versionId: "v2" });
    expect(box.messages).toEqual(snapshot);
    expect(params.onGenerationComplete).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "v2" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("offers a retry that orders anew when the receipt says the build failed (Chrome network change)", async () => {
    buildState = { state: "failed" };
    handleSseStream.mockImplementationOnce((_response: Response, context: StreamContext) => {
      context.touchStreamSafetyTimer();
      return Promise.reject(new TypeError("network error"));
    });
    const { result, assistant } = harness();
    let outcome!: SendMessageOutcome;
    await act(async () => { outcome = await result.current.sendMessage("Byt färg på knappen"); });
    expect(outcome).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(toast.error).not.toHaveBeenCalled();
    handleSseStream.mockResolvedValueOnce({});
    await act(async () => { retryAction().onClick(); await vi.advanceTimersByTimeAsync(0); });
    expect(posts()).toHaveLength(2);
    expect(orderIdOf(posts()[1])).not.toBe(orderIdOf(posts()[0]));
  });

  it("reads the receipt when the response ends without a done event, the way a stopped function leaves it", async () => {
    // The real stream reader: the default response delivers one event and then just ends.
    const real = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
    handleSseStream.mockImplementationOnce(real.handleSseStream);
    buildState = { state: "failed" };
    const { result, assistant } = harness();
    let outcome!: SendMessageOutcome;
    await act(async () => { outcome = await result.current.sendMessage("Byt färg på knappen"); });
    expect(outcome).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });
    expect(receiptReads()).toHaveLength(1);
    expect(assistant()?.content).toContain(STALLED_BUILD_MESSAGES.failed);
    expect(toast.error).not.toHaveBeenCalled();
    expect(retryAction().label).toBe("Försök igen");
  });

  it("still shows the server's own error when one arrived before the response ended", async () => {
    const real = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
    handleSseStream.mockImplementationOnce(real.handleSseStream);
    fetchMock.mockImplementationOnce(async () => new Response(
      'event: error\ndata: {"message":"Modellen svarade inte."}\n\n', { headers: { "Content-Type": "text/event-stream" } }));
    const { result } = harness();
    let outcome!: SendMessageOutcome;
    await act(async () => { outcome = await result.current.sendMessage("Byt färg på knappen"); });
    expect(outcome).toMatchObject({ status: "failed", message: "Modellen svarade inte." });
    expect(receiptReads()).toHaveLength(0);
    expect(toast.message).not.toHaveBeenCalled();
  });
});

describe("a retry and a background check belong to the chat they started in", () => {
  it.each(["chat_2", null] as const)("removes the retry and ignores a late click once the customer opened %s", async (opened) => {
    buildState = { state: "failed" };
    const { result, openChat } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen i chatt 1"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    await sent;
    const retry = retryAction();
    await openChat(opened);
    expect(toast.dismiss).toHaveBeenCalled();
    await act(async () => { retry.onClick(); await vi.advanceTimersByTimeAsync(0); });
    // Neither chat_2's stream nor a new site (chat null) gets chatt 1's text.
    expect(posts()).toHaveLength(1);
  });

  it("ignores a late Laga retry after a busy lock once the customer opened another chat", async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ reason: "generation_in_progress" }, { status: 409 }));
    const { result, openChat } = harness();
    await act(async () => { await result.current.sendMessage("Preview verkar vara fel eller laddar inte. Fixa versionen.", {
      promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
    }); });
    const [, toastOptions] = toast.error.mock.calls.at(-1)!;
    expect(toastOptions.action.label).toBe("Försök igen");
    await openChat("chat_2");
    await act(async () => { toastOptions.action.onClick(); await vi.advanceTimersByTimeAsync(0); });
    expect(posts()).toHaveLength(1);
  });

  it("removes an older retry when the customer sends something new", async () => {
    buildState = { state: "failed" };
    const { result } = harness();
    let sent!: Promise<SendMessageOutcome>;
    await act(async () => { sent = result.current.sendMessage("Byt färg på knappen"); });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    await sent;
    expect(toast.dismiss).not.toHaveBeenCalled();
    handleSseStream.mockResolvedValueOnce({});
    await act(async () => { await result.current.sendMessage("Gör rubriken större"); });
    expect(toast.dismiss).toHaveBeenCalled();
  });

  it.each([
    ["a new site", null, "chat_new", null],
    ["a follow-up", "chat_1", "chat_1", "chat_2"],
  ] as const)("stops following %s's build when the customer leaves its chat", async (_label, start, stalledIn, leaveTo) => {
    const { result, box, params, openChat } = harness({ chatId: start });
    await act(async () => {
      if (start) void result.current.sendMessage("Byt färg på knappen");
      else void result.current.createNewChat("Bygg en kaffesajt");
    });
    await advance(STREAM_SILENCE_TIMEOUT_MS);
    expect(String(receiptReads()[0][0])).toBe(`${engineChatBaseUrl(stalledIn)}/build-request`);
    await openChat(leaveTo);
    const readsWhenLeft = receiptReads().length;
    buildState = { state: "completed", versionId: "v_old" };
    snapshot = [{ id: "old", role: "assistant", content: "Den gamla chattens svar" }];
    await advance(60_000);
    expect(receiptReads()).toHaveLength(readsWhenLeft);
    expect(box.messages).not.toEqual(snapshot);
    expect(params.onGenerationComplete).not.toHaveBeenCalled();
  });
});
