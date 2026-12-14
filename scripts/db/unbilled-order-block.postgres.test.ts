// @vitest-environment node
/**
 * Postgres-backed contract for the account's cap on orders that ended without
 * a version at cost 0 (F07 step 5, `SM-209`; the coordinator's limit: five
 * per account in a rolling 24 hours). Runs `recordUnbilledOrder`,
 * `getUnbilledOrderBuildBlock`, `reopenUnbilledOrderBuildBlock` and the
 * admin's `reopenAccountBuildBlocks` against a real database, so the primary
 * key, the filters and the single-statement reopening are real, also when
 * writes arrive at the same time.
 *
 * Safety: the test WRITES fixture rows into `prompt_handoffs` and refuses
 * everything but a dev target via `check-db-env-target.mjs`. Footprint: rows
 * of users with a unique run prefix, deleted in `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "../../src/lib/db/schema";
import {
  checkDbEnvTarget,
  loadDbTargets,
  resolveConfiguredDbUrl,
} from "./check-db-env-target.mjs";
import { resolveSslConfig } from "./db-ssl.mjs";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db/client", () => ({
  get db() {
    return state.db;
  },
  dbConfigured: true,
}));

if (existsSync(".env.local")) loadEnvFile({ path: ".env.local", override: false, quiet: true });

function resolveDevDbUrl(): { url: string | null; reason: string } {
  const resolved = resolveConfiguredDbUrl(process.env);
  if (!resolved) return { url: null, reason: "no database URL in env" };
  const verdict = checkDbEnvTarget({
    expect: "dev",
    urlValue: resolved.value,
    targets: loadDbTargets(),
  });
  return verdict.ok
    ? { url: resolved.value, reason: verdict.message }
    : { url: null, reason: verdict.message };
}

const target = resolveDevDbUrl();
const requireDb = process.env.REQUIRE_POSTGRES_TESTS?.trim() === "1";

if (!target.url) {
  const message =
    `[unbilled-order-block.postgres] no usable dev database: ${target.reason}. ` +
    "Run with a dev POSTGRES_URL or CI's temporary Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 is set, so a skip is a failure ` +
        "(the gate would otherwise turn green without the cap running against a database).",
    );
  }
  console.warn(`${message} SKIPPED.`);
}

describe.skipIf(!target.url)("the cap on unbilled orders against real Postgres (F07 step 5)", () => {
  const run = randomUUID().replace(/-/gu, "").slice(0, 12);
  const user = (name: string) => `unbilled_${run}_${name}`;
  const userIds: string[] = [];
  let pool: Pool;
  let block: typeof import("../../src/lib/db/services/unbilled-order-block");

  const newUser = (name: string) => {
    const id = user(name);
    userIds.push(id);
    return id;
  };

  const record = (userId: string, runKey: string) =>
    block.recordUnbilledOrder({
      userId,
      projectId: null,
      chatId: `chat_${runKey}`,
      runKey,
      reason: "done_empty_output",
    });

  async function rowCount(userId: string): Promise<number> {
    const result = await pool.query("select count(*)::int as n from prompt_handoffs where user_id = $1", [userId]);
    return result.rows[0].n as number;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 6 });
    state.db = drizzle(pool, { schema });
    block = await import("../../src/lib/db/services/unbilled-order-block");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool
      .query("delete from prompt_handoffs where user_id = any($1::text[])", [userIds])
      .catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("writes one row when the same run reports five times at once", async () => {
    const userId = newUser("same_run");
    const results = await Promise.all(Array.from({ length: 5 }, () => record(userId, "run_once")));

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await rowCount(userId)).toBe(1);
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
  });

  it("holds at the fifth distinct run written at the same time, not at the fourth", async () => {
    const userId = newUser("five_runs");
    expect((await Promise.all(Array.from({ length: 4 }, (_, index) => record(userId, `run_${index}`)))).every(Boolean))
      .toBe(true);
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });

    expect(await record(userId, "run_4")).toBe(true);
    const held = await block.getUnbilledOrderBuildBlock(userId);
    const oldest = await pool.query(
      "select min(created_at) as at from prompt_handoffs where user_id = $1",
      [userId],
    );
    expect(held).toMatchObject({ blocked: true, kind: "unbilled_orders", orders: 5 });
    if (!held.blocked) throw new Error("expected the cap to hold");
    // It lifts when the oldest of the five leaves the window.
    expect(held.reopensAt.getTime()).toBe(
      new Date(oldest.rows[0].at).getTime() + block.UNBILLED_ORDER_BUILD_BLOCK_WINDOW_MS,
    );
  });

  it("counts only rows inside the rolling window", async () => {
    const userId = newUser("window");
    await Promise.all(Array.from({ length: 5 }, (_, index) => record(userId, `run_${index}`)));
    await pool.query(
      "update prompt_handoffs set created_at = now() - interval '25 hours' where id = $1",
      [block.unbilledOrderId(userId, "run_0")],
    );

    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
    expect(await record(userId, "run_5")).toBe(true);
    expect(await block.getUnbilledOrderBuildBlock(userId)).toMatchObject({ blocked: true, orders: 5 });
  });

  it("lets an admin reopen in one statement, and new rows count again", async () => {
    const userId = newUser("reopen");
    await Promise.all(Array.from({ length: 5 }, (_, index) => record(userId, `run_${index}`)));
    expect(await block.getUnbilledOrderBuildBlock(userId)).toMatchObject({ blocked: true });

    expect(await block.reopenUnbilledOrderBuildBlock({ userId, actorId: "admin_1" })).toEqual({ released: 5 });
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
    const released = await pool.query(
      "select count(*)::int as n from prompt_handoffs where user_id = $1 and consumed_at is not null and payload->>'releasedBy' = 'admin_1' and payload->>'chatId' is not null",
      [userId],
    );
    expect(released.rows[0].n).toBe(5);
    // A second reopening finds nothing left to release.
    expect(await block.reopenUnbilledOrderBuildBlock({ userId, actorId: "admin_1" })).toEqual({ released: 0 });

    await Promise.all(Array.from({ length: 5 }, (_, index) => record(userId, `after_${index}`)));
    expect(await block.getUnbilledOrderBuildBlock(userId)).toMatchObject({ blocked: true, orders: 5 });
  });

  // SM-214 (the coordinator's decision 2026-12-14): endings the customer can
  // repeat have a cap of ten, read in the same query and reopened in the same
  // statement; journal rows (after our own error) are never read by a cap.
  it("keeps the cap of ten apart from the five, never counts the journal, and reopens both caps together", async () => {
    const userId = newUser("repeated");
    const write = (runKey: string, kind: "repeated" | "journal") => block.recordUnbilledOrder({
      userId, projectId: null, chatId: `chat_${runKey}`, runKey, reason: "change_not_applied", kind,
    });
    await Promise.all(Array.from({ length: 4 }, (_, index) => record(userId, `counted_${index}`)));
    await Promise.all(Array.from({ length: 9 }, (_, index) => write(`ten_${index}`, "repeated")));
    await Promise.all(Array.from({ length: 12 }, (_, index) => write(`journal_${index}`, "journal")));
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });

    expect(await write("ten_9", "repeated")).toBe(true);
    expect(await block.getUnbilledOrderBuildBlock(userId))
      .toMatchObject({ blocked: true, kind: "repeated_orders", orders: 10 });

    expect(await block.reopenUnbilledOrderBuildBlock({ userId, actorId: "admin_1" })).toEqual({ released: 14 });
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
  });

  it("reopens through the admin's one action, in one transaction with the quality-gate block (fynd 7 on #2237)", async () => {
    const billing = await import("../../src/lib/db/services/generation-billing");
    const userId = newUser("admin_action");
    await Promise.all(Array.from({ length: 5 }, (_, index) => record(userId, `run_${index}`)));

    expect(await billing.reopenAccountBuildBlocks({ userId, actorId: "admin_1" }))
      .toEqual({ released: 0, versionRepairCapsReleased: 0, unbilledOrdersReleased: 5 });
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
  });

  it("never counts another account, another source or a public handoff id", async () => {
    const userId = newUser("isolated");
    const other = newUser("other");
    await Promise.all(Array.from({ length: 5 }, (_, index) => record(other, `run_${index}`)));
    // Four of our own, then rows that share the table but are not ours to count.
    await Promise.all(Array.from({ length: 4 }, (_, index) => record(userId, `run_${index}`)));
    await pool.query(
      "insert into prompt_handoffs (id, prompt, source, user_id) values ($1, 'Bygg min sajt', $2, $3), ($4, '', 'guided-init', $3), ($5, '', 'engine-build-request', $3)",
      [
        `nanoid${run}`,
        block.UNBILLED_ORDER_SOURCE,
        userId,
        `${block.UNBILLED_ORDER_PREFIX}foreign_${run}`,
        `build_request:${run}`,
      ],
    );

    expect(await rowCount(userId)).toBe(7);
    expect(await block.getUnbilledOrderBuildBlock(userId)).toEqual({ blocked: false });
    expect(await block.getUnbilledOrderBuildBlock(other)).toMatchObject({ blocked: true, orders: 5 });
  });

  it("is never served or consumed by the public handoff API", async () => {
    const userId = newUser("public_api");
    await record(userId, "run_public");
    const id = block.unbilledOrderId(userId, "run_public");
    const projects = await import("../../src/lib/db/services/projects");

    expect(await projects.getPromptHandoffByIdForOwner(id, { userId, sessionId: null })).toBeNull();
    expect(await projects.consumePromptHandoffForOwner(id, { userId, sessionId: null })).toBeNull();
    const row = await pool.query("select consumed_at from prompt_handoffs where id = $1", [id]);
    expect(row.rows[0].consumed_at).toBeNull();
  });
});
