import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { SERVER_REPAIR_MAX_PASSES } from "@/lib/gen/defaults";
import { db } from "@/lib/db/client";

const state = vi.hoisted(() => ({
  logs: [] as Array<{ id: string; category: string; meta: Record<string, unknown>; version_id: string }>,
  version: { id: "v1", chatId: "c1", filesRevision: "rev1", createdAt: new Date(Date.now() - 600_000),
    editKind: null as string | null, lifecycleStage: "design", releaseState: "draft", verificationState: "pending" },
  lease: { runId: "run1", status: "running", expiresAt: Date.now() + 60_000 },
  locks: [] as string[],
  predicates: [] as unknown[],
  failInsert: false,
  emptyInsert: false,
  writes: 0,
  inTransaction: false,
  tail: Promise.resolve(),
  billing: null as Record<string, unknown> | null,
  failBillingWrite: false,
}));
const chatHasImportedRepoVersion = vi.hoisted(() => vi.fn());
// Mock the canonical query owner, not the facade: concurrent dynamic facade
// imports must resolve the same controlled query without loading a real DB read.
vi.mock("@/lib/db/chat-repository/versions", () => ({ chatHasImportedRepoVersion }));
vi.mock("./version-errors", () => ({ SERVER_REPAIR_BUDGET_LOG_CATEGORY: "server-repair:budget" }));
vi.mock("@/lib/gen/verify/server-verify", () => ({ isServerVerifyEligible: () => true }));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "owner", email: "owner@example.test" }] }) }) }),
    execute: async (query: SQL) => {
      const statement = new PgDialect().sqlToQuery(query).sql;
      if (/FROM generation_billings gb/.test(statement)) {
        const marker = state.billing;
        return { rows: marker && ["pending", "campaign_verification_pending"].includes(String(marker.status))
          ? [{ versionId: marker.version_id, chatId: marker.chat_id, userId: marker.user_id, claimKeys: [] }] : [] };
      }
      if (/UPDATE generation_billings/.test(statement) && state.billing) state.billing.status = "pending";
      return { rows: [] };
    },
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
    // A serial row-lock model; compile and assert the real SQL separately.
    const prior = state.tail;
    let release!: () => void;
    state.tail = new Promise<void>((resolve) => { release = resolve; });
    await prior;
    state.inTransaction = true;
    const snapshot = [...state.logs];
    const billingSnapshot = structuredClone(state.billing);
    const tx = {
      execute: vi.fn(async () => []),
      select: (projection?: Record<string, unknown>) => ({ from: (table: Table) => {
        const name = getTableName(table);
        const builder = () => ({
          innerJoin: builder,
          where: (condition: SQL) => {
            state.predicates.push(condition);
            const params = new PgDialect().sqlToQuery(condition).params;
            const rows = () => {
              if (name === "generation_billings") return state.billing?.version_id === params[0] ? [state.billing] : [];
              if (name === "llm_usage") return [];
              if (name === "engine_versions") {
                if (params[0] !== state.version.id) return [];
                if (!projection?.revision) return [state.version];
                return [{ number: 2, revision: state.version.filesRevision, createdAt: state.version.createdAt,
                  lifecycleStage: state.version.lifecycleStage,
                  release: state.version.releaseState, verification: state.version.verificationState,
                  editKind: state.version.editKind, newer: false }];
              }
              if (name === "engine_version_jobs") {
                if (params[0] !== state.version.id || state.lease.status !== "running") return [];
                if (projection?.live) return params[1] === "running" ? [{ live: state.lease.expiresAt > Date.now() }] : [];
                return params[1] === state.lease.runId && state.lease.expiresAt > Date.now() ? [state.lease] : [];
              }
              return state.logs.filter((row) => row.version_id === params[0] &&
                (row.category === "server-repair:budget" || row.id.startsWith("server-repair-budget:")));
            };
            return Object.assign(Promise.resolve().then(rows), { for: async (lock: string) => {
              state.locks.push(`${name}:${lock}`); return rows();
            } });
          },
        });
        return builder();
      } }),
      update: (table: Table) => ({ set: (changes: Record<string, unknown>) => ({ where: async () => {
        if (getTableName(table) !== "generation_billings" || !state.billing) throw new Error("unexpected fixture write");
        if (state.failBillingWrite) throw new Error("billing outage");
        state.billing = { ...state.billing, ...changes };
      } }) }),
      insert: () => ({ values: (row: typeof state.logs[number]) => {
        const returning = async (update?: { meta: Record<string, unknown> }) => {
          if (state.failInsert) throw new Error("receipt write unavailable");
          if (state.emptyInsert) return [];
          const existing = state.logs.find(entry => entry.id === row.id);
          if (existing && !update) return [];
          if (existing) state.logs = state.logs.map(entry => entry.id === row.id ? { ...entry, meta: structuredClone(update!.meta) } : entry);
          else state.logs.push(structuredClone(row));
          state.writes++;
          return [{ id: row.id }];
        };
        return { onConflictDoNothing: () => ({ returning: () => returning() }),
          onConflictDoUpdate: (options: { set: { meta: Record<string, unknown> } }) => ({ returning: () => returning(options.set) }) };
      } }),
    };
    try { return await fn(tx); }
    catch (error) { state.logs = snapshot; state.billing = billingSnapshot; throw error; }
    finally { state.inTransaction = false; release(); }
  } },
}));

import { writeServerFinalizeBootstrap, readServerRepairBudget, recordServerRepairBudgetOutcome, reserveServerRepairBudget,
  readServerResumeControl, reserveServerResumeAttempt, settleServerResumeAttempt, recordServerResumeHold,
  completeServerPostchecks, isServerPostcheckResumeDue,
  type ServerFinalizeBootstrap, type ServerResumeControlResult } from "./server-repair-budget";
import { reconcilePendingGenerationBillings, settleGenerationBilling } from "./generation-billing";
const target = { chatId: "c1", versionId: "v1", filesRevision: "rev1", runId: "run1", scopeId: "v1:server-repair" };
const primary = { passIndex: 0, slot: "primary" as const, contentHash: "a".repeat(16), diagnosticFingerprint: "b".repeat(16), requiredFiles: ["src/a.ts"] };
const known = { source: "observed_fixer_calls" as const, finalize: [], consumed: [] };
const initialize = (finalize: ServerFinalizeBootstrap["finalize"] = [], materializeImages?: boolean) => db.transaction((tx) => writeServerFinalizeBootstrap(tx,
  state.version.chatId, { id: state.version.id, chat_id: state.version.chatId, files_revision: state.version.filesRevision, edit_kind: null }, {
    source: "trusted_new_finalize", scopeId: target.scopeId, finalize,
    buildSpec: { buildIntent: "website", generationMode: "init", changeScope: "redesign", scaffoldId: null,
      routePlanSummary: "", stylePack: "clean", qualityTarget: "standard", stage: "design",
      verificationPolicy: "standard", contextPolicy: "normal", referenceCategories: [], forbiddenPatterns: [],
      tokenBudgets: { scaffoldChars: 0, refsChars: 0, systemContextChars: 0 } },
    verifierGatesVerification: false, previewHasBuildBreakingFindings: false,
    willRunQualityGate: true, qualityGatePlanned: true,
    materializeImages,
    preflight: { preflightIssues: [], preflightFileCount: 1, finalizedPreviewFileCount: 1, previewBlockingReason: null,
      scaffoldRetry: null, routePlan: null, scaffoldSelection: null,
      previewStart: { canStartPreview: true, primaryPreviewTarget: "preview", shimBlocked: false, requiresEnvConfig: false,
        hasCriticalInstallRisk: false, hasCriticalCodeFailure: false, compatibilityPreviewAllowed: false, blockingCategories: [],
        issueCounts: { code_structure_failure: 0, dependency_install_failure: 0, env_config_missing: 0,
          shim_preview_failure: 0, non_blocking_quality_warning: 0 } } },
  }));

beforeEach(() => {
  state.logs = []; state.locks = []; state.predicates = []; state.failInsert = false; state.emptyInsert = false; state.writes = 0; state.inTransaction = false;
  state.version = { id: "v1", chatId: "c1", filesRevision: "rev1", createdAt: new Date(Date.now() - 600_000),
    editKind: null, lifecycleStage: "design", releaseState: "draft", verificationState: "pending" };
  chatHasImportedRepoVersion.mockReset().mockResolvedValue(false);
  state.lease = { runId: "run1", status: "running", expiresAt: Date.now() + 60_000 };
  state.tail = Promise.resolve();
  state.billing = null;
  state.failBillingWrite = false;
});

describe("durable non-paid resume control", () => {
  const NOW = Date.UTC(2026, 9, 12, 10);
  const DAY = 24 * 60 * 60_000;
  const advance = (ms: number) => vi.mocked(Date.now).mockReturnValue(Date.now() + ms);
  const control = () => state.logs.find(row => row.meta.kind === "resume_control")!;
  const paidJson = () => JSON.stringify(state.logs.filter(row => row.meta.kind !== "resume_control"));
  const snapshot = (result: ServerResumeControlResult) => {
    if (!result.snapshot) throw new Error(`Expected control snapshot, received ${result.status}`);
    return result.snapshot;
  };
  const openQuickReservation = () => {
    state.billing = { id: "marker", version_id: "v1", chat_id: "c1", user_id: "owner",
      status: "campaign_verification_pending", campaign_entitlement_id: "ent", campaign_phase: "quick_followup_1",
      llm_calls: 0, credits_charged: 0, provider_cost_microusd: 0, markup_basis_points: 10_000,
      usd_to_sek_ore: 1_000, sek_per_credit_ore: 100, campaign_free_applied: false,
      free_generation_applied: false, price_breakdown: null };
  };
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    state.version.createdAt = new Date(NOW - 600_000);
    state.lease.expiresAt = NOW + 8 * DAY;
  });
  afterEach(() => vi.restoreAllMocks());

  it("initial completion before minimum age persists terminal control with ZERO resume attempts and unchanged paid history", async () => {
    state.version.createdAt = new Date(NOW);
    await initialize(); const before = paidJson();
    expect((await completeServerPostchecks(target)).status).toBe("resume_settled");
    expect(control().meta).toMatchObject({ terminal: "completed", attempts: [], originalCreatedAt: NOW });
    expect(paidJson()).toBe(before);
    expect((await readServerRepairBudget(target)).status).toBe("ready");
    const writes = state.writes;
    await completeServerPostchecks(target); expect(state.writes).toBe(writes);
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW + DAY)).toBe(false);
  });

  it.each(["cannot_start", "build_breaking"])("selection excludes the SAME persisted preview policy STOP (%s), without attempts/writes", async reason => {
    await initialize();
    const policy = state.logs[0].meta.startPolicy as { preview: { canStartPreview: boolean; hasBuildBreakingFindings: boolean } };
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW)).toBe(true);
    if (reason === "cannot_start") policy.preview.canStartPreview = false;
    else policy.preview.hasBuildBreakingFindings = true;
    const writes = state.writes;
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW)).toBe(false);
    expect(state.writes).toBe(writes); expect(control()).toBeUndefined();
  });

  it("ignores a stale preview block after the files revision moves and keeps consumed repair history", async () => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    const policy = state.logs[0].meta.startPolicy as { preview: { canStartPreview: boolean } };
    policy.preview.canStartPreview = false;
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW)).toBe(false);
    state.version.filesRevision = "rev2";
    const paid = JSON.stringify(state.logs);
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW)).toBe(true);
    expect(await readServerRepairBudget({ ...target, filesRevision: "rev2" })).toMatchObject({
      status: "ready",
      snapshot: { filesRevision: "rev1", consumed: [{ passIndex: 0, slot: "primary", outcome: "unknown" }] },
    });
    expect(JSON.stringify(state.logs)).toBe(paid);
  });

  it("unknown takeovers and due/backoff/terminal hints use the existing receipt parser, never a fresh budget", async () => {
    await initialize(); await reserveServerResumeAttempt(target);
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, NOW)).toBe(false);
    advance(8_000);
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now())).toBe(true);
    (control().meta as { terminal: string }).terminal = "policy_stop";
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now())).toBe(false);
    expect(isServerPostcheckResumeDue(state.version, [], false, Date.now())).toBe(false);
  });

  it("unknown generated history and caller import/scope flags never create authority", async () => {
    const forged = { ...target, scopeId: "replacement", importedRepo: true };
    expect(await reserveServerResumeAttempt(forged)).toEqual({ status: "history_unknown" });
    expect(state.logs).toEqual([]);
    await initialize();
    expect(snapshot(await reserveServerResumeAttempt(forged)).scopeId).toBe(target.scopeId);
  });

  it("initial finalize/paid calls consume no resume capacity and pure reads write no tick receipt", async () => {
    await initialize([{ ...primary, outcome: "success" }]);
    await reserveServerRepairBudget(target, primary);
    await recordServerRepairBudgetOutcome(target, primary, "success");
    const before = paidJson(); const writes = state.writes;
    for (let n = 0; n < 3; n++) expect(await readServerResumeControl(target)).toMatchObject({ status: "resume_control", snapshot: {
      authority: "generated_postchecks_resume", attemptsUsed: 0, nextAttemptId: 1, disposition: "eligible",
    } });
    expect(state.writes).toBe(writes); expect(control()).toBeUndefined(); expect(paidJson()).toBe(before);
  });

  it("serializes duplicate reservations into one monotonically identified logical attempt", async () => {
    await initialize();
    const [a, b] = await Promise.all([reserveServerResumeAttempt(target), reserveServerResumeAttempt(target)]);
    expect(a).toMatchObject({ status: "resume_reserved", attemptId: 1 });
    expect(b).toMatchObject({ status: "resume_reserved", attemptId: 1 });
    expect(snapshot(a).attemptsUsed).toBe(1); expect(snapshot(b).attempts).toHaveLength(1);
    expect(state.logs).toHaveLength(2);
    expect(chatHasImportedRepoVersion).toHaveBeenCalledTimes(2);
    expect(state.locks.slice(0, 2)).toEqual(["engine_versions:update", "engine_version_jobs:update"]);
  });

  it.each(["chat", "version", "revision", "run", "expired", "released"])("rejects stale resume %s before writes", async stale => {
    await initialize(); const before = JSON.stringify(state.logs);
    const next = { ...target };
    if (stale === "chat") next.chatId = "other";
    if (stale === "version") next.versionId = "other";
    if (stale === "revision") next.filesRevision = "old";
    if (stale === "run") next.runId = "old";
    if (stale === "expired") state.lease.expiresAt = NOW;
    if (stale === "released") state.lease.status = "released";
    expect(await reserveServerResumeAttempt(next)).toEqual({ status: ["chat", "version", "revision"].includes(stale) ? "stale_target" : "lease_unavailable" });
    expect(JSON.stringify(state.logs)).toBe(before);
  });

  it.each(["starting", "runtime_hold", "claim_busy", "superseded"] as const)("confirmed %s refunds only logical capacity; duplicate settlement preserves identity/history", async reason => {
    await initialize(); await reserveServerRepairBudget(target, primary);
    const before = paidJson();
    await reserveServerResumeAttempt(target);
    expect(await settleServerResumeAttempt(target, 1, reason)).toMatchObject({ status: "resume_settled", snapshot: {
      attemptsUsed: 0, nextAttemptId: 2, boundedHolds: ["runtime_hold", "claim_busy"].includes(reason) ? 1 : 0,
    } });
    const saved = JSON.stringify(control()); const writes = state.writes;
    expect((await settleServerResumeAttempt(target, 1, reason)).status).toBe("resume_settled");
    expect(JSON.stringify(control())).toBe(saved); expect(state.writes).toBe(writes); expect(paidJson()).toBe(before);
    expect((await reserveServerRepairBudget(target, { ...primary, passIndex: 1 })).status).toBe("outcome_unknown");
    advance(8_000);
    expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "resume_reserved", attemptId: 2, snapshot: { attemptsUsed: 1 } });
    expect(snapshot(await readServerResumeControl(target)).attempts[0]).toMatchObject({ attemptId: 1, outcome: reason, runId: "run1", filesRevision: "rev1" });
  });

  it("unknown crash/takeover consumes all three logical attempts without a time or paid-budget reset", async () => {
    await initialize(); const original = state.version.createdAt.getTime(); const before = paidJson();
    for (let id = 1; id <= 3; id++) {
      expect(await reserveServerResumeAttempt({ ...target, runId: state.lease.runId, filesRevision: state.version.filesRevision })).toMatchObject({ status: "resume_reserved", attemptId: id });
      state.lease.runId = `takeover${id}`; state.version.filesRevision = `rev${id + 1}`; advance(8_000);
    }
    const next = { ...target, runId: state.lease.runId, filesRevision: state.version.filesRevision };
    expect(await reserveServerResumeAttempt(next)).toMatchObject({ status: "terminal", snapshot: { terminal: "attempts_exhausted", attemptsUsed: 3, originalCreatedAt: original } });
    expect((await settleServerResumeAttempt(next, 1, "runtime_hold")).status).toBe("stale_target");
    expect(snapshot(await readServerResumeControl(next)).attempts.every(a => a.outcome === "unknown")).toBe(true);
    expect(paidJson()).toBe(before); expect(state.logs).toHaveLength(2);
  });

  it("same-holder image revision preserves original history, age, scope and paid receipts", async () => {
    await initialize([], true); await reserveServerRepairBudget(target, primary);
    const before = paidJson(); const original = state.version.createdAt.getTime();
    await reserveServerResumeAttempt(target); state.version.filesRevision = "rev2";
    expect((await settleServerResumeAttempt(target, 1, "superseded")).status).toBe("stale_target");
    const next = { ...target, filesRevision: "rev2" };
    expect(await settleServerResumeAttempt(next, 1, "superseded")).toMatchObject({ status: "resume_settled", snapshot: { originalCreatedAt: original, scopeId: target.scopeId, attemptsUsed: 0 } });
    expect(snapshot(await readServerResumeControl(next)).attempts[0]).toMatchObject({ filesRevision: "rev1", settledFilesRevision: "rev2" });
    expect(paidJson()).toBe(before);
    expect(await readServerRepairBudget(next)).toMatchObject({ status: "ready", snapshot: { startPolicy: { postChecks: { materializeImages: true } }, consumed: [{ outcome: "unknown" }] } });
  });

  it.each(["completed", "terminal"] as const)("persists terminal %s disposition and immutable idempotent settlement", async outcome => {
    await initialize(); await reserveServerResumeAttempt(target);
    expect(await settleServerResumeAttempt(target, 1, outcome)).toMatchObject({ status: "resume_settled", snapshot: { disposition: "terminal", terminal: outcome === "completed" ? "completed" : "policy_stop" } });
    const writes = state.writes;
    expect((await settleServerResumeAttempt(target, 1, outcome)).status).toBe("resume_settled");
    expect((await settleServerResumeAttempt(target, 1, "runtime_hold")).status).toBe("outcome_conflict");
    expect((await reserveServerResumeAttempt(target)).status).toBe("terminal"); expect(state.writes).toBe(writes);
  });

  it.each([false, true])("canonical generated/import %s min-age is server-derived, never caller-derived", async imported => {
    chatHasImportedRepoVersion.mockResolvedValue(imported);
    const min = imported ? 90_000 : 300_000;
    state.version.createdAt = new Date(NOW - min + 1);
    if (!imported) await initialize();
    expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "not_eligible", snapshot: { disposition: "too_young", nextEligibleAt: NOW + 1 } });
    advance(1); expect((await reserveServerResumeAttempt(target)).status).toBe("resume_reserved");
  });

  it("starting has no wait cap, no attempt history and no per-tick row; hard seven days remains", async () => {
    await initialize(); const original = state.version.createdAt.getTime();
    for (let n = 0; n < 25; n++) {
      expect(await recordServerResumeHold(target, "starting")).toMatchObject({ status: "resume_held", snapshot: { boundedHolds: 0, attemptsUsed: 0 } });
      advance(8_000);
    }
    expect(state.logs).toHaveLength(2); expect(snapshot(await readServerResumeControl(target)).attempts).toEqual([]);
    vi.mocked(Date.now).mockReturnValue(original + 7 * DAY);
    expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "terminal", snapshot: { terminal: "expired", originalCreatedAt: original } });
  });

  it.each(["starting", "superseded"] as const)("scheduled %s after a reservation is capped at six restarts with a doubling wait; builder wakes stay open", async reason => {
    await initialize(); const before = paidJson();
    const waits = [15, 30, 60, 120, 240].map(minutes => minutes * 60_000);
    for (let n = 1; n <= 6; n++) {
      expect(await reserveServerResumeAttempt(target, { scheduled: true })).toMatchObject({ status: "resume_reserved", attemptId: n });
      expect(control().meta.attempts).toContainEqual(expect.objectContaining({ attemptId: n, scheduled: true }));
      const settled = snapshot(await settleServerResumeAttempt(target, n, reason));
      expect(settled).toMatchObject({ attemptsUsed: 0, scheduledRestarts: n, scheduledRestartGate: n < 6 ? "backoff" : "exhausted" });
      if (n === 6) break;
      advance(8_000);
      // The ordinary 8 s backoff is over, but the scheduled wait is not: selection and reservation both refuse.
      expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now(), true)).toBe(false);
      expect(await reserveServerResumeAttempt(target, { scheduled: true })).toMatchObject({ status: "not_eligible",
        snapshot: { disposition: "eligible", scheduledRestartGate: "backoff" } });
      advance(waits[n - 1] - 8_000);
      expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now(), true)).toBe(true);
    }
    advance(DAY);
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now(), true)).toBe(false);
    const writes = state.writes;
    expect(await reserveServerResumeAttempt(target, { scheduled: true })).toMatchObject({ status: "scheduled_restarts_exhausted",
      snapshot: { scheduledRestarts: 6, scheduledRestartGate: "exhausted", attemptsUsed: 0, terminal: null } });
    expect(state.writes).toBe(writes);
    // The builder wake (customer's tab open) is not counted against or stopped by the scheduled cap.
    expect(isServerPostcheckResumeDue(state.version, state.logs, false, Date.now())).toBe(true);
    expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "resume_reserved", attemptId: 7 });
    expect((control().meta.attempts as Array<Record<string, unknown>>).at(-1)).not.toHaveProperty("scheduled");
    expect(paidJson()).toBe(before);
  });

  it("builder starting refunds and scheduled outcomes that consume or bound capacity do not count as scheduled restarts", async () => {
    await initialize();
    await reserveServerResumeAttempt(target);
    expect(snapshot(await settleServerResumeAttempt(target, 1, "starting"))).toMatchObject({ scheduledRestarts: 0, scheduledRestartGate: "open" });
    advance(8_000);
    await reserveServerResumeAttempt(target, { scheduled: true });
    expect(snapshot(await settleServerResumeAttempt(target, 2, "runtime_hold"))).toMatchObject({ scheduledRestarts: 0, boundedHolds: 1 });
    advance(8_000);
    await reserveServerResumeAttempt(target, { scheduled: true });
    expect(snapshot(await settleServerResumeAttempt(target, 3, "retryable_failure"))).toMatchObject({ scheduledRestarts: 0, attemptsUsed: 1 });
  });

  it.each(["runtime_hold", "claim_busy"] as const)("bounded %s stops at 20 without consuming/refunding paid slots", async reason => {
    await initialize(); const before = paidJson();
    for (let n = 0; n < 20; n++) { await recordServerResumeHold(target, reason); advance(8_000); }
    expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "terminal", snapshot: { boundedHolds: 20, terminal: "holds_exhausted", attemptsUsed: 0 } });
    expect(state.logs).toHaveLength(2); expect(paidJson()).toBe(before);
  });

  it.each([
    ["attempts_exhausted", false], ["attempts_exhausted", true],
    ["holds_exhausted", false], ["holds_exhausted", true],
    ["policy_stop", false], ["policy_stop", true],
  ] as const)("reconciles a lost billing write from %s only for the settled revision (changed=%s)", async (reason, changed) => {
    await initialize();
    openQuickReservation();
    const billingTarget = { chatId: "c1", versionId: "v1", userId: "owner" };
    if (reason === "attempts_exhausted") {
      for (let attemptId = 1; attemptId <= 3; attemptId++) {
        expect(await reserveServerResumeAttempt(target)).toMatchObject({ status: "resume_reserved", attemptId });
        if (attemptId === 3) {
          // The control row already says exhausted at reservation time. The last attempt is still running.
          expect(control().meta.terminal).toBe(reason);
          expect(await reconcilePendingGenerationBillings()).toEqual({ attempted: 1, settled: 1, failed: 0 });
          expect(state.billing?.campaign_phase).toBe("quick_followup_1");
          state.version.filesRevision = "revised-during-attempt";
        }
        await settleServerResumeAttempt({ ...target, filesRevision: state.version.filesRevision }, attemptId, "retryable_failure");
        advance(8_000);
      }
    } else if (reason === "policy_stop") {
      await reserveServerResumeAttempt(target);
      await settleServerResumeAttempt(target, 1, "terminal");
    } else {
      // Quick campaigns start with an imported seed but the retry still has a generated finalize receipt.
      chatHasImportedRepoVersion.mockResolvedValue(true);
      for (let hold = 0; hold < 20; hold++) { await recordServerResumeHold(target, "runtime_hold"); advance(8_000); }
    }
    expect(control().meta.terminal).toBe(reason);
    const terminalReceipt = JSON.stringify(control());
    const verificationRevision = state.version.filesRevision;
    state.lease.status = "completed";
    state.failBillingWrite = true;
    await expect(settleGenerationBilling({ ...billingTarget, quickVerificationTerminal: true, quickVerificationRevision: verificationRevision }))
      .rejects.toThrow("billing outage");
    expect(state.billing).toMatchObject({ status: "campaign_verification_pending", campaign_phase: "quick_followup_1" });

    state.failBillingWrite = false;
    if (changed) state.version.filesRevision = "later-working-revision";
    expect(await reconcilePendingGenerationBillings()).toEqual({ attempted: 1, settled: 1, failed: 0 });
    expect(state.billing).toMatchObject({ status: changed ? "campaign_verification_pending" : "campaign_verification_unapproved",
      campaign_phase: changed ? "quick_followup_1" : null, campaign_entitlement_id: changed ? "ent" : null,
      campaign_free_applied: false, credits_charged: 0 });
    expect(await reconcilePendingGenerationBillings()).toEqual({ attempted: changed ? 1 : 0, settled: changed ? 1 : 0, failed: 0 });
    expect(await settleGenerationBilling({ ...billingTarget, quickVerificationTerminal: true, quickVerificationRevision: verificationRevision }))
      .toMatchObject({ status: changed ? "campaign_verification_pending" : "campaign_verification_unapproved", campaignFreeApplied: false, creditsCharged: 0 });
    expect(JSON.stringify(control())).toBe(terminalReceipt);
  });

  it.each([
    ["overdue and idle", true], ["live lease", false], ["within seven days", false],
    ["unobserved new revision", false], ["observed same revision after an edit", true], ["missing finalize receipt", false],
  ] as const)("reconciliation applies the version's seven-day deadline for %s (released=%s)", async (scenario, released) => {
    if (scenario !== "missing finalize receipt") await initialize();
    openQuickReservation();
    if (scenario === "unobserved new revision" || scenario === "observed same revision after an edit") {
      state.version.filesRevision = "edited-revision";
    }
    if (scenario === "observed same revision after an edit") {
      expect(await recordServerResumeHold({ ...target, filesRevision: state.version.filesRevision }, "runtime_hold"))
        .toMatchObject({ status: "resume_held" });
    }
    vi.mocked(Date.now).mockReturnValue(state.version.createdAt.getTime() + 7 * DAY + (scenario === "within seven days" ? -1 : 1));
    state.lease.expiresAt = Date.now() + (scenario === "live lease" ? 60_000 : -1);
    state.locks = [];

    expect(await reconcilePendingGenerationBillings()).toEqual({ attempted: 1, settled: 1, failed: 0 });
    expect(state.billing).toMatchObject({ status: released ? "campaign_verification_unapproved" : "campaign_verification_pending",
      campaign_phase: released ? null : "quick_followup_1", campaign_free_applied: false, credits_charged: 0 });
    if (released || scenario === "live lease") expect(state.locks).toEqual([
      "generation_billings:update", "engine_versions:share", "engine_version_jobs:share",
    ]);
  });

  it("honors default/server Retry-After, dedupes a hold before due and exposes eligibility", async () => {
    await initialize();
    expect(snapshot(await recordServerResumeHold(target, "claim_busy", 3_000)).nextEligibleAt).toBe(NOW + 3_000);
    const writes = state.writes;
    expect(snapshot(await recordServerResumeHold(target, "claim_busy", 3_000)).boundedHolds).toBe(1);
    expect(state.writes).toBe(writes);
    advance(2_999); expect((await reserveServerResumeAttempt(target)).status).toBe("not_eligible");
    advance(1); expect((await reserveServerResumeAttempt(target)).status).toBe("resume_reserved");
  });

  it.each(["row", "lineage"])("DB-confirmed import %s has strict non-paid control, never a paid-ready/init receipt", async origin => {
    if (origin === "row") state.version.editKind = "imported_repo";
    else chatHasImportedRepoVersion.mockResolvedValue(true);
    expect(await readServerResumeControl(target)).toMatchObject({ status: "resume_control", snapshot: { authority: "import_postchecks_resume" } });
    expect(state.logs).toEqual([]);
    expect((await reserveServerResumeAttempt(target)).status).toBe("resume_reserved");
    expect(chatHasImportedRepoVersion).toHaveBeenCalledWith("c1");
    expect(state.logs.some(row => row.meta.kind === "init")).toBe(false);
    expect((await readServerRepairBudget(target)).status).toBe("history_unknown");
    expect((await reserveServerRepairBudget(target, primary)).status).toBe("history_unknown");
  });

  it("valid import/control receipt is parsed separately without damaging a valid paid init or legacy image-off policy", async () => {
    await initialize(); const before = paidJson(); chatHasImportedRepoVersion.mockResolvedValue(true);
    await reserveServerResumeAttempt(target);
    expect(await readServerRepairBudget(target)).toMatchObject({ status: "ready", snapshot: { startPolicy: { postChecks: { materializeImages: false } }, consumed: [] } });
    expect(paidJson()).toBe(before);
    expect((await reserveServerRepairBudget(target, primary)).status).toBe("reserved");
  });

  it("unknown DB lineage and a lease expiring during provenance read never authorize a control write", async () => {
    await initialize(); const writes = state.writes;
    chatHasImportedRepoVersion.mockRejectedValueOnce(new Error("lineage unavailable"));
    expect((await reserveServerResumeAttempt(target)).status).toBe("unavailable");
    chatHasImportedRepoVersion.mockResolvedValueOnce(null);
    expect((await reserveServerResumeAttempt(target)).status).toBe("history_unknown");
    chatHasImportedRepoVersion.mockImplementationOnce(async () => { state.lease.expiresAt = NOW; return false; });
    expect((await reserveServerResumeAttempt(target)).status).toBe("lease_unavailable");
    expect(state.writes).toBe(writes); expect(control()).toBeUndefined();
  });

  it("canonical lineage read does not await a second pool connection inside the locked transaction", async () => {
    await initialize();
    chatHasImportedRepoVersion.mockImplementation(async () => { expect(state.inTransaction).toBe(false); return false; });
    expect((await reserveServerResumeAttempt(target)).status).toBe("resume_reserved");
    expect(state.locks.slice(-3)).toEqual(["engine_version_jobs:update", "engine_version_jobs:update", "engine_version_jobs:update"]);
  });

  it.each(["quick_edit", "restore", "unknown", "integrations"])("does not auto-authorize %s provenance/stage", async kind => {
    await initialize();
    if (kind === "integrations") state.version.lifecycleStage = kind; else state.version.editKind = kind;
    chatHasImportedRepoVersion.mockResolvedValue(true);
    expect((await reserveServerResumeAttempt(target)).status).toBe("ineligible"); expect(control()).toBeUndefined();
  });

  it.each(["id", "schema", "chat", "version", "authority", "scope", "age", "sequence", "revision", "outcome", "holds", "paid_field", "next"])("rejects forged/corrupt control %s without replacing history", async field => {
    await initialize(); await reserveServerResumeAttempt(target); const row = control();
    if (field === "id") row.id += "forged";
    if (field === "schema") row.meta.schema = 99;
    if (field === "chat") row.meta.chatId = "other";
    if (field === "version") row.meta.versionId = "other";
    if (field === "authority") row.meta.authority = "import_postchecks_resume";
    if (field === "scope") row.meta.scopeId = "reset";
    if (field === "age") row.meta.originalCreatedAt = NOW - 500_000;
    if (field === "sequence") (row.meta.attempts as Record<string, unknown>[])[0].attemptId = 42;
    if (field === "revision") (row.meta.attempts as Record<string, unknown>[])[0].filesRevision = "";
    if (field === "outcome") (row.meta.attempts as Record<string, unknown>[])[0].outcome = "free";
    if (field === "holds") row.meta.boundedHolds = -1;
    if (field === "paid_field") row.meta.history = { finalize: [], consumed: [] };
    if (field === "next") row.meta.nextEligibleAt = NOW + 100 * DAY;
    const before = JSON.stringify(state.logs); const writes = state.writes;
    expect((await reserveServerResumeAttempt(target)).status).toBe("history_unknown");
    expect(JSON.stringify(state.logs)).toBe(before); expect(state.writes).toBe(writes);
  });

  it.each(["throws", "empty"])("never reports a reservation/settlement on %s persistence", async mode => {
    await initialize(); const before = JSON.stringify(state.logs);
    if (mode === "throws") state.failInsert = true; else state.emptyInsert = true;
    expect((await reserveServerResumeAttempt(target)).status).toBe("unavailable"); expect(JSON.stringify(state.logs)).toBe(before);
    state.failInsert = false; state.emptyInsert = false; await reserveServerResumeAttempt(target);
    const reserved = JSON.stringify(state.logs);
    if (mode === "throws") state.failInsert = true; else state.emptyInsert = true;
    expect((await settleServerResumeAttempt(target, 1, "runtime_hold")).status).toBe("unavailable"); expect(JSON.stringify(state.logs)).toBe(reserved);
  });
});

describe("durable server repair budget receipts", () => {
  it.each([true, false, undefined])("reads explicit post-processing %s without changing repair capacity", async (choice) => {
    await initialize([], choice);
    expect(await readServerRepairBudget(target)).toMatchObject({ status: "ready", snapshot: {
      scopeId: target.scopeId, startPolicy: { postChecks: { materializeImages: choice === true } }, consumed: [],
    } });
    expect(state.logs).toHaveLength(1);
    expect(await reserveServerRepairBudget(target, primary)).toMatchObject({ status: "reserved" });
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "duplicate" });
  });

  it("reads an older receipt as off without rewriting it or reopening an occupied slot", async () => {
    await initialize([], true);
    await reserveServerRepairBudget(target, primary);
    delete (state.logs[0].meta.startPolicy as { postChecks: Record<string, unknown> }).postChecks.materializeImages;
    const originalReceipts = JSON.stringify(state.logs);
    expect(await readServerRepairBudget(target)).toMatchObject({ status: "ready", snapshot: {
      startPolicy: { postChecks: { materializeImages: false } }, consumed: [{ ...primary, outcome: "unknown" }],
    } });
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "duplicate" });
    expect(JSON.stringify(state.logs)).toBe(originalReceipts);
  });

  it("reads a legacy previewPolicy init receipt as stage without rewriting it", async () => {
    await initialize();
    const stored = state.logs[0].meta.startPolicy as Record<string, unknown>;
    delete stored.stage;
    stored.previewPolicy = "fidelity3";
    const originalReceipts = JSON.stringify(state.logs);
    const read = await readServerRepairBudget(target);
    expect(read).toMatchObject({ status: "ready", snapshot: { startPolicy: { stage: "integrations" } } });
    expect(read.status === "ready" && "previewPolicy" in read.snapshot.startPolicy).toBe(false);
    expect(JSON.stringify(state.logs)).toBe(originalReceipts);
  });

  it("rejects a stored start policy without any lifecycle stage", async () => {
    await initialize();
    delete (state.logs[0].meta.startPolicy as Record<string, unknown>).stage;
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
  });

  it("rejects a wrong-type stored image choice instead of authorizing any new attempt", async () => {
    await initialize();
    (state.logs[0].meta.startPolicy as { postChecks: Record<string, unknown> }).postChecks.materializeImages = "true";
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "history_unknown" });
    expect(state.logs).toHaveLength(1);
  });
  it("requires explicit known actual-call history; absence never grants a free slot", async () => {
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "history_unknown" });
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
    await initialize();
    expect(state.logs[0].id).toMatch(/^server-repair-budget:/);
    expect(await reserveServerRepairBudget(target, primary)).toMatchObject({ status: "reserved" });
    expect(state.locks.slice(0, 2)).toEqual(["engine_versions:update", "engine_version_jobs:update"]);
    const lease = new PgDialect().sqlToQuery(state.predicates[1] as SQL);
    expect(lease.sql).toContain('"lease_expires_at" > clock_timestamp()');
    expect(lease.params).toContain("run1");
    expect(lease.params).toContain("running");
  });

  it.each(["chat", "version", "revision", "run", "expired", "released"])("rejects stale %s before writing a receipt", async (stale) => {
    await initialize();
    const request = { ...target };
    if (stale === "chat") request.chatId = "other";
    if (stale === "version") request.versionId = "other";
    if (stale === "revision") request.filesRevision = "other";
    if (stale === "run") request.runId = "other";
    if (stale === "expired") state.lease.expiresAt = Date.now() - 1;
    if (stale === "released") state.lease.status = "done";
    expect(await reserveServerRepairBudget(request, primary)).toEqual({
      status: ["chat", "version", "revision"].includes(stale) ? "stale_target" : "lease_unavailable",
    });
    expect(state.logs).toHaveLength(1);
  });

  it("serializes duplicate concurrent reservations and never reopens a slot after process death/takeover", async () => {
    await initialize();
    const concurrent = await Promise.all([reserveServerRepairBudget(target, primary), reserveServerRepairBudget(target, primary)]);
    expect(concurrent.map((result) => result.status).sort()).toEqual(["duplicate", "reserved"]);
    state.lease.runId = "run2";
    expect(await reserveServerRepairBudget({ ...target, runId: "run2" }, primary)).toEqual({ status: "duplicate" });
    expect(await reserveServerRepairBudget({ ...target, runId: "run2" }, { ...primary, passIndex: 1 })).toEqual({ status: "outcome_unknown" });
    expect(await reserveServerRepairBudget({ ...target, runId: "run2" }, { ...primary, slot: "retry" })).toEqual({ status: "outcome_unknown" });
    expect(await reserveServerRepairBudget({ ...target, runId: "run2" }, { ...primary, passIndex: 1, requiredFiles: ["src/b.ts"] })).toEqual({ status: "outcome_unknown" });
    expect(await reserveServerRepairBudget({ ...target, runId: "run2" }, { ...primary, contentHash: "c".repeat(16) })).toEqual({ status: "slot_used" });
    expect(state.logs).toHaveLength(2);
  });

  it("keeps the same budget across revision changes and rejects a new scope instead of resetting it", async () => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    state.version.filesRevision = "rev2";
    const next = { ...target, filesRevision: "rev2" };
    expect(await readServerRepairBudget(next)).toMatchObject({ status: "ready" });
    expect(await reserveServerRepairBudget(next, primary)).toEqual({ status: "duplicate" });
    expect(await reserveServerRepairBudget({ ...next, scopeId: "new" }, primary)).toEqual({ status: "scope_mismatch" });
    await expect(initialize()).rejects.toThrow("Finalize start receipt not stored");
    expect(state.logs).toHaveLength(2);
  });

  it("preserves configured loop passes and one separate primary/retry slot per pass", async () => {
    await initialize();
    expect(await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).toEqual({ status: "retry_without_primary" });
    for (let passIndex = 0; passIndex < SERVER_REPAIR_MAX_PASSES; passIndex++) {
      const contentHash = passIndex.toString(16).padStart(16, "0");
      const attempt = { ...primary, passIndex, contentHash };
      expect((await reserveServerRepairBudget(target, attempt)).status).toBe("reserved");
      expect((await recordServerRepairBudgetOutcome(target, attempt, "partial")).status).toBe("outcome_recorded");
      // Real retries may use a changed targeted bundle/diagnostic fingerprint.
      const retry = { ...attempt, slot: "retry" as const, diagnosticFingerprint: "c".repeat(16) };
      expect((await reserveServerRepairBudget(target, retry)).status).toBe("reserved");
      expect((await recordServerRepairBudgetOutcome(target, retry, "success")).status).toBe("outcome_recorded");
    }
    expect(await reserveServerRepairBudget(target, { ...primary, passIndex: SERVER_REPAIR_MAX_PASSES })).toEqual({ status: "capacity" });
    expect(await reserveServerRepairBudget(target, { ...primary, contentHash: "0".repeat(16), slot: "retry", diagnosticFingerprint: "c".repeat(16) })).toEqual({ status: "duplicate" });
  });

  it("starts with no consumed slots and derives them only from actual reservation/outcome receipts", async () => {
    await initialize();
    expect(state.logs[0].meta.history).toEqual(known);
    await reserveServerRepairBudget(target, primary);
    await recordServerRepairBudgetOutcome(target, primary, "aborted");
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "duplicate" });
    expect((await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).status).toBe("reserved");
  });

  it.each([
    { ...known, source: "ledger_attempts", consumed: [] },
    { ...known, consumed: [{ ...primary, passIndex: -1 }] },
    { ...known, consumed: [primary, primary] },
    { ...known, consumed: [{ ...primary, slot: "retry" }] },
    { ...known, consumed: [{ ...primary, requiredFiles: undefined, outcome: "aborted" }] },
    { ...known, consumed: [{ ...primary, outcome: "invalid" }] },
    { ...known, consumed: [{ ...primary, requiredFiles: [" src/a.ts "], outcome: "aborted" }] },
  ])("rejects corrupt or unproven stored histories (%j)", async (history) => {
    await initialize();
    state.logs[0].meta.history = history;
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "history_unknown" });
    expect(state.logs).toHaveLength(1);
  });

  it.each(["id", "category", "meta", "scope"])("rejects forged/corrupt initialized history by %s", async (field) => {
    await initialize();
    const row = state.logs[0];
    if (field === "id") row.id = "ordinary-nanoid";
    if (field === "category") row.category = "diagnostic";
    if (field === "meta") row.meta.history = { ...known, consumed: [primary, primary] };
    if (field === "scope") row.meta.scopeId = "";
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "history_unknown" });
  });

  it("reads receipts outside any bounded diagnostic window and fails closed on malformed reservations", async () => {
    for (let i = 0; i < 100; i++) state.logs.push({ id: `diag${i}`, category: "diagnostic", meta: {}, version_id: "v1" });
    await initialize();
    await reserveServerRepairBudget(target, primary);
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "duplicate" });
    state.logs.at(-1)!.meta.diagnosticFingerprint = "corrupt";
    expect(await reserveServerRepairBudget(target, { ...primary, passIndex: 1 })).toEqual({ status: "history_unknown" });
  });

  it("never reports reserved if receipt persistence fails", async () => {
    state.failInsert = true;
    await expect(initialize()).rejects.toThrow("receipt write unavailable");
    expect(state.logs).toEqual([]);
    state.failInsert = false;
    await initialize();
    state.failInsert = true;
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "unavailable" });
    expect(state.logs).toHaveLength(1);
  });

  it("normalizes requiredFiles exactly as the ledger and keeps distinct repair targets distinct", async () => {
    await initialize();
    const input = { ...primary, requiredFiles: [" src/b.ts ", "src/a.ts", "", "src/a.ts"] };
    expect((await reserveServerRepairBudget(target, input)).status).toBe("reserved");
    expect(state.logs[1].meta.requiredFiles).toEqual(["src/a.ts", "src/b.ts"]);
    expect((await recordServerRepairBudgetOutcome(target, input, "success")).status).toBe("outcome_recorded");
    expect(await reserveServerRepairBudget(target, { ...input, passIndex: 1, requiredFiles: ["src/b.ts", "src/a.ts"] })).toEqual({ status: "duplicate" });
    expect((await reserveServerRepairBudget(target, { ...primary, passIndex: 1 })).status).toBe("reserved");
  });

  it.each(["success", "failed", "partial", "error"] as const)("dedupes completed %s but never grants retry merely because primary exists", async (outcome) => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    expect((await recordServerRepairBudgetOutcome(target, primary, outcome)).status).toBe("outcome_recorded");
    expect(await reserveServerRepairBudget(target, { ...primary, passIndex: 1 })).toEqual({ status: "duplicate" });
    expect(await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).toEqual({ status: "duplicate" });
    const changed = { ...primary, slot: "retry" as const, requiredFiles: ["src/b.ts"] };
    expect((await reserveServerRepairBudget(target, changed)).status).toBe(outcome === "partial" ? "reserved" : "retry_not_allowed");
  });

  it("allows the existing one retry after a durably observed abort, including takeover", async () => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    expect((await recordServerRepairBudgetOutcome(target, primary, "aborted")).status).toBe("outcome_recorded");
    state.lease.runId = "run2";
    const next = { ...target, runId: "run2" };
    const retry = { ...primary, slot: "retry" as const };
    expect((await reserveServerRepairBudget(next, retry)).status).toBe("reserved");
    expect(await reserveServerRepairBudget(next, retry)).toEqual({ status: "duplicate" });
    expect((await recordServerRepairBudgetOutcome(next, retry, "success")).status).toBe("outcome_recorded");
    expect(await reserveServerRepairBudget(next, { ...primary, passIndex: 1 })).toEqual({ status: "duplicate" });
  });

  it.each(["chat", "version", "revision", "run", "expired", "released", "takeover", "new_revision"])("protects outcome writes against stale %s", async (stale) => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    const request = { ...target };
    if (stale === "chat") request.chatId = "other";
    if (stale === "version") request.versionId = "other";
    if (stale === "revision") request.filesRevision = "other";
    if (stale === "run") request.runId = "other";
    if (stale === "expired") state.lease.expiresAt = Date.now() - 1;
    if (stale === "released") state.lease.status = "done";
    if (stale === "takeover") request.runId = state.lease.runId = "run2";
    if (stale === "new_revision") request.filesRevision = state.version.filesRevision = "rev2";
    expect(await recordServerRepairBudgetOutcome(request, primary, "aborted")).toEqual({
      status: ["chat", "version", "revision", "takeover", "new_revision"].includes(stale) ? "stale_target" : "lease_unavailable",
    });
    expect(state.logs).toHaveLength(2);
  });

  it("makes outcomes immutable/idempotent and fails closed on absent or failed persistence", async () => {
    await initialize();
    expect(await recordServerRepairBudgetOutcome(target, primary, "aborted")).toEqual({ status: "reservation_missing" });
    await reserveServerRepairBudget(target, primary);
    state.failInsert = true;
    expect(await recordServerRepairBudgetOutcome(target, primary, "aborted")).toEqual({ status: "unavailable" });
    expect(await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).toEqual({ status: "outcome_unknown" });
    state.failInsert = false;
    const result = await recordServerRepairBudgetOutcome(target, primary, "aborted");
    expect(result.status).toBe("outcome_recorded");
    expect(await recordServerRepairBudgetOutcome(target, primary, "aborted")).toEqual(result);
    expect(await recordServerRepairBudgetOutcome(target, primary, "success")).toEqual({ status: "outcome_conflict" });
    expect(state.logs).toHaveLength(3);
  });

  it("retains a reserved invocation with unknown outcome without pretending its payment count is ledger attempts", async () => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    expect(await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).toEqual({ status: "outcome_unknown" });
    expect(await recordServerRepairBudgetOutcome(target, { ...primary, passIndex: 1 }, "aborted")).toEqual({ status: "reservation_missing" });
  });

  it.each(["id", "run", "revision", "identity", "outcome"])("rejects forged/corrupt outcome receipts by %s", async (field) => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    await recordServerRepairBudgetOutcome(target, primary, "aborted");
    const row = state.logs.at(-1)!;
    if (field === "id") row.id = "ordinary-nanoid";
    if (field === "run") row.meta.runId = "other";
    if (field === "revision") row.meta.filesRevision = "other";
    if (field === "identity") row.meta.requiredFiles = ["src/b.ts"];
    if (field === "outcome") row.meta.outcome = "corrupt";
    expect(await reserveServerRepairBudget(target, { ...primary, slot: "retry" })).toEqual({ status: "history_unknown" });
  });

  it("dedupes finalize A without consuming any of the separate server-loop capacity for B", async () => {
    const finalize = [{ contentHash: primary.contentHash, diagnosticFingerprint: primary.diagnosticFingerprint, requiredFiles: primary.requiredFiles, outcome: "success" as const }];
    await initialize(finalize);
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "duplicate" });
    for (let passIndex = 0; passIndex < SERVER_REPAIR_MAX_PASSES; passIndex++) {
      const attempt = { ...primary, passIndex, contentHash: passIndex.toString(16).padStart(16, "0"), requiredFiles: ["src/b.ts"] };
      expect((await reserveServerRepairBudget(target, attempt)).status).toBe("reserved");
      await recordServerRepairBudgetOutcome(target, attempt, "aborted");
      const retry = { ...attempt, slot: "retry" as const };
      expect((await reserveServerRepairBudget(target, retry)).status).toBe("reserved");
      await recordServerRepairBudgetOutcome(target, retry, "success");
    }
    const read = await readServerRepairBudget(target);
    expect(read).toMatchObject({ status: "ready", snapshot: { scopeId: target.scopeId, finalize } });
    if (read.status === "ready") expect(read.snapshot.consumed).toHaveLength(SERVER_REPAIR_MAX_PASSES * 2);
  });

  it("reads the original scope under a new lease/revision without accepting a replacement seed", async () => {
    await initialize();
    await reserveServerRepairBudget(target, primary);
    await recordServerRepairBudgetOutcome(target, primary, "aborted");
    state.lease.runId = "run2"; state.version.filesRevision = "rev2";
    const next = { ...target, runId: "run2", filesRevision: "rev2" };
    expect(await readServerRepairBudget(next)).toMatchObject({
      status: "ready", snapshot: { scopeId: target.scopeId, consumed: [{ ...primary, outcome: "aborted" }] },
    });
    expect(await readServerRepairBudget(target)).toEqual({ status: "stale_target" });
    expect(await readServerRepairBudget({ ...next, runId: "old" })).toEqual({ status: "lease_unavailable" });
    expect(state.logs).toHaveLength(3);
  });

  it("never invents empty history during readback, nor erases corrupt receipts", async () => {
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
    expect(state.logs).toEqual([]);
    await initialize();
    expect((await readServerRepairBudget(target)).status).toBe("ready");
    state.logs[0].meta.history = { ...known, finalize: [{ ...primary, outcome: "invalid" }] };
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
    await expect(initialize()).rejects.toThrow("Finalize start receipt not stored");
  });

  it("retains unknown finalize outcomes as a payment stop without consuming fake loop slots", async () => {
    await initialize([{ ...primary, outcome: "unknown" }]);
    expect(await reserveServerRepairBudget(target, { ...primary, requiredFiles: ["src/b.ts"] })).toEqual({ status: "outcome_unknown" });
    expect(await readServerRepairBudget(target)).toMatchObject({ status: "ready", snapshot: { consumed: [] } });
  });

  it("rejects old/unknown start intent instead of reconstructing an empty automatic budget", async () => {
    await initialize();
    delete state.logs[0].meta.startPolicy;
    expect(await readServerRepairBudget(target)).toEqual({ status: "history_unknown" });
    expect(await reserveServerRepairBudget(target, primary)).toEqual({ status: "history_unknown" });
    expect(state.logs).toHaveLength(1);
  });
});
