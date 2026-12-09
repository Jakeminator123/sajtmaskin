import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { CubeSheet, CubeSheetProvider } from "@/components/builder/cube/cube-sheet";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Relocatable, useRelocationSlot } from "@/components/builder/cube/relocation";
import type { CubeFaceId } from "@/components/builder/cube/cube-model";
import { CUBE_LAYOUT_STORAGE_KEY, defaultCubeLayout } from "@/components/builder/cube/cube-layout-storage";
import { useAuthStore } from "@/lib/auth/auth-store";
import { FULL_BUILD_LOG_STORAGE_KEY, resetFullBuildLogForTests } from "@/lib/builder/full-build-log";
import type { ChatMessage } from "@/lib/builder/types";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import type { BuilderViewModel } from "../useBuilderPageController";

const agentState = vi.hoisted(() => ({
  value: null as null | { available: boolean; configured?: boolean; messages: unknown[] },
}));
vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => agentState.value,
}));
const alinaState = vi.hoisted(() => ({
  configured: false,
  stageMounts: 0,
  onUnavailable: null as null | (() => void),
  onBusyChange: null as null | ((busy: boolean) => void),
}));
vi.mock("@/lib/avatar/use-alina-config", () => ({
  useAlinaAvatarEnabled: () => alinaState.configured,
}));
vi.mock("@/components/builder/chat/sajtagent/SajtagentAvatar", async (importOriginal) => {
  const { useEffect } = await import("react");
  const { AlinaVoiceButton } = await importOriginal<typeof import("@/components/builder/chat/sajtagent/SajtagentAvatar")>();
  return {
    AlinaVoiceButton,
    SajtagentAvatar: ({ variant, composerBelow, cube }: {
      variant?: string;
      composerBelow?: boolean;
      cube?: {
        shown: boolean; host: boolean; busy: boolean; stopped: boolean; voice: boolean; speech: string; seen: boolean;
        onUnavailable: () => void; onBusyChange: (busy: boolean) => void;
      };
    }) => {
      useEffect(() => {
        if (variant === "stage") alinaState.stageMounts += 1;
      }, [variant]);
      if (cube) {
        alinaState.onUnavailable = cube.onUnavailable;
        alinaState.onBusyChange = cube.onBusyChange;
      }
      return (
        <div
          data-testid={variant === "top" ? "avatar-top" : "avatar"}
          data-variant={variant}
          data-composer-below={String(Boolean(composerBelow))}
          data-shown={String(cube?.shown)}
          data-host={String(cube?.host)}
          data-busy={String(cube?.busy)}
          data-voice={String(cube?.voice)}
          data-speech={cube?.speech}
          data-seen={String(cube?.seen)}
          data-stopped={String(cube?.stopped)}
        />
      );
    },
  };
});
vi.mock("@/components/builder/cube/faces/CubeBuildLogFace", async () => {
  const { useFullBuildLog } = await import("@/lib/builder/full-build-log");
  return {
    CubeBuildLogFace: ({ messages, isStreaming, selectedMessageId }: {
      messages: unknown[]; isStreaming: boolean; selectedMessageId?: string | null;
    }) => (
      <div data-testid="buildlog" data-messages={messages.length} data-streaming={String(isStreaming)}
        data-selected={selectedMessageId} data-full={String(useFullBuildLog())} />
    ),
  };
});
vi.mock("@/components/builder/cube/faces/CubeToolsFace", () => ({
  CubeToolsFace: (props: { locked: boolean; agentConfigured: boolean; selectedModelTier: string }) => (
    <div
      data-testid="tools"
      data-locked={String(props.locked)}
      data-agent={String(props.agentConfigured)}
      data-tier={props.selectedModelTier}
    />
  ),
}));
vi.mock("@/components/builder/cube/faces/CubeSitemapFace", () => ({
  CubeSitemapFace: (props: { chatId: string | null; versionId: string | null; visible: boolean }) => (
    <div
      data-testid="sitemap"
      data-chat={props.chatId}
      data-version={props.versionId}
      data-visible={String(props.visible)}
    />
  ),
}));

import { ALINA_FINISH_MAX_MS, BuilderCubeSurface, focusAfterLayoutSwitch } from "./cube-surface";

function message(id: string, role: "user" | "assistant" = "assistant"): ChatMessage {
  return { id, role, content: `Meddelande ${id}` } as ChatMessage;
}

function agentMessage(id: string, extra: Partial<OpenClawMessage> = {}): OpenClawMessage {
  return { id, role: "assistant", content: `Svar ${id}`, timestamp: 1, kind: "chat", ...extra };
}

function makeVm(overrides: Partial<BuilderViewModel> = {}): BuilderViewModel {
  return {
    chatId: "chat_1",
    activeVersionId: "v1",
    messages: [message("u1", "user"), message("a1")],
    isAnyStreaming: false,
    selectedModelTier: "pro",
    setSelectedModelTier: vi.fn(),
    tipsEnabled: true,
    setTipsEnabled: vi.fn(),
    enableThinking: false,
    setEnableThinking: vi.fn(),
    enableImageGenerations: true,
    setEnableImageGenerations: vi.fn(),
    isImageGenerationsSupported: true,
    currentPreviewUrl: null,
    previewRefreshToken: 0,
    setCurrentPreviewUrl: vi.fn(),
    ...overrides,
  } as unknown as BuilderViewModel;
}

interface HarnessProps {
  conversationTogether?: boolean;
  vm?: BuilderViewModel;
  locked?: boolean;
  statusText?: string | null;
  noticesPending?: boolean;
  composerTurns?: number;
  composerTurnsKept?: number;
  visible?: boolean;
  onExit?: () => void;
}

/** The shell's part: the content lives in the panel and the cube shows it through outlets. */
function Harness({
  conversationTogether = false,
  vm = makeVm(),
  locked = false,
  statusText = null,
  noticesPending = false,
  composerTurns = 0,
  composerTurnsKept = 0,
  visible = true,
  onExit = () => {},
}: HarnessProps) {
  const openBuildLog = useRef<((id: string) => void) | null>(null);
  const composer = useRelocationSlot();
  const timeline = useRelocationSlot();
  const notices = useRelocationSlot();
  return (
    <>
      <div data-testid="panel">
        <Relocatable slot={notices}>
          <div data-testid="f3-notices" />
        </Relocatable>
        <Relocatable slot={timeline}>
          <div data-testid="timeline"><button onClick={() => openBuildLog.current?.("old")}>Öppna äldre svar</button></div>
        </Relocatable>
        <Relocatable slot={composer}>
          <textarea aria-label="Skriv en uppdatering" />
        </Relocatable>
      </div>
      <BuilderCubeSurface
        conversationTogether={conversationTogether}
        vm={vm}
        openBuildLogRef={openBuildLog}
        slots={{ composer, timeline, notices }}
        locked={locked}
        statusText={statusText}
        noticesPending={noticesPending}
        composerTurns={composerTurns}
        composerTurnsKept={composerTurnsKept}
        visible={visible}
        onExit={onExit}
      />
    </>
  );
}

it("keeps the studio conversation and its original composer together after sending", () => {
  const view = render(<Harness conversationTogether />);
  const composer = within(face("chat")).getByRole("textbox");
  expect(within(face("chat")).getByTestId("timeline")).toBeTruthy();
  view.rerender(<Harness conversationTogether composerTurns={1} />);
  expect(selected("Chatt")).toBe(true);
  expect(within(face("chat")).getByRole("textbox")).toBe(composer);
  fireEvent.click(tab("Historik"));
  expect(within(face("answers")).getByRole("textbox")).toBe(composer);
  expect(within(face("answers")).getByTestId("timeline")).toBeTruthy();
});

it("reveals and focuses the log requested by the relocated answers face", async () => {
  render(<Harness />);
  fireEvent.click(tab(/^Svar/));
  fireEvent.click(screen.getByRole("button", { name: "Öppna äldre svar" }));
  expect(selected(/^Bygglogg/)).toBe(true);
  expect(within(face("buildlog")).getByTestId("buildlog").dataset.selected).toBe("old");
  await waitFor(() => expect([face("buildlog"), tab(/^Bygglogg/)]).toContain(document.activeElement));
});

describe("H29: a cube sheet (the block proposal) over the face in front", () => {
  function SheetHarness({ onClose }: { onClose: () => void }) {
    const [open, setOpen] = useState(true);
    return (
      <CubeSheetProvider>
        <Harness />
        {open ? (
          <CubeSheet title="Välj block för priser" onClose={() => { onClose(); setOpen(false); }}>
            <button type="button">Lägg in det här</button>
          </CubeSheet>
        ) : null}
      </CubeSheetProvider>
    );
  }

  it("covers the faces, which cannot be reached until it closes, and a tab press closes it", () => {
    const onClose = vi.fn();
    render(<SheetHarness onClose={onClose} />);
    const sheet = screen.getByRole("dialog", { name: "Välj block för priser" });
    expect(sheet.closest("[data-cube-overlay]")).toBeTruthy();
    expect(face("chat").hasAttribute("inert")).toBe(true);
    expect(face("chat").getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(tab(/^Svar/));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(selected(/^Svar/)).toBe(true);
    expect(face("answers").hasAttribute("inert")).toBe(false);
  });
});

describe("H29: the response flow between Chatt and Svar", () => {
  const twoMore = () =>
    makeVm({ messages: [message("u1", "user"), message("a1"), message("a2"), message("a3")] });

  it("shows the latest reply on Chatt instead of an empty guide, and leads to Svar", () => {
    render(<Harness />);
    const card = within(face("chat")).getByTestId("cube-latest-reply");
    expect(card.textContent).toContain("Meddelande a1");
    expect(card.textContent).toContain("Senaste svaret");
    expect(card.getAttribute("aria-label")).toBe("Läs hela svaret från Sajtmaskin");
    expect(within(face("chat")).queryByText("Vad vill du göra med sajten?")).toBeNull();
    fireEvent.click(card);
    expect(selected(/^Svar/)).toBe(true);
  });

  it("keeps the guide while there is no reply yet", () => {
    render(<Harness vm={makeVm({ messages: [message("u1", "user")] })} />);
    expect(within(face("chat")).getByText("Vad vill du göra med sajten?")).toBeTruthy();
    expect(screen.queryByTestId("cube-latest-reply")).toBeNull();
  });

  it("names Alina when her reply is the latest", () => {
    agentState.value = {
      available: true,
      messages: [agentMessage("r1", { content: "Snyggt hero-parti!", anchorBuilderMessageId: "a1" })],
    };
    render(<Harness />);
    const card = screen.getByTestId("cube-latest-reply");
    expect(card.textContent).toContain("Snyggt hero-parti!");
    expect(card.getAttribute("aria-label")).toBe("Läs hela svaret från Alina");
  });

  it("marks a reply that arrives while the user writes, without moving the composer", () => {
    const { rerender } = render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering");
    composer.focus();
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("a2")] })} />);
    const card = screen.getByTestId("cube-latest-reply");
    expect(card.textContent).toContain("Meddelande a2");
    expect(card.textContent).toContain("1 nytt");
    expect(card.getAttribute("aria-label")).toBe("Läs hela svaret från Sajtmaskin, 1 nytt");
    expect(selected("Chatt")).toBe(true);
    expect(document.activeElement).toBe(composer);
    // Chatt shows the reply itself: no extra button over the face.
    expect(screen.queryByTestId("cube-new-reply")).toBeNull();
  });

  it("puts a button over another face when something new arrives in Svar, and it leads there", () => {
    const { rerender } = render(<Harness />);
    fireEvent.click(tab("Verktyg"));
    expect(screen.queryByTestId("cube-new-reply")).toBeNull();

    rerender(<Harness vm={twoMore()} />);
    expect(selected("Verktyg")).toBe(true);
    const pill = screen.getByRole("button", { name: "2 nya i Svar" });
    expect(pill.closest("[data-cube-overlay]")).toBeTruthy();
    // Announced politely by the status region it appears in.
    expect(pill.closest('[role="status"]')).toBeTruthy();

    fireEvent.click(pill);
    expect(selected(/^Svar/)).toBe(true);
    expect(screen.queryByTestId("cube-new-reply")).toBeNull();
  });

  it("does not put the button over the proposal side", () => {
    function WithSheet({ vm, sheet }: { vm?: BuilderViewModel; sheet: boolean }) {
      return (
        <CubeSheetProvider>
          <Harness vm={vm} />
          {sheet ? (
            <CubeSheet title="Välj block" onClose={() => {}}>
              <button type="button">Lägg in det här</button>
            </CubeSheet>
          ) : null}
        </CubeSheetProvider>
      );
    }
    const { rerender } = render(<WithSheet sheet={false} />);
    fireEvent.click(tab("Verktyg"));
    rerender(<WithSheet vm={twoMore()} sheet />);
    expect(screen.getByRole("dialog", { name: "Välj block" })).toBeTruthy();
    expect(screen.queryByTestId("cube-new-reply")).toBeNull();

    rerender(<WithSheet vm={twoMore()} sheet={false} />);
    expect(screen.getByTestId("cube-new-reply")).toBeTruthy();
  });

  it("«Skriv ett nytt meddelande» turns to Chatt and puts the cursor in the composer", async () => {
    render(<Harness />);
    fireEvent.click(tab(/^Svar/));
    const write = within(face("answers")).getByRole("button", { name: "Skriv ett nytt meddelande" });
    write.focus();
    fireEvent.click(write);
    expect(selected("Chatt")).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Skriv en uppdatering")));
  });
});

describe("H29: Alina's face with the composer under her", () => {
  function withAlina() {
    alinaState.configured = true;
    agentState.value = { available: true, configured: true, messages: [] };
  }
  const textboxes = () => screen.getAllByLabelText("Skriv en uppdatering");

  it("moves the one composer under Alina while she is in front, with the draft kept, and back to Chatt", () => {
    withAlina();
    render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "Gör rubriken större" } });
    expect(within(face("avatar")).getByTestId("avatar").dataset.composerBelow).toBe("false");

    fireEvent.click(tab("Alina"));
    expect(face("avatar").contains(composer)).toBe(true);
    expect(face("chat").contains(composer)).toBe(false);
    expect(textboxes()).toHaveLength(1);
    expect(composer.value).toBe("Gör rubriken större");
    expect(within(face("avatar")).getByTestId("avatar").dataset.composerBelow).toBe("true");

    fireEvent.click(tab("Chatt"));
    expect(face("chat").contains(composer)).toBe(true);
    expect(composer.value).toBe("Gör rubriken större");
    // Her face stayed where it was in the tree; the one running scene follows
    // her to the top of Chatt (2026-12-09).
    expect(alinaState.stageMounts).toBe(1);
    expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("false");
    expect(within(face("chat")).getByTestId("avatar-top").dataset.host).toBe("true");
  });

  it("folds Alina away without losing the textbox, shows the latest reply instead, and unfolds", () => {
    withAlina();
    render(<Harness />);
    fireEvent.click(tab("Alina"));
    const composer = screen.getByLabelText("Skriv en uppdatering");
    const stage = within(face("avatar")).getByTestId("avatar").parentElement as HTMLElement;
    const fold = within(face("avatar")).getByRole("button", { name: "Fäll ihop Alina" });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(fold.getAttribute("aria-controls")).toBe(stage.id);

    fireEvent.click(fold);
    expect(stage.hidden).toBe(true);
    expect(face("avatar").contains(composer)).toBe(true);
    expect(within(face("avatar")).getByTestId("cube-latest-reply").textContent).toContain("Meddelande a1");
    const unfold = within(face("avatar")).getByRole("button", { name: "Fäll ut Alina" });
    expect(unfold.getAttribute("aria-expanded")).toBe("false");
    expect(alinaState.stageMounts).toBe(1);

    fireEvent.click(unfold);
    expect(stage.hidden).toBe(false);
    expect(within(face("avatar")).queryByTestId("cube-latest-reply")).toBeNull();
  });

  it("stays on Alina after a send from her face, and puts no button over the composer", () => {
    withAlina();
    const { rerender } = render(<Harness />);
    fireEvent.click(tab("Alina"));
    // Her own message is sent and written down; nothing has come back yet.
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user")] })} composerTurns={1} />);
    expect(selected("Alina")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");
    // One reply is one new thing, not two: what the customer wrote is not unread.
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user"), message("a2")] })} composerTurns={1} />);
    expect(selected("Alina")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar, 1 nya");
    expect(screen.queryByTestId("cube-new-reply")).toBeNull();
  });

  it("scrolls her face when the composer grows, and keeps the build status where the customer writes", () => {
    withAlina();
    const { rerender } = render(<Harness />);
    fireEvent.click(tab("Alina"));
    // The face itself clips (`overflow-hidden`): without its own scroll the send
    // and order buttons of a tall composer cannot be reached.
    const surface = within(face("avatar")).getByTestId("cube-alina-face");
    expect(surface.className).toContain("overflow-y-auto");
    expect(surface.contains(screen.getByLabelText("Skriv en uppdatering"))).toBe(true);
    expect(screen.queryByTestId("cube-composer-status")).toBeNull();

    rerender(<Harness statusText="Versionen misslyckades" />);
    const status = screen.getByTestId("cube-composer-status");
    expect(face("avatar").contains(status)).toBe(true);
    expect(status.textContent).toContain("Versionen misslyckades");
    // Shown once, where the composer is.
    expect(screen.getAllByTestId("cube-composer-status")).toHaveLength(1);
    fireEvent.click(within(status).getByRole("button", { name: "Visa bygglogg" }));
    expect(selected(/^Bygglogg/)).toBe(true);
  });

  it("leaves the composer on Chatt when Alina's scene is not served here", () => {
    agentState.value = { available: true, configured: true, messages: [] };
    render(<Harness />);
    fireEvent.click(tab("Alina"));
    const composer = screen.getByLabelText("Skriv en uppdatering");
    expect(face("chat").contains(composer)).toBe(true);
    expect(within(face("avatar")).queryByRole("button", { name: /Fäll/ })).toBeNull();
    expect(within(face("avatar")).getByTestId("avatar").dataset.composerBelow).toBe("false");
  });
});

describe("2026-12-09: Alina at the top of Chatt by default, folded down by the customer", () => {
  function withAlina() {
    alinaState.configured = true;
    agentState.value = { available: true, configured: true, messages: [] };
  }
  const chatButton = (name: string) => within(face("chat")).getByRole("button", { name });
  const top = () => within(face("chat")).queryByTestId("avatar-top");
  const savedChoice = () => JSON.parse(window.localStorage.getItem(CUBE_LAYOUT_STORAGE_KEY) ?? "{}").alina;

  it("shows her in the empty space above the latest reply without a click, as the cube's one running scene", () => {
    withAlina();
    render(<Harness />);
    expect(top()?.dataset).toMatchObject({ shown: "true", host: "true" });
    // Her own face holds no second scene that would say the same reply again.
    expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("false");
    const fold = chatButton("Fäll ned Alina");
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const scene = document.getElementById(fold.getAttribute("aria-controls")!)!;
    expect(scene.contains(top())).toBe(true);
    // Button, scene, then the latest reply and the composer as before.
    const card = within(face("chat")).getByTestId("cube-latest-reply");
    expect(fold.compareDocumentPosition(scene) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scene.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(face("chat").contains(screen.getByLabelText("Skriv en uppdatering"))).toBe(true);
    // A height cap and a shrinkable strip: the reply and composer are never pushed away.
    expect(scene.className).toContain("basis-[min(13rem,34%)]");
    expect(scene.className).toContain("shrink");
    expect(face("chat").contains(document.activeElement)).toBe(false);
  });

  it("folds down to today's Chatt with the same button in the same place, and keeps the choice in this browser", () => {
    withAlina();
    const { unmount } = render(<Harness />);
    const button = chatButton("Fäll ned Alina");
    button.focus();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.textContent).toBe("Visa Alina");
    expect(document.activeElement).toBe(button);
    expect(top()).toBeNull();
    expect(document.getElementById(button.getAttribute("aria-controls")!)!.hidden).toBe(true);
    expect(within(face("chat")).getByTestId("cube-latest-reply")).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(savedChoice()).toBe("folded");

    // The next visit: still folded, and the same place brings her back.
    unmount();
    render(<Harness />);
    expect(chatButton("Visa Alina").getAttribute("aria-expanded")).toBe("false");
    expect(top()).toBeNull();
    fireEvent.click(chatButton("Visa Alina"));
    expect(top()?.dataset.host).toBe("true");
  });

  it("keeps her folded when the layout is collected to the left", () => {
    withAlina();
    window.localStorage.setItem(CUBE_LAYOUT_STORAGE_KEY, JSON.stringify({
      ...defaultCubeLayout(),
      cube: { x: 600, y: 120, width: 400, height: 560 },
      alina: "folded",
    }));
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Samla till vänster" }));
    expect((document.querySelector("[data-cube-chrome]") as HTMLElement).style.left).toBe("24px");
    expect(chatButton("Visa Alina")).toBeTruthy();
    expect(savedChoice()).toBe("folded");
  });

  it("stays on Chatt after a send while she speaks there, and turns to Svar as before when silent or folded", () => {
    withAlina();
    const sent = makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user")] });
    const { rerender } = render(<Harness />);
    // Voice off (the default): the send turns to Svar as before.
    rerender(<Harness vm={sent} composerTurns={1} />);
    expect(selected(/^Svar/)).toBe(true);
    fireEvent.click(tab("Chatt"));
    fireEvent.click(chatButton("Slå på Alinas röst"));
    rerender(<Harness vm={sent} composerTurns={2} />);
    expect(selected("Chatt")).toBe(true);
    fireEvent.click(chatButton("Fäll ned Alina"));
    rerender(<Harness vm={sent} composerTurns={3} />);
    expect(selected(/^Svar/)).toBe(true);
  });

  describe("her voice needs the customer's own choice (coordinator 2026-12-09)", () => {
    const speech = () => [top()?.dataset.speech, within(face("avatar")).getByTestId("avatar").dataset.speech];

    it("is off by default: she is shown but says nothing, and the switch says so", () => {
      withAlina();
      render(<Harness />);
      expect(top()?.dataset).toMatchObject({ shown: "true", host: "true", voice: "false" });
      expect(speech()).toEqual(["off", "off"]);
      const voice = chatButton("Slå på Alinas röst");
      expect(voice.getAttribute("aria-pressed")).toBe("false");
    });

    it("speaks only where she is seen once switched on, and the choice is kept in this browser", () => {
      withAlina();
      const { unmount } = render(<Harness />);
      fireEvent.click(chatButton("Slå på Alinas röst"));
      expect(chatButton("Stäng av rösten").getAttribute("aria-pressed")).toBe("true");
      // Chatt speaks; her face, out of sight, starts nothing.
      expect(speech()).toEqual(["on", "finish"]);
      fireEvent.click(tab(/^Svar/));
      // The scene on Chatt finishes what she says but starts no new reply.
      expect(speech()).toEqual(["finish", "finish"]);
      fireEvent.click(tab("Alina"));
      expect(speech()).toEqual(["finish", "on"]);
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      expect(JSON.parse(window.localStorage.getItem(CUBE_LAYOUT_STORAGE_KEY) ?? "{}").alinaVoice).toBe(true);
      unmount();
      render(<Harness />);
      expect(chatButton("Stäng av rösten").getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(chatButton("Stäng av rösten"));
      expect(speech()).toEqual(["off", "off"]);
    });

    it("says nothing while the cube is hidden, as behind the phone's preview tab", () => {
      withAlina();
      window.localStorage.setItem(CUBE_LAYOUT_STORAGE_KEY, JSON.stringify({ ...defaultCubeLayout(), alinaVoice: true }));
      const { rerender } = render(<Harness visible={false} />);
      expect(speech()).toEqual(["off", "off"]);
      rerender(<Harness visible />);
      expect(speech()[0]).toBe("on");
    });

    it("says nothing while her scene is folded away on her own face, and speaks again when unfolded", () => {
      withAlina();
      window.localStorage.setItem(CUBE_LAYOUT_STORAGE_KEY, JSON.stringify({ ...defaultCubeLayout(), alinaVoice: true }));
      render(<Harness />);
      fireEvent.click(tab("Alina"));
      expect(speech()[1]).toBe("on");
      fireEvent.click(within(face("avatar")).getByRole("button", { name: "Fäll ihop Alina" }));
      // Still mounted behind `hidden`, so it must be silent.
      expect(speech()[1]).toBe("off");
      fireEvent.click(within(face("avatar")).getByRole("button", { name: "Fäll ut Alina" }));
      expect(speech()[1]).toBe("on");
    });

    it("tells each scene whether she is seen, with her voice off too (the build card's portrait follows it)", () => {
      withAlina();
      const seen = () => [top()?.dataset.seen, within(face("avatar")).getByTestId("avatar").dataset.seen];
      const { rerender } = render(<Harness />);
      expect(speech()).toEqual(["off", "off"]);
      expect(seen()).toEqual(["true", "false"]);
      fireEvent.click(tab(/^Svar/));
      expect(seen()).toEqual(["false", "false"]);
      fireEvent.click(tab("Alina"));
      expect(seen()).toEqual(["false", "true"]);
      fireEvent.click(within(face("avatar")).getByRole("button", { name: "Fäll ihop Alina" }));
      expect(seen()[1]).toBe("false");
      fireEvent.click(within(face("avatar")).getByRole("button", { name: "Fäll ut Alina" }));
      expect(seen()[1]).toBe("true");
      rerender(<Harness visible={false} />);
      expect(seen()).toEqual(["false", "false"]);
    });

    it("has no scene, no switch and so no speech while folded", () => {
      withAlina();
      window.localStorage.setItem(
        CUBE_LAYOUT_STORAGE_KEY,
        JSON.stringify({ ...defaultCubeLayout(), alina: "folded", alinaVoice: true }),
      );
      render(<Harness />);
      expect(top()).toBeNull();
      expect(within(face("chat")).queryByTestId("alina-voice-toggle")).toBeNull();
    });
  });

  it("keeps the one scene where she was last seen, Chatt or her face; other faces do not move it", () => {
    withAlina();
    render(<Harness />);
    const hosts = () => [top()?.dataset.host, within(face("avatar")).getByTestId("avatar").dataset.host];
    expect(hosts()).toEqual(["true", "false"]);
    fireEvent.click(tab("Alina"));
    expect(hosts()).toEqual(["false", "true"]);
    fireEvent.click(tab(/^Svar/));
    expect(hosts()).toEqual(["false", "true"]);
    fireEvent.click(tab("Chatt"));
    expect(hosts()).toEqual(["true", "false"]);
    fireEvent.click(tab(/^Svar/));
    expect(hosts()).toEqual(["true", "false"]);
  });

  it("lets her finish speaking before the scene moves between Chatt and her face (Bugbot #2080)", () => {
    withAlina();
    render(<Harness />);
    const avatar = () => within(face("avatar")).getByTestId("avatar");
    const hosts = () => [top()?.dataset.host, avatar().dataset.host];
    act(() => alinaState.onBusyChange!(true));
    fireEvent.click(tab("Alina"));
    // The scene on Chatt keeps speaking; her face waits and says so.
    expect(hosts()).toEqual(["true", "false"]);
    expect(avatar().dataset.busy).toBe("true");
    // Through Svar and back to her face: still where she speaks.
    fireEvent.click(tab(/^Svar/));
    fireEvent.click(tab("Alina"));
    expect(hosts()).toEqual(["true", "false"]);
    act(() => alinaState.onBusyChange!(false));
    expect(hosts()).toEqual(["false", "true"]);

    // Back to Chatt while she speaks on her face: the same wait the other way.
    act(() => alinaState.onBusyChange!(true));
    fireEvent.click(tab("Chatt"));
    expect(hosts()).toEqual(["false", "true"]);
    act(() => alinaState.onBusyChange!(false));
    expect(hosts()).toEqual(["true", "false"]);
  });

  it("moves the scene anyway when her speech never reports done", () => {
    vi.useFakeTimers();
    try {
      withAlina();
      render(<Harness />);
      act(() => alinaState.onBusyChange!(true));
      fireEvent.click(tab("Alina"));
      expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("false");
      act(() => vi.advanceTimersByTime(ALINA_FINISH_MAX_MS));
      expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives her own card the scene as cards, none to the chat card, and none while her card is folded", () => {
    withAlina();
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Fäll ut till kort" }));
    expect(within(face("chat")).queryByTestId("cube-chat-alina-toggle")).toBeNull();
    expect(top()).toBeNull();
    expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Fäll ned Alina till fältet" }));
    expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("false");
  });

  it("goes back to text on both faces when the scene cannot speak", () => {
    withAlina();
    render(<Harness />);
    act(() => alinaState.onUnavailable!());
    expect(within(face("chat")).queryByTestId("cube-chat-alina-toggle")).toBeNull();
    expect(top()).toBeNull();
    expect(within(face("avatar")).getByTestId("avatar").dataset.stopped).toBe("true");
  });

  it("leaves Chatt as it is for anyone without her scene", () => {
    agentState.value = { available: true, configured: true, messages: [] };
    const { rerender } = render(<Harness />);
    expect(within(face("chat")).queryByTestId("cube-chat-alina-toggle")).toBeNull();
    expect(top()).toBeNull();
    expect(within(face("chat")).getByTestId("cube-latest-reply")).toBeTruthy();
    expect(within(face("avatar")).getByTestId("avatar").dataset.host).toBe("false");
    // The send still turns to Svar.
    rerender(<Harness composerTurns={1} />);
    expect(selected(/^Svar/)).toBe(true);
  });
});

describe("H29: the admin's hidden full-log gesture on the Bygglogg tab", () => {
  afterEach(() => useAuthStore.setState({ user: null }));

  it("five quick presses switch the full log on and off for an admin, saved in this browser", () => {
    useAuthStore.setState({ user: { isAdmin: true } as never });
    render(<Harness />);
    const log = () => within(face("buildlog")).getByTestId("buildlog");
    // Admin sees what the customer sees until the gesture is done.
    expect(log().dataset.full).toBe("false");

    for (let press = 0; press < 4; press += 1) fireEvent.click(tab(/^Bygglogg/));
    expect(log().dataset.full).toBe("false");
    fireEvent.click(tab(/^Bygglogg/));
    expect(log().dataset.full).toBe("true");
    expect(window.localStorage.getItem(FULL_BUILD_LOG_STORAGE_KEY)).toBe("1");

    for (let press = 0; press < 5; press += 1) fireEvent.click(tab(/^Bygglogg/));
    expect(log().dataset.full).toBe("false");
    expect(window.localStorage.getItem(FULL_BUILD_LOG_STORAGE_KEY)).toBeNull();
  });

  it("does nothing for anyone who is not admin, not even with a saved choice", () => {
    useAuthStore.setState({ user: { isAdmin: false } as never });
    // Say an admin used this browser before.
    window.localStorage.setItem(FULL_BUILD_LOG_STORAGE_KEY, "1");
    render(<Harness />);
    expect(within(face("buildlog")).getByTestId("buildlog").dataset.full).toBe("false");
    for (let press = 0; press < 10; press += 1) fireEvent.click(tab(/^Bygglogg/));
    expect(within(face("buildlog")).getByTestId("buildlog").dataset.full).toBe("false");
    // The presses were not even counted: the saved choice is untouched.
    expect(window.localStorage.getItem(FULL_BUILD_LOG_STORAGE_KEY)).toBe("1");
  });

  it("needs the presses close together", () => {
    useAuthStore.setState({ user: { isAdmin: true } as never });
    const now = vi.spyOn(Date, "now");
    try {
      render(<Harness />);
      for (let press = 0; press < 5; press += 1) {
        now.mockReturnValue(1_000_000 + press * 900);
        fireEvent.click(tab(/^Bygglogg/));
      }
      expect(within(face("buildlog")).getByTestId("buildlog").dataset.full).toBe("false");
    } finally {
      now.mockRestore();
    }
  });
});

const face = (id: CubeFaceId) => document.querySelector(`[data-cube-face="${id}"]`) as HTMLElement;
const tab = (name: RegExp | string) => screen.getByRole("tab", { name });
const selected = (name: RegExp | string) => tab(name).getAttribute("aria-selected") === "true";

beforeEach(() => {
  window.localStorage.clear();
  resetFullBuildLogForTests();
  agentState.value = null;
  alinaState.configured = false;
  alinaState.stageMounts = 0;
  alinaState.onUnavailable = null;
  alinaState.onBusyChange = null;
  // Reduced motion: the cube lands on a face at once instead of turning over
  // several animation frames, so a face is interactive as soon as it is chosen.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("BuilderCubeSurface", () => {
  it("puts the chat panel's parts on six faces, shown through outlets", () => {
    agentState.value = { available: true, configured: true, messages: [] };
    render(<Harness vm={makeVm({ isAnyStreaming: true })} locked />);

    expect(screen.getAllByRole("tab").map((item) => item.textContent)).toEqual([
      "Chatt",
      "Svar",
      "Bygglogg",
      "Verktyg",
      "Alina",
      "Sajtkarta",
    ]);
    // A build is running, so the cube opens where it shows.
    expect(selected(/^Svar/)).toBe(true);

    // The shell's own instances, not copies: they have left the panel.
    expect(face("chat").contains(screen.getByLabelText("Skriv en uppdatering"))).toBe(true);
    expect(face("answers").contains(screen.getByTestId("timeline"))).toBe(true);
    expect(face("buildlog").contains(screen.getByTestId("f3-notices"))).toBe(true);
    expect(screen.getByTestId("panel").querySelector("textarea")).toBeNull();

    expect(within(face("buildlog")).getByTestId("buildlog").dataset).toMatchObject({
      messages: "2",
      streaming: "true",
    });
    expect(within(face("tools")).getByTestId("tools").dataset).toMatchObject({
      locked: "true",
      agent: "true",
      tier: "pro",
    });
    expect(within(face("avatar")).getByTestId("avatar").dataset.variant).toBe("stage");
    expect(within(face("sitemap")).getByTestId("sitemap").dataset).toMatchObject({
      chat: "chat_1",
      version: "v1",
      visible: "false",
    });

    // The site map reads its pages only while it is in front.
    fireEvent.click(tab("Sajtkarta"));
    expect(screen.getByTestId("sitemap").dataset.visible).toBe("true");
    fireEvent.click(tab("Chatt"));
    expect(screen.getByTestId("sitemap").dataset.visible).toBe("false");
  });

  it("turns to the answers when the user sends from the composer", () => {
    const { rerender } = render(<Harness />);
    expect(selected("Chatt")).toBe(true);

    const sent = makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user")] });
    rerender(<Harness vm={sent} composerTurns={1} />);
    expect(selected(/^Svar/)).toBe(true);
    // Nothing is unread: the answers are in front.
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");
  });

  it("turns back to the composer when the send was refused and the draft kept", () => {
    const { rerender } = render(<Harness />);
    rerender(<Harness composerTurns={1} />);
    expect(selected(/^Svar/)).toBe(true);

    // A stale base version: the server refused the turn before writing it down.
    rerender(<Harness composerTurns={1} composerTurnsKept={1} />);
    expect(selected("Chatt")).toBe(true);

    // A refusal that comes after the user went elsewhere moves nothing.
    fireEvent.click(tab("Verktyg"));
    rerender(<Harness composerTurns={2} composerTurnsKept={2} />);
    expect(selected("Verktyg")).toBe(true);
  });

  it("does not turn when Alina sends to the build engine itself", () => {
    const { rerender } = render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering");
    composer.focus();

    // An armed follow-up: the agent's next step reaches the build engine as a
    // user turn through the bridge, while the user is typing the next message.
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user")] })} />);
    expect(selected("Chatt")).toBe(true);
    expect(document.activeElement).toBe(composer);
    // The order itself has no bubble of its own; the build it starts is what is new.
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user"), { ...message("a2"), isStreaming: true }] })} />);
    expect(selected("Chatt")).toBe(true);
    expect(document.activeElement).toBe(composer);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar, 1 nya");
    // The card still shows the reply that was read: it is not the new thing.
    const card = screen.getByTestId("cube-latest-reply");
    expect(card.textContent).toContain("Meddelande a1");
    expect(card.textContent).not.toContain("nytt");
    expect(card.getAttribute("aria-label")).toBe("Läs hela svaret från Sajtmaskin");
  });

  it("counts answers that arrive behind another face and clears the count once they are shown", () => {
    const { rerender } = render(<Harness />);
    fireEvent.click(tab("Verktyg"));

    rerender(
      <Harness
        vm={makeVm({
          messages: [message("u1", "user"), message("a1"), message("u2", "user"), message("a2")],
        })}
      />,
    );
    expect(selected("Verktyg")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar, 1 nya");

    fireEvent.click(tab(/^Svar/));
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");
  });

  it("treats loaded history as history: no turn and nothing unread", () => {
    agentState.value = { available: true, messages: [] };
    const { rerender } = render(<Harness vm={makeVm({ messages: [] })} />);

    // The chat's own history arrives after the cube is mounted.
    rerender(<Harness vm={makeVm()} />);
    expect(selected("Chatt")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");

    // So does the agent's stored history, and its internal rows are never counted.
    agentState.value = {
      available: true,
      messages: [
        agentMessage("h1", { hydrated: true }),
        agentMessage("h2", { hydrated: true }),
        agentMessage("i1", { kind: "internal" }),
      ],
    };
    rerender(<Harness vm={makeVm()} />);
    expect(selected("Chatt")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar");

    // A live reply from the agent is a new answer.
    agentState.value = {
      available: true,
      messages: [agentMessage("h1", { hydrated: true }), agentMessage("r1")],
    };
    rerender(<Harness vm={makeVm()} />);
    expect(selected("Chatt")).toBe(true);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar, 1 nya");
  });

  it("leaves the composer in front when an answer arrives while the user writes", () => {
    const { rerender } = render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering");
    composer.focus();

    // The agent's comment after a build, or a reply that took its time.
    rerender(<Harness vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("a2")] })} />);
    expect(selected("Chatt")).toBe(true);
    expect(document.activeElement).toBe(composer);
    expect(tab(/^Svar/).getAttribute("aria-label")).toBe("Svar, 1 nya");
  });

  it("opens on the answers when a build is already running", () => {
    render(<Harness vm={makeVm({ isAnyStreaming: true })} />);
    expect(selected(/^Svar/)).toBe(true);
  });

  it("leads back to the composer from the answers", () => {
    render(<Harness />);
    fireEvent.click(tab(/^Svar/));
    fireEvent.click(screen.getByRole("button", { name: "Skriv ett nytt meddelande" }));
    expect(selected("Chatt")).toBe(true);
  });

  it("keeps a blocking status where the user writes and leads to the build log", () => {
    const { rerender } = render(<Harness />);
    expect(screen.queryByTestId("cube-composer-status")).toBeNull();
    expect(tab(/^Bygglogg/).getAttribute("aria-label")).toBe("Bygglogg");

    rerender(<Harness statusText="Versionen misslyckades" />);
    const status = screen.getByTestId("cube-composer-status");
    expect(face("chat").contains(status)).toBe(true);
    expect(status.textContent).toContain("Versionen misslyckades");
    expect(tab(/^Bygglogg/).getAttribute("aria-label")).toBe("Bygglogg, nytt");

    fireEvent.click(within(status).getByRole("button", { name: "Visa bygglogg" }));
    expect(selected(/^Bygglogg/)).toBe(true);
  });

  it("says that a build runs, and marks the build log while F3 waits for the user", () => {
    const { rerender } = render(<Harness vm={makeVm({ isAnyStreaming: true })} statusText="Bygger versionen" />);
    expect(screen.getByTestId("cube-composer-status").textContent).toContain("Bygger …");
    // H24: the build runs on when the customer leaves, and the status says so.
    expect(screen.getByTestId("build-continues-note").textContent).toBe("Du kan lämna sidan. Bygget blir klart ändå.");

    rerender(<Harness noticesPending />);
    expect(screen.queryByTestId("build-continues-note")).toBeNull();
    expect(screen.queryByTestId("cube-composer-status")).toBeNull();
    expect(tab(/^Bygglogg/).getAttribute("aria-label")).toBe("Bygglogg, nytt");
  });

  it("does not turn anything as cards, where composer and answers are both in view", () => {
    const { rerender } = render(<Harness statusText="Versionen misslyckades" />);
    fireEvent.click(screen.getByRole("button", { name: "Fäll ut till kort" }));
    expect(screen.queryByRole("button", { name: "Skriv ett nytt meddelande" })).toBeNull();

    const bar = screen.getByRole("toolbar", { name: "Kort" });
    const barButton = (id: CubeFaceId) =>
      bar.querySelector(`[aria-controls="${face(id).id}"]`) as HTMLButtonElement;

    rerender(
      <Harness
        statusText="Versionen misslyckades"
        vm={makeVm({ messages: [message("u1", "user"), message("a1"), message("u2", "user")] })}
      />,
    );
    // The answers card is open, so the new message is already seen.
    expect(barButton("answers").getAttribute("aria-label")).toBe("Svar");

    // A folded card collects what arrives while it is away …
    fireEvent.click(screen.getByRole("button", { name: "Fäll ned Svar till fältet" }));
    rerender(
      <Harness
        statusText="Versionen misslyckades"
        vm={makeVm({
          messages: [message("u1", "user"), message("a1"), message("u2", "user"), message("a2")],
        })}
      />,
    );
    expect(barButton("answers").getAttribute("aria-label")).toBe("Svar, 1 nya");

    // … and «Visa bygglogg» opens a folded build log on top.
    fireEvent.click(screen.getByRole("button", { name: "Fäll ned Bygglogg till fältet" }));
    expect(barButton("buildlog").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Visa bygglogg" }));
    expect(barButton("buildlog").getAttribute("aria-expanded")).toBe("true");
    const z = (id: CubeFaceId) => Number(face(id).style.zIndex);
    expect(Math.max(...(["chat", "answers", "tools", "avatar", "sitemap"] as const).map(z))).toBeLessThan(
      z("buildlog"),
    );
  });

  it("moves focus to the composer after a switch, or to the chosen tab when it cannot take it", () => {
    render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
    composer.setAttribute("data-openclaw-text-target", "builder.chat.primary");

    focusAfterLayoutSwitch(document.body);
    expect(document.activeElement).toBe(composer);

    // A send in progress disables the composer: the chosen tab takes focus instead.
    composer.blur();
    composer.disabled = true;
    focusAfterLayoutSwitch(document.body);
    expect(document.activeElement).toBe(tab("Chatt"));
  });

  it("hands back to the chat panel", () => {
    const onExit = vi.fn();
    render(<Harness onExit={onExit} />);
    fireEvent.click(screen.getByRole("button", { name: "Öppna chatten som sidopanel" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("returns a moved cube to the left while keeping the selected view", () => {
    localStorage.setItem("sajtmaskin:builder-cube:v1", JSON.stringify({
      mode: "cube",
      cube: { x: 600, y: 120, width: 400, height: 400 },
      cards: {},
      folded: [],
      order: [],
    }));
    render(<Harness />);
    fireEvent.click(tab("Verktyg"));
    fireEvent.click(screen.getByRole("button", { name: "Samla till vänster" }));
    expect(selected("Verktyg")).toBe(true);
    expect(document.activeElement).toBe(tab("Verktyg"));
    expect((document.querySelector("[data-cube-chrome]") as HTMLElement).style.left).toBe("24px");
  });

  it("collects the six views to the left without replacing the draft or timeline", () => {
    localStorage.setItem(CUBE_LAYOUT_STORAGE_KEY, JSON.stringify({
      ...defaultCubeLayout(),
      mode: "cards",
      cube: { x: 600, y: 150, width: 450, height: 500 },
      cards: { chat: { x: 500, y: 200, width: 320, height: 350 } },
      folded: ["chat", "sitemap"],
    }));
    render(<Harness />);
    const composer = screen.getByLabelText("Skriv en uppdatering") as HTMLTextAreaElement;
    const timeline = screen.getByTestId("timeline");
    fireEvent.change(composer, { target: { value: "Mitt pågående utkast" } });

    const collect = screen.getByRole("button", { name: "Samla till vänster" });
    collect.focus();
    fireEvent.click(collect);

    expect(document.querySelector('[data-cube-mode="cube"]')).toBeTruthy();
    expect((document.querySelector("[data-cube-chrome]") as HTMLElement).style.left).toBe("24px");
    expect(screen.getAllByRole("tab")).toHaveLength(6);
    expect(document.activeElement).toBe(tab("Chatt"));
    expect(screen.getByLabelText("Skriv en uppdatering")).toBe(composer);
    expect(composer.value).toBe("Mitt pågående utkast");
    fireEvent.click(tab("Svar"));
    expect(face("answers").contains(timeline)).toBe(true);
    fireEvent.click(tab("Sajtkarta"));
    expect(screen.getByTestId("sitemap").dataset.visible).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Fäll ut till kort" }));
    const bar = screen.getByRole("toolbar", { name: "Kort" });
    const chatButton = bar.querySelector(`[aria-controls="${face("chat").id}"]`);
    expect(chatButton?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Skriv en uppdatering")).toBe(composer);
  });
});
