import { act, renderHook } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MutableRefObject } from "react";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import { DEFAULT_INIT_BUILD_CHOICES, resetInitBuildChoices, setCurrentInitBuildChoices } from "@/lib/builder/init-build-choices";
import { resolveThemePalette } from "@/lib/builder/theme-presets";
import { toAIElementsFormat } from "@/lib/builder/message-adapter";
import { buildAgentLogItems } from "@/components/builder/chat/tooling/agent-log";
import { ENGINE_CHATS_API_PREFIX } from "@/lib/api/engine-chats-path";
import { CREATE_CHAT_CONNECTION_BROKEN_MESSAGE } from "./helpers-errors";
import type { ChatMessagingParams } from "./types";
import { useChatMessaging } from "./useChatMessaging";
import { usePersistedChatMessages } from "@/lib/hooks/usePersistedChatMessages";
import { loadPersistedMessages, persistMessages } from "@/lib/builder/messages-storage";
import { readPendingBuilderDraft } from "@/lib/builder/pending-builder-draft";
import { STREAM_RESPONSE_TIMEOUT_MS } from "./constants";
import {
  closePreparationSession,
  getPreparationSession,
  openPreparationSession,
} from "@/lib/builder/preparation/preparation-session";

const handleSseStream = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => {
  const fn = vi.fn();
  return Object.assign(fn, {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    message: vi.fn(),
    dismiss: vi.fn(),
  });
});

vi.mock("sonner", () => ({ toast }));
vi.mock("./stream-handlers", () => ({ handleSseStream }));
vi.mock("./useAutoFix", () => ({ useAutoFix: () => ({ cancelPendingAutoFix: () => {} }) }));
vi.mock("@/lib/utils/debug", () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
  warnLog: vi.fn(),
}));

import { useCreateChat } from "./useCreateChat";
import { ConfirmedBuildFailure, isBuildRequestPending, STALLED_BUILD_MESSAGES } from "./build-request";

const fetchMock = vi.fn();

function jsonResponse(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function sseResponse() {
  return new Response("event: meta\ndata: {}\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function isSyncCreateUrl(url: unknown): boolean {
  const href = String(url);
  return href.endsWith(ENGINE_CHATS_API_PREFIX) || href.endsWith(`${ENGINE_CHATS_API_PREFIX}/`);
}

function createHarness(overrides?: Partial<ChatMessagingParams>) {
  const messagesBox = { current: [] as ChatMessage[] };
  const setMessages = vi.fn((next: ChatMessage[] | ((prev: ChatMessage[]) => ChatMessage[])) => {
    messagesBox.current =
      typeof next === "function" ? next(messagesBox.current) : next;
  });

  const params: ChatMessagingParams = {
    chatId: null,
    setChatId: vi.fn(),
    chatIdParam: null,
    router: { replace: vi.fn() },
    selectedModelTier: DEFAULT_MODEL_TIER,
    enableImageGenerations: false,
    enableThinking: false,
    mutateVersions: vi.fn(),
    setCurrentPreviewUrl: vi.fn(),
    setPreviewBuildError: vi.fn(),
    setPreviewProdBuild: vi.fn(),
    setPreviewPending: vi.fn(),
    setMessages,
    resetBeforeCreateChat: vi.fn(),
    ...overrides,
  };

  const deps = {
    buildBuilderParams: (entries: Record<string, string | null | undefined>) => {
      const p = new URLSearchParams();
      Object.entries(entries).forEach(([key, value]) => {
        if (value) p.set(key, value);
      });
      return p;
    },
    streamAbortRef: { current: null } as MutableRefObject<AbortController | null>,
    lastSentSystemPromptRef: { current: null } as MutableRefObject<string | null>,
    startStreamSafetyTimer: vi.fn(),
    touchStreamSafetyTimer: vi.fn(),
    clearStreamSafetyTimer: vi.fn(),
  };

  const { result } = renderHook(() => useCreateChat(params, deps));
  return { result, messagesBox, params };
}

async function create(result: {
  current: { createNewChat: (initialMessage: string) => Promise<boolean> };
}) {
  let ok = false;
  await act(async () => {
    ok = await result.current.createNewChat("Bygg en kaffesajt");
  });
  return ok;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetInitBuildChoices();
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const navigationRouter = { replace: vi.fn() };
function useCreationNavigationHarness({ urlChatId }: { urlChatId: string }) {
  const [chatId, setChatId] = useState<string | null>("A");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const messaging = useChatMessaging({
    chatId, setChatId, chatIdParam: urlChatId, router: navigationRouter,
    selectedModelTier: DEFAULT_MODEL_TIER, enableImageGenerations: false,
    enableThinking: false, mutateVersions: vi.fn(), setCurrentPreviewUrl: vi.fn(),
    setMessages, resetBeforeCreateChat: vi.fn(),
  });
  usePersistedChatMessages({
    chatId, chatIdParam: urlChatId, messages, setMessages,
    isCreatingChat: messaging.isCreatingChat,
    isAnyStreaming: messages.some((message) => message.isStreaming),
    cancelActiveGeneration: messaging.cancelActiveGeneration,
  });
  useEffect(() => {
    // Match the controller's URL effect, which runs after the persistence hook.
    setChatId(urlChatId);
  }, [urlChatId]);
  return { ...messaging, chatId, messages };
}

describe("creation cancellation during explicit URL navigation", () => {
  it.each(["fetch", "json"])("ignores an old %s response arriving after A to B navigation", async (boundary) => {
    vi.useFakeTimers();
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    localStorage.clear();
    persistMessages("B", [{ id: "b", role: "user", content: "B ORIGINAL" }]);
    const oldFetch = deferred<Response>();
    const oldJson = deferred<Record<string, unknown>>();
    fetchMock.mockReturnValueOnce(boundary === "fetch" ? oldFetch.promise : Promise.resolve({
      ok: true, headers: new Headers({ "content-type": "application/json" }),
      json: () => oldJson.promise,
    }));
    const { result, rerender } = renderHook(useCreationNavigationHarness, { initialProps: { urlChatId: "A" } });
    let oldRequest!: Promise<boolean>;
    await act(async () => { oldRequest = result.current.createNewChat("A STREAMING"); });
    expect(result.current.isCreatingChat).toBe(true);
    const timerIndex = setTimer.mock.calls.findIndex(([, delay]) => delay === STREAM_RESPONSE_TIMEOUT_MS);
    expect(timerIndex).toBeGreaterThanOrEqual(0);
    const oldTimer = setTimer.mock.results[timerIndex].value;
    rerender({ urlChatId: "B" });
    expect(result.current.isCreatingChat).toBe(false);
    expect(clearTimer).toHaveBeenCalledWith(oldTimer);
    await act(async () => {
      if (boundary === "fetch") oldFetch.resolve(jsonResponse(200, { chatId: "A LATE" }));
      else oldJson.resolve({ chatId: "A LATE" });
      await oldRequest;
    });
    expect(result.current.chatId).toBe("B");
    expect(result.current.messages.map((m) => m.content)).toEqual(["B ORIGINAL"]);
    expect(loadPersistedMessages("B").map((m) => m.content)).toEqual(["B ORIGINAL"]);
    expect(navigationRouter.replace).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps a newer creation's timer and flags when the canceled request settles", async () => {
    vi.useFakeTimers();
    const setTimer = vi.spyOn(globalThis, "setTimeout");
    const clearTimer = vi.spyOn(globalThis, "clearTimeout");
    localStorage.clear();
    const oldFetch = deferred<Response>();
    const newFetch = deferred<Response>();
    fetchMock.mockReturnValueOnce(oldFetch.promise).mockReturnValueOnce(newFetch.promise);
    const { result, rerender } = renderHook(useCreationNavigationHarness, { initialProps: { urlChatId: "A" } });
    let oldRequest!: Promise<boolean>;
    let newRequest!: Promise<boolean>;
    await act(async () => { oldRequest = result.current.createNewChat("OLD PROMPT"); });
    rerender({ urlChatId: "B" });
    await act(async () => { newRequest = result.current.createNewChat("NEW PROMPT"); });
    const timerIndexes = setTimer.mock.calls.flatMap(([, delay], index) =>
      delay === STREAM_RESPONSE_TIMEOUT_MS ? [index] : []);
    expect(timerIndexes).toHaveLength(2);
    const newTimer = setTimer.mock.results[timerIndexes[1]].value;
    clearTimer.mockClear();
    await act(async () => {
      oldFetch.resolve(jsonResponse(200, { chatId: "A LATE" }));
      await oldRequest;
    });
    expect(result.current.chatId).toBe("B");
    expect(result.current.isCreatingChat).toBe(true);
    expect(clearTimer).not.toHaveBeenCalledWith(newTimer);
    expect(result.current.messages[0].content).toBe("NEW PROMPT");
    expect(result.current.messages[1].isStreaming).toBe(true);
    await act(async () => {
      newFetch.resolve(jsonResponse(200, { chatId: "CREATED" }));
      await newRequest;
    });
    expect(result.current.chatId).toBe("CREATED");
    expect(result.current.isCreatingChat).toBe(false);
    expect(clearTimer).toHaveBeenCalledWith(newTimer);
    expect(loadPersistedMessages("CREATED")[0].content).toBe("NEW PROMPT");
  });
});

describe("useCreateChat broken-stream handling", () => {
  it.each(["failed", "unknown"] as const)("keeps the correct order identity after the real first read sees error→done before chatId (%s)", async (outcome) => {
    const realStream = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
    handleSseStream.mockImplementationOnce(realStream.handleSseStream);
    let reads = 0;
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      reads++;
      controller.enqueue(new TextEncoder().encode(`event: error\ndata: {"message":"Provider failed"}\n\nevent: done\ndata: {"buildRequestOutcome":"${outcome}"}\n\n`));
      controller.close();
    } }), { headers: { "content-type": "text/event-stream" } }));
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    await create(result);
    expect(reads).toBe(1);
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    await create(result);
    const next = fetchMock.mock.calls[1][1] as RequestInit;
    if (outcome === "failed") expect(next.headers).not.toEqual(first.headers);
    else { expect(next.headers).toEqual(first.headers); expect(next.body).toEqual(first.body); }
  });
  it("does not reopen a terminally failed init as successful reuse and gives a new order its own UUID", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { reason: "build_request_failed", message: "Försöket misslyckades" }));
    await create(result);
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    expect(handleSseStream).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    await create(result);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).not.toEqual(first.headers);
  });
  it("gives a deliberate new init attempt a new UUID after confirmed error→done", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValue(sseResponse());
    handleSseStream.mockRejectedValueOnce(new ConfirmedBuildFailure("Generation failed"));
    await create(result);
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    handleSseStream.mockResolvedValueOnce({});
    await create(result);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).not.toEqual(first.headers);
  });
  it("reuses init's UUID and original body on retry after a broken stream", async () => {
    const { result } = createHarness({ appProjectId: crypto.randomUUID() });
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockRejectedValueOnce(new TypeError("network error"));
    await create(result);
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    await create(result);
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toEqual(first.headers);
    expect((fetchMock.mock.calls[1][1] as RequestInit).body).toEqual(first.body);
  });
  it("forwards the hydrated order on manual freeform send and opens its actual chat on replay", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: "canonical", reusedGuidedChat: true }));
    const finished = vi.fn();
    const { result, params, messagesBox } = createHarness({
      appProjectId: "proj", buildMethod: "freeform", promptHandoffId: "guided_order", onGenerationComplete: finished,
    });
    expect(await create(result)).toBe(true);
    const submitted = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(submitted.meta.promptHandoffId).toBe("guided_order");
    expect(params.setChatId).toHaveBeenCalledWith("canonical");
    expect(params.router.replace).toHaveBeenCalledWith(expect.stringContaining("chatId=canonical"));
    expect(messagesBox.current).toEqual([]);
    expect(finished).not.toHaveBeenCalled();
  });
  it.each(["meta", "chatId"])("keeps the explicit classic UI on the first streamed %s", async (event) => {
    const actual = await vi.importActual<typeof import("./stream-handlers")>("./stream-handlers");
    handleSseStream.mockImplementationOnce(actual.handleSseStream);
    fetchMock.mockResolvedValue(new Response(
      "event: " + event + '\ndata: {"chatId":"first-site"}\n\nevent: done\ndata: {"versionId":"v1"}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    ));
    const { params } = createHarness({ builderUi: "classic", appProjectId: "project-1" });
    const { result } = renderHook(() => useChatMessaging(params));
    await create(result);
    expect(params.setChatId).toHaveBeenCalledWith("first-site");
    const replaces = vi.mocked(params.router.replace).mock.calls.map(([href]) => new URL(href, "https://local.test"));
    expect(replaces.length).toBeGreaterThan(0);
    for (const url of replaces) {
      expect(url.pathname).toBe("/builder");
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ ui: "classic", chatId: "first-site", project: "project-1" });
    }
  });
  it("sends the exact atlas choices in a normal create", async () => {
    const hero = { kind: "image", placement: "before-title", url: "https://assets.test/work.webp" } as const;
    setCurrentInitBuildChoices({ ...DEFAULT_INIT_BUILD_CHOICES, hero, variantId: "showcase-bold", dossierIds: ["embla-carousel"] });
    fetchMock.mockResolvedValue(jsonResponse(200, { chatId: "guided-create", versionId: "v1" }));
    const { result } = createHarness();
    await create(result);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.meta).toMatchObject({ engineOperation: "build", heroChoice: hero, variantId: "showcase-bold", dossierIds: ["embla-carousel"] });
  });

  it.each(["light", "dark", "auto"] as const)("shows the chosen palette in the reloaded Deep Brief blueprint with %s mode and no server visibility metadata", async (colorMode) => {
    setCurrentInitBuildChoices({ ...DEFAULT_INIT_BUILD_CHOICES, colorMode });
    const providerBrief = {
      projectTitle: "Björnungar",
      visualDirection: { colorPalette: { primary: "#abcdef", background: "#f1e2d3" } },
    };
    fetchMock.mockResolvedValue(jsonResponse(200, { chatId: "color-fixture", versionId: "v1" }));
    const { result, messagesBox } = createHarness({
      pendingBriefRef: { current: providerBrief },
      designThemePreset: "orange",
    });
    expect(await create(result)).toBe(true);
    const palette = resolveThemePalette("orange", colorMode)!;
    persistMessages("color-fixture", messagesBox.current);
    const tools = loadPersistedMessages("color-fixture")
      .flatMap((message) => toAIElementsFormat(message).parts)
      .filter((part) => part.type === "tool");
    const blueprint = buildAgentLogItems(tools).find(({ label }) => label === "Deep Brief (ritning)");
    expect(blueprint?.detail).toContain(palette.primary);
    expect(blueprint?.detail).toContain(colorMode === "auto" ? "#f1e2d3" : palette.background);
    expect(blueprint?.detail).not.toContain("#abcdef");
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.meta.brief.visualDirection.colorPalette.primary).toBe(palette.primary);
    expect(providerBrief.visualDirection.colorPalette.primary).toBe("#abcdef");
  });

  it("finishes a JSON generation without materialization, postcheck or verify requests", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {
      chatId: "chat_json", versionId: "ver_json", previewUrl: "https://preview.example/json",
    }));
    const refresh = vi.fn();
    const onChatCreated = vi.fn();
    const setChatId = vi.fn();
    const { result, messagesBox } = createHarness({
      enableImageMaterialization: true,
      selectedModelTier: "ultra",
      onChatCreated,
      setChatId,
      onVersionStatusRefresh: refresh,
    });
    expect(await create(result)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/stream");
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).materializeImages).toBe(true);
    expect(handleSseStream).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledOnce();
    expect(onChatCreated).toHaveBeenCalledWith("chat_json", { modelTier: "ultra", imageGenerations: false });
    expect(onChatCreated).toHaveBeenCalledBefore(setChatId);
    expect(messagesBox.current.some(message => message.isStreaming)).toBe(false);
  });
  it("binds the SSE create request's settings to its new chat before opening it", async () => {
    fetchMock.mockResolvedValue(sseResponse());
    handleSseStream.mockImplementationOnce(async (_response, context) => {
      context.setChatId("chat_sse");
      return { versionIdFromStream: null };
    });
    const onChatCreated = vi.fn();
    const setChatId = vi.fn();
    const { result } = createHarness({
      selectedModelTier: "pro", enableImageGenerations: true, onChatCreated, setChatId,
    });

    await create(result);

    expect(onChatCreated).toHaveBeenCalledWith("chat_sse", { modelTier: "pro", imageGenerations: true });
    expect(onChatCreated).toHaveBeenCalledBefore(setChatId);
  });
  it.each([[true, false], [false, true], [true, true], [undefined, false]] as const)(
    "sends Blob materialization %s independently of image generations %s", async (materializeImages, imageGenerations) => {
      fetchMock.mockResolvedValue(sseResponse());
      handleSseStream.mockResolvedValue({ versionIdFromStream: null });
      const { result } = createHarness({ enableImageMaterialization: materializeImages, enableImageGenerations: imageGenerations });
      await create(result);
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(body).toMatchObject({ materializeImages: materializeImages === true, imageGenerations });
      expect(body.meta).not.toHaveProperty("materializeImages");
    },
  );
  it("does not start a second codegen when fetch fails with a network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result, messagesBox } = createHarness();

    await create(result);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${ENGINE_CHATS_API_PREFIX}/stream`);
    expect(fetchMock.mock.calls.some(([url]) => isSyncCreateUrl(url))).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE);
    expect(String(toast.error.mock.calls[0]?.[0])).not.toMatch(/Failed to create chat/i);
    const assistant = messagesBox.current.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE);
    expect(assistant?.content).not.toMatch(/Failed to create chat/i);
  });

  // The broken connection's text promises that trying again without a change
  // opens a build that already started instead of a second one: the retry is
  // the same order, so the server can replay it.
  it("says what happened and what to do after a broken connection, and the retry is the same order", async () => {
    expect(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE).toMatch(/vi vet inte om bygget hann starta/);
    expect(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE).toMatch(/Försök igen utan att ändra något/);
    expect(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE).not.toMatch(/kan redan vara sparad/);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = createHarness();
    await create(result);
    await create(result);
    const key = (call: number) => ((fetchMock.mock.calls[call]?.[1] as RequestInit).headers as Record<string, string>)["x-build-request-id"];
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(key(1)).toBe(key(0));
  });

  it("does not start a second codegen when an opened SSE stream disconnects; the kept order is offered again", async () => {
    fetchMock.mockResolvedValue(sseResponse());
    handleSseStream.mockRejectedValue(new TypeError("network error"));
    const { result, messagesBox } = createHarness();

    await create(result);

    // No chat id arrived, so there is no receipt to read yet: the order is kept for a reconnect.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${ENGINE_CHATS_API_PREFIX}/stream`);
    expect(fetchMock.mock.calls.some(([url]) => isSyncCreateUrl(url))).toBe(false);
    expect(handleSseStream).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.message).toHaveBeenCalledWith(STALLED_BUILD_MESSAGES.unresolved,
      expect.objectContaining({ action: expect.objectContaining({ label: "Försök igen" }) }));
    const assistant = messagesBox.current.find((m) => m.role === "assistant");
    expect(assistant?.content).toContain(STALLED_BUILD_MESSAGES.unresolved);
    expect(assistant?.content).not.toMatch(/Failed to create chat/i);
  });

  it("still surfaces HTTP errors from the stream route without a sync POST", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    const { result } = createHarness();

    await create(result);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${ENGINE_CHATS_API_PREFIX}/stream`);
    expect(fetchMock.mock.calls.some(([url]) => isSyncCreateUrl(url))).toBe(false);
    expect(String(toast.error.mock.calls[0]?.[0])).toMatch(/boom/);
    expect(String(toast.error.mock.calls[0]?.[0])).not.toBe(CREATE_CHAT_CONNECTION_BROKEN_MESSAGE);
  });
});

describe("useCreateChat auth gate", () => {
  it("opens login and returns false before fetch when the client knows the user is logged out", async () => {
    const onAuthRequired = vi.fn();
    const resetBeforeCreateChat = vi.fn();
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: false,
      onAuthRequired,
      resetBeforeCreateChat,
    });

    expect(await create(result)).toBe(false);
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resetBeforeCreateChat).not.toHaveBeenCalled();
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("opens login and returns false on a server requiresAuth 401 without the API-key toast", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(
      jsonResponse(401, {
        requiresAuth: true,
        error: "Skapa ett konto eller logga in för att generera.",
      }),
    );
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await create(result)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("opens login on a server auth_required 401 without the API-key toast", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(401, { code: "auth_required" }));
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await create(result)).toBe(false);
    expect(onAuthRequired).toHaveBeenCalledWith("generation");
    expect(messagesBox.current).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("still surfaces a provider 401 as an API-key error", async () => {
    const onAuthRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(401, { code: "unauthorized" }));
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
    });

    expect(await create(result)).toBe(true);
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toBe("API-nyckel saknas eller är ogiltig.");
  });

  // H20 möter H25: ett kreditavslag är inget avstannat bygge. Orderns kvitto
  // läses inte, och inget «Försök igen» läggs på skärmen.
  const expectNoStalledBuildHandling = () => {
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("/build-request"))).toEqual([]);
    expect(toast.message).not.toHaveBeenCalled();
    expect(toast.error.mock.calls.filter((call) => call[1]?.action)).toEqual([]);
  };

  // H25 D3: kreditgrindens 402 före bygget. `false` låter rutan behålla
  // kundens text, och byggaren öppnar köpvägen.
  it("keeps the draft and opens the buy-credits path on the credit gate's 402", async () => {
    const onCreditsRequired = vi.fn();
    const onAuthRequired = vi.fn();
    const serverMessage = "Du behöver minst 67 credits för Skapa. Du har 0 credits.";
    fetchMock.mockResolvedValue(
      jsonResponse(402, {
        success: false,
        error: serverMessage,
        insufficientCredits: true,
        required: 67,
        current: 0,
      }),
    );
    const { result, messagesBox } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onAuthRequired,
      onCreditsRequired,
    });

    expect(await create(result)).toBe(false);
    expect(onCreditsRequired).toHaveBeenCalledTimes(1);
    expect(onAuthRequired).not.toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toBe(serverMessage);
    expect(messagesBox.current).toEqual([]);
    expect(readPendingBuilderDraft()?.text).toBe("Bygg en kaffesajt");
    expectNoStalledBuildHandling();
  });

  // SM-144: köpsidan är en egen sida; utkastet bär kundens byggval och nivå dit och tillbaka.
  it.each([
    ["credit gate's 402", 402, { success: false, error: "Du behöver fler credits.", insufficientCredits: true, required: 67, current: 0 }],
    ["server's login refusal", 401, { success: false, error: "Logga in.", requiresAuth: true }],
  ])("SM-144: the draft from the %s keeps the customer's Byggval and level", async (_label, status, body) => {
    fetchMock.mockResolvedValue(jsonResponse(status, body));
    setCurrentInitBuildChoices({ ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 2, tone: "playful" });
    try {
      const { result } = createHarness({
        isAuthReady: true, isAuthenticated: true, onAuthRequired: vi.fn(), onCreditsRequired: vi.fn(),
        selectedModelTier: "pro", customerModelTier: "pro",
      });
      expect(await create(result)).toBe(false);
      expect(readPendingBuilderDraft()).toMatchObject({
        text: "Bygg en kaffesajt", modelTier: "pro", initBuildChoices: { pageCount: 2, tone: "playful" },
      });
    } finally { resetInitBuildChoices(); }
  });

  // H25: i ett kampanjprojekt (Kostnadsfri) ska avslaget se ut som före H25.
  // Kampanjen är jämförelsegrupp i en mätning, och ett osparat kampanjkonto
  // kan inte köpa credits: bara felbeskedet, ingen köpväg, ingen sparad text.
  it("keeps the pre-H25 error for the credit gate's 402 in a campaign project", async () => {
    const onCreditsRequired = vi.fn();
    const serverMessage = "Du behöver minst 67 credits för Skapa. Du har 0 credits.";
    fetchMock.mockResolvedValue(
      jsonResponse(402, {
        success: false,
        error: serverMessage,
        requiresAuth: false,
        insufficientCredits: true,
        required: 67,
        current: 0,
        campaignProject: true,
      }),
    );
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onCreditsRequired,
    });

    const kept = await create(result);

    expect(onCreditsRequired).not.toHaveBeenCalled();
    expect(readPendingBuilderDraft()).toBeNull();
    expect(kept).toBe(true);
    expect(toast.error.mock.calls.map((call) => String(call[0]))).toEqual([serverMessage]);
    expectNoStalledBuildHandling();
  });

  it("keeps the old error path for a 402 that is not the credit gate", async () => {
    const onCreditsRequired = vi.fn();
    fetchMock.mockResolvedValue(jsonResponse(402, { error: "Kvoten är slut." }));
    const { result } = createHarness({
      isAuthReady: true,
      isAuthenticated: true,
      onCreditsRequired,
    });

    expect(await create(result)).toBe(true);
    expect(onCreditsRequired).not.toHaveBeenCalled();
  });
});


describe("following a still-running accepted initial build", () => {
  it.each([undefined, "saved-by-this-order"])("forwards only its replay receipt version through the normal completion callbacks (%s)", async versionId => {
    const completed = vi.fn(), saved = vi.fn();
    const { result } = createHarness({ appProjectId: crypto.randomUUID(), onGenerationComplete: completed });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "chat_replayed", reusedBuildRequest: true }))
      .mockResolvedValueOnce(jsonResponse(200, { state: "completed", ...(versionId && { versionId }) }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "chat_replayed", messages: [{ id: "other-run", role: "assistant", content: "Other run", versionId: "other-run-latest" }] }));
    await act(async () => { await result.current.createNewChat("Bygg en kaffesajt", {}, undefined, saved); });
    expect(completed).toHaveBeenCalledExactlyOnceWith({ chatId: "chat_replayed", ...(versionId && { versionId }) });
    if (versionId) expect(saved).toHaveBeenCalledExactlyOnceWith(versionId);
    else expect(saved).not.toHaveBeenCalled();
  });
  it.each(["question", "version"])("reads the later %s before clearing the initial order", async (ending) => {
    vi.useFakeTimers();
    const project = crypto.randomUUID();
    const { result, messagesBox, params } = createHarness({ appProjectId: project });
    let generatorStarts = 0;
    let postCount = 0;
    let completed = false;
    const terminal: ChatMessage = ending === "question"
      ? { id: "later-question", role: "assistant", content: "Vilket företagsnamn ska visas?",
          uiParts: [{ type: "tool:awaiting-input", output: { question: "Vilket företagsnamn ska visas?" } }] }
      : { id: "later-version", role: "assistant", content: "Sidan är klar" };
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        postCount++;
        if (postCount === 1) { generatorStarts++; return sseResponse(); }
        return jsonResponse(200, { id: "chat_replayed", reusedBuildRequest: true });
      }
      if (url.endsWith("/build-request")) return jsonResponse(200, { state: completed ? "completed" : "pending" });
      if (!completed) throw new Error("A snapshot before terminal status must not end the order");
      return jsonResponse(200, { id: "chat_replayed", messages: [terminal] });
    });
    handleSseStream.mockRejectedValueOnce(new TypeError("network error"));
    await create(result);
    const first = fetchMock.mock.calls[0][1] as RequestInit;
    const id = (first.headers as Record<string, string>)["x-build-request-id"];
    let retry!: Promise<boolean>;
    await act(async () => { retry = result.current.createNewChat("Bygg en kaffesajt"); });
    expect(isBuildRequestPending(`${project}:new`, id)).toBe(true);
    expect(messagesBox.current.some(m => m.id === terminal.id)).toBe(false);
    completed = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); await retry; });
    expect(messagesBox.current).toEqual([terminal]);
    expect(params.setChatId).toHaveBeenCalledWith("chat_replayed");
    expect(isBuildRequestPending(`${project}:new`, id)).toBe(false);
    expect(generatorStarts).toBe(1);
    expect(postCount).toBe(2);
    expect(handleSseStream).toHaveBeenCalledTimes(1);
  });
});


describe.each(["create", "send"] as const)("replay lifecycle through the real messaging/persistence owner (%s)", entry => {
  it.each(["navigation", "unmount"] as const)("stops waiting and in-flight reads at %s", async leaving => {
    for (const boundary of ["waiting", "fetch"] as const) {
      vi.useFakeTimers();
      sessionStorage.clear(); localStorage.clear(); fetchMock.mockReset();
      persistMessages("B", [{ id: "b", role: "user", content: "B ORIGINAL" }]);
      const late = deferred<Response>();
      let observedSignal: AbortSignal | undefined;
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") return jsonResponse(200, { id: "A", reusedBuildRequest: true });
        if (url.endsWith("/build-request")) {
          observedSignal = init?.signal ?? undefined;
          return boundary === "fetch" ? late.promise : jsonResponse(200, { state: "pending" });
        }
        throw new Error("No history read is allowed after navigation/unmount");
      });
      const hook = renderHook(useCreationNavigationHarness, { initialProps: { urlChatId: "A" } });
      let request!: Promise<unknown>;
      await act(async () => {
        request = entry === "create" ? hook.result.current.createNewChat("REPLAY A") : hook.result.current.sendMessage("REPLAY A");
      });
      const requestId = (fetchMock.mock.calls[0][1].headers as Record<string, string>)["x-build-request-id"];
      expect(observedSignal?.aborted).toBe(false);
      if (leaving === "navigation") hook.rerender({ urlChatId: "B" });
      else hook.unmount();
      expect(observedSignal?.aborted).toBe(true);
      await act(async () => {
        late.resolve(jsonResponse(200, { state: "completed" }));
        await request;
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(isBuildRequestPending(entry === "create" ? "new-chat:new" : "project:A", requestId)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      if (leaving === "navigation") {
        expect(hook.result.current.chatId).toBe("B");
        expect(hook.result.current.messages.map(message => message.content)).toEqual(["B ORIGINAL"]);
        hook.unmount();
      }
      vi.useRealTimers();
    }
  });
});

// L5b PR M, prov 9: the start from the confirmed build basis (#2251).
describe("useCreateChat: start from the confirmed preparation", () => {
  const PROJECT = "proj_prep";
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  afterEach(() => closePreparationSession());

  function prepared(overrides?: Partial<ChatMessagingParams>) {
    return createHarness({
      appProjectId: PROJECT,
      // A client brief from an earlier attempt must not ride along.
      pendingBriefRef: { current: { projectTitle: "En gammal brief" } } as unknown as ChatMessagingParams["pendingBriefRef"],
      ...overrides,
    });
  }

  it("sends meta.preparation with the revision, no client brief, and an order key as a UUID v4", async () => {
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    const { result } = prepared();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 3 } });
    });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.meta.preparation).toEqual({ revision: 3 });
    expect(body.meta).not.toHaveProperty("brief");
    expect((init.headers as Record<string, string>)["x-build-request-id"]).toMatch(UUID_V4);
  });

  it("keeps today's start without meta.preparation", async () => {
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    const { result } = prepared();
    await create(result);
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(body.meta).not.toHaveProperty("preparation");
    expect(body.meta.brief).toMatchObject({ projectTitle: "En gammal brief" });
  });

  it("offers an already started build as a link and never opens it by itself", async () => {
    openPreparationSession(PROJECT);
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, {
        reason: "preparation_already_started",
        message: "Ett bygge från den här bekräftelsen pågår redan eller är klart.",
        startedBy: "11111111-1111-4111-8111-111111111111",
      }))
      .mockResolvedValueOnce(jsonResponse(200, { chatId: "chat_started" }));
    const { result, params } = prepared();
    let ok = true;
    await act(async () => {
      ok = await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 3 } });
    });
    expect(ok).toBe(false);
    expect(String(fetchMock.mock.calls[1][0])).toBe(`/api/projects/${PROJECT}/chat`);
    expect(params.setChatId).not.toHaveBeenCalled();
    expect(params.router.replace).not.toHaveBeenCalled();
    expect(handleSseStream).not.toHaveBeenCalled();
    const { open, refusal } = getPreparationSession();
    expect(open).toBe(true);
    expect(refusal).toMatchObject({
      reason: "preparation_already_started",
      startedBy: "11111111-1111-4111-8111-111111111111",
      chatId: "chat_started",
    });
    expect(refusal?.chatHref).toContain("chatId=chat_started");
  });

  it.each([
    [409, "preparation_unconfirmed_changes"],
    [409, "preparation_facts_changed"],
    [409, "preparation_capacity"],
    [409, "preparation_unsupported_entry"],
    [404, "preparation_not_found"],
  ])("reports a %i %s to the panel without looking for a chat", async (status, reason) => {
    fetchMock.mockResolvedValueOnce(jsonResponse(status, { reason, message: "Servern sa nej." }));
    const { result } = prepared();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 2 } });
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getPreparationSession().refusal).toMatchObject({ reason, message: "Servern sa nej.", chatId: null, chatHref: null });
  });

  // #2260 N3: the plan's own lines reach the panel, which shows them below its text.
  it("carries the server's items of a refused sketch to the panel", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, {
      reason: "preparation_sketch_rejected",
      message: "Skissen kan inte byggas som den är.",
      items: ["Sidan Galleri saknar innehåll.", 7, ""],
    }));
    const { result } = prepared();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 2 } });
    });
    expect(getPreparationSession().refusal).toMatchObject({
      reason: "preparation_sketch_rejected",
      items: ["Sidan Galleri saknar innehåll."],
    });
  });

  // Browser build 2026-12-14: the composer empties only after the server took the start.
  it("tells the composer when the server accepted the prepared start, never on a refusal", async () => {
    fetchMock.mockResolvedValueOnce(sseResponse());
    handleSseStream.mockResolvedValueOnce({});
    const accepted = vi.fn();
    const { result } = prepared();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 3 }, onTurnAccepted: accepted });
    });
    expect(accepted).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(jsonResponse(409, { reason: "preparation_not_latest", message: "Bekräfta igen." }));
    const refused = vi.fn();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 4 }, onTurnAccepted: refused });
    });
    expect(refused).not.toHaveBeenCalled();
  });

  it("gives each revision its own order: a new confirmation gets a new key", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { reason: "preparation_unconfirmed_changes", message: "Bekräfta igen." }));
    const { result } = prepared();
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 2 } });
    });
    await act(async () => {
      await result.current.createNewChat("Bygg en kaffesajt", { preparation: { revision: 3 } });
    });
    const key = (call: number) => ((fetchMock.mock.calls[call][1] as RequestInit).headers as Record<string, string>)["x-build-request-id"];
    expect(key(1)).not.toBe(key(0));
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body)).meta.preparation).toEqual({ revision: 3 });
  });
});
