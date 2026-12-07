import { beforeEach, describe, expect, it, vi } from "vitest";

// Each query answers with the next queued rows. The SQL itself (the database
// clock against `created_at`, and the version/billing lookup in the receipt's
// chat) is covered by scripts/db/build-request.postgres.test.ts.
const queued = vi.hoisted(() => ({
  select: [] as unknown[][],
  insert: [] as unknown[][],
  update: [] as unknown[][],
  updates: [] as unknown[],
}));
vi.mock("@/lib/db/client", () => {
  const query = (rows: () => unknown[], onSet?: (value: unknown) => void): unknown => {
    const node: unknown = new Proxy(() => {}, {
      get: (_target, prop) => prop === "then"
        ? (resolve: (value: unknown) => void, reject: (error: unknown) => void) => Promise.resolve(rows()).then(resolve, reject)
        : (value: unknown) => { if (prop === "set") onSet?.(value); return node; },
    });
    return node;
  };
  return {
    dbConfigured: true,
    db: {
      select: () => query(() => queued.select.shift() ?? []),
      insert: () => query(() => queued.insert.shift() ?? []),
      update: () => query(() => queued.update.shift() ?? [], (value) => queued.updates.push(value)),
    },
  };
});
// The status route's own lookups; the receipt itself is read through the mocked database.
vi.mock("@/lib/auth/auth", () => ({ getCurrentUser: vi.fn(async () => ({ id: "user-1" })) }));
vi.mock("@/lib/db/chat-repository/chats", () => ({ getChatProjectId: vi.fn(async () => "project-1") }));
vi.mock("@/lib/db/services/projects", () => ({ getProjectByIdForOwner: vi.fn(async () => ({ id: "project-1" })) }));

import { ENGINE_ROUTE_BUDGET_SECONDS } from "@/lib/gen/defaults";
import { GET as readOrderStatus } from "@/app/api/engine/chats/[chatId]/build-request/route";
import { isBuildRequestPending, pendingBuildRequest, resolveStalledBuildRequest } from "@/lib/hooks/chat/build-request";
import {
  acceptBuildRequest,
  BUILD_REQUEST_DEAD_AFTER_SECONDS,
  identifyBuildRequest,
  isDeadPendingReceipt,
  readBuildRequestOutcome,
  replayBuildRequest,
} from "./build-request";

const key = "22222222-2222-4222-8222-222222222222";
const order = identifyBuildRequest(
  new Request("https://example.test/api/engine/chats/chat-1/stream", { headers: { "x-build-request-id": key } }),
  "user-1", "project-1", { message: "Laga förhandsvisningen" },
)!;
const pending = { digest: order.digest, pending: true, chatId: "chat-1" };
/** A receipt past the route ceiling whose chat got nothing since it was written. */
const abandoned = { payload: pending, outlived: true, artifactSince: false };
/** A receipt past the ceiling whose chat got a version and a billing marker after it was written. */
const diedAfterSaving = { payload: pending, outlived: true, artifactSince: true };

beforeEach(() => {
  queued.select.length = 0;
  queued.insert.length = 0;
  queued.update.length = 0;
  queued.updates.length = 0;
  sessionStorage.clear();
});

describe("a receipt that outlived its build", () => {
  it("is declared dead only after the route ceiling plus margin", () => {
    expect(BUILD_REQUEST_DEAD_AFTER_SECONDS).toBeGreaterThan(ENGINE_ROUTE_BUDGET_SECONDS);
    expect(BUILD_REQUEST_DEAD_AFTER_SECONDS).toBeLessThanOrEqual(ENGINE_ROUTE_BUDGET_SECONDS + 120);
  });

  it("counts only receipts that never got a terminal marker", () => {
    expect(isDeadPendingReceipt(pending, true)).toBe(true);
    expect(isDeadPendingReceipt(pending, false)).toBe(false);
    expect(isDeadPendingReceipt({ ...pending, settled: true }, true)).toBe(false);
    expect(isDeadPendingReceipt({ ...pending, failed: true }, true)).toBe(false);
    expect(isDeadPendingReceipt({ ...pending, pending: false }, true)).toBe(false);
    expect(isDeadPendingReceipt(null, true)).toBe(false);
  });

  it("reads as failed only when its chat got nothing since, and as pending while the build can still live", async () => {
    queued.select.push([abandoned]);
    expect(await readBuildRequestOutcome("user-1", "project-1", key, "chat-1")).toEqual({ state: "failed" });
    queued.select.push([{ payload: pending, outlived: false, artifactSince: false }]);
    expect(await readBuildRequestOutcome("user-1", "project-1", key, "chat-1")).toEqual({ state: "pending" });
  });

  it("reads as unknown, never failed, when its chat got a version or a charge after it was written", async () => {
    queued.select.push([diedAfterSaving]);
    expect(await readBuildRequestOutcome("user-1", "project-1", key, "chat-1")).toEqual({ state: "unknown" });
  });

  it("is not replayed when nothing was saved: the same order id is admitted again and the receipt is re-armed", async () => {
    queued.select.push([abandoned]);
    expect(await replayBuildRequest(order)).toBeNull();

    queued.insert.push([]); // the primary key already exists
    queued.update.push([{ id: order.id }]); // the conditional re-arm won
    expect(await acceptBuildRequest(order, "chat-1")).toBeNull();
    // The re-armed receipt keeps the order id, so a customer who comes back can follow it (H24).
    expect(queued.updates).toEqual([expect.objectContaining({ payload: { ...pending, requestKey: key } })]);
  });

  it("is replayed like an ended order when its chat got a version or a charge, so nothing builds again", async () => {
    queued.select.push([diedAfterSaving], [{ id: "chat-1" }]);
    expect(await (await replayBuildRequest(order))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });
  });

  it("still replays a live receipt, and a retry that lost the re-arm follows the new build", async () => {
    queued.select.push([{ payload: pending, outlived: false, artifactSince: false }], [{ id: "chat-1" }]);
    expect(await (await replayBuildRequest(order))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });

    queued.insert.push([]);
    queued.update.push([]); // another retry re-armed first
    queued.select.push([{ payload: pending, outlived: false, artifactSince: false }], [{ id: "chat-1" }]);
    expect(await (await acceptBuildRequest(order, "chat-1"))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });
  });
});

/**
 * F2: an invocation saved its version, charged it, and died before it marked
 * the receipt. Long after, the customer's client reads the order through the
 * status route and sends the same order again. Same order, never a second
 * paid build.
 */
describe("an order whose build saved and charged a version before it died", () => {
  const url = "/api/engine/chats/chat-1/stream";
  const body = { message: "Laga förhandsvisningen" };
  const clientOrder = () => pendingBuildRequest("project-1:chat-1", JSON.stringify(["Laga förhandsvisningen"]), url, body);
  const sameOrderOnServer = (id: string) => identifyBuildRequest(
    new Request(`https://example.test${url}`, { headers: { "x-build-request-id": id } }), "user-1", "project-1", body)!;
  const fetchStatus = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    readOrderStatus(new Request(`https://example.test${String(input)}`, { headers: init?.headers }), { params: Promise.resolve({ chatId: "chat-1" }) }));

  it("tells the client the outcome is unknown, keeps its order and lets the same order only follow, never rebuild", async () => {
    vi.stubGlobal("fetch", fetchStatus);
    try {
      const local = clientOrder();
      queued.select.push([diedAfterSaving]);
      const outcome = await resolveStalledBuildRequest("chat-1", local, new AbortController().signal, vi.fn());
      expect(fetchStatus).toHaveBeenCalledWith("/api/engine/chats/chat-1/build-request", expect.objectContaining({
        headers: { "x-build-request-id": local.id },
      }));
      expect(outcome).toEqual({ state: "unknown" });
      // The order is kept: sending the same text again reuses its id ...
      expect(isBuildRequestPending("project-1:chat-1", local.id)).toBe(true);
      expect(clientOrder().id).toBe(local.id);
      // ... and the server only replays it: no admission, no re-arm, no new build.
      queued.select.push([diedAfterSaving], [{ id: "chat-1" }]);
      expect(await (await replayBuildRequest(sameOrderOnServer(local.id)))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });
      expect(queued.updates).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("still lets an order whose chat got nothing since end as failed and build anew", async () => {
    vi.stubGlobal("fetch", fetchStatus);
    try {
      const local = clientOrder();
      queued.select.push([abandoned]);
      expect(await resolveStalledBuildRequest("chat-1", local, new AbortController().signal, vi.fn())).toEqual({ state: "failed" });
      expect(isBuildRequestPending("project-1:chat-1", local.id)).toBe(false);
      expect(clientOrder().id).not.toBe(local.id);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
