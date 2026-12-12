import {
  VERIFY_REPAIR_ROUTE_BUDGET_SECONDS,
  VERSION_LEASE_HEARTBEAT_STALE_SECONDS,
} from "@/lib/gen/defaults";
import { db } from "../client";
import { engineVersions } from "../schema";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  assertPromoteAllowed,
  scopePromotionSnapshotForVersion,
} from "../promote-guard";
import type { EngineVersionVerificationState } from "../engine-version-lifecycle";
import type { Version } from "./types";
import {
  getStoredVersion,
  isLockTimeoutError,
  LEASE_LOCK_TIMEOUT_MS,
  versionWriteWhere,
} from "./internal";
import { leaseTableExists } from "./leases";
import { isTransientDbError } from "../transient-error";
import { markQualityGateOrderApproved } from "../services/quality-gate-order";
import { buildIntegrationMigrationHoldSummary } from "@/lib/gen/verify/stale-verification";

type PromotionPhase = "context_read" | "guard" | "update";
export type PromotionMigrationHold = "integration_migration_required";
export type PromoteVersionResult = Version | PromotionMigrationHold | null;

/**
 * Snapshot the stale-watchdog (or another unleased writer) already read.
 * The UPDATE must require both columns — never id + no-lease alone —
 * so a promote or files rewrite during the await window cannot be
 * clobbered (L5). `filesRevision: null` is an explicit `IS NULL` match,
 * never "skip the column".
 */
export type WatchdogCasExpected = {
  verificationState: EngineVersionVerificationState;
  filesRevision: string | null;
};

export type IntegrationMigrationHoldExpected = WatchdogCasExpected & {
  filesJson: string;
  editKind: string | null;
  orchestrationSnapshot: unknown;
};

export type IntegrationMigrationHoldResult = "applied" | "cas_miss" | null;

type VerificationPendingResetExpected = {
  filesJson: string;
  filesRevision: string | null;
  editKind: string | null;
  verificationState: "verifying" | "repairing";
  releaseState: "draft";
  verificationSummary: string | null;
};

type VerificationPendingResetOptions =
  | { expected: VerificationPendingResetExpected; preserveRepairPayload?: false }
  | { expected: VerificationPendingResetExpected; preserveRepairPayload: true };

export type UnleasedWriteResult =
  | { applied: true; version: Version }
  | { applied: false; reason: "cas_miss" };

function filesRevisionCas(expected: string | null) {
  return expected == null
    ? isNull(engineVersions.filesRevision)
    : eq(engineVersions.filesRevision, expected);
}

function lockedCasRow(result: unknown): {
  verification_state?: unknown;
  files_revision?: unknown;
  verificationState?: unknown;
  filesRevision?: unknown;
  files_json?: unknown;
  filesJson?: unknown;
  orchestration_snapshot?: unknown;
  orchestrationSnapshot?: unknown;
  edit_kind?: unknown;
  editKind?: unknown;
} | undefined {
  const asRows = (result as { rows?: Array<Record<string, unknown>> } | undefined)?.rows;
  if (Array.isArray(asRows) && asRows[0]) return asRows[0];
  if (Array.isArray(result) && result[0] && typeof result[0] === "object") {
    return result[0] as Record<string, unknown>;
  }
  return undefined;
}

function promotionSnapshot(row: ReturnType<typeof lockedCasRow>): {
  filesJson: string;
  orchestrationSnapshot: unknown;
  scopedOrchestrationSnapshot: unknown;
  editKind: string | null;
  verificationState: EngineVersionVerificationState;
  filesRevision: string | null;
} | null {
  const filesJson = row?.files_json ?? row?.filesJson;
  if (typeof filesJson !== "string") return null;
  const rawEditKind = row?.edit_kind ?? row?.editKind;
  const editKind = typeof rawEditKind === "string" ? rawEditKind : null;
  const orchestrationSnapshot =
    row?.orchestration_snapshot ?? row?.orchestrationSnapshot ?? null;
  const rawVerificationState = row?.verification_state ?? row?.verificationState;
  if (typeof rawVerificationState !== "string") return null;
  const rawFilesRevision = row?.files_revision ?? row?.filesRevision;
  const filesRevision = typeof rawFilesRevision === "string" ? rawFilesRevision : null;
  return {
    filesJson,
    orchestrationSnapshot,
    scopedOrchestrationSnapshot: scopePromotionSnapshotForVersion(
      orchestrationSnapshot,
      editKind,
    ),
    editKind,
    verificationState: rawVerificationState as EngineVersionVerificationState,
    filesRevision,
  };
}

function integrationMigrationHoldSet(filesRevision: string | null) {
  return {
    releaseState: "draft" as const,
    verificationState: "pending" as const,
    verificationSummary: buildIntegrationMigrationHoldSummary(filesRevision),
    promotedAt: null,
  };
}

function integrationMigrationHoldCas(snapshot: {
  verificationState: EngineVersionVerificationState;
  filesRevision: string | null;
}) {
  return and(
    eq(engineVersions.verificationState, snapshot.verificationState),
    filesRevisionCas(snapshot.filesRevision),
  );
}

function promotionContextCas(snapshot: {
  filesJson: string;
  orchestrationSnapshot: unknown;
  editKind: string | null;
}) {
  return and(
    sql`${engineVersions.filesJson} = ${snapshot.filesJson}`,
    sql`${engineVersions.editKind} IS NOT DISTINCT FROM ${snapshot.editKind}`,
    snapshot.editKind === "restore"
      ? undefined
      : sql`COALESCE((
          SELECT c.orchestration_snapshot
          FROM engine_chats c
          WHERE c.id = ${engineVersions.chatId}
        ), 'null'::jsonb) IS NOT DISTINCT FROM CAST(${JSON.stringify(
          snapshot.orchestrationSnapshot ?? null,
        )} AS jsonb)`,
  );
}

function casMatchesLockedRow(
  row: {
    verification_state?: unknown;
    files_revision?: unknown;
    verificationState?: unknown;
    filesRevision?: unknown;
  },
  expected: WatchdogCasExpected,
): boolean {
  const state = row.verification_state ?? row.verificationState;
  const revision = row.files_revision ?? row.filesRevision;
  // Unreadable lock snapshot: do not claim cas_miss (lease/gone stays null).
  if (state === undefined && revision === undefined) return true;
  if (state !== expected.verificationState) return false;
  if (expected.filesRevision == null) return revision == null;
  return revision === expected.filesRevision;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function holdContextMatches(
  snapshot: ReturnType<typeof promotionSnapshot>,
  expected: IntegrationMigrationHoldExpected,
): boolean {
  if (!snapshot || !casMatchesLockedRow(snapshot, expected)) return false;
  if (snapshot.filesJson !== expected.filesJson || snapshot.editKind !== expected.editKind) {
    return false;
  }
  return (
    expected.editKind === "restore" ||
    stableJson(snapshot.orchestrationSnapshot) === stableJson(expected.orchestrationSnapshot)
  );
}

export async function markVersionVerifying(
  versionId: string,
  verificationSummary: string | null = "Automatic verification in progress.",
  runId?: string,
): Promise<Version | null> {
  const result = await db
    .update(engineVersions)
    .set({
      releaseState: "draft",
      verificationState: "verifying",
      verificationSummary,
      repairedFilesJson: null,
      repairAvailableAt: null,
      promotedAt: null,
    })
    .where(versionWriteWhere(versionId, runId));
  if ((result.rowCount ?? 0) === 0) {
    return null;
  }
  return getStoredVersion(versionId);
}

/**
 * Revert the optimistic `markVersionVerifying` transition back to the canonical
 * `pending` (awaiting-verification) resting state.
 *
 * Used when the verify lane could NOT run (preview-host unreachable / network /
 * timeout) and the quality-gate route already moved the row to `verifying`
 * up-front. Leaving it `verifying` would advertise an in-flight verify that is
 * not running and let the readiness stale-verification watchdog eventually mark
 * it `failed` despite the gate never evaluating the code (Codex P2 on #296).
 * `pending` is the honest state — the version still needs verification and the
 * client can retry — and is strictly better than the previous behaviour, which
 * marked the row `failed` (a false-RED verdict). The readiness watchdog still
 * provides the existing lease-safe long-timeout backstop for a chronically
 * unverifiable version, so this introduces no new stuck state.
 */
export async function resetVersionVerificationToPending(
  versionId: string,
  verificationSummary: string | null = "Automatic verification could not run (verify lane unavailable). Retry shortly.",
  runId?: string,
  options?: VerificationPendingResetOptions,
): Promise<Version | null> {
  const set = {
    releaseState: "draft" as const,
    verificationState: "pending" as const,
    verificationSummary,
    ...(options?.preserveRepairPayload
      ? {}
      : { repairedFilesJson: null, repairAvailableAt: null }),
    promotedAt: null,
  };
  const expected = options?.expected;
  const result = await db
    .update(engineVersions)
    .set(set)
    .where(
      and(
        versionWriteWhere(versionId, runId),
        expected ? sql`${engineVersions.filesJson} = ${expected.filesJson}` : undefined,
        expected ? filesRevisionCas(expected.filesRevision) : undefined,
        expected
          ? sql`${engineVersions.editKind} IS NOT DISTINCT FROM ${expected.editKind}`
          : undefined,
        expected ? eq(engineVersions.verificationState, expected.verificationState) : undefined,
        expected ? eq(engineVersions.releaseState, expected.releaseState) : undefined,
        expected
          ? sql`${engineVersions.verificationSummary} IS NOT DISTINCT FROM ${expected.verificationSummary}`
          : undefined,
      ),
    );
  if ((result.rowCount ?? 0) === 0) {
    return null;
  }
  if (expected) {
    // The guarded UPDATE is the mutation proof. Its callers do not consume the
    // projection, so an optional post-success readback outage must not turn the
    // already-CASed pending row into a verifier failure (or clear preserved
    // repair data through a later failure path). UPDATE/schema errors above
    // still reject; legacy callers retain their historical readback contract.
    return getStoredVersion(versionId).catch(() => null);
  }
  return getStoredVersion(versionId);
}

/**
 * Persist the deterministic provider-migration hold without clearing a pending
 * repair envelope. The hold is revision/state-bound and, when `runId` is
 * supplied, keeps the normal lease ownership predicate.
 */
export async function holdVersionForIntegrationMigration(
  versionId: string,
  expected: IntegrationMigrationHoldExpected,
  runId?: string,
): Promise<IntegrationMigrationHoldResult> {
  let phase: PromotionPhase = "context_read";
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${String(LEASE_LOCK_TIMEOUT_MS)}, true)`,
      );
      const locked = await tx.execute(sql`
        SELECT v.files_json, v.edit_kind, v.verification_state, v.files_revision,
          (SELECT c.orchestration_snapshot FROM engine_chats c WHERE c.id = v.chat_id)
            AS orchestration_snapshot
        FROM engine_versions v
        WHERE v.id = ${versionId}
        FOR UPDATE
      `);
      const snapshot = promotionSnapshot(lockedCasRow(locked));
      if (!snapshot) return null;
      if (!holdContextMatches(snapshot, expected)) return "cas_miss";
      phase = "update";
      const result = await tx
        .update(engineVersions)
        .set(integrationMigrationHoldSet(expected.filesRevision))
        .where(
          and(
            versionWriteWhere(versionId, runId),
            integrationMigrationHoldCas(expected),
            promotionContextCas(expected),
          ),
        );
      if ((result.rowCount ?? 0) > 0) return "applied";

      // A zero-row write can be either a lease/runId loss or a decision-context
      // race (notably the unlocked chat snapshot). Re-read the exact context
      // while retaining the version-row lock and classify only the latter as a
      // caller-actionable CAS miss.
      phase = "context_read";
      const currentLocked = await tx.execute(sql`
        SELECT v.files_json, v.edit_kind, v.verification_state, v.files_revision,
          (SELECT c.orchestration_snapshot FROM engine_chats c WHERE c.id = v.chat_id)
            AS orchestration_snapshot
        FROM engine_versions v
        WHERE v.id = ${versionId}
        FOR UPDATE
      `);
      const current = promotionSnapshot(lockedCasRow(currentLocked));
      return current && !holdContextMatches(current, expected) ? "cas_miss" : null;
    });
  } catch (error) {
    if (isLockTimeoutError(error)) return null;
    if (phase === "context_read" && isTransientDbError(error)) return null;
    throw error;
  }
}

export async function markVersionRepairing(
  versionId: string,
  verificationSummary: string | null = "Server-side repair in progress.",
  runId?: string,
): Promise<Version | null> {
  const result = await db
    .update(engineVersions)
    .set({
      releaseState: "draft",
      verificationState: "repairing",
      verificationSummary,
      repairedFilesJson: null,
      repairAvailableAt: null,
      promotedAt: null,
    })
    .where(versionWriteWhere(versionId, runId));
  if ((result.rowCount ?? 0) === 0) {
    return null;
  }
  return getStoredVersion(versionId);
}

export async function promoteVersion(
  versionId: string,
  verificationSummary: string | null = "Automatic verification passed.",
  runId?: string,
): Promise<PromoteVersionResult> {
  // False-green invariant guard: refuse `promoted` while the finalize quality
  // gate (telemetry) says the verifier/preflight blocked this version. Every
  // promote path consults `assertPromoteAllowed`: this function (quality-gate
  // route, server-verify) and `acceptRepair` (the
  // repair-accept/auto-accept path, which reads the repaired-pass signal
  // stamped by `saveRepairedFiles`). Fail-open when NO SIGNAL exists (legacy /
  // template-import / rollback rows without telemetry) — but a READ ERROR now
  // fails closed-but-retryable (M#pg1 / B08 follow-up): a transient DB hiccup
  // must not be able to false-green a `verifier_failed` row into `promoted`.
  // Returning null here never terminal-fails the version; callers treat it as
  // "not promoted" and the flow retries.
  const promotedAt = new Date();
  let outcome: boolean | PromotionMigrationHold = false;
  let phase: PromotionPhase = "context_read";
  try {
    outcome = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${String(LEASE_LOCK_TIMEOUT_MS)}, true)`,
      );
      const locked = await tx.execute(sql`
        SELECT v.files_json, v.edit_kind, v.verification_state, v.files_revision,
          (SELECT c.orchestration_snapshot FROM engine_chats c WHERE c.id = v.chat_id)
            AS orchestration_snapshot
        FROM engine_versions v
        WHERE v.id = ${versionId}
        FOR UPDATE
      `);
      const snapshot = promotionSnapshot(lockedCasRow(locked));
      if (!snapshot) return false;
      phase = "guard";
      const guard = await assertPromoteAllowed(versionId, undefined, {
        onReadError: "indeterminate",
        migrationContext: {
          currentFilesJson: snapshot.filesJson,
          orchestrationSnapshot: snapshot.scopedOrchestrationSnapshot,
        },
      });
      if (!guard.allowed) {
        console.warn(
          "indeterminate" in guard && guard.indeterminate
            ? `[promote-guard] Promote signal unavailable for version ${versionId} (retryable): ${guard.reason}`
            : `[promote-guard] Refusing to promote version ${versionId}: ${guard.reason}`,
        );
        if (
          "indeterminate" in guard &&
          guard.indeterminate === true &&
          guard.code === "integration_migration_required"
        ) {
          phase = "update";
          const held = await tx
            .update(engineVersions)
            .set(integrationMigrationHoldSet(snapshot.filesRevision))
            .where(
              and(
                versionWriteWhere(versionId, runId),
                integrationMigrationHoldCas(snapshot),
                promotionContextCas(snapshot),
              ),
            );
          return (held.rowCount ?? 0) > 0
            ? "integration_migration_required"
            : false;
        }
        return false;
      }
      phase = "update";
      const result = await tx
        .update(engineVersions)
        .set({
          releaseState: "promoted",
          verificationState: "passed",
          verificationSummary,
          repairedFilesJson: null,
          repairAvailableAt: null,
          promotedAt,
        })
        .where(and(versionWriteWhere(versionId, runId), promotionContextCas(snapshot)));
      const promoted = (result.rowCount ?? 0) > 0;
      // D04: the approval is a lasting fact of the build order, committed with it.
      if (promoted) await markQualityGateOrderApproved(tx, versionId, promotedAt);
      return promoted;
    });
  } catch (error) {
    if (isLockTimeoutError(error)) return null;
    if (phase === "context_read" && isTransientDbError(error)) {
      console.warn(`[promote-guard] Promotion context unavailable for ${versionId}.`, error);
      return null;
    }
    throw error;
  }
  if (outcome === "integration_migration_required") return outcome;
  if (!outcome) return null;
  return getStoredVersion(versionId);
}

export async function failVersionVerification(
  versionId: string,
  verificationSummary: string | null = "Automatic verification failed.",
  runId?: string,
): Promise<Version | null> {
  const result = await db
    .update(engineVersions)
    .set({
      releaseState: "draft",
      verificationState: "failed",
      verificationSummary,
      repairedFilesJson: null,
      repairAvailableAt: null,
      promotedAt: null,
    })
    .where(versionWriteWhere(versionId, runId));
  if ((result.rowCount ?? 0) === 0) {
    return null;
  }
  return getStoredVersion(versionId);
}

/**
 * Watchdog-only fail (Codex P2 + L5): marks a stale version failed ONLY if no
 * FRESH lease owns it AND the row still has the `verification_state` +
 * `files_revision` the caller already read (CAS). A running row is a zombie
 * when TTL has elapsed, or when both birth (`created_at` past isolate budget)
 * and heartbeat (`updated_at` past renew grace) are stale. A live job that
 * keeps renewing is not stolen just because it started >950s ago. Stops a readiness
 * poll from failing a version that a verify/repair run legitimately acquired
 * in the gap between a separate `hasActiveVersionLease` check and the write,
 * and from writing `failed`/`draft` over a row that was promoted or rewritten
 * while the watchdog awaited logs/gate/head. A CAS miss is a silent no-op
 * (`{ applied: false, reason: "cas_miss" }`) — never an error log.
 *
 * `null` stays the retryable no-op (lease held, row gone, lock-timeout, and
 * after L4 an unavailable lease probe) so those paths rebase without a
 * return-type clash.
 */
export async function failVersionVerificationIfUnleased(
  versionId: string,
  verificationSummary: string,
  expected: WatchdogCasExpected,
): Promise<UnleasedWriteResult | null> {
  // Decide whether to reference the lease table BEFORE building the statement
  // (Postgres resolves relations at plan time). `unavailable` is NOT `missing`:
  // a probe error must no-op so we never fail a row that may still hold a lease.
  // L4 owns this tri-state probe; L5 only adds CAS on the write.
  const presence = await leaseTableExists();
  if (presence === "unavailable") {
    console.warn(
      `[lease] failVersionVerificationIfUnleased probe unavailable on ${versionId} — no-op, next poll retries.`,
    );
    return null;
  }
  const jobsExist = presence === "exists";
  let outcome: { applied: true } | { applied: false; reason: "cas_miss" } | null;
  try {
    outcome = await db.transaction(async (tx) => {
    // Fas 4 P2-fix (2026-07-03): bounded lock wait — a watchdog that can't get
    // the row lock quickly no-ops (returns null) and retries on the next poll,
    // instead of blocking to statement_timeout (57014).
    await tx.execute(
      sql`SELECT set_config('lock_timeout', ${String(LEASE_LOCK_TIMEOUT_MS)}, true)`,
    );
    // Codex P2 (serialize with acquireVersionLease): lock the version row FIRST.
    // acquireVersionLease locks the same row before committing its lease, so a
    // verify/repair that starts in the gap can't slip its lease in after our
    // no-active-lease snapshot — the conditional UPDATE below is a separate
    // statement and re-snapshots after the lock, seeing the committed lease.
    // L5: read the CAS columns in the same lock so a rowCount-0 UPDATE can be
    // classified as cas_miss vs lease/gone without a second race.
    const locked = await tx.execute(sql`
      SELECT verification_state, files_revision
      FROM engine_versions
      WHERE id = ${versionId}
      FOR UPDATE
    `);
    const snap = lockedCasRow(locked);
    const result = await tx
      .update(engineVersions)
      .set({
        releaseState: "draft",
        verificationState: "failed",
        verificationSummary,
        repairedFilesJson: null,
        repairAvailableAt: null,
        promotedAt: null,
      })
      .where(
        and(
          eq(engineVersions.id, versionId),
          eq(engineVersions.verificationState, expected.verificationState),
          filesRevisionCas(expected.filesRevision),
          // Only enforce the no-active-lease guard once the table exists; before
          // migration this degrades to the legacy unconditional watchdog.
          jobsExist
            ? sql`NOT EXISTS (SELECT 1 FROM engine_version_jobs j WHERE j.version_id = ${versionId} AND j.status = 'running' AND j.lease_expires_at > now() AND (j.created_at > now() - ${VERIFY_REPAIR_ROUTE_BUDGET_SECONDS} * interval '1 second' OR j.updated_at > now() - ${VERSION_LEASE_HEARTBEAT_STALE_SECONDS} * interval '1 second'))`
            : undefined,
        ),
      );
    if ((result.rowCount ?? 0) > 0) {
      return { applied: true as const };
    }
    if (snap && !casMatchesLockedRow(snap, expected)) {
      return { applied: false as const, reason: "cas_miss" as const };
    }
    return null;
  });
  } catch (err) {
    if (isLockTimeoutError(err)) {
      console.warn(
        `[lease] failVersionVerificationIfUnleased lock contention on ${versionId} — no-op, next poll retries.`,
      );
      return null;
    }
    throw err;
  }
  if (!outcome) {
    return null;
  }
  if (!outcome.applied) {
    return outcome;
  }
  return { applied: true, version: await getStoredVersion(versionId) };
}

/**
 * Watchdog-only promote (Bugbot high on #518): reconcile a proven-green stale
 * version to `passed`/`promoted` ONLY if no active lease owns it. Mirrors
 * `failVersionVerificationIfUnleased`'s lease-safety EXACTLY (bounded
 * `lock_timeout`, `FOR UPDATE` row lock that serializes with
 * `acquireVersionLease`, then a separate conditional UPDATE re-snapshotting the
 * committed lease) so the reconciliation promote can never mutate a row while a
 * quality-gate/repair job still holds the lease and re-runs checks — the
 * multi-actor-on-one-row class that M#vlane1 closes. Also runs the SAME
 * false-green promote-guard as `promoteVersion` (`assertPromoteAllowed`,
 * `onReadError: "indeterminate"`), so a verifier-blocked or read-error row is
 * never advanced.
 *
 * Return contract (Codex round 2, #518):
 *   - `Version`       → promoted to terminal `passed`/`promoted`.
 *   - `"guard_denied"`→ the promote-guard EXPLICITLY refused (telemetry says
 *     `verifier_failed`/`preflight_failed`, NOT an indeterminate read error). The
 *     guard's telemetry is a fresher truth than the (stale) gate log the caller
 *     reconciled on, so the caller should SETTLE the row terminally instead of
 *     protecting it forever (P1b).
 *   - `null`          → retryable no-op: indeterminate guard read error, a job
 *     holds the lease, the lock wait timed out, the row is gone, OR the row is no
 *     longer in the `verifying` state this reconcile decided on (P1a TOCTOU: a
 *     concurrent client-retry already failed/passed/repairing it). The caller
 *     keeps the row spinning and a later sweep retries. NEVER terminal-fails.
 */
export async function promoteVersionIfUnleased(
  versionId: string,
  verificationSummary: string | null = "Automatic verification passed.",
  expected?: { filesRevision: string | null },
): Promise<Version | "guard_denied" | PromotionMigrationHold | null> {
  // Same false-green invariant guard as `promoteVersion`: refuse while the
  // finalize quality-gate telemetry says the version is blocked, and fail
  // closed-but-retryable (null) on a read error. Never promotes a blocked row.
  // Same tri-state as `failVersionVerificationIfUnleased`: `unavailable` no-ops
  // so a probe error cannot promote a row that may still hold a lease.
  const presence = await leaseTableExists();
  if (presence === "unavailable") {
    console.warn(
      `[lease] promoteVersionIfUnleased probe unavailable on ${versionId} — no-op, next poll retries.`,
    );
    return null;
  }
  const jobsExist = presence === "exists";
  const promotedAt = new Date();
  let outcome: boolean | "guard_denied" | PromotionMigrationHold | null;
  let phase: PromotionPhase = "context_read";
  try {
    outcome = await db.transaction(async (tx) => {
      // Bounded lock wait: a reconcile poll that can't get the row lock quickly
      // no-ops (returns null) and retries on the next poll instead of blocking
      // to statement_timeout (57014).
      await tx.execute(
        sql`SELECT set_config('lock_timeout', ${String(LEASE_LOCK_TIMEOUT_MS)}, true)`,
      );
      // Serialize with acquireVersionLease: lock the version row FIRST so a
      // verify/repair that starts in the gap can't slip its lease in after our
      // no-active-lease snapshot — the conditional UPDATE below is a separate
      // statement and re-snapshots after the lock, seeing the committed lease.
      const locked = await tx.execute(sql`
        SELECT verification_state, files_revision, files_json, edit_kind,
          (SELECT c.orchestration_snapshot FROM engine_chats c WHERE c.id = engine_versions.chat_id)
            AS orchestration_snapshot
        FROM engine_versions
        WHERE id = ${versionId}
        FOR UPDATE
      `);
      const lockedRow = lockedCasRow(locked);
      const snapshot = promotionSnapshot(lockedRow);
      if (!snapshot) return null;
      if (
        expected &&
        !casMatchesLockedRow(lockedRow ?? {}, {
          verificationState: "verifying",
          filesRevision: expected.filesRevision,
        })
      ) {
        return null;
      }
      phase = "guard";
      const guard = await assertPromoteAllowed(versionId, undefined, {
        onReadError: "indeterminate",
        migrationContext: {
          currentFilesJson: snapshot.filesJson,
          orchestrationSnapshot: snapshot.scopedOrchestrationSnapshot,
        },
      });
      if (!guard.allowed) {
        const indeterminate = "indeterminate" in guard && guard.indeterminate === true;
        if (
          indeterminate &&
          "code" in guard &&
          guard.code === "integration_migration_required"
        ) {
          phase = "update";
          const held = await tx
            .update(engineVersions)
            .set(integrationMigrationHoldSet(snapshot.filesRevision))
            .where(
              and(
                eq(engineVersions.id, versionId),
                integrationMigrationHoldCas(snapshot),
                promotionContextCas(snapshot),
                jobsExist
                  ? sql`NOT EXISTS (SELECT 1 FROM engine_version_jobs j WHERE j.version_id = ${versionId} AND j.status = 'running' AND j.lease_expires_at > now())`
                  : undefined,
              ),
            );
          return (held.rowCount ?? 0) > 0
            ? "integration_migration_required"
            : null;
        }
        return indeterminate ? null : "guard_denied";
      }
      phase = "update";
      const result = await tx
        .update(engineVersions)
        .set({
          releaseState: "promoted",
          verificationState: "passed",
          verificationSummary,
          repairedFilesJson: null,
          repairAvailableAt: null,
          promotedAt,
        })
        .where(
          and(
            eq(engineVersions.id, versionId),
            // P1a (Codex round 2 TOCTOU): only promote a row STILL in the stale
            // `verifying` state this reconcile decided on. If a concurrent
            // client-retry already failed/passed/repairing it (a fresher truth),
            // rowCount 0 → null, so a stale green decision can't flip a freshly
            // `failed` row back to `passed`/`promoted`.
            eq(engineVersions.verificationState, "verifying"),
            // L5: same files_revision CAS as fail, when the caller supplies the
            // snapshot it decided on. Omitted keeps the pre-L5 verifying-only
            // guard so non-watchdog callers (and L4's tests) compile; watchdog
            // routes pass it. Single-flight/takeover is L6 — not this predicate.
            expected
              ? filesRevisionCas(expected.filesRevision)
              : undefined,
            promotionContextCas(snapshot),
            // Only enforce the no-active-lease guard once the table exists; before
            // migration this degrades to the legacy unconditional write.
            jobsExist
              ? sql`NOT EXISTS (SELECT 1 FROM engine_version_jobs j WHERE j.version_id = ${versionId} AND j.status = 'running' AND j.lease_expires_at > now())`
              : undefined,
          ),
        );
      const promoted = (result.rowCount ?? 0) > 0;
      // D04: the approval is a lasting fact of the build order, committed with it.
      if (promoted) await markQualityGateOrderApproved(tx, versionId, promotedAt);
      return promoted;
    });
  } catch (err) {
    if (isLockTimeoutError(err)) {
      console.warn(
        `[lease] promoteVersionIfUnleased lock contention on ${versionId} — no-op, next poll retries.`,
      );
      return null;
    }
    if (phase === "context_read" && isTransientDbError(err)) return null;
    throw err;
  }
  if (outcome === "guard_denied" || outcome === "integration_migration_required") {
    return outcome;
  }
  if (!outcome) return null;
  return getStoredVersion(versionId);
}

/**
 * Terminal-neutral supersede (2026-07 preview-lifecycle simplification): a
 * newer version took over while this one was mid-verify. Previously this
 * delegated to `failVersionVerification`, which painted the abandoned row as
 * a red "Fel" and let clients open repair against it — ~26 % of prod versions
 * ended falsely red this way. `superseded` renders "Ersatt", never triggers
 * repair, and behaves like `pending` in the deploy gate.
 */
export async function markVersionSupersededByRepair(
  versionId: string,
  repairedVersionId: string | null = null,
  runId?: string,
): Promise<Version | null> {
  const summary = repairedVersionId
    ? `Ersatt av nyare version ${repairedVersionId}.`
    : "Ersatt av en nyare version.";
  const result = await db
    .update(engineVersions)
    .set({
      releaseState: "draft",
      verificationState: "superseded",
      verificationSummary: summary,
      repairedFilesJson: null,
      repairAvailableAt: null,
      promotedAt: null,
    })
    .where(versionWriteWhere(versionId, runId));
  if ((result.rowCount ?? 0) === 0) {
    return null;
  }
  return getStoredVersion(versionId);
}
