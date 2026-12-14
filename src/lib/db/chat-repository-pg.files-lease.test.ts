import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

// P1 (files_json false-green-rest): `updateVersionFiles` is the CANONICAL
// files_json writer, so it must take the same version lease the verify flow
// holds — otherwise a user edit / normalize / validate / heal can advance the
// DB snapshot to B while ReleaseGate verified in-memory A and promotion (bound
// only to the verify runId) stamps `promoted`/`passed` on unverified content.
//
// We drive the drizzle update + select + execute chains to prove the guard is
// embedded ATOMICALLY in the UPDATE's WHERE (no separate check-then-write), and
// that a 0-row block is disambiguated (foreign lease → throw / missing row →
// false).

const updateSet = vi.hoisted(() => ({ value: undefined as unknown }));
const updateWhere = vi.hoisted(() => ({ value: undefined as unknown }));
const updateRowCount = vi.hoisted(() => ({ value: 0 }));
// leaseTableExists() → db.execute(to_regclass) — null oid means "table missing".
const regclassOid = vi.hoisted(() => ({ value: "12345" as string | null }));
const regclassThrows = vi.hoisted(() => ({ value: false }));
// Row-existence probe after a 0-row guarded UPDATE → db.select(...).limit(1).
// Non-empty = the version row EXISTS, so the 0-row can only mean the lease
// blocked the write (exact classification, no lease re-probe race).
const probeRows = vi.hoisted(() => ({ value: [] as unknown[] }));
// F07 (R1): statements run inside the save's transaction, in order, and the
// locked row's verification_state the customer-edit lock reads.
const txStatements = vi.hoisted(() => ({ value: [] as unknown[] }));
const lockedState = vi.hoisted(() => ({ value: "passed" as string }));
// N3 on #2230: the locked row's `files_json` before the save (null: none read).
const lockedFiles = vi.hoisted(() => ({ value: null as string | null }));
// getStoredVersion is not exercised (we assert on the boolean/throw), but keep
// the select chain alive for any incidental read.

vi.mock("@/lib/db/client", () => {
  const runUpdate = {
    set: (s: unknown) => {
      updateSet.value = s;
      return {
        where: (w: unknown) => {
          updateWhere.value = w;
          return Promise.resolve({ rowCount: updateRowCount.value });
        },
      };
    },
  };
  return {
    dbConfigured: true,
    db: {
      update: () => runUpdate,
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve(probeRows.value),
          }),
        }),
      }),
      execute: () =>
        regclassThrows.value
          ? Promise.reject(new Error("connection reset"))
          : Promise.resolve({
              rows: regclassOid.value == null ? [{ oid: null }] : [{ oid: regclassOid.value }],
            }),
      transaction: async (fn: (tx: unknown) => unknown) =>
        fn({
          execute: (statement: unknown) => {
            txStatements.value.push(statement);
            return Promise.resolve({ rows: [{ verification_state: lockedState.value, files_json: lockedFiles.value }] });
          },
          update: () => {
            txStatements.value.push("files_update");
            return runUpdate;
          },
        }),
    },
  };
});
vi.mock("./promote-guard", () => ({
  assertPromoteAllowed: vi.fn(async () => ({ allowed: true, reason: null })),
}));

import { updateVersionFiles } from "./chat-repository-pg";
import { VersionLeaseHeldError } from "./version-lease-error";

const FILES = '[{"path":"app/page.tsx","content":"A"}]';

function renderWhere(): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const q = new PgDialect().sqlToQuery(updateWhere.value as any);
  return q.sql.toLowerCase();
}

describe("updateVersionFiles — version-lease guard (P1 files_json false-green-rest)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateSet.value = undefined;
    updateWhere.value = undefined;
    updateRowCount.value = 0;
    regclassOid.value = "12345"; // lease table exists by default
    regclassThrows.value = false;
    probeRows.value = [];
    txStatements.value = [];
    lockedState.value = "passed";
  });

  it("(a) blocks a user edit while a FOREIGN lease is active — throws version_busy, WHERE guards on NOT EXISTS lease", async () => {
    // A foreign, unexpired lease owns the row → the NOT EXISTS predicate fails →
    // 0-row UPDATE. The post-write probe sees the active lease → typed throw.
    updateRowCount.value = 0;
    probeRows.value = [{ id: "job-1" }];

    await expect(updateVersionFiles("ver-1", FILES, { invalidateVerification: true })).rejects.toBeInstanceOf(
      VersionLeaseHeldError,
    );

    // The WHERE binds the write to "no active lease" — atomically, in the same
    // statement — so the files_json UPDATE can never match while a lease is held.
    const sql = renderWhere();
    expect(sql).toContain("not exists");
    expect(sql).toContain("engine_version_jobs");
    expect(sql).toContain("lease_expires_at");
    // The block path carries no run_id predicate (that is the holder exception).
    expect(sql).not.toContain("run_id");
  });

  it("(a') carries version_busy on the thrown error for the 409 translation", async () => {
    updateRowCount.value = 0;
    probeRows.value = [{ id: "job-1" }];
    const err = await updateVersionFiles("ver-1", FILES).catch((e) => e);
    expect(err).toBeInstanceOf(VersionLeaseHeldError);
    expect((err as VersionLeaseHeldError).code).toBe("version_busy");
    expect((err as VersionLeaseHeldError).versionId).toBe("ver-1");
  });

  it("returns false (NOT a lease throw) when the row is simply missing — so callers 404, not 409", async () => {
    updateRowCount.value = 0;
    probeRows.value = []; // no lease held → the 0-row is a missing row
    const ok = await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    expect(ok).toBe(false);
  });

  it("(c) after the lease releases / expires the write succeeds again and invalidateVerification resets the verdict", async () => {
    // No active lease → the NOT EXISTS predicate matches → the UPDATE lands.
    updateRowCount.value = 1;
    const ok = await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    expect(ok).toBe(true);

    const set = updateSet.value as Record<string, unknown>;
    expect(set.releaseState).toBe("draft");
    expect(set.verificationState).toBe("pending");
    expect(set.verificationSummary).toBeNull();
    expect(set.promotedAt).toBeNull();
    expect(set.previewUrl).toBeNull();
  });

  it("preservePreviewUrl keeps the cached previewUrl (does NOT null it) — Bugbot HIGH lockfile-persist", async () => {
    // The stale-lockfile reconcile writes files_json without changing what the
    // VM serves, so the cached tier-2 URL must survive: no `previewUrl` key in
    // the SET at all (leaves the column untouched) rather than `previewUrl:null`.
    updateRowCount.value = 1;
    const ok = await updateVersionFiles("ver-1", FILES, { preservePreviewUrl: true });
    expect(ok).toBe(true);

    const set = updateSet.value as Record<string, unknown>;
    expect("previewUrl" in set).toBe(false);
    // Still writes the files + clears repair fields as before.
    expect(set.filesJson).toBe(FILES);
    expect(set.repairedFilesJson).toBeNull();
    expect(set.repairAvailableAt).toBeNull();
  });

  it("(d) lets the LEASE HOLDER's own write through (matching runId) — WHERE guards on EXISTS run_id", async () => {
    updateRowCount.value = 1;
    const ok = await updateVersionFiles("ver-1", FILES, { holderRunId: "run-1" });
    expect(ok).toBe(true);

    const sql = renderWhere();
    expect(sql).toContain("exists");
    expect(sql).not.toContain("not exists");
    expect(sql).toContain("run_id");
    expect(sql).toContain("engine_version_jobs");
  });

  it("best-effort heal path (lockTimeoutMs) fail-CLOSES under a foreign lease: no-op returns false, never throws", async () => {
    // The NOT EXISTS guard is also applied on the heal path, so a heal-persist
    // can't clobber a lease-protected snapshot; it just skips (returns false)
    // and the next uncontended read re-persists the idempotent heal.
    updateRowCount.value = 0;
    probeRows.value = [{ id: "job-1" }];
    const ok = await updateVersionFiles("ver-1", FILES, { lockTimeoutMs: 2000 });
    expect(ok).toBe(false);
    const sql = renderWhere();
    expect(sql).toContain("not exists");
    expect(sql).toContain("engine_version_jobs");
  });

  it("keeps the lease guard when the catalog probe throws (unavailable is not missing)", async () => {
    regclassThrows.value = true;
    updateRowCount.value = 1;
    const ok = await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    expect(ok).toBe(true);
    const sql = renderWhere();
    expect(sql).toContain("not exists");
    expect(sql).toContain("engine_version_jobs");
  });

  it("degrades to the legacy unconditional write before the lease table exists (pre-migration)", async () => {
    regclassOid.value = null; // leaseTableExists() → "missing"
    updateRowCount.value = 1;
    const ok = await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    expect(ok).toBe(true);
    const sql = renderWhere();
    // No reference to the (missing) lease table — Postgres would fail to plan it.
    expect(sql).not.toContain("engine_version_jobs");
  });
});

// Compare-and-swap: en läs-ändra-skriv-anropare (stale-lockfile-reconcilen)
// skriver hela filarrayen tillbaka. Utan bindning till exakt den bas den läste
// skulle en reparation eller användarredigering som landar i fönstret skrivas
// över i sin helhet — och anroparen skulle ändå tro att skrivningen lyckades.
describe("updateVersionFiles — compare-and-swap på basen (expectedFilesJson)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    updateSet.value = undefined;
    updateWhere.value = undefined;
    updateRowCount.value = 1;
    regclassOid.value = "12345";
    regclassThrows.value = false;
    probeRows.value = [];
  });

  it("binder UPDATE:ns WHERE till basen — atomiskt, i samma sats", async () => {
    await updateVersionFiles("ver_1", FILES, { expectedFilesJson: FILES });

    const where = renderWhere();
    expect(where).toContain("files_json");
    expect(where).toContain("=");
    // Lease-grinden ska finnas kvar bredvid CAS:en, inte ersättas av den.
    expect(where).toContain("engine_version_jobs");
  });

  it("binder också verdikten den räknades mot, så en ny verify-verdikt inte nollställs", async () => {
    await updateVersionFiles("ver_1", FILES, {
      expectedFilesJson: FILES,
      expectedVerificationState: "pending",
      expectedReleaseState: "draft",
      invalidateVerification: true,
    });

    const q = new PgDialect().sqlToQuery(updateWhere.value as never);
    const where = q.sql.toLowerCase();
    expect(where).toContain("verification_state");
    expect(where).toContain("release_state");
    expect(where).toContain("files_json");
    expect(where).toContain("engine_version_jobs");
    expect(q.params).toEqual(expect.arrayContaining(["pending", "draft"]));
  });

  // normalize-text / validate-css på en bedömd version: rättningen skrivs utan
  // invalidateVerification och bunden till verdikten, så verdikten står kvar
  // (CASE:n nollställer bara repair_available, som WHERE redan utesluter).
  it("skriver på en bedömd version utan att röra verdikten, bunden till den", async () => {
    await updateVersionFiles("ver_1", FILES, {
      expectedFilesJson: FILES,
      expectedVerificationState: "passed",
      expectedReleaseState: "promoted",
    });

    const q = new PgDialect().sqlToQuery(updateWhere.value as never);
    expect(q.sql.toLowerCase()).toContain("verification_state");
    expect(q.sql.toLowerCase()).toContain("release_state");
    expect(q.params).toEqual(expect.arrayContaining(["passed", "promoted"]));

    const set = updateSet.value as Record<string, unknown>;
    expect(set.filesJson).toBe(FILES);
    for (const column of ["verificationState", "releaseState", "verificationSummary", "promotedAt"]) {
      const value = new PgDialect().sqlToQuery(set[column] as never).sql.toLowerCase();
      expect(value).toContain("when");
      expect(value).toContain("'repair_available'");
      expect(value).toContain("else");
    }
  });

  it("lämnar WHERE orört när ingen bas anges (bakåtkompatibelt)", async () => {
    await updateVersionFiles("ver_1", FILES);

    const where = renderWhere();
    expect(where).toContain("engine_version_jobs");
    expect(where).not.toContain("files_json");
  });

  it("returnerar false när basen hunnit ändras (0 rader, ingen tyst överskrivning)", async () => {
    updateRowCount.value = 0;
    probeRows.value = [];

    const wrote = await updateVersionFiles("ver_1", FILES, {
      expectedFilesJson: FILES,
      lockTimeoutMs: 2_000,
    });

    expect(wrote).toBe(false);
  });
});

// F07 (R1): the customer's own save closes an open build order in the same
// transaction, after the version row is locked and written (version → marker).
describe("updateVersionFiles — the customer's own save closes an open order (F07 R1)", () => {
  const rendered = () =>
    txStatements.value.map((statement) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      typeof statement === "string" ? statement : new PgDialect().sqlToQuery(statement as any).sql.toLowerCase(),
    );
  beforeEach(() => {
    vi.clearAllMocks();
    updateRowCount.value = 1;
    regclassOid.value = "12345";
    regclassThrows.value = false;
    probeRows.value = [];
    txStatements.value = [];
    lockedState.value = "passed";
    lockedFiles.value = '[{"path":"app/page.tsx","content":"before"}]';
  });

  it("marks the open order edited after the version write, in the same transaction", async () => {
    await expect(updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true })).resolves.toBe(true);
    const statements = rendered();
    const lock = statements.findIndex((s) =>
      s.includes("select verification_state, files_json from engine_versions") && s.includes("for update"));
    const write = statements.indexOf("files_update");
    const edited = statements.findIndex((s) => s.includes("update generation_billings") && s.includes("'edited'"));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(write).toBeGreaterThan(lock);
    expect(edited).toBeGreaterThan(write);
    expect(statements[edited]).toContain("->> 'qualitygateorder' = 'open'");
  });

  it("keeps the order open when the row had failed before the save: that order failed before the change", async () => {
    lockedState.value = "failed";
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    expect(rendered().some((s) => s.includes("generation_billings"))).toBe(false);
  });

  it("closes nothing when the save matched no row, nor for a write that is not the customer's", async () => {
    updateRowCount.value = 0;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    updateRowCount.value = 1;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    const statements = rendered();
    expect(statements.some((s) => s.includes("generation_billings"))).toBe(false);
    expect(statements.some((s) => s.includes("select 1 from engine_versions"))).toBe(true);
  });

  // N3 on #2230: only a save that changes the code closes the order.
  it.each([
    ["the same text", FILES],
    ["the same files in another serialization", '[ {"content":"A", "path":"app/page.tsx", "language":"tsx"} ]'],
    ["the same files with a file locked", '[{"path":"app/page.tsx","content":"A","locked":true}]'],
  ])("keeps the order open when the save writes %s", async (_label, before) => {
    lockedFiles.value = before;
    await expect(updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true })).resolves.toBe(true);
    expect(rendered().some((s) => s.includes("generation_billings"))).toBe(false);
  });

  it.each([
    ["changed content", '[{"path":"app/page.tsx","content":"B"}]'],
    ["a file removed", '[{"path":"app/page.tsx","content":"A"},{"path":"app/about.tsx","content":"x"}]'],
    ["a file renamed", '[{"path":"app/home.tsx","content":"A"}]'],
    ["an unreadable snapshot", "not json"],
    ["a legacy object snapshot", '{"app/page.tsx":"A"}'],
    ["no snapshot read", null],
  ])("closes the order when the save follows %s", async (_label, before) => {
    lockedFiles.value = before;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    expect(rendered().some((s) => s.includes("update generation_billings") && s.includes("'edited'"))).toBe(true);
  });

  it("closes the order when the save adds a file and keeps every old one", async () => {
    lockedFiles.value = FILES;
    const added = '[{"path":"app/page.tsx","content":"A"},{"path":"app/about.tsx","content":"x"}]';
    await updateVersionFiles("ver-1", added, { invalidateVerification: true, customerEdit: true });
    expect(rendered().some((s) => s.includes("update generation_billings") && s.includes("'edited'"))).toBe(true);
  });

  // SM-201 (the second correction round on #2244): every save that changes
  // `files_json` leaves the server's record of the customer's edit, in the same
  // transaction after the write, failed row or not. No system autofix is
  // verified on that version afterwards.
  const recordsEdit = () => rendered().findIndex((s) => s.includes("insert into engine_version_error_logs"));

  it.each(["passed", "failed"])("records the customer's edit after the write (row %s)", async (state) => {
    lockedState.value = state;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    const statements = rendered();
    expect(recordsEdit()).toBeGreaterThan(statements.indexOf("files_update"));
    expect(statements[recordsEdit()]).toContain("on conflict (id) do nothing");
    expect(statements[recordsEdit()]).toContain("from engine_versions");
  });

  // The rest (a) on #2244: `files_revision` is the md5 of all of `files_json`,
  // so a save that only reserializes, adds a language or drops a flag moves
  // the revision too, and leaves the record while the order stays open.
  it.each([
    ["another serialization", '[ {"content":"A", "path":"app/page.tsx", "language":"tsx"} ]', FILES],
    ["a locked flag dropped (PUT)", '[{"path":"app/page.tsx","content":"A","locked":true}]', FILES],
    ["a language filled in (PUT, PATCH)", FILES, '[{"path":"app/page.tsx","content":"A","language":"tsx"}]'],
  ])("records the customer's edit when the same code is saved with %s", async (_label, before, after) => {
    lockedFiles.value = before;
    await updateVersionFiles("ver-1", after, { invalidateVerification: true, customerEdit: true });
    expect(recordsEdit()).toBeGreaterThan(rendered().indexOf("files_update"));
    expect(rendered().some((s) => s.includes("generation_billings"))).toBe(false);
  });

  it("records nothing for a save that leaves files_json as it was, matched no row, or is not the customer's", async () => {
    lockedFiles.value = FILES;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    lockedFiles.value = '[{"path":"app/page.tsx","content":"before"}]';
    updateRowCount.value = 0;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true, customerEdit: true });
    updateRowCount.value = 1;
    await updateVersionFiles("ver-1", FILES, { invalidateVerification: true });
    expect(recordsEdit()).toBe(-1);
  });
});
