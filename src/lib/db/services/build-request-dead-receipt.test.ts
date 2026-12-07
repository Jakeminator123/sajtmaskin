import { beforeEach, describe, expect, it, vi } from "vitest";

// Each query answers with the next queued rows. The SQL itself (the database
// clock against `created_at`) is covered by scripts/db/build-request.postgres.test.ts.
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

import { ENGINE_ROUTE_BUDGET_SECONDS } from "@/lib/gen/defaults";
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

beforeEach(() => {
  queued.select.length = 0;
  queued.insert.length = 0;
  queued.update.length = 0;
  queued.updates.length = 0;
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

  it("reads as expired (not as a confirmed failure) to the client that follows it, and as pending while the build can still live", async () => {
    queued.select.push([{ payload: pending, outlived: true }]);
    // Nothing confirms that a dead build saved nothing: never "failed".
    expect(await readBuildRequestOutcome("user-1", "project-1", key, "chat-1")).toEqual({ state: "expired" });
    queued.select.push([{ payload: pending, outlived: false }]);
    expect(await readBuildRequestOutcome("user-1", "project-1", key, "chat-1")).toEqual({ state: "pending" });
  });

  it("is not replayed: the same order id is admitted again and the receipt is re-armed", async () => {
    queued.select.push([{ payload: pending, outlived: true }]);
    expect(await replayBuildRequest(order)).toBeNull();

    queued.insert.push([]); // the primary key already exists
    queued.update.push([{ id: order.id }]); // the conditional re-arm won
    expect(await acceptBuildRequest(order, "chat-1")).toBeNull();
    expect(queued.updates).toEqual([expect.objectContaining({ payload: pending })]);
  });

  it("still replays a live receipt, and a retry that lost the re-arm follows the new build", async () => {
    queued.select.push([{ payload: pending, outlived: false }], [{ id: "chat-1" }]);
    expect(await (await replayBuildRequest(order))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });

    queued.insert.push([]);
    queued.update.push([]); // another retry re-armed first
    queued.select.push([{ payload: pending, outlived: false }], [{ id: "chat-1" }]);
    expect(await (await acceptBuildRequest(order, "chat-1"))!.json()).toEqual({ id: "chat-1", reusedBuildRequest: true });
  });
});
