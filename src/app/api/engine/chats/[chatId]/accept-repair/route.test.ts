import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getEngineVersionForChatByIdForRequest = vi.hoisted(() => vi.fn());
const acceptRepair = vi.hoisted(() => vi.fn());
const getLatestVersion = vi.hoisted(() => vi.fn());
const hasActiveVersionLease = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const settleGenerationBillingAfterVerification = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/services/generation-billing", () => ({
  settleGenerationBillingAfterVerification,
}));

vi.mock("@/lib/tenant", () => ({
  getEngineVersionForChatByIdForRequest,
}));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  acceptRepair,
  getLatestVersion,
  hasActiveVersionLease,
}));

vi.mock("@/lib/db/services/version-errors", () => ({
  createEngineVersionErrorLogs,
}));

import { POST } from "./route";
import {
  acquireChatGenerationLock,
  releaseChatGenerationLock,
  resetChatGenerationLocksForTests,
} from "@/lib/gen/stream/generation-lock";

function req(body: unknown) {
  return new Request("http://localhost/api/engine/chats/chat-1/accept-repair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const scoped = {
  chat: { id: "chat-1" },
  version: { id: "ver-1" },
};

describe("POST /accept-repair — lease fail-closed (L4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEngineVersionForChatByIdForRequest.mockResolvedValue(scoped);
    getLatestVersion.mockResolvedValue({ id: "ver-1" });
    createEngineVersionErrorLogs.mockResolvedValue(undefined);
  });

  it.each([
    ["chatId", "x".repeat(201), { versionId: "ver-1" }],
    ["versionId", "chat-1", { versionId: "x".repeat(201) }],
  ])("rejects an oversized %s before tenant lookup", async (_field, chatId, body) => {
    const res = await POST(req(body), { params: Promise.resolve({ chatId }) });

    expect(res.status).toBe(400);
    expect(getEngineVersionForChatByIdForRequest).not.toHaveBeenCalled();
  });

  it("returns retryable 503 lease_unavailable when the lease probe throws — never accepts", async () => {
    hasActiveVersionLease.mockRejectedValue(new Error("connection reset"));

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toMatchObject({
      error: "lease_unavailable",
      code: "lease_unavailable",
      retryable: true,
    });
    expect(res.headers.get("Retry-After")).toBe("3");
    expect(acceptRepair).not.toHaveBeenCalled();
    expect(createEngineVersionErrorLogs).not.toHaveBeenCalled();
  });

  it("does not expose unexpected internal errors", async () => {
    getEngineVersionForChatByIdForRequest.mockRejectedValue(
      new Error("postgres://user:secret@private-db/internal"),
    );

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Accept repair failed" });
  });

  it("returns retryable 503 lease_unavailable when acceptRepair cannot prove the lease table", async () => {
    hasActiveVersionLease.mockResolvedValue(false);
    acceptRepair.mockResolvedValue("lease_unavailable");

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body).toMatchObject({
      error: "lease_unavailable",
      code: "lease_unavailable",
      retryable: true,
    });
    expect(res.headers.get("Retry-After")).toBe("3");
    expect(acceptRepair).toHaveBeenCalledWith("ver-1", "Server repair accepted and applied.");
    expect(createEngineVersionErrorLogs).not.toHaveBeenCalled();
  });

  it("returns 409 with no Retry-After when there is genuinely no pending repair", async () => {
    hasActiveVersionLease.mockResolvedValue(false);
    acceptRepair.mockResolvedValue(null);

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body).toEqual({
      error: "No pending server repair found for this version.",
    });
    expect(body.code).toBeUndefined();
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(acceptRepair).toHaveBeenCalledTimes(1);
  });

  it("returns an actionable non-retryable 409 when provider migration blocks the repair", async () => {
    hasActiveVersionLease.mockResolvedValue(false);
    acceptRepair.mockResolvedValue("integration_migration_required");

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body).toMatchObject({
      code: "integration_migration_required",
      hasPendingRepair: true,
      retryable: false,
    });
    expect(body.error).toContain("integration");
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(createEngineVersionErrorLogs).not.toHaveBeenCalled();
  });

  it("returns 409 version_busy without accepting when a live lease is held", async () => {
    hasActiveVersionLease.mockResolvedValue(true);

    const res = await POST(req({ versionId: "ver-1" }), {
      params: Promise.resolve({ chatId: "chat-1" }),
    });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.code).toBe("version_busy");
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(acceptRepair).not.toHaveBeenCalled();
    expect(settleGenerationBillingAfterVerification).not.toHaveBeenCalled();
  });
});

// D04: an accepted repair approves the version, so the settlement lifts a
// waiver for a final quality-gate rejection right away.
describe("POST /accept-repair settles the approved version", () => {
  const send = () => POST(req({ versionId: "ver-1" }), {
    params: Promise.resolve({ chatId: "chat-1" }),
  });
  beforeEach(() => {
    vi.clearAllMocks();
    resetChatGenerationLocksForTests();
    getEngineVersionForChatByIdForRequest.mockResolvedValue(scoped);
    getLatestVersion.mockResolvedValue({ id: "ver-1" });
    hasActiveVersionLease.mockResolvedValue(false);
    createEngineVersionErrorLogs.mockResolvedValue(undefined);
    acceptRepair.mockResolvedValue({
      id: "ver-1", preview_url: null, release_state: "promoted", verification_state: "passed",
      verification_summary: null, promoted_at: null,
    });
  });
  afterEach(() => resetChatGenerationLocksForTests());

  it("settles the ordinary marker of the accepted version once", async () => {
    expect((await send()).status).toBe(200);
    expect(settleGenerationBillingAfterVerification).toHaveBeenCalledOnce();
    expect(settleGenerationBillingAfterVerification).toHaveBeenCalledWith({
      chatId: "chat-1", versionId: "ver-1", ordinaryOnly: true,
    });
  });

  it("still answers the accepted repair when the settlement fails", async () => {
    settleGenerationBillingAfterVerification.mockRejectedValueOnce(new Error("db down"));
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, versionId: "ver-1" });
  });

  it("settles nothing when no repair was pending", async () => {
    acceptRepair.mockResolvedValue(null);
    expect((await send()).status).toBe(409);
    expect(settleGenerationBillingAfterVerification).not.toHaveBeenCalled();
  });
});

describe("POST /accept-repair during a build (chat lock)", () => {
  const send = () => POST(req({ versionId: "ver-1" }), {
    params: Promise.resolve({ chatId: "chat-1" }),
  });
  beforeEach(() => {
    vi.clearAllMocks();
    resetChatGenerationLocksForTests();
    getEngineVersionForChatByIdForRequest.mockResolvedValue(scoped);
    getLatestVersion.mockResolvedValue({ id: "ver-1" });
    hasActiveVersionLease.mockResolvedValue(false);
    createEngineVersionErrorLogs.mockResolvedValue(undefined);
    acceptRepair.mockResolvedValue({
      id: "ver-1", preview_url: null, release_state: "promoted", verification_state: "passed",
      verification_summary: null, promoted_at: null,
    });
  });
  afterEach(() => resetChatGenerationLocksForTests());

  it("answers the build's 409 and applies nothing while a build holds the chat lock, and accepts once it is free", async () => {
    const build = await acquireChatGenerationLock("chat-1");
    if (build.status !== "acquired") throw new Error("test setup: lock not acquired");
    const refused = await send();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      error: "generation_in_progress", reason: "generation_in_progress", chatId: "chat-1",
    });
    expect(acceptRepair).not.toHaveBeenCalled();

    await releaseChatGenerationLock(build.lock);
    const accepted = await send();
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ success: true, versionId: "ver-1" });
    expect(acceptRepair).toHaveBeenCalledOnce();
    // The accept held the lock for its write only.
    expect((await acquireChatGenerationLock("chat-1")).status).toBe("acquired");
  });

  it("a build that starts while the repair is being applied is refused", async () => {
    let finishAccept!: () => void;
    acceptRepair.mockImplementationOnce(() => new Promise((resolve) => {
      finishAccept = () => resolve({ id: "ver-1", preview_url: null });
    }));
    const accepting = send();
    await vi.waitFor(() => expect(acceptRepair).toHaveBeenCalledOnce());
    expect(await acquireChatGenerationLock("chat-1")).toEqual({ status: "held" });
    finishAccept();
    expect((await accepting).status).toBe(200);
    expect((await acquireChatGenerationLock("chat-1")).status).toBe("acquired");
  });
});
