import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryChatEvent, LibraryChatRequest, LibraryUsage } from "@/lib/alina-library/contract";
import type { LibrarySketch, SketchOp } from "@/lib/alina-library/sketch/model";
import { applySketchOp, createEmptySketch } from "@/lib/alina-library/sketch/operations";
import { emptyLabBasis, type ProjectBasis, type ProjectBasisSave, type ProjectSketchStore } from "./lab-storage";
import { SKETCH_LOCKED_TEXT } from "./lab-text";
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
const rename = (name: string): SketchOp[] => [{ op: "set_name", name }];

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

describe("useLibraryLab: turn-taking while Alina answers", () => {
  it("refuses customer changes, undo and redo while running, but takes Alina's sketch", async () => {
    const { result, calls } = setup();
    act(() => {
      expect(result.current.apply(rename("Salong"), "name").ok).toBe(true);
      expect(result.current.apply(rename("Salong Ett"), "name").ok).toBe(true);
      result.current.undo();
    });
    const before = result.current.current();
    expect(before.name).toBe("Salong");
    expect(result.current.state.sketch.past).toHaveLength(1);
    expect(result.current.state.sketch.future).toHaveLength(1);

    let started = false;
    act(() => {
      started = result.current.ask("Lägg till en prissida");
    });
    expect(started).toBe(true);
    expect(calls).toHaveLength(1);
    const questionId = result.current.state.running;
    expect(questionId).not.toBeNull();

    let refused: ReturnType<typeof result.current.apply> | null = null;
    act(() => {
      refused = result.current.apply(rename("Kundens namn"), "overlay");
    });
    expect(refused).toEqual({ ok: false, reason: SKETCH_LOCKED_TEXT, needs: null });
    expect(result.current.state.opError).toEqual({ target: "overlay", reason: SKETCH_LOCKED_TEXT, needs: null });
    expect(result.current.current()).toBe(before);
    expect(result.current.state.sketch.present).toBe(before);

    act(() => result.current.undo());
    expect(result.current.state.sketch.present).toBe(before);
    act(() => result.current.redo());
    expect(result.current.state.sketch.present).toBe(before);
    expect(result.current.state.sketch.past).toHaveLength(1);
    expect(result.current.state.sketch.future).toHaveLength(1);

    const next = alinaSketch(before);
    await drive(() => calls[0].push({ type: "sketch", sketch: next, label: "Lade till sidan Priser", baseRevision: null }));
    expect(result.current.state.running).toBe(questionId);
    expect(result.current.state.sketch.present).toEqual(next);
    expect(result.current.current()).toEqual(next);
    expect(result.current.state.sketch.past.at(-1)).toMatchObject({ by: "alina", label: "Lade till sidan Priser" });
    expect(result.current.state.sketch.future).toEqual([]);
    expect(result.current.state.questions[0].sketchChanges).toEqual(["Lade till sidan Priser"]);
    expect(result.current.state.opError).toBeNull();

    await drive(() => {
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });
    expect(result.current.state.running).toBeNull();
  });
});

describe("useLibraryLab: stop", () => {
  it("ends the turn at once, aborts the request and unlocks the sketch before the stream closes", async () => {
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

    // The fake stream is still open: the customer can change the sketch anyway.
    let applied: ReturnType<typeof result.current.apply> | null = null;
    act(() => {
      applied = result.current.apply(rename("Efter stopp"), "name");
    });
    expect(applied).toMatchObject({ ok: true });
    expect(result.current.current().name).toBe("Efter stopp");
    expect(result.current.state.sketch.present.name).toBe("Efter stopp");
    expect(result.current.state.opError).toBeNull();

    await drive(() => calls[0].end());
    expect(result.current.state.running).toBeNull();
    expect(result.current.state.sketch.present.name).toBe("Efter stopp");
  });

  it("drops late events of a stopped question", async () => {
    const { result, calls } = setup();
    act(() => {
      result.current.ask("Hitta en hero");
    });
    await drive(() => calls[0].push({ type: "session", session: "ticket-1" }));
    act(() => result.current.stop());
    const stateAfterStop = result.current.state;
    const sketchAfterStop = result.current.current();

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
    expect(result.current.current()).toBe(sketchAfterStop);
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
  it("shows a 409 from the server, is not running and leaves the sketch editable", async () => {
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

    let applied: ReturnType<typeof result.current.apply> | null = null;
    act(() => {
      applied = result.current.apply(rename("Efter felet"), "name");
    });
    expect(applied).toMatchObject({ ok: true });
    expect(result.current.state.sketch.present.name).toBe("Efter felet");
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

    let applied: ReturnType<typeof result.current.apply> | null = null;
    act(() => {
      applied = result.current.apply(rename("Efter felet"), "name");
    });
    expect(applied).toMatchObject({ ok: true });
  });
});

describe("useLibraryLab: what the browser remembers", () => {
  // Strict Mode (next dev) runs the effects twice on mount: the second read must still find the stored sketch.
  it.each([false, true])("restores a stored sketch and keeps it in storage (strict mode %s)", (strict) => {
    const key = "test:use-library-lab:skiss";
    const stored = applySketchOp(createEmptySketch(), { op: "set_name", name: "Sparad skiss" }, "customer");
    if (!stored.ok) throw new Error(stored.reason);
    window.localStorage.setItem(key, JSON.stringify(stored.sketch));
    const fake = fakeTransport();
    const hook = renderHook(
      () => useLibraryLab({ transport: fake.transport, storageNamespace: "test:use-library-lab" }),
      { reactStrictMode: strict },
    );
    expect(hook.result.current.state.sketch.present.name).toBe("Sparad skiss");
    expect(JSON.parse(window.localStorage.getItem(key) ?? "null")?.name).toBe("Sparad skiss");
  });
});

type SaveInput = Parameters<ProjectSketchStore["save"]>[1];

/**
 * A project store that keeps one draft the way the preparation route does: a
 * save from the revision it holds goes through and gets the next one; any
 * other is stale and gets the current draft back.
 */
function fakeProjectStore(initial: ProjectBasis | null) {
  const saves: SaveInput[] = [];
  const box = {
    server: initial,
    readOk: true,
    lastSaveId: null as string | null,
    /** Answers the next save this way instead (the save itself may still go through). */
    next: null as ((input: SaveInput) => Promise<ProjectBasisSave> | ProjectBasisSave) | null,
  };
  const store: ProjectSketchStore = {
    read: vi.fn(async () => (box.readOk ? { ok: true as const, draft: box.server } : { ok: false as const, message: "Kunde inte läsas." })),
    save: vi.fn(async (_projectId: string, input: SaveInput): Promise<ProjectBasisSave> => {
      saves.push(input);
      const answer = box.next;
      box.next = null;
      if (answer) return answer(input);
      return commit(input);
    }),
  };
  // As the service: the same save id resent is the same save; any other from an old revision is stale.
  function commit(input: SaveInput): ProjectBasisSave {
    if (box.server && input.saveId === box.lastSaveId) return { ok: true, revision: box.server.revision };
    if ((box.server?.revision ?? null) !== input.baseRevision) return { ok: false, reason: "stale", current: box.server };
    box.server = { revision: (box.server?.revision ?? 0) + 1, basis: input.basis };
    box.lastSaveId = input.saveId;
    return { ok: true, revision: box.server.revision };
  }
  return { store, saves, box, commit };
}

function savedSketch(name: string): LibrarySketch {
  const result = applySketchOp(createEmptySketch(), { op: "set_name", name }, "customer");
  if (!result.ok) throw new Error(result.reason);
  return result.sketch;
}

/** Lets reads, debounced saves and the stream loop run to the end. */
async function settleAll(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await settle();
}

async function setupProject(initial: ProjectBasis | null, saveDebounceMs = 0) {
  const fake = fakeTransport();
  const project = fakeProjectStore(initial);
  const hook = renderHook(() =>
    useLibraryLab({
      transport: fake.transport,
      storageNamespace: "test:use-library-lab",
      projectId: "proj-1",
      projectStore: project.store,
      saveDebounceMs,
    }),
  );
  await settleAll();
  return { ...fake, ...project, result: hook.result, unmount: hook.unmount };
}

describe("useLibraryLab: the sketch kept on a project", () => {
  it("reads the sketch from the project's basis and saves a change from the revision it read", async () => {
    const stored = savedSketch("Sparad på projektet");
    const basis = { ...emptyLabBasis(), entry: "builder" as const, prompt: "En sajt för ett kafé.", sketch: stored };
    const { result, saves, box, store } = await setupProject({ revision: 3, basis });
    expect(store.read).toHaveBeenCalledWith("proj-1");
    expect(result.current.state.sketch.present).toEqual(stored);
    expect(result.current.projectSketch).toMatchObject({ mode: "project", status: "ready", revision: 3 });
    expect(saves).toEqual([]);

    act(() => {
      result.current.apply(rename("Kafé Linnea"), "name");
    });
    await settleAll();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ baseRevision: 3, by: "customer" });
    // The rest of the basis is kept as the server had it; only the sketch is the lab's.
    expect(saves[0].basis).toEqual({ ...basis, sketch: result.current.state.sketch.present });
    expect(box.server?.revision).toBe(4);
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 4 });
    // The browser keeps no copy of a project's sketch.
    expect(window.localStorage.getItem("test:use-library-lab:skiss")).toBeNull();
  });

  it("writes the project's first draft from no revision, and reads it back the same", async () => {
    const { result, saves, box } = await setupProject(null);
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: null });
    act(() => {
      result.current.apply(rename("Ny skiss"), "name");
    });
    await settleAll();
    expect(saves[0]).toMatchObject({ baseRevision: null, by: "customer", basis: { entry: "lab", prompt: "" } });
    expect(box.server?.basis.sketch).toEqual(result.current.state.sketch.present);
  });

  it("saves nothing when the project could not be read", async () => {
    const fake = fakeTransport();
    const project = fakeProjectStore({ revision: 1, basis: emptyLabBasis() });
    project.box.readOk = false;
    const hook = renderHook(() =>
      useLibraryLab({ transport: fake.transport, projectId: "proj-1", projectStore: project.store, saveDebounceMs: 0 }),
    );
    await settleAll();
    expect(hook.result.current.projectSketch).toMatchObject({ status: "error", message: "Kunde inte läsas." });
    act(() => {
      hook.result.current.apply(rename("Får inte skriva över"), "name");
    });
    await settleAll();
    expect(project.saves).toEqual([]);
  });

  it("stops at a stale save until the customer chooses, and never overwrites by itself", async () => {
    const { result, saves, box } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    // Saved from another tab meanwhile.
    box.server = { revision: 2, basis: { ...emptyLabBasis(), sketch: savedSketch("Från andra fliken") } };
    act(() => {
      result.current.apply(rename("Min ändring"), "name");
    });
    await settleAll();
    expect(saves).toHaveLength(1);
    expect(result.current.projectSketch.status).toBe("stale");
    expect(box.server.revision).toBe(2);

    act(() => {
      result.current.apply(rename("Min andra ändring"), "name");
    });
    await settleAll();
    expect(saves).toHaveLength(1);

    act(() => result.current.resolveStale("mine"));
    await settleAll();
    expect(saves[1]).toMatchObject({ baseRevision: 2, by: "customer" });
    expect(box.server.basis.sketch?.name).toBe("Min andra ändring");
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 3 });
  });

  it("loads the saved sketch when the customer chooses the server's", async () => {
    const { result, box } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    box.server = { revision: 2, basis: { ...emptyLabBasis(), sketch: savedSketch("Från andra fliken") } };
    act(() => {
      result.current.apply(rename("Min ändring"), "name");
    });
    await settleAll();
    act(() => result.current.resolveStale("server"));
    await settleAll();
    expect(result.current.state.sketch.present.name).toBe("Från andra fliken");
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 2 });
  });

  // §5 prov 16.
  it("asks from the revision the customer's waiting change made, and saves Alina's change from it", async () => {
    const { result, calls, saves } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    act(() => {
      result.current.apply(rename("Kundens namn"), "name");
      result.current.ask("Lägg till en prissida");
    });
    await settleAll();
    expect(saves.map((save) => [save.baseRevision, save.by])).toEqual([[1, "customer"]]);
    expect(calls[0].request.baseRevision).toBe(2);

    const next = alinaSketch(result.current.current());
    await drive(() => calls[0].push({ type: "sketch", sketch: next, label: "Lade till sidan Priser", baseRevision: 2 }));
    expect(result.current.state.sketch.present).toEqual(next);
    const more = applySketchOp(next, { op: "add_route", path: "/om-oss", title: "Om oss" }, "alina");
    if (!more.ok) throw new Error(more.reason);
    await settleAll();
    // A second change in the same answer still builds on what the first one saved.
    await drive(() => calls[0].push({ type: "sketch", sketch: more.sketch, label: "Lade till sidan Om oss", baseRevision: 2 }));
    await settleAll();
    expect(result.current.state.sketch.present).toEqual(more.sketch);
    expect(saves.slice(1).map((save) => [save.baseRevision, save.by])).toEqual([[2, "alina"], [3, "alina"]]);
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 4, proposal: null });
  });

  it("shows a late change from Alina as a proposal, not applied, and applies it only when asked", async () => {
    const { result, calls, saves } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    act(() => {
      result.current.ask("Lägg till en prissida");
    });
    await settleAll();
    expect(calls[0].request.baseRevision).toBe(1);
    const before = result.current.current();

    // The event says it was made from revision 0: the basis has moved on since.
    const late = alinaSketch(before);
    await drive(() => calls[0].push({ type: "sketch", sketch: late, label: "Lade till sidan Priser", baseRevision: 0 }));
    expect(result.current.state.sketch.present).toBe(before);
    expect(result.current.projectSketch.proposal).toMatchObject({ label: "Lade till sidan Priser", baseRevision: 0 });
    expect(result.current.state.messages.at(-1)).toMatchObject({ role: "notice", tone: "info" });
    await drive(() => {
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });
    await settleAll();
    expect(saves).toEqual([]);

    act(() => result.current.applyAlinaProposal());
    await settleAll();
    expect(result.current.state.sketch.present).toEqual(late);
    expect(result.current.projectSketch.proposal).toBeNull();
    expect(saves[0]).toMatchObject({ baseRevision: 1, by: "customer" });
  });

  it("turns Alina's change into a proposal when the customer saved elsewhere after the question, and brings the saved sketch back", async () => {
    const { result, calls, saves, box } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    act(() => {
      result.current.ask("Lägg till en prissida");
    });
    await settleAll();
    // The customer saved revision 2 from another tab while Alina worked.
    const customers = savedSketch("Kundens nya namn");
    box.server = { revision: 2, basis: { ...emptyLabBasis(), sketch: customers } };

    const next = alinaSketch(result.current.current());
    await drive(() => calls[0].push({ type: "sketch", sketch: next, label: "Lade till sidan Priser", baseRevision: 1 }));
    await settleAll();
    expect(saves.map((save) => [save.baseRevision, save.by])).toEqual([[1, "alina"]]);
    expect(box.server.revision).toBe(2);
    expect(box.server.basis.sketch).toEqual(customers);
    expect(result.current.state.sketch.present).toEqual(customers);
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 2, proposal: { sketch: next, baseRevision: 1 } });

    // A later change in the same answer builds on the refused one: also a proposal.
    const later = applySketchOp(next, { op: "add_route", path: "/om-oss", title: "Om oss" }, "alina");
    if (!later.ok) throw new Error(later.reason);
    await drive(() => calls[0].push({ type: "sketch", sketch: later.sketch, label: "Lade till sidan Om oss", baseRevision: 1 }));
    await settleAll();
    expect(result.current.state.sketch.present).toEqual(customers);
    expect(result.current.projectSketch.proposal).toMatchObject({ sketch: later.sketch, label: "Lade till sidan Om oss" });
    expect(saves).toHaveLength(1);
  });

  // Review F3.
  it("resends the same waiting save with the same id, so a lost answer to a save that went through is not refused", async () => {
    const { result, saves, box, commit } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    // The save goes through on the server, but its answer is lost on the way back.
    box.next = (input) => {
      commit(input);
      return { ok: false, reason: "error", message: "Nätet föll bort." };
    };
    act(() => {
      result.current.apply(rename("Kundens namn"), "name");
    });
    await settleAll();
    expect(result.current.projectSketch).toMatchObject({ status: "error", message: "Nätet föll bort." });
    expect(box.server?.revision).toBe(2);

    // Asking sends the waiting change first: the same content from the same revision, with the same id.
    act(() => {
      result.current.ask("Lägg till en prissida");
    });
    await settleAll();
    expect(saves).toHaveLength(2);
    expect(saves[1].saveId).toBe(saves[0].saveId);
    expect(saves[1].baseRevision).toBe(1);
    expect(result.current.projectSketch).toMatchObject({ status: "ready", revision: 2 });
    expect(box.server?.revision).toBe(2);

    // New content gets a new id.
    act(() => result.current.stop());
    act(() => {
      result.current.apply(rename("Ett nytt namn"), "name");
    });
    await settleAll();
    expect(saves[2].saveId).not.toBe(saves[0].saveId);
    expect(saves[2].baseRevision).toBe(2);
  });

  // Review F4.
  it("still sends a change made during a save when the lab is closed, from the revision that save made", async () => {
    const { result, saves, box, commit, unmount } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } });
    let release: () => void = () => {};
    box.next = (input) => new Promise((resolve) => {
      release = () => resolve(commit(input));
    });
    act(() => {
      result.current.apply(rename("Första"), "name");
    });
    await settleAll();
    expect(saves).toHaveLength(1);
    act(() => {
      result.current.apply(rename("Andra"), "name");
    });
    unmount();
    await act(async () => release());
    await settleAll();
    expect(saves.map((save) => [save.baseRevision, save.basis.sketch?.name])).toEqual([[1, "Första"], [2, "Andra"]]);
    expect(box.server?.basis.sketch?.name).toBe("Andra");
  });

  it("makes Alina's change a proposal while a save is stale, and keeps an unsaved one as a proposal when the saved sketch is loaded", async () => {
    const { result, calls, box } = await setupProject({ revision: 1, basis: { ...emptyLabBasis(), sketch: savedSketch("Ett") } }, 60_000);
    // Alina's change lands on the board; the long pause means it is not saved yet.
    act(() => {
      result.current.ask("Lägg till en prissida");
    });
    await settleAll();
    const withAlina = alinaSketch(result.current.current());
    await drive(() => calls[0].push({ type: "sketch", sketch: withAlina, label: "Lade till sidan Priser", baseRevision: 1 }));
    await drive(() => {
      calls[0].push({ type: "done", usage });
      calls[0].end();
    });
    expect(result.current.state.sketch.present).toEqual(withAlina);
    act(() => {
      result.current.apply(rename("Kundens namn"), "name");
    });
    // Saved from another tab meanwhile; the next question sends the waiting change first and finds it stale.
    box.server = { revision: 2, basis: { ...emptyLabBasis(), sketch: savedSketch("Från andra fliken") } };
    act(() => {
      result.current.ask("Och en kontaktsida");
    });
    await settleAll();
    expect(result.current.projectSketch.status).toBe("stale");

    const more = applySketchOp(result.current.current(), { op: "add_route", path: "/kontakt", title: "Kontakt" }, "alina");
    if (!more.ok) throw new Error(more.reason);
    const board = result.current.current();
    await drive(() => calls[1].push({ type: "sketch", sketch: more.sketch, label: "Lade till sidan Kontakt", baseRevision: 1 }));
    expect(result.current.state.sketch.present).toBe(board);
    expect(result.current.projectSketch.proposal).toMatchObject({ label: "Lade till sidan Kontakt" });
    await drive(() => {
      calls[1].push({ type: "done", usage });
      calls[1].end();
    });

    act(() => result.current.dismissAlinaProposal());
    act(() => result.current.resolveStale("server"));
    await settleAll();
    expect(result.current.state.sketch.present.name).toBe("Från andra fliken");
    // The first answer's change was on the board but never saved: it is a proposal now, not gone.
    expect(result.current.projectSketch.proposal).toMatchObject({ label: "Lade till sidan Priser" });
    expect(result.current.projectSketch.proposal?.sketch.routes.map((route) => route.path)).toContain("/priser");
  });
});
