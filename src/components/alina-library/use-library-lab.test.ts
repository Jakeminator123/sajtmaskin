import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { LibraryChatEvent, LibraryChatRequest, LibraryUsage } from "@/lib/alina-library/contract";
import type { LibrarySketch } from "@/lib/alina-library/sketch/model";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { LibraryStreamError, streamLibraryChat, type LibraryTransport } from "./library-stream";
import { useLibraryLab } from "./use-library-lab";

/** One request the hook made, with a stream the test drives by hand. */
interface FakeCall {
  request: LibraryChatRequest;
  signal: AbortSignal;
  push(event: LibraryChatEvent): void;
  end(): void;
  fail(error: unknown): void;
}

type Step = { kind: "event"; event: LibraryChatEvent } | { kind: "end" } | { kind: "fail"; error: unknown };

/**
 * A transport whose streams stay open until the test ends them. It ignores
 * the abort signal on purpose, like a transport that is slow to notice it, so
 * the tests show what the hook does on its own.
 */
function fakeTransport(): { transport: LibraryTransport; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  const transport: LibraryTransport = (request, signal) => {
    const queue: Step[] = [];
    let wake: (() => void) | null = null;
    const enqueue = (step: Step) => {
      queue.push(step);
      wake?.();
      wake = null;
    };
    calls.push({
      request,
      signal,
      push: (event) => enqueue({ kind: "event", event }),
      end: () => enqueue({ kind: "end" }),
      fail: (error) => enqueue({ kind: "fail", error }),
    });
    return (async function* () {
      for (;;) {
        while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve));
        const step = queue.shift()!;
        if (step.kind === "end") return;
        if (step.kind === "fail") throw step.error;
        yield step.event;
      }
    })();
  };
  return { transport, calls };
}

const usage: LibraryUsage = { lane: "balanced", rounds: 1, toolCalls: 0, promptTokens: 10, completionTokens: 5, ms: 100 };

/** Lets the hook's stream loop take what was pushed, then renders. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function drive(step: () => void): Promise<void> {
  step();
  await settle();
}

function alinaSketch(from: LibrarySketch): LibrarySketch {
  const result = applySketchOp(from, { op: "add_route", path: "/priser", title: "Priser" }, "alina");
  if (!result.ok) throw new Error(result.reason);
  return result.sketch;
}

function setup() {
  const fake = fakeTransport();
  const hook = renderHook(() => useLibraryLab({ transport: fake.transport, storageNamespace: "test:use-library-lab" }));
  return { ...fake, result: hook.result };
}

beforeEach(() => {
  window.localStorage.clear();
});

it("keeps admin searches separate from customer sketches, including older clients", async () => {
  const key = "test:use-library-lab:skiss";
  const saved = JSON.stringify(createEmptySketch("Tidigare"));
  window.localStorage.setItem(key, saved);
  const { result, calls } = setup();
  const before = result.current.state.sketch.present;
  act(() => { result.current.ask("Hitta en hero"); });
  expect(calls[0].request).not.toHaveProperty("sketch");
  await drive(() => calls[0].push({ type: "sketch", sketch: alinaSketch(before), label: "Ändrade", baseRevision: null }));
  expect(result.current.state.sketch.present).toBe(before);
  expect(window.localStorage.getItem(key)).toBe(saved);
  await drive(() => calls[0].end());
});

describe("useLibraryLab: stop", () => {
  it("ends the turn at once, aborts the request before the stream closes", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Hitta en hero");
    });
    await drive(() => calls[0].push({ type: "answer", text: "Jag letar." }));
    expect(result.current.state.running).not.toBeNull();
    expect(calls[0].signal.aborted).toBe(false);

    act(() => result.current.stop());
    expect(result.current.state.running).toBeNull();
    expect(calls[0].signal.aborted).toBe(true);
    expect(result.current.state.questions[0].status).toBe("stopped");
    await drive(() => calls[0].end());
    expect(result.current.state.running).toBeNull();
  });

  it("drops late events of a stopped question", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Hitta en hero");
    });
    await drive(() => calls[0].push({ type: "session", session: "ticket-1" }));
    act(() => result.current.stop());
    const stateAfterStop = result.current.state;
    const sketchAfterStop = result.current.state.sketch.present;

    await drive(() => {
      calls[0].push({ type: "answer", text: "För sent." });
      calls[0].push({ type: "sketch", sketch: alinaSketch(sketchAfterStop), label: "Lade till sidan Priser", baseRevision: null });
      calls[0].push({
        type: "proposals",
        proposals: [
          {
            id: "@shadcn/hero-01",
            ref: { registry: "@shadcn", name: "hero-01" },
            title: "Hero",
            why: "Sent",
            placement: "Överst",
            adaptations: [],
            facts: {
              exists: true,
              type: "registry:block",
              description: null,
              fileCount: 1,
              files: ["a.tsx"],
              dependencies: [],
              registryDependencies: [],
              license: "MIT",
              sourceUrl: null,
              compatibility: "candidate",
              compatibilityReasons: [],
            },
          },
        ],
      });
      calls[0].push({ type: "session", session: "ticket-late" });
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });

    expect(result.current.state).toEqual(stateAfterStop);
    expect(result.current.state.sketch.present).toBe(sketchAfterStop);
    expect(result.current.state.session).toBeNull();
    expect(result.current.state.messages.some((m) => m.text === "För sent.")).toBe(false);
  });
});

describe("useLibraryLab: ask", () => {
  it("returns false and starts nothing while a question is running, or for empty text", async () => {
    const { result, calls } = setup();
    let first = false;
    let second = true;
    let empty = true;
    act(() => {
      first = result.current.ask("Första");
    });
    act(() => {
      second = result.current.ask("Andra");
      empty = result.current.ask("   ");
    });
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(empty).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].signal.aborted).toBe(false);
    expect(result.current.state.questions.map((q) => q.text)).toEqual(["Första"]);

    await drive(() => {
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });
  });

  it("aborts a finished question's lingering stream, and the old cleanup keeps the new controller", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Första");
    });
    // done arrives but the stream stays open.
    await drive(() => calls[0].push({ type: "done", usage }));
    expect(result.current.state.running).toBeNull();
    expect(calls[0].signal.aborted).toBe(false);

    let started = false;
    act(() => {
      started = result.current.ask("Andra");
    });
    expect(started).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    const secondId = result.current.state.running;

    // The old stream closes now; its end and cleanup must not touch the new question.
    await drive(() => calls[0].end());
    expect(result.current.state.running).toBe(secondId);
    expect(result.current.state.questions[0].status).toBe("done");
    expect(result.current.state.questions[1].status).toBe("running");

    // stop() can still reach the new question's controller.
    act(() => result.current.stop());
    expect(calls[1].signal.aborted).toBe(true);
    expect(result.current.state.running).toBeNull();
    await drive(() => calls[1].end());
  });

  it("starts a new question right after stop while the stopped stream lingers", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Första");
    });
    act(() => result.current.stop());
    let started = false;
    act(() => {
      started = result.current.ask("Andra");
    });
    expect(started).toBe(true);
    expect(calls).toHaveLength(2);
    const secondId = result.current.state.running;

    // A late event from the stopped stream lets its loop end and clean up.
    await drive(() => calls[0].push({ type: "answer", text: "För sent." }));
    expect(result.current.state.running).toBe(secondId);
    expect(result.current.state.messages.some((m) => m.text === "För sent.")).toBe(false);

    await drive(() => calls[1].push({ type: "answer", text: "Svar två." }));
    expect(result.current.state.messages.at(-1)).toMatchObject({ role: "alina", text: "Svar två." });

    act(() => result.current.stop());
    expect(calls[1].signal.aborted).toBe(true);
    await drive(() => calls[1].end());
  });
});

describe("useLibraryLab: the conversation ticket", () => {
  it("keeps the session for the next request after session and done", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Första");
    });
    expect(calls[0].request).not.toHaveProperty("session");
    await drive(() => {
      calls[0].push({ type: "session", session: "ticket-1" });
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });
    expect(result.current.state.session).toBe("ticket-1");

    act(() => {
      result.current.ask("Andra");
    });
    expect(calls[1].request).toMatchObject({ question: "Andra", session: "ticket-1" });
    await drive(() => {
      calls[1].push({ type: "done", usage });
      calls[1].end();
    });
  });

  const endings: [string, (call: FakeCall, stop: () => void) => void][] = [
    ["an error event", (call) => call.push({ type: "error", message: "Gatewayen svarade inte." })],
    ["stop", (_call, stop) => act(() => stop())],
    ["a stream that ends without done", (call) => call.end()],
  ];

  it.each(endings)("sends no session with the next question after %s", async (_name, finish) => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Första");
    });
    await drive(() => calls[0].push({ type: "session", session: "ticket-1" }));
    expect(result.current.state.session).toBe("ticket-1");

    await drive(() => finish(calls[0], () => result.current.stop()));
    expect(result.current.state.running).toBeNull();
    expect(result.current.state.session).toBeNull();

    act(() => {
      result.current.ask("Andra");
    });
    expect(calls).toHaveLength(2);
    expect(calls[1].request).not.toHaveProperty("session");
    await drive(() => {
      calls[0].end();
      calls[1].push({ type: "done", usage });
      calls[1].end();
    });
  });
});

describe("useLibraryLab: a refused request", () => {
  it("shows a 409 from the server, is not running and can start again", async () => {
    let seen: { url: string; body: unknown } | null = null;
    const transport: LibraryTransport = (request, signal) =>
      streamLibraryChat(request, signal, {
        fetchImpl: async (url, init) => {
          seen = { url: String(url), body: JSON.parse(String(init?.body)) };
          return new Response(JSON.stringify({ error: "Samtalet kan inte fortsätta. Börja ett nytt." }), {
            status: 409,
            headers: { "content-type": "application/json" },
          });
        },
      });
    const { result } = renderHook(() => useLibraryLab({ transport, storageNamespace: "test:use-library-lab" }));

    let started = false;
    act(() => {
      started = result.current.ask("Hej");
    });
    expect(started).toBe(true);
    await settle();

    expect(seen).toMatchObject({ body: { question: "Hej" } });
    expect(result.current.state.running).toBeNull();
    expect(result.current.state.questions[0]).toMatchObject({
      status: "error",
      error: "Samtalet kan inte fortsätta. Börja ett nytt.",
    });
    expect(result.current.state.messages.at(-1)).toMatchObject({
      role: "notice",
      tone: "error",
      text: "Samtalet kan inte fortsätta. Börja ett nytt.",
    });
  });

  it.each([
    ["a stream error", new LibraryStreamError("Servern svarade med fel (500).", 500), "Servern svarade med fel (500)."],
    ["a network failure", new TypeError("fetch failed"), "Kunde inte nå servern. Kontrollera nätet och försök igen."],
  ])("ends the turn with the message of %s", async (_name, error, message) => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Hej");
    });
    await drive(() => calls[0].fail(error));
    expect(result.current.state.running).toBeNull();
    expect(result.current.state.questions[0]).toMatchObject({ status: "error", error: message });
  });
});
