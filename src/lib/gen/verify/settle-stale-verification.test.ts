import { beforeEach, describe, expect, it, vi } from "vitest";

import { STALE_VERIFICATION_TIMEOUT_MS } from "@/lib/gen/defaults";

const failVersionVerificationIfUnleased = vi.fn();
const leaseTableExists = vi.fn();
const getRunningVersionLease = vi.fn();
const settleFailedOrder = vi.fn();

// Mock the DB module so importing the settle helper does not require a live
// connection (`@/lib/db/chat-repository-pg` throws at import time otherwise).
vi.mock("@/lib/db/chat-repository-pg", () => ({
  failVersionVerificationIfUnleased: (...args: unknown[]) =>
    failVersionVerificationIfUnleased(...args),
  leaseTableExists: (...args: unknown[]) => leaseTableExists(...args),
  getRunningVersionLease: (...args: unknown[]) => getRunningVersionLease(...args),
}));

// F07: the watchdog's fail stops an open order as our fault.
vi.mock("@/lib/db/services/generation-billing", () => ({
  settleFailedOrder: (...args: unknown[]) => settleFailedOrder(...args),
}));

import { GATE_TOOLING_STOP_CAUSE } from "./gate-code-refusal";
import { REPAIR_ABORTED_SUMMARY } from "./repair-abort-copy";
import { settleStaleVerificationIfNeeded } from "./settle-stale-verification";

type TestVersion = Parameters<typeof settleStaleVerificationIfNeeded>[0];

const EXPECTED_VERIFYING_NULL_REV = {
  verificationState: "verifying" as const,
  filesRevision: null,
};

function makeVersion(overrides: Record<string, unknown> = {}): TestVersion {
  return {
    id: "v1",
    chat_id: "chat_1",
    verification_state: "verifying",
    created_at: new Date(Date.now() - STALE_VERIFICATION_TIMEOUT_MS - 10_000).toISOString(),
    ...overrides,
  } as unknown as TestVersion;
}

function appliedFail(overrides: Record<string, unknown> = {}) {
  return {
    applied: true as const,
    version: makeVersion({ verification_state: "failed", ...overrides }),
  };
}

beforeEach(() => {
  failVersionVerificationIfUnleased.mockReset();
  leaseTableExists.mockReset();
  getRunningVersionLease.mockReset();
  getRunningVersionLease.mockResolvedValue(null);
  settleFailedOrder.mockReset().mockResolvedValue(undefined);
});

describe("settleStaleVerificationIfNeeded", () => {
  it("no-ops for a fresh (non-stale) version", async () => {
    const v = makeVersion({ created_at: new Date().toISOString() });
    const res = await settleStaleVerificationIfNeeded(v);
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("NEVER fails a stale pending design preview (Codex/Vercel #337 P1)", async () => {
    const v = makeVersion({ verification_state: "pending", lifecycle_stage: "design" });
    const res = await settleStaleVerificationIfNeeded(v);
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("NEVER fails a stale pending row with no lifecycle_stage (legacy → treated as design)", async () => {
    const v = makeVersion({ verification_state: "pending", lifecycle_stage: null });
    const res = await settleStaleVerificationIfNeeded(v);
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("DOES fail a stale pending integrations row (server-verify was expected)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "pending", lifecycle_stage: "integrations" }),
    );
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  // T1b on #2290 (the coordinator's rule, replacing round 3's summary marker):
  // the watchdog's fail of a pending integrations row that is the chat's
  // latest version counts for the build start (`gate_tooling`), whatever the
  // summary says and whether or not the gate started. A superseded version,
  // and every other stale state, give no cause and are not counted.
  describe("T1b on #2290: the cause of a stale pending integrations row", () => {
    const watchdogStop = (cause?: string) => ({ chatId: "chat_1", versionId: "v1", verdict: "our_fault",
      source: "stale_verification_watchdog", ...(cause && { cause }) });
    const pendingIntegrations = (verification_summary: string | null) =>
      makeVersion({ verification_state: "pending", lifecycle_stage: "integrations", verification_summary });

    it.each([
      // (a) The repair route let the charged `pending` row through, ran the
      // gate again, and its lost lane reset the row with the default summary.
      ["(a) a summary the repair route overwrote with the default reset",
        "Automatic verification could not run (verify lane unavailable). Retry shortly."],
      // (b) The customer's code stopped the chain before the gate (the preview
      // never got ready): the row still has the summary it was created with.
      ["(b) a chain stopped before the gate, with the summary it was created with", null],
    ])("gives the gate's cause to %s", async (_label, summary) => {
      failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
      await settleStaleVerificationIfNeeded(pendingIntegrations(summary), { resolveIsHeadVersion: () => true });
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(watchdogStop(GATE_TOOLING_STOP_CAUSE));
      expect(GATE_TOOLING_STOP_CAUSE).toBe("gate_tooling");
    });

    it.each([
      ["no head resolver", undefined],
      ["a head read that throws", () => { throw new Error("db blink"); }],
    ])("reads %s as head, like the green branch", async (_label, resolveIsHeadVersion) => {
      failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
      await settleStaleVerificationIfNeeded(pendingIntegrations(null), { resolveIsHeadVersion });
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(watchdogStop(GATE_TOOLING_STOP_CAUSE));
    });

    it("gives no cause to a superseded pending row", async () => {
      failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
      await settleStaleVerificationIfNeeded(pendingIntegrations(null), { resolveIsHeadVersion: () => false });
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(watchdogStop());
    });

    it("gives no cause to a stuck verifying row", async () => {
      failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
      await settleStaleVerificationIfNeeded(makeVersion({ lifecycle_stage: "integrations" }),
        { resolveIsHeadVersion: () => true });
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(watchdogStop());
    });

    it("gives no cause to a dead repairing row", async () => {
      leaseTableExists.mockResolvedValue("exists");
      failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
      await settleStaleVerificationIfNeeded(makeVersion({ verification_state: "repairing",
        lifecycle_stage: "integrations" }), { resolveIsHeadVersion: () => true });
      expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(watchdogStop());
    });
  });

  it("DOES fail a stale verifying design row (verify actually started)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "verifying", lifecycle_stage: "design" }),
    );
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("fails a stale verifying version (lease-safe) and returns the updated row", async () => {
    const updated = makeVersion({ verification_state: "failed" });
    failVersionVerificationIfUnleased.mockResolvedValue({ applied: true, version: updated });
    const res = await settleStaleVerificationIfNeeded(makeVersion());
    expect(res.failed).toBe(true);
    expect(res.version).toBe(updated);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
    // F07: the verification never finished, so the order failed by our fault.
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId: "chat_1", versionId: "v1",
      verdict: "our_fault", source: "stale_verification_watchdog" });
  });

  it("keeps the version unchanged when the lease guard no-ops the fail", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(null);
    const v = makeVersion();
    const res = await settleStaleVerificationIfNeeded(v);
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });

  it("skips a stale 'repairing' row when the lease table is absent (legacy fallback)", async () => {
    leaseTableExists.mockResolvedValue("missing");
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "repairing" }),
    );
    expect(res.failed).toBe(false);
    expect(leaseTableExists).toHaveBeenCalledOnce();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("no-ops a stale 'repairing' row when the lease probe is unavailable", async () => {
    leaseTableExists.mockResolvedValue("unavailable");
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "repairing" }),
    );
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("fails a stale 'repairing' row once the lease table exists", async () => {
    leaseTableExists.mockResolvedValue("exists");
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "repairing" }),
    );
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("prefers the resolved concrete failure summary over the generic copy", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveFailureSummary: () => "Typecheck misslyckades: X",
    });
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
      "v1",
      "Typecheck misslyckades: X",
      EXPECTED_VERIFYING_NULL_REV,
    );
  });

  it("falls back to the generic summary when no concrete one is resolved", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveFailureSummary: () => null,
    });
    const [, summary] = failVersionVerificationIfUnleased.mock.calls[0];
    expect(String(summary)).toContain("tog för lång tid");
  });

  it("still settles (generic summary) when resolveFailureSummary throws (Bugbot #337)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveFailureSummary: async () => {
        throw new Error("transient log-read failure");
      },
    });
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
    const [, summary] = failVersionVerificationIfUnleased.mock.calls[0];
    expect(String(summary)).toContain("tog för lång tid");
  });

  // BB#299 / M#vlane2: a stale row whose latest gate verdict already passed must
  // NOT be terminal-failed — a transient promote-UPDATE timeout (prod incident
  // 2026-07-13) merely left it spinning at `verifying`. Reconcile by no-op.
  it("reconciles (no-op) a stale verifying row whose latest gate verdict is green (BB#299)", async () => {
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => true,
    });
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("reconciles (no-op) a stale row stuck via promoteGuardUnavailable when the gate is green (async resolver)", async () => {
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "verifying" }),
      { resolveLatestGateGreen: async () => true },
    );
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  // Codex P1 (#518): a proven-green stale row must reach a TERMINAL state, not
  // linger in `verifying` forever. When a guarded promote is threaded and takes,
  // the watchdog returns the promoted row.
  it("promotes a stale green row to terminal via the guarded promote callback (Codex P1 #518)", async () => {
    const promotedRow = makeVersion({
      verification_state: "passed",
      release_state: "promoted",
    });
    const promoteReconciledVersion = vi.fn().mockResolvedValue(promotedRow);
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.failed).toBe(false);
    expect(res.version).toBe(promotedRow);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("no-ops (never fails) a green row when the guarded promote is declined/transient (returns null)", async () => {
    const v = makeVersion();
    const promoteReconciledVersion = vi.fn().mockResolvedValue(null);
    const res = await settleStaleVerificationIfNeeded(v, {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("terminal-fails a green row when the guarded promote is EXPLICITLY denied (Codex P1b round 2)", async () => {
    // "guard_denied" means the promote-guard's telemetry is a fresher truth than
    // the stale gate log — the row is actually blocked, so settle it terminally
    // instead of protecting it forever.
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const promoteReconciledVersion = vi.fn().mockResolvedValue("guard_denied");
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("keeps a durable integration migration hold pending instead of failing or retrying", async () => {
    const v = makeVersion({
      release_state: "draft",
      verification_state: "pending",
      lifecycle_stage: "integrations",
      verification_summary:
        "integration_migration_required:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      files_revision: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
    const promoteReconciledVersion = vi
      .fn()
      .mockResolvedValue("integration_migration_required");
    const res = await settleStaleVerificationIfNeeded(v, {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(res).toEqual({ version: v, failed: false });
    expect(promoteReconciledVersion).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("no-ops (never fails) a green row when the guarded promote throws", async () => {
    const v = makeVersion();
    const promoteReconciledVersion = vi.fn().mockRejectedValue(new Error("db timeout"));
    const res = await settleStaleVerificationIfNeeded(v, {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("does NOT reconcile a stale 'verifying' row that is NOT head — terminal-fails, promote never attempted (bugbot medium #518)", async () => {
    // A green but non-head (superseded) stale row must not sit in limbo: the
    // whole green branch is gated on head, so it falls through to terminal-fail.
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const resolveLatestGateGreen = vi.fn().mockReturnValue(true);
    const promoteReconciledVersion = vi.fn();
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveIsHeadVersion: () => false,
      resolveLatestGateGreen,
      promoteReconciledVersion,
    });
    expect(res.failed).toBe(true);
    // Head gate short-circuits before the green checks.
    expect(resolveLatestGateGreen).not.toHaveBeenCalled();
    expect(promoteReconciledVersion).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("reconciles a stale 'verifying' green row when it IS head (resolver returns true)", async () => {
    const promotedRow = makeVersion({
      verification_state: "passed",
      release_state: "promoted",
    });
    const promoteReconciledVersion = vi.fn().mockResolvedValue(promotedRow);
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveIsHeadVersion: () => true,
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.failed).toBe(false);
    expect(res.version).toBe(promotedRow);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("treats a missing resolveIsHeadVersion as head (backwards-compatible)", async () => {
    const promotedRow = makeVersion({
      verification_state: "passed",
      release_state: "promoted",
    });
    const promoteReconciledVersion = vi.fn().mockResolvedValue(promotedRow);
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => true,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).toHaveBeenCalledOnce();
    expect(res.version).toBe(promotedRow);
  });

  it("does NOT reconcile a stale 'repairing' row even with a green (pre-repair) gate log — terminal-fails as before (bugbot high #518)", async () => {
    // A `repairing` row's latest preflight:quality-gate log can predate
    // markVersionRepairing; the green reconciliation must be scoped to `verifying`
    // so a pre-repair verdict can't promote a mid/abandoned-repair row.
    leaseTableExists.mockResolvedValue("exists");
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const resolveLatestGateGreen = vi.fn().mockReturnValue(true);
    const promoteReconciledVersion = vi.fn();
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "repairing" }),
      { resolveLatestGateGreen, promoteReconciledVersion },
    );
    expect(res.failed).toBe(true);
    // The green branch is skipped entirely for a non-`verifying` row.
    expect(resolveLatestGateGreen).not.toHaveBeenCalled();
    expect(promoteReconciledVersion).not.toHaveBeenCalled();
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("does NOT attempt promotion when the gate is not green (no callback invocation, fails as today)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const promoteReconciledVersion = vi.fn();
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => false,
      promoteReconciledVersion,
    });
    expect(promoteReconciledVersion).not.toHaveBeenCalled();
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("still fails a stale verifying row when the latest gate verdict is NOT green (no passing gate log)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: () => false,
    });
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("still fails when the green reconciliation resolver throws (best-effort, falls through)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    const res = await settleStaleVerificationIfNeeded(makeVersion(), {
      resolveLatestGateGreen: async () => {
        throw new Error("transient log-read failure");
      },
    });
    expect(res.failed).toBe(true);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
  });

  it("passes the snapshot verification_state + files_revision as CAS expected (L5)", async () => {
    // Use `repairing` (not `verifying`) so the CAS is proven caller-supplied,
    // not hardcoded. The lease table must exist or the watchdog skips repair.
    // Truthy on master (boolean probe) and `"exists"` after L4 (#1264).
    leaseTableExists.mockResolvedValue("exists");
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "repairing", files_revision: "rev-abc" }),
    );
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith("v1", expect.any(String), {
      verificationState: "repairing",
      filesRevision: "rev-abc",
    });
  });

  it("passes filesRevision: null (not omitted) when the snapshot revision is NULL (L5)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    await settleStaleVerificationIfNeeded(makeVersion({ files_revision: null }));
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
      "v1",
      expect.any(String),
      EXPECTED_VERIFYING_NULL_REV,
    );
  });

  it("does not report failed when a concurrent promote CAS-misses (L5 a)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue({
      applied: false,
      reason: "cas_miss",
    });
    const v = makeVersion({ verification_state: "verifying", files_revision: "rev-a" });
    const res = await settleStaleVerificationIfNeeded(v, {
      resolveFailureSummary: async () => "stale after promote",
    });
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith("v1", "stale after promote", {
      verificationState: "verifying",
      filesRevision: "rev-a",
    });
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
  });

  it("does not report failed when revision B lands during await (L5 b)", async () => {
    failVersionVerificationIfUnleased.mockResolvedValue({
      applied: false,
      reason: "cas_miss",
    });
    const v = makeVersion({ verification_state: "verifying", files_revision: "rev-a" });
    const res = await settleStaleVerificationIfNeeded(v);
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith("v1", expect.any(String), {
      verificationState: "verifying",
      filesRevision: "rev-a",
    });
    expect(res.failed).toBe(false);
    expect(res.version).toBe(v);
  });

  it("fails a stale row when the unleased write applies (L5 d — no race)", async () => {
    const failed = makeVersion({ verification_state: "failed" });
    failVersionVerificationIfUnleased.mockResolvedValue({ applied: true, version: failed });
    const res = await settleStaleVerificationIfNeeded(
      makeVersion({ verification_state: "verifying", files_revision: "rev-a" }),
    );
    expect(res.failed).toBe(true);
    expect(res.version).toBe(failed);
  });

  it("fails repairing-without-candidate when the isolate died and left no fresh lease (C1)", async () => {
    leaseTableExists.mockResolvedValue("exists");
    getRunningVersionLease.mockResolvedValue(null);
    const failed = makeVersion({
      verification_state: "failed",
      verification_summary: REPAIR_ABORTED_SUMMARY,
    });
    failVersionVerificationIfUnleased.mockResolvedValue({ applied: true, version: failed });
    // Version can still be "young" on created_at — deploy-repair started later.
    const hung = makeVersion({
      verification_state: "repairing",
      created_at: new Date().toISOString(),
      verification_summary: "Server-side repair in progress.",
    });
    const res = await settleStaleVerificationIfNeeded(hung);
    expect(res.failed).toBe(true);
    expect(res.version.verification_state).toBe("failed");
    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
      "v1",
      REPAIR_ABORTED_SUMMARY,
      expect.objectContaining({ verificationState: "repairing" }),
    );
  });

  it("fails a repairing row whose running lease is a post-504 zombie (C1)", async () => {
    leaseTableExists.mockResolvedValue("exists");
    getRunningVersionLease.mockResolvedValue({
      runId: "dead-isolate",
      status: "running",
      createdAt: new Date("2026-09-18T15:10:24.000Z"),
      updatedAt: new Date("2026-09-18T15:11:16.000Z"),
      leaseExpiresAt: new Date("2026-09-18T15:26:16.000Z"),
    });
    failVersionVerificationIfUnleased.mockResolvedValue(appliedFail());
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-18T15:26:15.000Z"));
    try {
      const res = await settleStaleVerificationIfNeeded(
        makeVersion({
          verification_state: "repairing",
          created_at: "2026-09-18T15:06:00.000Z",
          verification_summary: "Server-side repair in progress.",
        }),
      );
      expect(res.failed).toBe(true);
      expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
        "v1",
        REPAIR_ABORTED_SUMMARY,
        expect.objectContaining({ verificationState: "repairing" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not fail a repairing row that still holds a fresh lease", async () => {
    leaseTableExists.mockResolvedValue("exists");
    getRunningVersionLease.mockResolvedValue({
      runId: "live",
      status: "running",
      createdAt: new Date(),
      updatedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const hung = makeVersion({
      verification_state: "repairing",
      created_at: new Date(Date.now() - STALE_VERIFICATION_TIMEOUT_MS - 10_000).toISOString(),
    });
    const res = await settleStaleVerificationIfNeeded(hung);
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });

  it("does not fail a repairing row whose lease is past isolate age but still heartbeats", async () => {
    leaseTableExists.mockResolvedValue("exists");
    getRunningVersionLease.mockResolvedValue({
      runId: "long-lived",
      status: "running",
      createdAt: new Date(Date.now() - STALE_VERIFICATION_TIMEOUT_MS - 60_000),
      updatedAt: new Date(),
      leaseExpiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const hung = makeVersion({
      verification_state: "repairing",
      created_at: new Date(Date.now() - STALE_VERIFICATION_TIMEOUT_MS - 10_000).toISOString(),
    });
    const res = await settleStaleVerificationIfNeeded(hung);
    expect(res.failed).toBe(false);
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
  });
});
