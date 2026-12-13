import { useRef, useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  WELCOME_DESIGN_THEME_KEY,
  useBuilderGenerationPreferences,
} from "./useBuilderGenerationPreferences";
import { getThemeColors, type DesignTheme } from "@/lib/builder/theme-presets";
import { bindPendingBuildChat, buildRequestIntent, finishBuildRequest, pendingBuildRequest } from "@/lib/hooks/chat/build-request";
import {
  clearFirstBuildFromWelcome,
  noteFirstBuildFromWelcome,
} from "@/lib/builder/welcome-composer-bridge";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import {
  readChatGenerationSettings,
  writeChatGenerationSettings,
  type CreatedChatGenerationSettings,
} from "@/lib/builder/chat-generation-settings";

const LEGACY_KEY = "sajtmaskin:designTheme";

function pendingBlueInit(projectId: string, chatId: string) {
  const order = pendingBuildRequest(`${projectId}:new`, buildRequestIntent("Bygg sajten", {
    options: {}, designThemePreset: "blue", themeColors: getThemeColors("blue"),
  }), "/api/engine/chats/stream", { message: "Bygg sajten" });
  bindPendingBuildChat(order.scope, order.id, chatId);
  return order;
}

function pendingFollowup(projectId: string, chatId: string, theme: DesignTheme | undefined = "blue") {
  return pendingBuildRequest(`${projectId}:${chatId}`, buildRequestIntent("Gör kontaktsidan tydligare", {
    options: {}, ...(theme && { designThemePreset: theme, themeColors: getThemeColors(theme) }),
  }), `/api/engine/chats/${chatId}/stream`, { message: "Gör kontaktsidan tydligare" });
}

/** The shell's real state shape, so the hook's setters act on live state. */
function useHarness(chatId: string | null, serverModelTier?: ModelTier | null, appProjectId?: string | null) {
  const [enableThinking, setEnableThinking] = useState(false);
  const [selectedModelTier, setSelectedModelTier] = useState<ModelTier>("max");
  const [enableImageGenerations, setEnableImageGenerations] = useState(false);
  const [enableBlobMedia, setEnableBlobMedia] = useState(false);
  const [designTheme, setDesignTheme] = useState<DesignTheme>("off");
  const createdChatSettingsRef = useRef<CreatedChatGenerationSettings | null>(null);
  const { isModelTierReady, setCustomerDesignTheme } = useBuilderGenerationPreferences({
    chatId,
    appProjectId,
    serverModelTier,
    createdChatSettingsRef,
    enableThinking,
    setEnableThinking,
    selectedModelTier,
    setSelectedModelTier,
    enableImageGenerations,
    setEnableImageGenerations,
    enableBlobMedia,
    setEnableBlobMedia,
    designTheme,
    setDesignTheme,
  });
  return {
    designTheme,
    setDesignTheme: setCustomerDesignTheme,
    selectedModelTier,
    setSelectedModelTier,
    enableImageGenerations,
    createdChatSettingsRef,
    isModelTierReady,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearFirstBuildFromWelcome();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearFirstBuildFromWelcome();
});

describe("pending initial theme belongs only to its submitted project and chat", () => {
  it("restores its theme on F5 and on returning from another chat", () => {
    const projectId = crypto.randomUUID();
    pendingBlueInit(projectId, "created");
    const view = renderHook(({ chatId }) => useHarness(chatId, "max", projectId), { initialProps: { chatId: "created" } });
    expect(view.result.current.designTheme).toBe("blue");
    view.rerender({ chatId: "other" });
    expect(view.result.current.designTheme).toBe("off");
    view.rerender({ chatId: "created" });
    expect(view.result.current.designTheme).toBe("blue");
  });
  it.each(["green", "off"] as const)("keeps the explicit new customer theme %s", (theme) => {
    const projectId = crypto.randomUUID();
    pendingBlueInit(projectId, "created");
    const view = renderHook(() => useHarness("created", "max", projectId));
    expect(view.result.current.designTheme).toBe("blue");
    act(() => view.result.current.setDesignTheme(theme));
    view.rerender();
    expect(view.result.current.designTheme).toBe(theme);
  });
  it.each([false, true])("distinguishes delayed project hydration from an explicit Auto choice: %s", (customerChoseAuto) => {
    const projectId = crypto.randomUUID();
    pendingBlueInit(projectId, "created");
    const view = renderHook(({ project }) => useHarness("created", "max", project), { initialProps: { project: null as string | null } });
    expect(view.result.current.designTheme).toBe("off");
    if (customerChoseAuto) act(() => view.result.current.setDesignTheme("off"));
    view.rerender({ project: projectId });
    expect(view.result.current.designTheme).toBe(customerChoseAuto ? "off" : "blue");
  });
  it.each(["project", "chat", "finished"])("does not restore a different or closed init receipt: %s", (change) => {
    const projectId = crypto.randomUUID();
    const order = pendingBlueInit(projectId, "created");
    if (change === "finished") finishBuildRequest(order.scope, order.id);
    const view = renderHook(() => useHarness(change === "chat" ? "other" : "created", "max", change === "project" ? crypto.randomUUID() : projectId));
    expect(view.result.current.designTheme).toBe("off");
  });
});

describe("pending follow-up theme stays with its own message and receipt", () => {
  it("prefers a valid pending follow-up over a remaining initial order", () => {
    const projectId = crypto.randomUUID();
    pendingBlueInit(projectId, "created");
    pendingFollowup(projectId, "created", "green");
    const view = renderHook(() => useHarness("created", "max", projectId));
    expect(view.result.current.designTheme).toBe("green");
  });
  it.each(["without-page-instance", "without-palette"])("handles older stored follow-ups without borrowing init's palette: %s", change => {
    const projectId = crypto.randomUUID();
    pendingBlueInit(projectId, "created");
    const order = pendingFollowup(projectId, "created", "green");
    const key = `sajtmaskin:pending-build:${order.scope}`;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    delete saved.pageInstance;
    if (change === "without-palette") {
      const intent = JSON.parse(saved.intent);
      delete intent[1].designThemePreset;
      delete intent[1].themeColors;
      saved.intent = JSON.stringify(intent);
    }
    sessionStorage.setItem(key, JSON.stringify(saved));
    const view = renderHook(() => useHarness("created", "max", projectId));
    expect(view.result.current.designTheme).toBe(change === "without-palette" ? "off" : "green");
  });
  it.each([false, true])("keeps an explicit Auto choice while the follow-up's project hydrates: %s", customerChoseAuto => {
    const projectId = crypto.randomUUID();
    pendingFollowup(projectId, "created");
    const view = renderHook(({ project }) => useHarness("created", "max", project), { initialProps: { project: null as string | null } });
    if (customerChoseAuto) act(() => view.result.current.setDesignTheme("off"));
    view.rerender({ project: projectId });
    expect(view.result.current.designTheme).toBe(customerChoseAuto ? "off" : "blue");
  });
  it.each(["project", "chat", "finished", "url", "message", "id", "scope", "body-project", "intent", "theme"])("ignores a foreign, closed or invalid pending theme: %s", change => {
    const projectId = crypto.randomUUID();
    const order = pendingFollowup(projectId, "created");
    const key = `sajtmaskin:pending-build:${order.scope}`;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    if (change === "url") saved.url = "/api/engine/chats/other/stream";
    if (change === "message") saved.body.message = "En annan beställning";
    if (change === "id") saved.id = "old-non-receipt-id";
    if (change === "scope") saved.scope = `${projectId}:other`;
    if (change === "body-project") saved.body.meta = { appProjectId: "another-project" };
    if (change === "intent") saved.intent = "broken-json";
    if (change === "theme") {
      const intent = JSON.parse(saved.intent);
      intent[1].designThemePreset = "unknown-theme";
      saved.intent = JSON.stringify(intent);
    }
    sessionStorage.setItem(key, JSON.stringify(saved));
    if (change === "finished") finishBuildRequest(order.scope, order.id);
    const view = renderHook(() => useHarness(change === "chat" ? "other" : "created", "max", change === "project" ? crypto.randomUUID() : projectId));
    expect(view.result.current.designTheme).toBe("off");
  });
});

describe("useBuilderGenerationPreferences — generationsval per chatt", () => {
  it.each(["anthropic", "codex"] as const)("behåller %s före och efter serveråterställning", (modelTier) => {
    writeChatGenerationSettings("chat_legacy", { modelTier, imageGenerations: false });
    const local = renderHook(
      ({ serverModelTier }) => useHarness("chat_legacy", serverModelTier),
      { initialProps: { serverModelTier: undefined as ModelTier | undefined } },
    );
    expect(local.result.current.selectedModelTier).toBe(modelTier);
    expect(local.result.current.isModelTierReady()).toBe(true);
    local.rerender({ serverModelTier: modelTier });
    expect(local.result.current.selectedModelTier).toBe(modelTier);
    local.unmount();

    localStorage.clear();
    const fresh = renderHook(
      ({ serverModelTier }) => useHarness("chat_legacy", serverModelTier),
      { initialProps: { serverModelTier: undefined as ModelTier | undefined } },
    );
    expect(fresh.result.current.isModelTierReady()).toBe(false);
    fresh.rerender({ serverModelTier: modelTier });
    expect(fresh.result.current.selectedModelTier).toBe(modelTier);
    expect(fresh.result.current.isModelTierReady()).toBe(true);
    expect(readChatGenerationSettings("chat_legacy")?.modelTier).toBe(modelTier);
  });

  it("byter från A till B utan att skriva A:s nivå medan B laddas", () => {
    writeChatGenerationSettings("chat_a", { modelTier: "ultra", imageGenerations: false });
    const { result, rerender } = renderHook(
      ({ chatId, serverModelTier }) => useHarness(chatId, serverModelTier),
      { initialProps: { chatId: "chat_a", serverModelTier: undefined as ModelTier | null | undefined } },
    );
    expect(result.current.selectedModelTier).toBe("ultra");

    rerender({ chatId: "chat_b", serverModelTier: undefined });
    expect(result.current.selectedModelTier).toBe("max");
    expect(result.current.isModelTierReady()).toBe(false);
    expect(result.current.enableImageGenerations).toBe(true);
    expect(readChatGenerationSettings("chat_b")).toBeNull();

    rerender({ chatId: "chat_b", serverModelTier: "pro" });
    expect(result.current.selectedModelTier).toBe("pro");
    expect(result.current.isModelTierReady()).toBe(true);
    expect(readChatGenerationSettings("chat_b")).toEqual({ modelTier: "pro", imageGenerations: true });
  });

  it("behåller inställningarna från den egna nyskapningen före serversvaret", () => {
    writeChatGenerationSettings("chat_saved", { modelTier: "pro", imageGenerations: true });
    const { result, rerender } = renderHook(
      ({ chatId, serverModelTier }) => useHarness(chatId, serverModelTier),
      { initialProps: { chatId: null as string | null, serverModelTier: undefined as ModelTier | undefined } },
    );
    result.current.createdChatSettingsRef.current = {
      chatId: "chat_new", modelTier: "ultra", imageGenerations: false,
    };
    rerender({ chatId: "chat_new", serverModelTier: undefined });
    expect(result.current.selectedModelTier).toBe("ultra");
    expect(readChatGenerationSettings("chat_new")).toEqual({ modelTier: "ultra", imageGenerations: false });

    rerender({ chatId: "chat_saved", serverModelTier: "premium" });
    expect(result.current.selectedModelTier).toBe("pro");
    expect(result.current.enableImageGenerations).toBe(true);
  });

  it("behåller en aktiv ändring när serversvaret kommer efter snabb navigering", () => {
    const { result, rerender } = renderHook(
      ({ chatId, serverModelTier }) => useHarness(chatId, serverModelTier),
      { initialProps: { chatId: null as string | null, serverModelTier: undefined as ModelTier | undefined } },
    );
    rerender({ chatId: "chat_a", serverModelTier: undefined });
    rerender({ chatId: "chat_b", serverModelTier: undefined });
    act(() => result.current.setSelectedModelTier("premium"));
    rerender({ chatId: "chat_b", serverModelTier: "pro" });

    expect(result.current.selectedModelTier).toBe("premium");
    expect(readChatGenerationSettings("chat_b")?.modelTier).toBe("premium");
    expect(readChatGenerationSettings("chat_a")).toBeNull();
  });

  // SM-182: in plan mode the gate's draft carries no level; the chat's own
  // setting keeps the customer's level over the gate, a reload or a return.
  it("behåller kundens nivå i en chatt utan version över grind och omladdning", () => {
    const before = renderHook(
      ({ serverModelTier }) => useHarness("chat_plan", serverModelTier),
      { initialProps: { serverModelTier: "max" as ModelTier | undefined } },
    );
    act(() => before.result.current.setSelectedModelTier("pro"));
    before.unmount(); // the gate sends the customer to login or the credits page

    const after = renderHook(
      ({ serverModelTier }) => useHarness("chat_plan", serverModelTier),
      { initialProps: { serverModelTier: undefined as ModelTier | undefined } },
    );
    expect(after.result.current.selectedModelTier).toBe("pro");
    after.rerender({ serverModelTier: "max" });
    expect(after.result.current.selectedModelTier).toBe("pro");
  });
});

describe("useBuilderGenerationPreferences — Sidans utseende följer sin sajt", () => {
  /**
   * The old global key was restored on every load, also for an existing
   * project, and `themeColors` then locked that palette onto its follow-ups.
   */
  it("läser inte in en global färg när ett befintligt projekt öppnas", () => {
    localStorage.setItem(LEGACY_KEY, "orange");
    sessionStorage.setItem(WELCOME_DESIGN_THEME_KEY, "orange");
    const { result } = renderHook(() => useHarness("chat_existing"));
    expect(result.current.designTheme).toBe("off");
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it("återställer välkomstutkastet i samma flik (t.ex. efter inloggning)", () => {
    sessionStorage.setItem(WELCOME_DESIGN_THEME_KEY, "blue");
    const { result } = renderHook(() => useHarness(null));
    // Havsblå (`blue`) överlever nu; den gamla migreringen gjorde det till Auto.
    expect(result.current.designTheme).toBe("blue");
    expect(sessionStorage.getItem(WELCOME_DESIGN_THEME_KEY)).toBe("blue");
  });

  it("sparar välkomstvalet för fliken men aldrig globalt", () => {
    const { result } = renderHook(() => useHarness(null));
    act(() => result.current.setDesignTheme("green"));
    expect(sessionStorage.getItem(WELCOME_DESIGN_THEME_KEY)).toBe("green");
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it("behåller valet för chatten som skapas här och förbrukar utkastet", () => {
    const { result, rerender } = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    act(() => result.current.setDesignTheme("orange"));
    // Välkomstytan såg bygget starta innan någon chatt fanns.
    noteFirstBuildFromWelcome();
    rerender({ chatId: "chat_new" });
    expect(result.current.designTheme).toBe("orange");
    expect(sessionStorage.getItem(WELCOME_DESIGN_THEME_KEY)).toBeNull();
  });

  it("nollställer när man byter till ett annat projekt", () => {
    const { result, rerender } = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    act(() => result.current.setDesignTheme("orange"));
    noteFirstBuildFromWelcome();
    rerender({ chatId: "chat_a" });
    expect(result.current.designTheme).toBe("orange");
    rerender({ chatId: "chat_b" });
    expect(result.current.designTheme).toBe("off");
  });
});

/**
 * R-1743 P2: projektlänkarna går till `/builder?project=<id>`. Där är chatten
 * null vid mount och kommer först efter `/api/projects/:id/chat`
 * (`useBuilderEntryHydration`). Ingen skapning startade, så välkomstvalet får
 * inte följa med in i den befintliga sajten.
 */
describe("useBuilderGenerationPreferences — projekt öppnat via ?project=", () => {
  it("släpper ett återställt välkomstutkast när projektets chatt hydreras sent", () => {
    sessionStorage.setItem(WELCOME_DESIGN_THEME_KEY, "orange");
    const { result, rerender } = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    expect(result.current.designTheme).toBe("orange");
    rerender({ chatId: "chat_existing" });
    expect(result.current.designTheme).toBe("off");
  });

  it("släpper ett välkomstval som aldrig byggdes när ett projekt öppnas i samma flik", () => {
    const { result, rerender } = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    act(() => result.current.setDesignTheme("orange"));
    rerender({ chatId: "chat_existing" });
    expect(result.current.designTheme).toBe("off");
  });

  it("förbrukar markeringen så att den inte följer med till nästa öppning", () => {
    noteFirstBuildFromWelcome();
    const first = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    act(() => first.result.current.setDesignTheme("orange"));
    first.rerender({ chatId: "chat_created" });
    expect(first.result.current.designTheme).toBe("orange");
    first.unmount();

    const second = renderHook(({ chatId }) => useHarness(chatId), {
      initialProps: { chatId: null as string | null },
    });
    act(() => second.result.current.setDesignTheme("green"));
    second.rerender({ chatId: "chat_existing" });
    expect(second.result.current.designTheme).toBe("off");
  });
});
