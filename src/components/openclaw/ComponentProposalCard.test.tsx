import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerBuilderBridge, resetBuilderBridgeForTests, type BuilderBridge } from "@/lib/openclaw/builder-bridge";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { ComponentProposalCard, resetComponentProposalCardsForTests } from "./ComponentProposalCard";

vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({ useSajtagent: () => null }));

const action = {
  type: "propose_components", need: "Tydligare priser", section: "Priser", route: "/",
  candidates: undefined, queries: undefined,
} as const;
const target = { chatId: "chat_1", versionId: "version_1" };

function stubProposalFetch() {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    ok: true,
    proposal: {
      proposalId: "agent_1", versionId: "version_1", filesRevision: null, need: action.need,
      section: "Priser", route: "/",
      items: [{ id: "@shadcnblocks/pricing4", title: "Tre priskort", installMode: "reference", preview: { kind: "none" } }],
    },
    base: null,
  })));
}

/** En brygga vars bygge pågår tills testet släpper det. */
function deferredBridge(onSend: (options: MessageOptions | undefined) => void = () => {}) {
  let finish: (outcome: SendMessageOutcome) => void = () => {};
  const sendMessage = vi.fn((_text: string, options?: MessageOptions) => {
    onSend(options);
    return new Promise<SendMessageOutcome>((resolve) => { finish = resolve; });
  });
  const bridge: BuilderBridge = {
    getChatId: () => "chat_1", getActiveVersionId: () => "version_1", canSend: () => true,
    sendMessage, cancelGeneration: vi.fn(),
  };
  registerBuilderBridge(bridge);
  return { sendMessage, finish: (outcome: SendMessageOutcome) => act(() => finish(outcome)) };
}

async function openSurface() {
  render(<ComponentProposalCard action={action} messageId="agent_1" target={target} />);
  return screen.findByRole("dialog");
}

beforeEach(() => {
  resetComponentProposalCardsForTests();
  resetBuilderBridgeForTests();
  useOpenClawStore.setState({
    isStreaming: false,
    messages: [
      { id: "kund_1", role: "user", content: "Jag vill visa mina priser tydligare.", timestamp: 1 },
      { id: "agent_1", role: "assistant", content: "Här är tre prisblock.", timestamp: 2 },
    ],
  });
  stubProposalFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetBuilderBridgeForTests();
  useOpenClawStore.setState({ messages: [] });
});

describe("ComponentProposalCard — Välj block under bygget", () => {
  it("släpper ytan när buildern tagit emot valet, inte när bygget är klart", async () => {
    const { sendMessage, finish } = deferredBridge((options) => options?.onTurnAccepted?.());
    const dialog = await openSurface();

    fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("Blockvalet skickades till byggmotorn.");
    expect(sendMessage).toHaveBeenCalledTimes(1);

    // Bygget blir klart minuter senare utan att kortet ändras.
    await finish({ status: "started", via: "stream" });
    expect(screen.getByRole("status").textContent).toBe("Blockvalet skickades till byggmotorn.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("säger vad som hände när bygget avbryts efter att det startat, utan att öppna valet igen", async () => {
    const { finish } = deferredBridge((options) => options?.onTurnAccepted?.());
    const dialog = await openSurface();
    fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await finish({ status: "failed", message: "tidsgräns" });

    expect(screen.getByRole("alert").textContent).toBe("Bygget misslyckades: tidsgräns");
    expect(screen.queryByRole("button", { name: /Visa förslag/ })).toBeNull();
  });

  it("ett nekat val släpper ytan med beskedet och går att göra om", async () => {
    const { sendMessage, finish } = deferredBridge();
    const dialog = await openSurface();
    fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Skickar…" })).toBeTruthy());

    await finish({ status: "rejected", reason: "insufficient_credits", turnRecorded: false });

    expect(within(dialog).getByRole("alert").textContent).toBe("Buildern tog inte emot bygget (insufficient_credits).");
    const retry = within(dialog).getByRole("button", { name: "Lägg in det här" }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
  });

  it("går att stänga medan valet skickas, och ett nej syns sedan på kortet", async () => {
    const { sendMessage, finish } = deferredBridge();
    const dialog = await openSurface();
    fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("status").textContent).toBe("Skickar blockvalet till byggmotorn…");

    await finish({ status: "rejected", reason: "insufficient_credits", turnRecorded: false });
    expect(screen.getByRole("alert").textContent).toBe("Buildern tog inte emot bygget (insufficient_credits).");
    expect((screen.getByRole("button", { name: "Visa förslaget" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("ett dubbelklick skickar ett enda uppdrag", async () => {
    const { sendMessage } = deferredBridge();
    const dialog = await openSurface();
    const button = within(dialog).getByRole("button", { name: "Lägg in det här" });

    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
