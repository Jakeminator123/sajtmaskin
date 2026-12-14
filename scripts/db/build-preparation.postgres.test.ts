// @vitest-environment node
/**
 * Postgres-backed contract for the build basis (delivery 2, PR A and PR C):
 * `savePreparationDraft`, `confirmPreparation`, `claimPreparationStart`,
 * `findOtherLivePreparationOrder` and (L4 PR F, R1)
 * `holdPreparationAfterAdmission` against a real database, so the conditional
 * UPDATEs, the JSON merges, the owner-conditional INSERT and the lookups of
 * real build receipts are real, also when the writes arrive at the same time.
 * The unit tests run the same statements over `build-preparation.fake-db.ts`;
 * this file is what proves that fake right.
 *
 * The receipts are real: `acceptBuildRequest` writes `payload.preparation` at
 * admission (PR C), on the first INSERT and on the re-arm of a dead receipt.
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
import { buildSketch } from "../../src/lib/alina-library/sketch/test-helpers";
import { DEFAULT_INIT_BUILD_CHOICES } from "../../src/lib/builder/init-build-choices";
import type { FrozenSourcesV1, FrozenSourceV1, PreparationBasisV1 } from "../../src/lib/builder/preparation/types";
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
// The facts are not this contract's subject: no project_data row; a test that changes them sets `factsState.next`.
const factsState = vi.hoisted(() => ({ next: null as unknown }));
vi.mock("@/lib/projects/business-facts-loader", () => ({ readBusinessFactsForProject: async () => factsState.next }));
// The sketch's sources (L4 PR E): the library is never called here; the frozen JSON and its read-back are this file's subject.
const sources = vi.hoisted(() => ({ next: null as unknown }));
vi.mock("@/lib/builder/preparation/sources.server", () => ({
  resolveSketchSources: async () => ({ ok: true, sources: sources.next }),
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

describe.skipIf(!target.url)("the build basis against real Postgres (delivery 2, PR A and PR C)", () => {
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

  /** The receipt's copy of the confirmation; only its id is read back by SQL. */
  const receiptPreparation = (id: string) => ({ id, revision: 1, digest: "f".repeat(64) });

  /** A real receipt from `acceptBuildRequest`, which writes the confirmation into it at admission (PR C). */
  async function admit(owner: Owner, key: string, confirmationId: string) {
    const request = order(owner, key);
    expect(await receipts.acceptBuildRequest(request, undefined, {
      message: "Bygg", preparation: receiptPreparation(confirmationId),
    })).toBeNull();
    return request;
  }

  const otherLive = (owner: Owner, confirmationId: string, key: string) =>
    service.findOtherLivePreparationOrder(owner, confirmationId, key);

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

  it("freezes the sketch's sources in row 2, reads them back strictly, hands them to the claim, and reconfirms on a change (L4 PR E)", async () => {
    const owner = await newProject("sources");
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Hero", source: { registry: "@magicui", name: "marquee" } },
    ], "Kafé Linnea");
    const withSketch: PreparationBasisV1 = { ...basis(), entry: "lab", sketch };
    const source = (contentDigest: string): FrozenSourceV1 => ({
      item: "@magicui/marquee", ref: { registry: "@magicui", name: "marquee" }, provider: "studio", type: "registry:block",
      contentDigest, fileDigests: { "components/marquee.tsx": contentDigest, "@shadcn/button#components/ui/button.tsx": "e".repeat(64) },
      npm: ["motion"], registryDependencies: ["button"], license: "MIT (allowed)", compatibility: "candidate", complete: true,
      warnings: ["Beroendet «button» är delat."], use: "reference", reason: "Licens MIT.", chars: 1_234,
    });
    const frozen = (contentDigest: string): FrozenSourcesV1 =>
      ({ v: 1, items: [source(contentDigest)], digest: contentDigest.replace(/./gu, "d"), budgetChars: 42_000 });
    const saved = await service.savePreparationDraft(owner, { baseRevision: null, saveId: randomUUID(), by: "customer", basis: withSketch });
    if (!saved.ok) throw new Error("fixture save was stale");

    sources.next = frozen("a".repeat(64));
    const first = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const ack = !first.ok && first.reason === "capacity" ? first.capacity.digest : undefined;
    const one = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!one.ok) throw new Error(`confirm failed: ${one.reason}`);
    const stored = await rawPayload(one.id);
    expect(stored?.sources).toEqual(frozen("a".repeat(64)));
    expect(prep.confirmedPreparationPayloadSchema.safeParse(stored).success).toBe(true);
    expect(await claim(owner, 1, randomUUID())).toMatchObject({ ok: true, frozen: { id: one.id, sources: frozen("a".repeat(64)) } });

    // Changed at the library: one more confirmation of the same revision gives a new immutable row.
    sources.next = { ...frozen("b".repeat(64)), digest: "c".repeat(64) };
    const two = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!two.ok) throw new Error(`reconfirm failed: ${two.reason}`);
    expect(two.id).not.toBe(one.id);
    expect((await rawPayload(one.id))?.sources).toEqual(frozen("a".repeat(64)));
    expect((await rawPayload(service.preparationDraftId(owner.projectId)))?.confirmed).toMatchObject({ id: two.id, startedBy: null });

    // A row written before L4 PR E has no sources key: it still reads and starts.
    await pool.query("update prompt_handoffs set payload = payload - 'sources' where id = $1", [two.id]);
    expect(await claim(owner, 1, randomUUID())).toMatchObject({ ok: true, frozen: { id: two.id, sources: null } });
  });

  // Review F2 of L4 PR E (G7): a started revision is never confirmed again under a new id, against real receipts.
  it("refuses to confirm a started revision again when a source changed; the second start is refused (G7)", async () => {
    const owner = await newProject("g7_sources");
    const sketch = buildSketch([
      { op: "add_part", kind: "section", title: "Hero", source: { registry: "@magicui", name: "marquee" } },
    ], "Kafé Linnea");
    const item = (contentDigest: string): FrozenSourcesV1 => ({ v: 1, budgetChars: 42_000, digest: contentDigest.replace(/./gu, "d"),
      items: [{ item: "@magicui/marquee", ref: { registry: "@magicui", name: "marquee" }, provider: "studio", type: null,
        contentDigest, fileDigests: { "a.tsx": contentDigest }, npm: [], registryDependencies: [], license: "MIT",
        compatibility: "candidate", complete: true, warnings: [], use: "reference", reason: "Licens MIT.", chars: 10 }] });
    const saved = await service.savePreparationDraft(owner, { baseRevision: null, saveId: randomUUID(), by: "customer",
      basis: { ...basis(), entry: "lab", sketch } });
    if (!saved.ok) throw new Error("fixture save was stale");
    sources.next = item("a".repeat(64));
    const first = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest });
    const ack = !first.ok && first.reason === "capacity" ? first.capacity.digest : undefined;
    const one = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack });
    if (!one.ok) throw new Error(`confirm failed: ${one.reason}`);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    await admit(owner, k1, one.id);

    sources.next = { ...item("b".repeat(64)), digest: "c".repeat(64) };
    expect(await service.confirmPreparation(owner, { revision: 1, digest: saved.digest, acknowledgedCapacity: ack }))
      .toEqual({ ok: false, reason: "already_started", id: one.id, startedBy: k1 });
    const rows = await pool.query("select id from prompt_handoffs where project_id = $1 and source = $2",
      [owner.projectId, service.PREPARATION_SOURCE]);
    expect(rows.rows).toEqual([{ id: one.id }]);
    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
  });

  it("refuses to confirm a built revision again when the facts changed; the second start is refused (G7)", async () => {
    const owner = await newProject("g7_facts");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    await receipts.completeBuildRequest(await admit(owner, k1, id), randomUUID());

    factsState.next = { hours: { mode: "unspecified", week: null },
      contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null }, lastSetAt: "2026-12-14T06:00:00.000Z" };
    try {
      expect(await service.confirmPreparation(owner, { revision: 1, digest: saved.digest }))
        .toEqual({ ok: false, reason: "already_started", id, startedBy: k1 });
      expect((await rawPayload(service.preparationDraftId(owner.projectId)))?.confirmed).toMatchObject({ id, startedBy: k1 });
      expect(await claim(owner, 1, k2)).toMatchObject({ ok: false });
    } finally {
      factsState.next = null;
    }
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

    // Stopped by the customer after admission: locked while the stopped build can still save and charge
    // (review of #2251, F2); once it settled without a version, a new key takes over.
    const second = await admit(owner, k2, id);
    expect(await claim(owner, 1, k3)).toMatchObject({ ok: false, reason: "already_started" });
    expect(await receipts.stopBuildRequest(owner.userId, owner.projectId, k2, null)).toMatchObject({ stopped: true });
    expect(await claim(owner, 1, k3)).toMatchObject({ ok: false, reason: "already_started" });
    await receipts.settleBuildRequest(second);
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

  it("writes the confirmation into the receipt; a stopped receipt locks while its build runs and once it got its version (PR C)", async () => {
    const owner = await newProject("stopped_version");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    const first = await admit(owner, k1, id);
    expect((await rawPayload(first.id))?.preparation).toEqual(receiptPreparation(id));

    // Avbryt while the build runs: no version yet, but the stopped build can still save one and be charged.
    expect(await receipts.stopBuildRequest(owner.userId, owner.projectId, k1, null)).toMatchObject({ stopped: true });
    expect(await otherLive(owner, id, k2)).toEqual({ requestKey: k1 });
    // A stopped receipt that outlived its build frees the confirmation (the alias's own created_at decides).
    await pool.query("update prompt_handoffs set created_at = now() - interval '2 days' where id = $1", [first.id]);
    expect(await otherLive(owner, id, k2)).toBeNull();
    await pool.query("update prompt_handoffs set created_at = now() where id = $1", [first.id]);
    // The build saved its version: the revision was built and charged, so it locks.
    await receipts.completeBuildRequest(first, randomUUID());
    expect(await rawPayload(first.id)).toMatchObject({ stopRequested: true, pending: false });
    expect(await otherLive(owner, id, k2)).toEqual({ requestKey: k1 });
    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
  });

  it("restarts a dead, unmarked receipt under its own key with the confirmation, and keeps every other key out (PR C)", async () => {
    const owner = await newProject("dead_receipt");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    const first = await admit(owner, k1, id);
    // The invocation died without marking the receipt, and its chat got nothing.
    await pool.query("update prompt_handoffs set created_at = now() - interval '2 days' where id = $1", [first.id]);

    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
    expect(await receipts.replayBuildRequest(first)).toBeNull();
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    await admit(owner, k1, id);
    const rearmed = await pool.query(
      "select payload, created_at > now() - interval '1 minute' as fresh from prompt_handoffs where id = $1", [first.id]);
    expect(rearmed.rows).toEqual([{ fresh: true, payload: expect.objectContaining({
      pending: true, requestKey: k1, preparation: receiptPreparation(id) }) }]);
    expect(await otherLive(owner, id, k1)).toBeNull();
    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
  });

  it("lets the later of two admitted keys find the earlier and fail its own receipt (PR C)", async () => {
    const owner = await newProject("two_admitted");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    // Both pass the claim before either receipt exists.
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true });
    expect(await claim(owner, 1, k2)).toMatchObject({ ok: true });

    await admit(owner, k1, id);
    expect(await otherLive(owner, id, k1)).toBeNull();
    const second = await admit(owner, k2, id);
    expect(await otherLive(owner, id, k2)).toEqual({ requestKey: k1 });
    await receipts.failBuildRequest(second);
    expect(await otherLive(owner, id, k1)).toBeNull();
  });

  it("never lets two of several simultaneous admitted keys build (PR C)", async () => {
    const owner = await newProject("admit_race");
    const saved = await save(owner, null);
    const { id } = await confirm(owner, 1, saved.digest);
    const keys = Array.from({ length: 4 }, () => randomUUID());
    for (const key of keys) expect(await claim(owner, 1, key)).toMatchObject({ ok: true });

    // The route's order after the claim: admit, look for another live order, fail its own on a find.
    const builds = await Promise.all(keys.map(async (key) => {
      const request = await admit(owner, key, id);
      if (!(await otherLive(owner, id, key))) return key;
      await receipts.failBuildRequest(request);
      return null;
    }));
    const winners = builds.filter((key) => key !== null);
    expect(winners.length).toBeLessThanOrEqual(1);
    const live = await pool.query(
      "select payload->>'requestKey' as key from prompt_handoffs where project_id = $1 and payload->'preparation'->>'id' = $2 and coalesce(payload->>'failed', '') <> 'true'",
      [owner.projectId, id]);
    expect(live.rows.map(({ key }) => key)).toEqual(winners);
  });

  // L4 PR F, R1 (G7): the customer confirms again between a start's claim and its receipt.
  it("holds the confirmation after admission only while the draft still points at it (R1)", async () => {
    const owner = await newProject("r1_hold");
    const draftId = service.preparationDraftId(owner.projectId);
    const saved = await save(owner, null);
    const first = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true, frozen: { id: first.id } });

    const facts = (lastSetAt: string) => ({ hours: { mode: "unspecified", week: null },
      contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null }, lastSetAt });
    factsState.next = facts("2026-12-14T07:00:00.000Z");
    try {
      // No receipt yet: the confirmation of the same revision moves the pointer to a new id (G8).
      const again = await confirm(owner, 1, saved.digest);
      expect(again.id).not.toBe(first.id);
      const late = await admit(owner, k1, first.id);
      expect(await otherLive(owner, first.id, k1)).toBeNull();
      expect(await service.holdPreparationAfterAdmission(owner, first.id, k1)).toBe(false);
      await receipts.failBuildRequest(late);
      expect((await rawPayload(draftId))?.confirmed).toEqual({ revision: 1, digest: saved.digest, id: again.id, startedBy: null });

      // The new confirmation starts, holds, and is then never confirmed again under another id.
      expect(await claim(owner, 1, k2)).toMatchObject({ ok: true, frozen: { id: again.id } });
      await admit(owner, k2, again.id);
      expect(await otherLive(owner, again.id, k2)).toBeNull();
      expect(await service.holdPreparationAfterAdmission(owner, again.id, k2)).toBe(true);
      expect((await rawPayload(draftId))?.confirmed).toEqual({ revision: 1, digest: saved.digest, id: again.id, startedBy: k2 });
      expect(prep.preparationDraftPayloadSchema.safeParse(await rawPayload(draftId)).success).toBe(true);
      factsState.next = facts("2026-12-14T08:00:00.000Z");
      expect(await service.confirmPreparation(owner, { revision: 1, digest: saved.digest }))
        .toEqual({ ok: false, reason: "already_started", id: again.id, startedBy: k2 });
    } finally {
      factsState.next = null;
    }
  });

  // N4 (G7, the review of #2260): the start's receipt and its check after admission commit while the
  // customer's confirmation of the same revision under a new id waits on the draft row. A single UPDATE
  // checked the row again after the wait, but read the receipts as before it, and moved the pointer away
  // from the live order: a second start could then build, and be charged, once more.
  it("never moves the pointer away from an order admitted while the confirmation waits on the draft row (N4)", async () => {
    const owner = await newProject("n4_lock");
    const draftId = service.preparationDraftId(owner.projectId);
    const saved = await save(owner, null);
    const first = await confirm(owner, 1, saved.digest);
    const [k1, k2] = [randomUUID(), randomUUID()];
    expect(await claim(owner, 1, k1)).toMatchObject({ ok: true, frozen: { id: first.id } });

    const poolDb = state.db;
    const start = await pool.connect();
    try {
      const startPid: number = (await start.query("select pg_backend_pid() as pid")).rows[0].pid;
      // The start's admission and both checks, in the stream's order, in one transaction left open:
      // it holds the draft row (the check after admission wrote it), and nothing of it is visible yet.
      await start.query("begin");
      state.db = drizzle(start, { schema });
      const receipt = await admit(owner, k1, first.id);
      expect(await otherLive(owner, first.id, k1)).toBeNull();
      expect(await service.holdPreparationAfterAdmission(owner, first.id, k1)).toBe(true);
      state.db = poolDb;
      expect(await rawPayload(receipt.id), "the receipt must not be visible before the start commits").toBeUndefined();

      // Meanwhile the facts change and the customer confirms the same revision again: a new id.
      factsState.next = { hours: { mode: "unspecified", week: null },
        contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null }, lastSetAt: "2026-12-14T09:00:00.000Z" };
      let settled = false;
      const pending = service.confirmPreparation(owner, { revision: 1, digest: saved.digest });
      pending.then(() => { settled = true; }, () => { settled = true; });
      // R2 on #2262: only backends this start's own locks hold up count, so other Postgres files that
      // touch `prompt_handoffs` at the same time are never counted.
      let waiting = 0;
      for (let attempt = 0; attempt < 100 && !settled && waiting < 1; attempt++) {
        const result = await pool.query(
          "select count(*)::int as n from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))", [startPid]);
        waiting = result.rows[0].n;
        if (waiting < 1) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(waiting, "the confirmation must wait on the draft row while the start is open").toBe(1);
      await start.query("commit");

      expect(await pending).toEqual({ ok: false, reason: "already_started", id: first.id, startedBy: k1 });
    } finally {
      state.db = poolDb;
      factsState.next = null;
      await start.query("rollback").catch(() => null);
      start.release();
    }
    expect((await rawPayload(draftId))?.confirmed).toEqual({ revision: 1, digest: saved.digest, id: first.id, startedBy: k1 });
    expect(await claim(owner, 1, k2)).toEqual({ ok: false, reason: "already_started", startedBy: k1 });
  });

  // R1 on #2262: a draft row held past the lock timeout gives «try again» (55P03 through drizzle), the
  // pointer stays, and the rollback leaves no lock: the next confirmation goes through at once.
  it("answers busy when the draft row stays locked past the lock timeout, and leaves no lock behind (R1)", async () => {
    const owner = await newProject("r1_lock_timeout");
    const draftId = service.preparationDraftId(owner.projectId);
    const saved = await save(owner, null);
    const first = await confirm(owner, 1, saved.digest);
    const holder = await pool.connect();
    factsState.next = { hours: { mode: "unspecified", week: null },
      contact: { phone: "040-12 34 56", email: null, orgNumber: null, address: null }, lastSetAt: "2026-12-14T10:00:00.000Z" };
    try {
      await holder.query("begin");
      await holder.query("select id from prompt_handoffs where id = $1 for update", [draftId]);
      const started = Date.now();
      expect(await service.confirmPreparation(owner, { revision: 1, digest: saved.digest })).toEqual({ ok: false, reason: "busy" });
      expect(Date.now() - started).toBeGreaterThanOrEqual(service.POINTER_MOVE_LOCK_TIMEOUT_MS - 500);
      expect((await rawPayload(draftId))?.confirmed).toEqual({ revision: 1, digest: saved.digest, id: first.id, startedBy: null });
      await holder.query("rollback");

      const again = await service.confirmPreparation(owner, { revision: 1, digest: saved.digest });
      expect(again).toMatchObject({ ok: true });
      expect((await rawPayload(draftId))?.confirmed).toEqual({ revision: 1, digest: saved.digest,
        id: again.ok ? again.id : null, startedBy: null });
    } finally {
      factsState.next = null;
      await holder.query("rollback").catch(() => null);
      holder.release();
    }
  }, 20_000);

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
