import * as React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReadonlyURLSearchParams } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreatedChatGenerationSettings } from "@/lib/builder/chat-generation-settings";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), message: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));
vi.mock("@/lib/utils/debug", () => ({ debugLog: vi.fn(), errorLog: vi.fn(), warnLog: vi.fn() }));
const fetchMock = vi.fn();
const message = "Bygg kaffebaren";
const noAction = () => {};
const fetchUser = async () => null;

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); vi.resetModules(); fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** Real state defaults, URL handoff consumption, preferences and both messaging paths. */
async function page(href: string, media: boolean | Promise<boolean> = true, activeVersionId?: string, imageAvailable = true) {
  const [stateOwner, generation, instructions, entry, feature, chat, preparation] = await Promise.all([
    import("@/app/builder/useBuilderState"), import("@/app/builder/page-controller/useBuilderGenerationPreferences"),
    import("@/app/builder/page-controller/useBuilderInstructionPreferences"), import("@/app/builder/page-controller/useBuilderEntryHydration"),
    import("@/app/builder/page-controller/useBuilderFeatureFlags"), import("./useChatMessaging"), import("@/app/builder/useBuilderPromptActions"),
  ]);
  window.history.replaceState(null, "", href);
  const searchParams = new URLSearchParams(window.location.search) as ReadonlyURLSearchParams;
  let latestUrl = href;
  const router = { replace: (url: string) => { latestUrl = url; window.history.replaceState(null, "", url); }, push: noAction };
  const generateBrief = vi.fn(async () => null);
  const fetchFeatures = vi.fn(async () => ({ blobEnabled: await media, imageGenerationsEnabled: imageAvailable, reasons: {} }));
  const view = renderHook(() => {
    const state = stateOwner.useBuilderState(searchParams);
    const createdChatSettingsRef = React.useRef<CreatedChatGenerationSettings | null>(null);
    const preferences = generation.useBuilderGenerationPreferences({
      ...state, serverModelTier: "max", createdChatSettingsRef,
    });
    const mediaEnabled = state.isMediaEnabled && state.enableBlobMedia;
    const effectiveImageGenerations = state.enableImageGenerations && state.isImageGenerationsSupported;
    const messaging = chat.useChatMessaging({
      ...state, router, activeVersionId, isModelTierReady: preferences.isModelTierReady,
      designThemePreset: state.designTheme, buildIntent: state.resolvedBuildIntent,
      systemPrompt: state.customInstructions, enableImageMaterialization: mediaEnabled,
      enableImageGenerations: effectiveImageGenerations, imageGenerationPreference: state.enableImageGenerations,
      blobMediaPreference: state.enableBlobMedia, scaffoldSelectionChangedRef: preferences.scaffoldSelectionChangedRef,
      isAuditHandoff: state.auditHandoff?.payloadKind === "audit", auditHandoffDomain: state.auditHandoff?.domain,
      onChatCreated: (chatId, settings) => { createdChatSettingsRef.current = { chatId, ...settings, imageGenerations: state.enableImageGenerations }; },
      mutateVersions: noAction, resetBeforeCreateChat: noAction,
      isAuthReady: true, isAuthenticated: true,
    });
    const actions = preparation.useBuilderPromptActions({
      ...state, router, searchParams, isAnyStreaming: false, isCreatingChat: messaging.isCreatingChat,
      scaffoldSelectionChangedRef: preferences.scaffoldSelectionChangedRef,
      blobMediaPreference: state.enableBlobMedia, enableImageMaterialization: mediaEnabled,
      enableImageGenerations: effectiveImageGenerations, imageGenerationPreference: state.enableImageGenerations,
      generateDynamicInstructions: generateBrief, createNewChat: messaging.createNewChat,
      cancelActiveGeneration: messaging.cancelActiveGeneration, resetBeforeCreateChat: noAction,
      applyAppProjectId: noAction, isAuthReady: true, isAuthenticated: true,
    });
    entry.useBuilderEntryHydration({
      ...state, router, searchParams, fetchUser, cancelActiveGeneration: messaging.cancelActiveGeneration,
      isAuthenticated: true, isAuthLoading: false, isCreatingChat: messaging.isCreatingChat, setAuthModalReason: noAction,
    });
    instructions.useBuilderInstructionPreferences({
      ...state, tipsEnabled: false, setTipsEnabled: noAction,
      hasLoadedInstructionsRef: state.hasLoadedInstructions, hasLoadedInstructionsOnceRef: state.hasLoadedInstructionsOnce,
    });
    feature.useBuilderFeatureFlags({ ...state, fetchHealthFeatures: fetchFeatures });
    return { state, preferences, messaging, actions, mediaEnabled, effectiveImageGenerations };
  });
  await act(async () => {});
  return { ...view, generateBrief, latestUrl: () => latestUrl };
}

function brokenStream(chatId: string) {
  let reads = 0;
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) {
    if (reads++ === 0) controller.enqueue(new TextEncoder().encode(`event: chatId\ndata: {"id":"${chatId}"}\n\n`));
    else controller.error(new TypeError("network connection lost"));
  } }), { headers: { "content-type": "text/event-stream" } });
}
const posts = () => fetchMock.mock.calls.filter(([, options]) => options?.method === "POST");

async function send(view: Awaited<ReturnType<typeof page>>, initial: boolean, text = message) {
  await act(async () => {
    if (initial) await view.result.current.actions.requestCreateChat(text);
    else await view.result.current.messaging.sendMessage(text);
  });
}

describe("submitted order controls and their actual F5 owners", () => {
  it("keeps explicit scaffold selection markers in their own chat and project", async () => {
    const project = crypto.randomUUID();
    const view = await page(`/builder?project=${project}&chatId=first-chat`);
    act(() => view.result.current.preferences.setCustomerScaffoldMode("auto"));
    expect(view.result.current.preferences.scaffoldSelectionChangedRef.current).toBe(true);
    act(() => view.result.current.state.setChatId("second-chat"));
    expect(view.result.current.preferences.scaffoldSelectionChangedRef.current).toBe(false);
    act(() => view.result.current.preferences.setCustomerScaffoldId("landing-page"));
    expect(view.result.current.preferences.scaffoldSelectionChangedRef.current).toBe(true);
    act(() => view.result.current.state.setAppProjectId(crypto.randomUUID()));
    expect(view.result.current.preferences.scaffoldSelectionChangedRef.current).toBe(false);
    view.unmount();
  });
  it.each(["guided-init", "audit", "kostnadsfri"])("reconnects %s after its handoff URL has been consumed", async source => {
    const project = crypto.randomUUID();
    const handoffId = source === "guided-init" ? "guided_original" : "handoff-original";
    const choices = await import("@/lib/builder/init-build-choices");
    fetchMock.mockResolvedValueOnce(Response.json({ success: true, prompt: message, projectId: project, source,
      ...(source === "guided-init" && { guidedChoices: { ...choices.DEFAULT_INIT_BUILD_CHOICES, pageCount: 2 } }),
      ...(source === "audit" && { payloadKind: "audit", domain: "coffee.example.test" }),
    }));
    const original = await page(`/builder?project=${project}&promptId=${handoffId}&source=${source}${source === "kostnadsfri" ? "&buildMethod=kostnadsfri" : ""}`);
    expect(original.result.current.state.promptHandoffId).toBe(handoffId);
    if (source === "audit") act(() => original.result.current.state.setCustomInstructions("Behåll kaffebarens svenska ton."));
    fetchMock.mockResolvedValueOnce(brokenStream("handoff-chat"));
    await send(original, true);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).meta.promptHandoffId).toBe(handoffId);
    const chatUrl = original.latestUrl();
    expect(new URL(chatUrl, "http://localhost").searchParams.get("chatId")).toBe("handoff-chat");
    expect(new URL(chatUrl, "http://localhost").searchParams.has("promptId")).toBe(false);
    original.unmount();
    vi.resetModules();
    const reloaded = await page(chatUrl);
    expect(reloaded.result.current.state.promptHandoffId).toBeNull();
    if (source === "audit") expect(reloaded.result.current.state.customInstructions).toBe("Behåll kaffebarens svenska ton.");
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    expect(posts()).toHaveLength(2);
    expect(posts()[1][0]).toBe(submitted[0]);
    expect(posts()[1][1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    expect(reloaded.generateBrief).not.toHaveBeenCalled();
    reloaded.unmount();
  }, 30_000);

  it.each([
    { initial: false, explicitAuto: false }, { initial: false, explicitAuto: true },
    { initial: true, explicitAuto: false }, { initial: true, explicitAuto: true },
  ])("reconnects a manual scaffold after real state reset, respecting explicit Auto (%j)", async ({ initial, explicitAuto }) => {
    const project = crypto.randomUUID();
    const version = initial ? undefined : "existing-version";
    const original = await page(`/builder?project=${project}${initial ? "" : "&chatId=scaffold-chat"}`, true, version);
    act(() => { original.result.current.preferences.setCustomerScaffoldMode("manual"); original.result.current.preferences.setCustomerScaffoldId("landing-page"); });
    fetchMock.mockResolvedValueOnce(brokenStream("scaffold-chat"));
    await send(original, initial);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).meta.scaffoldId).toBe("landing-page");
    const chatUrl = initial ? original.latestUrl() : `/builder?project=${project}&chatId=scaffold-chat`;
    original.unmount(); vi.resetModules();
    const reloaded = await page(chatUrl, true, version);
    expect(reloaded.result.current.state.scaffoldMode).toBe("auto");
    expect(reloaded.result.current.state.scaffoldId).toBeNull();
    if (explicitAuto) act(() => reloaded.result.current.preferences.setCustomerScaffoldMode("auto"));
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    const retry = posts()[1];
    if (explicitAuto) {
      expect(retry[1].headers).not.toEqual(submitted[1].headers);
      expect(JSON.parse(retry[1].body).meta.scaffoldMode).toBe("auto");
    } else {
      expect(retry[0]).toBe(submitted[0]);
      expect(retry[1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    }
    reloaded.unmount();
  }, 30_000);

  it.each(["new handoff", "new message", "new URL method/intent", "changed media preference"])("keeps a deliberate new input after a consumed handoff: %s", async change => {
    const project = crypto.randomUUID();
    fetchMock.mockResolvedValueOnce(Response.json({ success: true, prompt: message, projectId: project, source: "audit", payloadKind: "audit" }));
    const original = await page(`/builder?project=${project}&promptId=old-handoff&source=audit`);
    fetchMock.mockResolvedValueOnce(brokenStream("changed-chat"));
    await send(original, true);
    const submitted = posts()[0];
    let chatUrl = original.latestUrl();
    if (change === "new URL method/intent") {
      const location = new URL(chatUrl, "http://localhost");
      location.searchParams.set("buildIntent", "app");
      location.searchParams.set("buildMethod", "freeform");
      chatUrl = location.pathname + location.search;
    }
    original.unmount(); vi.resetModules();
    const reloaded = await page(chatUrl);
    if (change === "new handoff") act(() => reloaded.result.current.state.setPromptHandoffId("explicit-new-handoff"));
    if (change === "changed media preference") act(() => reloaded.result.current.state.setEnableBlobMedia(false));
    fetchMock.mockRejectedValueOnce(new TypeError("new order still offline"));
    await send(reloaded, false, change === "new message" ? "Bygg restaurangen i stället" : message);
    expect(posts()[1][0]).toBe("/api/engine/chats/changed-chat/stream");
    expect(posts()[1][1].headers).not.toEqual(submitted[1].headers);
    expect(posts()[1][1].body).not.toBe(submitted[1].body);
    reloaded.unmount();
  }, 30_000);

  it.each([false, true])("keeps the submitted materializer while server health changes, retaining raw preference %s", async originallyAvailable => {
    const project = crypto.randomUUID();
    const url = `/builder?project=${project}&chatId=media-chat`;
    const original = await page(url, originallyAvailable, "existing-version");
    fetchMock.mockRejectedValueOnce(new TypeError("network connection lost"));
    await send(original, false);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).materializeImages).toBe(originallyAvailable);
    original.unmount(); vi.resetModules();
    const reloaded = await page(url, !originallyAvailable, "existing-version");
    expect(reloaded.result.current.mediaEnabled).toBe(!originallyAvailable);
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    expect(posts()[1][1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    reloaded.unmount();
  }, 30_000);

  it.each([false, true])("keeps trimmed per-chat instructions after F5 unless the customer clears them: %s", async clearInstructions => {
    const project = crypto.randomUUID();
    const url = `/builder?project=${project}&chatId=instructions-chat`;
    const original = await page(url, true, "existing-version");
    act(() => original.result.current.state.setCustomInstructions("  Behåll kaffebarens ton. \n"));
    fetchMock.mockRejectedValueOnce(new TypeError("network connection lost"));
    await send(original, false);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).system).toBe("Behåll kaffebarens ton.");
    original.unmount(); vi.resetModules();
    const reloaded = await page(url, true, "existing-version");
    expect(reloaded.result.current.state.customInstructions).toBe("Behåll kaffebarens ton.");
    if (clearInstructions) act(() => reloaded.result.current.state.setCustomInstructions(""));
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    if (clearInstructions) expect(posts()[1][1].headers).not.toEqual(submitted[1].headers);
    else expect(posts()[1][1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    reloaded.unmount();
  }, 30_000);

  it.each([false, true])("replays accepted image settings across server unavailability, preserving an explicit customer off: %s", async customerDisabled => {
    const project = crypto.randomUUID();
    const url = `/builder?project=${project}&chatId=image-chat`;
    const original = await page(url, true, "existing-version", true);
    fetchMock.mockRejectedValueOnce(new TypeError("network connection lost"));
    await send(original, false);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).imageGenerations).toBe(true);
    if (customerDisabled) act(() => original.result.current.state.setEnableImageGenerations(false));
    original.unmount(); vi.resetModules();
    const reloaded = await page(url, true, "existing-version", false);
    expect(reloaded.result.current.effectiveImageGenerations).toBe(false);
    expect(reloaded.result.current.state.enableImageGenerations).toBe(!customerDisabled);
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    if (customerDisabled) {
      expect(posts()[1][1].headers).not.toEqual(submitted[1].headers);
      expect(JSON.parse(posts()[1][1].body).imageGenerations).toBe(false);
    } else expect(posts()[1][1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    // A genuinely new order still respects the server's off switch.
    fetchMock.mockRejectedValueOnce(new TypeError("new order offline"));
    await send(reloaded, false, "En uttryckligen ny beställning");
    expect(JSON.parse(posts().at(-1)![1].body).imageGenerations).toBe(false);
    reloaded.unmount();
  }, 30_000);

  it("keeps an init's image-off body after availability returns without rewriting the customer's preference", async () => {
    const project = crypto.randomUUID();
    const original = await page(`/builder?project=${project}`, true, undefined, false);
    expect(original.result.current.state.enableImageGenerations).toBe(true);
    expect(original.result.current.effectiveImageGenerations).toBe(false);
    fetchMock.mockResolvedValueOnce(brokenStream("image-init-chat"));
    await send(original, true);
    const submitted = posts()[0];
    expect(JSON.parse(submitted[1].body).imageGenerations).toBe(false);
    expect(original.result.current.state.enableImageGenerations).toBe(true);
    const chatUrl = original.latestUrl();
    original.unmount(); vi.resetModules();
    const reloaded = await page(chatUrl, true, undefined, true);
    expect(reloaded.result.current.effectiveImageGenerations).toBe(true);
    fetchMock.mockRejectedValueOnce(new TypeError("reconnect still offline"));
    await send(reloaded, false);
    expect(posts()[1][0]).toBe(submitted[0]);
    expect(posts()[1][1]).toMatchObject({ headers: submitted[1].headers, body: submitted[1].body });
    reloaded.unmount();
  }, 30_000);
});
