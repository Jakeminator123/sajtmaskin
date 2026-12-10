/**
 * Background typecheck for F2 design versions while the F2 RenderGate is
 * switched off (`SAJTMASKIN_DISABLE_QUALITY_GATE`).
 *
 * The gate used to be the only F2 owner of `tsc --noEmit`. With it off, a
 * version whose types `next dev` tolerates reached Vercel and failed there,
 * because the publish lock `DEPLOY_TYPECHECK_ADVISORY` reads the gate's log
 * rows and none were written. `runVersionPostchecks` starts this check AFTER
 * it has released the version lease, so it never makes quick edits, repairs
 * or accept-repair wait. It runs the same verify-lane check (one VM
 * typecheck, ~6 s on a seeded workspace) and only writes a log row:
 *
 * - no `markVersionVerifying` (no "Verifierar version" spinner),
 * - no promotion, no `failed`, no superseded write: the version state is
 *   never touched,
 * - no lease, no model calls, and it never throws: an unreachable lane, a
 *   killed `tsc` or a timeout is an info row, not a verdict.
 *
 * Every row carries `meta.filesRevision`. `resolveLatestGateAdvisoryChecks`
 * only reads a verdict for the version's current revision, so a row that
 * lands late can never apply to newer files. A failed typecheck with real
 * `error TS…` diagnostics becomes `quality-gate:typecheck-advisory` with
 * `advisoryChecks: ["typecheck"]`, the row the publish lock reads. Imported
 * repositories and projects with `typescript.ignoreBuildErrors` get an info
 * row instead: Vercel builds them anyway, so a lock would only strand them.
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
/** Left before the caller's deadline so the row can still be written. */
export const BACKGROUND_TYPECHECK_WRITE_MARGIN_MS = 10_000;

const LOG_OPTIONS = { lockTimeoutMs: 3_000 };
const MAX_OUTPUT_CHARS = 12_000;
const TS_DIAGNOSTIC = /\berror TS\d+/;
const NEXT_CONFIG_PATH = /^next\.config\.(?:js|mjs|cjs|ts|mts)$/;
const IGNORE_BUILD_ERRORS = /\bignoreBuildErrors\s*:\s*true\b/;

export type BackgroundTypecheckOutcome =
  | { kind: "passed"; durationMs: number }
  | { kind: "advisory"; durationMs: number; checks: string[] }
  | { kind: "type_errors_not_blocking"; durationMs: number; reason: "imported_repo" | "ignore_build_errors" }
  | { kind: "inconclusive"; reason: string }
  | { kind: "not_configured" };

/** A failed compile with real TypeScript diagnostics. A killed or timed-out run is not one. */
function isTypeDiagnosticFailure(result: QualityGateCheckResult): boolean {
  return !result.passed &&
    (result.check === "typecheck" || result.check === "build") &&
    result.failureKind !== "tooling" &&
    result.repairable !== false &&
    TS_DIAGNOSTIC.test(result.output);
}

export function projectIgnoresBuildTypeErrors(files: ReadonlyArray<{ path: string; content?: string | null }>): boolean {
  return files.some((file) => NEXT_CONFIG_PATH.test(file.path) && IGNORE_BUILD_ERRORS.test(file.content ?? ""));
}

export function resolveBackgroundTypecheckDeadline(now: number, callerDeadlineEpochMs?: number): number {
  const budget = now + BACKGROUND_TYPECHECK_BUDGET_MS;
  return callerDeadlineEpochMs === undefined
    ? budget
    : Math.min(callerDeadlineEpochMs - BACKGROUND_TYPECHECK_WRITE_MARGIN_MS, budget);
}

export async function runBackgroundDesignTypecheck(params: {
  chatId: string;
  versionId: string;
  snapshot: VersionFilesSnapshot;
  verifyDeadlineEpochMs?: number;
  /** Imported template/ZIP/GitHub repository: never lock its publish on our typecheck. */
  imported?: boolean;
}): Promise<BackgroundTypecheckOutcome> {
  const { chatId, versionId, snapshot } = params;
  const verifyDeadlineEpochMs = resolveBackgroundTypecheckDeadline(Date.now(), params.verifyDeadlineEpochMs);
  const filesRevision = snapshot.filesRevision ?? null;
  const info = (message: string, meta: Record<string, unknown>) => ({
    chatId, versionId, level: "info" as const, category: BACKGROUND_TYPECHECK_CATEGORY, message,
    meta: { background: true, serverOwned: true, filesRevision, ...meta },
  });

  let outcome: BackgroundTypecheckOutcome;
  let rows: Parameters<typeof createEngineVersionErrorLogs>[0] = [];
  try {
    // No `beforeVerify`: the version is never marked verifying.
    const evaluation = await evaluateVersionGateSnapshot({ chatId, versionId, snapshot, verifyDeadlineEpochMs });
    if (!evaluation) return { kind: "not_configured" };
    const { results, verifyLaneDurationMs } = evaluation.gateResult;
    const failed = results.filter((result) => !result.passed);
    const typeFailures = failed.filter(isTypeDiagnosticFailure);
    if (results.length > 0 && failed.length === 0) {
      outcome = { kind: "passed", durationMs: verifyLaneDurationMs };
      rows = [info("Typkontroll i bakgrunden: inga typfel.", {
        passed: true, verifyLaneDurationMs, checks: results.map((result) => result.check),
      })];
    } else if (typeFailures.length > 0 && typeFailures.length === failed.length) {
      const first = typeFailures[0]!;
      const evidence = {
        stage: first.check,
        exitCode: first.exitCode,
        durationMs: first.durationMs ?? null,
        output: first.output.slice(0, MAX_OUTPUT_CHARS),
        outputLength: first.output.length,
      };
      const notBlocking = params.imported === true
        ? "imported_repo" as const
        : projectIgnoresBuildTypeErrors(snapshot.files) ? "ignore_build_errors" as const : null;
      if (notBlocking) {
        outcome = { kind: "type_errors_not_blocking", durationMs: verifyLaneDurationMs, reason: notBlocking };
        rows = [info(
          notBlocking === "imported_repo"
            ? "Typkontroll i bakgrunden hittade typfel i ett importerat projekt; publiceringen spärras inte."
            : "Typkontroll i bakgrunden hittade typfel, men projektet bygger med typescript.ignoreBuildErrors; publiceringen spärras inte.",
          { passed: false, typeErrors: true, advisorySuppressed: notBlocking, verifyLaneDurationMs, ...evidence },
        )];
      } else {
        // The publish lock blocks on "typecheck"; a JS-only build with TS
        // diagnostics fails the Vercel build the same way.
        const checks = ["typecheck"];
        outcome = { kind: "advisory", durationMs: verifyLaneDurationMs, checks };
        rows = [{
          chatId, versionId, level: "warning", category: BACKGROUND_TYPECHECK_ADVISORY_CATEGORY,
          message: "Typkontroll i bakgrunden hittade typfel: previewn fungerar, men publiceringen spärras tills de är rättade.",
          meta: {
            background: true, serverOwned: true, filesRevision, verifyLaneDurationMs,
            advisory: true, advisoryChecks: checks, ...evidence,
          },
        }];
      }
    } else {
      // Install/tooling failure, a killed or timed-out compiler, or no rows:
      // the lane gave no type verdict.
      const failedChecks = failed.map((result) => result.check);
      outcome = { kind: "inconclusive", reason: failedChecks.length > 0 ? `failed:${failedChecks.join(",")}` : "no_results" };
      rows = [info("Typkontroll i bakgrunden gav inget typbesked (install, verktyg eller avbruten körning).", {
        passed: false, inconclusive: true, verifyLaneDurationMs, failedChecks,
      })];
    }
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown_error";
    warnLog("quality-gate", "Background typecheck did not run (non-fatal)", {
      versionId,
      error: error instanceof Error ? error.message : String(error),
    });
    outcome = { kind: "inconclusive", reason };
    rows = [info("Typkontroll i bakgrunden kunde inte köras (verify-lanen otillgänglig eller tidsgräns).", {
      passed: false, inconclusive: true, reason,
    })];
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
