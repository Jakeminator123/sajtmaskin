// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearCampaignScriptStorageForTests,
  KOSTNADSFRI_HANDOFF_INTRO_ID,
} from "@/lib/kostnadsfri/agent-campaign-script";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { resetAlinaAvatarConfigForTests } from "@/lib/avatar/use-alina-config";
import { OpenClawChat } from "./OpenClawChat";

const navigation = vi.hoisted(() => ({ pathname: "/kostnadsfri/zax-2-0-ab" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}));

vi.mock("./useOpenClawChat", () => ({
  useOpenClawChat: () => ({
    messages: useOpenClawStore.getState().messages,
    isStreaming: false,
    send: vi.fn(),
    stop: vi.fn(),
    clearConversation: vi.fn(),
  }),
}));

describe("OpenClawChat handoff avatar isolation", () => {
  beforeEach(() => {
    navigation.pathname = "/kostnadsfri/zax-2-0-ab";
    delete window.__SITEMASKIN_CONTEXT;
    clearCampaignScriptStorageForTests();
    resetAlinaAvatarConfigForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ debugEnabled: false, editEnabled: false }),
      })),
    );
    act(() => {
      useOpenClawStore.setState({
        isOpen: false,
        messages: [],
        isStreaming: false,
        scopeKey: "/kostnadsfri/zax-2-0-ab",
        avatarMode: false,
        panelPresentation: "bubble",
        campaignScript: null,
      });
    });
  });

  it("opens in text mode when the visitor has voice access and starts the stage on request", async () => {
    vi.mocked(fetch).mockImplementation(async (input) =>
      new Response(JSON.stringify(
        input === "/api/alina/config" ? { enabled: true } : {},
      ), { headers: { "Content-Type": "application/json" } }),
    );
    await act(async () => { render(<OpenClawChat />); });
    fireEvent.click(screen.getByRole("button", { name: "Fråga Alina — öppna chattrutan" }));
    const toggle = await screen.findByRole("button", { name: "Aktivera avatar" });
    expect(useOpenClawStore.getState().avatarMode).toBe(false);
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    fireEvent.click(toggle);
    expect(useOpenClawStore.getState().avatarMode).toBe(true);
    expect(await screen.findByTitle("Alina i studion")).toBeTruthy();
  });

  it("handoff turns the avatar on, stays plain text without a talserver, and the FAB after close is text-first", async () => {
    window.__SITEMASKIN_CONTEXT = {
      page: "kostnadsfri",
      kostnadsfriBrief: { stage: "wizard", companyName: "Zax Frisör" },
    };

    render(<OpenClawChat />);

    await waitFor(() => {
      expect(useOpenClawStore.getState().isOpen).toBe(false);
    });

    act(() => {
      window.__SITEMASKIN_CONTEXT = {
        page: "kostnadsfri",
        kostnadsfriBrief: {
          stage: "handoff",
          companyName: "Zax Frisör",
          contactFirstName: "Jan",
        },
      };
      window.dispatchEvent(new CustomEvent("sajtmaskin:context-updated"));
    });

    await waitFor(() => {
      const state = useOpenClawStore.getState();
      expect(state.isOpen).toBe(true);
      expect(state.avatarMode).toBe(true);
      expect(state.panelPresentation).toBe("takeover");
      expect(state.messages.some((message) => message.id === KOSTNADSFRI_HANDOFF_INTRO_ID)).toBe(
        true,
      );
    });

    // `/api/alina/config` did not answer `enabled`: no stage, no broken frame.
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(screen.queryByRole("button", { name: "Aktivera avatar" })).toBeNull();

    act(() => {
      useOpenClawStore.getState().close();
    });

    expect(useOpenClawStore.getState()).toMatchObject({
      isOpen: false,
      avatarMode: false,
      panelPresentation: "bubble",
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Fråga Alina — öppna chattrutan" }),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Fråga Alina — öppna chattrutan" }),
    );

    expect(useOpenClawStore.getState()).toMatchObject({
      isOpen: true,
      avatarMode: false,
      panelPresentation: "bubble",
    });
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
  });
});
