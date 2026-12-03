import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpenClawChatPanel } from "./OpenClawChatPanel";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";

const chatMock = vi.hoisted(() => ({
  messages: [] as Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
  }>,
  isStreaming: false,
  send: vi.fn(),
  stop: vi.fn(),
  clearConversation: vi.fn(),
}));

vi.mock("./useOpenClawChat", () => ({
  useOpenClawChat: () => ({
    messages: chatMock.messages,
    isStreaming: chatMock.isStreaming,
    send: chatMock.send,
    stop: chatMock.stop,
    clearConversation: chatMock.clearConversation,
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ debugEnabled: false, editEnabled: false }),
    })),
  );
  chatMock.messages = [
    {
      id: "user-1",
      role: "user",
      content: "Hej från takeover-test",
      timestamp: 1,
    },
    {
      id: "assistant-1",
      role: "assistant",
      content: "Textsvaret syns utan avatar",
      timestamp: 2,
    },
  ];
  chatMock.isStreaming = false;
  chatMock.send = vi.fn();
  act(() => {
    useOpenClawStore.setState({
      isOpen: true,
      avatarMode: true,
      panelPresentation: "takeover",
      editEnabled: false,
      powersOn: false,
      grantedPowers: [],
      messages: [],
    });
  });
});

describe("OpenClawChatPanel takeover degradation", () => {
  it("stays a plain text chat when avatar mode is on but no talserver answered", () => {
    const { container } = render(<OpenClawChatPanel onClose={vi.fn()} />);

    expect(screen.getByPlaceholderText("Fråga Sajtagenten...")).toBeTruthy();
    expect(screen.getByText("Hej från takeover-test")).toBeTruthy();
    expect(screen.getByText("Textsvaret syns utan avatar")).toBeTruthy();
    expect(screen.getByText("Textläge")).toBeTruthy();
    expect(screen.queryByTitle("Alina i studion")).toBeNull();
    expect(container.querySelector("video, iframe")).toBeNull();
    expect(screen.queryByRole("button", { name: "Aktivera avatar" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stäng av avatar" })).toBeNull();
    expect(screen.getByRole("button", { name: "Tillbaka till bubbla" })).toBeTruthy();
  });

  it("asks for Alina's spoken summary only while her stage is on", () => {
    const { rerender } = render(<OpenClawChatPanel onClose={vi.fn()} />);
    const send = (text: string) => {
      fireEvent.change(screen.getByPlaceholderText("Fråga Sajtagenten..."), { target: { value: text } });
      fireEvent.keyDown(screen.getByPlaceholderText("Fråga Sajtagenten..."), { key: "Enter" });
    };
    send("Utan talserver");
    expect(chatMock.send).toHaveBeenLastCalledWith("Utan talserver", undefined);

    rerender(<OpenClawChatPanel onClose={vi.fn()} localAlina />);
    send("Med Alina");
    expect(chatMock.send).toHaveBeenLastCalledWith("Med Alina", { alinaVoice: true });

    act(() => {
      useOpenClawStore.setState({ avatarMode: false });
    });
    send("Alina av");
    expect(chatMock.send).toHaveBeenLastCalledWith("Alina av", undefined);
  });

  it("returns to bubble from the visible button and from Escape", () => {
    render(<OpenClawChatPanel onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Tillbaka till bubbla" }));
    expect(useOpenClawStore.getState().panelPresentation).toBe("bubble");

    act(() => {
      useOpenClawStore.setState({ panelPresentation: "takeover" });
    });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(useOpenClawStore.getState().panelPresentation).toBe("bubble");
  });

  it("stays in takeover when Escape is already defaultPrevented", () => {
    render(<OpenClawChatPanel onClose={vi.fn()} />);

    const event = createEvent.keyDown(window, { key: "Escape" });
    event.preventDefault();
    fireEvent(window, event);

    expect(useOpenClawStore.getState().panelPresentation).toBe("takeover");
  });

  it("stays in takeover when Escape targets a sibling dialog", () => {
    render(
      <>
        <OpenClawChatPanel onClose={vi.fn()} />
        <div role="dialog" aria-label="Mini-wizard">
          <button type="button">Stäng wizard</button>
        </div>
      </>,
    );

    fireEvent.keyDown(screen.getByRole("dialog", { name: "Mini-wizard" }), {
      key: "Escape",
    });

    expect(useOpenClawStore.getState().panelPresentation).toBe("takeover");
  });

  it("sets aria-modal only while takeover is active", () => {
    render(<OpenClawChatPanel onClose={vi.fn()} />);

    expect(screen.getByRole("dialog").getAttribute("aria-modal")).toBe("true");

    act(() => {
      useOpenClawStore.setState({ panelPresentation: "bubble" });
    });

    expect(screen.getByRole("dialog").getAttribute("aria-modal")).toBeNull();
  });

  it("renders takeover as a text chat when avatar mode is off", () => {
    act(() => {
      useOpenClawStore.setState({ avatarMode: false });
    });
    const { container } = render(<OpenClawChatPanel onClose={vi.fn()} />);

    expect(screen.getByPlaceholderText("Fråga Sajtagenten...")).toBeTruthy();
    expect(screen.getByText("Hej från takeover-test")).toBeTruthy();
    expect(screen.getByText("Textläge")).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
  });

  it("does not apply a drag transform while takeover is active", () => {
    const { container } = render(<OpenClawChatPanel onClose={vi.fn()} />);
    const panel = container.firstElementChild as HTMLElement;
    const header = screen.getByRole("dialog").firstElementChild;

    expect(panel.style.transform).toBe("translate3d(0px, 0px, 0)");
    expect(header).toBeTruthy();

    fireEvent.pointerDown(header as HTMLElement, {
      button: 0,
      pointerId: 1,
      pointerType: "mouse",
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(header as HTMLElement, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 180,
      clientY: 160,
    });

    expect(panel.style.transform).toBe("translate3d(0px, 0px, 0)");
  });

  it("places Alina's stage above the transcript, not beside it", () => {
    const { container } = render(<OpenClawChatPanel onClose={vi.fn()} localAlina />);

    const stage = screen.getByTitle("Alina i studion");
    expect(stage.getAttribute("src")).toBe("/video/alina/presenter-v2/SCEN/index.html?embed=1");
    const transcript = screen.getByText("Textsvaret syns utan avatar");
    expect(stage.compareDocumentPosition(transcript) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector("video")).toBeNull();
    expect(screen.getByRole("button", { name: "Stäng av avatar" })).toBeTruthy();
  });
});
