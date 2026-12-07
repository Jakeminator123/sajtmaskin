import { beforeEach, describe, expect, it, vi } from "vitest";
const getRedis = vi.hoisted(() => vi.fn());
// The platform keeps an invocation alive only for promises handed to after().
const platform = vi.hoisted(() => ({ kept: [] as Promise<unknown>[], outsideRequest: false }));
vi.mock("@/lib/data/redis", () => ({ getRedis }));
vi.mock("@/lib/config", () => ({ REDIS_KEY_PREFIX: "test:" }));
vi.mock("next/server", () => ({
  after: (task: Promise<unknown>) => {
    if (platform.outsideRequest) throw new Error("`after` was called outside a request scope.");
    platform.kept.push(task);
  },
}));

import { createPlanModeStream } from "./plan-mode-stream";
import {
  detachGenerationFromClient,
  followClientAfterAll,
  GenerationStoppedError,
  generationAbortSignal,
  keepGenerationCleanupAlive,
  runWithGenerationWork,
  stopGenerationHere,
  trackGenerationWork,
  watchGenerationStop,
} from "./generation-work";
import {
  acquireChatGenerationLock,
  acquireUserGenerationLock,
  bindChatGenerationLockToResponse,
  bindUserGenerationLockToResponse,
  resetChatGenerationLocksForTests,
} from "./generation-lock";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  getRedis.mockReturnValue(null);
  resetChatGenerationLocksForTests();
  platform.kept.length = 0;
});

/** Resolves when everything the invocation was kept alive for has finished. */
const invocationIdle = () => Promise.all(platform.kept);

describe("generation execution lifecycle", () => {
  it("holds canceled plan admission through pending persistence and billing, then permits retry", async () => {
    const persistence = deferred();
    const billing = deferred();
    const persist = vi.fn(() => persistence.promise);
    const commit = vi.fn(() => billing.promise);
    const upstreamCanceled = vi.fn();
    const response = await runWithGenerationWork(async (completion) => {
      const admission = await acquireUserGenerationLock("user-1");
      if (admission.status !== "acquired") throw new Error("admission failed");
      const stream = createPlanModeStream({
        pipelineStream: new ReadableStream<Uint8Array>({ cancel: upstreamCanceled }),
        meta: {},
        resolvePlanArtifact: () => null,
        persistAssistantSummary: persist,
        buildDonePayload: () => ({}),
        commitCredits: commit,
      });
      return bindUserGenerationLockToResponse(
        new Response(stream, { headers: { "content-type": "text/event-stream" } }),
        admission.lock,
        undefined,
        completion(),
      );
    });
    await response.body!.cancel("client left");
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(upstreamCanceled).toHaveBeenCalledOnce();
    expect(await acquireUserGenerationLock("user-1")).toEqual({ status: "held" });
    persistence.resolve();
    await vi.waitFor(() => expect(commit).toHaveBeenCalledOnce());
    expect(await acquireUserGenerationLock("user-1")).toEqual({ status: "held" });
    billing.resolve();
    await vi.waitFor(async () => {
      expect(await acquireUserGenerationLock("user-1")).toMatchObject({ status: "acquired" });
    });
  });

  it("keeps overlapping request executions isolated and observes rejected cleanup", async () => {
    const first = deferred();
    const second = deferred();
    const done1 = vi.fn();
    const done2 = vi.fn();
    const run1 = runWithGenerationWork(async (completion) => {
      trackGenerationWork(() => first.promise);
      await completion();
      done1();
    });
    const run2 = runWithGenerationWork(async (completion) => {
      trackGenerationWork(async () => { await second.promise; throw new Error("settlement failed"); });
      await completion();
      done2();
    });
    second.resolve();
    await run2;
    expect(done2).toHaveBeenCalledOnce();
    expect(done1).not.toHaveBeenCalled();
    first.resolve();
    await run1;
    expect(done1).toHaveBeenCalledOnce();
  });
});

describe("cleanup survives the end of the response", () => {
  /** Redis whose release (compare-and-delete) answers only when told to. */
  function slowReleaseRedis() {
    const values = new Map<string, string>();
    const releases = deferred();
    getRedis.mockReturnValue({
      set: vi.fn(async (key: string, token: string) => {
        if (values.has(key)) return null;
        values.set(key, token);
        return "OK";
      }),
      eval: vi.fn(async (_script: string, _count: number, key: string, token: string) => {
        await releases.promise;
        if (values.get(key) === token) values.delete(key);
        return 1;
      }),
    });
    return { values, releases };
  }

  async function settleTicks() {
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  it("keeps a left build's invocation alive until billing, the receipt and both locks are done", async () => {
    const redis = slowReleaseRedis();
    const persistence = deferred();
    const billing = deferred();
    const settleReceipt = vi.fn(async () => {});
    const response = await runWithGenerationWork(async (completion) => {
      const chat = await acquireChatGenerationLock("chat-left");
      const account = await acquireUserGenerationLock("user-left");
      if (chat.status !== "acquired" || account.status !== "acquired") throw new Error("admission failed");
      const stream = createPlanModeStream({
        pipelineStream: new ReadableStream<Uint8Array>(),
        meta: {},
        resolvePlanArtifact: () => null,
        persistAssistantSummary: () => persistence.promise,
        buildDonePayload: () => ({}),
        commitCredits: () => billing.promise,
      });
      const work = completion()!;
      // Same wiring as the stream handlers' tail.
      keepGenerationCleanupAlive(work.then(settleReceipt));
      return bindUserGenerationLockToResponse(
        bindChatGenerationLockToResponse(
          new Response(stream, { headers: { "content-type": "text/event-stream" } }), chat.lock,
        ),
        account.lock, undefined, work,
      );
    });
    let idle = false;
    void invocationIdle().then(() => { idle = true; });

    await response.body!.cancel("client left");
    persistence.resolve();
    billing.resolve();
    await vi.waitFor(() => expect(settleReceipt).toHaveBeenCalledOnce());
    await settleTicks();
    // Billing and the receipt are done, but the locks are still being freed.
    expect(idle).toBe(false);
    expect(redis.values.size).toBe(2);

    redis.releases.resolve();
    await vi.waitFor(() => expect(idle).toBe(true));
    expect(redis.values.size).toBe(0);
  });

  it("keeps the release of a refused request alive as well", async () => {
    const redis = slowReleaseRedis();
    const chat = await acquireChatGenerationLock("chat-refused");
    if (chat.status !== "acquired") throw new Error("admission failed");
    bindChatGenerationLockToResponse(Response.json({ error: "nope" }, { status: 409 }), chat.lock);
    let idle = false;
    void invocationIdle().then(() => { idle = true; });
    await settleTicks();
    expect(idle).toBe(false);
    redis.releases.resolve();
    await vi.waitFor(() => expect(idle).toBe(true));
    expect(redis.values.size).toBe(0);
  });

  it("H24: registers the keepalive of a build with a receipt before any of its work starts", async () => {
    let keptAtStart = -1;
    await runWithGenerationWork(async () => { keptAtStart = platform.kept.length; }, { outlivesClient: true });
    expect(keptAtStart).toBe(1);
    await invocationIdle();
    platform.kept.length = 0;
    // A build without a receipt follows its client, as before: nothing to keep alive up front.
    await runWithGenerationWork(async () => { keptAtStart = platform.kept.length; });
    expect(keptAtStart).toBe(0);
  });

  it("runs the cleanup unchanged where no request scope exists", async () => {
    const cleanup = deferred();
    const done = vi.fn();
    platform.outsideRequest = true;
    try {
      expect(() => keepGenerationCleanupAlive(cleanup.promise.then(done))).not.toThrow();
      expect(() => keepGenerationCleanupAlive(Promise.reject(new Error("cleanup failed")))).not.toThrow();
      cleanup.resolve();
      await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    } finally {
      platform.outsideRequest = false;
    }
  });
});

describe("H24: a build with a receipt runs to its end when the customer leaves", () => {
  const sse = { headers: { "content-type": "text/event-stream" } };
  const encoder = new TextEncoder();

  /** An engine like the real one: it writes until it is done and stops on its build signal. */
  function engine(signal: AbortSignal) {
    const gate = deferred();
    const cancelled = vi.fn();
    const outcome = { version: null as string | null, stoppedBy: undefined as unknown };
    let finished!: Promise<void>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        finished = trackGenerationWork(async () => {
          controller.enqueue(encoder.encode("event: progress\ndata: {}\n\n"));
          await gate.promise;
          if (signal.aborted) {
            outcome.stoppedBy = signal.reason;
            try { controller.close(); } catch { /* the reader cancelled */ }
            return;
          }
          // Unguarded on purpose: a write to a cancelled stream throws and ends the build.
          controller.enqueue(encoder.encode("event: content\ndata: {}\n\n"));
          outcome.version = "ver_left";
          controller.enqueue(encoder.encode("event: done\ndata: {}\n\n"));
          controller.close();
        });
      },
      cancel: cancelled,
    });
    return { stream, gate, cancelled, outcome, finished: () => finished };
  }

  async function startBuild(client: AbortController, options: { outlivesClient: boolean; stopId?: string; stopRequested?: () => Promise<boolean> }) {
    let build!: ReturnType<typeof engine>;
    let signal!: AbortSignal;
    const response = await runWithGenerationWork(async (completion) => {
      const req = new Request("https://example.com/api/engine/chats/stream", { method: "POST", signal: client.signal });
      const account = await acquireUserGenerationLock("user-h24");
      if (account.status !== "acquired") throw new Error("admission failed");
      signal = generationAbortSignal(req);
      if (options.stopId && options.stopRequested) watchGenerationStop(options.stopId, options.stopRequested, 5);
      build = engine(signal);
      return detachGenerationFromClient(bindUserGenerationLockToResponse(
        new Response(build.stream, sse), account.lock, signal, completion(),
      ));
    }, { clientSignal: client.signal, outlivesClient: options.outlivesClient });
    return { response, build, signal };
  }

  /** What Next does when the tab closes: the request signal aborts, then the body is cancelled. */
  async function leave(client: AbortController, response: Response) {
    const reader = response.body!.getReader();
    await reader.read();
    client.abort(new DOMException("The client closed the connection", "AbortError"));
    await reader.cancel("client left");
  }

  it("keeps building after the client leaves, saves the version and frees the account lock", async () => {
    const client = new AbortController();
    const { response, build, signal } = await startBuild(client, { outlivesClient: true });
    await leave(client, response);
    expect(signal.aborted).toBe(false);
    expect(await acquireUserGenerationLock("user-h24")).toEqual({ status: "held" });

    build.gate.resolve();
    await expect(build.finished()).resolves.toBeUndefined();
    expect(build.outcome.version).toBe("ver_left");
    expect(build.cancelled).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      expect(await acquireUserGenerationLock("user-h24")).toMatchObject({ status: "acquired" });
    });
    await invocationIdle();
  });

  it("still delivers every byte to a client that stays", async () => {
    const client = new AbortController();
    const { response, build } = await startBuild(client, { outlivesClient: true });
    build.gate.resolve();
    const text = await response.text();
    expect(text).toContain("event: done");
    expect(build.outcome.version).toBe("ver_left");
  });

  it("stops on Avbryt written to shared state by another instance, the same way a disconnect stopped it", async () => {
    const shared = { stopRequested: false };
    const client = new AbortController();
    const { response, build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:other-instance", stopRequested: async () => shared.stopRequested,
    });
    const reader = response.body!.getReader();
    await reader.read();
    shared.stopRequested = true;
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(signal.reason).toBeInstanceOf(GenerationStoppedError);
    // The engine's cancel path runs as it did when a client left before H24.
    await vi.waitFor(() => expect(build.cancelled).toHaveBeenCalledOnce());
    expect(await reader.read()).toEqual({ done: true, value: undefined });

    build.gate.resolve();
    await build.finished();
    expect(build.outcome.version).toBeNull();
    expect(build.outcome.stoppedBy).toBeInstanceOf(GenerationStoppedError);
    await vi.waitFor(async () => {
      expect(await acquireUserGenerationLock("user-h24")).toMatchObject({ status: "acquired" });
    });
  });

  it("ignores a failed read of the shared stop and keeps building", async () => {
    const client = new AbortController();
    const stopRequested = vi.fn(async () => { throw new Error("database unavailable"); });
    const { response, build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:read-fails", stopRequested,
    });
    await vi.waitFor(() => expect(stopRequested.mock.calls.length).toBeGreaterThan(1));
    expect(signal.aborted).toBe(false);
    build.gate.resolve();
    expect(await response.text()).toContain("event: done");
  });

  it("can still be stopped after a read of the shared stop that never answers", async () => {
    const shared = { stopRequested: false };
    const client = new AbortController();
    const stopRequested = vi.fn<() => Promise<boolean>>()
      // A connection the pooler dropped silently: the read neither answers nor fails.
      .mockImplementationOnce(() => new Promise<boolean>(() => {}))
      .mockImplementation(async () => shared.stopRequested);
    const { build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:read-hangs", stopRequested,
    });
    await vi.waitFor(() => expect(stopRequested).toHaveBeenCalled());
    shared.stopRequested = true;
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(signal.reason).toBeInstanceOf(GenerationStoppedError);
    build.gate.resolve();
    await build.finished();
  });

  it("gives up on only a few hung reads, so the poll cannot take the build's database connections", async () => {
    const client = new AbortController();
    const stopRequested = vi.fn(() => new Promise<boolean>(() => {}));
    const { response, build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:reads-hang", stopRequested,
    });
    await vi.waitFor(() => expect(stopRequested).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(stopRequested).toHaveBeenCalledTimes(2);
    expect(signal.aborted).toBe(false);
    build.gate.resolve();
    expect(await response.text()).toContain("event: done");
  });

  it("treats a reader of the shared stop that throws at once as a failed read", async () => {
    const client = new AbortController();
    const stopRequested = vi.fn((): Promise<boolean> => { throw new Error("no database client"); });
    const { response, build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:read-throws", stopRequested,
    });
    await vi.waitFor(() => expect(stopRequested.mock.calls.length).toBeGreaterThan(1));
    expect(signal.aborted).toBe(false);
    build.gate.resolve();
    expect(await response.text()).toContain("event: done");
  });

  it("ends the body of a client that had already left, and builds on", async () => {
    const client = new AbortController();
    client.abort(new DOMException("The client closed the connection", "AbortError"));
    const { response, build, signal } = await startBuild(client, { outlivesClient: true });
    const first = await Promise.race([
      response.body!.getReader().read(),
      new Promise<"open">((resolve) => setTimeout(() => resolve("open"), 100)),
    ]);
    expect(first).toEqual({ done: true, value: undefined });
    expect(signal.aborted).toBe(false);
    build.gate.resolve();
    await build.finished();
    expect(build.outcome.version).toBe("ver_left");
    await invocationIdle();
  });

  it("stops at once when Avbryt reaches the instance that runs the build, and only while it runs", async () => {
    const client = new AbortController();
    const { response, build, signal } = await startBuild(client, {
      outlivesClient: true, stopId: "build_request:here", stopRequested: async () => false,
    });
    expect(stopGenerationHere("build_request:someone-else")).toBe(false);
    expect(stopGenerationHere("build_request:here")).toBe(true);
    expect(signal.reason).toBeInstanceOf(GenerationStoppedError);
    await vi.waitFor(() => expect(build.cancelled).toHaveBeenCalledOnce());
    build.gate.resolve();
    await build.finished();
    await response.body?.cancel().catch(() => {});
    await invocationIdle();
    expect(stopGenerationHere("build_request:here")).toBe(false);
  });

  it("leaves a build without a receipt as before: it stops with its client", async () => {
    const client = new AbortController();
    const { response, build, signal } = await startBuild(client, { outlivesClient: false });
    await leave(client, response);
    expect(signal.aborted).toBe(true);
    expect(build.cancelled).toHaveBeenCalledOnce();
    build.gate.resolve();
    await build.finished();
    expect(build.outcome.version).toBeNull();
  });

  it("returns the response of a build that follows its client untouched", async () => {
    const original = new Response(new ReadableStream(), sse);
    const kept = await runWithGenerationWork(async () => detachGenerationFromClient(original));
    expect(kept).toBe(original);
  });

  it("follows the client after all when the order got no receipt", async () => {
    const client = new AbortController();
    let signal!: AbortSignal;
    let detached!: Response;
    const original = new Response(new ReadableStream(), sse);
    await runWithGenerationWork(async () => {
      followClientAfterAll();
      signal = generationAbortSignal(new Request("https://example.com", { signal: client.signal }));
      detached = detachGenerationFromClient(original);
    }, { clientSignal: client.signal, outlivesClient: true });
    expect(detached).toBe(original);
    client.abort();
    expect(signal.aborted).toBe(true);
  });
});
