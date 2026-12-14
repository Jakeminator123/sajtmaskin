import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetBuilderCubePreferenceForTests,
  setBuilderCubeEnabled,
} from "@/lib/builder/builder-cube-preference";
import { CUBE_LAYOUT_STORAGE_KEY, defaultCubeLayout } from "@/components/builder/cube/cube-layout-storage";
import type { BuilderViewModel } from "../useBuilderPageController";
import type { PreviewSurfaceState } from "@/components/builder/preview-panel/usePreviewSurfaceMode";

const lifecycle = vi.hoisted(() => ({ mount: vi.fn(), unmount: vi.fn() }));
const followup = vi.hoisted(() => ({ sendMessage: vi.fn(), locked: false, chatCollapsed: false }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/builder/chat/ChatInterface", async () => {
  const { useEffect } = await import("react");
  return {
    ChatInterface: ({ onTurnSent, onSendMessage }: { onTurnSent: () => void; onSendMessage?: (text: string) => unknown }) => {
      useEffect(() => {
        lifecycle.mount();
        return () => lifecycle.unmount();
      }, []);
      return <>
        <textarea aria-label="Skriv till Alina" data-openclaw-text-target="builder.chat.primary" />
        <button onClick={onTurnSent}>Skicka provmeddelande</button>
        <button onClick={() => void onSendMessage?.("Byt färg på knapparna")}>Skicka egen ändring</button>
      </>;
    },
  };
});
vi.mock("@/components/builder/chat/MessageList", () => ({
  MessageList: ({ onOpenBuildLog }: { onOpenBuildLog?: (id: string) => void }) => (
    <div data-testid="shell-timeline">
      <button onClick={() => onOpenBuildLog?.("old-build")}>Visa tidigare bygglogg</button>
    </div>
  ),
}));
vi.mock("@/components/builder/preview-panel/PreviewPanel", () => ({
  PreviewPanel: ({ surface }: { surface: PreviewSurfaceState }) => (
    <div data-testid="shell-preview" data-view-mode={surface.viewMode}>
      Sajtens förhandsvisning
      <button onClick={surface.toggleCodeView}>Kod</button>
      <button onClick={surface.toggleElementRegistry}>Elementregister</button>
    </div>
  ),
}));
vi.mock("@/components/builder/shell/BuilderHeader", () => ({ BuilderHeader: () => <header>Byggaren</header> }));
vi.mock("@/components/builder/shell/BuilderPreviewTools", () => ({ BuilderPreviewTools: () => null }));
vi.mock("@/components/builder/diagnostics/ModelTraceOverlay", () => ({ ModelTraceOverlay: () => null }));
vi.mock("@/components/kostnadsfri/campaign-account-banner", () => ({ CampaignAccountBanner: () => null }));
vi.mock("@/components/auth/require-auth-modal", () => ({
  RequireAuthModal: ({ isOpen, reason, onClose }: { isOpen: boolean; reason: string; onClose: () => void }) =>
    isOpen ? (
      <div role="dialog" aria-label="Kravmodal" data-reason={reason}>
        <button onClick={onClose}>Stäng kravmodal</button>
      </div>
    ) : null,
}));
vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({
  SajtagentProvider: ({ children }: { children: ReactNode }) => children,
  useSajtagent: () => null,
}));
vi.mock("@/components/builder/chat/sajtagent/SajtagentAvatar", () => ({ SajtagentAvatar: () => <div>Avatar</div> }));
vi.mock("@/components/builder/cube/faces/CubeBuildLogFace", () => ({
  CubeBuildLogFace: ({ selectedMessageId, preview }: {
    selectedMessageId?: string | null;
    preview?: { versionId: string | null; previewVisible: boolean };
  }) => (
    <div data-testid="shell-buildlog" data-selected={selectedMessageId}
      data-preview-version={preview?.versionId} data-preview-visible={preview?.previewVisible}>
      Byggstatus
    </div>
  ),
}));
vi.mock("@/components/builder/cube/faces/CubeToolsFace", () => ({ CubeToolsFace: () => <div>Modell och byggval</div> }));
vi.mock("@/components/builder/cube/faces/CubeSitemapFace", () => ({
  CubeSitemapFace: ({ visible, onNavigate }: { visible: boolean; onNavigate?: () => void }) => (
    <div data-testid="shell-sitemap" data-visible={visible}>
      <button onClick={onNavigate}>Öppna Om sajten</button>
    </div>
  ),
}));
vi.mock("./shell-dialogs", () => ({ BuilderShellDialogs: () => null }));
vi.mock("./use-version-followup", () => ({
  useShellVersionFollowup: () => ({
    isBusy: false, isInteractionLocked: followup.locked, isPreviewLoading: false,
    activeVersionStatusIdentity: null, activeVersionStatus: null, preferredVersionStatus: null,
    sendMessage: followup.sendMessage,
  }),
}));
vi.mock("./use-deploy-domain", () => ({ useShellDeployDomain: () => ({ canDeploy: false, hasPublication: false, authUser: null }) }));
vi.mock("./use-dev-context-effects", () => ({ useShellDevContextEffects: () => {} }));
vi.mock("./use-registry-insert", () => ({ useShellRegistryInsert: () => ({ latestPendingReply: null }) }));
vi.mock("./use-f3-tips-chrome", async () => {
  const { useState } = await import("react");
  return {
    useShellF3TipsChrome: () => {
      const [mobileTab, setMobileTab] = useState("chat");
      return { mobileTab, setMobileTab, visibleF3Status: null, visibleF3Requirements: null };
    },
  };
});
vi.mock("./use-preview-layout", async (original) => {
  const { usePreviewSurfaceMode } = await import("@/components/builder/preview-panel/usePreviewSurfaceMode");
  return {
    ...await original<typeof import("./use-preview-layout")>(),
    useShellPreviewLayout: () => ({
      previewSurface: usePreviewSurfaceMode({
        previewUrl: "https://example.test", canShowCode: true, inspectorEnabled: true,
      }),
      chatOutputCollapse: { expand: vi.fn(), toggle: vi.fn() },
      isChatOutputCollapsed: followup.chatCollapsed,
    }),
  };
});

import { BuilderShellContent } from "./shell-content";
import { buildAlinaBuildGuide } from "@/lib/kostnadsfri/alina-build-guide";
import {
  finishAlinaBuildGuide,
  showAlinaBuildGuide,
  useAlinaBuildGuideStore,
} from "@/lib/kostnadsfri/alina-build-guide-store";

function viewModel(chatId: string | null = "local-chat"): BuilderViewModel {
  return {
    chatId, activeVersionId: "v1", messages: [{ id: "u1", role: "user", content: "En sajt" }],
    currentPreviewUrl: "https://example.test", effectiveVersionsList: [], isVersionPanelCollapsed: true,
    isImportModalOpen: false, isAnyStreaming: false, authModalReason: null,
    selectedModelTier: "pro", enableImageGenerations: false, enableThinking: false,
    setSelectedModelTier: vi.fn(), setTipsEnabled: vi.fn(), setEnableThinking: vi.fn(),
    setEnableImageGenerations: vi.fn(), setCurrentPreviewUrl: vi.fn(), previewRefreshToken: 0,
    searchParams: new URLSearchParams(),
  } as unknown as BuilderViewModel;
}

function mobileViewport(width: number) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion") || (query.includes("max-width") && width < 640),
    media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));
}

beforeEach(() => {
  followup.sendMessage.mockReset();
  followup.sendMessage.mockResolvedValue({ status: "started", via: "stream" });
  followup.locked = false;
  followup.chatCollapsed = false;
  useAlinaBuildGuideStore.setState({ current: null });
  localStorage.clear();
  resetBuilderCubePreferenceForTests();
  lifecycle.mount.mockClear();
  lifecycle.unmount.mockClear();
});
afterEach(() => {
  resetBuilderCubePreferenceForTests();
  vi.unstubAllGlobals();
});

describe("BuilderShellContent mobile cube entry", () => {
  it.each([
    [360, "Kod", "code"], [360, "Elementregister", "registry"],
    [900, "Kod", "code"], [900, "Elementregister", "registry"],
  ] as const)("shows the selected sitemap page after %s px %s view", (width, label, mode) => {
    mobileViewport(width);
    setBuilderCubeEnabled(true);
    render(<BuilderShellContent {...viewModel()} />);
    fireEvent.click(screen.getByRole("tab", { name: "Förhandsvisning" }));
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(screen.getByTestId("shell-preview").dataset.viewMode).toBe(mode);
    fireEvent.click(screen.getByRole("tab", { name: "Byggvyer" }));
    fireEvent.click(within(screen.getByRole("tablist", { name: "Sidor" })).getByRole("tab", { name: "Sajtkarta" }));
    fireEvent.click(screen.getByRole("button", { name: "Öppna Om sajten" }));
    expect(screen.getByRole("tab", { name: "Förhandsvisning" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("shell-preview").dataset.viewMode).toBe("preview");
  });

  it.each([360, 900])("opens all six views at %i px and preserves one composer through preview and opt-out", (width) => {
    mobileViewport(width);
    setBuilderCubeEnabled(true);
    localStorage.setItem(CUBE_LAYOUT_STORAGE_KEY, JSON.stringify({ ...defaultCubeLayout(), mode: "cards" }));
    render(<BuilderShellContent {...viewModel()} />);
    const views = () => within(screen.getByRole("tablist", { name: "Sidor" }));
    expect(views().getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Chatt", "Svar", "Bygglogg", "Verktyg", "Alina", "Sajtkarta",
    ]);
    expect(document.querySelector('[data-cube-mode="tabs"]')).toBeTruthy();
    const composer = screen.getByLabelText("Skriv till Alina") as HTMLTextAreaElement;
    const timeline = screen.getByTestId("shell-timeline");
    fireEvent.change(composer, { target: { value: "Mitt mobilutkast" } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka provmeddelande" }));
    expect(views().getByRole("tab", { name: "Svar" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(views().getByRole("tab", { name: "Sajtkarta" }));
    expect(screen.getByTestId("shell-sitemap").dataset.visible).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Öppna Om sajten" }));
    expect(screen.getByRole("tab", { name: "Förhandsvisning" }).getAttribute("aria-selected")).toBe("true");
    expect(document.getElementById("builder-chat-panel")?.classList.contains("hidden")).toBe(true);
    expect(document.getElementById("builder-preview-panel")?.classList.contains("flex")).toBe(true);
    expect(screen.getByTestId("shell-sitemap").dataset.visible).toBe("false");
    const outerTabs = within(screen.getByRole("tablist", { name: "Byggarvyer" }));
    fireEvent.click(outerTabs.getByRole("tab", { name: "Byggvyer" }));
    expect(screen.getByTestId("shell-sitemap").dataset.visible).toBe("true");
    fireEvent.click(views().getByRole("tab", { name: "Chatt" }));
    expect(screen.getByLabelText("Skriv till Alina")).toBe(composer);
    expect(composer.value).toBe("Mitt mobilutkast");
    expect(document.querySelectorAll("textarea")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Vanlig chatt" }));
    expect(screen.queryByRole("region", { name: "Byggkuben" })).toBeNull();
    expect(screen.getByLabelText("Skriv till Alina")).toBe(composer);
    fireEvent.click(screen.getByRole("button", { name: "Öppna byggkuben" }));
    expect(screen.getByRole("region", { name: "Byggkuben" })).toBeTruthy();
    expect(screen.getByLabelText("Skriv till Alina")).toBe(composer);
    expect(screen.getByTestId("shell-timeline")).toBe(timeline);
    expect(lifecycle.mount).toHaveBeenCalledTimes(1);
    expect(lifecycle.unmount).not.toHaveBeenCalled();
  });

  it.each([false, true])("keeps the initial composer available with cube preference %s", (cubeEnabled) => {
    mobileViewport(360);
    setBuilderCubeEnabled(cubeEnabled);
    render(<BuilderShellContent {...viewModel(null)} />);
    expect(screen.getAllByLabelText("Skriv till Alina")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Byggkuben" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Öppna byggkuben" })).toBeNull();
  });

  it("respects an explicit cube opt-out after loading a chat", () => {
    mobileViewport(360);
    render(<BuilderShellContent {...viewModel()} />);
    expect(screen.queryByRole("region", { name: "Byggkuben" })).toBeNull();
    expect(screen.getAllByLabelText("Skriv till Alina")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Öppna byggkuben" })).toBeTruthy();
  });

  it("opens the selected historical log on mobile and keeps it while switching preview and draft", () => {
    mobileViewport(360);
    setBuilderCubeEnabled(true);
    const vm = { ...viewModel(), previewLifecycle: "live" as const };
    const { rerender } = render(<BuilderShellContent {...vm} />);
    const views = () => within(screen.getByRole("tablist", { name: "Sidor" }));
    const composer = screen.getByLabelText("Skriv till Alina") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Nästa ändring" } });
    fireEvent.click(views().getByRole("tab", { name: "Svar" }));
    fireEvent.click(screen.getByRole("button", { name: "Visa tidigare bygglogg" }));
    expect(views().getByRole("tab", { name: "Bygglogg" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("shell-buildlog").dataset).toMatchObject({
      selected: "old-build", previewVersion: "v1", previewVisible: "true",
    });
    fireEvent.click(views().getByRole("tab", { name: "Sajtkarta" }));
    fireEvent.click(screen.getByRole("button", { name: "Öppna Om sajten" }));
    expect(screen.getByRole("tab", { name: "Förhandsvisning" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Byggvyer" }));
    fireEvent.click(views().getByRole("tab", { name: "Bygglogg" }));
    rerender(<BuilderShellContent {...vm} activeVersionId="v2" />);
    expect(screen.getByTestId("shell-buildlog").dataset).toMatchObject({ selected: "old-build", previewVersion: "v2" });
    fireEvent.click(views().getByRole("tab", { name: "Chatt" }));
    expect(screen.getByLabelText("Skriv till Alina")).toBe(composer);
    expect(composer.value).toBe("Nästa ändring");
    expect(lifecycle.mount).toHaveBeenCalledTimes(1);
  });

  // H25 D3: kreditgrindens 402 sätter skälet «credits». Modalen med «Köp
  // credits» öppnas på mobil och dator, och kundens text ligger kvar i rutan.
  it.each([360, 900])("opens the buy-credits modal at %i px without losing the composer text", (width) => {
    mobileViewport(width);
    const setAuthModalReason = vi.fn();
    const router = { push: vi.fn() };
    const vm = { ...viewModel(), setAuthModalReason, router } as unknown as BuilderViewModel;
    const { rerender } = render(<BuilderShellContent {...vm} />);
    const composer = screen.getByLabelText("Skriv till Alina") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Gör rubriken större" } });
    expect(screen.queryByRole("dialog", { name: "Kravmodal" })).toBeNull();

    rerender(<BuilderShellContent {...vm} authModalReason="credits" />);

    expect(screen.getByRole("dialog", { name: "Kravmodal" }).dataset.reason).toBe("credits");
    expect(screen.getByLabelText("Skriv till Alina")).toBe(composer);
    expect(composer.value).toBe("Gör rubriken större");
    fireEvent.click(screen.getByRole("button", { name: "Stäng kravmodal" }));
    expect(setAuthModalReason).toHaveBeenCalledWith(null);
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("BuilderShellContent och Alinas råd efter första kampanjbygget", () => {
  const guide = buildAlinaBuildGuide({ site: { template: "bygg" }, answers: [{ questionId: "action", choiceId: "offert" }] });
  const built = () => ({ ...viewModel(), latestVersionId: "v2" }) as BuilderViewModel;
  function showDone() {
    act(() => showAlinaBuildGuide({ chatId: "local-chat", baseVersionId: "v1", guide }));
    act(() => finishAlinaBuildGuide("local-chat"));
  }

  it("tar bort kortet när kunden skickar en egen ändring, men inte medan första bygget pågår", async () => {
    mobileViewport(900);
    render(<BuilderShellContent {...built()} />);
    const sendOwn = () => act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Skicka egen ändring" })[0]); });
    act(() => showAlinaBuildGuide({ chatId: "local-chat", baseVersionId: "v1", guide }));
    await sendOwn();
    expect(followup.sendMessage).toHaveBeenLastCalledWith("Byt färg på knapparna");
    expect(screen.getByTestId("alina-build-guide").dataset.phase).toBe("building");

    act(() => finishAlinaBuildGuide("local-chat"));
    expect(screen.getByTestId("alina-build-guide").dataset.phase).toBe("done");
    await sendOwn();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    expect(useAlinaBuildGuideStore.getState().current).toBeNull();
  });

  it("låter kortet komma tillbaka när kundens egen ändring nekas innan något skrivits", async () => {
    mobileViewport(900);
    render(<BuilderShellContent {...built()} />);
    showDone();
    let answer: (outcome: unknown) => void = () => {};
    followup.sendMessage.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    fireEvent.click(screen.getAllByRole("button", { name: "Skicka egen ändring" })[0]);
    // Medan turen prövas är kortet borta.
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
    await act(async () => answer({ status: "rejected", reason: "insufficient_credits", turnRecorded: false }));
    expect(screen.getByTestId("alina-build-guide").dataset.phase).toBe("done");

    // En nekad tur som ändå skrevs i tråden räknas som skickad.
    followup.sendMessage.mockResolvedValueOnce({ status: "rejected", reason: "f3_env_gate", turnRecorded: true });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Skicka egen ändring" })[0]); });
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
  });

  it("ställer kortet uppe när chatten är hopfälld och skrivfältet svävar, men inte när kuben är framme", () => {
    mobileViewport(900);
    const { unmount } = render(<BuilderShellContent {...built()} />);
    showDone();
    expect(screen.getByTestId("alina-build-guide").dataset.place).toBe("bottom");
    unmount();

    followup.chatCollapsed = true;
    const collapsed = render(<BuilderShellContent {...built()} />);
    expect(screen.getByTestId("alina-build-guide").dataset.place).toBe("top");
    collapsed.unmount();

    // Med kuben svävar inget skrivfält, så kortet står kvar nere.
    setBuilderCubeEnabled(true);
    render(<BuilderShellContent {...built()} />);
    expect(screen.getByTestId("alina-build-guide").dataset.place).toBe("bottom");
  });

  it("låser kortets skickaknapp med byggarens lås", () => {
    mobileViewport(900);
    followup.locked = true;
    render(<BuilderShellContent {...built()} />);
    showDone();
    const card = screen.getByTestId("alina-build-guide");
    fireEvent.click(within(card).getByRole("button", { name: "Visa Alinas råd" }));
    fireEvent.click(within(card).getByRole("button", { name: guide.goals[0].label }));
    expect(within(card).getByRole("button", { name: "Skicka som nästa ändring" })).toHaveProperty("disabled", true);
  });

  it("visar förslaget igen när byggaren nekar turen innan något skrivits, och inte när turen gick iväg", async () => {
    mobileViewport(900);
    render(<BuilderShellContent {...built()} />);
    showDone();
    const send = async () => {
      const card = screen.getByTestId("alina-build-guide");
      const toggle = within(card).queryByRole("button", { name: "Visa Alinas råd" });
      if (toggle) fireEvent.click(toggle);
      const goal = within(card).getByRole("button", { name: guide.goals[0].label });
      if (goal.getAttribute("aria-pressed") !== "true") fireEvent.click(goal);
      await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "Skicka som nästa ändring" })); });
    };

    followup.sendMessage.mockResolvedValueOnce({ status: "rejected", reason: "generation_in_progress", turnRecorded: false });
    await send();
    expect(followup.sendMessage).toHaveBeenLastCalledWith(guide.goals[0].request);
    expect(within(screen.getByTestId("alina-build-guide")).getByText(guide.goals[0].request)).toBeTruthy();

    followup.sendMessage.mockResolvedValueOnce({ status: "started", via: "stream" });
    await send();
    expect(screen.queryByTestId("alina-build-guide")).toBeNull();
  });
});
