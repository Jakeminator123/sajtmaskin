import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// F07 step 5 (SM-209): the cap on accepted orders that ended without a
// version at cost 0. The database is a recording fake; the SQL each call
// builds is rendered and checked, and the real queries run in
// `scripts/db/unbilled-order-block.postgres.test.ts`.
const state = vi.hoisted(() => ({
  rows: [] as Array<{ createdAt: Date | string; source: string }>,
  where: [] as unknown[],
  inserted: [] as Array<Record<string, unknown>>,
  conflict: [] as unknown[],
  insertReturn: [{ id: "row" }] as unknown[],
  updates: [] as Array<Record<string, unknown>>,
  updateReturn: [] as unknown[],
}));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          state.where.push(condition);
          return state.rows;
        },
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.inserted.push(values);
        return {
          onConflictDoNothing: (options: unknown) => {
            state.conflict.push(options);
            return { returning: async () => state.insertReturn };
          },
        };
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values);
        return {
          where: (condition: unknown) => {
            state.where.push(condition);
            return { returning: async () => state.updateReturn };
          },
        };
      },
    }),
  },
}));

import {
  getUnbilledOrderBuildBlock,
  recordUnbilledOrder,
  reopenUnbilledOrderBuildBlock,
  UNBILLED_ORDER_BUILD_BLOCK_CODE,
  UNBILLED_ORDER_BUILD_BLOCK_ORDERS,
  UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS,
  UNBILLED_ORDER_PREFIX,
  UNBILLED_ORDER_SOURCE,
  REPEATED_ORDER_BUILD_BLOCK_CODE,
  REPEATED_ORDER_BUILD_BLOCK_ORDERS,
  REPEATED_ORDER_SOURCE,
  JOURNAL_ORDER_SOURCE,
  unbilledOrderBuildBlockMessage,
  unbilledOrderId,
  repeatedOrderBuildBlockMessage,
} from "./unbilled-order-block";
import { consumePromptHandoffForOwner, getPromptHandoffByIdForOwner } from "./projects";

function renderSql(value: unknown): { sql: string; params: unknown[] } {
  const query = new PgDialect().sqlToQuery(value as never);
  return { sql: query.sql.toLowerCase(), params: query.params };
}

const NOW = new Date("2026-12-13T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);
const counted = (hoursAgo: number) => ({ createdAt: at(hoursAgo), source: UNBILLED_ORDER_SOURCE });
const repeated = (hoursAgo: number) => ({ createdAt: at(hoursAgo), source: REPEATED_ORDER_SOURCE });

beforeEach(() => {
  state.rows = [];
  state.where = [];
  state.inserted = [];
  state.conflict = [];
  state.insertReturn = [{ id: "row" }];
  state.updates = [];
  state.updateReturn = [];
});

describe("the cap's named limits (the coordinator's decision, delegated by the owner 2026-12-11)", () => {
  it("is five orders in a rolling 24 hours, with its own code", () => {
    expect(UNBILLED_ORDER_BUILD_BLOCK_ORDERS).toBe(5);
    expect(UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS).toBe(24 * HOUR);
    expect(UNBILLED_ORDER_BUILD_BLOCK_CODE).toBe("unbilled_order_build_block");
    expect(UNBILLED_ORDER_SOURCE).toBe("f07-unbilled-order");
  });

  it("explains the pause with the time it lifts and that the orders cost nothing", () => {
    const text = unbilledOrderBuildBlockMessage(new Date("2026-12-13T09:30:00.000Z"));
    expect(text).toContain("Fem av dina beställningar har slutat utan en ny version det senaste dygnet.");
    expect(text).toContain("De kostade inga credits.");
    expect(text).toContain("Nya byggen och betalda reparationer är pausade till 2026-12-13 10:30");
  });

  // SM-214 (the coordinator's decision 2026-12-14): ten for the endings the
  // customer can repeat; any other ending after our error goes to the journal.
  it("gives endings the customer can repeat a cap of ten: same window, own code and row type", () => {
    expect(REPEATED_ORDER_BUILD_BLOCK_ORDERS).toBe(10);
    expect(REPEATED_ORDER_BUILD_BLOCK_CODE).toBe("repeated_order_build_block");
    expect(REPEATED_ORDER_SOURCE).toBe("f07-repeated-order");
    expect(JOURNAL_ORDER_SOURCE).toBe("f07-unbilled-journal");
  });

  it("explains the cap of ten without blaming the customer", () => {
    const text = repeatedOrderBuildBlockMessage(new Date("2026-12-13T09:30:00.000Z"));
    expect(text).toContain("Tio av dina beställningar har slutat utan en ny version det senaste dygnet");
    expect(text).toContain("ändringen inte gick att genomföra eller underlaget blev för långt. De kostade inga credits.");
    expect(text).toContain("pausade till 2026-12-13 10:30");
  });
});

describe("recordUnbilledOrder", () => {
  it("writes one row of its own type, keyed on the account and the run, without a prompt", async () => {
    expect(await recordUnbilledOrder({
      userId: "user-1", projectId: "proj-1", chatId: "chat-1", runKey: "claim-1",
      reason: "stream_ended_without_version", buildRequestId: "build_request:abc",
    })).toBe(true);
    expect(state.inserted).toEqual([{
      id: unbilledOrderId("user-1", "claim-1"),
      prompt: "",
      source: UNBILLED_ORDER_SOURCE,
      user_id: "user-1",
      project_id: "proj-1",
      payload: { chatId: "chat-1", reason: "stream_ended_without_version", buildRequestId: "build_request:abc" },
    }]);
    // The primary key decides: the same run reported twice leaves one row.
    expect(state.conflict).toHaveLength(1);
  });

  it("says when the run was already counted", async () => {
    state.insertReturn = [];
    expect(await recordUnbilledOrder({
      userId: "user-1", projectId: null, chatId: "chat-1", runKey: "claim-1", reason: "partial_file_output",
    })).toBe(false);
    expect(state.inserted[0]).toMatchObject({ project_id: null, payload: { chatId: "chat-1", reason: "partial_file_output" } });
    expect(state.inserted[0]!.payload).not.toHaveProperty("buildRequestId");
  });

  it.each([
    ["an ending the customer can repeat, as the cap of ten's row type", "repeated", REPEATED_ORDER_SOURCE],
    ["an ending after our thrown error, as a journal row", "journal", JOURNAL_ORDER_SOURCE],
  ] as const)("writes %s, same key per run", async (_label, kind, source) => {
    await recordUnbilledOrder({
      userId: "user-1", projectId: null, chatId: "chat-1", runKey: "claim-1", reason: "change_not_applied", kind,
    });
    expect(state.inserted[0]).toMatchObject({ id: unbilledOrderId("user-1", "claim-1"), source });
  });

  it("keys the row on account and run, under the prefix the public handoff API refuses", () => {
    const id = unbilledOrderId("user-1", "claim-1");
    expect(id.startsWith(UNBILLED_ORDER_PREFIX)).toBe(true);
    expect(id).toBe(unbilledOrderId("user-1", "claim-1"));
    expect(id).not.toBe(unbilledOrderId("user-2", "claim-1"));
    expect(id).not.toBe(unbilledOrderId("user-1", "claim-2"));
  });
});

describe("getUnbilledOrderBuildBlock", () => {
  it("does not block below five", async () => {
    state.rows = [1, 2, 3, 4].map(counted);
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({ blocked: false });
  });

  it("blocks at five and lifts when the oldest of them leaves the window", async () => {
    state.rows = [5, 1, 3, 2, 4].map(counted);
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({
      blocked: true, kind: "unbilled_orders", orders: 5, reopensAt: new Date(at(5).getTime() + 24 * HOUR),
    });
  });

  it("with more than five, lifts when only four remain", async () => {
    state.rows = [6, 5, 4, 3, 2, 1].map((hours) => ({ createdAt: at(hours).toISOString(), source: UNBILLED_ORDER_SOURCE }));
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({
      blocked: true, kind: "unbilled_orders", orders: 6, reopensAt: new Date(at(5).getTime() + 24 * HOUR),
    });
  });

  it("keeps the two caps apart: four counted and nine repeated block nothing", async () => {
    state.rows = [...[1, 2, 3, 4].map(counted), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(repeated)];
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({ blocked: false });
  });

  it("blocks at ten repeated endings, and lifts when only nine remain", async () => {
    state.rows = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(repeated);
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({
      blocked: true, kind: "repeated_orders", orders: 11, reopensAt: new Date(at(10).getTime() + 24 * HOUR),
    });
  });

  it("names the five when both caps hold", async () => {
    state.rows = [...[1, 2, 3, 4, 5].map(counted), ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(repeated)];
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toMatchObject({ blocked: true, kind: "unbilled_orders", orders: 5 });
  });

  // The coordinator's decision 2026-12-14: our own error never blocks the customer.
  it("never counts a journal row, however many", async () => {
    state.rows = Array.from({ length: 20 }, (_, index) => ({ createdAt: at(index + 1), source: JOURNAL_ORDER_SOURCE }));
    expect(await getUnbilledOrderBuildBlock("user-1", NOW)).toEqual({ blocked: false });
  });

  it("counts only this account's rows of both caps (never the journal) inside the window that no admin reopened", async () => {
    await getUnbilledOrderBuildBlock("user-1", NOW);
    const where = renderSql(state.where[0]);
    expect(where.sql).toContain('"prompt_handoffs"."user_id" = $1');
    expect(where.sql).toContain('"prompt_handoffs"."source" in ($2, $3)');
    expect(where.sql).toContain('"prompt_handoffs"."id" like $4');
    expect(where.sql).toContain('"prompt_handoffs"."created_at" > $5');
    expect(where.sql).toContain('"prompt_handoffs"."consumed_at" is null');
    expect(where.params.slice(0, 4))
      .toEqual(["user-1", UNBILLED_ORDER_SOURCE, REPEATED_ORDER_SOURCE, `${UNBILLED_ORDER_PREFIX}%`]);
    expect(new Date(where.params[4] as string).getTime()).toBe(at(24).getTime());
  });
});

describe("reopenUnbilledOrderBuildBlock", () => {
  it("marks the counted rows as reopened by the admin, in one statement over the same rows", async () => {
    state.updateReturn = [{ id: "a" }, { id: "b" }];
    expect(await reopenUnbilledOrderBuildBlock({ userId: "user-1", actorId: "admin-1" }, NOW)).toEqual({ released: 2 });
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]!.consumed_at).toEqual(NOW);
    const payload = renderSql(state.updates[0]!.payload);
    expect(payload.params).toContain(JSON.stringify({ releasedAt: NOW.toISOString(), releasedBy: "admin-1" }));
    const where = renderSql(state.where[0]);
    expect(where.sql).toContain('"prompt_handoffs"."consumed_at" is null');
    // Both caps reopen together.
    expect(where.params.slice(0, 4))
      .toEqual(["user-1", UNBILLED_ORDER_SOURCE, REPEATED_ORDER_SOURCE, `${UNBILLED_ORDER_PREFIX}%`]);
    expect(new Date(where.params[4] as string).getTime()).toBe(at(24).getTime());
  });

  it("writes through the admin action's transaction when given one (fynd 7 on #2237)", async () => {
    const written: Array<Record<string, unknown>> = [];
    const tx = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          written.push(values);
          return { where: () => ({ returning: async () => [{ id: "a" }] }) };
        },
      }),
    };
    expect(await reopenUnbilledOrderBuildBlock({ userId: "user-1", actorId: "admin-1" }, NOW, tx as never))
      .toEqual({ released: 1 });
    expect(written).toHaveLength(1);
    expect(state.updates).toEqual([]);
  });
});

describe("the public handoff API", () => {
  it("neither serves nor consumes a row of this type", async () => {
    const id = unbilledOrderId("user-1", "claim-1");
    expect(await getPromptHandoffByIdForOwner(id, { userId: "user-1" })).toBeNull();
    expect(await consumePromptHandoffForOwner(id, { userId: "user-1" })).toBeNull();
    expect(state.where).toEqual([]);
  });
});
