/**
 * Background typecheck for F2 design versions while the F2 RenderGate is
 * switched off (`SAJTMASKIN_DISABLE_QUALITY_GATE`).
 *
 * The gate used to be the only F2 owner of `tsc --noEmit`. With it off, a
 * version whose types `next dev` tolerates reached Vercel and failed there,
 * because the publish lock `DEPLOY_TYPECHECK_ADVISORY` reads the gate's log
 * rows and none were written. This runs the same verify-lane check (one VM
 * typecheck, ~6 s on a seeded workspace) and only writes a log row:
 *
 * - no `markVersionVerifying` (no "Verifierar version" spinner),
 * - no promotion, no `failed`, no superseded write: the version state is
 *   never touched,
 * - no model calls, and it never throws: an unreachable lane is a diagnostic
 *   row, not a verdict.
 *
 * A failed typecheck becomes `quality-gate:typecheck-advisory` with
 * `advisoryChecks: ["typecheck"]`, the exact row
 * `resolveLatestGateAdvisoryChecks` reads, so the existing publish lock and
 * readiness blocker work again without change. That category is not read by
 * the stale-verification watchdog (`isLatestGateVerdictGreen` reads only
 * `preflight:quality-gate`), so it cannot trigger a promotion either.
 */
import { dbConfigured } from "@/lib/db/client";
import { createEngineVersionErrorLogs } from "@/lib/db/services/version-errors";
import { warnLog } from "@/lib/utils/debug";
import type { QualityGateCheckResult } from "../preview-quality-gate";
import { evaluateVersionGateSnapshot, type VersionFilesSnapshot } from "./gate-steps";

export const BACKGROUND_TYPECHECK_CATEGORY = "quality-gate:background-typecheck";
export const BACKGROUND_TYPECHECK_ADVISORY_CATEGORY = "quality-gate:typecheck-advisory";
/** Upper bound for one background run; a cold install is ~30-45 s. */
export const BACKGROUND_TYPECHECK_BUDGET_MS = 120_000;

const LOG_OPTIONS = { lockTimeoutMs: 3_000 };
const MAX_OUTPUT_CHARS = 12_000;

export type BackgroundTypecheckOutcome =
  | { kind: "passed"; durationMs: number }
  | { kind: "advisory"; durationMs: number; checks: string[] }
  | { kind: "inconclusive"; reason: string }
  | { kind: "not_configured" };

function isCodeFailure(result: QualityGateCheckResult): boolean {
  return !result.passed && result.failureKind !== "tooling" && result.repairable !== false;
}

export async function runBackgroundDesignTypecheck(params: {
  chatId: string;
  versionId: string;
  snapshot: VersionFilesSnapshot;
  verifyDeadlineEpochMs?: number;
}): Promise<BackgroundTypecheckOutcome> {
  const { chatId, versionId, snapshot } = params;
  const budgetDeadline = Date.now() + BACKGROUND_TYPECHECK_BUDGET_MS;
  const verifyDeadlineEpochMs = params.verifyDeadlineEpochMs === undefined
    ? budgetDeadline
    : Math.min(params.verifyDeadlineEpochMs, budgetDeadline);
  const filesRevision = snapshot.filesRevision ?? null;

  let outcome: BackgroundTypecheckOutcome;
  let rows: Parameters<typeof createEngineVersionErrorLogs>[0] = [];
  try {
    // No `beforeVerify`: the version is never marked verifying.
    const evaluation = await evaluateVersionGateSnapshot({ chatId, versionId, snapshot, verifyDeadlineEpochMs });
    if (!evaluation) return { kind: "not_configured" };
    const { results, verifyLaneDurationMs } = evaluation.gateResult;
    const codeFailures = results.filter(isCodeFailure);
    // Only a check that compiles the code is a type verdict. JS-only Next
    // projects resolve `typecheck` to `build` (`resolveProjectQualityGateChecks`).
    const typeFailures = codeFailures.filter((result) => result.check === "typecheck" || result.check === "build");
    const baseMeta = { background: true, serverOwned: true, filesRevision, verifyLaneDurationMs };
    if (results.length > 0 && results.every((result) => result.passed)) {
      outcome = { kind: "passed", durationMs: verifyLaneDurationMs };
      rows = [{
        chatId, versionId, level: "info", category: BACKGROUND_TYPECHECK_CATEGORY,
        message: "Typkontroll i bakgrunden: inga typfel.",
        meta: { ...baseMeta, passed: true, checks: results.map((result) => result.check) },
      }];
    } else if (typeFailures.length > 0 && typeFailures.length === codeFailures.length) {
      // The publish lock blocks on "typecheck"; a JS-only build failure fails
      // the Vercel build the same way, so it carries the same advisory.
      const checks = Array.from(new Set(typeFailures.map((result) => (result.check === "build" ? "typecheck" : result.check))));
      const first = typeFailures[0]!;
      outcome = { kind: "advisory", durationMs: verifyLaneDurationMs, checks };
      rows = [{
        chatId, versionId, level: "warning", category: BACKGROUND_TYPECHECK_ADVISORY_CATEGORY,
        message: "Typkontroll i bakgrunden hittade typfel: previewn fungerar, men publiceringen spärras tills de är rättade.",
        meta: {
          ...baseMeta,
          advisory: true,
          advisoryChecks: checks,
          stage: first.check,
          exitCode: first.exitCode,
          durationMs: first.durationMs ?? null,
          output: first.output.slice(0, MAX_OUTPUT_CHARS),
          outputLength: first.output.length,
        },
      }];
    } else {
      // Install/tooling failure or no rows: the lane gave no type verdict.
      const failed = results.filter((result) => !result.passed).map((result) => result.check);
      outcome = { kind: "inconclusive", reason: failed.length > 0 ? `failed:${failed.join(",")}` : "no_results" };
      rows = [{
        chatId, versionId, level: "info", category: BACKGROUND_TYPECHECK_CATEGORY,
        message: "Typkontroll i bakgrunden gav inget typbesked (install eller verktyg föll).",
        meta: { ...baseMeta, passed: false, inconclusive: true, failedChecks: failed },
      }];
    }
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown_error";
    warnLog("quality-gate", "Background typecheck did not run (non-fatal)", {
      versionId,
      error: error instanceof Error ? error.message : String(error),
    });
    outcome = { kind: "inconclusive", reason };
    rows = [{
      chatId, versionId, level: "info", category: BACKGROUND_TYPECHECK_CATEGORY,
      message: "Typkontroll i bakgrunden kunde inte köras (verify-lanen otillgänglig eller tidsgräns).",
      meta: { background: true, serverOwned: true, filesRevision, passed: false, inconclusive: true, reason },
    }];
  }

  if (dbConfigured && rows.length > 0) {
    await createEngineVersionErrorLogs(rows, LOG_OPTIONS).catch((error) => {
      warnLog("quality-gate", "Failed to persist background typecheck row (non-fatal)", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }
  return outcome;
}
