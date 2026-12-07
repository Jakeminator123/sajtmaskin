import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import type { ChatMessagingParams, MessageOptions, SendMessageOutcome } from "./types";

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
import { STREAM_SILENCE_TIMEOUT_MS } from "./constants";
import { GENERATION_IN_PROGRESS_MESSAGE } from "./helpers-errors";

/** What the Laga button sends (useBuilderCallbacks.handleFixPreview): no composer draft behind it. */
const LAGA_PROMPT = "Preview verkar vara fel eller laddar inte. Fixa versionen.";
const LAGA_OPTIONS: MessageOptions = {
  promptSourceMeta: { sourceKind: "autofix", isTechnical: true, preservePayload: true },
};

const fetchMock = vi.fn();
const busy = () => Response.json({ reason: "generation_in_progress", message: "upptagen" }, { status: 409 });
const stream = () => new Response("event: meta\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } });
const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");
const orderIdOf = (call: unknown[]) => ((call[1] as RequestInit).headers as Record<string, string>)["x-build-request-id"];

function harness(overrides: Partial<ChatMessagingParams> = {}) {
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
  return { ...renderHook(() => useChatMessaging(params)), box };
}

async function send(result: { current: ReturnType<typeof useChatMessaging> }, text: string, options?: MessageOptions) {
  let outcome!: SendMessageOutcome;
  await act(async () => { outcome = await result.current.sendMessage(text, options); });
  return outcome;
}

beforeEach(() => {
  dismissBuildRetry(); // a retry offered by an earlier test is not this test's
  vi.clearAllMocks();
  // clearAllMocks keeps queued one-shot streams; a failing test must not leak them.
  handleSseStream.mockReset();
  fetchMock.mockReset();
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a build refused because another build holds the lock", () => {
  it("explains it in plain Swedish and gives Laga a retry that builds", async () => {
    fetchMock.mockResolvedValueOnce(busy()).mockResolvedValueOnce(stream());
    handleSseStream.mockResolvedValueOnce({});
    const { result, box } = harness();
    expect(await send(result, LAGA_PROMPT, LAGA_OPTIONS))
      .toEqual({ status: "rejected", reason: "generation_in_progress", turnRecorded: false });
    expect(box.messages.at(-1)?.content).toBe(GENERATION_IN_PROGRESS_MESSAGE);
    const [line, toastOptions] = toast.error.mock.calls.at(-1)!;
    expect(line).toBe(GENERATION_IN_PROGRESS_MESSAGE);
    expect(toastOptions.action.label).toBe("Försök igen");

    await act(async () => { toastOptions.action.onClick(); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    expect(JSON.parse(String((posts()[1][1] as RequestInit).body)).message).toBe(LAGA_PROMPT);
  });

  it("lets a composer send keep its text as the retry instead of a second copy", async () => {
    fetchMock.mockResolvedValueOnce(busy());
    const { result } = harness();
    await send(result, "Byt färg på knappen", { onTurnAccepted: vi.fn() });
    expect(toast.error).toHaveBeenCalledWith(GENERATION_IN_PROGRESS_MESSAGE);
  });

  it.each([
    ["keeps the text with the caller", {}, false],
    ["retries for the caller that let go of the text", { chatId: "chat_existing" }, true],
  ] as const)("on a new site %s", async (_label, body, retries) => {
    fetchMock.mockResolvedValueOnce(Response.json({ reason: "generation_in_progress", ...body }, { status: 409 }));
    const { result } = harness({ chatId: null });
    let created!: boolean;
    await act(async () => { created = await result.current.createNewChat("Bygg en kaffesajt"); });
    expect(created).toBe(retries);
    const [line, toastOptions] = toast.error.mock.calls.at(-1)!;
    expect(line).toBe(GENERATION_IN_PROGRESS_MESSAGE);
    expect(toastOptions?.action?.label).toBe(retries ? "Försök igen" : undefined);
  });
});

describe("the Laga button after a build that died", () => {
  it("orders a new repair instead of following the dead receipt again", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return stream();
      if (url.endsWith("/build-request")) return Response.json({ state: "failed" });
      throw new Error(`unexpected ${url}`);
    });
    handleSseStream.mockImplementationOnce((_response: Response, context: { touchStreamSafetyTimer: () => void }, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        context.touchStreamSafetyTimer();
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const { result } = harness();
    let first!: Promise<SendMessageOutcome>;
    await act(async () => { first = result.current.sendMessage(LAGA_PROMPT, LAGA_OPTIONS); });
    await act(async () => { await vi.advanceTimersByTimeAsync(STREAM_SILENCE_TIMEOUT_MS); });
    expect(await first).toEqual({ status: "failed", message: STALLED_BUILD_MESSAGES.failed, stalledBuild: "failed" });

    handleSseStream.mockResolvedValueOnce({});
    expect(await send(result, LAGA_PROMPT, LAGA_OPTIONS)).toEqual({ status: "started", via: "stream" });
    expect(orderIdOf(posts()[1])).not.toBe(orderIdOf(posts()[0]));
  });

  it("orders a new repair after Avbryt instead of following the build the customer stopped", async () => {
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return stream();
      throw new Error("a stopped build is not followed");
    });
    handleSseStream.mockImplementationOnce((_response: Response, _context: unknown, signal: AbortSignal) =>
      new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason), { once: true }); }));
    const { result } = harness();
    let first!: Promise<SendMessageOutcome>;
    await act(async () => { first = result.current.sendMessage(LAGA_PROMPT, LAGA_OPTIONS); });
    await vi.waitFor(() => expect(handleSseStream).toHaveBeenCalledOnce());
    act(() => result.current.cancelActiveGeneration({ stoppedByCustomer: true }));
    expect(await first).toEqual({ status: "aborted", by: "client", stoppedByCustomer: true });

    handleSseStream.mockResolvedValueOnce({});
    expect(await send(result, LAGA_PROMPT, LAGA_OPTIONS)).toEqual({ status: "started", via: "stream" });
    expect(orderIdOf(posts()[1])).not.toBe(orderIdOf(posts()[0]));
  });
});
