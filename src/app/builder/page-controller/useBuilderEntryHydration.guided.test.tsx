// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveBuilderEntryState } from "../builder-entry";
import {
  DEFAULT_INIT_BUILD_CHOICES,
  getCurrentInitBuildChoices,
  resetInitBuildChoices,
  restoreSubmittedInitBuildChoices,
} from "@/lib/builder/init-build-choices";
import { useBuilderEntryHydration } from "./useBuilderEntryHydration";

type Hydration = Parameters<typeof useBuilderEntryHydration>[0];
const choices = {
  ...DEFAULT_INIT_BUILD_CHOICES,
  hero: { kind: "video", placement: "after-title", url: "https://example.org/film.mp4" },
};

function restore(overrides: Record<string, unknown> = {}, query?: Record<string, string>) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    success: true, source: "guided-init", projectId: "project-1",
    prompt: "Min kundsajt", guidedChoices: choices, ...overrides,
  })));
  const searchParams = new URLSearchParams(query ?? {
    project: "project-1", promptId: "order-2", buildMethod: "freeform", source: "guided-init",
  }) as Hydration["searchParams"];
  const entry = deriveBuilderEntryState(searchParams);
  const params: Hydration = {
    entry, chatId: null, chatIdParam: null, promptId: entry.promptId, promptParam: null,
    projectParam: entry.projectParam, buildIntentParam: entry.buildIntentParam,
    isAuthenticated: true, isAuthLoading: false, isCreatingChat: false,
    fetchUser: vi.fn().mockResolvedValue(null), cancelActiveGeneration: vi.fn(),
    pendingBriefRef: { current: null }, promptFetchDoneRef: { current: null },
    promptFetchInFlightRef: { current: null }, router: { replace: vi.fn() }, searchParams,
    setAppProjectId: vi.fn(), setAuditPromptLoaded: vi.fn(), setAuthModalReason: vi.fn(),
    setBuildIntent: vi.fn(), setBuildMethod: vi.fn(), setChatId: vi.fn(), setCurrentPreviewUrl: vi.fn(),
    setEntryIntentActive: vi.fn(), setExternalProjectId: vi.fn(), setMessages: vi.fn(),
    setResolvedPrompt: vi.fn(), setSelectedVersionId: vi.fn(), setPromptHandoffId: vi.fn(), setAuditHandoff: vi.fn(),
  };
  const { unmount } = renderHook(() => useBuilderEntryHydration(params));
  return { params, unmount };
}

describe("saved guided customer choices", () => {
  afterEach(() => {
    resetInitBuildChoices();
    vi.unstubAllGlobals();
  });

  it("keeps a sketch bookmark open even if the project already has a chat", async () => {
    const link = restore({ chatId: "chat-3" }, { project: "project-1", skiss: "1" });
    expect(link.params.setAppProjectId).toHaveBeenCalledWith("project-1");
    expect(fetch).not.toHaveBeenCalled();
    expect(link.params.setChatId).not.toHaveBeenCalled();
    expect(link.params.router.replace).not.toHaveBeenCalled();
    link.unmount();

    const ordinary = restore({ chatId: "chat-3" }, { project: "project-1" });
    await waitFor(() => expect(ordinary.params.setChatId).toHaveBeenCalledWith("chat-3"));
    expect(ordinary.params.router.replace).toHaveBeenCalledWith("/builder?project=project-1&chatId=chat-3");
    ordinary.unmount();
  });

  it("restores the selected film and placement on reload, until the project is left", async () => {
    const { params, unmount } = restore();
    await waitFor(() => expect(params.setPromptHandoffId).toHaveBeenCalledWith("order-2"));
    expect(getCurrentInitBuildChoices()).toEqual(choices);
    expect(params.setResolvedPrompt).toHaveBeenCalledWith("Min kundsajt");
    expect(params.router.replace).not.toHaveBeenCalled();
    unmount();
    expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
  });

  it("SM-144: keeps the customer's changed choices that their draft restored after a reload", async () => {
    const changed = { ...choices, pageCount: 3, colorMode: "dark" as const };
    // The composer restores the draft on mount, before the guided order's fetch answers.
    expect(restoreSubmittedInitBuildChoices(changed, { asCustomerChoice: true })).toBe(true);
    const { params } = restore();
    await waitFor(() => expect(params.setPromptHandoffId).toHaveBeenCalledWith("order-2"));
    expect(params.setResolvedPrompt).toHaveBeenCalledWith("Min kundsajt");
    expect(getCurrentInitBuildChoices()).toEqual(changed);
  });

  it("does not apply choices from a different project", async () => {
    const { params } = restore({ projectId: "other-project" });
    await waitFor(() => expect(params.setPromptHandoffId).toHaveBeenCalledWith(null));
    expect(params.setResolvedPrompt).not.toHaveBeenCalledWith("Min kundsajt");
    expect(getCurrentInitBuildChoices()).toEqual(DEFAULT_INIT_BUILD_CHOICES);
  });

  it("reopens the saved project chat when returning to an already built guide link", async () => {
    const { params } = restore({ chatId: "chat-3" });
    await waitFor(() => expect(params.router.replace).toHaveBeenCalledOnce());
    const [url] = vi.mocked(params.router.replace).mock.calls[0];
    expect(url).toContain("chatId=chat-3");
    expect(url).not.toContain("promptId");
    expect(params.setResolvedPrompt).not.toHaveBeenCalledWith("Min kundsajt");
  });
});
