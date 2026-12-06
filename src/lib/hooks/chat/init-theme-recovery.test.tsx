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

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), message: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));

const fetchMock = vi.fn();
function useThemeBuild(projectId: string, initialChatId: string | null) {
  const [chatId, setChatId] = useState(initialChatId);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [designTheme, setDesignTheme] = useState<DesignTheme>("off");
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>(DEFAULT_MODEL_TIER);
  const [enableImageGenerations, setEnableImageGenerations] = useState(DEFAULT_IMAGE_GENERATIONS);
  const [enableThinking, setEnableThinking] = useState(false);
  const [enableBlobMedia, setEnableBlobMedia] = useState(false);
  const createdChatSettingsRef = useRef<CreatedChatGenerationSettings | null>(null);
  const { isModelTierReady, setCustomerDesignTheme } = useBuilderGenerationPreferences({
    chatId, appProjectId: projectId, serverModelTier: DEFAULT_MODEL_TIER, createdChatSettingsRef,
    designTheme, setDesignTheme, selectedModelTier, setSelectedModelTier,
    enableImageGenerations, setEnableImageGenerations, enableThinking, setEnableThinking, enableBlobMedia, setEnableBlobMedia,
  });
  const messaging = useChatMessaging({
    chatId, setChatId, appProjectId: projectId, chatIdParam: initialChatId,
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
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retry = fetchMock.mock.calls[1][1] as RequestInit;
    if (nextTheme) {
      expect(fetchMock.mock.calls[1][0]).toBe("/api/engine/chats/theme-chat/stream");
      expect(retry.headers).not.toEqual(original.headers);
      expect(retry.body).not.toBe(original.body);
    } else {
      expect(retry.headers).toEqual(original.headers);
      expect(fetchMock.mock.calls[1][0]).toBe("/api/engine/chats/stream");
      expect(retry.body).toBe(original.body);
    }
    expect(hydratedTheme).toBe("blue");
    restored.unmount();
  });
});
