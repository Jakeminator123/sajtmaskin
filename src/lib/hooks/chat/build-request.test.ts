import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindPendingBuildChat, buildRequestIntent, ConfirmedBuildFailure, finishBuildRequest, followReplayedBuildRequest, isDefiniteBuildRejection, pendingBuildRequest, recoverableBuildRequestId } from "./build-request";

describe("build order identity across interrupted streams", () => {
  beforeEach(() => sessionStorage.clear());
  it("keeps init's original URL/body when retrying after its chat id arrived", () => {
    const scope = crypto.randomUUID();
    const intent = buildRequestIntent("Bygg en sajt", {});
    const original = pendingBuildRequest(scope + ":new", intent, "/api/engine/chats/stream", { message: "Bygg en sajt", system: "saved" });
    bindPendingBuildChat(original.scope, original.id, "chat");
    expect(pendingBuildRequest(scope + ":chat", intent, "/api/engine/chats/chat/stream", { message: "Bygg en sajt" }, { scope: original.scope, chatId: "chat" }))
      .toEqual({ ...original, chatId: "chat" });
    expect(pendingBuildRequest(scope + ":other", intent, "/api/engine/chats/other/stream", {}, { scope: original.scope, chatId: "other" }).id).not.toBe(original.id);
  });
  it("gives an intentionally repeated identical order a new id after successful completion", () => {
    const scope = crypto.randomUUID();
    const a = pendingBuildRequest(scope, "same", "/stream", { message: "same" });
    finishBuildRequest(scope, a.id);
    expect(pendingBuildRequest(scope, "same", "/stream", { message: "same" }).id).not.toBe(a.id);
  });
  it("a clarification answer is a new intent and stale completion cannot clear it", () => {
    const scope = crypto.randomUUID();
    const a = pendingBuildRequest(scope, "question", "/stream", {});
    const b = pendingBuildRequest(scope, "answer", "/stream", {});
    finishBuildRequest(scope, a.id);
    expect(pendingBuildRequest(scope, "answer", "/other", {}).id).toBe(b.id);
  });
  it("different projects do not share pending orders", () => {
    expect(pendingBuildRequest(crypto.randomUUID(), "same", "/stream", {}).id)
      .not.toBe(pendingBuildRequest(crypto.randomUUID(), "same", "/stream", {}).id);
  });
  it("retains the same identity when a concurrent send hits the account/chat lock before acceptance", () => {
    expect(isDefiniteBuildRejection(409, { reason: "generation_in_progress" })).toBe(false);
    expect(isDefiniteBuildRejection(503, { reason: "generation_lock_unavailable" })).toBe(false);
    expect(isDefiniteBuildRejection(429, { error: "rate_limit" })).toBe(false);
    expect(isDefiniteBuildRejection(409, {})).toBe(false);
    expect(isDefiniteBuildRejection(409, { reason: "draft_needs_first_build" })).toBe(true);
    // B9: the register address guard refused before anything was saved.
    expect(isDefiniteBuildRejection(409, { reason: "unconfirmed_register_address" })).toBe(true);
    // B1 on #2290: the guard on our cost refused the build start before any work.
    expect(isDefiniteBuildRejection(409, { reason: "our_cost_retry_limit" })).toBe(true);
    expect(isDefiniteBuildRejection(401, { requiresAuth: true })).toBe(true);
    expect(isDefiniteBuildRejection(412, { error: "tier3_env_not_ready" })).toBe(true);
  });
  it("changed attachments produce a new intent", () => {
    expect(buildRequestIntent("same", { attachments: ["a"] })).not.toBe(buildRequestIntent("same", { attachments: ["b"] }));
  });
  it("keeps the in-memory order when storage reads null and writes fail, until that order closes", () => {
    const projectId = crypto.randomUUID();
    const scope = `${projectId}:quota-chat`;
    const get = vi.spyOn(Storage.prototype, "getItem").mockReturnValue(null);
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    try {
      const intent = buildRequestIntent("same", { options: {} });
      const url = "/api/engine/chats/quota-chat/stream";
      const original = pendingBuildRequest(scope, intent, url, { message: "same" });
      const row = { role: "user", content: "same", pendingBuildRequestId: original.id };
      expect(pendingBuildRequest(scope, intent, url, { message: "same" }).id).toBe(original.id);
      expect(recoverableBuildRequestId(projectId, "quota-chat", row)).toBe(original.id);
      finishBuildRequest(scope, original.id);
      expect(recoverableBuildRequestId(projectId, "quota-chat", row)).toBeUndefined();
      expect(pendingBuildRequest(scope, intent, url, { message: "same" }).id).not.toBe(original.id);
    } finally { get.mockRestore(); set.mockRestore(); }
  });
});

describe("read-only receipt following", () => {
  it.each([undefined, "this-order-version"])("returns only the receipt's version identity, independent of later chat snapshots (%s)", async versionId => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ state: "completed", ...(versionId && { versionId }) }))
      .mockResolvedValueOnce(Response.json({ id: "chat", messages: [{ id: "other-run", role: "assistant", content: "Another run completed", versionId: "newer-unrelated-version" }] }));
    vi.stubGlobal("fetch", fetch);
    try {
      expect(await followReplayedBuildRequest("chat", crypto.randomUUID(), new AbortController().signal, vi.fn(), vi.fn()))
        .toEqual(versionId ? { versionId } : {});
    } finally { vi.unstubAllGlobals(); }
  });
  it("bounds polling with the shared backoff and retains the order at its deadline", async () => {
    vi.useFakeTimers();
    const scope = crypto.randomUUID();
    const order = pendingBuildRequest(scope, "same", "/stream", {});
    const fetch = vi.fn(async () => Response.json({ state: "pending" }));
    const displayed = vi.fn();
    vi.stubGlobal("fetch", fetch);
    try {
      const following = followReplayedBuildRequest("chat", order.id, new AbortController().signal, displayed, vi.fn());
      const stopped = expect(following).rejects.toThrow("Försök återansluta igen");
      await vi.advanceTimersByTimeAsync(21 * 60_000);
      await stopped;
      expect(fetch.mock.calls.length).toBeLessThan(90);
      expect(displayed).not.toHaveBeenCalled();
      expect(pendingBuildRequest(scope, "same", "/stream", {}).id).toBe(order.id);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
  it.each(["waiting", "fetch", "snapshot"])("stops at abort during %s without late snapshots or another poll", async boundary => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const displayed = vi.fn();
    let release!: (response: Response) => void;
    const late = new Promise<Response>(resolve => { release = resolve; });
    let reached!: () => void;
    const boundaryReached = new Promise<void>(resolve => { reached = resolve; });
    const fetch = vi.fn().mockImplementation((_url, init) => {
      expect(init.method).toBeUndefined();
      if (boundary === "fetch" || (boundary === "snapshot" && fetch.mock.calls.length === 2)) { reached(); return late; }
      return Promise.resolve(Response.json({ state: boundary === "snapshot" ? "completed" : "pending" }));
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const following = followReplayedBuildRequest("chat", crypto.randomUUID(), abort.signal, displayed, reached);
      const rejected = expect(following).rejects.toMatchObject({ name: "AbortError" });
      await boundaryReached;
      abort.abort();
      release(Response.json(boundary === "snapshot" ? { id: "chat", messages: [] } : { state: "completed" }));
      await rejected;
      await vi.advanceTimersByTimeAsync(5000);
      expect(displayed).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(boundary === "snapshot" ? 2 : 1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
  });
  it.each(["failed", "unknown"])("distinguishes confirmed failure from an uncertain legacy result (%s)", async state => {
    const displayed = vi.fn();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ state }))
      .mockResolvedValueOnce(Response.json({ id: "chat", messages: [{ id: "old", role: "assistant", content: "Old question" }] }));
    vi.stubGlobal("fetch", fetch);
    try {
      const following = followReplayedBuildRequest("chat", crypto.randomUUID(), new AbortController().signal, displayed, vi.fn());
      if (state === "failed") {
        await expect(following).rejects.toBeInstanceOf(ConfirmedBuildFailure);
        expect(displayed).not.toHaveBeenCalled();
      } else {
        await expect(following).rejects.not.toBeInstanceOf(ConfirmedBuildFailure);
        expect(displayed).not.toHaveBeenCalled();
      }
      expect(fetch).toHaveBeenCalledOnce();
    } finally { vi.unstubAllGlobals(); }
  });
});
