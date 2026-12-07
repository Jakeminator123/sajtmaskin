/**
 * Byggkommandon via builder-bryggan (plan 2026-10-22 «En chatt», E4):
 * direktbygg (`start_build`) och den armerade auto-sändningen går genom
 * `registerBuilderBridge` i stället för DOM-ifyllning, och varken hydrerade
 * rader eller svar på interna turer får starta något.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTO_FIX_EVENT_NAME } from "@/lib/hooks/chat/auto-fix-events";
import type { AutoFixPayload, SendMessageOutcome } from "@/lib/hooks/chat/types";
import {
  registerBuilderBridge,
  resetBuilderBridgeForTests,
  type BuilderBridge,
} from "@/lib/openclaw/builder-bridge";
import {
  revokeOpenClawBuildConsent,
  useOpenClawStore,
  type OpenClawMessage as Msg,
} from "@/lib/openclaw/openclaw-store";
import {
  applyOpenClawTextFieldAction,
  isOpenClawSendReady,
  triggerOpenClawSend,
} from "@/lib/openclaw/text-field-actions";
import {
  AGENT_MISSION_ACTION_BUDGET,
  claimMissionAction,
  hasMissionAwaitingResult,
  resolveAgentActionConsent,
} from "@/lib/openclaw/agent-action-consent";
import { registryReferenceCustomerOrder } from "@/lib/openclaw/component-proposal";
import type { ShadcnPlacementPickResult } from "@/lib/builder/shadcn-insert";
import { publishPreviewPlacementPicker } from "@/components/builder/preview-panel/composer/preview-placement-picker";
import { registryChoiceCustomerOrder } from "@/lib/openclaw/registry-choice";
import { OpenClawMessage, resetOpenClawActionLedgersForTests } from "./OpenClawMessage";

vi.mock("@/lib/openclaw/text-field-actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/openclaw/text-field-actions")>();
  return {
    ...actual,
    applyOpenClawTextFieldAction: vi.fn(),
    isOpenClawSendReady: vi.fn(),
    triggerOpenClawSend: vi.fn(),
  };
});

const domFillMock = vi.mocked(applyOpenClawTextFieldAction);
const domReadyMock = vi.mocked(isOpenClawSendReady);
const domSendMock = vi.mocked(triggerOpenClawSend);

function makeBridge(overrides: Partial<BuilderBridge> = {}): BuilderBridge {
  return {
    getChatId: () => "chat_1",
    getActiveVersionId: () => "version_1",
    canSend: () => true,
    sendMessage: vi.fn(async () => ({ status: "started", via: "stream" }) as const),
    cancelGeneration: vi.fn(),
    ...overrides,
  };
}

function userTurn(
  id: string,
  content: string,
  kind: "chat" | "internal" = "chat",
  extra: Partial<Msg> = {},
): Msg {
  const message: Msg = {
    id,
    role: "user",
    content,
    timestamp: Date.now() - 500,
    kind,
    allowBuild: kind === "chat",
    ...extra,
  };
  if (message.allowBuild === undefined) delete message.allowBuild;
  return message;
}

function startBuildReply(id: string, extra: Partial<Msg> = {}): Msg {
  return {
    id,
    role: "assistant",
    timestamp: Date.now() + 1,
    content: [
      "Jag startar bygget.",
      "<openclaw-action>",
      JSON.stringify({
        type: "start_build",
        label: "Tydligare hero",
        prompt:
          "Gör om hero-sektionen.\n\nMål:\n- Tydligare CTA\n\nSektioner:\n- Hero\n- Bevis\n\nDesign:\n- Behåll tema",
      }),
      "</openclaw-action>",
    ].join("\n"),
    ...extra,
  };
}

function armedFillReply(id: string, extra: Partial<Msg> = {}): Msg {
  return {
    id,
    role: "assistant",
    timestamp: Date.now() + 1,
    content: [
      "Nästa follow-up.",
      "<openclaw-action>",
      JSON.stringify({
        type: "fill_text_field",
        target: "builder.chat.primary",
        value: "Gör hero-rubriken tydligare",
        submit: true,
      }),
      "</openclaw-action>",
    ].join("\n"),
    ...extra,
  };
}

function grantPowers() {
  act(() => {
    useOpenClawStore.setState({
      editEnabled: true,
      powersOn: true,
      grantedPowers: ["armed_autonomy", "quick_edit"],
    });
  });
}

beforeEach(() => {
  resetBuilderBridgeForTests();
  resetOpenClawActionLedgersForTests();
  domFillMock.mockReturnValue({
    ok: true,
    field: {
      target: "builder.chat.primary",
      label: "Builder-chatten",
      kind: "textarea",
      placeholder: "",
      value: "",
      canWrite: true,
      multiline: true,
    },
  });
  domReadyMock.mockReturnValue(true);
  domSendMock.mockReturnValue({ ok: true });
  act(() => {
    useOpenClawStore.setState({ messages: [], armedMandate: null, armedContinuation: null });
  });
});

afterEach(() => {
  act(() => {
    useOpenClawStore.setState({
      messages: [],
      editEnabled: false,
      powersOn: false,
      grantedPowers: [],
      armedMandate: null,
      armedContinuation: null,
      preparedFill: null,
    });
  });
  resetBuilderBridgeForTests();
  vi.clearAllMocks();
});

describe("resolveAgentActionConsent", () => {
  it("tillåter bara svar på en tur med medgivande (eller dess filtur)", () => {
    const messages: Msg[] = [
      userTurn("u1", "Gör hero tydligare"),
      { id: "a1", role: "assistant", content: "läser", timestamp: 1 },
      userTurn("f1", "[Filinnehåll] --- app/page.tsx ---", "internal"),
      { id: "a2", role: "assistant", content: "svar", timestamp: 2 },
      userTurn("d1", "[Byggresultat] Builderturen är klar.", "internal"),
      { id: "a3", role: "assistant", content: "digest", timestamp: 3 },
    ];
    expect(resolveAgentActionConsent(messages, "a1")).toMatchObject({ allowed: true, userTurnId: "u1", missionTurnId: "u1" });
    expect(resolveAgentActionConsent(messages, "a2")).toMatchObject({ allowed: true, userTurnId: "u1", missionTurnId: "u1" });
    expect(resolveAgentActionConsent(messages, "a3")).toMatchObject({ allowed: false, userTurnId: "d1", denial: "machine-turn" });
    expect(resolveAgentActionConsent(messages, "nope")).toMatchObject({
      allowed: false,
      userTurnId: null,
    });
  });

  it.each([
    { name: "nekat byggmandat", content: "Byt rubriken till Välkommen", extra: { allowBuild: false } },
    { name: "saknad metadata", content: "Byt rubriken till Välkommen", extra: { allowBuild: undefined } },
    { name: "Fråga-läge för byggtext", content: "Byt rubriken till Välkommen", extra: { allowBuild: false } },
    { name: "fråga med förfalskat mandat", content: "Vad tycker du om startsidan?", extra: { allowBuild: true } },
    { name: "no-change med förfalskat mandat", content: "Ändra inget", extra: { allowBuild: true } },
    { name: "hydrerad byggorder", content: "Byt rubriken till Välkommen", extra: { allowBuild: true, hydrated: true } },
  ])("nekar $name även efter read_files", ({ content, extra }) => {
    const user = userTurn("u-denied", content, "chat", extra);
    const reply = startBuildReply("a-denied");
    const fileReply = startBuildReply("a-files-denied");
    const messages = [
      userTurn("u-earlier", "Byt rubriken till Hej"),
      user,
      reply,
      userTurn("f-denied", "[Filinnehåll] --- app/page.tsx ---", "internal", { allowBuild: true }),
      fileReply,
    ];

    expect(resolveAgentActionConsent(messages, reply.id)).toMatchObject({ allowed: false, userTurnId: user.id });
    expect(resolveAgentActionConsent(messages, fileReply.id)).toMatchObject({ allowed: false, userTurnId: user.id });
  });

  it("låter inte ett internt byggresultat låna tidigare byggmandat", () => {
    const reply = startBuildReply("a-digest");
    const messages = [
      userTurn("u-build", "Byt rubriken till Välkommen"),
      userTurn("u-digest", "[Byggresultat] Builderturen är klar.", "internal", { allowBuild: true }),
      userTurn("f-digest", "[Filinnehåll] --- app/page.tsx ---", "internal"),
      reply,
    ];

    expect(resolveAgentActionConsent(messages, reply.id)).toMatchObject({ allowed: false, userTurnId: "u-digest", denial: "machine-turn" });
  });

  it("ger inte en ensam read_files-tur eget byggmandat", () => {
    const reply = startBuildReply("a-orphan-files");
    expect(resolveAgentActionConsent([
      userTurn("f-orphan", "[Filinnehåll] --- app/page.tsx ---", "internal", { allowBuild: true }),
      reply,
    ], reply.id)).toMatchObject({ allowed: false, userTurnId: null });
  });
});

describe("OpenClawMessage — direktbygg via bryggan", () => {
  it.each([null, "Ändra inget", "Vad tycker du om startsidan?", "Byt rubriken till Välkommen, ändra inget annat"])(
    "återkontrollerar väntande autobygge när buildern blir ledig (ny tur: %s)",
    async (readOnlyText) => {
      grantPowers();
      let ready = false;
      const canSend = vi.fn(() => ready);
      const bridge = makeBridge({ canSend });
      registerBuilderBridge(bridge);
      const reply = startBuildReply("sb-pending-consent", {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });
      act(() => {
        useOpenClawStore.setState({ messages: [userTurn("u-pending", "Byt rubriken till Välkommen"), reply] });
      });
      const first = render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(canSend).toHaveBeenCalled());
      expect(bridge.sendMessage).not.toHaveBeenCalled();

      if (readOnlyText !== null) {
        act(() => {
          revokeOpenClawBuildConsent();
          useOpenClawStore.setState((state) => ({
            messages: [...state.messages, userTurn("u-readonly", readOnlyText, "chat", { allowBuild: readOnlyText.includes("inget annat") })],
          }));
        });
      }
      ready = true;

      if (readOnlyText === null) {
        expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
        expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
      } else {
        expect(await screen.findByText(/Sändningen avbröts/)).toBeTruthy();
        expect(bridge.sendMessage).not.toHaveBeenCalled();
        expect(useOpenClawStore.getState().messages.find((message) => message.id === "u-pending")?.allowBuild).toBe(false);
      }

      first.unmount();
      render(<OpenClawMessage msg={reply} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(bridge.sendMessage).toHaveBeenCalledTimes(readOnlyText === null ? 1 : 0);
      expect(domFillMock).not.toHaveBeenCalled();
      expect(domSendMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "nekat byggmandat", content: "Byt rubriken till Välkommen", extra: { allowBuild: false } },
    { name: "saknad metadata", content: "Byt rubriken till Välkommen", extra: { allowBuild: undefined } },
    { name: "fråga trots metadata true", content: "Vad tycker du om startsidan?", extra: { allowBuild: true } },
    { name: "no-change trots metadata true", content: "Ändra inget", extra: { allowBuild: true } },
    { name: "hydrerad användartur", content: "Byt rubriken till Välkommen", extra: { allowBuild: true, hydrated: true } },
  ])("behåller $name som manuellt förslag som kan godkännas en gång", async ({ content, extra }) => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-manual-consent", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-manual", content, "chat", extra), reply] });
    });

    const first = render(<OpenClawMessage msg={reply} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Starta bygget" }));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(domFillMock).not.toHaveBeenCalled();
    expect(domSendMock).not.toHaveBeenCalled();

    first.unmount();
    render(<OpenClawMessage msg={reply} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("väntar tills svaret är färdigt även när hela action-blocket redan kommit", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("streamed-build", { delivery: "streaming" });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-stream", "Gör hero tydligare"), reply] });
    });
    const { rerender } = render(<OpenClawMessage msg={reply} streaming />);
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    rerender(<OpenClawMessage msg={{ ...reply, delivery: "complete" }} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
  });

  it("kör aldrig ett komplett byggförslag från ett avbrutet svar", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("interrupted-build", { delivery: "interrupted" });
    act(() => {
      useOpenClawStore.setState({
        messages: [userTurn("u-interrupted", "Gör hero tydligare"), reply],
      });
    });
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByRole("status").textContent).toContain("Förslaget har inte körts");
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Starta/ })).toBeNull();
  });

  it.each([false, true])("startar bygget exakt en gång utan DOM och överlever remount (read_files: %s)", async (withFiles) => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-1");
    act(() => {
      useOpenClawStore.setState({
        messages: [
          userTurn("u1", "Gör hero tydligare"),
          ...(withFiles ? [userTurn("f-build", "[Filinnehåll] --- app/page.tsx ---", "internal")] : []),
          reply,
        ],
      });
    });

    const { unmount } = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bridge.sendMessage).mock.calls[0][0]).toContain("Gör om hero-sektionen.");
    expect(domFillMock).not.toHaveBeenCalled();
    expect(domSendMock).not.toHaveBeenCalled();
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();

    unmount();
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  // Bryggans `sendMessage` löser först när hela bygget är klart. Kortet stod
  // på «Skickar till buildern…» under bygget och sa «startat» när det var över.
  it("säger «startat» när buildern tagit emot turen, inte när bygget är klart", async () => {
    grantPowers();
    let accept: (() => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const bridge = makeBridge({
      sendMessage: vi.fn((_text: string, options?: { onTurnAccepted?: () => void }) => {
        accept = options?.onTurnAccepted;
        return new Promise((resolve) => { finish = resolve; });
      }) as never,
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-accepted");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    const view = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Skickar till buildern/)).toBeTruthy();

    act(() => accept?.());
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();
    expect(screen.queryByText(/Skickar till buildern/)).toBeNull();

    // En remount under bygget visar samma kvitto och startar inget nytt.
    view.unmount();
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ status: "started", via: "stream" }); });
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();
  });

  it("säger att bygget avbröts, inte att det aldrig startade, när det avbryts under bygget", async () => {
    grantPowers();
    let accept: (() => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const bridge = makeBridge({
      sendMessage: vi.fn((_text: string, options?: { onTurnAccepted?: () => void }) => {
        accept = options?.onTurnAccepted;
        return new Promise((resolve) => { finish = resolve; });
      }) as never,
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-aborted");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    act(() => accept?.());
    await act(async () => { finish({ status: "aborted", by: "client", stoppedByCustomer: true }); });
    expect(await screen.findByText("Bygget avbröts.")).toBeTruthy();
    expect(screen.queryByText(/innan det startade/)).toBeNull();
    expect(screen.getByRole("button", { name: "Försök igen" })).toBeTruthy();
  });

  // H24: buildern släpper bygget (chattbyte, Hem) utan att stoppa det.
  it("säger att bygget blir klart ändå när buildern släpper det utan Avbryt", async () => {
    grantPowers();
    let accept: (() => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const bridge = makeBridge({
      sendMessage: vi.fn((_text: string, options?: { onTurnAccepted?: () => void }) => {
        accept = options?.onTurnAccepted;
        return new Promise((resolve) => { finish = resolve; });
      }) as never,
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-let-go");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    act(() => accept?.());
    await act(async () => { finish({ status: "aborted", by: "client" }); });
    expect(await screen.findByText("Bygget fortsätter och blir klart ändå.")).toBeTruthy();
    expect(screen.queryByText(/avbröts/)).toBeNull();
  });

  // Kortet läser «startat» ur liggaren när det monteras om under bygget
  // (chatten fälls ihop, kuben öppnas). Det måste ändå få veta om bygget
  // sedan avbryts, annars står det kvar på «startat» utan «Försök igen».
  it("visar avbrottet och «Försök igen» även när kortet monterats om under bygget", async () => {
    grantPowers();
    let accept: (() => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const bridge = makeBridge({
      sendMessage: vi.fn((_text: string, options?: { onTurnAccepted?: () => void }) => {
        accept = options?.onTurnAccepted;
        return new Promise((resolve) => { finish = resolve; });
      }) as never,
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-remount-abort");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    const view = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    act(() => accept?.());
    view.unmount();
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();

    await act(async () => { finish({ status: "aborted", by: "client", stoppedByCustomer: true }); });
    expect(await screen.findByText("Bygget avbröts.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Försök igen" })).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  // Ett misslyckat automatiskt bygge låg kvar i liggaren. Efter ett lyckat
  // «Försök igen» visade en ommontering det gamla felet och en ny knapp.
  it("behåller «startat» efter ett lyckat nytt försök även när kortet monteras om", async () => {
    grantPowers();
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ status: "rejected", reason: "credit_gate", turnRecorded: false })
      .mockResolvedValueOnce({ status: "started", via: "stream" });
    const bridge = makeBridge({ sendMessage: sendMessage as never });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-retry-remount");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    const view = render(<OpenClawMessage msg={reply} />);
    expect(await screen.findByText(/Buildern tog inte emot bygget \(credit_gate\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();

    view.unmount();
    render(<OpenClawMessage msg={reply} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();
    expect(screen.queryByText(/credit_gate/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Försök igen" })).toBeNull();
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  // Ett manuellt startat bygge har ingen post i uppdragets liggare. Monteras
  // kortet om under bygget måste det ändå få veta att bygget avbröts.
  it("visar avbrottet för ett manuellt startat bygge även när kortet monterats om", async () => {
    // Utan befogenhet är åtgärden ett förslag som användaren startar själv.
    let accept: (() => void) | undefined;
    let finish: (outcome: unknown) => void = () => {};
    const bridge = makeBridge({
      sendMessage: vi.fn((_text: string, options?: { onTurnAccepted?: () => void }) => {
        accept = options?.onTurnAccepted;
        return new Promise((resolve) => { finish = resolve; });
      }) as never,
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-manual-remount");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    const view = render(<OpenClawMessage msg={reply} />);
    fireEvent.click(await screen.findByRole("button", { name: "Starta bygget" }));
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    act(() => accept?.());
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();

    view.unmount();
    render(<OpenClawMessage msg={reply} />);
    expect(screen.getByText(/Bygget är startat/)).toBeTruthy();
    await act(async () => { finish({ status: "aborted", by: "client", stoppedByCustomer: true }); });
    expect(await screen.findByText("Bygget avbröts.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Försök igen" })).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("visar builderns avslag i stället för «startat»", async () => {
    grantPowers();
    const bridge = makeBridge({
      sendMessage: vi.fn(
        async () => ({ status: "rejected", reason: "credit_gate", turnRecorded: false }) as never,
      ),
    });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-rejected");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    expect(await screen.findByText(/Buildern tog inte emot bygget \(credit_gate\)/)).toBeTruthy();
  });

  it("visar ett kastat bridge-fel och kan återförsöka utan falskt startkvitto", async () => {
    grantPowers();
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error("lokalt testfel"))
      .mockResolvedValueOnce({ status: "started", via: "stream" });
    const bridge = makeBridge({ sendMessage });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-throw", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-throw", "Gör hero tydligare"), reply] });
    });

    render(<OpenClawMessage msg={reply} />);
    expect(await screen.findByText(/Utskicket till buildern misslyckades/)).toBeTruthy();
    expect(screen.queryByText(/Bygget är startat/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
  });

  it("skickar inte ett manuellt byggförslag till en annan aktiv chatt", async () => {
    const bridge = makeBridge({ getChatId: () => "chat_b" });
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-wrong-chat", {
      builderTarget: { chatId: "chat_a", versionId: "version_1" },
    });
    act(() => {
      useOpenClawStore.setState({
        messages: [userTurn("digest", "[Byggresultat] klar", "internal"), reply],
      });
    });
    render(<OpenClawMessage msg={reply} />);

    fireEvent.click(screen.getByRole("button", { name: "Starta bygget" }));
    expect(await screen.findByText(/Builderchatten har bytts/)).toBeTruthy();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("skickar inte fill_text_field-direktknappen till en annan chatt", async () => {
    const bridge = makeBridge({ getChatId: () => "chat_b" });
    registerBuilderBridge(bridge);
    const reply = {
      ...armedFillReply("fill-wrong-chat"),
      builderTarget: { chatId: "chat_a", versionId: "version_1" },
    };
    render(<OpenClawMessage msg={reply} />);

    fireEvent.click(screen.getByRole("button", { name: "Skicka till buildern" }));
    expect(await screen.findByText(/Builderchatten har bytts/)).toBeTruthy();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("kör aldrig automatiskt på en hydrerad rad — den blir en kvittens utan knappar", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-old", { hydrated: true, timestamp: 1 });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u1", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByTestId("openclaw-historic-action").textContent).toContain(
      "Från tidigare session",
    );
    expect(screen.queryByRole("button", { name: "Starta bygget" })).toBeNull();
  });

  it("kör inte automatiskt när svaret besvarar en intern väckning — kortet blir ett förslag", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-digest");
    act(() => {
      useOpenClawStore.setState({
        messages: [userTurn("d1", "[Byggresultat] Builderturen är klar.", "internal"), reply],
      });
    });
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Starta bygget" })).toBeTruthy();
  });

  it("kör högst ett automatiskt bygge per användarfråga", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const first = startBuildReply("sb-first");
    const second = startBuildReply("sb-second", { timestamp: Date.now() + 2 });
    act(() => {
      useOpenClawStore.setState({
        messages: [userTurn("u-once", "Gör hero tydligare"), first, second],
      });
    });
    render(
      <>
        <OpenClawMessage msg={first} />
        <OpenClawMessage msg={second} />
      </>,
    );
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Starta bygget" })).toBeTruthy();
  });

  // Ägarbeslut 2026-11-20: en artig begäran är nog. Agenten avgör att texten
  // är en ändring; kortet kör utan klick.
  it.each([
    "Kan du göra hero-sektionen tydligare?",
    "Jag vill ha en rosa knapp i headern",
    "Gör knapparna blå",
  ])("startar bygget direkt på en artig eller kort begäran: %s", async (text) => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-polite");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-polite", text), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
    expect(screen.getByText("Direktbygg")).toBeTruthy();
  });

  it("markerar att uppdraget väntar på sitt byggresultat, och släpper det när buildern avvisar", async () => {
    grantPowers();
    const scopeKey = useOpenClawStore.getState().scopeKey;
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-await");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-await", "Gör hero tydligare"), reply] });
    });
    const first = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
    expect(hasMissionAwaitingResult(scopeKey)).toBe(true);
    first.unmount();

    resetOpenClawActionLedgersForTests();
    const rejecting = makeBridge({
      sendMessage: vi.fn(
        async () => ({ status: "rejected", reason: "credit_gate", turnRecorded: false }) as never,
      ),
    });
    registerBuilderBridge(rejecting);
    const rejected = startBuildReply("sb-await-rejected");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-await-2", "Gör hero tydligare"), rejected] });
    });
    render(<OpenClawMessage msg={rejected} />);
    expect(await screen.findByText(/Buildern tog inte emot bygget/)).toBeTruthy();
    expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
  });

  it("stoppar ett extra Tenn-bygge efter det godkända panelresultatet", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-continue", {
      turnId: "d-mission", originatingTurnId: "u-mission", builderTarget: { chatId: "chat_1", versionId: "v3" },
    });
    act(() => {
      useOpenClawStore.setState({
        messages: [
          userTurn("u-mission", "Gör om kontaktsidan"),
          { id: "a-first", role: "assistant", content: "Jag startar bygget.", timestamp: Date.now() },
          userTurn("d-mission", "[Byggresultat] Builderturen är klar och godkänd (status: promoted). Versionen är v3.", "internal", {
            allowBuild: true,
            missionTurnId: "u-mission",
          }),
          reply,
        ],
      });
    });
    const { rerender } = render(<OpenClawMessage msg={reply} />);
    const rejected = "Byggresultat för version v3. Alina avvisade den föreslagna åtgärden.";
    expect(screen.getByText(rejected)).toBeTruthy();
    expect(screen.queryByText("Jag startar bygget.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Starta bygget" })).toBeNull();

    // A legacy stored reply can still contain the original action and prose.
    rerender(<OpenClawMessage msg={{ ...reply, hydrated: true }} />);
    expect(screen.getByText(rejected)).toBeTruthy();
    expect(screen.queryByText("Jag startar bygget.")).toBeNull();
    expect(screen.queryByText("Tydligare hero")).toBeNull();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("skickar ursprunglig kundorder med den första reparationsåtgärden", async () => {
    grantPowers();
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v2" };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ versions: [{ versionId: "v2" }] })));
    const original = userTurn("original", "Laga signalpanelen.");
    const reply = {
      ...startBuildReply("first-repair", { turnId: original.id, originatingTurnId: original.id }),
      content: 'Jag lagar panelen. <openclaw-action>{"type":"request_repair","label":"Laga panelen","reason":"Panelen laddar inte"}</openclaw-action>',
    };
    const dispatched = vi.fn<(payload: AutoFixPayload) => void>();
    const listen = (event: Event) => dispatched((event as CustomEvent<AutoFixPayload>).detail);
    window.addEventListener(AUTO_FIX_EVENT_NAME, listen);
    try {
      useOpenClawStore.setState({ messages: [original, reply] });
      render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(dispatched).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        chatId: "chat_1",
        versionId: "v2",
        buildOrder: {
          originalCustomerPrompt: original.content,
          agentCustomerTurnId: original.id,
          agentActionId: reply.id,
        },
        meta: { agentCustomerTurnId: original.id, agentActionId: reply.id },
      })));
    } finally {
      window.removeEventListener(AUTO_FIX_EVENT_NAME, listen);
      delete window.__SITEMASKIN_CONTEXT;
      vi.unstubAllGlobals();
    }
  });

  it("skickar en verifierad reparation med rätt filrevision och ett uttryckligt återförsök", async () => {
    grantPowers();
    window.__SITEMASKIN_CONTEXT = { page: "builder", chatId: "chat_1", activeVersionId: "v3" };
    const fetchVersions = vi.fn(async () => Response.json({ versions: [{ versionId: "v3" }] }));
    vi.stubGlobal("fetch", fetchVersions);
    const repair = { chatId: "chat_1", versionId: "v3", filesRevision: "rev3", diagnosis: "Typecheck saknar signalpanelen.", baseActionId: "build-original" };
    const reply = {
      ...startBuildReply("repair-reply", { turnId: "digest", originatingTurnId: "original" }),
      content: 'Jag lagar det verifierade felet. <openclaw-action>{"type":"request_repair","label":"Laga panelen","reason":"Typecheck misslyckades"}</openclaw-action>',
    };
    const dispatched: AutoFixPayload[] = [];
    const listen = (event: Event) => {
      const payload = (event as CustomEvent<AutoFixPayload>).detail;
      dispatched.push(payload);
      payload.onComplete?.(dispatched.length === 1 ? null : { status: "started", via: "stream", versionId: "v4" });
    };
    window.addEventListener(AUTO_FIX_EVENT_NAME, listen);
    try {
      useOpenClawStore.setState({
        messages: [
          userTurn("original", "Lägg till signalpanelen"),
          userTurn("digest", "[Byggresultat] Verifieringen misslyckades.", "internal", {
            allowBuild: true, missionTurnId: "original", postBuildRepair: repair,
          }),
          reply,
        ],
      });
      render(<OpenClawMessage msg={reply} />);
      expect(await screen.findByText("Ingen sparad reparationsversion kunde bekräftas.")).toBeTruthy();
      await waitFor(() => expect(dispatched).toHaveLength(1));
      expect(dispatched[0]).toMatchObject({
        chatId: "chat_1", versionId: "v3",
        postBuildRepair: {
          filesRevision: "rev3", diagnosis: repair.diagnosis,
          execution: {
            agentCustomerTurnId: "original", agentActionId: "repair-reply", baseActionId: "build-original",
            attemptId: "repair-reply", trigger: "automatic",
          },
        },
        meta: { agentActionId: "repair-reply", agentCustomerTurnId: "original" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
      expect(await screen.findByText("Reparationen sparades som version v4.")).toBeTruthy();
      expect(dispatched).toHaveLength(2);
      expect(dispatched[1].postBuildRepair?.execution).toMatchObject({
        agentCustomerTurnId: "original", agentActionId: "repair-reply", baseActionId: "build-original", trigger: "explicit",
      });
      expect(dispatched[1].postBuildRepair?.execution.attemptId).not.toBe("repair-reply");
    } finally {
      window.removeEventListener(AUTO_FIX_EVENT_NAME, listen);
      delete window.__SITEMASKIN_CONTEXT;
      vi.unstubAllGlobals();
    }
  });

  it("gör nästa steg till ett förslag när uppdragets automatiska steg är slut", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    for (let step = 0; step < AGENT_MISSION_ACTION_BUDGET; step += 1) {
      expect(claimMissionAction("u-spent", `earlier-${step}`)).toBe(true);
    }
    const reply = startBuildReply("sb-spent");
    act(() => {
      useOpenClawStore.setState({
        messages: [
          userTurn("u-spent", "Gör om kontaktsidan"),
          userTurn("d-spent", "[Automatisk fortsättning] Begärt steg.", "internal", {
            allowBuild: true,
            missionTurnId: "u-spent",
          }),
          reply,
        ],
      });
    });
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText("Byggförslag")).toBeTruthy();
    expect(screen.getByText(/Jag har använt uppdragets automatiska steg/)).toBeTruthy();
    // One click continues: the user's own approval is not bound by the budget.
    fireEvent.click(screen.getByRole("button", { name: "Starta bygget" }));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  // Oberoende granskning av #1760: beslutet fattas en gång per meddelande.
  it("kör inte ett gammalt förslag när befogenheten slås på igen", async () => {
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-relatch");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-relatch", "Gör hero tydligare"), reply] });
    });
    const first = render(<OpenClawMessage msg={reply} />);
    expect(screen.getByText("Byggförslag")).toBeTruthy();

    grantPowers();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText("Byggförslag")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Starta bygget" })).toBeTruthy();

    // Inte heller efter att kortet monterats om.
    first.unmount();
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Starta bygget" }));
    expect(await screen.findByText(/Bygget är startat/)).toBeTruthy();
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });

  // Modellen fick [BYGGMEDGIVANDE] NEJ (eller ingen edit-prompt alls) när
  // turen skickades. Slås befogenheten på medan svaret strömmar ska kortet
  // ändå hålla det modellen sa: ett förslag.
  it("håller sig till beskedet turen skickades med, även om befogenheten hinner slås på", async () => {
    grantPowers();
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-told-no", { consentAtSend: false });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-told-no", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByText("Byggförslag")).toBeTruthy();

    // Samma tur med JA kör direkt.
    const told = startBuildReply("sb-told-yes", { consentAtSend: true });
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-told-yes", "Gör hero tydligare"), told] });
    });
    render(<OpenClawMessage msg={told} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
  });

  it("kör inte direkt utan befogenheten, även när turen bär medgivande", async () => {
    const bridge = makeBridge();
    registerBuilderBridge(bridge);
    const reply = startBuildReply("sb-no-power");
    act(() => {
      useOpenClawStore.setState({ messages: [userTurn("u-no-power", "Gör hero tydligare"), reply] });
    });
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Starta bygget" })).toBeTruthy();
  });
});

describe("OpenClawMessage — armerad auto-send via bryggan", () => {
  function armFollowups() {
    grantPowers();
    act(() => {
      useOpenClawStore.setState({
        armedMandate: {
          mode: "followups",
          remaining: 2,
          reason: "gör 2 follow-ups",
          createdAt: Date.now() - 1_000,
        },
      });
    });
  }

  it.each(["Ändra inget", "Vad tycker du om startsidan?", "Byt rubriken till Välkommen, ändra inget annat"])(
    "avbryter väntande armerad sändning efter ny verklig tur: %s",
    async (readOnlyText) => {
      armFollowups();
      let ready = false;
      const canSend = vi.fn(() => ready);
      const bridge = makeBridge({ canSend });
      registerBuilderBridge(bridge);
      const reply = armedFillReply("armed-pending-readonly", {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });
      act(() => {
        useOpenClawStore.setState({ messages: [userTurn("u-active", "Byt rubriken till Välkommen"), reply] });
      });
      const first = render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(canSend).toHaveBeenCalled());
      expect(bridge.sendMessage).not.toHaveBeenCalled();

      act(() => {
        revokeOpenClawBuildConsent();
        useOpenClawStore.setState((state) => ({
          messages: [...state.messages, userTurn("u-readonly", readOnlyText, "chat", { allowBuild: readOnlyText.includes("inget annat") })],
        }));
      });
      ready = true;
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(screen.getByText("Fältförslag")).toBeTruthy();
      expect(bridge.sendMessage).not.toHaveBeenCalled();
      expect(useOpenClawStore.getState().armedMandate).toBeNull();
      expect(useOpenClawStore.getState().armedContinuation).toBeNull();

      first.unmount();
      render(<OpenClawMessage msg={reply} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(bridge.sendMessage).not.toHaveBeenCalled();
      expect(domSendMock).not.toHaveBeenCalled();
    },
  );

  it.each(["started", "settled"] as const)(
    "behåller reservationen över remount före %s-kvittot",
    async (status) => {
      armFollowups();
      let resolveSend!: (outcome: SendMessageOutcome) => void;
      let busy = false;
      const sendMessage = vi.fn(() => {
        busy = true;
        return new Promise<SendMessageOutcome>((resolve) => {
          resolveSend = (outcome) => { busy = false; resolve(outcome); };
        });
      });
      registerBuilderBridge(makeBridge({ sendMessage, canSend: () => !busy }));
      const reply = armedFillReply(`armed-pending-${status}`, {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });
      const first = render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
      first.unmount();
      const second = render(<OpenClawMessage msg={reply} />);
      await act(async () => {
        resolveSend(status === "started"
          ? { status: "started", via: "stream" }
          : { status: "settled", as: "f3_deterministic_release" });
      });
      expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
      expect(useOpenClawStore.getState().armedContinuation?.sendOutcome).toBe(status);
      second.unmount();
      render(<OpenClawMessage msg={reply} />);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    },
  );

  it("återanvänder avvisat pending-kvitto över remount och tillåter explicit retry", async () => {
    armFollowups();
    let resolveSend!: (outcome: SendMessageOutcome) => void;
    const sendMessage = vi.fn()
      .mockImplementationOnce(() => new Promise<SendMessageOutcome>((resolve) => { resolveSend = resolve; }))
      .mockResolvedValueOnce({ status: "started", via: "stream" });
    registerBuilderBridge(makeBridge({ sendMessage }));
    const reply = armedFillReply("armed-pending-rejected", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });
    const first = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    first.unmount();
    const second = render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      resolveSend({ status: "rejected", reason: "generation_in_progress", turnRecorded: false });
    });
    expect(await screen.findByText(/Buildern tog inte emot bygget/)).toBeTruthy();
    second.unmount();
    render(<OpenClawMessage msg={reply} />);
    expect(await screen.findByText(/Buildern tog inte emot bygget/)).toBeTruthy();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
  });

  it.each(["grant", "scope", "mandate"] as const)(
    "släpper en väntande reservation när %s avbryts före dispatch",
    async (cancel) => {
      armFollowups();
      const original = useOpenClawStore.getState();
      let ready = false;
      const canSend = vi.fn(() => ready);
      const sendMessage = vi.fn(async () => ({ status: "started", via: "stream" }) as const);
      registerBuilderBridge(makeBridge({ sendMessage, canSend }));
      const reply = armedFillReply(`armed-cancel-wait-${cancel}`, {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });
      const first = render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(canSend).toHaveBeenCalled());
      act(() => {
        useOpenClawStore.setState(cancel === "grant" ? { powersOn: false }
          : cancel === "scope" ? { scopeKey: "cancelled-scope" } : { armedMandate: null });
      });
      first.unmount();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(sendMessage).not.toHaveBeenCalled();
      ready = true;
      act(() => {
        useOpenClawStore.setState({
          scopeKey: original.scopeKey,
          powersOn: true,
          armedMandate: original.armedMandate,
        });
      });
      render(<OpenClawMessage msg={reply} />);
      expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
    },
  );

  it.each(["grant", "scope", "mandate"] as const)(
    "förbrukar inget efter %s-avbrott under pending-kvitto och återspelar inte ett accepterat send",
    async (cancel) => {
      armFollowups();
      const original = useOpenClawStore.getState();
      let resolveSend!: (outcome: SendMessageOutcome) => void;
      const sendMessage = vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { resolveSend = resolve; }));
      registerBuilderBridge(makeBridge({ sendMessage }));
      const reply = armedFillReply(`armed-cancel-receipt-${cancel}`, {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });
      const first = render(<OpenClawMessage msg={reply} />);
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      first.unmount();
      act(() => {
        useOpenClawStore.setState(cancel === "grant" ? { powersOn: false }
          : cancel === "scope" ? { scopeKey: "cancelled-scope" } : { armedMandate: null });
      });
      act(() => {
        useOpenClawStore.setState({
          scopeKey: original.scopeKey,
          powersOn: true,
          armedMandate: original.armedMandate,
        });
      });
      render(<OpenClawMessage msg={reply} />);
      await act(async () => { resolveSend({ status: "started", via: "stream" }); });
      expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
      expect(useOpenClawStore.getState().armedContinuation).toBeNull();
    },
  );

  it("skickar giltigt mål exakt en gång, förbrukar ett mandatsteg och registrerar en watch", async () => {
    grantPowers();
    const armedAt = Date.now() - 1_000;
    act(() => {
      useOpenClawStore.setState({
        armedMandate: {
          mode: "followups",
          remaining: 2,
          reason: "gör 2 follow-ups",
          createdAt: armedAt,
        },
      });
    });
    const bridge = makeBridge();
    registerBuilderBridge(bridge);

    const reply = armedFillReply("armed-bridge", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });
    const { unmount } = render(<OpenClawMessage msg={reply} />);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bridge.sendMessage).mock.calls[0][0]).toBe("Gör hero-rubriken tydligare");
    expect(domFillMock).not.toHaveBeenCalled();
    expect(domSendMock).not.toHaveBeenCalled();
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
    expect(useOpenClawStore.getState().armedContinuation?.sendOutcome).toBe("started");

    unmount();
    render(<OpenClawMessage msg={reply} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
  });

  it.each([
    {
      name: "annan chatt",
      bridge: { getChatId: () => "chat_b" },
      error: /Builderchatten har bytts/,
    },
    {
      name: "annan version",
      bridge: { getActiveVersionId: () => "version_2" },
      error: /Builderversionen har bytts/,
    },
  ])(
    "skickar inte ett armerat förslag som före mount tillhör $name",
    async ({ bridge: overrides, error }) => {
      grantPowers();
      const armedAt = Date.now() - 1_000;
      act(() => {
        useOpenClawStore.setState({
          armedMandate: {
            mode: "followups",
            remaining: 2,
            reason: "gör 2 follow-ups",
            createdAt: armedAt,
          },
        });
      });
      const bridge = makeBridge(overrides);
      registerBuilderBridge(bridge);
      const reply = armedFillReply("armed-wrong-target", {
        builderTarget: { chatId: "chat_1", versionId: "version_1" },
      });

      render(<OpenClawMessage msg={reply} />);

      expect(await screen.findByText(error)).toBeTruthy();
      expect(bridge.sendMessage).not.toHaveBeenCalled();
      expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
      expect(useOpenClawStore.getState().armedContinuation).toBeNull();
    },
  );

  it("förbrukar inget på typed rejection och återförsöker bara explicit", async () => {
    grantPowers();
    const armedAt = Date.now() - 1_000;
    act(() => {
      useOpenClawStore.setState({
        armedMandate: {
          mode: "followups",
          remaining: 2,
          reason: "gör 2 follow-ups",
          createdAt: armedAt,
        },
      });
    });
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ status: "rejected", reason: "credit_gate", turnRecorded: false })
      .mockResolvedValueOnce({ status: "started", via: "stream" });
    const bridge = makeBridge({ sendMessage });
    registerBuilderBridge(bridge);
    const reply = armedFillReply("armed-rejected", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });

    render(<OpenClawMessage msg={reply} />);

    expect(await screen.findByText(/Buildern tog inte emot bygget \(credit_gate\)/)).toBeTruthy();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
    expect(useOpenClawStore.getState().armedContinuation?.sendOutcome).toBe("started");
  });

  it("förbrukar inget på thrown send och återförsöker bara explicit", async () => {
    grantPowers();
    const armedAt = Date.now() - 1_000;
    act(() => {
      useOpenClawStore.setState({
        armedMandate: {
          mode: "followups",
          remaining: 2,
          reason: "gör 2 follow-ups",
          createdAt: armedAt,
        },
      });
    });
    const sendMessage = vi
      .fn()
      .mockRejectedValueOnce(new Error("lokalt testfel"))
      .mockResolvedValueOnce({ status: "settled", via: "f3_round" });
    const bridge = makeBridge({ sendMessage });
    registerBuilderBridge(bridge);
    const reply = armedFillReply("armed-throw", {
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
    });

    render(<OpenClawMessage msg={reply} />);

    expect(await screen.findByText(/Utskicket till buildern misslyckades/)).toBeTruthy();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(2);
    expect(useOpenClawStore.getState().armedContinuation).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Försök igen" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/Skickad till buildern/)).toBeTruthy();
    expect(useOpenClawStore.getState().armedMandate?.remaining).toBe(1);
    expect(useOpenClawStore.getState().armedContinuation?.sendOutcome).toBe("settled");
  });

  it("faller tillbaka till DOM-vägen utan brygga", async () => {
    grantPowers();
    const armedAt = Date.now() - 1_000;
    act(() => {
      useOpenClawStore.setState({
        armedMandate: {
          mode: "followups",
          remaining: 2,
          reason: "gör 2 follow-ups",
          createdAt: armedAt,
        },
      });
    });
    render(<OpenClawMessage msg={armedFillReply("armed-dom")} />);
    await waitFor(() => expect(domSendMock).toHaveBeenCalledTimes(1));
    expect(domFillMock).toHaveBeenCalledTimes(1);
  });
});

describe("komponentförslag från Alina (propose_components)", () => {
  const filesRevision = "a".repeat(32);
  const planRevision = "b".repeat(64);
  const sourceRevision = "e".repeat(64);
  const question = "Visa några sätt att presentera våra priser.";
  const verifiedId = "@sajtmaskin/pricing-section";
  const referenceId = "@shadcnblocks/pricing4";
  const placement = { mode: "replace", anchor: "Priser" } as const;
  const action = { type: "propose_components", need: "Tydligare prisdel", section: "Priser", route: "/", placement };
  const receipt = {
    itemIds: [verifiedId, referenceId], versionId: "version_1", filesRevision,
    bodyDigest: "c".repeat(64), signature: "d".repeat(64),
  };
  const verifiedItem = {
    id: verifiedId, title: "Prisdel med jämförelsekort", installMode: "verified",
    preview: { kind: "none" }, sourceRevision,
  } as const;
  const referenceItem = {
    id: referenceId, title: "Tre priskort", installMode: "reference", preview: { kind: "none" },
  } as const;

  function proposal(items: readonly object[] = [verifiedItem, referenceItem]) {
    return {
      proposalId: "a-1", versionId: "version_1", filesRevision, need: action.need,
      section: "Priser", route: "/", placement, items, receipt,
    };
  }

  function proposalReply(id: string, turnId: string, extra: Partial<Msg> = {}): Msg {
    return {
      id, role: "assistant", delivery: "complete", timestamp: Date.now(), turnId,
      builderTarget: { chatId: "chat_1", versionId: "version_1" },
      content: ["Jag tar fram några prisblock.", "<openclaw-action>", JSON.stringify(action), "</openclaw-action>"].join("\n"),
      ...extra,
    };
  }

  function stubProposalFetch(response: () => Response = () => Response.json({
    ok: true, proposal: proposal(),
    base: { versionId: "version_1", filesRevision, planRevision, routes: ["/", "/priser"] },
  })) {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      String(url).endsWith("/component-proposals") ? response() : new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function renderProposal(options: { messages?: Msg[]; reply?: Msg; bridge?: BuilderBridge } = {}) {
    const bridge = options.bridge ?? makeBridge();
    registerBuilderBridge(bridge);
    const turn = userTurn("u-1", question, "chat", { allowBuild: false });
    const reply = options.reply ?? proposalReply("a-1", turn.id);
    act(() => useOpenClawStore.setState({
      scopeKey: "/builder::builder::chat_1",
      messages: options.messages ?? [turn, reply],
    }));
    const view = render(<OpenClawMessage msg={reply} appearance="builder" />);
    return { bridge, reply, view };
  }

  afterEach(() => vi.unstubAllGlobals());

  it("hämtar förslaget en gång, öppnar ytan en gång och visar installationssätt", async () => {
    const fetchMock = stubProposalFetch();
    const { bridge, reply, view } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/chat_1\/component-proposals$/);
    expect(JSON.parse(String(init?.body))).toEqual({
      proposalId: "a-1", versionId: "version_1", customerRequest: question, action,
    });
    // Alinas förslag namnger sektionen att ersätta. Den exakta installationen
    // tar inte emot något sektionsnamn, så också det egna blocket är förlaga
    // tills kunden väljer "i stället för den befintliga sektionen".
    expect(within(dialog).queryByText("Verifierad installation")).toBeNull();
    expect(within(dialog).getAllByText("Förlaga som byggs om")).toHaveLength(2);
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Plats" }), { target: { value: "replace" } });
    expect(within(dialog).getByText("Verifierad installation")).toBeTruthy();
    expect(within(dialog).getByText("Förlaga som byggs om")).toBeTruthy();
    expect(within(dialog).getByText("Tre priskort")).toBeTruthy();
    expect(bridge.sendMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view.unmount();
    render(<OpenClawMessage msg={reply} appearance="builder" />);
    await screen.findByRole("button", { name: "Visa förslagen" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    [[verifiedItem, referenceItem], "Inget av dem"],
    [[referenceItem], "Avstå"],
  ])("skickar inget när kunden avstår (%#)", async (items, label) => {
    const fetchMock = stubProposalFetch(() => Response.json({ ok: true, proposal: proposal(items), base: null }));
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: label }));
    expect((await screen.findByRole("status")).textContent).toBe("Du avstod från förslagen. Inget ändrades.");
    expect(bridge.sendMessage).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skickar ett verifierat block som registerval med kvitto och kundens ord", async () => {
    stubProposalFetch();
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Sida" }), { target: { value: "/priser" } });
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Lägg in det här" })[0]);
    const registryChoice = {
      itemId: verifiedId, route: "/priser", section: "Priser",
      versionId: "version_1", filesRevision, planRevision, sourceRevision,
    } as const;
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(
      registryChoiceCustomerOrder(registryChoice),
      expect.objectContaining({ buildOrder: {
        originalCustomerPrompt: registryChoiceCustomerOrder(registryChoice),
        agentCustomerTurnId: "u-1", agentActionId: "a-1",
        registryChoice, registryAdviceReceipt: receipt, registryCustomerRequest: question,
      } }),
    );
    expect((await screen.findByRole("status")).textContent).toBe("Blockvalet skickades till byggmotorn.");
  });

  it("skickar ett referensblock med registryReference och serverns exakta ordertext", async () => {
    stubProposalFetch();
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Lägg in det här" })[1]);
    const registryReference = { itemId: referenceId, title: "Tre priskort", section: "Priser", route: "/", placement } as const;
    const prompt = registryReferenceCustomerOrder(registryReference);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(prompt, expect.objectContaining({ buildOrder: {
      originalCustomerPrompt: prompt, agentCustomerTurnId: "u-1", agentActionId: "a-1", registryReference,
    } }));
  });

  it("skickar kundens anpassning med ordern, och bygger då om även ett eget block som förlaga", async () => {
    stubProposalFetch(() => Response.json({
      ok: true, proposal: { ...proposal(), customization: "Tre nivåer" },
      base: { versionId: "version_1", filesRevision, planRevision, routes: ["/", "/priser"] },
    }));
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    const field = within(dialog).getByRole("textbox", { name: "Anpassa blocket" });
    // Alinas utkast står förifyllt; kunden skriver om det med egna ord.
    expect((field as HTMLTextAreaElement).value).toBe("Tre nivåer");
    fireEvent.change(field, { target: { value: '  Tre nivåer i blått,\n gult och "vitt"  ' } });
    expect(within(dialog).queryByText("Verifierad installation")).toBeNull();
    expect(within(dialog).getByRole("status").textContent).toContain("byggs också Sajtmaskins egna block om som förlaga");

    fireEvent.click(within(dialog).getAllByRole("button", { name: "Lägg in det här" })[0]);
    const registryReference = {
      itemId: verifiedId, title: "Prisdel med jämförelsekort", section: "Priser", route: "/", placement,
      customization: "Tre nivåer i blått, gult och 'vitt'",
    } as const;
    const prompt = registryReferenceCustomerOrder(registryReference);
    expect(prompt).toContain(`Anpassa blocket så här: "Tre nivåer i blått, gult och 'vitt'".`);
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(prompt, expect.objectContaining({ buildOrder: {
      originalCustomerPrompt: prompt, agentCustomerTurnId: "u-1", agentActionId: "a-1", registryReference,
    } }));
  });

  it("installerar ett eget block exakt när kunden lämnar Alinas utkast och plats orörda", async () => {
    stubProposalFetch(() => Response.json({
      ok: true, proposal: { ...proposal(), placement: { mode: "replace" }, customization: "Tre nivåer" },
      base: { versionId: "version_1", filesRevision, planRevision, routes: ["/", "/priser"] },
    }));
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Verifierad installation")).toBeTruthy();
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Lägg in det här" })[0]);
    const registryChoice = {
      itemId: verifiedId, route: "/", section: "Priser",
      versionId: "version_1", filesRevision, planRevision, sourceRevision,
    } as const;
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(
      registryChoiceCustomerOrder(registryChoice),
      expect.objectContaining({ buildOrder: expect.objectContaining({
        registryChoice, registryAdviceReceipt: receipt, registryCustomerRequest: question,
      }) }),
    );
  });

  it("låter kunden välja plats i listan och skickar den platsen", async () => {
    stubProposalFetch();
    const { bridge } = renderProposal();
    const dialog = await screen.findByRole("dialog");
    const select = within(dialog).getByRole("combobox", { name: "Plats" }) as HTMLSelectElement;
    expect(select.value).toBe("replace:Priser");
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "Där den passar bäst på sidan", "Överst på sidan", "Direkt efter sektionen ”Priser”",
      "I stället för sektionen ”Priser”", "Längst ner på sidan", "I stället för den befintliga sektionen",
    ]);
    fireEvent.change(select, { target: { value: "bottom" } });
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Lägg in det här" })[1]);
    const registryReference = {
      itemId: referenceId, title: "Tre priskort", section: "Priser", route: "/", placement: { mode: "bottom" },
    } as const;
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    expect(bridge.sendMessage).toHaveBeenCalledWith(
      registryReferenceCustomerOrder(registryReference),
      expect.objectContaining({ buildOrder: expect.objectContaining({ registryReference }) }),
    );
  });

  it("låter kunden peka ut platsen i förhandsvisningen utan att något skickas", async () => {
    stubProposalFetch();
    let finishPick: (value: ShadcnPlacementPickResult) => void = () => undefined;
    const picker = vi.fn(() => new Promise<ShadcnPlacementPickResult>((resolve) => { finishPick = resolve; }));
    const unpublish = publishPreviewPlacementPicker(picker);
    try {
      const { bridge } = renderProposal();
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Peka på sajten" }));
      // Rutan stängs medan kunden klickar i förhandsvisningen.
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(picker).toHaveBeenCalledWith({ title: "Välj block för priser" });

      await act(async () => finishPick({ placement: "after-hero", placementLabel: "Efter Hero", anchorSectionLabel: "Hero" }));
      const reopened = await screen.findByRole("dialog");
      expect((within(reopened).getByRole("combobox", { name: "Plats" }) as HTMLSelectElement).value).toBe("after:Hero");
      expect(bridge.sendMessage).not.toHaveBeenCalled();

      // Ett avbrutet pekande behåller platsen som stod.
      fireEvent.click(within(reopened).getByRole("button", { name: "Peka på sajten" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(async () => finishPick("aborted"));
      const again = await screen.findByRole("dialog");
      expect((within(again).getByRole("combobox", { name: "Plats" }) as HTMLSelectElement).value).toBe("after:Hero");
      expect(bridge.sendMessage).not.toHaveBeenCalled();
    } finally {
      unpublish();
    }
  });

  it("visar ingen peka-knapp och ingen rad för andra förslag när ytorna saknas", async () => {
    stubProposalFetch();
    renderProposal();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Peka på sajten" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Visa andra förslag" })).toBeNull();
  });

  it("låter ett förslag för en tidigare kundfråga vara utan att hämta något", () => {
    const fetchMock = stubProposalFetch();
    const turn = userTurn("u-1", question, "chat", { allowBuild: false });
    const reply = proposalReply("a-1", turn.id);
    const { bridge } = renderProposal({ reply, messages: [turn, reply, userTurn("u-2", "Tack, något annat.")] });
    expect(screen.getByRole("status").textContent).toContain("hör till en tidigare fråga");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("visar en hydrerad rad som skrivskyddad status utan hämtning", () => {
    const fetchMock = stubProposalFetch();
    renderProposal({ reply: proposalReply("a-1", "u-1", { hydrated: true }) });
    expect(screen.getByRole("status").textContent).toContain("Blockförslag visades här");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [() => Response.json({ ok: false, error: "stale_version" }, { status: 409 }), "Sajten har en nyare version"],
    [() => Response.json({ ok: false, error: "no_match" }), "Inget block i registren matchade"],
    [() => Response.json({ ok: false, error: "proposal_failed" }, { status: 500 }), "Förslagen gick inte att hämta"],
  ])("säger tydligt när förslaget inte går att visa (%#)", async (response, message) => {
    stubProposalFetch(response);
    const { bridge } = renderProposal();
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain(message));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bridge.sendMessage).not.toHaveBeenCalled();
  });

  it("ignorerar ett andra klick medan valet skickas", async () => {
    stubProposalFetch();
    let finish: (outcome: SendMessageOutcome) => void = () => undefined;
    const bridge = makeBridge({
      sendMessage: vi.fn(() => new Promise<SendMessageOutcome>((resolve) => { finish = resolve; })),
    });
    renderProposal({ bridge });
    const dialog = await screen.findByRole("dialog");
    const [first, second] = within(dialog).getAllByRole("button", { name: "Lägg in det här" });
    act(() => {
      fireEvent.click(first);
      fireEvent.click(second);
      fireEvent.click(first);
    });
    await waitFor(() => expect(bridge.sendMessage).toHaveBeenCalledTimes(1));
    await act(async () => finish({ status: "started", via: "stream" }));
    expect((await screen.findByRole("status")).textContent).toBe("Blockvalet skickades till byggmotorn.");
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
  });
});
