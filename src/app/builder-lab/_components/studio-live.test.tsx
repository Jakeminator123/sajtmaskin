import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OpenClawSendOptions } from "@/components/openclaw/useOpenClawChat";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import type { DeploymentHistoryRow } from "@/app/builder/useDeploymentHistory";
import { StudioAlinaCall } from "./studio-alina-call";
import { StudioBuildQueue } from "./studio-build-queue";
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
  VoiceRecorder: ({ onTranscript }: { onTranscript: (s: string) => void }) => (
    <button type="button" onClick={() => onTranscript("Hur ser min startsida ut?")}>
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
afterEach(() => vi.unstubAllGlobals());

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

it("keeps hosted voice private and blocks dispatch against a stale project scope", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
  render(<StudioAlinaCall chatId="other" mode="auto" onClose={() => {}} />);
  await screen.findByText(/kräver ett administratörskonto/);
  expect(screen.queryByTestId("alina")).toBeNull();
  fireEvent.click(screen.getByText("Tala"));
  expect(send).not.toHaveBeenCalled();
});

it("sends queued edits once and waits for a new confirmed version between them", async () => {
  const deliver = vi
    .fn()
    .mockResolvedValue({ status: "started", via: "stream" } satisfies SendMessageOutcome);
  const queue = (busy: boolean, readyVersion: string | null) => (
    <StudioBuildQueue busy={busy} readyVersion={readyVersion} sendMessage={deliver} />
  );
  const view = render(queue(true, null));
  fireEvent.click(screen.getByRole("button", { name: "Byggkö" }));
  const add = (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Nästa byggändring" }), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole("button", { name: "Lägg i kö" }));
  };
  add("Byt rubrik");
  add("Lägg till kontakt");
  expect(deliver).not.toHaveBeenCalled();
  view.rerender(queue(false, "v2"));
  await waitFor(() => expect(deliver.mock.calls).toEqual([["Byt rubrik"]]));
  view.rerender(queue(true, "v2"));
  view.rerender(queue(false, "v2"));
  expect(deliver).toHaveBeenCalledTimes(1);
  view.rerender(queue(false, "v3"));
  await waitFor(() => expect(deliver.mock.calls).toEqual([["Byt rubrik"], ["Lägg till kontakt"]]));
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
