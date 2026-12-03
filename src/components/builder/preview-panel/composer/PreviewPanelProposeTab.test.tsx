import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerBuilderBridge,
  resetBuilderBridgeForTests,
  type BuilderBridge,
} from "@/lib/openclaw/builder-bridge";
import { componentProposalIdSchema, registryReferenceCustomerOrder } from "@/lib/openclaw/component-proposal";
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
    fireEvent.click(within(dialog).getByRole("button", { name: "Välj det här" }));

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

  it("fritext med Sajtagenten tillgänglig går till agenten utan POST", async () => {
    const fetchMock = stubProposalFetch();
    agent.current = { available: true, send: vi.fn(async () => undefined) };
    render(<PreviewPanelProposeTab />);

    fireEvent.change(screen.getByLabelText("Beskriv vad du behöver"), { target: { value: "En tidslinje över vår historia" } });
    fireEvent.click(screen.getByRole("button", { name: "Fråga Sajtagenten" }));

    expect(agent.current.send).toHaveBeenCalledWith("En tidslinje över vår historia");
    expect((await screen.findByRole("status")).textContent).toMatch(/svarar i chatten/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fritext utan Sajtagenten går direkt till servern som Annat", async () => {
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
