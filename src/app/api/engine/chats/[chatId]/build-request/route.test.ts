// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const currentUser = vi.hoisted(() => vi.fn());
const ownedChat = vi.hoisted(() => vi.fn());
const ownedProject = vi.hoisted(() => vi.fn());
const readState = vi.hoisted(() => vi.fn());
const readLatest = vi.hoisted(() => vi.fn());
const stopOrder = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: currentUser }));
vi.mock("@/lib/db/chat-repository/chats", () => ({ getChatProjectId: ownedChat }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: ownedProject }));
vi.mock("@/lib/data/redis", () => ({ getRedis: () => null }));
vi.mock("@/lib/db/services/build-request", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/db/services/build-request")>(),
  readBuildRequestOutcome: readState, readLatestBuildRequest: readLatest, stopBuildRequest: stopOrder,
}));
import type { BuildStop } from "@/lib/db/services/build-request";
import {
  acquireChatGenerationLock,
  acquireUserGenerationLock,
  resetChatGenerationLocksForTests,
  type ChatGenerationLock,
} from "@/lib/gen/stream/generation-lock";
import { generationAbortSignal, GenerationStoppedError, runWithGenerationWork, watchGenerationStop } from "@/lib/gen/stream/generation-work";
import { RATE_LIMITS, resetMemoryRateLimitStoreForTests } from "@/lib/rate-limit";
import { DELETE, GET } from "./route";

const key = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ chatId: "chat" }) };

beforeEach(() => {
  vi.clearAllMocks();
  resetChatGenerationLocksForTests();
  // Avbryt is counted per account (build:stop); no test may inherit another's stops.
  resetMemoryRateLimitStoreForTests();
  currentUser.mockResolvedValue({ id: "signed-in-owner" });
  ownedChat.mockResolvedValue("owned-project");
  ownedProject.mockResolvedValue({ id: "owned-project" });
  readState.mockResolvedValue({ state: "pending" });
});

describe("read-only build request observation", () => {
  const request = (id = key) => new Request("https://test.local/api/engine/chats/chat/build-request", { headers: { "x-build-request-id": id } });
  it("uses the authenticated user and verified chat/project, without generation or admission", async () => {
    const response = await GET(request(), ctx);
    expect(await response.json()).toEqual({ state: "pending" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(readState).toHaveBeenCalledWith("signed-in-owner", "owned-project", key, "chat");
    expect(ownedProject).toHaveBeenCalledWith("owned-project", { userId: "signed-in-owner" });
  });
  it("requires authentication and current chat access", async () => {
    currentUser.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(401);
    ownedChat.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(404);
    ownedProject.mockResolvedValueOnce(null);
    expect((await GET(request(), ctx)).status).toBe(404);
    expect(readState).not.toHaveBeenCalled();
  });
  it("returns only the outcome of the owned order, including its exact saved version", async () => {
    readState.mockResolvedValueOnce({ state: "completed", versionId: "order-version" });
    expect(await (await GET(request(), ctx)).json()).toEqual({ state: "completed", versionId: "order-version" });
  });
  it("rejects malformed keys before reading private state", async () => {
    expect((await GET(request("bad"), ctx)).status).toBe(400);
    expect(currentUser).not.toHaveBeenCalled();
    expect(readState).not.toHaveBeenCalled();
  });
  it("H24: without an order id, answers with the newest order in the owned chat for a customer who comes back", async () => {
    readLatest.mockResolvedValueOnce({ state: "pending", buildRequestId: key, message: "Bygg om startsidan" });
    const response = await GET(new Request("https://test.local/api/engine/chats/chat/build-request"), ctx);
    expect(await response.json()).toEqual({ state: "pending", buildRequestId: key, message: "Bygg om startsidan" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(readLatest).toHaveBeenCalledWith("signed-in-owner", "owned-project", "chat");
    expect(readState).not.toHaveBeenCalled();
    ownedProject.mockResolvedValueOnce(null);
    expect((await GET(new Request("https://test.local/api/engine/chats/chat/build-request"), ctx)).status).toBe(404);
    expect(readLatest).toHaveBeenCalledOnce();
  });
});

describe("H24: Avbryt stops the order's build and frees its locks now", () => {
  const stop = (id = key) => DELETE(new Request("https://test.local/api/engine/chats/chat/build-request", {
    method: "DELETE", headers: { "x-build-request-id": id },
  }), ctx);

  async function runningBuildLocks(): Promise<ChatGenerationLock[]> {
    const chat = await acquireChatGenerationLock("chat");
    const account = await acquireUserGenerationLock("signed-in-owner");
    if (chat.status !== "acquired" || account.status !== "acquired") throw new Error("admission failed");
    return [chat.lock, account.lock];
  }

  /** The receipt row as every instance sees it. */
  function sharedReceipt(locks: ChatGenerationLock[], state: { pending: boolean; versionId?: string } = { pending: true }) {
    const receipt = { stopRequested: false, ...state };
    stopOrder.mockImplementation(async (): Promise<BuildStop> => {
      if (!receipt.pending) {
        return { id: "build_request:receipt", stopped: false, locks: [], outcome: { state: "completed", versionId: receipt.versionId } };
      }
      receipt.stopRequested = true;
      return { id: "build_request:receipt", stopped: true, locks };
    });
    return receipt;
  }

  it("marks the receipt for the instance that runs the build and releases both locks at once", async () => {
    const receipt = sharedReceipt(await runningBuildLocks());
    const response = await stop();
    expect(await response.json()).toEqual({ state: "stopped" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(stopOrder).toHaveBeenCalledWith("signed-in-owner", "owned-project", key, "chat");
    expect(receipt.stopRequested).toBe(true);
    // The next order can start without waiting for the stopped build's cleanup.
    expect(await acquireChatGenerationLock("chat")).toMatchObject({ status: "acquired" });
    expect(await acquireUserGenerationLock("signed-in-owner")).toMatchObject({ status: "acquired" });
  });

  it("frees the account at once for the template's new chat when a template switch stops the build", async () => {
    sharedReceipt(await runningBuildLocks());
    // While the build runs, a build in any other chat on the account is held (409).
    expect(await acquireUserGenerationLock("signed-in-owner")).toEqual({ status: "held" });
    expect(await (await stop()).json()).toEqual({ state: "stopped" });
    expect(await acquireChatGenerationLock("template-chat")).toMatchObject({ status: "acquired" });
    expect(await acquireUserGenerationLock("signed-in-owner")).toMatchObject({ status: "acquired" });
  });

  it("stops a build running on this instance right away", async () => {
    sharedReceipt(await runningBuildLocks());
    let signal!: AbortSignal;
    let release!: () => void;
    const running = new Promise<void>(resolve => { release = resolve; });
    const build = runWithGenerationWork(async () => {
      signal = generationAbortSignal(new Request("https://test.local"));
      watchGenerationStop("build_request:receipt", async () => false);
      await running;
    }, { outlivesClient: true });
    await stop();
    expect(signal.aborted).toBe(true);
    expect(signal.reason).toBeInstanceOf(GenerationStoppedError);
    release();
    await build;
  });

  it("is harmless when repeated: a second Avbryt never frees a newer build's lock", async () => {
    sharedReceipt(await runningBuildLocks());
    expect(await (await stop()).json()).toEqual({ state: "stopped" });
    const next = await acquireUserGenerationLock("signed-in-owner");
    expect(next).toMatchObject({ status: "acquired" });
    expect(await (await stop()).json()).toEqual({ state: "stopped" });
    expect(await acquireUserGenerationLock("signed-in-owner")).toEqual({ status: "held" });
  });

  it("after the build is done, answers with its outcome and releases nothing", async () => {
    const locks = await runningBuildLocks();
    sharedReceipt(locks, { pending: false, versionId: "ver_done" });
    expect(await (await stop()).json()).toEqual({ state: "completed", versionId: "ver_done" });
    expect(await acquireUserGenerationLock("signed-in-owner")).toEqual({ status: "held" });
    expect(await acquireChatGenerationLock("chat")).toEqual({ status: "held" });
  });

  it("refuses another user like a chat that does not exist, before anything is read or written", async () => {
    const locks = await runningBuildLocks();
    sharedReceipt(locks);
    ownedProject.mockResolvedValueOnce(null);
    const foreign = await stop();
    ownedChat.mockResolvedValueOnce(null);
    const missing = await stop();
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
    currentUser.mockResolvedValueOnce(null);
    expect((await stop()).status).toBe(401);
    expect(stopOrder).not.toHaveBeenCalled();
    expect(await acquireUserGenerationLock("signed-in-owner")).toEqual({ status: "held" });
  });

  it("counts Avbryt per account, so one caller cannot fill the receipt table with stops for orders that never came", async () => {
    currentUser.mockResolvedValue({ id: "caller-in-a-loop" });
    // No such order: each stop that gets through leaves a tombstone row.
    stopOrder.mockResolvedValue({ id: "build_request:never-sent", stopped: true, locks: [] });
    const allowed = RATE_LIMITS["build:stop"]!.maxRequests;
    for (let i = 0; i < allowed; i += 1) expect((await stop()).status).toBe(200);
    const refused = await stop();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("cache-control")).toBe("no-store");
    expect(stopOrder).toHaveBeenCalledTimes(allowed);
    // Another account is not held back by it.
    currentUser.mockResolvedValue({ id: "signed-in-owner" });
    expect((await stop()).status).toBe(200);
  });

  it("needs a valid order id before it looks at the caller", async () => {
    expect((await stop("bad")).status).toBe(400);
    const keyless = await DELETE(new Request("https://test.local/api/engine/chats/chat/build-request", { method: "DELETE" }), ctx);
    expect(keyless.status).toBe(400);
    expect(currentUser).not.toHaveBeenCalled();
    expect(stopOrder).not.toHaveBeenCalled();
  });
});
