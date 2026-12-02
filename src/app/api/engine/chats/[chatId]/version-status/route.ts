/**
 * `GET /api/engine/chats/[chatId]/version-status?versionId=…`
 *
 * Server-projection of the OMTAG-06 event bus to a `VersionStatus` shape
 * for client consumption. This is the **client-readable** counterpart to
 * the existing `selectVersionStatus()` projection that already runs
 * server-side via the bus subscribers — same code path, just exposed as
 * an HTTP read so the builder UI doesn't have to derive status from
 * disparate DB row flags via the now-removed `resolveEngineVersionDisplayStatus`.
 *
 * Use case: `useVersionStatus()` hook in the builder polls / re-fetches
 * this endpoint to keep the active version's status in sync with the
 * authoritative bus stream. `VersionMismatchOverlay` is intentionally
 * driven by `/preview-status` via `usePreviewSession`, because it tracks
 * the live VM session rather than the event-bus lifecycle. As of område
 * 6-2 the version-history badges read the bus too — via the
 * server-enriched `busStatus` field on the `/versions` route — so the
 * legacy DB resolver is no longer the status source for the builder.
 *
 * Terminal backstop: this route reads the bus projection, but a background
 * verify job that dies without emitting a terminal event would otherwise
 * leave the bus stuck on `verifying`/`repairing` forever — a perpetual
 * "Verifierar"-spinner. So we run the same lease-safe stale-verification
 * watchdog as `/readiness` (shared `settleStaleVerificationIfNeeded`) and
 * reconcile the bus projection with the authoritative DB terminal state
 * (`reconcileTerminalDbState`). This guarantees the spinner always resolves.
 */

import { NextResponse } from "next/server";
import { transientDbResponseIfRetryable } from "@/lib/api/transient-db-response";
import { withRateLimit } from "@/lib/rate-limit";
import { isPostBuildRepairPending } from "@/lib/openclaw/post-build-repair.server";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import { getEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import { emit as emitBusEvent, readAll } from "@/lib/logging/event-bus";
import { selectVersionStatus } from "@/lib/logging/event-bus-projection";
import type { VersionStatus } from "@/lib/logging/event-bus-types";
import {
  isLatestGateVerdictGreen,
  resolveLatestGateAdvisoryChecks,
  resolveGateFailureSummaryFromLogs,
} from "@/lib/gen/verify/gate-failure-summary";
import type { VersionErrorLog } from "@/lib/db/services/shared";
import {
  applyCurrentIntegrationMigrationHold,
  buildIntegrationMigrationHoldSummary,
  isCurrentIntegrationMigrationHold,
  reconcileTerminalDbState,
  type ContentRevisionContext,
} from "@/lib/gen/verify/stale-verification";
import { isContentRevisionGateEnabled } from "@/lib/gen/verify/content-revision";
import { getLatestQualityGateSignalForVersion } from "@/lib/db/services/generation-telemetry";
import { incContentRevisionMismatch } from "@/lib/observability/metrics";
import {
  RECONCILED_PROMOTE_SUMMARY,
  settleStaleVerificationIfNeeded,
} from "@/lib/gen/verify/settle-stale-verification";
import { getLatestVersion, promoteVersionIfUnleased } from "@/lib/db/chat-repository-pg";
import {
  applyProductPostcheckLogReadFailureToVersionStatus,
  applyProductPostcheckReportToVersionStatus,
  filterProductPostcheckEventsForCurrentFilesRevision,
} from "@/lib/db/services/reported-quality-gate";

export type VersionStatusApiResponse =
  | { ok: true; versionId: string; status: VersionStatus }
  | {
      ok: false;
      error: string;
      code?: "integration_migration_required";
      retryable?: false;
    };

const MAX_STATUS_ID_CHARS = 200;

export async function GET(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "engine:version-status", () => handleGET(req, ctx));
}

async function handleGET(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  try {
    const { chatId } = await ctx.params;
    const url = new URL(req.url);
    const versionId = url.searchParams.get("versionId")?.trim();

    if (
      !chatId ||
      chatId.length > MAX_STATUS_ID_CHARS ||
      !versionId ||
      versionId.length > MAX_STATUS_ID_CHARS
    ) {
      return NextResponse.json<VersionStatusApiResponse>(
        { ok: false, error: "Invalid version status parameters." },
        { status: 400 },
      );
    }

    const scopedVersion = await getEngineVersionForChatByIdForRequest(req, chatId, versionId);
    if (!scopedVersion) {
      return NextResponse.json<VersionStatusApiResponse>(
        { ok: false, error: "Version not found for chat." },
        { status: 404 },
      );
    }

    const events = filterProductPostcheckEventsForCurrentFilesRevision(
      readAll(scopedVersion.version.id),
      scopedVersion.version.files_revision,
    );
    const busStatus = selectVersionStatus(events);

    // Only touch the DB when the spinner is actually stuck: a terminal bus (incl.
    // an F2 design-preview whose verifier was "skipped" → done) needs no DB work,
    // which keeps the 4s poll cheap. The lease-safe watchdog itself refuses to
    // fail valid pending design previews (see `settleStaleVerificationIfNeeded`),
    // so it can never false-red them; stuck F2 rows are additionally covered by
    // the client-side poll cap in `useVersionStatus`.
    let dbVersion = scopedVersion.version;
    let cachedLogs: VersionErrorLog[] | null = null;
    let logsLoaded = false;
    const loadLogs = async (): Promise<VersionErrorLog[]> => {
      if (!logsLoaded) {
        cachedLogs = await getEngineVersionErrorLogs(dbVersion.id);
        logsLoaded = true;
      }
      return cachedLogs ?? [];
    };
    const busStuck = busStatus.phase === "verifying" || busStatus.phase === "repairing";
    let reconcileMigrationRequired = false;
    if (busStuck && !isCurrentIntegrationMigrationHold(dbVersion)) {
      // Fetch the error logs at most once, shared by both watchdog resolvers
      // (failure-summary + BB#299 green reconciliation), so the 4s poll stays a
      // single DB read even when the row is actually stale.
      const versionIdForReconcile = dbVersion.id;
      const filesRevisionForReconcile = dbVersion.files_revision ?? null;
      // Read the chat head at most once per settle and reuse for the head gate
      // (bugbot medium #518) — mirrors the quality-gate route's
      // `isLatestVersionForChat` (`!latest || latest.id === versionId`). A
      // missing/failed read is treated as head.
      let headResolved = false;
      let isHeadVersion = true;
      const resolveIsHeadVersion = async (): Promise<boolean> => {
        if (!headResolved) {
          const latest = await getLatestVersion(chatId).catch(() => null);
          isHeadVersion = !latest || latest.id === versionIdForReconcile;
          headResolved = true;
        }
        return isHeadVersion;
      };
      const settled = await settleStaleVerificationIfNeeded(dbVersion, {
        resolveFailureSummary: async () =>
          resolveGateFailureSummaryFromLogs(await loadLogs()),
        // BB#299: don't false-red a stale row whose latest gate verdict is green.
        resolveLatestGateGreen: async () => isLatestGateVerdictGreen(await loadLogs()),
        // Bugbot medium (#518): the green reconciliation only applies to the chat
        // head; a non-head (superseded) stale row falls through to terminal-fail.
        resolveIsHeadVersion,
        // Codex P1 (#518): recover a proven-green stale HEAD row to a terminal
        // promoted state via the guarded, LEASE-SAFE promote (bugbot high #518)
        // instead of leaving it spinning — so this 4s poll can reconcile the bus
        // to `done` without ever racing a verify/repair job that holds the lease.
        promoteReconciledVersion: async () => {
          const promoted = await promoteVersionIfUnleased(
            versionIdForReconcile,
            RECONCILED_PROMOTE_SUMMARY,
            { filesRevision: filesRevisionForReconcile },
          );
          if (promoted === "integration_migration_required") {
            reconcileMigrationRequired = true;
            return promoted;
          }
          // Bugbot medium (#518): mirror the quality-gate route — an advisory
          // (typecheck-only) promotion is NOT solid-green, so emit
          // `version.degraded` after the reconcile-promote takes, else this poll
          // would reconcile the bus to a false green `done`. Only a real promoted
          // Version emits (never `"guard_denied"` / `null`). Clean pass emits
          // nothing. Best-effort telemetry (reuses the memoised log read).
          const advisoryChecks =
            promoted && promoted !== "guard_denied"
              ? resolveLatestGateAdvisoryChecks(await loadLogs())
              : [];
          if (advisoryChecks.length > 0) {
            const lintAdvisory = advisoryChecks.includes("lint");
            try {
              emitBusEvent({
                t: "version.degraded",
                versionId: versionIdForReconcile,
                chatId,
                kind: lintAdvisory ? "lint_advisory" : "typecheck_advisory",
                message: lintAdvisory
                  ? "ReleaseGate godkändes med ESLint-varningar (advisory)."
                  : "Designläge: versionen promotades med typecheck-varningar (advisory).",
                meta: { advisoryChecks },
              });
            } catch {
              // Telemetry only — never block the poll on a bus failure.
            }
          }
          return promoted;
        },
      });
      dbVersion = settled.version;
    }

    if (reconcileMigrationRequired) {
      const refreshed = await getEngineVersionForChatByIdForRequest(
        req,
        chatId,
        dbVersion.id,
      ).catch(() => null);
      if (refreshed) {
        // A successful post-commit read is authoritative even when it has the
        // same revision and a newer non-hold terminal state.
        dbVersion = refreshed.version;
      } else {
        // The typed sentinel proves the hold write took for this exact old
        // revision. When tenant readback is unavailable, render that known
        // blocked state instead of leaving the same request spinning.
        dbVersion = {
          ...dbVersion,
          release_state: "draft",
          verification_state: "pending",
          verification_summary: buildIntegrationMigrationHoldSummary(
            dbVersion.files_revision ?? null,
          ),
          promoted_at: null,
        };
      }
    }

    // Bugbot medium (#518, 6th iteration): the settle above may have JUST
    // emitted `version.degraded` (advisory reconcile-promote) — after the bus
    // snapshot at the top of this handler was taken. Re-read the (in-memory)
    // bus when the settle actually changed the row, so THIS poll already
    // reflects the degradation instead of returning one solid-green response
    // until the next ~4s poll — the exact transient false-green the emit was
    // meant to prevent. Cheap: `readAll` is an in-memory read, and the branch
    // only runs on the rare settle-mutated path.
    const effectiveEvents =
      dbVersion !== scopedVersion.version
        ? filterProductPostcheckEventsForCurrentFilesRevision(
            readAll(dbVersion.id),
            dbVersion.files_revision,
          )
        : events;
    const effectiveBusStatus =
      dbVersion !== scopedVersion.version
        ? selectVersionStatus(effectiveEvents)
        : busStatus;

    // Innehållsrevision steg 3 (flagg-gated): en terminal status kan beskriva
    // ett äldre innehåll — user-edit via `/files` skriver om `files_json` medan
    // bussen (per-instans in-memory) behåller sitt `done`. Gaten är bus ELLER
    // DB-terminal (Bugbot på fix/restlista-r14-r15): bussen är per-instans, så
    // på serverless är en TOM buss normalfallet och terminalen kommer i stället
    // från reconcile-uppgraderingen av DB:ns `verification_state` — bus-only
    // missade exakt de pollarna. En icke-terminal slutstatus är ändå ingen
    // "Klar"-claim (degraderingen no-op:ar), och terminala statusar slutar
    // pollas av `useVersionStatus`, så detta är inte den heta 4s-vägen.
    // Read-only och best-effort — ett läsfel får aldrig fälla statussvaret,
    // det bara uteblir degraderingen.
    let contentRevision: ContentRevisionContext | undefined;
    let staleSignalResult: string | null = null;
    const mayRenderTerminal =
      effectiveBusStatus.phase === "done" ||
      effectiveBusStatus.phase === "failed" ||
      dbVersion.verification_state === "passed" ||
      dbVersion.verification_state === "failed";
    if (mayRenderTerminal && isContentRevisionGateEnabled()) {
      const signal = await getLatestQualityGateSignalForVersion(dbVersion.id).catch(() => null);
      if (signal?.revisionMatch === "stale") {
        staleSignalResult = signal.result;
        contentRevision = {
          verdictRevision: signal.verdictRevision,
          currentRevision: signal.contentRevision,
        };
      }
    }

    // Read-only reconcile: map an ALREADY-terminal DB state (failed/passed) onto
    // a still-spinning bus so a died-mid-verify job can't tick forever. Safe
    // no-op when the DB is non-terminal (e.g. a pending design preview), so this
    // never fabricates a terminal state. release_state is threaded so a
    // promoted+passed row can upgrade a stale terminal bus `failed` (M#flap1).
    const reconciledStatus = reconcileTerminalDbState(
      effectiveBusStatus,
      dbVersion.verification_state,
      dbVersion.release_state,
      contentRevision,
    );
    const productPostcheckLogs = mayRenderTerminal
      ? await loadLogs().catch(() => null)
      : null;
    const projectedStatus = productPostcheckLogs
      ? applyProductPostcheckReportToVersionStatus(
          reconciledStatus,
          productPostcheckLogs,
          effectiveEvents,
        )
      : mayRenderTerminal
        ? applyProductPostcheckLogReadFailureToVersionStatus(reconciledStatus)
        : reconciledStatus;
    const status = applyCurrentIntegrationMigrationHold(projectedStatus, dbVersion);
    // Räkna mismatchen först när slutfasen faktiskt är terminal — en spinner
    // är ingen claim, och räknaren ska mäta degraderade terminal-claims.
    if (staleSignalResult !== null && (status.phase === "done" || status.phase === "failed")) {
      incContentRevisionMismatch("status_projection", { verdict: staleSignalResult });
    }

    return NextResponse.json<VersionStatusApiResponse>({
      ok: true,
      versionId: dbVersion.id,
      status: { ...status, postBuildRepairPending: isPostBuildRepairPending(dbVersion) },
    });
  } catch (err) {
    // A1: a pool connect-timeout during a redeploy is transient — answer 503 +
    // Retry-After so `useVersionStatus` backs off instead of treating it as a
    // permanent 500 and polling on at full cadence.
    const degraded = transientDbResponseIfRetryable(err, "[version-status] GET");
    if (degraded) return degraded;
    console.error("[version-status] GET", err);
    return NextResponse.json<VersionStatusApiResponse>(
      {
        ok: false,
        error: "Failed to load version status",
      },
      { status: 500 },
    );
  }
}
