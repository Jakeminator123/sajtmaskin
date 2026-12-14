// @vitest-environment node
/**
 * Postgres-backed contract for the internal guard on runs at our cost (PR E,
 * the owner's decision 2026-12-14: three per version and ten per account in a
 * rolling 24 hours). Runs `admitOurCostRun`, `recordOurCostRun`,
 * `releaseOurCostRun` and `admitOurCostBuildStart` (B1 on #2290) against a
 * real database, so the advisory lock, the
 * primary key and the filters are real, also when calls arrive at once.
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
    `[our-cost-guard.postgres] no usable dev database: ${target.reason}. ` +
    "Run with a dev POSTGRES_URL or CI's temporary Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 is set, so a skip is a failure ` +
        "(the gate would otherwise turn green without the guard running against a database).",
    );
  }
  console.warn(`${message} SKIPPED.`);
}

describe.skipIf(!target.url)("the guard on runs at our cost against real Postgres (PR E)", () => {
  const run = randomUUID().replace(/-/gu, "").slice(0, 12);
  const userIds: string[] = [];
  let pool: Pool;
  let guard: typeof import("../../src/lib/db/services/our-cost-guard");

  const newUser = (name: string) => {
    const id = `our_cost_${run}_${name}`;
    userIds.push(id);
    return id;
  };
  const admit = (userId: string, versionId: string, runKey: string, reserve = true) =>
    guard.admitOurCostRun({ userId, chatId: "chat_1", versionId, runKey, reason: "deploy_repair_undecided", reserve });

  async function count(userId: string, source: string): Promise<number> {
    const result = await pool.query(
      "select count(*)::int as n from prompt_handoffs where user_id = $1 and source = $2 and consumed_at is null",
      [userId, source],
    );
    return result.rows[0].n as number;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 8 });
    state.db = drizzle(pool, { schema });
    guard = await import("../../src/lib/db/services/our-cost-guard");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool
      .query("delete from prompt_handoffs where user_id = any($1::text[])", [userIds])
      .catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("admits exactly three of six runs on one version started at the same time", async () => {
    const userId = newUser("version");
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => admit(userId, "v_1", `run_${index}`)));

    expect(results.filter((result) => result === null)).toHaveLength(3);
    expect(results.filter((result) => result?.scope === "version")).toHaveLength(3);
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(3);
    expect(await count(userId, guard.OUR_COST_REFUSED_SOURCE)).toBe(3);
  });

  it("admits exactly ten of fifteen runs on different versions started at the same time", async () => {
    const userId = newUser("account");
    const results = await Promise.all(Array.from({ length: 15 }, (_, index) => admit(userId, `v_${index}`, `run_${index}`)));

    expect(results.filter((result) => result === null)).toHaveLength(10);
    expect(results.filter((result) => result?.scope === "account")).toHaveLength(5);
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(10);
  });

  it("never counts a refused run, also when its stop is recorded afterwards", async () => {
    const userId = newUser("refused");
    await Promise.all(Array.from({ length: 3 }, (_, index) => admit(userId, "v_1", `run_${index}`)));
    expect(await admit(userId, "v_1", "run_refused")).toMatchObject({ scope: "version" });

    expect(await guard.recordOurCostRun({ userId, chatId: "chat_1", versionId: "v_1", runKey: "run_refused",
      reason: "our_fault" })).toBe(false);
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(3);
  });

  it("frees the place of a released run and counts only rows inside the window", async () => {
    const userId = newUser("release");
    await Promise.all(Array.from({ length: 3 }, (_, index) => admit(userId, "v_1", `run_${index}`)));
    await guard.releaseOurCostRun({ userId, runKey: "run_0" });
    expect(await admit(userId, "v_1", "run_3")).toBeNull();

    await pool.query("update prompt_handoffs set created_at = now() - interval '25 hours' where id = $1",
      [guard.ourCostRunId(userId, "run_1")]);
    expect(await admit(userId, "v_1", "run_4")).toBeNull();
    expect(await admit(userId, "v_1", "run_5")).toMatchObject({ scope: "version", runs: 3 });
  });

  it("only checks without `reserve`, and the stop recorded later counts", async () => {
    const userId = newUser("check");
    expect(await admit(userId, "v_1", "order-stop:v_1", false)).toBeNull();
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(0);
    expect(await guard.recordOurCostRun({ userId, chatId: "chat_1", versionId: "v_1", runKey: "order-stop:v_1",
      reason: "install_tooling" })).toBe(true);
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(1);
  });

  // B1 and B1b on #2290: ten gate stops on our tooling (installs and other
  // tooling failures together) close the account's build start; no other
  // `our_fault` does. An admin opens it by consuming the account's rows.
  it("refuses the build start after ten gate stops on our tooling, never after other stops, and journals it once", async () => {
    const userId = newUser("build");
    const record = (index: number, reason: string) => guard.recordOurCostRun({ userId, chatId: "chat_1",
      versionId: `v_${reason}_${index}`, runKey: `order-stop:v_${reason}_${index}`, reason });
    const start = (runKey = "build_claim") => guard.admitOurCostBuildStart({ userId, chatId: "chat_1", runKey });

    for (let index = 0; index < 12; index += 1) await record(index, "our_fault");
    for (let index = 0; index < 4; index += 1) await record(index, "install_tooling");
    for (let index = 0; index < 5; index += 1) await record(index, "gate_tooling");
    expect(await start()).toBeNull();
    expect(await count(userId, guard.OUR_COST_REFUSED_SOURCE)).toBe(0);

    await record(5, "gate_tooling");
    expect(await start()).toMatchObject({ scope: "build", runs: 10 });
    expect(await start()).toMatchObject({ scope: "build", runs: 10 });
    expect(await count(userId, guard.OUR_COST_REFUSED_SOURCE)).toBe(1);
    expect(await count(userId, guard.OUR_COST_RUN_SOURCE)).toBe(22);

    await pool.query("update prompt_handoffs set created_at = now() - interval '25 hours' where id = $1",
      [guard.ourCostRunId(userId, "order-stop:v_install_tooling_0")]);
    expect(await start("build_claim_2")).toBeNull();

    await record(4, "install_tooling");
    expect(await start("build_claim_3")).toMatchObject({ scope: "build", runs: 10 });
    await pool.query("update prompt_handoffs set consumed_at = now() where user_id = $1 and source = $2",
      [userId, guard.OUR_COST_RUN_SOURCE]);
    expect(await start("build_claim_4")).toBeNull();
  });
});
