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
import { keepGenerationCleanupAlive, runWithGenerationWork, trackGenerationWork } from "./generation-work";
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
