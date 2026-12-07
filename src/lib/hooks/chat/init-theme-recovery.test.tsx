import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBuilderGenerationPreferences } from "@/app/builder/page-controller/useBuilderGenerationPreferences";
import type { ChatMessage } from "@/lib/builder/types";
import { DEFAULT_IMAGE_GENERATIONS, DEFAULT_MODEL_TIER } from "@/lib/builder/defaults";
import type { CreatedChatGenerationSettings } from "@/lib/builder/chat-generation-settings";
import { getThemeColors, type DesignTheme } from "@/lib/builder/theme-presets";
import { resetInitBuildChoices } from "@/lib/builder/init-build-choices";
import { clearFirstBuildFromWelcome, noteFirstBuildFromWelcome } from "@/lib/builder/welcome-composer-bridge";
import { useChatMessaging } from "./useChatMessaging";
import type { ModelTier } from "@/lib/validations/chat-schemas";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), message: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));

const fetchMock = vi.fn();
const themeModules = { usePreferences: useBuilderGenerationPreferences, useMessaging: useChatMessaging };
function useThemeBuild(projectId: string, initialChatId: string | null, modules = themeModules, activeVersionId?: string) {
  const [chatId, setChatId] = useState(initialChatId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [designTheme, setDesignTheme] = useState<DesignTheme>("off");
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>(DEFAULT_MODEL_TIER);
  const [enableImageGenerations, setEnableImageGenerations] = useState(DEFAULT_IMAGE_GENERATIONS);
  const [enableThinking, setEnableThinking] = useState(false);
  const [enableBlobMedia, setEnableBlobMedia] = useState(false);
  const createdChatSettingsRef = useRef<CreatedChatGenerationSettings | null>(null);
  const { isModelTierReady, setCustomerDesignTheme } = modules.usePreferences({
    chatId, appProjectId: projectId, serverModelTier: DEFAULT_MODEL_TIER, createdChatSettingsRef,
    designTheme, setDesignTheme, selectedModelTier, setSelectedModelTier,
    enableImageGenerations, setEnableImageGenerations, enableThinking, setEnableThinking, enableBlobMedia, setEnableBlobMedia,
  });
  const messaging = modules.useMessaging({
    chatId, setChatId, appProjectId: projectId, chatIdParam: initialChatId,
    activeVersionId,
    router: { replace: () => {} }, selectedModelTier, isModelTierReady,
    designThemePreset: designTheme, themeColors: getThemeColors(designTheme),
    enableImageGenerations, enableThinking, setMessages, mutateVersions: () => {},
    setCurrentPreviewUrl: () => {}, resetBeforeCreateChat: () => {},
    onChatCreated: (id, settings) => { createdChatSettingsRef.current = { chatId: id, ...settings }; },
  });
  return { ...messaging, chatId, messages, designTheme, setDesignTheme: setCustomerDesignTheme };
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); resetInitBuildChoices(); clearFirstBuildFromWelcome();
  fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock);
});

describe("submitted palettes across a real page module reload", () => {
  it.each(["initial", "follow-up"] as const)("keeps the %s request, body and user receipt after a blue order loses its stream and F5", async entry => {
    vi.resetModules();
    const firstModules = {
      usePreferences: (await import("@/app/builder/page-controller/useBuilderGenerationPreferences")).useBuilderGenerationPreferences,
      useMessaging: (await import("./useChatMessaging")).useChatMessaging,
    };
    const projectId = crypto.randomUUID();
    const chatId = "blue-reload-chat";
    const initialChatId = entry === "follow-up" ? chatId : null;
    const versionId = entry === "follow-up" ? "version-before-order" : undefined;
    if (entry === "follow-up") {
      const orders = await import("./build-request");
      const older = orders.pendingBuildRequest(`${projectId}:new`, orders.buildRequestIntent("Bygg den ursprungliga sajten", {
        options: {}, designThemePreset: "green", themeColors: getThemeColors("green"),
      }), "/api/engine/chats/stream", { message: "Bygg den ursprungliga sajten" });
      orders.bindPendingBuildChat(older.scope, older.id, chatId);
    }
    let reads = 0;
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      if (reads++ === 0) controller.enqueue(new TextEncoder().encode(`event: chatId\ndata: {"id":"${chatId}"}\n\n`));
      else controller.error(new TypeError("network error"));
    } }), { headers: { "content-type": "text/event-stream" } }));
    const first = renderHook(() => useThemeBuild(projectId, initialChatId, firstModules, versionId));
    act(() => first.result.current.setDesignTheme("blue"));
    if (entry === "initial") (await import("@/lib/builder/welcome-composer-bridge")).noteFirstBuildFromWelcome();
    const message = "Gör kontaktsidan tydligare";
    await act(async () => { await first.result.current.sendMessage(message); });
    const [url, original] = fetchMock.mock.calls[0] as [string, RequestInit];
    const id = (original.headers as Record<string, string>)["x-build-request-id"];
    expect(JSON.parse(String(original.body)).meta.designTheme).toBe("blue");
    if (entry === "follow-up") expect(JSON.parse(String(original.body)).meta.engineBaseVersionId).toBe(versionId);
    if (entry === "follow-up") expect(first.result.current.messages.find(row => row.role === "user" && row.content === message)?.pendingBuildRequestId).toBe(id);
    const scope = `${projectId}:${entry === "initial" ? "new" : chatId}`;
    const saved = JSON.parse(sessionStorage.getItem(`sajtmaskin:pending-build:${scope}`)!);
    expect(saved).toMatchObject({ id, scope, url, body: JSON.parse(String(original.body)) });
    first.unmount();

    vi.resetModules();
    const reloadedModules = {
      usePreferences: (await import("@/app/builder/page-controller/useBuilderGenerationPreferences")).useBuilderGenerationPreferences,
      useMessaging: (await import("./useChatMessaging")).useChatMessaging,
    };
    const reloaded = renderHook(() => useThemeBuild(projectId, chatId, reloadedModules, versionId));
    // The broken stream read its receipt (unreachable here), which kept the order.
    expect(fetchMock.mock.calls[1][0]).toBe(`/api/engine/chats/${chatId}/build-request`);
    // Another broken stream keeps the user row bound to this exact saved order.
    fetchMock.mockRejectedValueOnce(new TypeError("network error during reconnect"));
    await act(async () => { await reloaded.result.current.sendMessage(message); });
    expect(fetchMock.mock.calls[2][0]).toBe(url);
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ headers: original.headers, body: original.body });
    expect(reloaded.result.current.designTheme).toBe("blue");
    expect(reloaded.result.current.messages.find(row => row.role === "user" && row.content === message)?.pendingBuildRequestId).toBe(id);

    for (const theme of ["green", "off"] as const) {
      act(() => reloaded.result.current.setDesignTheme(theme));
      fetchMock.mockRejectedValueOnce(new TypeError("new order connection lost"));
      await act(async () => { await reloaded.result.current.sendMessage(message); });
      const request = fetchMock.mock.calls.at(-1)![1] as RequestInit;
      expect(fetchMock.mock.calls.at(-1)![0]).toBe(`/api/engine/chats/${chatId}/stream`);
      expect(request.headers).not.toEqual(original.headers);
      expect(JSON.parse(String(request.body)).meta.designTheme).toBe(theme === "off" ? undefined : theme);
      expect(reloaded.result.current.designTheme).toBe(theme);
    }
    reloaded.unmount();
  }, 30_000);
});
afterEach(() => { vi.unstubAllGlobals(); resetInitBuildChoices(); clearFirstBuildFromWelcome(); });

describe("initial theme recovery through generation preferences and normal messaging", () => {
  it.each([null, "green", "off"] as const)("keeps the original init unless a new theme was deliberately selected: %s", async (nextTheme) => {
    const projectId = crypto.randomUUID();
    let reads = 0;
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ pull(controller) {
      if (reads++ === 0) controller.enqueue(new TextEncoder().encode('event: chatId\ndata: {"id":"theme-chat"}\n\n'));
      else controller.error(new TypeError("network error"));
    } }), { headers: { "content-type": "text/event-stream" } }));
    const first = renderHook(() => useThemeBuild(projectId, null));
    act(() => first.result.current.setDesignTheme("blue"));
    noteFirstBuildFromWelcome();
    await act(async () => { await first.result.current.sendMessage("Bygg en sajt för Solrosen AB"); });
    expect(first.result.current.chatId).toBe("theme-chat");
    const original = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(original.body)).meta.designTheme).toBe("blue");
    const key = `sajtmaskin:pending-build:${projectId}:new`;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    expect(saved.chatId).toBe("theme-chat");
    first.unmount();
    resetInitBuildChoices();
    sessionStorage.setItem(key, JSON.stringify({ ...saved, pageInstance: "before-page-reload" }));

    const restored = renderHook(() => useThemeBuild(projectId, "theme-chat"));
    const hydratedTheme = restored.result.current.designTheme;
    if (nextTheme) act(() => restored.result.current.setDesignTheme(nextTheme));
    fetchMock.mockResolvedValueOnce(Response.json({ reason: "generation_in_progress" }, { status: 409 }));
    await act(async () => { await restored.result.current.sendMessage("Bygg en sajt för Solrosen AB"); });
    // The order, its broken stream's receipt read (unreachable here), and the retry.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/engine/chats/theme-chat/build-request");
    const retry = fetchMock.mock.calls[2][1] as RequestInit;
    if (nextTheme) {
      expect(fetchMock.mock.calls[2][0]).toBe("/api/engine/chats/theme-chat/stream");
      expect(retry.headers).not.toEqual(original.headers);
      expect(retry.body).not.toBe(original.body);
    } else {
      expect(retry.headers).toEqual(original.headers);
      expect(fetchMock.mock.calls[2][0]).toBe("/api/engine/chats/stream");
      expect(retry.body).toBe(original.body);
    }
    expect(hydratedTheme).toBe("blue");
    restored.unmount();
  });
});
