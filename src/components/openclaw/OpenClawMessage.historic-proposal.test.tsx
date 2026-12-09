/**
 * Förslag ur en tidigare session (bygge 11 i nattens 30 byggen): kunden kom
 * tillbaka via sin länk och snabbändringsförslaget stod som «Från tidigare
 * session» utan knapp, medan Alina bad kunden godkänna det. Ett förslag som
 * fortfarande gäller ska gå att godkänna; ett inaktuellt säger det i klartext.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { quickEditChatFiles } from "@/lib/builder/engine-files-patch";
import {
  registerBuilderBridge,
  resetBuilderBridgeForTests,
  type BuilderBridge,
} from "@/lib/openclaw/builder-bridge";
import { useOpenClawStore, type OpenClawMessage as Msg } from "@/lib/openclaw/openclaw-store";
import {
  HISTORIC_PROPOSAL_BUSY_COPY,
  HISTORIC_PROPOSAL_REDO_OPTIONS,
  HISTORIC_PROPOSAL_STALE_COPY,
  OpenClawMessage,
  historicProposalRedoMessage,
  resetOpenClawActionLedgersForTests,
} from "./OpenClawMessage";

vi.mock("@/lib/builder/engine-files-patch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/builder/engine-files-patch")>();
  return { ...actual, quickEditChatFiles: vi.fn() };
});

const agent = vi.hoisted(() => ({ current: null as null | { available: boolean; send: ReturnType<typeof vi.fn> } }));
vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => agent.current,
}));

const quickEditMock = vi.mocked(quickEditChatFiles);

const QUICK_EDIT_ACTION = {
  type: "apply_quick_edit",
  label: "Korta startsidans intro och tjänstetexter",
  reason: "Kunden vill ha kortare text",
  ops: [{ kind: "replace_text", path: "app/page.tsx", find: "Lång intro", replace: "Kort intro" }],
};
const START_BUILD_ACTION = {
  type: "start_build",
  label: "Tydligare hero",
  prompt: "Gör om hero-sektionen.\n\nMål:\n- Tydligare CTA\n\nSektioner:\n- Hero\n- Bevis\n\nDesign:\n- Behåll tema",
};

function historicReply(id: string, action: Record<string, unknown>, extra: Partial<Msg> = {}): Msg {
  return {
    id,
    role: "assistant",
    timestamp: 1,
    content: ["Jag har lagt ett förslag.", "<openclaw-action>", JSON.stringify(action), "</openclaw-action>"].join("\n"),
    builderTarget: { chatId: "chat-1", versionId: "v-1" },
    turnId: "u-old",
    hydrated: true,
    ...extra,
  };
}

function setBuilderView(view: { activeVersionId?: string; latest?: boolean; streaming?: boolean } | null) {
  act(() => {
    if (view) {
      window.__SITEMASKIN_CONTEXT = {
        page: "builder",
        chatId: "chat-1",
        activeVersionId: view.activeVersionId ?? "v-1",
        activeVersionIsLatest: view.latest ?? true,
        isStreaming: view.streaming ?? false,
      };
    } else {
      delete window.__SITEMASKIN_CONTEXT;
    }
    window.dispatchEvent(new CustomEvent("sajtmaskin:context-updated"));
  });
}

function makeBridge(overrides: Partial<BuilderBridge> = {}): BuilderBridge {
  return {
    getChatId: () => "chat-1",
    getActiveVersionId: () => "v-1",
    canSend: () => true,
    sendMessage: vi.fn(async () => ({ status: "started", via: "stream" }) as const),
    cancelGeneration: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  resetOpenClawActionLedgersForTests();
  resetBuilderBridgeForTests();
  agent.current = null;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ persisted: true })));
  act(() => {
    useOpenClawStore.setState({
      scopeKey: "/builder::builder::chat-1",
      messages: [],
      isStreaming: false,
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy", "quick_edit"],
    });
  });
});

afterEach(() => {
  delete window.__SITEMASKIN_CONTEXT;
  vi.unstubAllGlobals();
  quickEditMock.mockReset();
  act(() => {
    useOpenClawStore.setState({ messages: [], editEnabled: false, powersOn: false, grantedPowers: [] });
  });
});

describe("snabbändringsförslag från en tidigare session", () => {
  it("går att godkänna när versionen är den senaste, och servern får förslagets bas", async () => {
    setBuilderView({});
    quickEditMock.mockResolvedValue({
      ok: true,
      versionId: "v-2",
      changedFiles: ["app/page.tsx"],
      previewUrl: null,
      previewSessionId: null,
      lifecycleToken: null,
      previewMode: null,
    });
    const reply = historicReply("a-old", QUICK_EDIT_ACTION);
    act(() => useOpenClawStore.setState({ messages: [reply] }));

    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(quickEditMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Godkänn och genomför" }));

    expect(await screen.findByText(/Klart — ny version skapad \(v-2\)/)).toBeTruthy();
    expect(quickEditMock).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "chat-1", baseVersionId: "v-1", engineLatestKnownVersionId: "v-1" }),
    );
    // The approval moved the version; the card keeps its result.
    setBuilderView({ activeVersionId: "v-2" });
    expect(screen.getByText(/Klart — ny version skapad \(v-2\)/)).toBeTruthy();
    expect(screen.queryByText(HISTORIC_PROPOSAL_STALE_COPY)).toBeNull();
  });

  it.each([
    { name: "en nyare version finns", view: { activeVersionId: "v-2" } },
    { name: "kunden tittar på en äldre version", view: { latest: false } },
  ])("säger i klartext att förslaget gällde en äldre version när $name", ({ view }) => {
    setBuilderView(view);
    const reply = historicReply("a-stale", QUICK_EDIT_ACTION);
    render(<OpenClawMessage msg={reply} />);

    expect(screen.getByTestId("openclaw-stale-proposal").textContent).toContain(HISTORIC_PROPOSAL_STALE_COPY);
    expect(screen.queryByRole("button", { name: "Godkänn och genomför" })).toBeNull();
    expect(screen.getByText(/Be Alina om ändringen igen/)).toBeTruthy();
  });

  it("låter kunden be Alina göra om ett inaktuellt förslag", () => {
    agent.current = { available: true, send: vi.fn(async () => undefined) };
    setBuilderView({ activeVersionId: "v-2" });
    const reply = historicReply("a-redo", QUICK_EDIT_ACTION);
    render(<OpenClawMessage msg={reply} />);

    fireEvent.click(screen.getByRole("button", { name: "Be Alina göra om det" }));
    expect(agent.current.send).toHaveBeenCalledWith(
      historicProposalRedoMessage(QUICK_EDIT_ACTION.label),
      // The label is model text: the redo turn never arms or carries consent.
      expect.objectContaining({ allowArming: false }),
    );
    expect(HISTORIC_PROPOSAL_REDO_OPTIONS).toEqual({ allowArming: false });
    expect(screen.getByText("Alina gör om förslaget.")).toBeTruthy();
  });

  it("väntar ut ett pågående bygge och blir godkännbart när det är klart utan ny version", () => {
    setBuilderView({ streaming: true });
    const reply = historicReply("a-busy", QUICK_EDIT_ACTION);
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByText(HISTORIC_PROPOSAL_BUSY_COPY)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Godkänn och genomför" })).toBeNull();

    setBuilderView({});
    expect(screen.getByRole("button", { name: "Godkänn och genomför" })).toBeTruthy();
  });

  it("tar bort knappen från ett orört kort när en nyare version kommer", () => {
    setBuilderView({});
    const reply = historicReply("a-untouched", QUICK_EDIT_ACTION);
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByRole("button", { name: "Godkänn och genomför" })).toBeTruthy();

    setBuilderView({ activeVersionId: "v-2" });
    expect(screen.queryByRole("button", { name: "Godkänn och genomför" })).toBeNull();
    expect(screen.getByText(HISTORIC_PROPOSAL_STALE_COPY)).toBeTruthy();

    setBuilderView({ streaming: true });
    expect(screen.getByText(HISTORIC_PROPOSAL_BUSY_COPY)).toBeTruthy();
  });

  it("visar en neutral kvittens tills buildern har en version", () => {
    setBuilderView(null);
    const reply = historicReply("a-unknown", QUICK_EDIT_ACTION);
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByTestId("openclaw-historic-action").textContent).toContain("Från tidigare session");

    setBuilderView({});
    expect(screen.getByRole("button", { name: "Godkänn och genomför" })).toBeTruthy();
  });

  it("visar kvittot och ingen knapp när ändringen redan körts", () => {
    setBuilderView({});
    const reply = historicReply("a-done", QUICK_EDIT_ACTION, {
      quickEditReceipt: {
        actionId: "a-done",
        baseVersionId: "v-1",
        outcome: { status: "saved", versionId: "v-2", changedFiles: ["app/page.tsx"] },
      } as never,
    });
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByTestId("openclaw-historic-action")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Godkänn och genomför" })).toBeNull();
  });
});

describe("byggförslag från en tidigare session", () => {
  it("går att starta när versionen är den senaste, men kör aldrig av sig självt", async () => {
    setBuilderView({});
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = historicReply("sb-old", START_BUILD_ACTION);
    act(() => useOpenClawStore.setState({ messages: [reply] }));

    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Starta bygget" }));
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
  });

  it("blir en neutral kvittens när en nyare version finns", () => {
    setBuilderView({ activeVersionId: "v-2" });
    const reply = historicReply("sb-stale", START_BUILD_ACTION);
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByTestId("openclaw-historic-action").textContent).toContain("Från tidigare session");
    expect(screen.queryByRole("button", { name: "Starta bygget" })).toBeNull();
  });
});
