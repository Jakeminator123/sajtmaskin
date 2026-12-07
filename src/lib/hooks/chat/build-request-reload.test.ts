import * as React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessagingParams } from "./types";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), message: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));
vi.mock("./stream-handlers", () => ({ handleSseStream: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  // Reload the application singletons while keeping the renderer's React instance.
  vi.doMock("react", () => React);
  sessionStorage.clear();
  fetchMock.mockReset().mockRejectedValue(new TypeError("Network connection dropped"));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function page(project: string, chatId: string | null) {
  const [choices, create, send, prepare] = await Promise.all([
    import("@/lib/builder/init-build-choices"), import("./useCreateChat"), import("./useSendMessage"),
    import("@/app/builder/useBuilderPromptActions"),
  ]);
  const generateBrief = vi.fn(async () => null);
  const params: ChatMessagingParams = {
    chatId, appProjectId: project, setChatId: vi.fn(), chatIdParam: chatId, router: { replace: vi.fn() },
    selectedModelTier: "max", enableImageGenerations: false, enableImageMaterialization: false, enableThinking: false,
    systemPrompt: "", designThemePreset: "off", themeColors: null, scaffoldMode: "auto", scaffoldId: null,
    buildMethod: "freeform", buildIntent: "website", promptAssistModel: "openai/gpt-5.4", promptHandoffId: null,
    mutateVersions: vi.fn(), setCurrentPreviewUrl: vi.fn(), setMessages: vi.fn(), resetBeforeCreateChat: vi.fn(),
    isAuthReady: true, isAuthenticated: true, pendingBriefRef: { current: null },
  };
  const shared = { streamAbortRef: { current: null }, lastSentSystemPromptRef: { current: null },
    startStreamSafetyTimer: vi.fn(), touchStreamSafetyTimer: vi.fn(), clearStreamSafetyTimer: vi.fn() };
  const hook = renderHook(() => {
    const creation = create.useCreateChat(params, { ...shared, buildBuilderParams: () => new URLSearchParams() });
    const sending = send.useSendMessage(params, { ...shared, createNewChat: creation.createNewChat });
    const actions = prepare.useBuilderPromptActions({
      chatId, templateId: null, scaffoldMode: "auto", scaffoldId: null, customInstructions: "", applyInstructionsOnce: false,
      promptAssistModel: "openai/gpt-5.4", themeColors: null, selectedModelTier: "max", enableImageGenerations: false,
      enableImageMaterialization: false, enableThinking: false, isCreatingChat: creation.isCreatingChat, isAnyStreaming: false,
      isTemplateLoading: false, isPreparingPrompt: false, buildMethod: "freeform", designTheme: "off", appProjectId: project,
      pendingBriefRef: params.pendingBriefRef!, pendingInstructionsRef: { current: null }, pendingInstructionsOnceRef: { current: null },
      templateInitAttemptKeyRef: { current: null }, router: { replace: vi.fn(), push: vi.fn() }, searchParams: new URLSearchParams(),
      setChatId: vi.fn(), setMessages: vi.fn(), setCurrentPreviewUrl: vi.fn(), setSelectedVersionId: vi.fn(), setEntryIntentActive: vi.fn(),
      setIsPreparingPrompt: vi.fn(), setCustomInstructions: vi.fn(), setDesignTheme: vi.fn(), generateDynamicInstructions: generateBrief,
      createNewChat: creation.createNewChat, cancelActiveGeneration: vi.fn(), resetBeforeCreateChat: vi.fn(), applyAppProjectId: vi.fn(),
      isAuthReady: true, isAuthenticated: true,
    });
    return { creation, sending, actions };
  });
  return { ...hook, choices, generateBrief };
}

type Entry = "initial with brief" | "initial direct" | "follow-up";
async function submit(loaded: Awaited<ReturnType<typeof page>>, entry: Entry) {
  await act(async () => {
    if (entry === "initial with brief") await loaded.result.current.actions.requestCreateChat("Bygg kaffebaren");
    else if (entry === "initial direct") await loaded.result.current.creation.createNewChat("Bygg kaffebaren");
    else await loaded.result.current.sending.sendMessage("Bygg kaffebaren");
  });
}

describe("submitted build choices across a real module reload", () => {
  it("reconnects an initial order through the follow-up entry after chatId arrived and F5 lost its choices", async () => {
    const project = crypto.randomUUID();
    const original = await page(project, null);
    const chosen = { ...original.choices.DEFAULT_INIT_BUILD_CHOICES, pageCount: 2, colorMode: "dark" as const };
    original.choices.setCurrentInitBuildChoices(chosen);
    const stream = await import("./stream-handlers");
    vi.mocked(stream.handleSseStream).mockImplementationOnce(async (_response, context) => {
      context.setChatId?.("created-chat");
      throw new TypeError("Network connection dropped after chatId");
    });
    fetchMock.mockResolvedValueOnce(new Response("", { headers: { "content-type": "text/event-stream" } }));
    await submit(original, "initial with brief");
    const sent = fetchMock.mock.calls[0];
    // The broken stream read its receipt (offline here), which keeps the order.
    expect(fetchMock.mock.calls[1][0]).toBe("/api/engine/chats/created-chat/build-request");
    original.unmount();
    vi.resetModules();
    const reloaded = await page(project, "created-chat");
    expect(reloaded.choices.getCurrentInitBuildChoices()).toEqual(reloaded.choices.DEFAULT_INIT_BUILD_CHOICES);
    await submit(reloaded, "follow-up");
    expect(fetchMock.mock.calls[2][0]).toBe(sent[0]);
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ headers: sent[1].headers, body: sent[1].body });
    expect(reloaded.choices.getCurrentInitBuildChoices()).toEqual(chosen);
    expect(reloaded.generateBrief).not.toHaveBeenCalled();
  }, 30_000);

  it.each<Entry>(["initial with brief", "initial direct", "follow-up"])("reconnects %s after F5 and accepts an explicit new choice afterwards", async entry => {
    const project = crypto.randomUUID();
    const chatId = entry === "follow-up" ? "chat-existing" : null;
    const original = await page(project, chatId);
    const chosen = { ...original.choices.DEFAULT_INIT_BUILD_CHOICES, siteType: "landing" as const, pageCount: 2,
      colorMode: "dark" as const, style: "warm" as const, tone: "professional" as const, complexity: "simple" as const };
    original.choices.setCurrentInitBuildChoices(chosen);
    await submit(original, entry);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sent = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(sent.body as string).meta).toMatchObject({ pageCountHint: 2, colorModeHint: "dark" });
    original.unmount();

    vi.resetModules(); // sessionStorage survives F5; the Byggval singleton does not.
    const reloaded = await page(project, chatId);
    expect(reloaded.choices.getCurrentInitBuildChoices()).toEqual(reloaded.choices.DEFAULT_INIT_BUILD_CHOICES);
    await submit(reloaded, entry);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ headers: sent.headers, body: sent.body });
    expect(reloaded.choices.getCurrentInitBuildChoices()).toEqual(chosen);
    expect(reloaded.generateBrief).not.toHaveBeenCalled();

    reloaded.choices.setCurrentInitBuildChoices({ ...chosen, pageCount: 1, colorMode: "light" });
    await submit(reloaded, entry);
    const changed = fetchMock.mock.calls[2][1] as RequestInit;
    expect(changed.headers).not.toEqual(sent.headers);
    expect(JSON.parse(changed.body as string).meta).toMatchObject({ pageCountHint: 1, colorModeHint: "light" });
    if (entry === "initial with brief") expect(reloaded.generateBrief).toHaveBeenCalledOnce();
  }, 30_000);

  it("preserves a customer's explicit choice made after reload before attempting to reconnect", async () => {
    const project = crypto.randomUUID();
    const original = await page(project, null);
    original.choices.setCurrentInitBuildChoices({ ...original.choices.DEFAULT_INIT_BUILD_CHOICES, pageCount: 2, colorMode: "dark" });
    await submit(original, "initial with brief");
    const sent = fetchMock.mock.calls[0][1] as RequestInit;
    original.unmount();
    vi.resetModules();
    const reloaded = await page(project, null);
    reloaded.choices.setCurrentInitBuildChoices({ ...reloaded.choices.DEFAULT_INIT_BUILD_CHOICES, pageCount: 1, colorMode: "light" });
    await submit(reloaded, "initial with brief");
    const changed = fetchMock.mock.calls[1][1] as RequestInit;
    expect(changed.headers).not.toEqual(sent.headers);
    expect(JSON.parse(changed.body as string).meta).toMatchObject({ pageCountHint: 1, colorModeHint: "light" });
    expect(reloaded.generateBrief).toHaveBeenCalledOnce();
  }, 30_000);
});
