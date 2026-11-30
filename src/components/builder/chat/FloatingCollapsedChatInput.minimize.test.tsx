import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/builder/types";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import type { SajtagentContextValue } from "./sajtagent/SajtagentProvider";

const sajtagent = vi.hoisted(() => ({ value: null as SajtagentContextValue | null }));
vi.mock("./sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => sajtagent.value,
}));

import { FloatingCollapsedChatInput } from "./FloatingCollapsedChatInput";

const originalMatchMedia = window.matchMedia;

const messages: ChatMessage[] = [
  { id: "u1", role: "user", content: "Bygg en sajt" },
  { id: "a1", role: "assistant", content: "Klart." },
];

function Draft() {
  const [value, setValue] = useState("");
  return <textarea aria-label="Utkast" value={value} onChange={(e) => setValue(e.target.value)} />;
}

function renderFloat(floatEnabled = true, onToggleCollapse = vi.fn(), onOpenCube = vi.fn()) {
  return render(
    <FloatingCollapsedChatInput
      floatEnabled={floatEnabled}
      chatId="chat_1"
      isCollapsed
      onToggleCollapse={onToggleCollapse}
      onOpenCube={onOpenCube}
      builderMessages={messages}
      isStreaming={false}
    >
      <Draft />
    </FloatingCollapsedChatInput>,
  );
}

describe("FloatingCollapsedChatInput — växla mellan komposer och chatt", () => {
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("min-width: 1024px"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
  });

  it("är smalare än förut (28rem i stället för 42rem)", () => {
    renderFloat();
    const card = screen.getByTestId("floating-collapsed-chat-input");
    // jsdom tolkar inte min() i style.width; klassen bär samma gräns.
    expect(card.className).toContain("max-w-md");
    expect(card.className).not.toContain("max-w-2xl");
  });

  it("behåller utkastet synligt och erbjuder sidopanel eller kub direkt", () => {
    const onToggle = vi.fn();
    const onOpenCube = vi.fn();
    renderFloat(true, onToggle, onOpenCube);
    const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Utkast" });
    fireEvent.change(draft, { target: { value: "Byt rubriken" } });
    fireEvent.click(screen.getByRole("button", { name: "Visa chatten (2 meddelanden)" }));
    fireEvent.click(screen.getByRole("button", { name: "Öppna byggkuben" }));
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onOpenCube).toHaveBeenCalledOnce();
    expect(draft.value).toBe("Byt rubriken");
    expect(screen.queryByRole("button", { name: "Fäll ihop inmatningen" })).toBeNull();
  });

  it("erbjuder ingen ihopfällning när kortet inte flyter", () => {
    renderFloat(false);
    expect(screen.queryByRole("button", { name: "Fäll ihop inmatningen" })).toBeNull();
  });
});

function agentWith(messages: OpenClawMessage[]): SajtagentContextValue {
  return {
    available: true,
    messages,
    isStreaming: false,
    send: vi.fn(),
    stop: vi.fn(),
    clearConversation: vi.fn(),
    armedMandate: null,
    campaignScript: null,
  };
}

const builder = (id: string, role: "user" | "assistant", content = "x"): ChatMessage => ({
  id,
  role,
  content,
});
const agentRow = (id: string, role: "user" | "assistant"): OpenClawMessage => ({
  id,
  role,
  content: "fråga eller svar",
  timestamp: 1,
  kind: "chat",
});

function renderInput(chatId: string, builderMessages: ChatMessage[]) {
  return (
    <FloatingCollapsedChatInput
      floatEnabled={false}
      chatId={chatId}
      isCollapsed
      onToggleCollapse={vi.fn()}
      builderMessages={builderMessages}
      isStreaming={false}
    >
      <div />
    </FloatingCollapsedChatInput>
  );
}

describe("FloatingCollapsedChatInput — räknaren", () => {
  afterEach(() => {
    sajtagent.value = null;
  });

  it("visar ingen räknare innan något har skickats", () => {
    render(renderInput("chat_1", []));
    expect(screen.queryByTestId("chat-output-collapse-bar")).toBeNull();
  });

  it("räknar Sajtagentens rader tillsammans med byggmotorns", () => {
    sajtagent.value = agentWith([agentRow("q1", "user"), agentRow("r1", "assistant")]);
    render(renderInput("chat_1", [builder("u1", "user"), builder("a1", "assistant")]));
    expect(screen.getByRole("button", { name: "Visa chatten (4 meddelanden)" })).toBeTruthy();
  });

  it("följer med vid projektbyte och tar inte med förra chattens rader", () => {
    sajtagent.value = agentWith([agentRow("q1", "user"), agentRow("r1", "assistant")]);
    const { rerender } = render(
      renderInput("chat_1", [builder("u1", "user"), builder("a1", "assistant")]),
    );
    expect(screen.getByText("4 meddelanden")).toBeTruthy();

    // Byte: providern tömmer agentens rader för den nya chatten.
    sajtagent.value = agentWith([]);
    rerender(renderInput("chat_2", [builder("u9", "user")]));
    expect(screen.getByText("1 meddelande")).toBeTruthy();
  });
});
