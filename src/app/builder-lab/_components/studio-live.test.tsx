import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpenClawSendOptions } from "@/components/openclaw/useOpenClawChat";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import {
  clearMissionAwaitingResult,
  hasMissionAwaitingResult,
  markMissionAwaitingResult,
} from "@/lib/openclaw/agent-action-consent";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import type { DeploymentHistoryRow } from "@/app/builder/useDeploymentHistory";
import { StudioAlinaCall } from "./studio-alina-call";
import { StudioBuildQueue, type StudioQueueHandle } from "./studio-build-queue";
import { versionDeploymentUrl } from "./studio-version-comparison";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/components/builder/chat/sajtagent/SajtagentProvider", () => ({
  useSajtagent: () => ({
    available: true,
    messages: useOpenClawStore((s) => s.messages),
    isStreaming: false,
    send,
  }),
}));
vi.mock("@/components/avatar/alina-stage", () => ({
  AlinaStage: ({ reply }: { reply: { text: string } | null }) => (
    <div data-testid="alina">{reply?.text}</div>
  ),
}));
vi.mock("@/components/forms/voice-recorder", () => ({
  VoiceRecorder: ({
    onTranscript,
    disabled,
  }: {
    onTranscript: (s: string) => void;
    disabled: boolean;
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onTranscript("Hur ser min startsida ut?")}
    >
      Tala
    </button>
  ),
}));
beforeEach(() => {
  send.mockReset();
  useOpenClawStore.setState({
    scopeKey: "/builder::builder::abc",
    messages: [],
    isStreaming: false,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  clearMissionAwaitingResult();
});

it("uses the real transcript and only voices the accepted turn in the selected chat", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ enabled: true })));
  send.mockImplementation(async (text: string, options: OpenClawSendOptions) => {
    useOpenClawStore.setState({
      messages: [
        { id: "u", role: "user", content: text, timestamp: 1 },
        {
          id: "a",
          role: "assistant",
          content: "Den har en meny.",
          delivery: "complete",
          timestamp: 2,
        },
      ],
    });
    options.onDispatchAccepted?.();
  });
  render(<StudioAlinaCall chatId="abc" mode="agent" onClose={() => {}} />);
  await screen.findByTestId("alina");
  fireEvent.click(screen.getByText("Tala"));
  await waitFor(() => expect(screen.getByTestId("alina").textContent).toBe("Den har en meny."));
  expect(send).toHaveBeenCalledWith(
    "Hur ser min startsida ut?",
    expect.objectContaining({ alinaVoice: true, restrictBuild: true, allowBuild: false }),
  );
});

it("waits for voice configuration before accepting the first turn", async () => {
  const config = Promise.withResolvers<Response>();
  vi.stubGlobal(
    "fetch",
    vi.fn(() => config.promise),
  );
  render(<StudioAlinaCall chatId="abc" mode="auto" onClose={() => {}} />);
  const input = screen.getByRole("textbox", { name: "Meddelande till Alina" });
  const submit = screen.getByRole("button", { name: "Skicka till Alina" });
  fireEvent.change(input, { target: { value: "Hej Alina" } });
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByText("Tala"));
  expect(send).not.toHaveBeenCalled();
  config.resolve(Response.json({ enabled: true }));
  await screen.findByTestId("alina");
  fireEvent.click(submit);
  expect(send).toHaveBeenCalledWith("Hej Alina", expect.objectContaining({ alinaVoice: true }));
});

it("keeps the first phone conversation in chat and submits its brief once on an explicit order", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  useOpenClawStore.setState({ scopeKey: "/builder", messages: [] });
  const pending = Promise.withResolvers<boolean>();
  const create = vi.fn(() => pending.promise);
  const call = (mode: "auto" | "agent") => (
    <StudioAlinaCall chatId={null} mode={mode} createFirstBuild={create} onClose={() => {}} />
  );
  const view = render(call("auto"));
  await screen.findByText(/bild och röst är avstängda/);
  const input = screen.getByRole("textbox", { name: "Meddelande till Alina" });
  const submit = screen.getByRole("button", { name: "Skicka till Alina" });
  const say = async (text: string) => {
    fireEvent.change(input, { target: { value: text } });
    await act(async () => { fireEvent.click(submit); });
  };
  await say("hur är läget?");
  await say("En keramikateljé i Varberg");
  await say("Vi bör inte ta bort menyn.");
  await say("Jag funderar på om vi ska ta bort bokningen i förslaget.");
  await say("Skapa en projektplan för hemsidan.");
  await say("Gör det kortare");
  expect(send.mock.calls.map(([message]) => message)).toEqual([
    "hur är läget?", "En keramikateljé i Varberg", "Vi bör inte ta bort menyn.",
    "Jag funderar på om vi ska ta bort bokningen i förslaget.", "Skapa en projektplan för hemsidan.", "Gör det kortare",
  ]);
  expect(create).not.toHaveBeenCalled();
  act(() => useOpenClawStore.setState({ messages: [
    { id: "q", role: "user", content: "En keramikateljé i Varberg", timestamp: 1 },
    { id: "a", role: "assistant", content: "Ett galleri och en bokningssida.", delivery: "complete", timestamp: 2 },
  ] }));
  await say("Skapa en projektplan för hemsidan enligt vår diskussion.");
  await say("Kan du skapa ett utkast enligt vårt förslag?");
  expect(create).not.toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith("Kan du skapa ett utkast enligt vårt förslag?", expect.objectContaining({ restrictBuild: true }));
  view.rerender(call("agent"));
  await say("bygg den");
  expect(create).not.toHaveBeenCalled();
  expect(send).toHaveBeenLastCalledWith("bygg den", expect.objectContaining({ allowBuild: false, restrictBuild: true }));
  view.rerender(call("auto"));
  await say("bygg den, tack!");
  await say("bygg den, tack!");
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]).toEqual([expect.stringContaining("En keramikateljé i Varberg")]);
  expect(create.mock.calls[0]).toEqual([expect.stringContaining("Ett galleri och en bokningssida.")]);
  await act(async () => { pending.resolve(false); });
  expect(input).toHaveProperty("value", "bygg den, tack!");
  expect(screen.getByRole("alert").textContent).toContain("kunde inte starta");
});

it("asks what to build when the only previous exchange was a greeting", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ enabled: true })));
  useOpenClawStore.setState({ scopeKey: "/builder", messages: [
    { id: "q", role: "user", content: "Hur är läget?", timestamp: 1 },
    { id: "a", role: "assistant", content: "Hej! Vad vill du ha hjälp med?", delivery: "complete", timestamp: 2 },
  ] });
  const create = vi.fn().mockResolvedValue(true);
  render(<StudioAlinaCall chatId={null} mode="auto" createFirstBuild={create} onClose={() => {}} />);
  await screen.findByTestId("alina");
  fireEvent.change(screen.getByRole("textbox", { name: "Meddelande till Alina" }), { target: { value: "bygg den" } });
  fireEvent.click(screen.getByRole("button", { name: "Skicka till Alina" }));
  expect(screen.getByRole("alert").textContent).toContain("Vilken sajt");
  expect(create).not.toHaveBeenCalled();
});

it("keeps hosted voice private and blocks dispatch against a stale project scope", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
  render(<StudioAlinaCall chatId="other" mode="auto" onClose={() => {}} />);
  await screen.findByText(/kräver ett administratörskonto/);
  expect(screen.queryByTestId("alina")).toBeNull();
  fireEvent.click(screen.getByText("Tala"));
  expect(send).not.toHaveBeenCalled();
});

it("sends queued edits once and waits for a new confirmed version between them", async () => {
  const ref = createRef<StudioQueueHandle>();
  const deliver = vi
    .fn()
    .mockResolvedValue({ status: "started", via: "stream" } satisfies SendMessageOutcome);
  const queue = (busy: boolean, readyVersion: string | null) => (
    <StudioBuildQueue queueRef={ref} chatId="abc" busy={busy} readyVersion={readyVersion} sendMessage={deliver} />
  );
  const view = render(queue(true, null));
  const add = (text: string) => {
    act(() => { expect(ref.current?.add(text)).toBe(true); });
  };
  add("Byt rubrik");
  add("Lägg till kontakt");
  expect(deliver).not.toHaveBeenCalled();
  view.rerender(queue(false, "v2"));
  await waitFor(() => expect(deliver.mock.calls).toEqual([["Byt rubrik", undefined]]));
  view.rerender(queue(true, "v2"));
  view.rerender(queue(false, "v2"));
  expect(deliver).toHaveBeenCalledTimes(1);
  view.rerender(queue(false, "v3"));
  await waitFor(() => expect(deliver.mock.calls).toEqual([["Byt rubrik", undefined], ["Lägg till kontakt", undefined]]));
});

it("releases a pending agent repair only when the queued user build starts", async () => {
  const scope = useOpenClawStore.getState().scopeKey;
  const waitingAtDispatch: boolean[] = [];
  const deliver = vi.fn(async () => {
    waitingAtDispatch.push(hasMissionAwaitingResult(scope));
    return { status: "started", via: "stream" } satisfies SendMessageOutcome;
  });
  const ref = createRef<StudioQueueHandle>();
  const queue = render(<StudioBuildQueue queueRef={ref} chatId="abc" busy readyVersion={null} sendMessage={deliver} />);
  markMissionAwaitingResult("repair", scope);
  act(() => { expect(ref.current?.add("Byt rubrik")).toBe(true); });
  expect(hasMissionAwaitingResult(scope)).toBe(true);
  queue.rerender(<StudioBuildQueue queueRef={ref} chatId="abc" busy={false} readyVersion="v2" sendMessage={deliver} />);
  await waitFor(() => expect(waitingAtDispatch).toEqual([false]));
});

it.each([
  { status: "started", via: "stream" },
  { status: "settled", as: "f3_deterministic_release" },
] as const)("lets the user continue on the same version after $status without duplicating the sent turn", async (outcome) => {
  const ref = createRef<StudioQueueHandle>();
  const sendBuild = vi.fn().mockResolvedValue(outcome);
  const queue = (busy: boolean, version: string | null) => (
    <StudioBuildQueue queueRef={ref} chatId="abc" busy={busy} readyVersion={version} sendMessage={sendBuild} />
  );
  const view = render(queue(true, null));
  act(() => {
    ref.current?.add("Byt rubrik");
    ref.current?.add("Flytta sidfoten", { planMode: true });
  });
  view.rerender(queue(false, "v1"));
  const resume = await screen.findByRole("button", { name: "Fortsätt på vald version" });
  expect(sendBuild).toHaveBeenCalledTimes(1);
  fireEvent.click(resume);
  await waitFor(() => expect(sendBuild.mock.calls).toEqual([["Byt rubrik", undefined], ["Flytta sidfoten", { planMode: true }]]));
});

it("treats a spoken request according to the currently selected mode", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ enabled: true })));
  const build = vi.fn(() => true);
  const call = (mode: "auto" | "agent") => <StudioAlinaCall chatId="abc" mode={mode} onClose={() => {}} submitUserBuild={build} />;
  const view = render(call("auto"));
  await screen.findByTestId("alina");
  const input = screen.getByRole("textbox", { name: "Meddelande till Alina" });
  fireEvent.change(input, { target: { value: "Byt rubriken till Välkommen" } });
  view.rerender(call("agent"));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Skicka till Alina" })); });
  expect(build).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith("Byt rubriken till Välkommen", expect.objectContaining({ restrictBuild: true, allowBuild: false }));
  view.rerender(call("auto"));
  fireEvent.click(screen.getByRole("button", { name: "Skicka till Alina" }));
  expect(build).toHaveBeenCalledWith("abc", "Byt rubriken till Välkommen");
});

it("uses only the deployment address for the requested chat and version in visual comparisons", () => {
  const row = {
    chatId: "abc",
    versionId: "v2",
    status: "ready",
    url: "https://current.example",
    providerUrl: "build-123.vercel.app",
  } as DeploymentHistoryRow;
  expect(versionDeploymentUrl([row], "abc", "v2")).toBe("https://build-123.vercel.app");
  expect(versionDeploymentUrl([row], "other", "v2")).toBeNull();
  expect(versionDeploymentUrl([row], "abc", "v1")).toBeNull();
  expect(versionDeploymentUrl([{ ...row, providerUrl: null }], "abc", "v2")).toBeNull();
});
