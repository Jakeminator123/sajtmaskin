import { beforeEach, describe, expect, it, vi } from "vitest";
import { bindPendingBuildChat, buildRequestIntent, finishBuildRequest, isDefiniteBuildRejection, pendingBuildRequest, recoverableBuildRequestId } from "./build-request";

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
