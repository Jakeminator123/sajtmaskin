// @vitest-environment node
/**
 * Postgres-backed contract for the build basis (delivery 2, PR A):
 * `savePreparationDraft`, `confirmPreparation` and `claimPreparationStart`
 * against a real database, so the conditional UPDATEs, the JSON merges, the
 * owner-conditional INSERT and the claim's lookup of real build receipts are
 * real, also when the writes arrive at the same time. The unit tests run the
 * same statements over `build-preparation.fake-db.ts`; this file is what
 * proves that fake right.
 *
 * Until PR C, `acceptBuildRequest` does not write `payload.preparation`; the
 * test adds it to the real receipt the way PR C will at admission.
 *
 * Safety: the test WRITES fixture rows into `app_projects` and
 * `prompt_handoffs` and refuses everything but a dev target via
 * `check-db-env-target.mjs`. Footprint: projects with a unique run prefix and
 * their handoff rows, deleted in `afterAll`.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { config as loadEnvFile } from "dotenv";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as schema from "../../src/lib/db/schema";
import { DEFAULT_INIT_BUILD_CHOICES } from "../../src/lib/builder/init-build-choices";
import type { PreparationBasisV1 } from "../../src/lib/builder/preparation/types";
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
// The facts are not this contract's subject: no project_data row, no facts.
vi.mock("@/lib/projects/business-facts-loader", () => ({ readBusinessFactsForProject: async () => null }));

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
    `[build-preparation.postgres] no usable dev database: ${target.reason}. ` +
    "Run with a dev POSTGRES_URL or CI's temporary Postgres.";
  if (requireDb) {
    throw new Error(
      `${message} REQUIRE_POSTGRES_TESTS=1 is set, so a skip is a failure ` +
        "(the gate would otherwise turn green without the build basis running against a database).",
    );
  }
  console.warn(`${message} SKIPPED.`);
}

type Owner = { userId: string; projectId: string };

describe.skipIf(!target.url)("the build basis against real Postgres (delivery 2, PR A)", () => {
  const run = randomUUID().replace(/-/gu, "").slice(0, 12);
  const projectIds: string[] = [];
  let pool: Pool;
  let service: typeof import("../../src/lib/db/services/build-preparation");
  let receipts: typeof import("../../src/lib/db/services/build-request");
  let prep: typeof import("../../src/lib/builder/preparation/schema");

  const basis = (prompt = "En sajt för en frisör i Malmö."): PreparationBasisV1 => ({
    version: 1, entry: "builder", prompt,
    choices: { ...DEFAULT_INIT_BUILD_CHOICES, pageCount: 2 },
    theme: { designThemePreset: null, themeColors: null },
    requirements: { goals: [], tone: null, include: [], exclude: [] },
    suggestions: [], factSuggestions: { registerAddress: null }, sketch: null,
  });

  async function newProject(name: string, userId = `prep_${run}_user_${name}`): Promise<Owner> {
    const owner = { userId, projectId: `prep_${run}_${name}` };
    projectIds.push(owner.projectId);
    await pool.query("insert into app_projects (id, user_id, name) values ($1, $2, 'build preparation test')",
      [owner.projectId, owner.userId]);
    return owner;
  }

  async function save(owner: Owner, baseRevision: number | null, prompt?: string) {
    const result = await service.savePreparationDraft(owner, { baseRevision, saveId: randomUUID(), by: "customer", basis: basis(prompt) });
    if (!result.ok) throw new Error("fixture save was stale");
    return result;
  }

  async function confirm(owner: Owner, revision: number, digest: string) {
    const result = await service.confirmPreparation(owner, { revision, digest });
    if (!result.ok) throw new Error(`fixture confirm failed: ${result.reason}`);
    return result;
  }

  const claim = (owner: Owner, revision: number, key: string) =>
    service.claimPreparationStart(owner, { revision, buildRequestKey: key });

  async function rawPayload(id: string): Promise<Record<string, unknown> | undefined> {
    const result = await pool.query("select payload from prompt_handoffs where id = $1", [id]);
    return result.rows[0]?.payload;
  }

  function order(owner: Owner, key: string) {
    return receipts.identifyBuildRequest(
      new Request("https://test.local/api/engine/chats/stream", { headers: { "x-build-request-id": key } }),
      owner.userId, owner.projectId, { message: "Bygg" },
    )!;
  }

  /** A real receipt from `acceptBuildRequest`, with the confirmation PR C writes into it at admission. */
  async function admit(owner: Owner, key: string, confirmationId: string) {
    const request = order(owner, key);
    expect(await receipts.acceptBuildRequest(request)).toBeNull();
    await pool.query(
      "update prompt_handoffs set payload = payload || jsonb_build_object('preparation', jsonb_build_object('id', $2::text)) where id = $1",
      [request.id, confirmationId],
    );
    return request;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: target.url!, ssl: resolveSslConfig(target.url!), max: 8 });
    state.db = drizzle(pool, { schema });
    service = await import("../../src/lib/db/services/build-preparation");
    receipts = await import("../../src/lib/db/services/build-request");
    prep = await import("../../src/lib/builder/preparation/schema");
  }, 60_000);

  afterAll(async () => {
    if (!pool) return;
    await pool.query("delete from prompt_handoffs where project_id = any($1::text[])", [projectIds]).catch(() => null);
    await pool.query("delete from app_projects where id = any($1::text[])", [projectIds]).catch(() => null);
    await pool.end().catch(() => null);
  }, 60_000);

  it("lets exactly one of simultaneous first saves, and of simultaneous saves from one revision, through", async () => {
    const owner = await newProject("saves");
    const firsts = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      service.savePreparationDraft(owner, { baseRevision: null, saveId: randomUUID(), by: "customer", basis: basis(`Första ${index}`) })));
    expect(firsts.filter((result) => result.ok)).toEqual([expect.objectContaining({ revision: 1 })]);

    const nexts = await Promise.all(Array.from({ length: 4 }, (_, index) =>
      service.savePreparationDraft(owner, { baseRevision: 1, saveId: randomUUID(), by: index % 2 ? "alina" : "customer", basis: basis(`Andra ${index}`) })));
    const won = nexts.filter((result) => result.ok);
    expect(won).toEqual([expect.objectContaining({ revision: 2 })]);
    for (const lost of nexts.filter((result) => !result.ok)) expect(lost).toMatchObject({ reason: "stale", current: { revision: 2 } });

    const draft = await service.readPreparationDraft(owner);
    expect(draft).toMatchObject({ revision: 2, digest: won[0]!.ok && won[0]!.digest });
    const rows = await pool.query("select count(*)::int as n from prompt_handoffs where project_id = $1", [owner.projectId]);
    expect(rows.rows[0].n).toBe(1);
  });

  it("writes one confirmation row and one pointer for simultaneous confirms", async () => {
    const owner = await newProject("confirm");
    const saved = await save(owner, null);
    const results = await Promise.all(Array.from({ length: 5 }, () =>
      service.confirmPreparation(owner, { revision: 1, digest: saved.digest })));

    expect(results.every((result) => result.ok)).toBe(true);
    const ids = new Set(results.map((result) => result.ok && result.id));
    expect(ids.size).toBe(1);
    const [id] = [...ids] as string[];
    const rows = await pool.query("select id, user_id from prompt_handoffs where project_id = $1 and source = $2",
      [owner.projectId, service.PREPARATION_SOURCE]);
    expect(rows.rows).toEqual([{ id, user_id: owner.userId }]);
    expect((await rawPayload(service.preparationDraftId(owner.projectId)))?.confirmed)
      .toEqual({ revision: 1, digest: saved.digest, id, startedBy: null });
  });

  it("keeps `confirmed` through `||` saves and `jsonb_set` claims, and every payload reads back with the strict schemas", async () => {
    const owner = await newProject("merge");
    const key = randomUUID();
    const saved = await save(owner, null);
    const confirmed = await confirm(owner, 1, saved.digest);
    expect(await claim(owner, 1, key)).toMatchObject({ ok: true });
    const next = await save(owner, 1, "Ändrad efter bekräftelsen");

    const draft = await rawPayload(service.preparationDraftId(owner.projectId));
    expect(prep.preparationDraftPayloadSchema.safeParse(draft).success).toBe(true);
    expect(draft).toMatchObject({ revision: 2, digest: next.digest,
      confirmed: { revision: 1, digest: saved.digest, id: confirmed.id, startedBy: key } });
    expect(prep.confirmedPreparationPayloadSchema.safeParse(await rawPayload(confirmed.id)).success).toBe(true);
    expect(await claim(owner, 1, key)).toEqual({ ok: false, reason: "unconfirmed_changes" });
  });

  it("lets exactly one of simultaneous claims by different keys through", async () => {
    const owner = await newProject("claims");
    const saved = await save(owner, null);
    await confirm(owner, 1, saved.digest);
    const keys = Array.from({ length: 5 }, () => randomUUID());

    const results = await Promise.all(keys.map((key) => claim(owner, 1, key)));
    const won = results.flatMap((result, index) => (result.ok ? [keys[index]] : []));
    expect(won).toHaveLength(1);
    for (const lost of results.filter((result) => !result.ok)) {
      expect(lost).toEqual({ ok: false, reason: "already_started", startedBy: won[0] });
    }
  });

  it("holds the confirmation against real receipts: live locks every other key; failed, stopped and tombstoned do not", async () => {
    const owner = await newProject("receipts");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2, k3, k4, k5] = Array.from({ length: 5 }, () => randomUUID());

    // Accepted and running: every other key is refused, the order itself replays.
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    const first = await admit(owner, k1, id);
    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });

    // failBuildRequest (an order that ended at cost 0): a new key takes over.
    await receipts.failBuildRequest(first);
    expect(await claim(owner, 1, k2)).toMatchObject({ ok: true });

    // Stopped by the customer after admission: a new key takes over.
    await admit(owner, k2, id);
    expect(await claim(owner, 1, k3)).toMatchObject({ ok: false, reason: "already_started" });
    expect(await receipts.stopBuildRequest(owner.userId, owner.projectId, k2, null)).toMatchObject({ stopped: true });
    expect(await claim(owner, 1, k3)).toMatchObject({ ok: true });

    // Stopped before admission: the tombstone names no confirmation, the late order builds nothing.
    expect(await receipts.stopBuildRequest(owner.userId, owner.projectId, k3, null)).toEqual({
      id: order(owner, k3).id, stopped: true, locks: [] });
    expect(await claim(owner, 1, k4)).toMatchObject({ ok: true });
    expect((await receipts.acceptBuildRequest(order(owner, k3)))?.status).toBe(409);

    // Completed is live: the revision was built.
    const fourth = await admit(owner, k4, id);
    await receipts.completeBuildRequest(fourth, randomUUID());
    expect(await claim(owner, 1, k5)).toEqual({ ok: false, reason: "already_started", startedBy: k4 });
  });

  it("refuses every other key once the order that lost the claim is admitted (review of 1ac0172c8)", async () => {
    const owner = await newProject("moved_claim");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2, k3] = Array.from({ length: 3 }, () => randomUUID());

    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    expect(await claim(owner, 1, k2)).toMatchObject({ ok: true });
    await admit(owner, k1, id);

    expect(await claim(owner, 1, k3)).toEqual({ ok: false, reason: "already_started", startedBy: k2 });
    expect(await claim(owner, 1, k2)).toMatchObject({ ok: false, reason: "already_started" });
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
  });

  it("changes nothing, and writes nothing new, once the project is no longer the account's own", async () => {
    const owner = await newProject("owner_change");
    const saved = await save(owner, null);
    await confirm(owner, 1, saved.digest);
    const draftId = service.preparationDraftId(owner.projectId);
    const before = await rawPayload(draftId);
    await pool.query("update app_projects set user_id = $2 where id = $1", [owner.projectId, `prep_${run}_someone_else`]);

    expect(await service.readPreparationDraft(owner)).toBeNull();
    expect(await service.savePreparationDraft(owner, { baseRevision: 1, saveId: randomUUID(), by: "customer", basis: basis("Efter flytten") }))
      .toEqual({ ok: false, reason: "stale", current: null });
    expect(await service.confirmPreparation(owner, { revision: 1, digest: saved.digest }))
      .toEqual({ ok: false, reason: "stale", current: null });
    expect(await claim(owner, 1, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(await rawPayload(draftId)).toEqual(before);

    const foreign = { userId: owner.userId, projectId: (await newProject("foreign", `prep_${run}_other_owner`)).projectId };
    expect(await service.savePreparationDraft(foreign, { baseRevision: null, saveId: randomUUID(), by: "customer", basis: basis() }))
      .toEqual({ ok: false, reason: "stale", current: null });
    const written = await pool.query("select count(*)::int as n from prompt_handoffs where project_id = $1", [foreign.projectId]);
    expect(written.rows[0].n).toBe(0);
  });

  describe("while the project moves to another account (the campaign takeover's order)", () => {
    /**
     * `transferKostnadsfriCampaignAccount` in one open transaction: the
     * project first, then the account's handoff rows. `writes` starts while
     * it is open and must wait for it on a locked row before it commits.
     */
    async function duringTakeover<T>(owner: Owner, mover: string, waiters: { like: string; count: number }, writes: () => Promise<T>): Promise<T> {
      const takeover = await pool.connect();
      try {
        await takeover.query("begin");
        await takeover.query("update app_projects set user_id = $2 where id = $1", [owner.projectId, mover]);
        await takeover.query("update prompt_handoffs set user_id = $2 where user_id = $1", [owner.userId, mover]);
        let settled = false;
        const pending = writes();
        pending.then(() => { settled = true; }, () => { settled = true; });
        let waiting = 0;
        for (let attempt = 0; attempt < 100 && !settled && waiting < waiters.count; attempt++) {
          const result = await pool.query(
            "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and pid <> pg_backend_pid() and query like $1",
            [waiters.like]);
          waiting = result.rows[0].n;
          if (waiting < waiters.count) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiting, "the writes must wait for the account move on a locked row").toBe(waiters.count);
        await takeover.query("commit");
        return await pending;
      } finally {
        await takeover.query("rollback").catch(() => null);
        takeover.release();
      }
    }

    it("writes no first draft for the old account: the insert waits on the project row, then finds it moved", async () => {
      const owner = await newProject("takeover_insert");
      const mover = { userId: `prep_${run}_user_mover_insert`, projectId: owner.projectId };

      const result = await duringTakeover(owner, mover.userId, { like: "%for share on conflict%", count: 1 }, () =>
        service.savePreparationDraft(owner, { baseRevision: null, saveId: randomUUID(), by: "customer", basis: basis() }));

      expect(result).toEqual({ ok: false, reason: "stale", current: null });
      expect(await rawPayload(service.preparationDraftId(owner.projectId))).toBeUndefined();
      expect(await service.savePreparationDraft(mover, { baseRevision: null, saveId: randomUUID(), by: "customer", basis: basis() }))
        .toMatchObject({ ok: true, revision: 1 });
    });

    it("updates 0 rows for the old account: a save and a claim that read before the move change nothing", async () => {
      const owner = await newProject("takeover_update");
      const mover = { userId: `prep_${run}_user_mover_update`, projectId: owner.projectId };
      const saved = await save(owner, null);
      await confirm(owner, 1, saved.digest);
      const draftId = service.preparationDraftId(owner.projectId);
      const before = await rawPayload(draftId);

      const [saveResult, claimResult] = await duringTakeover(owner, mover.userId, { like: 'update "prompt_handoffs"%', count: 2 }, () =>
        Promise.all([
          service.savePreparationDraft(owner, { baseRevision: 1, saveId: randomUUID(), by: "customer", basis: basis("Under flytten") }),
          claim(owner, 1, randomUUID()),
        ]));

      expect(saveResult).toEqual({ ok: false, reason: "stale", current: null });
      expect(claimResult).toEqual({ ok: false, reason: "not_found" });
      const row = await pool.query("select user_id, payload from prompt_handoffs where id = $1", [draftId]);
      expect(row.rows).toEqual([{ user_id: mover.userId, payload: before }]);
      expect(await claim(mover, 1, randomUUID())).toMatchObject({ ok: true });
    });
  });
});
