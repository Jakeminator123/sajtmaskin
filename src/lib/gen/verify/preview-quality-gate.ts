/**
 * Shared quality gate executed through preview-host's isolated verify lane.
 * Default F2 design-preview gate: typecheck TypeScript projects and build
 * JavaScript-only Next projects. F3 keeps the full build requirement.
 * Manifest `config/ai_models/manifest.json` (`qualityGateTiers`) is the
 * source of truth. Lint and other checks are available via explicit
 * `checks` override.
 */
import type { CodeFile } from "@/lib/gen/parser";
import {
  analyzeVisualQuality,
  isVisualQAEnabled,
  type VisualQAResult,
} from "./visual-qa";
import {
  DESIGN_PREVIEW_QUALITY_GATE_CHECKS,
  normalizeTypecheckResult,
  type QualityGateCheck,
} from "./quality-gate-checks";
import { runPreviewHostQualityGate } from "@/lib/gen/preview/preview-host-client";
import { getPreviewHostBaseUrl } from "@/lib/gen/preview/tier2-config";
import { hasTraversalSegment } from "@/lib/utils/path-utils";
import { getServerEnv } from "@/lib/env";
import { isAffirmativeEnvValue } from "@/lib/env-affirmative";
import { parsePackageJsonRecord } from "@/lib/gen/validation/package-tree-compat";
import { parseConfigFileTextToJson } from "typescript";

export type QualityGateCheckResult = {
  check: string;
  passed: boolean;
  /** Non-blocking finding (currently lint warnings). */
  advisory?: boolean;
  /** False for host tooling/config failures that an LLM must not repair. */
  repairable?: boolean;
  failureKind?: "code" | "tooling" | null;
  errorCount?: number;
  warningCount?: number;
  exitCode: number;
  output: string;
  durationMs?: number | null;
  /** `install` check only: how node_modules was reached (SM-035 telemetry). */
  installType?: "skip" | "warm-seed" | "base-seed" | "workspace-reuse" | "cold-install";
  seededFrom?: string | null;
};

type QualityGateFileLike = {
  name: string;
  content: string;
};

export class QualityGateNotConfiguredError extends Error {
  constructor() {
    super("Quality gate not configured (missing SAJTMASKIN_PREVIEW_HOST_BASE_URL).");
    this.name = "QualityGateNotConfiguredError";
  }
}

/**
 * Thrown when the preview-host verify lane could not be reached or did not run
 * (network error / timeout / HTTP 4xx/5xx / disk-full) — i.e. the gate never
 * actually evaluated the generated code. This is deliberately distinct from a
 * real check failure (which comes back as `verify.ok === true` with
 * `passed:false` results): an unreachable gate must NOT mark the version
 * `failed` (a false-RED — reporting a verification verdict when nothing was
 * verified) and should surface as a retryable infra error, not a hard 500.
 */
export class QualityGateUnavailableError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean) {
    super(message && message.trim() ? message : "Quality gate verify lane is unavailable.");
    this.name = "QualityGateUnavailableError";
    this.retryable = retryable;
  }
}

export const QUALITY_GATE_SETUP_HINT =
  "Sätt SAJTMASKIN_PREVIEW_HOST_BASE_URL till preview-hostens root-URL så att appen kan nå verify-lanen (inte /preview). Använd SAJTMASKIN_PREVIEW_HOST_API_KEY om preview-host kräver auth.";

/**
 * Quality-gate commands run on preview-host's verify-lane.
 *
 * Every command resolves from the exported project's node_modules. The VM
 * classifies lint warnings as Advisory and lint errors as Blocker; it never
 * downloads a missing tool during verification.
 */
export const QUALITY_GATE_COMMANDS: Record<QualityGateCheck, string> = {
  typecheck: "node ./node_modules/typescript/bin/tsc --noEmit",
  lint: "node ./node_modules/eslint/bin/eslint.js . --format stylish --no-color",
  build: "node ./node_modules/next/dist/bin/next build",
};

function jsconfigTypecheckIntent(path: string, content: string): "none" | "requested" | "unknown" {
  const { config, error } = parseConfigFileTextToJson(path, content);
  if (error || !config || typeof config !== "object" || Array.isArray(config)) return "unknown";
  return config.compilerOptions?.checkJs === true || "extends" in config ? "requested" : "none";
}

function filesForVerifyWorkspace(
  filesJson: Record<string, string>,
  checks: readonly QualityGateCheck[],
): Record<string, string> {
  const jsconfig = filesJson["jsconfig.json"];
  if (!checks.includes("typecheck") || "tsconfig.json" in filesJson || !jsconfig ||
    jsconfigTypecheckIntent("jsconfig.json", jsconfig) !== "requested") {
    return filesJson;
  }
  const pkg = parsePackageJsonRecord(filesJson["package.json"] ?? "");
  const dependencies = {
    ...(pkg?.dependencies as Record<string, unknown>),
    ...(pkg?.devDependencies as Record<string, unknown>),
  };
  if (typeof dependencies.typescript !== "string" || !dependencies.typescript.trim()) return filesJson;

  // The host's plain `tsc --noEmit` only discovers tsconfig.json. Point it at
  // the authored JS config in the disposable verify workspace.
  return { ...filesJson, "tsconfig.json": JSON.stringify({ extends: "./jsconfig.json" }) };
}

export function resolveProjectQualityGateChecks(
  checks: readonly QualityGateCheck[],
  filesJson: Record<string, string>,
): readonly QualityGateCheck[] {
  if (!checks.includes("typecheck") || !filesJson["package.json"]) return checks;

  const pkg = parsePackageJsonRecord(filesJson["package.json"]);
  const dependencies = {
    ...(pkg?.dependencies as Record<string, unknown>),
    ...(pkg?.devDependencies as Record<string, unknown>),
    ...(pkg?.peerDependencies as Record<string, unknown>),
    ...(pkg?.optionalDependencies as Record<string, unknown>),
  };
  if (typeof dependencies.next !== "string" || !dependencies.next.trim() || "typescript" in dependencies) {
    return checks;
  }
  const scripts = pkg?.scripts;
  if (scripts && typeof scripts === "object" && (
    "typecheck" in scripts || "type-check" in scripts ||
    Object.values(scripts).some((script) => typeof script === "string" && /\btsc\b/.test(script))
  )) return checks;

  const files = Object.entries(filesJson);
  const hasJavaScriptRoutes = files.some(([path]) =>
    /^(?:src\/)?(?:app\/(?:.*\/)?(?:page|layout|route)|pages\/.+)\.jsx?$/.test(path),
  );
  const hasTypeScriptIntent = files.some(([path, content]) =>
    /\.(?:tsx?|mts|cts)$/i.test(path) ||
    /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i.test(path) ||
    (/(?:^|\/)jsconfig\.json$/i.test(path) && jsconfigTypecheckIntent(path, content) !== "none") ||
    (/^next\.config\.(?:mjs|cjs|js)$/.test(path) && /\btsconfigPath\b/.test(content)) ||
    (/\.(?:jsx?|mjs|cjs)$/i.test(path) && /@ts-check\b/.test(content)),
  );
  if (!hasJavaScriptRoutes || hasTypeScriptIntent) return checks;

  // The host can compile JavaScript and report real syntax, bundling and
  // environment failures. Keep its actual build receipt and run it only once.
  return checks.includes("build")
    ? [...new Set(checks.filter((check) => check !== "typecheck"))]
    : [...new Set(checks.map((check) => check === "typecheck" ? "build" : check))];
}

/**
 * Requested canonical checks that the verify lane never reported back.
 * Non-canonical entries are ignored: only checks with a gate command
 * ({@link QUALITY_GATE_COMMANDS}) are ones the lane is expected to run.
 */
function missingRequestedChecks(
  requested: readonly QualityGateCheck[],
  results: readonly QualityGateCheckResult[],
): QualityGateCheck[] {
  const returned = new Set(results.map((result) => result.check));
  return [...new Set(requested)].filter(
    (check) =>
      Object.prototype.hasOwnProperty.call(QUALITY_GATE_COMMANDS, check) &&
      !returned.has(check),
  );
}

function isSafeRelativePath(filePath: string): boolean {
  if (!filePath || filePath.includes("\0")) return false;
  if (filePath.startsWith("/") || filePath.startsWith("\\")) return false;
  // Segment-based traversal check + route-convention charset (Codex P1 on
  // PR #396): the old substring/charset combo silently dropped dynamic
  // route files (`[slug]`, `[...slug]`, `(group)`) from the verify-lane
  // file set, so the quality gate could pass without checking the routes
  // that actually run in preview.
  if (hasTraversalSegment(filePath)) return false;
  return /^[A-Za-z0-9._/@[\]()-]+$/.test(filePath);
}

export function isQualityGateConfigured(): boolean {
  return Boolean(getPreviewHostBaseUrl());
}

/**
 * Env kill-switch for the automatic F2 design-preview quality gate
 * (RenderGate) — the ~5-7s "verifying" post-check spinner that appears after a
 * new version renders. When `SAJTMASKIN_DISABLE_QUALITY_GATE` is affirmative
 * ("1"/"true"/…), `runVersionQualityGateUnderLease` (server postcheck chain
 * and the `POST /quality-gate` route) short-circuits for the F2 lane: it skips
 * `markVersionVerifying` (so no spinner), promotion and the superseded
 * mutation, and leaves the version state UNTOUCHED — no `passed` write (Codex
 * P1 on #573: a skipped gate must never read as verified; a pending F2 design
 * row already reads as `design_ready`). The chain still runs one log-only
 * typecheck (`runBackgroundDesignTypecheck`) for the publish lock. Server-verify,
 * repair gates and the F3 integrations ReleaseGate ("Bygg integrationer") are
 * NEVER disabled here. Default off.
 */
export function isQualityGateDisabledByEnv(): boolean {
  return isAffirmativeEnvValue(getServerEnv().SAJTMASKIN_DISABLE_QUALITY_GATE);
}

export function exportableToQualityGateFiles(files: CodeFile[]): QualityGateFileLike[] {
  return files
    .filter((file) => file.content != null && isSafeRelativePath(file.path))
    .map((file) => ({ name: file.path, content: file.content as string }));
}

export async function runQualityGateChecks(params: {
  chatId: string;
  versionId: string;
  files: QualityGateFileLike[];
  checks: readonly QualityGateCheck[];
  /**
   * Optional ABSOLUTE deadline (ms) by which the verify must have aborted,
   * threaded down to `runPreviewHostQualityGate`. Lets the budget-aware
   * manual-repair final gate bound the verify so it aborts before the route's
   * `maxDuration` (Codex P1 #286). Undefined = static `VERIFY_TIMEOUT_MS`
   * (back-compat).
   */
  verifyDeadlineEpochMs?: number;
}): Promise<{
  results: QualityGateCheckResult[];
  verifyLaneDurationMs: number;
  firstFailureCheck: string | null;
  jobStartedAt: string | null;
  jobFinishedAt: string | null;
}> {
  if (!isQualityGateConfigured()) {
    throw new QualityGateNotConfiguredError();
  }

  const filesJson = Object.fromEntries(
    params.files
      .filter((file) => file.content != null && isSafeRelativePath(file.name))
      .map((file) => [file.name, file.content]),
  );
  // An omitted or duplicate file can change how a project should be checked.
  const checks = Object.keys(filesJson).length === params.files.length
    ? resolveProjectQualityGateChecks(params.checks, filesJson)
    : params.checks;

  const verify = await runPreviewHostQualityGate({
    chatId: params.chatId,
    versionId: params.versionId,
    filesJson: filesForVerifyWorkspace(filesJson, checks),
    checks,
    verifyDeadlineEpochMs: params.verifyDeadlineEpochMs,
  });

  if (!verify.ok) {
    // `verify.ok === false` always means the gate could NOT run (unreachable
    // host / network / timeout / HTTP error / disk-full) — never "the code
    // failed a check" (those return `ok:true` with `passed:false` rows). Throw a
    // typed, retryable error so the route can avoid a false-RED `failed` verdict
    // + hard 500 and instead surface a retryable infra signal.
    throw new QualityGateUnavailableError(verify.message, verify.retryable);
  }

  // Completeness (M#gs8): an `ok:true` response that silently dropped a
  // requested check would otherwise read as a green RenderGate/ReleaseGate —
  // every returned row can be `passed` while `typecheck` or `build` never ran.
  // Only applied while nothing failed: the verify lane legitimately stops early
  // on a failed install, and that response must keep its (repairable) failure
  // verdict instead of turning into an infra error. Not retryable: the lane
  // answered, so an immediate retry against the same host returns the same
  // incomplete answer.
  if (!verify.results.some((result) => !result.passed)) {
    const missing = missingRequestedChecks(checks, verify.results);
    if (missing.length > 0) {
      throw new QualityGateUnavailableError(
        `Quality gate returned an incomplete result: ${missing.join(", ")} missing from the verify response.`,
        false,
      );
    }
  }

  // Proven-harmless typecheck noise (stale generated `routes.d.ts` TS1005 in
  // the verify workspace) is folded into a pass HERE, on the single path every
  // gate caller shares, so the client route, server-verify and post-repair
  // never disagree on whether such a run failed. Next `.next/types/app/**`
  // route/props/export validators stay failures. `firstFailureCheck` follows
  // the normalized rows.
  const results = verify.results.map((result) => normalizeTypecheckResult(result));
  const firstFailureCheck =
    verify.firstFailureCheck !== null &&
    results.some((result) => result.check === verify.firstFailureCheck && !result.passed)
      ? verify.firstFailureCheck
      : (results.find((result) => !result.passed)?.check ?? null);

  return {
    results,
    verifyLaneDurationMs: verify.durationMs,
    firstFailureCheck,
    jobStartedAt: verify.jobStartedAt,
    jobFinishedAt: verify.jobFinishedAt,
  };
}

/**
 * Green only when the returned rows are non-empty and all `passed`. Response
 * COMPLETENESS (every requested check actually reported back) is enforced
 * upstream in {@link runQualityGateChecks}, which turns an incomplete verify
 * response into a `QualityGateUnavailableError` before any caller can read it
 * as a pass.
 */
export function qualityGateAllPassed(results: QualityGateCheckResult[]): boolean {
  return results.length > 0 && results.every((result) => result.passed);
}

export function resolveRepairQualityGateChecks(
  checks?: readonly QualityGateCheck[],
): readonly QualityGateCheck[] {
  return Array.isArray(checks) && checks.length > 0 ? checks : DESIGN_PREVIEW_QUALITY_GATE_CHECKS;
}

const MAX_GATE_DETAIL_LENGTH = 200;

/**
 * First meaningful (non-empty, trimmed) line of a check's raw output, capped to
 * keep failure summaries short. Lets callers surface the concrete error (e.g.
 * the tsc `Cannot find name 'X'` line) instead of only the check name.
 */
export function firstGateOutputLine(
  output: string | null | undefined,
  maxLength: number = MAX_GATE_DETAIL_LENGTH,
): string | null {
  if (!output) return null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    return line.length > maxLength ? `${line.slice(0, maxLength).trimEnd()}...` : line;
  }
  return null;
}

export function describeQualityGateVerification(
  results: QualityGateCheckResult[],
): string {
  if (qualityGateAllPassed(results)) {
    return "Automatic verification passed.";
  }

  if (results.length === 0) {
    return "Automatic verification could not run because no checks executed.";
  }

  const failedResults = results.filter((result) => !result.passed);
  const summary = `Automatic verification failed: ${failedResults
    .map((result) => result.check)
    .join(", ")}.`;

  // Append the concrete first error line from the failed check so the message
  // is actionable (e.g. the tsc error text) instead of just the check name.
  const firstDetail = failedResults
    .map((result) => firstGateOutputLine(result.output))
    .find((line): line is string => line !== null);

  return firstDetail ? `${summary} ${firstDetail}` : summary;
}

export function maybeAnalyzeVisualQAForPassedExportable(params: {
  exportable: CodeFile[];
  results: QualityGateCheckResult[] | null | undefined;
  onError?: (error: unknown) => void;
}): VisualQAResult | undefined {
  if (!params.results || !isVisualQAEnabled() || !qualityGateAllPassed(params.results)) {
    return undefined;
  }

  try {
    const files = exportableToQualityGateFiles(params.exportable);
    return analyzeVisualQuality(
      files.map((file) => ({ path: file.name, content: file.content })),
    );
  } catch (error) {
    params.onError?.(error);
    return undefined;
  }
}

export async function runQualityGateOnExportable(params: {
  chatId: string;
  versionId: string;
  exportable: CodeFile[];
  checks?: readonly QualityGateCheck[];
  /** Optional absolute verify abort deadline (ms); see `runQualityGateChecks`. */
  verifyDeadlineEpochMs?: number;
}): Promise<{
  results: QualityGateCheckResult[];
  verifyLaneDurationMs: number;
  firstFailureCheck: string | null;
  jobStartedAt: string | null;
  jobFinishedAt: string | null;
} | null> {
  if (!isQualityGateConfigured()) return null;
  const files = params.exportable.map(({ path, content }) => ({ name: path, content }));
  return runQualityGateChecks({
    chatId: params.chatId,
    versionId: params.versionId,
    files,
    checks: params.checks ?? DESIGN_PREVIEW_QUALITY_GATE_CHECKS,
    verifyDeadlineEpochMs: params.verifyDeadlineEpochMs,
  });
}

export type PostRepairGateDecision =
  | {
      promote: true;
      results: QualityGateCheckResult[];
      verifyLaneDurationMs: number;
      firstFailureCheck: string | null;
      jobStartedAt: string | null;
      jobFinishedAt: string | null;
    }
  | {
      promote: false;
      results: QualityGateCheckResult[] | null;
      verifyLaneDurationMs: number;
      firstFailureCheck: string | null;
      jobStartedAt: string | null;
      jobFinishedAt: string | null;
    };

export async function shouldPromoteAfterRepair(params: {
  chatId: string;
  versionId: string;
  exportable: CodeFile[];
  hadQualityGateFailures: boolean;
  checks?: readonly QualityGateCheck[];
  /**
   * Optional ABSOLUTE deadline (ms) by which the verify must have aborted. The
   * manual-repair final gate passes a budget-derived value so a late verify
   * aborts before the route's `maxDuration` and the lease is always released
   * (Codex P1 #286). Server-verify threads the same option from the
   * repair-loop final gate. Undefined = static verify timeout (back-compat).
   */
  verifyDeadlineEpochMs?: number;
}): Promise<PostRepairGateDecision> {
  const repairChecks = resolveRepairQualityGateChecks(params.checks);
  const gate = await runQualityGateOnExportable({
    chatId: params.chatId,
    versionId: params.versionId,
    exportable: params.exportable,
    checks: repairChecks,
    verifyDeadlineEpochMs: params.verifyDeadlineEpochMs,
  });
  if (!gate) {
    // Verify lane unavailable (quality gate not configured): we cannot prove the
    // repaired files are clean, so NEVER treat an unverified repair as green.
    // Previously the no-prior-failures branch returned `promote:true` with EMPTY
    // `results`, which read as a pass even though nothing was verified — a
    // false-green (B08). Fail closed in both cases (`results:null`, not `[]`, so
    // `qualityGateAllPassed` can never see it as a passing run).
    return {
      promote: false,
      results: null,
      verifyLaneDurationMs: 0,
      firstFailureCheck: null,
      jobStartedAt: null,
      jobFinishedAt: null,
    };
  }
  if (!qualityGateAllPassed(gate.results)) {
    return {
      promote: false,
      results: gate.results,
      verifyLaneDurationMs: gate.verifyLaneDurationMs,
      firstFailureCheck: gate.firstFailureCheck,
      jobStartedAt: gate.jobStartedAt,
      jobFinishedAt: gate.jobFinishedAt,
    };
  }
  return {
    promote: true,
    results: gate.results,
    verifyLaneDurationMs: gate.verifyLaneDurationMs,
    firstFailureCheck: gate.firstFailureCheck,
    jobStartedAt: gate.jobStartedAt,
    jobFinishedAt: gate.jobFinishedAt,
  };
}
