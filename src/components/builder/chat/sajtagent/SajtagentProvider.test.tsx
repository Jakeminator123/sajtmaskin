import { OpenClawMessage } from "@/components/openclaw/OpenClawMessage";
import { BUILDER_VERSION_SAVED_EVENT, type BuilderVersionSavedDetail } from "@/lib/builder/builder-version-saved-event";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revokeOpenClawBuildConsent, useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import {
  claimMissionAction,
  hasMissionAwaitingResult,
  markMissionAwaitingResult,
  resetAgentMissionLedgerForTests,
} from "@/lib/openclaw/agent-action-consent";
import { OPENCLAW_SURFACE_BODY_ATTR } from "@/lib/openclaw/surface-flag";
import { hydrateAgentHistory, resetAgentHistoryForTests, toPersistedPayload } from "@/lib/openclaw/agent-history";
import { buildUnifiedTimeline } from "@/lib/builder/unified-timeline";
import type { ChatMessage } from "@/lib/builder/types";
import customerOrders from "@/lib/gen/eval/fixtures/byggkvalitet/data.json";
import type { FrozenOrderVersion } from "@/lib/gen/eval/customer-order-fixtures";
import { SajtagentProvider, useSajtagent } from "./SajtagentProvider";

const fetchMock = vi.fn();

function Probe({ onValue, onAgent }: { onValue: (available: boolean) => void; onAgent: (agent: ReturnType<typeof useSajtagent>) => void }) {
  const value = useSajtagent();
  onValue(Boolean(value?.available));
  onAgent(value);
  return null;
}

type ProviderProps = {
  chatId: string | null;
  lastBuilderMessageId?: string | null;
  builderMessageCount?: number;
  activeVersionId: string | null;
  activeVersionStatus: string | null;
  activeVersionRepairObservation?: { postBuildRepairPending: boolean };
  isAnyStreaming: boolean;
  digestEnabled: boolean;
};

function saveBuild(
  versionId: string,
  origin?: Pick<BuilderVersionSavedDetail, "actionId" | "turnId" | "baseVersionId" | "changeNotApplied" | "outcomeId">,
) {
  act(() => window.dispatchEvent(new CustomEvent(BUILDER_VERSION_SAVED_EVENT, {
    detail: { chatId: "chat_1", versionId, ...origin },
  })));
}

function renderProvider(
  chatId: string | null = "chat_1",
  overrides: Partial<ProviderProps> = {},
) {
  const seen: boolean[] = [];
  let agent: ReturnType<typeof useSajtagent> = null;
  const build = (props: ProviderProps) => (
    <SajtagentProvider
      chatId={props.chatId}
      lastBuilderMessageId={props.lastBuilderMessageId}
      builderMessageCount={props.builderMessageCount}
      activeVersionId={props.activeVersionId}
      activeVersionStatus={props.activeVersionStatus}
      activeVersionRepairObservation={props.activeVersionRepairObservation}
      activeVersionIsLatest
      isAnyStreaming={props.isAnyStreaming}
      digestEnabled={props.digestEnabled}
    >
      <Probe onValue={(available) => seen.push(available)} onAgent={(value) => { agent = value; }} />
    </SajtagentProvider>
  );
  const initial: ProviderProps = {
    chatId,
    activeVersionId: "v1",
    activeVersionStatus: null,
    isAnyStreaming: false,
    digestEnabled: false,
    ...overrides,
  };
  const utils = render(build(initial));
  return {
    ...utils,
    seen,
    currentAgent: () => agent,
    rerenderWith: (next: Partial<ProviderProps>) =>
      utils.rerender(build({ ...initial, ...next })),
  };
}

function acceptedAgentResponse() {
  return new Response('data: {"choices":[{"delta":{"content":"Versionen är sparad."}}]}\n\ndata: [DONE]\n\n', {
    headers: { "Content-Type": "text/event-stream" },
  });
}

function healthOkFetch(chatCalls: string[]) {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/openclaw/health")) {
      return new Response(
        JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/agent-messages")) {
      return new Response(JSON.stringify({ messages: [] }), { status: 200 });
    }
    if (url === "/api/openclaw/chat") {
      chatCalls.push(String(init?.body ?? ""));
      return acceptedAgentResponse();
    }
    return new Response("{}", { status: 200 });
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.body.removeAttribute(OPENCLAW_SURFACE_BODY_ATTR);
  resetAgentHistoryForTests();
  resetAgentMissionLedgerForTests();
  act(() => {
    useOpenClawStore.setState({
      messages: [],
      isStreaming: false,
      editEnabled: false,
      debugEnabled: false,
      powersOn: false,
      grantedPowers: [],
      armedMandate: null,
      armedContinuation: null,
      // Root-layoutens OpenClawChat har redan satt scopen till chatten.
      scopeKey: "/builder::builder::chat_1",
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SajtagentProvider — anrop bara när ytan finns", () => {
  it("cancels StrictMode's discarded check and aborts the live request plus timers on unmount", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock.mockImplementation(() => new Promise(() => {}));
      const view = render(<StrictMode>
        <SajtagentProvider chatId="chat_1" activeVersionId="v1" activeVersionStatus={null}
          activeVersionIsLatest isAnyStreaming={false} digestEnabled={false}>
          <Probe onValue={() => {}} onAgent={() => {}} />
        </SajtagentProvider>
      </StrictMode>);
      await act(async () => { await Promise.resolve(); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
      expect(signal.aborted).toBe(false);
      view.unmount();
      expect(signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // MATBYGGE 2026-12-10: innan health svarat var läget «disabled», och komposern
  // sa «Alina finns inte här» i cirka 3 s vid återbesöket.
  it("är pending från första renderingen tills första health-svaret kommer", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    let answer: (response: Response) => void = () => {};
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith("/api/openclaw/health")
        ? new Promise<Response>((resolve) => { answer = resolve; })
        : Promise.resolve(new Response(JSON.stringify({ messages: [] }), { status: 200 })));
    const view = renderProvider();
    expect(view.currentAgent()?.healthStatus).toBe("pending");

    await act(async () => { await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(view.currentAgent()?.configured).toBe(true);
    expect(view.currentAgent()?.healthStatus).toBe("pending");

    await act(async () => {
      answer(new Response(JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true }), { status: 200 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(view.currentAgent()?.healthStatus).toBe("ready"));
    view.unmount();
  });

  it("säger disabled först när sidan visat att ytan saknas, utan anrop", async () => {
    const view = renderProvider();
    expect(view.currentAgent()?.healthStatus).toBe("pending");
    await act(async () => { await Promise.resolve(); });
    expect(view.currentAgent()?.healthStatus).toBe("disabled");
    expect(view.currentAgent()?.configured).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    view.unmount();
  });

  it.each([
    [502, "unhealthy", "auth_failed"],
    [200, "unhealthy", "ready"],
    [200, "ok", "auth_failed"],
  ])("does not grant availability or edit powers for HTTP %i %s/%s", async (status, state, readiness) => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      surfaceEnabled: true, status: state, readiness, editEnabled: true, debugEnabled: true,
    }), { status }));
    const view = renderProvider();
    await act(async () => { await Promise.resolve(); });
    expect(view.seen.at(-1)).toBe(false);
    expect(useOpenClawStore.getState().editEnabled).toBe(false);
    expect(useOpenClawStore.getState().debugEnabled).toBe(false);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/agent-messages"))).toBe(false);
    view.unmount();
  });

  it("retries an unavailable gateway only twice and cancels further work on unmount", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock.mockRejectedValue(new TypeError("network unavailable"));
      const view = renderProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(view.seen.at(-1)).toBe(false);
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // De automatiska försöken är få med flit. Komposern säger «försök igen om
  // en stund», och det måste gå utan att ladda om sidan.
  it("ger användaren en ny koll när de automatiska försöken tagit slut", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock.mockRejectedValue(new TypeError("network unavailable"));
      const view = renderProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(view.currentAgent()?.healthStatus).toBe("unavailable");

      fetchMock.mockImplementation(healthOkFetch([]));
      act(() => view.currentAgent()?.recheckHealth?.());
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(view.seen.at(-1)).toBe(true);
      expect(view.currentAgent()?.healthStatus).toBe("ready");

      // En frisk agent kollas inte om: ingen bakgrundspollning via knappen.
      const healthCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/openclaw/health")).length;
      const before = healthCalls();
      act(() => view.currentAgent()?.recheckHealth?.());
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(healthCalls()).toBe(before);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  // «Kollar» och nästa «otillgänglig» kan landa i samma rendering (felet
  // kommer direkt). Knappen ska gå att trycka på igen efter varje omgång.
  it("går att försöka igen flera gånger när varje koll misslyckas direkt", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock.mockRejectedValue(new TypeError("network unavailable"));
      const view = renderProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      for (const expected of [6, 9]) {
        act(() => view.currentAgent()?.recheckHealth?.());
        await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
        expect(fetchMock).toHaveBeenCalledTimes(expected);
        expect(view.currentAgent()?.healthStatus).toBe("unavailable");
      }
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("kollar om en otillgänglig agent när fliken blir synlig igen", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock.mockRejectedValue(new TypeError("network unavailable"));
      const view = renderProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(view.seen.at(-1)).toBe(false);

      fetchMock.mockImplementation(healthOkFetch([]));
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(view.seen.at(-1)).toBe(true);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("säger till när den sparade historiken är inläst", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    let releaseHistory: () => void = () => {};
    const base = healthOkFetch([]);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/agent-messages")) {
        await new Promise<void>((resolve) => { releaseHistory = resolve; });
      }
      return base(input, init);
    });
    const view = renderProvider();
    await waitFor(() => expect(view.seen.at(-1)).toBe(true));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/agent-messages"))).toBe(true));
    expect(view.currentAgent()?.historyReady).toBe(false);
    await act(async () => { releaseHistory(); });
    await waitFor(() => expect(view.currentAgent()?.historyReady).toBe(true));
    view.unmount();
  });

  it("recovers after one failed readiness check without requiring a remount", async () => {
    vi.useFakeTimers();
    try {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      fetchMock
        .mockRejectedValueOnce(new TypeError("temporary network failure"))
        .mockImplementation(healthOkFetch([]));
      const view = renderProvider();
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(view.seen.at(-1)).toBe(true);
      expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/api/openclaw/health"))).toHaveLength(2);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("gör inga anrop alls på en deploy utan OpenClaw-yta", async () => {
    const { seen } = renderProvider();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(seen.at(-1)).toBe(false);
  });

  it("frågar health först och hämtar historik och befogenheter när ytan bekräftats", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: true, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.startsWith("/api/openclaw/powers")) {
        return new Response(
          JSON.stringify({ powersOn: true, granted: ["armed_autonomy"], persisted: true }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]));
      expect(urls.some((url) => url.includes("/agent-messages"))).toBe(true);
      expect(urls.some((url) => url.startsWith("/api/openclaw/powers"))).toBe(true);
    });
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    // Health är alltid först; historik och befogenheter kommer efter svaret.
    expect(urls[0]).toBe("/api/openclaw/health");
    expect(useOpenClawStore.getState().editEnabled).toBe(true);
  });

  it("håller kvar read_files på ursprungsversionen när en annan version väljs under läsningen", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    let release!: () => void;
    const waitForRead = new Promise<void>((resolve) => { release = resolve; });
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.includes("/files")) {
        expect(url).toContain("versionId=v1");
        await waitForRead;
        return new Response(
          JSON.stringify({
            versionId: "v1",
            filesRevision: "rev-v1",
            files: [
              { name: "app/page.tsx", content: "export default function Page() {}" },
              { name: "app/layout.tsx", content: "layout" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen, rerenderWith } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1",
        role: "user",
        content: "Vad gör startsidan?",
        timestamp: Date.now(),
        kind: "chat",
      });
      useOpenClawStore.getState().addMessage({
        id: "a1",
        role: "assistant",
        timestamp: Date.now(),
        kind: "chat",
        content: [
          "Jag tittar i app/page.tsx.",
          "<openclaw-action>",
          JSON.stringify({ type: "read_files", paths: ["app/page.tsx", "nope.tsx"] }),
          "</openclaw-action>",
        ].join("\n"),
      });
    });

    await waitFor(() => expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/files"))).toBe(true));
    rerenderWith({ activeVersionId: "v2" });
    await act(async () => release());
    await waitFor(() => {
      const turn = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Filinnehåll]"));
      expect(turn?.kind).toBe("internal");
      expect(turn?.content).toContain("--- app/page.tsx ---\nexport default function Page() {}");
      expect(turn?.content).toContain("Filer som inte finns i versionen: nope.tsx.");
    });
    await waitFor(() => expect(chatCalls.length).toBe(1));
    expect(JSON.parse(chatCalls[0]).context).toMatchObject({ activeVersionId: "v1", expectedFilesRevision: "rev-v1" });
    expect(useOpenClawStore.getState().messages.at(-1)?.originatingTurnId).toBe("u1");

    // Samma svar igen (omrendering) → ingen ny hämtning, ingen ny tur.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const fileFetches = fetchMock.mock.calls.filter((call) => String(call[0]).includes("/files"));
    expect(fileFetches).toHaveLength(1);
    expect(chatCalls).toHaveLength(1);
  });

  it.each([
    ["bilder", 200, { success: true, images: [{ label: "Del 1 av 1", url: "data:image/jpeg;base64,c2lkYQ==" }], note: "Hela sidan." },
      { route: "/om-oss", viewport: "mobile", images: [{ label: "Del 1 av 1", url: "data:image/jpeg;base64,c2lkYQ==" }], note: "Hela sidan." }],
    ["ett fel", 503, { success: false, error: "Inspektorn är av." },
      { route: "/om-oss", viewport: "mobile", images: [], note: "Ingen bild: bildtagningen svarade inte (Inspektorn är av.)." }],
  ])("ALINABILD: view_page låter inspektörens rutt ta bilden och skickar en intern sidbildstur (%s), en gång och utan filhämtning", async (_case, status, captureAnswer, expectedTask) => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const captureBodies: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      if (url === "/api/inspector-capture") {
        captureBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify(captureAnswer), { status });
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1", role: "user", content: "Hur ser om oss-sidan ut i mobilen?", timestamp: Date.now(), kind: "chat",
      });
      useOpenClawStore.getState().addMessage({
        id: "a1", role: "assistant", timestamp: Date.now(), kind: "chat",
        content: [
          "Jag tittar på sidan.",
          "<openclaw-action>",
          JSON.stringify({ type: "view_page", route: "/om-oss", viewport: "mobile" }),
          "</openclaw-action>",
        ].join("\n"),
      });
    });

    await waitFor(() => expect(chatCalls.length).toBe(1));
    expect(captureBodies.map((value) => JSON.parse(value))).toEqual([
      { mode: "page", chatId: "chat_1", versionId: "v1", route: "/om-oss", viewport: "mobile" },
    ]);
    const body = JSON.parse(chatCalls[0]);
    // Bara sidbilden: markeringens bild och bilagor följer inte med den interna turen.
    expect(body.readTask).toEqual({ pageView: expectedTask });
    expect(body.context).toMatchObject({ chatId: "chat_1", activeVersionId: "v1" });
    const turn = useOpenClawStore.getState().messages.find((message) => message.content.startsWith("[Sidbild]"));
    expect(turn?.kind).toBe("internal");
    expect(turn?.content).toContain("/om-oss");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(chatCalls).toHaveLength(1);
    expect(captureBodies).toHaveLength(1);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/files"))).toBe(false);
  });

  it("ALINABILD: view_page vid taket får sidbildens eget besked, inte filläsningens, och ingen bild tas", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    let captures = 0;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      if (url === "/api/inspector-capture") {
        captures += 1;
        return new Response(JSON.stringify({ success: true, images: [], note: "Ingen bild." }), { status: 200 });
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1", role: "user", content: "Hur ser sidorna ut?", timestamp: Date.now(), kind: "chat",
      });
    });
    const askForPage = (id: string) => act(() => {
      useOpenClawStore.getState().addMessage({
        id, role: "assistant", timestamp: Date.now(), kind: "chat",
        content: ["Jag tittar.", "<openclaw-action>", JSON.stringify({ type: "view_page", route: "/om-oss" }), "</openclaw-action>"].join("\n"),
      });
    });
    for (const [index, id] of ["a1", "a2", "a3"].entries()) {
      askForPage(id);
      await waitFor(() => expect(chatCalls.length).toBe(index + 1));
    }
    askForPage("a4");
    await waitFor(() => expect(chatCalls.length).toBe(4));
    expect(captures).toBe(3);
    const limit = JSON.parse(chatCalls[3]).messages.at(-1) as { content: string };
    expect(limit.content.startsWith("[Sidbild]")).toBe(true);
    expect(limit.content).toContain("ingen ny bild togs");
    expect(limit.content).not.toContain("läsrundor");
    expect(JSON.parse(chatCalls[3]).readTask).toBeUndefined();
  });

  it("H11: search_code söker i samma ägarverifierade filer som read_files och svarar med sökväg:rad", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const fileUrls: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.includes("/files")) {
        fileUrls.push(url);
        return new Response(
          JSON.stringify({
            versionId: "v1",
            filesRevision: "rev-v1",
            files: [
              { name: "app/page.tsx", content: "export default function Page() {}" },
              { name: "components/contact.tsx", content: "<section>\n  <h2>Öppettider</h2>\n</section>" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1",
        role: "user",
        content: "Var står öppettiderna?",
        timestamp: Date.now(),
        kind: "chat",
      });
      useOpenClawStore.getState().addMessage({
        id: "a1",
        role: "assistant",
        timestamp: Date.now(),
        kind: "chat",
        content: [
          "Jag söker i koden.",
          "<openclaw-action>",
          JSON.stringify({ type: "search_code", query: "öppettider" }),
          "</openclaw-action>",
        ].join("\n"),
      });
    });

    await waitFor(() => {
      const turn = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Filinnehåll] Kodsökning"));
      expect(turn?.kind).toBe("internal");
      expect(turn?.content).toContain("components/contact.tsx:2: <h2>Öppettider</h2>");
    });
    // Samma filer-API, samma version och revision som read_files; ingen annan källa.
    expect(fileUrls).toHaveLength(1);
    expect(fileUrls[0]).toContain("versionId=v1");
    await waitFor(() => expect(chatCalls.length).toBe(1));
    expect(JSON.parse(chatCalls[0]).context).toMatchObject({ activeVersionId: "v1", expectedFilesRevision: "rev-v1" });
  });

  it("söker i registren åt agenten och svarar med en intern tur med träffarna", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const searchBodies: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.endsWith("/component-search")) {
        searchBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({
          ok: true,
          results: [{
            query: "bar chart",
            hits: [{ id: "@shadcn/chart-bar-default", title: "Chart Bar Default", category: "charts", installMode: "reference" }],
          }],
        }), { status: 200 });
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1",
        role: "user",
        content: "Jag vill ha en graf med tre staplar i blått, gult och vitt",
        timestamp: Date.now(),
        kind: "chat",
      });
      useOpenClawStore.getState().addMessage({
        id: "a1",
        role: "assistant",
        timestamp: Date.now(),
        kind: "chat",
        content: [
          "Jag letar efter stapeldiagram i registren.",
          "<openclaw-action>",
          JSON.stringify({ type: "search_components", queries: ["bar chart"] }),
          "</openclaw-action>",
        ].join("\n"),
      });
    });

    await waitFor(() => {
      const turn = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Registerträffar]"));
      expect(turn?.kind).toBe("internal");
      expect(turn?.content).toContain("- @shadcn/chart-bar-default | Chart Bar Default | charts | förlaga som byggs om");
    });
    expect(searchBodies).toEqual([JSON.stringify({ queries: ["bar chart"] })]);
    await waitFor(() => expect(chatCalls.length).toBe(1));
    // Träffturen hör till kundens fråga, så ett senare förslag binds till den.
    expect(useOpenClawStore.getState().messages.at(-1)?.originatingTurnId).toBe("u1");
    // Ingen filläsning: sökningen går bara mot katalogen.
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/files"))).toBe(false);

    // Samma svar igen (omrendering) → ingen ny sökning, ingen ny tur.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(searchBodies).toHaveLength(1);
    expect(chatCalls).toHaveLength(1);
  });

  it("söker i registerkatalogen åt agenten och svarar med en intern tur", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const directoryBodies: string[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.endsWith("/registry-directory")) {
        directoryBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({
          ok: true,
          search: {
            totalRegistries: 653, totalItems: 187_302, enabled: ["@shadcn", "@shadcnblocks"],
            results: [{ query: "animated text", hits: [
              { name: "@magicui", description: "Animated components.", itemCount: 258, health: "healthy", enabled: false },
            ] }],
          },
        }), { status: 200 });
      }
      if (url === "/api/openclaw/chat") {
        chatCalls.push(String(init?.body ?? ""));
        return new Response("", { status: 503 });
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1", role: "user", content: "Finns det något bibliotek med animerade rubriker?", timestamp: Date.now(), kind: "chat",
      });
      useOpenClawStore.getState().addMessage({
        id: "a1",
        role: "assistant",
        timestamp: Date.now(),
        kind: "chat",
        content: [
          "Jag tittar i registerkatalogen.",
          "<openclaw-action>",
          JSON.stringify({ type: "search_registries", queries: ["animated text"] }),
          "</openclaw-action>",
        ].join("\n"),
      });
    });

    await waitFor(() => {
      const turn = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Registerkatalog]"));
      expect(turn?.kind).toBe("internal");
      expect(turn?.content).toContain("- @magicui | inte påslaget | 258 poster | «Animated components.»");
    });
    expect(directoryBodies).toEqual([JSON.stringify({ queries: ["animated text"] })]);
    await waitFor(() => expect(chatCalls.length).toBe(1));
    expect(useOpenClawStore.getState().messages.at(-1)?.originatingTurnId).toBe("u1");
    // Bara katalogen: ingen filläsning och ingen blocksökning.
    expect(fetchMock.mock.calls.some((call) => /\/files|\/component-search/u.test(String(call[0])))).toBe(false);
  });

  it("väcker en digest bara efter ett sparat byggresultat", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    fetchMock.mockImplementation(healthOkFetch(chatCalls));

    const { seen, rerenderWith } = renderProvider("chat_1", {
      digestEnabled: true,
      activeVersionStatus: "ready",
    });
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    // Sidladdning / navigering: terminal version utan ström → ingen digest.
    rerenderWith({ activeVersionId: "v2", activeVersionStatus: "ready", digestEnabled: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(chatCalls).toHaveLength(0);

    // En ström som lämnar versionen orörd (plan, motfråga, avslag) → ingen digest.
    rerenderWith({ activeVersionId: "v2", activeVersionStatus: "verifying", isAnyStreaming: true, digestEnabled: true });
    rerenderWith({ activeVersionId: "v2", activeVersionStatus: "ready", isAnyStreaming: false, digestEnabled: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(chatCalls).toHaveLength(0);

    // En ström som gav en ny version → exakt en digest, som intern tur.
    rerenderWith({ activeVersionId: "v2", activeVersionStatus: "generating", isAnyStreaming: true, digestEnabled: true });
    rerenderWith({ activeVersionId: "v3", activeVersionStatus: "ready", isAnyStreaming: false,
      digestEnabled: true, lastBuilderMessageId: "build-v3", builderMessageCount: 4 });
    saveBuild("v3");
    await waitFor(() => expect(chatCalls).toHaveLength(1));
    expect(useOpenClawStore.getState().messages.slice(-2).map((row) =>
      [row.role, row.anchorBuilderMessageId, row.anchorBuilderMessageIndex],
    )).toEqual([["user", "build-v3", 4], ["assistant", "build-v3", 4]]);
    const digest = useOpenClawStore
      .getState()
      .messages.find((message) => message.content.startsWith("[Byggresultat]"));
    expect(digest?.kind).toBe("internal");
    expect(digest?.content).toContain("status: ready");

    // Samma version igen (omrendering, navigering fram och tillbaka) → ingen ny.
    rerenderWith({ activeVersionId: "v3", activeVersionStatus: "ready", isAnyStreaming: false, digestEnabled: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(chatCalls).toHaveLength(1);
  });

  // Orkestrering (ägarbeslut 2026-11-20): bygget som agenten själv startade
  // för uppdraget vidare; användarens eget bygge ger bara ett besked.
  describe("byggresultat inom ett uppdrag", () => {
    const scopeKey = "/builder::builder::chat_1";

    function editEnabledFetch(chatCalls: string[]) {
      const base = healthOkFetch(chatCalls);
      return async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/api/openclaw/health")) {
          return new Response(
            JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: true, debugEnabled: false }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return base(input, init);
      };
    }

    async function mountWithMission(
      digestEnabled: boolean,
      verified = true,
      pendingChecks = 0,
    ) {
      document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
      const chatCalls: string[] = [];
      const fallback = editEnabledFetch(chatCalls);
      const readRepair = vi.fn(() => {
        const versionId = "v2";
        if (pendingChecks-- > 0) return Response.json({ agentRepair: { status: "pending", versionId } });
        return Response.json({ agentRepair: verified
          ? { status: "verified", versionId, filesRevision: "rev-v2", diagnosis: "Typecheck saknar signalpanelen." }
          : { status: "unavailable", versionId },
        });
      });
      fetchMock.mockImplementation((input, init) => String(input).includes("agentRepairVersionId=v2")
        ? readRepair()
        : fallback(input, init));
      const utils = renderProvider("chat_1", { digestEnabled, activeVersionStatus: "ready" });
      await waitFor(() => expect(utils.seen.at(-1)).toBe(true));
      act(() => {
        useOpenClawStore.setState({
          powersOn: true,
          grantedPowers: ["armed_autonomy"],
          messages: [
            { id: "u-mission", role: "user", kind: "chat", content: "Gör om kontaktsidan", timestamp: Date.now(), allowBuild: true },
            { id: "a-mission", role: "assistant", kind: "chat", content: "Jag startar bygget.", timestamp: Date.now(), delivery: "complete" },
          ],
        });
      });
      return { ...utils, chatCalls, readRepair };
    }

    function buildFinishes(
      rerenderWith: (next: Partial<ProviderProps>) => void,
      digestEnabled: boolean,
      status = "failed",
      origin?: Pick<BuilderVersionSavedDetail, "actionId" | "turnId" | "baseVersionId">,
    ) {
      rerenderWith({ activeVersionId: "v1", activeVersionStatus: "generating", isAnyStreaming: true, digestEnabled });
      rerenderWith({ activeVersionId: "v2", activeVersionStatus: status, isAnyStreaming: false, digestEnabled });
      saveBuild("v2", origin);
    }

    it("ger verifierad reparation med aktuell revision även när kommentaren efter bygget är avstängd", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(false);
      expect(claimMissionAction("u-mission", "u-mission")).toBe(true);
      markMissionAwaitingResult("u-mission", scopeKey, undefined, "a-mission");

      buildFinishes(rerenderWith, false, "failed", { actionId: "a-mission", turnId: "u-mission" });

      await waitFor(() => expect(chatCalls).toHaveLength(1));
      const digest = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Byggresultat]"));
      expect(digest).toMatchObject({ kind: "internal", allowBuild: true, missionTurnId: "u-mission" });
      expect(digest?.content).toContain("status: failed");
      expect(digest?.content).toContain("request_repair");
      expect(digest?.content).toContain("[Verifierad diagnos]\nTypecheck saknar signalpanelen.");
      expect(digest?.postBuildRepair).toEqual({
        chatId: "chat_1", versionId: "v2", filesRevision: "rev-v2",
        diagnosis: "Typecheck saknar signalpanelen.", baseActionId: "a-mission",
      });
      // Servern får samma besked som kortet: åtgärden i svaret körs direkt.
      expect(JSON.parse(chatCalls[0])).toMatchObject({ buildConsent: true, repairOnly: true });
    });

    it("bevarar samma kundtur när verifierarens slutbesked når klienten före sparad diagnos", async () => {
      const { rerenderWith, chatCalls, readRepair } = await mountWithMission(false, true, 1);
      expect(claimMissionAction("u-mission", "u-mission")).toBe(true);
      markMissionAwaitingResult("u-mission", scopeKey, undefined, "a-mission");

      vi.useFakeTimers();
      try {
        await act(async () => buildFinishes(rerenderWith, false, "failed", { actionId: "a-mission", turnId: "u-mission" }));
        expect(readRepair).toHaveBeenCalledTimes(1);
        expect(hasMissionAwaitingResult(scopeKey)).toBe(true);
        expect(chatCalls).toHaveLength(0);

        await act(async () => vi.advanceTimersByTimeAsync(3_100));
        expect(readRepair).toHaveBeenCalledTimes(2);
        expect(chatCalls).toHaveLength(1);
        const request = JSON.parse(chatCalls[0]);
        expect(request).toMatchObject({ buildConsent: true, repairOnly: true });
        expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
          postBuildRepair: expect.objectContaining({ versionId: "v2", filesRevision: "rev-v2", baseActionId: "a-mission" }),
        }));
        expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["samma kundtur", "ny kundtur", "omladdad historik"])("väntar in hållbar verifiering efter fast omprov för %s", async (turn) => {
      const { rerenderWith, chatCalls, readRepair, unmount } = await mountWithMission(false, true, 5);
      const origin = { actionId: "a-mission", turnId: "u-mission" };
      expect(claimMissionAction(origin.turnId, origin.turnId)).toBe(true);
      markMissionAwaitingResult(origin.turnId, scopeKey, undefined, origin.actionId);

      vi.useFakeTimers();
      try {
        await act(async () => {
          buildFinishes(rerenderWith, false, "failed", origin);
          rerenderWith({
            activeVersionId: "v2", activeVersionStatus: "failed",
            activeVersionRepairObservation: { postBuildRepairPending: true },
          });
        });
        for (let retry = 0; retry < 5; retry += 1) {
          await act(async () => vi.advanceTimersByTimeAsync(3_100));
        }
        await act(async () => vi.advanceTimersByTimeAsync(150_000));
        expect(readRepair).toHaveBeenCalledTimes(5);
        expect(chatCalls).toHaveLength(0);
        expect(hasMissionAwaitingResult(scopeKey)).toBe(true);

        if (turn === "ny kundtur") {
          act(() => useOpenClawStore.getState().addMessage({
            id: "new-customer", role: "user", kind: "chat", content: "Visa kontaktuppgifterna.",
            timestamp: Date.now(), allowBuild: true,
          }));
        }
        const terminal = {
          activeVersionId: "v2", activeVersionStatus: "failed",
          activeVersionRepairObservation: { postBuildRepairPending: false },
        };
        if (turn === "omladdad historik") {
          unmount();
          resetAgentMissionLedgerForTests();
          await act(async () => {
            useOpenClawStore.setState((state) => ({
              messages: state.messages.map((message) => ({ ...message, hydrated: true })),
            }));
            renderProvider("chat_1", terminal);
          });
        } else {
          await act(async () => rerenderWith(terminal));
        }

        if (turn === "samma kundtur") {
          expect(readRepair).toHaveBeenCalledTimes(6);
          expect(chatCalls).toHaveLength(1);
          expect(JSON.parse(chatCalls[0])).toMatchObject({ buildConsent: true, repairOnly: true });
          expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
            postBuildRepair: expect.objectContaining({ versionId: "v2", filesRevision: "rev-v2", baseActionId: origin.actionId }),
          }));
          saveBuild("v2", origin);
          expect(chatCalls).toHaveLength(1);
        } else {
          expect(readRepair).toHaveBeenCalledTimes(5);
          expect(chatCalls).toHaveLength(0);
        }
        expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([true, false])("läser om diagnosen efter hämtfel med oförändrad versionsstatus (verifierad: %s)", async (verified) => {
      const { rerenderWith, chatCalls, readRepair } = await mountWithMission(false, verified);
      const origin = { actionId: "a-mission", turnId: "u-mission" };
      const terminal = {
        activeVersionId: "v2", activeVersionStatus: "failed",
        activeVersionRepairObservation: { postBuildRepairPending: false },
      };
      for (const status of [429, 503, 502, 429]) {
        readRepair.mockImplementationOnce(() => new Response(null, { status }));
      }
      readRepair.mockImplementationOnce(() => { throw new TypeError("Network unavailable"); });
      readRepair.mockImplementationOnce(() => new Response(null, { status: 503 }));
      expect(claimMissionAction(origin.turnId, origin.turnId)).toBe(true);
      markMissionAwaitingResult(origin.turnId, scopeKey, undefined, origin.actionId);

      vi.useFakeTimers();
      try {
        await act(async () => {
          buildFinishes(rerenderWith, false, "failed", origin);
          rerenderWith(terminal);
        });
        for (let retry = 0; retry < 5; retry += 1) {
          await act(async () => vi.advanceTimersByTimeAsync(3_100));
        }
        await act(async () => rerenderWith({ ...terminal, builderMessageCount: 2 }));
        await act(async () => vi.advanceTimersByTimeAsync(30_000));
        expect(readRepair).toHaveBeenCalledTimes(5);
        expect(chatCalls).toHaveLength(0);
        expect(hasMissionAwaitingResult(scopeKey)).toBe(true);

        // A successful ordinary /version-status poll still reports the same
        // durable false, but can wake a temporary /versions transport failure.
        await act(async () => rerenderWith({
          ...terminal, activeVersionRepairObservation: { postBuildRepairPending: false },
        }));
        expect(readRepair).toHaveBeenCalledTimes(6);
        await act(async () => vi.advanceTimersByTimeAsync(30_000));
        expect(readRepair).toHaveBeenCalledTimes(6);
        expect(hasMissionAwaitingResult(scopeKey)).toBe(true);
        await act(async () => rerenderWith({
          ...terminal, activeVersionRepairObservation: { postBuildRepairPending: false },
        }));
        expect(readRepair).toHaveBeenCalledTimes(7);
        expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
        if (verified) {
          expect(chatCalls).toHaveLength(1);
          expect(JSON.parse(chatCalls[0])).toMatchObject({ buildConsent: true, repairOnly: true });
        } else {
          expect(chatCalls).toHaveLength(0);
          expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
            builderTarget: { chatId: "chat_1", versionId: "v2" },
          }));
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["promoted", "degraded", "failed"])("begränsar %s utan reparationsbevis till ett besked", async (status) => {
      const { rerenderWith, chatCalls } = await mountWithMission(true, false);
      expect(claimMissionAction("u-mission", "u-mission")).toBe(true);
      markMissionAwaitingResult("u-mission", scopeKey, undefined, "a-mission");

      buildFinishes(rerenderWith, true, status, { actionId: "a-mission", turnId: "u-mission" });
      await waitFor(() => expect(chatCalls).toHaveLength(1));
      expect(JSON.parse(chatCalls[0]).buildConsent).toBe(false);
      expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
      saveBuild("v2", { actionId: "a-mission", turnId: "u-mission" });
      expect(chatCalls).toHaveLength(1);
    });

    it("avslutar Tenns kundtur efter den godkända panelen i v3", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(true);
      const tenn = customerOrders.cases.find((site) => site.id === "tenn-ton")!;
      const order = tenn.orders.find((entry) => entry.id === "f2")!;
      const versions = tenn.runs.find((run) => run.id === "rerun")!.outcomes.flatMap<FrozenOrderVersion>((outcome) => outcome.resultVersions);
      const v2 = versions.find((version) => version.label === "v2")!.id!;
      const v3 = versions.find((version) => version.label === "v3")!.id!;
      const turnId = "oc-1796151565059-7ev19t";
      const actionId = "oc-1796151565061-p6v50i";
      act(() => useOpenClawStore.setState({
        messages: [
          { id: turnId, role: "user", kind: "chat", content: order.text, timestamp: Date.now(), allowBuild: true },
          { id: actionId, role: "assistant", kind: "chat", content: "Jag bygger panelen.", timestamp: Date.now(), delivery: "complete" },
        ],
      }));
      expect(claimMissionAction(turnId, turnId)).toBe(true);
      markMissionAwaitingResult(turnId, scopeKey, undefined, actionId);
      rerenderWith({ activeVersionId: v2, activeVersionStatus: "generating", isAnyStreaming: true, digestEnabled: true });
      rerenderWith({ activeVersionId: v3, activeVersionStatus: "promoted", isAnyStreaming: false, digestEnabled: true });
      saveBuild(v3, { actionId, turnId, baseVersionId: v2 });
      await waitFor(() => expect(chatCalls).toHaveLength(1));
      const request = JSON.parse(chatCalls[0]);
      const digest = request.messages.at(-1).content;
      for (const observed of ["status: promoted", v3, v2, turnId, actionId]) expect(digest).toContain(observed);
      expect(request.buildConsent).toBe(false);
      expect(request.repairOnly).toBeUndefined();
      expect(digest).toContain("Starta inget bygge");
      expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
    });

    it("ger bara ett besked efter ett bygge användaren själv startade", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(true);

      buildFinishes(rerenderWith, true, "ready");

      await waitFor(() => expect(chatCalls).toHaveLength(1));
      const digest = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Byggresultat]"));
      expect(digest?.allowBuild).toBe(false);
      expect(digest?.missionTurnId).toBeUndefined();
      expect(digest?.content).toContain("Starta inget bygge");
      expect(JSON.parse(chatCalls[0]).buildConsent).toBe(false);
    });

    it("väcker inte alls efter användarens eget bygge när kommentaren är avstängd", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(false);

      buildFinishes(rerenderWith, false, "ready");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });

      expect(chatCalls).toHaveLength(0);
    });

    it("för inte vidare ett uppdrag som stoppats innan bygget blev klart", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(true);
      expect(claimMissionAction("u-mission", "u-mission")).toBe(true);
      markMissionAwaitingResult("u-mission", scopeKey, undefined, "a-mission");
      act(() => revokeOpenClawBuildConsent());

      buildFinishes(rerenderWith, true, "failed", { actionId: "a-mission", turnId: "u-mission" });

      await waitFor(() => expect(chatCalls).toHaveLength(1));
      const digest = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Byggresultat]"));
      expect(digest?.allowBuild).toBe(false);
      expect(digest?.content).toContain("Starta inget bygge");
    });

    it("för inte uppdraget vidare utan befogenheten att agera", async () => {
      const { rerenderWith, chatCalls } = await mountWithMission(true);
      expect(claimMissionAction("u-mission", "u-mission")).toBe(true);
      markMissionAwaitingResult("u-mission", scopeKey, undefined, "a-mission");
      act(() => useOpenClawStore.setState({ grantedPowers: ["quick_edit"] }));

      buildFinishes(rerenderWith, true, "failed", { actionId: "a-mission", turnId: "u-mission" });

      await waitFor(() => expect(chatCalls).toHaveLength(1));
      const digest = useOpenClawStore
        .getState()
        .messages.find((message) => message.content.startsWith("[Byggresultat]"));
      expect(digest?.allowBuild).toBe(false);
      expect(digest?.content).toContain("Starta inget bygge");
      // The result consumed the wait: a later build cannot inherit the mission
      // when the power is switched back on.
      expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
    });
  });

  it("väntar med historik och befogenheter tills scopen pekar på chatten, och hydrerar om efter ett scope-byte", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    // Befogenhetshydreringen skriver bara när builderkontexten pekar på chatten.
    window.__SITEMASKIN_CONTEXT = { chatId: "chat_1" } as typeof window.__SITEMASKIN_CONTEXT;
    act(() => {
      // OpenClawChat (lazy, ssr:false) har inte hunnit sätta scopen än.
      useOpenClawStore.setState({ scopeKey: "global" });
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: true, debugEnabled: false }),
          { status: 200 },
        );
      }
      if (url.includes("/agent-messages")) {
        return new Response(
          JSON.stringify({
            messages: [
              {
                id: "old-1",
                role: "assistant",
                kind: "chat",
                content: "Hej från igår",
                createdAt: "2026-10-21T10:00:00.000Z",
                meta: null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.startsWith("/api/openclaw/powers")) {
        return new Response(
          JSON.stringify({ powersOn: true, granted: ["quick_edit"], persisted: true }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const urlsBefore = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urlsBefore.some((url) => url.includes("/agent-messages"))).toBe(false);
    expect(urlsBefore.some((url) => url.startsWith("/api/openclaw/powers"))).toBe(false);

    // Scope-bytet landar (och nollar minnet, som i OpenClawChat) → nu hydreras.
    act(() => {
      useOpenClawStore.getState().setScope("/builder::builder::chat_1");
    });
    try {
      await waitFor(() => {
        expect(useOpenClawStore.getState().messages.map((message) => message.id)).toEqual([
          "old-1",
        ]);
        expect(useOpenClawStore.getState().grantedPowers).toEqual(["quick_edit"]);
      });
    } finally {
      delete window.__SITEMASKIN_CONTEXT;
    }
  });

  it("hämtar ingen historik utan chatt", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false }), { status: 200 }),
    );
    renderProvider(null);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/openclaw/health");
  });

  it("reports T1's promotion separately from the rejected T2 edit and keeps the rejection on reload", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const baseFetch = healthOkFetch(chatCalls);
    const quickEditPosts: unknown[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/quick-edit")) {
        const edit = JSON.parse(String(init?.body));
        quickEditPosts.push(edit);
        if (edit.baseFilesRevision === "rev-v1-after-verify") {
          return Response.json({
            ok: true, baseFilesRevision: edit.baseFilesRevision, versionId: "v2", filesRevision: "rev-v2",
            changedFiles: ["app/page.tsx"],
          });
        }
        return Response.json({
          ok: false, reason: "base_busy", error: "Busy", retryable: true, baseFilesRevision: "rev-v1",
        }, { status: 409, headers: { "Retry-After": "3" } });
      }
      return baseFetch(input, init);
    });
    const { seen, rerenderWith } = renderProvider("chat_1", { digestEnabled: true, activeVersionStatus: "verifying" });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => {
      useOpenClawStore.setState({
        editEnabled: true, powersOn: true, grantedPowers: ["quick_edit", "armed_autonomy"],
        messages: [{ id: "T1", role: "user", allowBuild: true, content: "Bygg startsidan", timestamp: Date.now() }],
      });
      markMissionAwaitingResult("T1", useOpenClawStore.getState().scopeKey, undefined, "A1");
    });
    saveBuild("v1", { actionId: "A1", turnId: "T1", baseVersionId: "v0" });

    const action = {
      id: "T2-action", role: "assistant" as const, turnId: "T2", originatingTurnId: "T2", timestamp: Date.now(),
      builderTarget: { chatId: "chat_1", versionId: "v1", filesRevision: "rev-v1" },
      content: [
        "Jag föreslår en ny rubrik.",
        "<openclaw-action>",
        JSON.stringify({ type: "apply_quick_edit", ops: [
          { kind: "replace_text", path: "app/page.tsx", find: "Hej", replace: "Hallå" },
        ] }),
        "</openclaw-action>",
      ].join("\n"),
    };
    act(() => {
      useOpenClawStore.getState().addMessage({ id: "T2", role: "user", content: "Byt rubrik", timestamp: Date.now() });
      useOpenClawStore.getState().addMessage(action);
    });
    const card = render(<OpenClawMessage msg={action} />);
    fireEvent.click(screen.getByRole("button", { name: "Godkänn och genomför" }));
    await screen.findByText(/Versionen verifieras just nu/);
    expect(screen.getByRole("button", { name: "Försök igen" })).toBeTruthy();
    expect(quickEditPosts).toEqual([expect.objectContaining({ baseVersionId: "v1", baseFilesRevision: "rev-v1" })]);

    rerenderWith({ activeVersionId: "v1", activeVersionStatus: "promoted" });
    await waitFor(() => expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
      id: "build-outcome:v1", originatingTurnId: "T1", builderTarget: { chatId: "chat_1", versionId: "v1" },
      content: expect.stringContaining("klar och godkänd"),
    })));
    expect(chatCalls).toHaveLength(0);
    const rejected = useOpenClawStore.getState().messages.find((message) => message.id === action.id);
    expect(rejected?.quickEditReceipt).toMatchObject({
      turnId: "T2", actionId: action.id, baseVersionId: "v1", outcome: { status: "rejected" },
    });

    card.rerender(<OpenClawMessage msg={{ ...rejected!, hydrated: true }} />);
    expect(screen.getByText(/Snabbändringen på v1 genomfördes inte/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Försök igen" })).toBeNull();
    expect(quickEditPosts).toHaveLength(1);

    const laterAction = {
      ...action, id: "T3-action", turnId: "T3", originatingTurnId: "T3",
      builderTarget: { chatId: "chat_1", versionId: "v1", filesRevision: "rev-v1-after-verify" },
    };
    act(() => {
      useOpenClawStore.getState().addMessage({ id: "T3", role: "user", content: "Byt rubrik igen", timestamp: Date.now() });
      useOpenClawStore.getState().addMessage(laterAction);
    });
    card.rerender(<OpenClawMessage key={laterAction.id} msg={laterAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Godkänn och genomför" }));
    await waitFor(() => {
      const messages = useOpenClawStore.getState().messages;
      expect(messages.find(({ id }) => id === laterAction.id)?.quickEditReceipt).toMatchObject({
        actionId: laterAction.id, turnId: "T3", baseVersionId: "v1", baseFilesRevision: "rev-v1-after-verify",
        outcome: { status: "saved", versionId: "v2", filesRevision: "rev-v2" },
      });
      expect(messages.find(({ id }) => id === action.id)?.quickEditReceipt?.outcome).toMatchObject({ status: "rejected" });
    });
    expect(quickEditPosts).toHaveLength(2);

    const messages = useOpenClawStore.getState().messages
      .map((row) => ({ ...toPersistedPayload(row), createdAt: new Date(row.timestamp).toISOString() }));
    fetchMock.mockResolvedValueOnce(Response.json({ messages }));
    await act(async () => {
      useOpenClawStore.setState({ messages: [] });
      await hydrateAgentHistory("chat_1", () => true);
    });
    const hydrated = useOpenClawStore.getState().messages;
    expect(hydrated.find(({ id }) => id === laterAction.id)).toMatchObject({
      hydrated: true, quickEditReceipt: { outcome: { status: "saved", versionId: "v2", filesRevision: "rev-v2" } },
    });
    expect(hydrated.find(({ id }) => id === action.id)).toMatchObject({
      hydrated: true, quickEditReceipt: { outcome: { status: "rejected" } },
    });
  });

  it.each([
    ["failed", "misslyckad"],
    ["superseded", "ersatt av en nyare version"],
  ])("reports and clears older A (%s) when B arrives and settles first", async (phase, expected) => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const fallback = healthOkFetch(chatCalls);
    let resolveOlder!: (response: Response) => void;
    const olderStatus = new Promise<Response>((resolve) => { resolveOlder = resolve; });
    fetchMock.mockImplementation((input, init) => String(input).includes("/version-status?versionId=vA")
      ? olderStatus
      : fallback(input, init));
    const { seen } = renderProvider("chat_1", {
      activeVersionId: "vB", activeVersionStatus: "ready", digestEnabled: true,
    });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => {
      useOpenClawStore.setState({
        isStreaming: true, editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
        messages: [
          { id: "TA", role: "user", allowBuild: true, content: "Bygg startsidan", timestamp: Date.now() },
          { id: "TB", role: "user", allowBuild: true, content: "Bygg kontaktsidan", timestamp: Date.now() },
        ],
      });
      markMissionAwaitingResult("TB", useOpenClawStore.getState().scopeKey, undefined, "AB");
    });
    saveBuild("vB", { actionId: "AB", turnId: "TB" });
    saveBuild("vA", { actionId: "AA", turnId: "TA", baseVersionId: "v0" });
    expect(chatCalls).toHaveLength(0);
    act(() => useOpenClawStore.getState().setStreaming(false));
    await waitFor(() => expect(chatCalls).toHaveLength(1));
    expect(JSON.parse(chatCalls[0])).toMatchObject({ buildConsent: false, context: { activeVersionId: "vB" } });
    expect(JSON.parse(chatCalls[0]).messages.at(-1).content).toContain("Åtgärds-ID AB för kundtur TB");
    await act(async () => resolveOlder(Response.json({
      ok: true, versionId: "vA",
      status: { runId: "va", phase, done: true, eventCount: 1, degradations: [], verificationBlocked: false },
    })));
    await waitFor(() => expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
      id: "build-outcome:vA", originatingTurnId: "TA", content: expect.stringContaining(expected),
      builderTarget: { chatId: "chat_1", versionId: "vA" },
    })));
    saveBuild("vA", { actionId: "AA", turnId: "TA" });
    expect(useOpenClawStore.getState().messages.filter((message) => message.id === "build-outcome:vA")).toHaveLength(1);
    expect(chatCalls).toHaveLength(1);
  });

  it("keeps a mission after HTTP 503 and consumes it only after dispatch accepts the retry", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const fallback = healthOkFetch([]);
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      if (url.includes("agentRepairVersionId=v1")) {
        return Response.json({ agentRepair: { status: "verified", versionId: "v1", filesRevision: "rev-v1", diagnosis: "Typecheck saknar signalpanelen." } });
      }
      if (url !== "/api/openclaw/chat") return fallback(input, init);
      chatCalls.push(String(init?.body));
      return chatCalls.length === 1 ? new Response("", { status: 503 }) : acceptedAgentResponse();
    });
    const { seen } = renderProvider("chat_1", { activeVersionStatus: "failed", digestEnabled: false });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    const scopeKey = useOpenClawStore.getState().scopeKey;
    vi.useFakeTimers();
    try {
      act(() => useOpenClawStore.setState({
        editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
        messages: [{ id: "T1", role: "user", allowBuild: true, content: "Bygg startsidan", timestamp: Date.now() }],
      }));
      markMissionAwaitingResult("T1", scopeKey, undefined, "A1");
      saveBuild("v1", { actionId: "A1", turnId: "T1" });
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(chatCalls).toHaveLength(1);
      expect(hasMissionAwaitingResult(scopeKey)).toBe(true);
      expect(useOpenClawStore.getState().messages.map((message) => message.id)).toEqual(["T1"]);

      await act(async () => vi.advanceTimersByTimeAsync(3_100));
      expect(chatCalls).toHaveLength(2);
      expect(JSON.parse(chatCalls[1])).toMatchObject({ buildConsent: true, context: { chatId: "chat_1", activeVersionId: "v1" } });
      expect(hasMissionAwaitingResult(scopeKey)).toBe(false);
      expect(useOpenClawStore.getState().messages.filter((message) => message.content.startsWith("[Byggresultat]"))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the earlier version without reviving automation after a native builder order that only plans", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    fetchMock.mockImplementation(healthOkFetch(chatCalls));
    const { seen, rerenderWith } = renderProvider("chat_1", { activeVersionStatus: "verifying", digestEnabled: false });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => useOpenClawStore.setState({
      editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
      messages: [{ id: "T1", role: "user", allowBuild: true, content: "Bygg startsidan", timestamp: Date.now() }],
    }));
    markMissionAwaitingResult("T1", useOpenClawStore.getState().scopeKey, undefined, "A1");
    saveBuild("v1", { actionId: "A1", turnId: "T1" });
    rerenderWith({ isAnyStreaming: true });
    rerenderWith({ activeVersionStatus: "promoted" });
    await waitFor(() => expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
      id: "build-outcome:v1", originatingTurnId: "T1", content: expect.stringContaining("klar och godkänd"),
    })));
    expect(chatCalls).toHaveLength(0);
  });

  // Spår O, bygge 1: vakten backade hela ändringen men raden sa «Versionen är
  // klar men med anmärkningar». Sedan ägarbeslutet 2026-12-10 skapas ingen
  // version: resultatet gäller basen, som redan kan ha fått ett eget resultat.
  it("does not call a reverted follow-up done in the outcome row", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    fetchMock.mockImplementation(healthOkFetch(chatCalls));
    const { seen, rerenderWith } = renderProvider("chat_1", { activeVersionStatus: "verifying", digestEnabled: false });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => useOpenClawStore.setState({
      editEnabled: true, powersOn: true, grantedPowers: ["armed_autonomy"],
      messages: [{ id: "T1", role: "user", allowBuild: true, content: "Ta bort alla rader där det står «anges senare».", timestamp: Date.now() }],
    }));
    markMissionAwaitingResult("T1", useOpenClawStore.getState().scopeKey, undefined, "A1");
    saveBuild("v1", { actionId: "A0", turnId: "T1" });
    rerenderWith({ activeVersionStatus: "degraded" });
    await waitFor(() => expect(useOpenClawStore.getState().messages).toContainEqual(expect.objectContaining({
      id: "build-outcome:v1", content: expect.stringContaining("klar men med anmärkningar"),
    })));
    const changeNotApplied = { reason: "Ändringsskyddet stoppade den eftersom den tog bort ett formulär, och jag kunde inte bekräfta att du bad om det." };
    saveBuild("v1", { actionId: "A1", turnId: "T1", baseVersionId: "v1", outcomeId: "order_1", changeNotApplied });
    saveBuild("v1", { actionId: "A1", turnId: "T1", baseVersionId: "v1", outcomeId: "order_2", changeNotApplied });
    const unchanged = "Byggresultat för version v1. Versionen är densamma som förut eftersom ändringen inte kunde genomföras. Bygget utgick från v1.";
    await waitFor(() => expect(useOpenClawStore.getState().messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "build-outcome:v1:order_1", content: unchanged }),
      expect.objectContaining({ id: "build-outcome:v1:order_2", content: unchanged }),
    ])));
    expect(chatCalls).toHaveLength(0);
  });

  it("keeps a failed dispatch out of another chat and lets that chat send manually", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const fallback = healthOkFetch([]);
    fetchMock.mockImplementation((input, init) => {
      if (String(input) !== "/api/openclaw/chat") return fallback(input, init);
      chatCalls.push(String(init?.body));
      return chatCalls.length === 1 ? new Response("", { status: 503 }) : acceptedAgentResponse();
    });
    const { seen, rerenderWith, currentAgent } = renderProvider("chat_1", { activeVersionStatus: "ready", digestEnabled: true });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    vi.useFakeTimers();
    try {
      saveBuild("v1");
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(chatCalls).toHaveLength(1);
      act(() => useOpenClawStore.setState({ scopeKey: "/builder::builder::chat_2", messages: [] }));
      rerenderWith({ chatId: "chat_2", activeVersionId: "v2" });
      await act(async () => vi.advanceTimersByTimeAsync(3_100));
      expect(chatCalls).toHaveLength(1);
      await act(async () => currentAgent()?.send("Hur ändrar jag färg på rubriken?"));
      expect(chatCalls).toHaveLength(2);
      const manual = JSON.parse(chatCalls[1]);
      expect(manual.buildConsent).toBe(false);
      expect(manual.messages.at(-1).content).toBe("Hur ändrar jag färg på rubriken?");
      expect(manual.messages).not.toContainEqual(expect.objectContaining({ content: expect.stringContaining("[Byggresultat]") }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("skickar byggsammanfattningen när ett samtidigt agentsvar blir klart", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    fetchMock.mockImplementation(healthOkFetch(chatCalls));
    const { seen, rerenderWith } = renderProvider("chat_1", { digestEnabled: true });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
    act(() => { useOpenClawStore.getState().setStreaming(true); });
    rerenderWith({ activeVersionId: "v1", isAnyStreaming: true, digestEnabled: true });
    rerenderWith({ activeVersionId: "v2", activeVersionStatus: "ready", isAnyStreaming: false, digestEnabled: true });
    saveBuild("v2");
    expect(chatCalls).toHaveLength(0);
    act(() => { useOpenClawStore.getState().setStreaming(false); });
    await waitFor(() => expect(chatCalls).toHaveLength(1));
    expect(chatCalls[0]).toContain("[Byggresultat]");
  });

  it("skickar om rader som inte kvitterats när nästa tur skrivs ner", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const persistBodies: Array<{ messages: Array<{ id: string }> }> = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/openclaw/health")) {
        return new Response(
          JSON.stringify({ status: "ok", readiness: "ready", surfaceEnabled: true, editEnabled: false, debugEnabled: false }),
          { status: 200 },
        );
      }
      if (url.includes("/agent-messages")) {
        if (init?.method === "POST") {
          persistBodies.push(JSON.parse(String(init.body)) as { messages: Array<{ id: string }> });
          // Första skrivningen misslyckas fail-soft (200 + persisted:false).
          return new Response(
            JSON.stringify({ persisted: persistBodies.length > 1, count: 0 }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ messages: [] }), { status: 200 });
      }
      if (url.includes("/files")) {
        return new Response(
          JSON.stringify({ versionId: "v1", files: [{ name: "app/page.tsx", content: "sida" }] }),
          { status: 200 },
        );
      }
      if (url === "/api/openclaw/chat") return new Response("", { status: 503 });
      return new Response("{}", { status: 200 });
    });

    const { seen } = renderProvider();
    await waitFor(() => expect(seen.at(-1)).toBe(true));

    const readAction = (id: string) => ({
      id,
      role: "assistant" as const,
      timestamp: Date.now(),
      kind: "chat" as const,
      content: [
        "Läser.",
        "<openclaw-action>",
        JSON.stringify({ type: "read_files", paths: ["app/page.tsx"] }),
        "</openclaw-action>",
      ].join("\n"),
    });
    act(() => {
      useOpenClawStore.getState().addMessage({
        id: "u1",
        role: "user",
        content: "Vad gör startsidan?",
        timestamp: Date.now(),
        kind: "chat",
      });
      useOpenClawStore.getState().addMessage(readAction("a1"));
    });
    // Filturen skickas via providerns `send`, som skriver ner storen efteråt.
    await waitFor(() => expect(persistBodies).toHaveLength(1));
    const firstIds = persistBodies[0].messages.map((row) => row.id);
    expect(firstIds).toContain("u1");
    expect(firstIds).toContain("a1");

    // Nästa tur: de okvitterade raderna följer med igen tillsammans med de nya.
    act(() => {
      useOpenClawStore.getState().addMessage(readAction("a2"));
    });
    await waitFor(() => expect(persistBodies).toHaveLength(2));
    const secondIds = persistBodies[1].messages.map((row) => row.id);
    for (const id of firstIds) expect(secondIds).toContain(id);
    expect(secondIds).toContain("a2");
  });

});

describe("SajtagentProvider — byggresultat i rätt ordning och vid rätt tillfälle", () => {
  const READ_FILES_REPLY = 'Jag tittar i koden.\n<openclaw-action>{"type":"read_files","paths":["app/page.tsx"]}</openclaw-action>';
  const builderRow = (id: string, role: "user" | "assistant"): ChatMessage => ({ id, role, content: id });

  // Resultatraden ärvde ankaret från agentens åtgärd och hamnade ovanför
  // prompten och byggkortet för det bygge den beskriver.
  it("lägger resultatet för ett agentstartat bygge efter byggets egna rader", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    fetchMock.mockImplementation(healthOkFetch([]));
    const view = renderProvider("chat_1", {
      activeVersionStatus: "ready", lastBuilderMessageId: "b2", builderMessageCount: 2,
    });
    await waitFor(() => expect(view.seen.at(-1)).toBe(true));
    act(() => useOpenClawStore.setState({
      powersOn: true, grantedPowers: ["armed_autonomy"],
      messages: [
        { id: "U1", role: "user", kind: "chat", content: "Kan du lägga till en karta?", timestamp: 1,
          allowBuild: true, anchorBuilderMessageId: "b2", anchorBuilderMessageIndex: 2 },
        { id: "A1", role: "assistant", kind: "chat", content: "Jag lägger till en karta.", timestamp: 2,
          delivery: "complete", turnId: "U1", anchorBuilderMessageId: "b2", anchorBuilderMessageIndex: 2 },
      ],
    }));
    markMissionAwaitingResult("U1", "/builder::builder::chat_1", undefined, "A1");
    // Bygget går genom bryggan: buildern lägger till b3 (prompten) och b4 (byggkortet).
    view.rerenderWith({ isAnyStreaming: true, activeVersionStatus: "generating", lastBuilderMessageId: "b4", builderMessageCount: 4 });
    view.rerenderWith({ isAnyStreaming: false, activeVersionId: "v2", activeVersionStatus: "ready", lastBuilderMessageId: "b4", builderMessageCount: 4 });
    saveBuild("v2", { actionId: "A1", turnId: "U1", baseVersionId: "v1" });
    await waitFor(() => expect(useOpenClawStore.getState().messages.some((m) => m.id === "build-outcome:v2")).toBe(true));

    const order = buildUnifiedTimeline(
      [builderRow("b1", "user"), builderRow("b2", "assistant"), builderRow("b3", "user"), builderRow("b4", "assistant")],
      useOpenClawStore.getState().messages,
    ).map((entry) => entry.message.id);
    expect(order).toEqual(["b1", "b2", "U1", "A1", "b3", "b4", "build-outcome:v2"]);
    view.unmount();
  });

  // Egna byggen köades även med kommentaren avstängd. När den slogs på kom
  // ett resultat för varje tidigare bygge i sessionen på en gång.
  it("rapporterar inga tidigare byggen när kommentaren slås på i efterhand", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    fetchMock.mockImplementation(healthOkFetch(chatCalls));
    const view = renderProvider("chat_1", { activeVersionStatus: "ready", lastBuilderMessageId: "b2", builderMessageCount: 2 });
    await waitFor(() => expect(view.seen.at(-1)).toBe(true));
    for (const [index, versionId] of ["v2", "v3", "v4"].entries()) {
      view.rerenderWith({ isAnyStreaming: true, activeVersionStatus: "generating" });
      view.rerenderWith({
        isAnyStreaming: false, activeVersionId: versionId, activeVersionStatus: "ready",
        lastBuilderMessageId: `b${4 + index * 2}`, builderMessageCount: 4 + index * 2,
      });
      saveBuild(versionId);
    }
    view.rerenderWith({
      activeVersionId: "v4", activeVersionStatus: "ready", lastBuilderMessageId: "b8", builderMessageCount: 8,
      digestEnabled: true,
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    expect(useOpenClawStore.getState().messages).toHaveLength(0);
    expect(chatCalls).toHaveLength(0);

    // Nästa bygge, med kommentaren på, rapporteras som vanligt.
    view.rerenderWith({ isAnyStreaming: true, activeVersionStatus: "generating", digestEnabled: true });
    view.rerenderWith({
      isAnyStreaming: false, activeVersionId: "v5", activeVersionStatus: "ready",
      lastBuilderMessageId: "b10", builderMessageCount: 10, digestEnabled: true,
    });
    saveBuild("v5");
    await waitFor(() => expect(chatCalls).toHaveLength(1));
    expect(String(JSON.parse(chatCalls[0]).messages.at(-1).content)).toContain("[Byggresultat]");
    view.unmount();
  });

  // Byggkommentaren och filhämtningen vaknade samtidigt. Kommentaren lade en
  // ny rad sist, hämtningen avbröts och frågan blev aldrig besvarad.
  it("låter agenten läsa klart filerna innan ett väntande byggresultat kommenteras", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    const base = healthOkFetch(chatCalls);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/files")) {
        return new Response(JSON.stringify({
          versionId: "v2", filesRevision: "rev-2",
          files: [{ name: "app/page.tsx", content: "export default function Page() {}" }],
        }), { status: 200 });
      }
      return base(input, init);
    });
    const view = renderProvider("chat_1", {
      activeVersionStatus: "ready", digestEnabled: true, lastBuilderMessageId: "b2", builderMessageCount: 2,
    });
    await waitFor(() => expect(view.seen.at(-1)).toBe(true));
    // Ett bygge pågår; kunden ställer en kodfråga och agenten börjar svara.
    view.rerenderWith({ isAnyStreaming: true, activeVersionStatus: "generating", digestEnabled: true, lastBuilderMessageId: "b4", builderMessageCount: 4 });
    act(() => useOpenClawStore.setState({ isStreaming: true, messages: [
      { id: "Q", role: "user", kind: "chat", content: "Var ligger hero-komponenten?", timestamp: 1 },
      { id: "R", role: "assistant", kind: "chat", content: "", timestamp: 2, delivery: "streaming", turnId: "Q",
        builderTarget: { chatId: "chat_1", versionId: "v2" } },
    ] }));
    // Bygget blir klart medan agenten fortfarande svarar.
    view.rerenderWith({ isAnyStreaming: false, activeVersionId: "v2", activeVersionStatus: "ready", digestEnabled: true, lastBuilderMessageId: "b4", builderMessageCount: 4 });
    saveBuild("v2");
    // Svaret blir klart: agenten ber om filer.
    act(() => useOpenClawStore.setState((state) => ({
      isStreaming: false,
      messages: state.messages.map((message) => message.id === "R"
        ? { ...message, content: READ_FILES_REPLY, delivery: "complete" as const } : message),
    })));

    const turns = () => chatCalls.map((body) => String(JSON.parse(body).messages.at(-1).content));
    await waitFor(() => expect(turns().some((turn) => turn.startsWith("[Filinnehåll]"))).toBe(true));
    // Filerna först. Byggkommentaren får vänta tills frågan är besvarad.
    expect(turns()[0].startsWith("[Filinnehåll]")).toBe(true);
    view.unmount();
  });

  // Kommentaren väntar på en pågående filhämtning. Överges hämtningen (en ny
  // rad kom emellan) skickas ingen filtur, och då får kommentaren inte bli
  // stående i väntan på en ändring som aldrig kommer.
  it("väcker den väntande byggkommentaren när en filhämtning överges", async () => {
    document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
    const chatCalls: string[] = [];
    let releaseFiles: (response: Response) => void = () => {};
    const base = healthOkFetch(chatCalls);
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/files")) {
        return new Promise<Response>((resolve) => { releaseFiles = resolve; });
      }
      return base(input, init);
    });
    const view = renderProvider("chat_1", {
      activeVersionStatus: "ready", digestEnabled: true, lastBuilderMessageId: "b2", builderMessageCount: 2,
    });
    await waitFor(() => expect(view.seen.at(-1)).toBe(true));
    view.rerenderWith({ isAnyStreaming: true, activeVersionStatus: "generating", digestEnabled: true, lastBuilderMessageId: "b4", builderMessageCount: 4 });
    act(() => useOpenClawStore.setState({ isStreaming: true, messages: [
      { id: "Q", role: "user", kind: "chat", content: "Var ligger hero-komponenten?", timestamp: 1 },
      { id: "R", role: "assistant", kind: "chat", content: "", timestamp: 2, delivery: "streaming", turnId: "Q",
        builderTarget: { chatId: "chat_1", versionId: "v2" } },
    ] }));
    view.rerenderWith({ isAnyStreaming: false, activeVersionId: "v2", activeVersionStatus: "ready", digestEnabled: true, lastBuilderMessageId: "b4", builderMessageCount: 4 });
    saveBuild("v2");
    act(() => useOpenClawStore.setState((state) => ({
      isStreaming: false,
      messages: state.messages.map((message) => message.id === "R"
        ? { ...message, content: READ_FILES_REPLY, delivery: "complete" as const } : message),
    })));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/files"))).toBe(true));
    expect(chatCalls).toHaveLength(0);

    // En nyare rad hamnar sist: hämtningen överges.
    act(() => useOpenClawStore.getState().addMessage({ id: "X", role: "assistant", kind: "chat", content: "Notis.", timestamp: 3 }));
    await act(async () => {
      releaseFiles(new Response(JSON.stringify({
        versionId: "v2", filesRevision: "rev-2", files: [{ name: "app/page.tsx", content: "x" }],
      }), { status: 200 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const turns = () => chatCalls.map((body) => String(JSON.parse(body).messages.at(-1).content));
    await waitFor(() => expect(turns().some((turn) => turn.startsWith("[Byggresultat]"))).toBe(true));
    expect(turns().some((turn) => turn.startsWith("[Filinnehåll]"))).toBe(false);
    view.unmount();
  });
});
