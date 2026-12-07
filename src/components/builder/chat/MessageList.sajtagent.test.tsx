import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/lib/auth/auth-store";
import { resetFullBuildLogForTests, setFullBuildLogForTests } from "@/lib/builder/full-build-log";
import type { ChatMessage } from "@/lib/builder/types";
import type { OpenClawMessage } from "@/lib/openclaw/openclaw-store";
import { MessageList } from "./MessageList";

vi.mock("streamdown", () => ({
  Streamdown: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@streamdown/code", () => ({
  code: () => null,
}));

const sajtagentContext = vi.hoisted(() => ({ value: null as import("./sajtagent/SajtagentProvider").SajtagentContextValue | null }));
vi.mock("./sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => sajtagentContext.value,
}));

function builder(id: string, role: "user" | "assistant", content: string): ChatMessage {
  return { id, role, content };
}

function agent(
  id: string,
  role: "user" | "assistant",
  content: string,
  extra: Partial<OpenClawMessage> = {},
): OpenClawMessage {
  return { id, role, content, timestamp: Date.now(), kind: "chat", ...extra };
}

afterEach(() => {
  sajtagentContext.value = null;
});

describe("MessageList — Alina i samma tidslinje", () => {
  it("renderar agentens rader efter sitt ankare, med etikett", () => {
    render(
      <MessageList
        chatId="chat_1"
        messages={[
          builder("u1", "user", "Bygg en sajt"),
          builder("a1", "assistant", "Klart."),
        ]}
        agentMessages={[
          agent("q1", "user", "Vad tycker du om startsidan?", { anchorBuilderMessageId: "a1" }),
          agent("r1", "assistant", "Startsidan är tydlig.", { anchorBuilderMessageId: "a1" }),
        ]}
      />,
    );

    const rows = screen.getAllByTestId("sajtagent-row");
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute("data-agent-role")).toBe("user");
    expect(screen.getByText("Till Alina")).toBeTruthy();
    expect(screen.getByText("Alina")).toBeTruthy();
    expect(screen.getByText("Startsidan är tydlig.")).toBeTruthy();

    // Ordning i DOM: builder u1, builder a1, agent q1, agent r1.
    const texts = Array.from(
      document.querySelectorAll("[data-role]"),
    ).map((el) => el.getAttribute("data-role"));
    expect(texts).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("visar interna väckningar som statusrad, aldrig som användarbubbla", () => {
    render(
      <MessageList
        chatId="chat_1"
        messages={[builder("a1", "assistant", "Klart.")]}
        agentMessages={[
          agent("w1", "user", "[Byggresultat] Builderturen är klar.", {
            kind: "internal",
            anchorBuilderMessageId: "a1",
          }),
          agent("w2", "assistant", "Hero-sektionen blev tydligare.", {
            anchorBuilderMessageId: "a1",
          }),
        ]}
      />,
    );

    expect(screen.getByTestId("sajtagent-status-row").textContent).toContain(
      "Alina tittar på den nya versionen",
    );
    expect(screen.queryByText(/\[Byggresultat\]/)).toBeNull();
    expect(screen.getAllByTestId("sajtagent-row")).toHaveLength(1);
  });

  // Hälsningen blinkade till i chattar där agenten redan pratat, innan den
  // sparade historiken hunnit läsas in.
  it.each([
    [false, false],
    [true, true],
    [undefined, true],
  ])("visar hälsningen först när historiken är inläst (historyReady: %s)", (historyReady, shown) => {
    sajtagentContext.value = {
      available: true, messages: [], isStreaming: false, send: vi.fn(), stop: vi.fn(),
      clearConversation: vi.fn(), armedMandate: null, campaignScript: null,
      ...(historyReady === undefined ? {} : { historyReady }),
    };
    render(<MessageList chatId="chat_1" messages={[builder("a1", "assistant", "Klart.")]} />);
    expect(Boolean(screen.queryByTestId("sajtagent-intro"))).toBe(shown);
  });

  // Prompten agenten skrev till byggmotorn visades som en blå användarbubbla,
  // som om kunden skrivit den direkt efter sin egen fråga.
  it("visar Alinas byggorder som en hopfälld systemrad, inte som kundens bubbla", () => {
    const list = (
      <MessageList
        chatId="chat_1"
        messages={[
          builder("a1", "assistant", "Klart."),
          {
            id: "u2", role: "user", content: "Lägg till en inbäddad karta under kontaktuppgifterna.",
            uiParts: [{ type: "sajtagent-build-order", originalCustomerPrompt: "Kan du lägga till en karta?",
              agentCustomerTurnId: "q1", agentActionId: "r1" }],
          },
          builder("a2", "assistant", "Kartan är tillagd."),
        ]}
        agentMessages={[
          agent("q1", "user", "Kan du lägga till en karta?", { anchorBuilderMessageId: "a1" }),
          agent("r1", "assistant", "Jag lägger in en karta.", { anchorBuilderMessageId: "a1" }),
        ]}
      />
    );
    const view = render(list);
    expect(screen.getByText("Alinas byggorder")).toBeTruthy();
    // Ordern ligger inte som en bubbla i flödet, och sedan H29 är ordertexten
    // en körorder: kunden ser bara raden.
    expect(screen.queryByText("Lägg till en inbäddad karta under kontaktuppgifterna.")).toBeNull();
    expect(screen.queryByRole("button", { name: /Visa underlaget/ })).toBeNull();
    // Kundens enda användarbubbla är frågan till agenten.
    const roles = Array.from(document.querySelectorAll("[data-role]")).map((el) => el.getAttribute("data-role"));
    expect(roles).toEqual(["assistant", "user", "assistant", "system", "assistant"]);
    view.unmount();

    // Adminens fulla logg har ordertexten ett klick bort.
    useAuthStore.setState({ user: { isAdmin: true } as never });
    setFullBuildLogForTests(true);
    try {
      render(list);
      fireEvent.click(screen.getByRole("button", { name: /Visa underlaget/ }));
      expect(screen.getByText("Lägg till en inbäddad karta under kontaktuppgifterna.")).toBeTruthy();
    } finally {
      useAuthStore.setState({ user: null });
      resetFullBuildLogForTests();
    }
  });

  // Raden skrivs för modellen och visade interna versions-id:n för kunden.
  it("visar byggresultatet utan interna versions-id:n", () => {
    render(
      <MessageList
        chatId="chat_1"
        messages={[builder("a1", "assistant", "Klart.")]}
        agentMessages={[
          agent("build-outcome:ver_9f2c", "assistant",
            "Byggresultat för version ver_9f2c. Versionen är klar och godkänd. Bygget utgick från ver_1a7b.",
            { anchorBuilderMessageId: "a1" }),
        ]}
      />,
    );
    expect(screen.getByTestId("sajtagent-build-outcome").textContent).toBe("Versionen är klar och godkänd.");
    expect(screen.queryByText(/ver_9f2c|ver_1a7b/)).toBeNull();
    expect(screen.queryByTestId("sajtagent-row")).toBeNull();
  });

  it("renderar en chatt som bara har agentrader", () => {
    render(
      <MessageList
        chatId="chat_1"
        messages={[]}
        agentMessages={[agent("q1", "user", "Hej!", { anchorBuilderMessageId: null })]}
      />,
    );
    expect(screen.queryByText("Inga meddelanden ännu")).toBeNull();
    expect(screen.getByText("Hej!")).toBeTruthy();
  });
});
