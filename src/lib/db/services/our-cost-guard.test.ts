import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

// PR E (the owner's decision 2026-12-14): the internal guard on runs at our
// cost. The database is a recording fake; the SQL is rendered and checked,
// and the real queries, the lock and concurrent calls run in
// `scripts/db/our-cost-guard.postgres.test.ts`.
const state = vi.hoisted(() => ({
  rows: [] as Array<{ id: string; source: string; createdAt: Date | string; payload: Record<string, unknown> | null }>,
  executed: [] as unknown[],
  where: [] as unknown[],
  inserted: [] as Array<Record<string, unknown>>,
  insertReturn: [{ id: "row" }] as unknown[],
  updates: [] as Array<Record<string, unknown>>,
  failTransaction: false,
  failSelect: false,
}));
vi.mock("@/lib/db/client", () => {
  const executor = {
    execute: async (query: unknown) => {
      state.executed.push(query);
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          if (state.failSelect) throw new Error("db down");
          state.where.push(condition);
          return state.rows;
        },
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        state.inserted.push(values);
        return {
          onConflictDoNothing: () => {
            const done = Promise.resolve(undefined);
            return Object.assign(done, { returning: async () => state.insertReturn });
          },
        };
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values);
        return {
          where: async (condition: unknown) => {
            state.where.push(condition);
            return [];
          },
        };
      },
    }),
  };
  return {
    dbConfigured: true,
    db: {
      ...executor,
      transaction: async (run: (tx: typeof executor) => Promise<unknown>) => {
        if (state.failTransaction) throw new Error("db down");
        return run(executor);
      },
    },
  };
});

import {
  admitOurCostBuildStart,
  admitOurCostRun,
  OUR_COST_BUILD_START_COUNTED_REASONS,
  OUR_COST_BUILD_START_REASON,
  OUR_COST_GUARD_CODE,
  OUR_COST_GUARD_PER_ACCOUNT,
  OUR_COST_GUARD_PER_VERSION,
  OUR_COST_GUARD_WINDOW_MS,
  OUR_COST_PREFIX,
  OUR_COST_REFUSED_SOURCE,
  OUR_COST_RUN_SOURCE,
  ourCostBuildStartLimit,
  ourCostGuardMessage,
  ourCostRunId,
  recordOurCostRun,
  releaseOurCostRun,
} from "./our-cost-guard";
import { GATE_TOOLING_STOP_CAUSES } from "@/lib/gen/verify/gate-code-refusal";

function renderSql(value: unknown): { sql: string; params: unknown[] } {
  const query = new PgDialect().sqlToQuery(value as never);
  return { sql: query.sql.toLowerCase(), params: query.params };
}

const NOW = new Date("2026-12-14T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR);
const run = (key: string, versionId: string, hoursAgo: number, source = OUR_COST_RUN_SOURCE) => ({
  id: ourCostRunId("user-1", key), source, createdAt: at(hoursAgo), payload: { chatId: "chat-1", versionId, reason: "x" },
});
const input = { userId: "user-1", chatId: "chat-1", versionId: "v-1", runKey: "claim-new", reason: "deploy_repair_undecided" };

beforeEach(() => {
  state.rows = [];
  state.executed = [];
  state.where = [];
  state.inserted = [];
  state.insertReturn = [{ id: "row" }];
  state.updates = [];
  state.failTransaction = false;
  state.failSelect = false;
});

describe("the guard's documented limits (the owner's decision 2026-12-14)", () => {
  it("is three runs per version and ten per account in a rolling 24 hours, with its own code", () => {
    expect(OUR_COST_GUARD_PER_VERSION).toBe(3);
    expect(OUR_COST_GUARD_PER_ACCOUNT).toBe(10);
    expect(OUR_COST_GUARD_WINDOW_MS).toBe(24 * HOUR);
    expect(OUR_COST_GUARD_CODE).toBe("our_cost_retry_limit");
  });

  it("tells the customer the fault is ours, nothing was charged and automatic attempts stop until a time", () => {
    const version = ourCostGuardMessage({ scope: "version", runs: 3, reopensAt: new Date("2026-12-14T09:30:00.000Z") });
    expect(version).toContain("Felet ligger hos oss och inget har debiterats.");
    expect(version).toContain("stått för kostnaden för 3 körningar på den här versionen det senaste dygnet");
    expect(version).toContain("fler automatiska försök är stoppade till 2026-12-14 10:30");
    const account = ourCostGuardMessage({ scope: "account", runs: 10, reopensAt: new Date("2026-12-14T09:30:00.000Z") });
    expect(account).toContain("stått för kostnaden för 10 körningar på ditt konto");
    // R4 on #2290: the counted runs are of every kind at our cost, so the
    // text never calls them repairs, and never offers a build the guard may refuse.
    for (const text of [version, account]) {
      expect(text).not.toMatch(/reparer|reparation/u);
      expect(text).not.toContain("bygga en ny version");
    }
  });

  it("tells a refused build start the fault is ours, nothing was charged, builds stop and when they open", () => {
    const build = ourCostGuardMessage({ scope: "build", runs: 10, reopensAt: new Date("2026-12-14T09:30:00.000Z") });
    expect(build).toBe("Felet ligger hos oss och inget har debiterats. Dina byggen har stoppats i vårt " +
      "installations- eller kontrollsteg 10 gånger det senaste dygnet, så fler byggen är stoppade tills vidare. Du kan bygga igen " +
      "från 2026-12-14 10:30. Du kan fortfarande ändra filerna själv eller kontakta oss.");
  });

  it("keys a row on account and run, under a prefix the public handoff API refuses", () => {
    const id = ourCostRunId("user-1", "claim-1");
    expect(id.startsWith(OUR_COST_PREFIX)).toBe(true);
    expect(id).toContain(":");
    expect(id).not.toBe(ourCostRunId("user-2", "claim-1"));
  });
});

describe("recordOurCostRun", () => {
  it("writes one counted row per run and says whether it wrote it", async () => {
    expect(await recordOurCostRun(input)).toBe(true);
    expect(state.inserted).toEqual([{
      id: ourCostRunId("user-1", "claim-new"), prompt: "", source: OUR_COST_RUN_SOURCE, user_id: "user-1",
      project_id: null, payload: { chatId: "chat-1", versionId: "v-1", reason: "deploy_repair_undecided" },
    }]);
    state.insertReturn = [];
    expect(await recordOurCostRun(input)).toBe(false);
  });
});

describe("admitOurCostRun", () => {
  it("admits and counts a run under the account's advisory lock, reading only the guard's rows in the window", async () => {
    state.rows = [run("a", "v-1", 1), run("b", "v-2", 2)];
    expect(await admitOurCostRun({ ...input, reserve: true }, NOW)).toBeNull();

    const lock = renderSql(state.executed[0]);
    expect(lock.sql).toContain("pg_advisory_xact_lock(hashtextextended(");
    expect(lock.params).toEqual(["our-cost:user-1"]);
    const read = renderSql(state.where[0]);
    expect(read.sql).toContain('"prompt_handoffs"."user_id" = $1');
    expect(read.sql).toContain('"prompt_handoffs"."id" like $2');
    expect(read.sql).toContain('"prompt_handoffs"."consumed_at" is null');
    expect(read.params).toEqual(expect.arrayContaining(["user-1", "our-cost:%", OUR_COST_RUN_SOURCE]));
    expect(state.inserted).toEqual([expect.objectContaining({ id: ourCostRunId("user-1", "claim-new"), source: OUR_COST_RUN_SOURCE })]);
  });

  it("only checks without `reserve`: nothing is written while the limit allows", async () => {
    expect(await admitOurCostRun({ ...input, reserve: false }, NOW)).toBeNull();
    expect(state.inserted).toEqual([]);
  });

  it("refuses the fourth run on a version and journals the refusal under the run's own id", async () => {
    state.rows = [run("a", "v-1", 5), run("b", "v-1", 3), run("c", "v-1", 1), run("d", "v-2", 1)];
    expect(await admitOurCostRun({ ...input, reserve: true }, NOW)).toEqual({
      scope: "version", runs: 3, reopensAt: new Date(at(5).getTime() + 24 * HOUR),
    });
    expect(state.inserted).toEqual([expect.objectContaining({
      id: ourCostRunId("user-1", "claim-new"), source: OUR_COST_REFUSED_SOURCE,
      payload: expect.objectContaining({ versionId: "v-1", scope: "version", runs: 3 }),
    })]);
  });

  it("refuses the eleventh run on the account across versions, also when only checking", async () => {
    state.rows = Array.from({ length: 10 }, (_, index) => run(`k${index}`, `v-${index + 2}`, index + 1));
    expect(await admitOurCostRun({ ...input, reserve: false }, NOW)).toEqual({
      scope: "account", runs: 10, reopensAt: new Date(at(10).getTime() + 24 * HOUR),
    });
    expect(state.inserted).toEqual([expect.objectContaining({ source: OUR_COST_REFUSED_SOURCE })]);
  });

  it("admits a run already counted again (the same run, reported twice)", async () => {
    state.rows = [run("claim-new", "v-1", 1), run("b", "v-1", 2), run("c", "v-1", 3)];
    expect(await admitOurCostRun({ ...input, reserve: true }, NOW)).toBeNull();
    expect(state.inserted).toEqual([]);
  });

  it("counts a run refused earlier once the limit allows it, in the same row", async () => {
    state.rows = [run("claim-new", "v-1", 1, OUR_COST_REFUSED_SOURCE)];
    expect(await admitOurCostRun({ ...input, reserve: true }, NOW)).toBeNull();
    expect(state.inserted).toEqual([]);
    expect(state.updates).toEqual([expect.objectContaining({ source: OUR_COST_RUN_SOURCE, consumed_at: null, created_at: NOW })]);
  });

  it("is fail-open: a database error lets the run through", async () => {
    state.failTransaction = true;
    expect(await admitOurCostRun({ ...input, reserve: true }, NOW)).toBeNull();
  });
});

// B1 and B1b on #2290: after ten gate stops on our tooling in 24 hours (an
// install on our tooling and every other tooling failure, together), the
// account's next build start is refused; no other `our_fault` closes it.
describe("the build start's limit (B1 on #2290)", () => {
  const stop = (key: string, hoursAgo: number, reason: string) => ({
    ...run(key, `v-${key}`, hoursAgo), payload: { chatId: "chat-1", versionId: `v-${key}`, reason },
  });
  const installStops = (count: number) =>
    Array.from({ length: count }, (_, index) => stop(`i${index}`, index + 1, "install_tooling"));
  const otherStops = (count: number) =>
    Array.from({ length: count }, (_, index) => stop(`o${index}`, index + 1, "our_fault"));
  const start = { userId: "user-1", chatId: "chat-1", runKey: "build-claim" };
  const limitOver = (rows: ReturnType<typeof stop>[]) =>
    ourCostBuildStartLimit(rows.map((row) => ({ reason: row.payload.reason, createdAt: row.createdAt })));

  it("counts only gate stops on our tooling, ten per account", () => {
    expect(limitOver(installStops(10))).toEqual({
      scope: "build", runs: 10, reopensAt: new Date(at(10).getTime() + 24 * HOUR),
    });
    expect(limitOver(installStops(9))).toBeNull();
    expect(limitOver([...installStops(9), ...otherStops(12)])).toBeNull();
    expect(limitOver(otherStops(15))).toBeNull();
    // Our crash, the watchdog, a provider fault, a repair route's or deploy
    // repair's run: never counted for a build start.
    const notCounted = ["our_fault", "repair_route_our_tooling", "repair_route_provider_fault",
      "repair_route_time_budget", "deploy_repair_undecided", "our_tooling"];
    expect(limitOver(notCounted.flatMap((reason, index) =>
      [stop(`n${index}a`, 1, reason), stop(`n${index}b`, 2, reason)]))).toBeNull();
  });

  it("counts every gate cause together (B1b): four installs and six other tooling stops close the start", () => {
    for (const cause of GATE_TOOLING_STOP_CAUSES) expect(OUR_COST_BUILD_START_COUNTED_REASONS.has(cause)).toBe(true);
    const gateStops = Array.from({ length: 6 }, (_, index) => stop(`g${index}`, index + 5, "gate_tooling"));
    expect(limitOver([...installStops(4), ...gateStops])).toEqual({
      scope: "build", runs: 10, reopensAt: new Date(at(10).getTime() + 24 * HOUR),
    });
    expect(limitOver([...installStops(3), ...gateStops])).toBeNull();
  });

  it("refuses the eleventh build start, journals the refusal under the start's own key and never counts it", async () => {
    state.rows = [...installStops(10), ...otherStops(3)];
    expect(await admitOurCostBuildStart(start, NOW)).toEqual({
      scope: "build", runs: 10, reopensAt: new Date(at(10).getTime() + 24 * HOUR),
    });
    const read = renderSql(state.where[0]);
    expect(read.sql).toContain('"prompt_handoffs"."user_id" = $1');
    expect(read.sql).toContain('"prompt_handoffs"."consumed_at" is null');
    expect(read.sql).toContain('"prompt_handoffs"."created_at" >');
    expect(read.params).toEqual(expect.arrayContaining(["user-1", "our-cost:%", OUR_COST_RUN_SOURCE]));
    expect(state.inserted).toEqual([{
      id: ourCostRunId("user-1", "build-claim"), prompt: "", source: OUR_COST_REFUSED_SOURCE, user_id: "user-1",
      project_id: null, payload: { chatId: "chat-1", versionId: null, reason: OUR_COST_BUILD_START_REASON,
        scope: "build", runs: 10 },
    }]);
    // No lock and no counted row: the start itself is never a run at our cost.
    expect(state.executed).toEqual([]);
  });

  it("admits a build start under the limit, and after other stops only, writing nothing", async () => {
    state.rows = [...installStops(9), ...otherStops(10)];
    expect(await admitOurCostBuildStart(start, NOW)).toBeNull();
    expect(state.inserted).toEqual([]);
  });

  it("is fail-open: a database error lets the build start", async () => {
    state.failSelect = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await admitOurCostBuildStart(start, NOW)).toBeNull();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("releaseOurCostRun", () => {
  it("gives back only the run's own counted row, once", async () => {
    await releaseOurCostRun({ userId: "user-1", runKey: "claim-new" }, NOW);
    expect(state.updates).toEqual([expect.objectContaining({ consumed_at: NOW })]);
    const where = renderSql(state.where[0]);
    expect(where.params).toEqual(expect.arrayContaining([ourCostRunId("user-1", "claim-new"), OUR_COST_RUN_SOURCE]));
    expect(where.sql).toContain('"prompt_handoffs"."consumed_at" is null');
  });
});
