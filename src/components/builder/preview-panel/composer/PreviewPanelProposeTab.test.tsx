import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import {
  registerBuilderBridge,
  resetBuilderBridgeForTests,
  type BuilderBridge,
} from "@/lib/openclaw/builder-bridge";
import { componentProposalIdSchema, registryReferenceCustomerOrder } from "@/lib/openclaw/component-proposal";
import type { MessageOptions, SendMessageOutcome } from "@/lib/hooks/chat/types";
import { PreviewPanelProposeTab, SECTION_NEEDS } from "./PreviewPanelProposeTab";

const agent = vi.hoisted(() => ({ current: null as null | { available: boolean; send: ReturnType<typeof vi.fn> } }));

vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => agent.current,
}));

const referenceId = "@shadcnblocks/pricing4";
const referenceItem = {
  id: referenceId, title: "Tre priskort", installMode: "reference", preview: { kind: "none" },
} as const;

function makeBridge(): BuilderBridge {
  return {
    getChatId: () => "chat_1",
    getActiveVersionId: () => "version_1",
    canSend: () => true,
    sendMessage: vi.fn(async () => ({ status: "started", via: "stream" }) as const),
    cancelGeneration: vi.fn(),
  };
}

function stubProposalFetch(section = "Priser") {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { proposalId: string; action: { need: string } };
    return Response.json({
      ok: true,
      proposal: {
        proposalId: body.proposalId, versionId: "version_1", filesRevision: null,
        need: body.action.need, section, route: "/", items: [referenceItem],
      },
      base: null,
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function setBuilderContext(withVersion = true) {
  window.__SITEMASKIN_CONTEXT = {
    page: "builder", chatId: "chat_1", ...(withVersion ? { activeVersionId: "version_1" } : {}),
  } as typeof window.__SITEMASKIN_CONTEXT;
}

beforeEach(() => {
  resetBuilderBridgeForTests();
  agent.current = null;
  setBuilderContext();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetBuilderBridgeForTests();
  delete window.__SITEMASKIN_CONTEXT;
});

describe("PreviewPanelProposeTab", () => {
  it("sektionschip → ett POST med förväntad kropp och förslagsytan öppnas", async () => {
    const fetchMock = stubProposalFetch();
    render(<PreviewPanelProposeTab currentRoute="/priser" />);

    fireEvent.click(screen.getByRole("button", { name: "Priser" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Tre priskort")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/chat_1\/component-proposals$/);
    const body = JSON.parse(String(init?.body));
    expect(componentProposalIdSchema.safeParse(body.proposalId).success).toBe(true);
    expect(body).toEqual({
      proposalId: body.proposalId,
      versionId: "version_1",
      customerRequest: SECTION_NEEDS.Priser,
      action: { type: "propose_components", need: SECTION_NEEDS.Priser, section: "Priser", route: "/priser" },
    });
  });

  it("avstå skickar inget till buildern", async () => {
    stubProposalFetch();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    render(<PreviewPanelProposeTab />);

    fireEvent.click(screen.getByRole("button", { name: "Priser" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Avstå" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("ett valt referensblock blir en order med registryReference och serverns exakta text", async () => {
    stubProposalFetch();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    render(<PreviewPanelProposeTab />);

    fireEvent.click(screen.getByRole("button", { name: "Priser" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));

    const registryReference = { itemId: referenceId, title: "Tre priskort", section: "Priser", route: "/" } as const;
    const text = registryReferenceCustomerOrder(registryReference);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(
      text,
      expect.objectContaining({
        buildOrder: expect.objectContaining({ originalCustomerPrompt: text, registryReference }),
      }),
    );
    expect((await screen.findByRole("status")).textContent).toBe("Blockvalet skickades till byggmotorn.");
  });

  describe("Välj block under bygget", () => {
    /** En brygga vars bygge pågår tills testet släpper det. */
    function deferredBridge(acceptTurn: boolean) {
      let finish: (outcome: SendMessageOutcome) => void = () => {};
      const bridge = makeBridge();
      const sendMessage = vi.fn((_text: string, options?: MessageOptions) => {
        if (acceptTurn) options?.onTurnAccepted?.();
        return new Promise<SendMessageOutcome>((resolve) => { finish = resolve; });
      });
      registerBuilderBridge({ ...bridge, sendMessage });
      return { sendMessage, finish: (outcome: SendMessageOutcome) => act(() => finish(outcome)) };
    }

    async function openSurface() {
      stubProposalFetch();
      render(<PreviewPanelProposeTab />);
      fireEvent.click(screen.getByRole("button", { name: "Priser" }));
      return screen.findByRole("dialog");
    }

    it("släpper ytan när buildern tagit emot valet, inte när bygget är klart", async () => {
      const { finish } = deferredBridge(true);
      const dialog = await openSurface();
      fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));

      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByRole("status").textContent).toBe("Blockvalet skickades till byggmotorn.");
      expect((screen.getByRole("button", { name: "Priser" }) as HTMLButtonElement).disabled).toBe(false);

      await finish({ status: "failed", message: "tidsgräns" });
      expect(screen.getByRole("status").textContent).toBe("Bygget misslyckades: tidsgräns");
    });

    it("ett nekat val går att göra om och säger vad som hände, även om ytan stängdes under utskicket", async () => {
      const { sendMessage, finish } = deferredBridge(false);
      const dialog = await openSurface();
      fireEvent.click(within(dialog).getByRole("button", { name: "Lägg in det här" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));

      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByRole("status").textContent).toBe("Skickar blockvalet till byggmotorn…");

      await finish({ status: "rejected", reason: "insufficient_credits", turnRecorded: false });
      const reopened = await screen.findByRole("dialog");
      expect(within(reopened).getByRole("alert").textContent).toBe("Buildern tog inte emot bygget (insufficient_credits).");
      expect((within(reopened).getByRole("button", { name: "Lägg in det här" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("ett dubbelklick skickar ett enda uppdrag", async () => {
      const { sendMessage } = deferredBridge(false);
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

  it("fritext med Alina tillgänglig går till agenten utan POST", async () => {
    const fetchMock = stubProposalFetch();
    agent.current = { available: true, send: vi.fn(async () => undefined) };
    render(<PreviewPanelProposeTab />);

    fireEvent.change(screen.getByLabelText("Beskriv vad du behöver"), { target: { value: "En tidslinje över vår historia" } });
    fireEvent.click(screen.getByRole("button", { name: "Fråga Alina" }));

    expect(agent.current.send).toHaveBeenCalledWith("En tidslinje över vår historia");
    expect((await screen.findByRole("status")).textContent).toMatch(/svarar i chatten/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fritext utan Alina går direkt till servern som Annat", async () => {
    const fetchMock = stubProposalFetch("Annat");
    render(<PreviewPanelProposeTab />);

    fireEvent.change(screen.getByLabelText("Beskriv vad du behöver"), { target: { value: "En tidslinje" } });
    fireEvent.click(screen.getByRole("button", { name: "Föreslå" }));

    await screen.findByRole("dialog");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.action).toMatchObject({ section: "Annat", need: "En tidslinje", route: "/" });
    expect(body.customerRequest).toBe("En tidslinje");
  });

  it("andra förslag utan Alina söker om i samma sektion med kundens beskrivning", async () => {
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const fetchMock = stubProposalFetch();
    render(<PreviewPanelProposeTab />);

    fireEvent.click(screen.getByRole("button", { name: "Priser" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Inte rätt?"), { target: { value: "Tre nivåer i en tabell" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Visa andra förslag" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const second = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(second.action).toMatchObject({ section: "Priser", need: "Tre nivåer i en tabell" });
    expect(second.proposalId).not.toBe(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).proposalId);
    await screen.findByRole("dialog");
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("andra förslag med Alina blir en fråga till henne och stänger ytan", async () => {
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const fetchMock = stubProposalFetch();
    agent.current = { available: true, send: vi.fn(async () => undefined) };
    render(<PreviewPanelProposeTab />);
    // Sektionschippen frågar servern direkt även när Alina finns.
    fireEvent.click(screen.getByRole("button", { name: "Priser" }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(within(dialog).getByLabelText("Inte rätt?"), { target: { value: "Mer avskalat" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Visa andra förslag" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(agent.current.send).toHaveBeenCalledWith(
      "Föreslå andra blockalternativ: Mer avskalat", { onDispatchOutcome: expect.any(Function) });
    expect(screen.getByRole("status").textContent).toMatch(/nya förslag/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bridge.sendMessage).not.toHaveBeenCalled();

    // Gick frågan aldrig iväg säger statusraden det i stället för att lova ett svar.
    const [, options] = agent.current.send.mock.calls[0] as [string, { onDispatchOutcome: (outcome: string) => void }];
    act(() => options.onDispatchOutcome("not-started"));
    expect(screen.getByRole("status").textContent).toMatch(/svarar på något annat/);
  });

  it("andra förslag medan Alina svarar på annat behåller förslaget och skickar inget", async () => {
    stubProposalFetch();
    agent.current = { available: true, send: vi.fn(async () => undefined) };
    render(<PreviewPanelProposeTab />);
    fireEvent.click(screen.getByRole("button", { name: "Priser" }));
    const dialog = await screen.findByRole("dialog");

    act(() => useOpenClawStore.setState({ isStreaming: true }));
    try {
      fireEvent.change(within(dialog).getByLabelText("Inte rätt?"), { target: { value: "Mer avskalat" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Visa andra förslag" }));
      expect(within(dialog).getByRole("alert").textContent).toMatch(/svarar på något annat/);
      expect(agent.current.send).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog")).toBeTruthy();
    } finally {
      act(() => useOpenClawStore.setState({ isStreaming: false }));
    }
  });

  it("visar serverns no_match-besked inline", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, error: "no_match" })));
    render(<PreviewPanelProposeTab />);

    fireEvent.click(screen.getByRole("button", { name: "FAQ" }));

    expect((await screen.findByRole("status")).textContent).toMatch(/Inget block i registren matchade/);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("utan version är fliken avstängd med en förklaring", () => {
    setBuilderContext(false);
    render(<PreviewPanelProposeTab />);

    expect(screen.getByText(/kräver en byggd version/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Priser" })).toBeNull();
  });
});
