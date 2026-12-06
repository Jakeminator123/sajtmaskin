import { act, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOpenClawStore } from "@/lib/openclaw/openclaw-store";
import { resetAgentHistoryForTests } from "@/lib/openclaw/agent-history";
import { OPENCLAW_SURFACE_BODY_ATTR } from "@/lib/openclaw/surface-flag";
import {
  SajtagentProvider,
  useSajtagent,
  type SajtagentContextValue,
} from "./SajtagentProvider";

let agent: SajtagentContextValue;
function Probe() {
  const value = useSajtagent()!;
  useEffect(() => { agent = value; }, [value]);
  return null;
}

function view(chatId = "chat_a") {
  return (
    <SajtagentProvider
      chatId={chatId}
      activeVersionId="v1"
      activeVersionStatus="ready"
      activeVersionIsLatest
      isAnyStreaming={false}
      digestEnabled={false}
    >
      <Probe />
    </SajtagentProvider>
  );
}

function streamingReply() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  return {
    response: new Response(stream, {
      headers: { "Content-Type": "text/event-stream" },
    }),
    text(text: string) {
      controller.enqueue(
        new TextEncoder().encode(
          `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`,
        ),
      );
    },
    // The gateway ends every finished reply with [DONE]; a close without it
    // is a cut-off reply (H04).
    end() {
      controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
      controller.close();
    },
  };
}

function setupFetch(replies: Response[], fastAnnouncements: boolean[] = []) {
  const writes: Array<{
    url: string;
    messages: Array<{ id: string; content: string }>;
  }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/openclaw/health")
        return Response.json({ status: "ok", readiness: "ready", surfaceEnabled: true, fastModeSupported: fastAnnouncements.shift() ?? false });
      if (url === "/api/openclaw/chat") return replies.shift()!;
      if (init?.method === "POST" && url.endsWith("/agent-messages")) {
        writes.push({ url, ...JSON.parse(String(init.body)) });
        return Response.json({ persisted: true });
      }
      return Response.json({ messages: [] });
    }),
  );
  return writes;
}

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  resetAgentHistoryForTests();
  document.body.setAttribute(OPENCLAW_SURFACE_BODY_ATTR, "1");
  useOpenClawStore.setState({
    scopeKey: "/builder::builder::chat_a",
    messages: [],
    isStreaming: false,
    armedMandate: null,
    armedContinuation: null,
    campaignScript: null,
    editEnabled: false,
    powersOn: false,
    grantedPowers: [],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.removeAttribute(OPENCLAW_SURFACE_BODY_ATTR);
  delete window.__SITEMASKIN_CONTEXT;
});

it("applies paid Fast only to the user's opted-in chat and its direct gateway turns", async () => {
  const replies = Array.from({ length: 5 }, () => {
    const stream = streamingReply();
    stream.text("Ett svar");
    stream.end();
    return stream.response;
  });
  setupFetch(replies, [true]);
  window.__SITEMASKIN_CONTEXT = { chatId: "chat_a" };
  const { rerender } = render(view());
  await waitFor(() => expect(agent.fastMode?.enabled).toBe(false));
  await act(() => agent.send("En vanlig fråga"));
  act(() => agent.fastMode!.setEnabled(true));
  await act(() => agent.send("Min snabba fråga"));
  await act(() => agent.send("Automatisk sammanfattning", { internal: true }));
  window.__SITEMASKIN_CONTEXT = { chatId: "chat_b" };
  rerender(view("chat_b"));
  expect(agent.fastMode?.enabled).toBe(false);
  act(() => useOpenClawStore.getState().setScope("/builder::builder::chat_b"));
  await act(() => agent.send("En fråga i nästa chatt"));
  window.__SITEMASKIN_CONTEXT = { chatId: "chat_a" };
  rerender(view());
  expect(agent.fastMode?.enabled).toBe(true);
  const outcome = vi.fn();
  await act(() => agent.send("För tidigt under chattbytet", { onDispatchOutcome: outcome }));
  expect(outcome).toHaveBeenCalledWith("not-started");
  act(() => useOpenClawStore.getState().setScope("/builder::builder::chat_a"));
  act(() => agent.fastMode!.setEnabled(false));
  await act(() => agent.send("Tillbaka till standard"));
  const modes = vi.mocked(fetch).mock.calls
    .filter(([url]) => url === "/api/openclaw/chat")
    .map(([, init]) => JSON.parse(String(init?.body)).fastMode);
  expect(modes).toEqual([undefined, true, undefined, undefined, undefined]);
});

it("withdraws a stale Fast capability after rollback without resending the user's question", async () => {
  const error = Response.json({
    code: "fast_mode_unavailable", error: "Nästa fråga använder standard.",
  }, { status: 503 });
  const normal = streamingReply();
  normal.text("Standardsvar");
  normal.end();
  setupFetch([error, normal.response], [true, false]);
  window.__SITEMASKIN_CONTEXT = { chatId: "chat_a" };
  render(view());
  await waitFor(() => expect(agent.fastMode?.enabled).toBe(false));
  act(() => agent.fastMode!.setEnabled(true));
  await act(() => agent.send("Min fråga"));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/openclaw/health")).toHaveLength(2));
  expect(agent.fastMode).toBeUndefined();
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/openclaw/chat")).toHaveLength(1);
  await act(() => agent.send("En ny fråga"));
  const modes = vi.mocked(fetch).mock.calls
    .filter(([url]) => url === "/api/openclaw/chat")
    .map(([, init]) => JSON.parse(String(init?.body)).fastMode);
  expect(modes).toEqual([true, undefined]);
});

describe("SajtagentProvider — settled history snapshots", () => {
  it("a cancelled send cannot persist a later answer while that answer is still streaming", async () => {
    const first = streamingReply();
    const second = streamingReply();
    const writes = setupFetch([first.response, second.response]);
    render(view());
    await waitFor(() => expect(agent.available).toBe(true));
    let firstSend!: Promise<void>;
    let secondSend!: Promise<void>;
    act(() => {
      firstSend = agent.send("Första frågan");
    });
    first.text("Avbruten text");
    await waitFor(() =>
      expect(agent.messages.at(-1)?.content).toBe("Avbruten text"),
    );
    act(() => {
      agent.stop();
      secondSend = agent.send("Andra frågan");
    });
    second.text("Halvt ");
    await waitFor(() => expect(agent.messages.at(-1)?.content).toBe("Halvt "));
    await act(async () => {
      await firstSend;
    });
    expect(
      writes
        .flatMap((write) => write.messages)
        .some((m) => m.content === "Halvt "),
    ).toBe(false);
    second.text("och klart");
    second.end();
    await act(async () => {
      await secondSend;
    });
    expect(
      writes.flatMap((write) => write.messages).map((m) => m.content),
    ).toEqual([
      "Första frågan",
      "Avbruten text",
      "Andra frågan",
      "Halvt och klart",
    ]);
  });

  it("saves the old conversation on navigation without borrowing the new chat's rows", async () => {
    const reply = streamingReply();
    const writes = setupFetch([reply.response]);
    const { rerender } = render(view());
    await waitFor(() => expect(agent.available).toBe(true));
    let send!: Promise<void>;
    act(() => {
      send = agent.send("Fråga i A");
    });
    reply.text("Svar i A");
    await waitFor(() =>
      expect(agent.messages.at(-1)?.content).toBe("Svar i A"),
    );
    act(() => {
      useOpenClawStore.getState().setScope("/builder::builder::chat_b");
      rerender(view("chat_b"));
    });
    await act(async () => {
      await send;
    });
    expect(writes).toHaveLength(1);
    expect(writes[0].url).toContain("/chat_a/agent-messages");
    expect(writes[0].messages.map((m) => m.content)).toEqual([
      "Fråga i A",
      "Svar i A",
    ]);
    expect(useOpenClawStore.getState().messages).toEqual([]);
  });
});
