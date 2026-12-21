import path from "node:path";
import { runAutoFix } from "@/lib/gen/autofix/pipeline";
import type { FixerResult } from "@/lib/gen/autofix/llm-fixer";
import {
  runLlmRepairGate,
  type LlmRepairConfig,
  type RepairLedger,
} from "@/lib/gen/autofix/llm-repair-gate";
import { countByFixer } from "@/lib/gen/autofix/types";
import { devLogAppend } from "@/lib/logging/dev-log";
import { appendErrorLogEvent } from "@/lib/logging/error-log-rag";
import {
  FIX_LESSON_REPAIR_LOOP_DETERMINISTIC,
  repairLoopLlmFixLesson,
} from "@/lib/logging/error-log-fix-lessons";
import { runDeterministicImportRepair } from "@/lib/gen/autofix/deterministic-import-repair";
import type { PreviewLifecycleStage } from "@/lib/gen/build-spec";
import type { RecurringFailurePattern } from "@/lib/gen/autofix/fixer-prompt";
import { parseCodeProject, serializeCodeProject } from "@/lib/gen/parser";
import { isNonTextContentFile, nonTextFileView } from "@/lib/gen/context/file-context-builder";
import {
  AUTOFIX_MAX_OUTPUT_TOKENS,
  FINAL_GATE_MIN_FLOOR_MS,
  FINAL_GATE_RELEASE_MARGIN_MS,
} from "@/lib/gen/defaults";
import { buildLintRepairContextLines } from "./lint-output";
import { buildAiSdkV6RepairHint } from "./ai-sdk-v6-repair-hint";
import {
  isRepairBudgetExhausted,
  resolveFinalGateVerifyBudget,
  resolveServerRepairEarlyStopReason,
} from "./server-repair-policy";
import { collectRepairBlockers, introducedRepairBlockers } from "./repair-blockers";
import type { ReasoningEffort, ReasoningMode } from "@/lib/gen/engine";
import type { ServerRepairBudgetTarget, ServerRepairBudgetSnapshot } from "@/lib/db/services/server-repair-budget";
import type { OurCostGuardRefusal } from "@/lib/db/services/our-cost-guard";

export type RepairMethod = "deterministic" | "llm";

export type RepairEarlyStopReason =
  | "fixer_noop"
  | "no_improvement"
  | "time_budget_exceeded"
  | "superseded"
  | "blocker_regression"
  | "blocker_unresolved"
  | null;
import type { RepairFailedOutput } from "./repair-loop/diagnostics-parser";
import {
  buildStructuredOriginDiagnostics,
  parseDiagnosticsFromFailure,
  parseFilesFromErrorLines,
  toPosixPath,
  uniqueContextLines,
} from "./repair-loop/diagnostics-parser";

export type RepairErrorManifestDiagnostic = {
  source: string;
  line: number | null;
  column: number | null;
  message: string;
};

export type RepairErrorManifestEntry = {
  file: string;
  importedByCount: number;
  dependsOn: string[];
  diagnostics: RepairErrorManifestDiagnostic[];
};

export type RepairErrorManifest = RepairErrorManifestEntry[];

export type RepairAttemptResult<TPayload = unknown> = {
  promoted: boolean;
  /** Caller-owned terminal/no-op outcome: stop without another LLM or gate attempt. */
  stop?: true;
  payload?: TPayload;
  /** The gate ran and refused the code itself (a failure that is not advisory and not our tooling's). */
  codeRefused?: true;
};

/**
 * Whether the loop's own checks reproduced the failure before any fixer call
 * (samordnarens beslut 2026-12-14, SM-199 follow-up): `reproduced` when the
 * code has esbuild syntax errors or the deterministic gate refused it,
 * `not_reproduced` when that gate passed the unchanged code, `undecided`
 * otherwise (the gate could not run, refused only on our tooling, or the
 * deterministic pass changed the code before it passed).
 */
export type RepairCodeCheck = "reproduced" | "not_reproduced" | "undecided";

export type RunRepairLoopResult<TPayload = unknown> = {
  promoted: boolean;
  /** The caller explicitly stopped the loop after a promotion attempt. */
  stopped?: true;
  method: RepairMethod | null;
  payload?: TPayload;
  llmPasses: number;
  earlyStopReason: RepairEarlyStopReason;
  remainingErrors: number;
  improvedSyntax: boolean;
  noContext: boolean;
  errorManifest: RepairErrorManifest;
  /** See {@link RepairCodeCheck}. */
  codeCheck?: RepairCodeCheck;
  /**
   * The loop stopped without a repair because a fixer call failed at the
   * provider or in our infrastructure (`FixerResult.providerFault`).
   */
  fixerProviderFault?: true;
  /**
   * Blocking preflight findings a repair pass created that did not exist
   * before it. Set only when the pass was rolled back
   * (`earlyStopReason: "blocker_regression"`).
   */
  introducedBlockers?: string[];
  /** Blocking findings still present after two repair rounds. */
  unresolvedBlockers?: string[];
  /**
   * PR E: the caller's guard on runs at our cost refused the fixer
   * ({@link RunRepairLoopParams.beforeFixer}); no fixer call was made.
   */
  ourCostGuard?: OurCostGuardRefusal;
};

export type RunRepairLoopParams<TPayload = unknown> = {
  initialContent: string;
  /**
   * Owning chat id — used only for dev-log telemetry of the deterministic
   * import-repair pre-pass. Optional so non-chat callers (eval) can omit it.
   */
  chatId?: string;
  /**
   * Version preview policy (F2 `"design"` / F3 `"integrations"`). Gates the
   * deterministic import-repair: tier-3 backend SDK imports are only
   * (re)introduced in F3. Omitted → treated as F2-safe (never adds tier-3).
   */
  stage?: PreviewLifecycleStage;
  /**
   * Deny-listed SDK modules the version under repair already imports
   * (`collectBuiltTier3SdkModules(<saved version files>)`). The saved version
   * has been through finalize, where the Design SDK guard removed every
   * tier-3 import the base version had not built, so what is left is built
   * integration wiring. Threaded into every mechanical `runAutoFix` pass so a
   * repair of a Design follow-up on an integration version keeps Stripe/Clerk
   * instead of stripping them. Omitted → nothing built (guard strips all).
   */
  builtSdkModules?: readonly string[];
  /**
   * True for verbatim imported repos (v0 template / ZIP). Threaded into the
   * deterministic prepass and later mechanical `runAutoFix` calls so scoped
   * `@radix-ui/*` imports are not rewritten to `"radix-ui"`.
   */
  verbatimRepo?: boolean;
  failedOutputs: RepairFailedOutput[];
  contextLines: string[];
  maxLlmPasses: number;
  llmTimeoutMs: number;
  llmRetryTimeoutMs?: number;
  fixerModel?: string;
  fixerThinking?: boolean;
  fixerReasoningEffort?: ReasoningEffort;
  fixerReasoningMode?: ReasoningMode;
  fixerMaxTokens?: number;
  // Återkommande felmönster från tidigare runs i samma chat-session.
  // Anroparen läser via `readRecurringPatternsForChat(chatId)` (i
  // `@/lib/logging/generation-log-writer`) och skickar in dem så LLM-fixern
  // får signal att INTE upprepa fixar som redan misslyckats.
  recurringPatterns?: RecurringFailurePattern[];
  onAttemptPromotion: (
    projectContent: string,
    method: RepairMethod,
    /**
     * Per-attempt options. The final LLM gate passes an absolute
     * `verifyDeadlineEpochMs` so the preview-host verify aborts before the
     * route's `maxDuration` (Codex P1 #286). Omitted for the early deterministic
     * promotion and for callers that don't bound the loop (back-compat).
     */
    options?: { verifyDeadlineEpochMs?: number },
  ) => Promise<RepairAttemptResult<TPayload>>;
  onNoContext?: () => Promise<void> | void;
  /**
   * PR E (the owner's decision 2026-12-14): called once, after the check
   * before the fixer (`codeCheck`) and before the first fixer pass. A caller
   * whose fixer would run at our cost asks the internal guard
   * (`our-cost-guard.ts`); a refusal ends the loop without a fixer call
   * (`ourCostGuard` in the result). Not called when no fixer pass is left.
   */
  beforeFixer?: (signal: { codeCheck: RepairCodeCheck }) => Promise<OurCostGuardRefusal | null>;
  /**
   * Called at the start of every LLM pass (before the slow fixer call). Lets a
   * caller renew its distributed lease (Plan C / Codex P2) so a multi-pass
   * repair that runs past the lease TTL never loses ownership mid-loop — which
   * would otherwise make the lease-conditioned save silently no-op.
   */
  onBeforePass?: (passIndex: number) => Promise<void> | void;
  hasActionableErrorContext?: boolean;
  enableTargetedRepair?: boolean;
  targetedRepairMaxFiles?: number;
  /**
   * Absolute `Date.now()`-based deadline after which the loop must not START a
   * new LLM fixer pass or the final preview-host verify. Lets a caller bound the
   * loop to its route's static `maxDuration` so a multi-pass repair winds down
   * gracefully (`earlyStopReason = "time_budget_exceeded"`) and releases its
   * lease, instead of being hard-killed by the platform mid-pass / mid-DB-write
   * (#284 follow-up). Undefined = no wall-clock bound (back-compat).
   */
  repairDeadlineEpochMs?: number;
  /**
   * Fas 3 (RepairGate): shared `RepairLedger` so the loop's fixer calls dedupe
   * against LLM repairs already attempted in other lanes of the same run
   * (finalize warm-tsc/syntax/verifier). Omitted → no dedupe (a fresh ledger
   * per call would be a no-op since every pass mutates content).
   */
  repairLedger?: RepairLedger;
  /**
   * Fas 3 (RepairGate): stable scope for ledger keys. Must MATCH the finalize
   * run's `repairScopeId` when the ledger is handed over from finalize, so
   * identical content+diagnostics collide across lanes. Falls back to chatId
   * inside the gate when omitted.
   */
  repairScopeId?: string;
  /** Automatic server calls only; manual/eval retain their existing explicit policy. */
  serverRepairBudget?: { target: ServerRepairBudgetTarget; consumed: ServerRepairBudgetSnapshot["consumed"] };
  /**
   * Fas 3 (base-aware tidig abort): checked at the start of every LLM pass and
   * again before the final verify gate. Return `true` when the version being
   * repaired is superseded (a newer version exists, or its `files_json`
   * advanced past the snapshot this repair is based on) — the loop then stops
   * with `earlyStopReason: "superseded"` instead of finishing work whose
   * result would be discarded by the base-bound save anyway.
   */
  shouldAbortSuperseded?: () => Promise<boolean> | boolean;
  /**
   * C3: start/end (+ durationMs) for an LLM pass. Caller persists to
   * `engine_version_error_logs` so an isolate kill still leaves the start row.
   */
  onPhaseSignal?: (event: {
    phase: "llm_pass" | "preview_verify";
    event: "start" | "end";
    passIndex?: number;
    durationMs?: number;
    startedAt?: string;
    finishedAt?: string;
  }) => Promise<void> | void;
};

type TargetedRepairBundle = {
  contentForFixer: string;
  requiredFiles: string[];
  mergeBack: (fixerContent: string) => string;
};

async function withOptionalLlmPhaseSignal<T>(
  onPhaseSignal: RunRepairLoopParams["onPhaseSignal"],
  passIndex: number,
  fn: () => Promise<T>,
): Promise<T> {
  if (!onPhaseSignal) return fn();
  const startedAt = new Date().toISOString();
  await Promise.resolve(
    onPhaseSignal({ phase: "llm_pass", event: "start", passIndex, startedAt }),
  ).catch(() => undefined);
  const t0 = Date.now();
  try {
    return await fn();
  } finally {
    await Promise.resolve(
      onPhaseSignal({
        phase: "llm_pass",
        event: "end",
        passIndex,
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - t0,
      }),
    ).catch(() => undefined);
  }
}

function buildImportGraph(content: string): {
  dependsOn: Map<string, Set<string>>;
  importedBy: Map<string, Set<string>>;
} {
  const project = parseCodeProject(content);
  const byPath = new Map(project.files.map((file) => [toPosixPath(file.path), file.content]));
  const knownFiles = new Set(byPath.keys());
  const dependsOn = new Map<string, Set<string>>();
  const importedBy = new Map<string, Set<string>>();
  const importRe = /from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;

  for (const [filePath, fileContent] of byPath.entries()) {
    const dependencies = new Set<string>();
    for (const match of fileContent.matchAll(importRe)) {
      const importPath = (match[1] || match[2] || "").trim();
      if (!importPath) continue;
      const resolved = resolveImportPath(filePath, importPath, knownFiles);
      if (!resolved) continue;
      const normalizedResolved = toPosixPath(resolved);
      dependencies.add(normalizedResolved);
      if (!importedBy.has(normalizedResolved)) {
        importedBy.set(normalizedResolved, new Set());
      }
      importedBy.get(normalizedResolved)!.add(filePath);
    }
    dependsOn.set(filePath, dependencies);
  }

  return { dependsOn, importedBy };
}

function sortManifestByDependencyPriority(manifest: RepairErrorManifest): RepairErrorManifest {
  return [...manifest].sort((a, b) => {
    if (b.importedByCount !== a.importedByCount) {
      return b.importedByCount - a.importedByCount;
    }
    if (b.dependsOn.length !== a.dependsOn.length) {
      return b.dependsOn.length - a.dependsOn.length;
    }
    return a.file.localeCompare(b.file);
  });
}

function buildRepairErrorManifest(params: {
  failedOutputs: RepairFailedOutput[];
  syntaxErrors: Array<{ file: string; line: number; column: number; message: string }>;
  projectContent?: string;
}): RepairErrorManifest {
  const diagnosticsByFile = new Map<string, RepairErrorManifestDiagnostic[]>();
  const graph = params.projectContent
    ? buildImportGraph(params.projectContent)
    : { dependsOn: new Map<string, Set<string>>(), importedBy: new Map<string, Set<string>>() };
  const { dependsOn, importedBy } = graph;

  const pushDiagnostic = (file: string, diagnostic: RepairErrorManifestDiagnostic) => {
    const normalizedFile = toPosixPath(file);
    if (!normalizedFile) return;
    if (!diagnosticsByFile.has(normalizedFile)) {
      diagnosticsByFile.set(normalizedFile, []);
    }
    diagnosticsByFile.get(normalizedFile)!.push(diagnostic);
  };

  for (const failure of params.failedOutputs) {
    const diagnostics = parseDiagnosticsFromFailure(failure);
    for (const diagnostic of diagnostics) {
      pushDiagnostic(diagnostic.file, {
        source: diagnostic.source,
        line: diagnostic.line,
        column: diagnostic.column,
        message: diagnostic.message,
      });
    }
  }

  for (const syntaxError of params.syntaxErrors) {
    if (!syntaxError.file || syntaxError.file === "__pipeline__") continue;
    pushDiagnostic(syntaxError.file, {
      source: "syntax",
      line: Number.isFinite(syntaxError.line) ? syntaxError.line : null,
      column: Number.isFinite(syntaxError.column) ? syntaxError.column : null,
      message: syntaxError.message,
    });
  }

  const entries: RepairErrorManifest = [];
  for (const [file, diagnostics] of diagnosticsByFile.entries()) {
    const uniqueDiagnostics = uniqueContextLines(
      diagnostics.map((diag) => {
        const location =
          diag.line !== null && diag.column !== null
            ? `${diag.line}:${diag.column}`
            : diag.line !== null
              ? `${diag.line}`
              : "n/a";
        return `${diag.source}|${location}|${diag.message}`;
      }),
      32,
    ).map((serialized) => {
      const [source = "unknown", location = "n/a", ...rest] = serialized.split("|");
      const [lineRaw, columnRaw] = location.split(":");
      const line = lineRaw && lineRaw !== "n/a" ? Number.parseInt(lineRaw, 10) : null;
      const column = columnRaw ? Number.parseInt(columnRaw, 10) : null;
      return {
        source,
        line: Number.isFinite(line as number) ? (line as number) : null,
        column: Number.isFinite(column as number) ? (column as number) : null,
        message: rest.join("|"),
      } satisfies RepairErrorManifestDiagnostic;
    });

    entries.push({
      file,
      importedByCount: importedBy.get(file)?.size ?? 0,
      dependsOn: [...(dependsOn.get(file) ?? new Set<string>())].sort(),
      diagnostics: uniqueDiagnostics,
    });
  }

  return sortManifestByDependencyPriority(entries);
}

function buildErrorManifestContextLines(manifest: RepairErrorManifest): string[] {
  const lines: string[] = [];
  for (const entry of manifest) {
    const dependencyLabel =
      entry.dependsOn.length > 0
        ? `${entry.dependsOn.length} dependencies`
        : "no local dependencies";
    lines.push(
      `File: ${entry.file} (imported by ${entry.importedByCount} files, ${dependencyLabel})`,
    );
    const diagnostics = entry.diagnostics.slice(0, 8);
    for (const diagnostic of diagnostics) {
      const location =
        diagnostic.line !== null && diagnostic.column !== null
          ? `line ${diagnostic.line}, col ${diagnostic.column}`
          : diagnostic.line !== null
            ? `line ${diagnostic.line}`
            : "line ?";
      lines.push(`  - [${diagnostic.source}] ${location}: ${diagnostic.message}`);
    }
    if (entry.diagnostics.length > diagnostics.length) {
      lines.push(
        `  - ... ${entry.diagnostics.length - diagnostics.length} additional diagnostics omitted.`,
      );
    }
  }
  return lines;
}

function resolveImportPath(
  importerPath: string,
  importPath: string,
  knownFiles: Set<string>,
): string | null {
  if (importPath.startsWith("@/")) {
    const aliasResolved = `src/${importPath.slice(2)}`;
    if (knownFiles.has(aliasResolved)) return aliasResolved;
    const aliasExtCandidates = [
      ".ts",
      ".tsx",
      ".js",
      ".jsx",
      ".json",
      ".css",
      "/index.ts",
      "/index.tsx",
      "/index.js",
      "/index.jsx",
    ];
    for (const ext of aliasExtCandidates) {
      const candidate = `${aliasResolved}${ext}`;
      if (knownFiles.has(candidate)) return candidate;
    }
  }
  if (!importPath.startsWith(".")) return null;

  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importerPath), importPath));
  if (knownFiles.has(base)) return base;

  const extCandidates = [
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".json",
    ".css",
    "/index.ts",
    "/index.tsx",
    "/index.js",
    "/index.jsx",
  ];
  for (const ext of extCandidates) {
    const candidate = `${base}${ext}`;
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function collectImportDependencies(
  selectedFiles: string[],
  fileContents: Map<string, string>,
  knownFiles: Set<string>,
): string[] {
  const queue = [...selectedFiles];
  const seen = new Set(selectedFiles);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const content = fileContents.get(current);
    if (!content) continue;
    const importMatches = content.matchAll(
      /from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g,
    );
    for (const match of importMatches) {
      const importPath = (match[1] || match[2] || "").trim();
      if (!importPath) continue;
      const resolved = resolveImportPath(current, importPath, knownFiles);
      if (!resolved || seen.has(resolved)) continue;
      seen.add(resolved);
      queue.push(resolved);
    }
  }
  return [...seen];
}

function buildTargetedRepairBundle(params: {
  fullContent: string;
  brokenFiles: string[];
  maxFiles: number;
  whole?: boolean;
}): TargetedRepairBundle | null {
  const parsed = parseCodeProject(params.fullContent).files;
  if (parsed.length === 0) return null;
  // FOTO F3: the fixer sees a binary file as one line and never writes one.
  // Without a targeted selection the bundle is the whole project then, so the
  // fixer still gets the line and the merge-back keeps the file's bytes.
  const binary = new Set(parsed.filter(isNonTextContentFile).map((file) => file.path));

  const byPath = new Map(parsed.map((file) => [file.path, file]));
  const knownFiles = new Set(byPath.keys());
  const seed = params.brokenFiles.filter((file) => byPath.has(file));

  const withDependencies = seed.length === 0 || params.whole ? [] : collectImportDependencies(
    seed,
    new Map(parsed.map((file) => [file.path, file.content])),
    knownFiles,
  );
  const selectedPaths = withDependencies.slice(0, Math.max(1, params.maxFiles));
  const whole = selectedPaths.length === 0 || selectedPaths.length >= parsed.length;
  if (whole && binary.size === 0) return null;

  const selectedFiles = whole ? parsed : selectedPaths
    .map((pathName) => byPath.get(pathName))
    .filter((file): file is NonNullable<typeof file> => Boolean(file));
  if (selectedFiles.length === 0) return null;

  const fullFileOrder = parsed.map((file) => file.path);
  const fullFileMap = new Map(parsed.map((file) => [file.path, file]));

  return {
    contentForFixer: serializeCodeProject(selectedFiles.map((file) =>
      binary.has(file.path) ? { ...file, content: nonTextFileView(file) } : file)),
    requiredFiles: whole ? params.brokenFiles : selectedFiles.map((file) => file.path),
    mergeBack: (fixerContent: string) => {
      const fixedFiles = parseCodeProject(fixerContent).files;
      if (fixedFiles.length === 0) return params.fullContent;

      const mergedMap = new Map(fullFileMap);
      for (const fixed of fixedFiles) if (!binary.has(fixed.path)) mergedMap.set(fixed.path, fixed);

      const merged = [
        ...fullFileOrder
          .map((pathName) => mergedMap.get(pathName))
          .filter((file): file is NonNullable<typeof file> => Boolean(file)),
        ...[...mergedMap.values()].filter((file) => !fullFileOrder.includes(file.path)),
      ];
      return serializeCodeProject(merged);
    },
  };
}

export function buildRepairErrorContextLines(failedOutputs: RepairFailedOutput[]): string[] {
  const lintContext = failedOutputs.flatMap((failure) =>
    failure.check === "lint" ? buildLintRepairContextLines(failure.output) : [],
  );
  const grouped = buildGroupedRepairErrorContext(failedOutputs);
  return uniqueContextLines([...grouped.contextLines, ...lintContext], 80);
}

export function buildGroupedRepairErrorContext(
  failedOutputs: RepairFailedOutput[],
  options?: {
    syntaxErrors?: Array<{ file: string; line: number; column: number; message: string }>;
    projectContent?: string;
  },
): {
  errorManifest: RepairErrorManifest;
  contextLines: string[];
} {
  const syntaxErrors = options?.syntaxErrors ?? [];
  const errorManifest = buildRepairErrorManifest({
    failedOutputs,
    syntaxErrors,
    projectContent: options?.projectContent,
  });
  const contextLines = buildErrorManifestContextLines(errorManifest);
  return { errorManifest, contextLines };
}

/**
 * Best-effort TF-IDF error-log RAG producer coverage for `runRepairLoop`
 * outcomes. Widens the producer beyond the verifier-findings-only callsites
 * in `verifier-phase.ts` so real build/typecheck/lint quality-gate failures
 * (and whether the repair loop actually resolved them) also become RAG
 * training rows — this loop is shared by the server-verify background repair
 * AND the manual `/repair` route, so this single callsite covers both.
 * NEVER throws and never affects the loop's control flow or return value.
 */
function logRepairLoopOutcomeBestEffort(params: {
  chatId?: string;
  failedOutputs: RepairFailedOutput[];
  method: RepairMethod;
  result: "fixed" | "still-failing";
  llmPasses: number;
  model?: string | null;
}): void {
  try {
    if (params.failedOutputs.length === 0) return;
    const fixText =
      params.result === "fixed"
        ? params.method === "deterministic"
          ? FIX_LESSON_REPAIR_LOOP_DETERMINISTIC
          : repairLoopLlmFixLesson(params.llmPasses)
        : null;
    for (const failure of params.failedOutputs.slice(0, 5)) {
      appendErrorLogEvent({
        phase: "server",
        subphase: `repair-loop:${params.method}`,
        creator: "repair-loop",
        fixer: params.result === "fixed" ? `repair-loop:${params.method}` : null,
        severity: params.result === "fixed" ? "warning" : "error",
        fault: `quality-gate:${failure.check}`,
        faultText: failure.output ?? "",
        fixText,
        model: params.model ?? null,
        provider: "own-engine",
        result: params.result,
        chatId: params.chatId ?? null,
      });
    }
  } catch {
    // best-effort — must never affect the repair loop's control flow
  }
}

function resolveNonPromotedEarlyStopReason(params: {
  earlyStopReason: RepairEarlyStopReason;
  hasDeterministicProgress: boolean;
  improvedSyntax: boolean;
}): RepairEarlyStopReason {
  if (params.earlyStopReason) return params.earlyStopReason;
  // Deterministic pre-pass or syntax improvement counts as measurable
  // progress — leave reason null so callers classify gate-only failure as
  // `syntax_clean_gate_failed`, not spurious `no_improvement`.
  if (params.hasDeterministicProgress || params.improvedSyntax) return null;
  return "no_improvement";
}

export type DeterministicRepairPrepassResult = {
  content: string;
  changed: boolean;
  importRepairFixed: boolean;
  handledCodes: string[];
  fixCount: number;
};

/**
 * Mechanical repair prepass shared by the full repair loop and SM-024's
 * diagnosticOnly path: `runAutoFix` + diagnostic-driven import repair.
 * Never invokes the LLM fixer.
 */
export async function runDeterministicRepairPrepass(params: {
  initialContent: string;
  failedOutputs: RepairFailedOutput[];
  stage?: PreviewLifecycleStage;
  /** See `RunRepairLoopParams.builtSdkModules`. */
  builtSdkModules?: readonly string[];
  chatId?: string;
  /**
   * True for verbatim imported repos. Threaded into the mechanical pass so the
   * scoped-`@radix-ui/*` → unified-`"radix-ui"` rewrite stays off for a repo
   * whose own `package.json` declares only the scoped packages.
   */
  verbatimRepo?: boolean;
}): Promise<DeterministicRepairPrepassResult> {
  // Thread the version's `stage` so the F2 SDK guard
  // (`tier3-sdk-guard-fixer`) only strips tier-3 backend SDK imports in F2.
  // Without it, an F3/integrations version entering the loop with a gate
  // failure unrelated to those imports would have its valid backend SDK
  // imports (stripe / @clerk/nextjs/server / supabase) stripped here — the
  // same policy the deterministic pre-pass already honours (Codex P1).
  let content = (
    await runAutoFix(params.initialContent, {
      stage: params.stage,
      builtSdkModules: params.builtSdkModules,
      verbatimRepo: params.verbatimRepo,
    })
  ).fixedContent;

  // Deterministic, diagnostic-driven import repair (runs BEFORE the LLM fixer).
  // The quality gate that produced `failedOutputs` already ran tsc; its
  // diagnostics name the exact symbol + file for import-only failures
  // (TS2304/TS2552 missing import, TS1361/TS2693 import-type-used-as-value,
  // TS2440 import/local conflict, TS2300 duplicate identifier). Resolve those
  // mechanically and instantly so the deterministic promotion below can pass the
  // gate without a slow (~90s) LLM round-trip. Ambiguous / logic errors are left
  // for the LLM fixer. Shared implementation with the finalize warm-tsc
  // normalize pass: @/lib/gen/autofix/deterministic-import-repair.ts.
  const importRepair = runDeterministicImportRepair(
    content,
    params.failedOutputs.flatMap(parseDiagnosticsFromFailure),
    { stage: params.stage },
  );
  if (importRepair.fixed) {
    content = importRepair.content;
    devLogAppend("in-progress", {
      type: "validate.tsc.import-repair",
      chatId: params.chatId,
      handledCodes: importRepair.handledCodes,
      fixCount: importRepair.fixes.length,
      fixers: countByFixer(importRepair.fixes),
      // M#imp1 telemetry: which cannot-find codes were seen, which names
      // resolved, and why the residue stayed residual (tier3_gated /
      // ambiguous_shadcn_lucide / unknown_name / not_applied).
      cannotFindSummary: importRepair.cannotFindSummary,
    });
  } else if (importRepair.cannotFindSummary.residual.length > 0) {
    // Nothing was fixable — log the residual classification anyway so a prod
    // run where EVERY known-import candidate was gated (e.g. tier-3 SDKs in
    // an F2 lane, prod chat cc10e7de v8) is observable instead of silent.
    devLogAppend("in-progress", {
      type: "validate.tsc.import-repair",
      chatId: params.chatId,
      handledCodes: [],
      fixCount: 0,
      fixers: {},
      cannotFindSummary: importRepair.cannotFindSummary,
    });
  }

  return {
    content,
    changed: content !== params.initialContent,
    importRepairFixed: importRepair.fixed,
    handledCodes: importRepair.handledCodes,
    fixCount: importRepair.fixes.length,
  };
}

export async function runRepairLoop<TPayload = unknown>(
  params: RunRepairLoopParams<TPayload>,
): Promise<RunRepairLoopResult<TPayload>> {
  const { validateGeneratedCode } = await import("@/lib/gen/retry/validate-syntax");

  // Initial mechanical pass: repair-loop is invoked from contexts that may not
  // have already autofixed (verifier rerun, eval). Idempotent if input is
  // already clean.
  const prepass = await runDeterministicRepairPrepass({
    initialContent: params.initialContent,
    failedOutputs: params.failedOutputs,
    stage: params.stage,
    builtSdkModules: params.builtSdkModules,
    chatId: params.chatId,
    verbatimRepo: params.verbatimRepo,
  });
  let content = prepass.content;
  const importRepair = {
    fixed: prepass.importRepairFixed,
    handledCodes: prepass.handledCodes,
  };

  let syntaxResult = await validateGeneratedCode(content);
  const initialSyntaxErrorCount = syntaxResult.errors.length;
  // Gate-class failure (Task 6): the ORIGINATING failure was a quality gate
  // (typecheck/build/lint), not esbuild syntax — the content is already
  // syntax-clean yet `failedOutputs` is non-empty. Every repair candidate then
  // ties at 0 syntax errors, which breaks the `bestContent`/pass-count logic in
  // two ways handled below: (1) the fewest-errors rule would keep the ORIGINAL
  // pre-fix content and discard the LLM's real fix at the final gate (prod
  // "could not resolve after 1 attempt"), and (2) the syntax-clean break would
  // stop after a single pass. Pure-syntax repairs keep their existing behavior.
  const gateClassFailure = initialSyntaxErrorCount === 0 && params.failedOutputs.length > 0;
  let errorManifest = buildRepairErrorManifest({
    failedOutputs: params.failedOutputs,
    syntaxErrors: syntaxResult.errors,
    projectContent: content,
  });

  // Syntax errors are the code's own; otherwise the deterministic gate below
  // decides whether the failure is reproduced before any fixer call.
  let codeCheck: RepairCodeCheck = syntaxResult.valid ? "undecided" : "reproduced";
  if (syntaxResult.valid) {
    const deterministic = await params.onAttemptPromotion(content, "deterministic");
    if (deterministic.codeRefused) codeCheck = "reproduced";
    if (deterministic.stop) {
      return {
        promoted: false,
        stopped: true,
        method: "deterministic",
        payload: deterministic.payload,
        llmPasses: 0,
        earlyStopReason: null,
        remainingErrors: syntaxResult.errors.length,
        improvedSyntax: false,
        noContext: false,
        errorManifest,
        codeCheck,
      };
    }
    if (deterministic.promoted) {
      if (importRepair.fixed) {
        // Proof signal for prod analysis: the gate passed after deterministic
        // import-repair, so the LLM fixer was skipped entirely for this version.
        devLogAppend("in-progress", {
          type: "validate.tsc.import-repair.resolved",
          chatId: params.chatId,
          handledCodes: importRepair.handledCodes,
          llmSkippedBecauseResolved: true,
        });
      }
      logRepairLoopOutcomeBestEffort({
        chatId: params.chatId,
        failedOutputs: params.failedOutputs,
        method: "deterministic",
        result: "fixed",
        llmPasses: 0,
        model: params.fixerModel,
      });
      return {
        promoted: true,
        method: "deterministic",
        payload: deterministic.payload,
        llmPasses: 0,
        earlyStopReason: null,
        remainingErrors: 0,
        improvedSyntax: false,
        noContext: false,
        errorManifest,
        // The gate passed the code as it was: the failure is not in it.
        codeCheck: prepass.changed ? "undecided" : "not_reproduced",
      };
    }
  }

  const groupedContext = buildGroupedRepairErrorContext(params.failedOutputs, {
    syntaxErrors: syntaxResult.errors,
    projectContent: content,
  });
  errorManifest = groupedContext.errorManifest;
  // Task 5b: deterministic AI SDK 6 rewrite hint. Derived from the failure
  // text so a repair that hit `CoreMessage`/`maxSteps`/`textDelta` gets the
  // exact fix up front (prepended so it survives the per-pass context cap),
  // making AI-SDK drift self-healing in one pass.
  const aiSdkV6Hint = buildAiSdkV6RepairHint(
    [
      ...params.failedOutputs.map((failure) => failure.output ?? ""),
      ...groupedContext.contextLines,
      ...syntaxResult.errors.map((error) => error.message),
    ].join("\n"),
  );
  const repairContextLines = uniqueContextLines(
    [...aiSdkV6Hint, ...groupedContext.contextLines, ...params.contextLines],
    120,
  );
  const hasErrorContext =
    params.hasActionableErrorContext ??
    (params.failedOutputs.length > 0 ||
      syntaxResult.errors.length > 0 ||
      repairContextLines.length > 0);
  if (!hasErrorContext) {
    await params.onNoContext?.();
    return {
      promoted: false,
      method: null,
      llmPasses: 0,
      earlyStopReason: null,
      remainingErrors: syntaxResult.errors.length,
      improvedSyntax: false,
      noContext: true,
      errorManifest,
      codeCheck,
    };
  }

  // Baseline after deterministic pre-pass (autofix + import-repair). LLM
  // abort/partial must not discard progress measured against THIS snapshot.
  const preLlmBaselineContent = content;
  const hasDeterministicProgress = importRepair.fixed || content !== params.initialContent;

  let bestContent = content;
  let bestErrorCount = syntaxResult.errors.length;
  let llmPasses = 0;
  let earlyStopReason: RepairEarlyStopReason = null;
  let fixerDeadlineStopped = false;
  let fixerProviderFault = false;
  /** What every result after the fixer stage reports; a repair that promoted reports no provider fault. */
  const loopSignals = (promoted: boolean) => ({
    codeCheck,
    ...(!promoted && fixerProviderFault && { fixerProviderFault: true as const }),
  });
  // Blocking preflight findings per pass. A pass that trades one blocker for a
  // new one is rolled back; a blocker that survives two passes stops the loop
  // instead of buying a third identical round.
  let introducedBlockers: string[] = [];
  let unresolvedBlockers: string[] = [];
  const blockerPassCount = new Map<string, number>();

  // Fas 3 (bättre mål för repair-LLM:en): the ORIGINATING gate diagnostics
  // (tsc/build/lint) as structured `file:line:col` primary lines with the
  // TSxxxx codes preserved. Without these, a tsc-origin repair fed the model
  // only esbuild syntax output + secondary context — the model optimized
  // against the wrong signal ("0 errors remain" → gate failed anyway).
  const originPrimaryDiagnostics = buildStructuredOriginDiagnostics(params.failedOutputs);
  // Fas 3: notes about previous failed passes so pass > 0 does not repeat the
  // exact patch that already failed. Bounded to the most recent 2 passes.
  const priorAttemptNotes: string[] = [];

  // Fixer routing config for the repair gate. When the caller resolved a
  // fixer model (both production callers do), pass it through unchanged;
  // otherwise the gate resolves the default-tier fixer phase model.
  const gateConfig: LlmRepairConfig | undefined = params.fixerModel
    ? {
        fixerModel: params.fixerModel,
        thinking: params.fixerThinking,
        reasoningEffort: params.fixerReasoningEffort,
        reasoningMode: params.fixerReasoningMode,
      }
    : undefined;

  const filesFromGateOutput = parseFilesFromErrorLines(repairContextLines);
  const lastReserved = params.serverRepairBudget?.consumed.at(-1);
  // Any earlier partial's merged bytes are process-local, not in an outcome receipt.
  // Keep same-request partial retries below, but never reconstruct lost output on restart.
  if (params.serverRepairBudget?.consumed.some((attempt) => attempt.outcome === "partial")) throw new Error("Durable partial repair candidate unavailable");
  const resumeRetry = lastReserved?.slot === "primary" && lastReserved.outcome === "aborted";
  const firstPass = lastReserved ? lastReserved.passIndex + (resumeRetry ? 0 : 1) : 0;
  if (params.beforeFixer && firstPass < params.maxLlmPasses) {
    const refusal = await params.beforeFixer({ codeCheck });
    if (refusal) {
      return {
        promoted: false,
        method: null,
        llmPasses: 0,
        earlyStopReason: null,
        remainingErrors: syntaxResult.errors.length,
        improvedSyntax: false,
        noContext: false,
        errorManifest,
        codeCheck,
        ourCostGuard: refusal,
      };
    }
  }
  for (let pass = firstPass; pass < params.maxLlmPasses; pass++) {
    // Wall-clock graceful stop (#284 follow-up): never START a new LLM fixer
    // pass that can't finish (including its retry attempt) before the route's
    // static maxDuration. `pass > 0` so a repair always makes at least one
    // attempt; later passes stop gracefully so the route can fail + release its
    // lease instead of being hard-killed mid-pass — which would strand the
    // version in `repairing` and abort the finalize DB write.
    if (
      pass > 0 &&
      isRepairBudgetExhausted({
        deadlineEpochMs: params.repairDeadlineEpochMs,
        nowMs: Date.now(),
        nextStepMaxMs: params.llmTimeoutMs + (params.llmRetryTimeoutMs ?? 0),
      })
    ) {
      earlyStopReason = "time_budget_exceeded";
      break;
    }
    // Fas 3 (base-aware tidig abort): a superseded version (newer version, or
    // files_json advanced past the repair's base snapshot) makes the rest of
    // the loop dead work — the base-bound save would discard it anyway. Abort
    // before spending an LLM pass. Checked BEFORE onBeforePass so the lease is
    // not renewed for work that won't happen.
    if (await params.shouldAbortSuperseded?.()) {
      earlyStopReason = "superseded";
      break;
    }
    // Renew the distributed lease before the slow fixer call (Codex P2: a
    // multi-pass repair can exceed the lease TTL; renewing per pass keeps
    // ownership so the final lease-conditioned save isn't silently dropped).
    await params.onBeforePass?.(pass);
    if (syntaxResult.errors.length > bestErrorCount && bestErrorCount < Infinity) {
      content = bestContent;
      syntaxResult = await validateGeneratedCode(content);
    }
    const errorsBefore = syntaxResult.errors.length;
    const errorSummary = uniqueContextLines(
      [
        ...syntaxResult.errors.map(
          (error) => `${error.file}:${error.line}:${error.column} ${error.message}`,
        ),
        ...originPrimaryDiagnostics,
        ...priorAttemptNotes,
        ...repairContextLines,
      ],
      50,
    );
    const brokenFiles = [
      ...new Set([
        ...syntaxResult.errors.map((error) => error.file).filter(Boolean),
        ...filesFromGateOutput,
      ]),
    ];

    // Without targeting the bundle is the whole project, and only when it has binary files.
    const targetedBundle = buildTargetedRepairBundle({
      fullContent: content,
      brokenFiles,
      maxFiles: params.targetedRepairMaxFiles ?? 16,
      whole: params.enableTargetedRepair === false,
    });

    const contentBeforePass = content;
    const originalMaxTokens = params.fixerMaxTokens ?? AUTOFIX_MAX_OUTPUT_TOKENS;
    const reducedMaxTokens = Math.max(1, Math.floor(originalMaxTokens * 0.5));
    let fixerAttemptCount = 0;
    /** The exact string handed to the last fixer attempt — the only honest baseline for "did the model change anything". */
    let lastFixerInput: string | null = null;
    // Fas 3 (RepairGate): the loop's LLM calls go through the SAME
    // `runLlmRepairGate` as every finalize repair lane — one port, one
    // ledger. A shared ledger (threaded from finalize via the caller)
    // dedupes content+diagnostics already LLM-repaired in another lane.
    const runFixerAttempt = async (
      attemptErrors: string[],
      maxTokens: number,
      timeoutMs: number,
      bundleOverride?: TargetedRepairBundle | null,
      slot: "primary" | "retry" = "primary",
    ): Promise<FixerResult | null> => {
      const activeBundle = bundleOverride ?? targetedBundle;
      const activeFixerInput = activeBundle?.contentForFixer ?? content;
      lastFixerInput = activeFixerInput;
      const gate = await runLlmRepairGate({
        content: activeFixerInput,
        errors: attemptErrors,
        chatId: params.chatId ?? "",
        timeoutMs,
        deadlineEpochMs: params.repairDeadlineEpochMs,
        maxTokens,
        requiredFiles: activeBundle?.requiredFiles ?? brokenFiles,
        config: gateConfig,
        recurringPatterns: params.recurringPatterns ?? [],
        phase: "repair-loop",
        scopeId: params.repairScopeId,
        ledger: params.repairLedger,
        repairBudget: params.serverRepairBudget ? {
          reserve: async (identity) => {
            const { reserveServerRepairBudget } = await import("@/lib/db/services/server-repair-budget");
            const result = await reserveServerRepairBudget(params.serverRepairBudget!.target, { ...identity, passIndex: pass, slot });
            if (result.status !== "reserved") throw new Error(`Server repair reservation denied: ${result.status}`);
          },
          complete: async (identity) => {
            const { recordServerRepairBudgetOutcome } = await import("@/lib/db/services/server-repair-budget");
            if (identity.outcome === "unknown") throw new Error("Server repair outcome unknown");
            const result = await recordServerRepairBudgetOutcome(params.serverRepairBudget!.target, { ...identity, passIndex: pass, slot }, identity.outcome);
            if (result.status !== "outcome_recorded") throw new Error(`Server repair outcome denied: ${result.status}`);
          },
        } : undefined,
      });
      if (gate.stop) {
        earlyStopReason = gate.stop.reason;
        fixerDeadlineStopped = true;
        return null;
      }
      // A deduped attempt made no LLM call; keep llmPasses an honest count of
      // actual fixer invocations. A deduped result flows on as a no-op
      // (`success:false`, `partial:false`) → `fixer_noop` early stop.
      if (!gate.deduped) fixerAttemptCount++;
      return gate.result;
    };

    const mergePartialFixerOutput = async (
      result: FixerResult,
      bundle: TargetedRepairBundle | null,
    ): Promise<void> => {
      if (!result.partial || result.fixedFiles.length === 0) return;
      const fixerOutput = bundle ? bundle.mergeBack(result.fixedContent) : result.fixedContent;
      const reFixed = await runAutoFix(fixerOutput, {
        stage: params.stage,
        builtSdkModules: params.builtSdkModules,
        verbatimRepo: params.verbatimRepo,
      });
      content = reFixed.fixedContent;
      syntaxResult = await validateGeneratedCode(content);
      if (syntaxResult.errors.length < bestErrorCount) {
        bestErrorCount = syntaxResult.errors.length;
        bestContent = content;
      }
    };

    const buildRetryTargetedBundle = (result: FixerResult): TargetedRepairBundle | null => {
      if (params.enableTargetedRepair === false) return null;
      const retryBrokenFiles = [
        ...new Set([
          ...syntaxResult.errors.map((error) => error.file).filter(Boolean),
          ...result.incompleteFiles.map((entry) => entry.path),
          ...result.missingFiles,
          ...filesFromGateOutput,
        ]),
      ];
      if (retryBrokenFiles.length === 0) return null;
      return buildTargetedRepairBundle({
        fullContent: content,
        brokenFiles: retryBrokenFiles,
        maxFiles: Math.min(
          params.targetedRepairMaxFiles ?? 16,
          Math.max(1, retryBrokenFiles.length),
        ),
      });
    };

    let activeBundle: TargetedRepairBundle | null = targetedBundle;
    const fixerResult = await withOptionalLlmPhaseSignal(params.onPhaseSignal, pass, async () => {
      let result = await runFixerAttempt(
        pass === firstPass && resumeRetry ? errorSummary.slice(0, 3) : errorSummary,
        pass === firstPass && resumeRetry ? reducedMaxTokens : originalMaxTokens,
        pass === firstPass && resumeRetry ? params.llmRetryTimeoutMs ?? params.llmTimeoutMs : params.llmTimeoutMs,
        activeBundle,
        pass === firstPass && resumeRetry ? "retry" : "primary",
      );
      if (!result) return null;

      const needsTargetedRetry =
        result.aborted ||
        (result.partial &&
          !result.success &&
          (result.incompleteFiles.length > 0 || result.missingFiles.length > 0));

      if (needsTargetedRetry && !(pass === firstPass && resumeRetry)) {
        if (result.aborted) {
          devLogAppend("in-progress", {
            type: "repair_loop.llm_abort",
            chatId: params.chatId,
            pass: pass + 1,
            attempt: "primary",
            aborted: true,
            hasDeterministicProgress,
            inputFileCount: (activeBundle?.requiredFiles ?? brokenFiles).length,
            inputCharLength: (activeBundle?.contentForFixer ?? content).length,
            timeoutMs: params.llmTimeoutMs,
          });
        }
        await mergePartialFixerOutput(result, activeBundle);
        const retryBundle = buildRetryTargetedBundle(result);
        if (retryBundle) {
          activeBundle = retryBundle;
        } else if (activeBundle) {
          // Stale-bundle-skydd (bugbot HIGH, PR #380): pass-startens bundle har
          // `mergeBack`/`contentForFixer` stängda över PRE-partial-merge-
          // innehållet. Att behålla den efter `mergePartialFixerOutput` skulle
          // låta retry-mergen skriva över de accepterade partiella fixarna.
          // Bygg om SAMMA filurval mot aktuellt `content`; blir bundlen null
          // (t.ex. alla filer valda) körs retryn på hela aktuella innehållet
          // utan mergeBack — större prompt, men aldrig stale.
          activeBundle = buildTargetedRepairBundle({
            fullContent: content,
            brokenFiles: activeBundle.requiredFiles,
            maxFiles: Math.min(
              params.targetedRepairMaxFiles ?? 16,
              Math.max(1, activeBundle.requiredFiles.length),
            ),
            whole: params.enableTargetedRepair === false,
          });
        }
        result = await runFixerAttempt(
          errorSummary.slice(0, 3),
          reducedMaxTokens,
          params.llmRetryTimeoutMs ?? params.llmTimeoutMs,
          activeBundle,
          "retry",
        );
        if (!result) return null;
        if (result.aborted) {
          devLogAppend("in-progress", {
            type: "repair_loop.llm_abort",
            chatId: params.chatId,
            pass: pass + 1,
            attempt: "retry",
            aborted: true,
            hasDeterministicProgress,
            inputFileCount: (activeBundle?.requiredFiles ?? brokenFiles).length,
            inputCharLength: (activeBundle?.contentForFixer ?? content).length,
            timeoutMs: params.llmRetryTimeoutMs ?? params.llmTimeoutMs,
          });
        }
      }
      return result;
    });
    llmPasses += fixerAttemptCount;
    if (!fixerResult) break;
    const timedOut = fixerResult.aborted === true;

    if (!fixerResult.success && !fixerResult.partial) {
      // The provider or our infrastructure failed the call: our cost.
      if (fixerResult.providerFault) fixerProviderFault = true;
      // LLM produced no mergeable output. Deterministic pre-pass progress
      // (import-repair, dep-completer, etc.) still lives in `content` —
      // do NOT classify that as `no_improvement`. Fall through to the final
      // gate on `bestContent` when syntax is clean.
      if (!hasDeterministicProgress && content === preLlmBaselineContent) {
        const stopReason = resolveServerRepairEarlyStopReason({
          fixerProducedOutput: false,
          errorsBefore,
          errorsAfter: errorsBefore,
          timedOut,
        });
        earlyStopReason = stopReason === "continue" ? null : stopReason;
        break;
      }
      earlyStopReason = timedOut ? "time_budget_exceeded" : null;
      // Preserve the fewest-error snapshot invariant (VADE, PR #380): a
      // partial merge earlier in this pass can have left `content` WORSE
      // than `bestContent` — an unconditional overwrite would regress to a
      // more-broken snapshot and desync `bestContent`/`bestErrorCount`.
      // (`syntaxResult` always corresponds to `content` here: the partial-
      // merge helper revalidates, and the no-merge path leaves both as the
      // deterministic baseline that already seeded `bestContent`.)
      if (syntaxResult.errors.length < bestErrorCount) {
        bestErrorCount = syntaxResult.errors.length;
        bestContent = content;
      }
      break;
    }

    const fixerOutput = activeBundle
      ? activeBundle.mergeBack(fixerResult.fixedContent)
      : fixerResult.fixedContent;
    // post-LLM mechanical pass: normalizes the fixer output before the next
    // validate iteration. Required after every LLM pass. Carries the same
    // `stage` as the initial pass so an F3 LLM-fix that re-emits a
    // valid backend SDK import is not stripped by the F2 guard.
    const reFixed = await runAutoFix(fixerOutput, {
      stage: params.stage,
      builtSdkModules: params.builtSdkModules,
      verbatimRepo: params.verbatimRepo,
    });
    content = reFixed.fixedContent;
    syntaxResult = await validateGeneratedCode(content);

    const blockersAfterPass = collectRepairBlockers(content);
    const introduced = introducedRepairBlockers(
      collectRepairBlockers(contentBeforePass),
      blockersAfterPass,
    );
    if (introduced.length > 0) {
      introducedBlockers = introduced;
      content = contentBeforePass;
      syntaxResult = await validateGeneratedCode(content);
      earlyStopReason = "blocker_regression";
      break;
    }
    const persisting = new Set<string>();
    for (const key of blockersAfterPass) {
      const seenInPasses = (blockerPassCount.get(key) ?? 0) + 1;
      blockerPassCount.set(key, seenInPasses);
      if (seenInPasses >= 2) persisting.add(key);
    }

    const groupedAfterFix = buildGroupedRepairErrorContext(params.failedOutputs, {
      syntaxErrors: syntaxResult.errors,
      projectContent: content,
    });
    errorManifest = groupedAfterFix.errorManifest;
    // The LLM "changed something" when either the raw output differs from
    // the exact input we handed it OR the post-autofix content differs from
    // what the loop had at the top of this iteration. Either signal means the
    // model did not regurgitate the same bytes verbatim.
    //
    // Compare against `lastFixerInput`, not the merged output: with targeted
    // repair (the default) `fixerOutput` is the merged FULL project while the
    // input was a PARTIAL bundle, so the old comparison was between two
    // different formats and therefore always unequal — the `no_improvement`
    // stop was dead code and an echoing model bought another paid pass.
    const fixerEchoedInput = lastFixerInput !== null && fixerResult.fixedContent === lastFixerInput;
    const contentChanged = !fixerEchoedInput || content !== contentBeforePass;
    const stopReason = resolveServerRepairEarlyStopReason({
      fixerProducedOutput: true,
      errorsBefore,
      errorsAfter: syntaxResult.errors.length,
      timedOut: false,
      contentChanged,
      gateFailureSignals: repairContextLines.length,
    });

    if (syntaxResult.errors.length < bestErrorCount) {
      bestErrorCount = syntaxResult.errors.length;
      bestContent = content;
    } else if (gateClassFailure && syntaxResult.valid && content !== bestContent) {
      // Gate-class root-cause fix: all candidates tie at 0 syntax errors, so the
      // fewest-errors rule above never fires and the LLM's fix (in `content`)
      // would be discarded — the final gate would re-verify the ORIGINAL
      // drifted code and fail. Carry the latest edited content forward so the
      // final gate verifies the actual fix (makes AI-SDK drift self-healing
      // together with the deterministic v4→v5 hint).
      bestContent = content;
    }
    if (stopReason !== "continue") {
      if (stopReason === "no_improvement" && hasDeterministicProgress) {
        earlyStopReason = null;
        break;
      }
      earlyStopReason = stopReason;
      break;
    }
    if (persisting.size > 0) {
      unresolvedBlockers = [...persisting].sort();
      earlyStopReason = "blocker_unresolved";
      break;
    }
    // Gate-class extra pass only after the original quality-gate signal is
    // re-checked. A syntax-clean first fix used to buy another paid LLM pass
    // that claimed the origin signal still failed — without new evidence —
    // and could overwrite a correct first patch.
    if (syntaxResult.valid) {
      const canBuyAnotherPass = gateClassFailure && pass + 1 < params.maxLlmPasses;
      if (!canBuyAnotherPass) break;
      if (await params.shouldAbortSuperseded?.()) {
        earlyStopReason = "superseded";
        break;
      }
      const midGate = resolveFinalGateVerifyBudget({
        deadlineEpochMs: params.repairDeadlineEpochMs,
        nowMs: Date.now(),
        floorMs: FINAL_GATE_MIN_FLOOR_MS,
        releaseMarginMs: FINAL_GATE_RELEASE_MARGIN_MS,
      });
      if (midGate.skip) break;
      const midPromote = await params.onAttemptPromotion(content, "llm", {
        verifyDeadlineEpochMs: midGate.verifyDeadlineEpochMs,
      });
      if (midPromote.stop) {
        return {
          promoted: false,
          stopped: true,
          method: "llm",
          payload: midPromote.payload,
          llmPasses,
          earlyStopReason: null,
          remainingErrors: 0,
          improvedSyntax: 0 < initialSyntaxErrorCount,
          noContext: false,
          errorManifest: groupedAfterFix.errorManifest,
          introducedBlockers,
          unresolvedBlockers,
          ...loopSignals(false),
        };
      }
      if (midPromote.promoted) {
        logRepairLoopOutcomeBestEffort({
          chatId: params.chatId,
          failedOutputs: params.failedOutputs,
          method: "llm",
          result: "fixed",
          llmPasses,
          model: params.fixerModel,
        });
        return {
          promoted: true,
          method: "llm",
          payload: midPromote.payload,
          llmPasses,
          earlyStopReason: null,
          remainingErrors: 0,
          improvedSyntax: 0 < initialSyntaxErrorCount,
          noContext: false,
          errorManifest: groupedAfterFix.errorManifest,
          introducedBlockers,
          unresolvedBlockers,
          ...loopSignals(true),
        };
      }
      priorAttemptNotes.push(
        `[prior-attempt] pass ${pass + 1} edited ${
          fixerResult.fixedFiles.length > 0
            ? fixerResult.fixedFiles.slice(0, 6).join(", ")
            : "no files"
        } but the quality gate still failed after re-verify. Do not repeat that patch — try a different fix.`,
      );
      if (priorAttemptNotes.length > 2) priorAttemptNotes.shift();
      continue;
    }
    priorAttemptNotes.push(
      `[prior-attempt] pass ${pass + 1} edited ${
        fixerResult.fixedFiles.length > 0
          ? fixerResult.fixedFiles.slice(0, 6).join(", ")
          : "no files"
      } but the original failure is still unresolved (${syntaxResult.errors.length} syntax error(s) remain). Do not repeat that patch — try a different fix.`,
    );
    if (priorAttemptNotes.length > 2) priorAttemptNotes.shift();
  }

  const finalSyntaxResult =
    bestContent === content ? syntaxResult : await validateGeneratedCode(bestContent);
  const finalErrorManifest = buildRepairErrorManifest({
    failedOutputs: params.failedOutputs,
    syntaxErrors: finalSyntaxResult.errors,
    projectContent: bestContent,
  });
  const syntaxClean = finalSyntaxResult.errors.length === 0;
  // Wall-clock graceful stop for the FINAL preview-host verify (#284 follow-up;
  // resolves Codex P1 + Bugbot HIGH on #286). The earlier fix reserved a FULL
  // static verify timeout before starting the gate, but that reserve ≈ the whole
  // loop budget, so the gate ALWAYS skipped and a manual LLM repair never promoted
  // (Bugbot HIGH). Compute the ACTUAL remaining budget instead:
  //   - too little left (<= floor) → skip gracefully so the caller fails +
  //     releases the lease (the syntax-clean but UNVERIFIED content is not
  //     promoted), set `time_budget_exceeded`;
  //   - otherwise → RUN the verify, passing an absolute deadline so the verify's
  //     AbortSignal (derived from `deadline - now` at the fetch site) fires before
  //     the route's maxDuration even after async prep, and
  //     `finally { releaseVersionLease }` always runs (Codex P1). The fetch-site
  //     clamp keeps the timeout under the static verify cap (route-budget invariant).
  // Fas 3 (base-aware tidig abort): re-check right before the final verify.
  // A pass may have taken minutes; if the version got superseded meanwhile,
  // skip the (expensive) final gate — the base-bound save would discard the
  // result anyway. `earlyStopReason` may already be "superseded" from the
  // per-pass check above.
  if (!fixerDeadlineStopped && syntaxClean && earlyStopReason !== "superseded" && (await params.shouldAbortSuperseded?.())) {
    earlyStopReason = "superseded";
  }
  if (!fixerDeadlineStopped && syntaxClean && earlyStopReason !== "superseded") {
    const finalGate = resolveFinalGateVerifyBudget({
      deadlineEpochMs: params.repairDeadlineEpochMs,
      nowMs: Date.now(),
      floorMs: FINAL_GATE_MIN_FLOOR_MS,
      releaseMarginMs: FINAL_GATE_RELEASE_MARGIN_MS,
    });
    if (finalGate.skip) {
      earlyStopReason = "time_budget_exceeded";
    } else {
      const promoted = await params.onAttemptPromotion(bestContent, "llm", {
        verifyDeadlineEpochMs: finalGate.verifyDeadlineEpochMs,
      });
      if (!promoted.stop) {
        logRepairLoopOutcomeBestEffort({
          chatId: params.chatId,
          failedOutputs: params.failedOutputs,
          method: "llm",
          result: promoted.promoted ? "fixed" : "still-failing",
          llmPasses,
          model: params.fixerModel,
        });
      }
      return {
        promoted: promoted.promoted,
        stopped: promoted.stop,
        method: "llm",
        payload: promoted.payload,
        llmPasses,
        // M#sr0: gate-only failures (syntax clean but the quality gate still
        // fails) used to exit via the `if (syntaxResult.valid) break` above with
        // `earlyStopReason` left null, so prod saw 0/16 promoted server-repairs
        // all reporting `earlyStopReason=null` — silent. When the final gate
        // does NOT promote, surface an explicit `no_improvement` so the outcome
        // is observable and the caller can name a reason. A successful promotion
        // converged — report `null` (a gate-class second pass may have set a
        // transient `no_improvement` before the final gate promoted; that must
        // not leak out as the outcome of a SUCCESSFUL repair).
        earlyStopReason: promoted.stop || promoted.promoted
          ? null
          : resolveNonPromotedEarlyStopReason({
              earlyStopReason,
              hasDeterministicProgress,
              improvedSyntax: 0 < initialSyntaxErrorCount,
            }),
        remainingErrors: 0,
        improvedSyntax: 0 < initialSyntaxErrorCount,
        noContext: false,
        errorManifest: finalErrorManifest,
        introducedBlockers,
        unresolvedBlockers,
        ...loopSignals(promoted.promoted),
      };
    }
  }

  // Supersession and a pre-invocation deadline STOP are not real model
  // failures; never publish a still-failing repair lesson for either.
  if (!fixerDeadlineStopped && earlyStopReason !== "superseded") {
    logRepairLoopOutcomeBestEffort({
      chatId: params.chatId,
      failedOutputs: params.failedOutputs,
      method: "llm",
      result: "still-failing",
      llmPasses,
      model: params.fixerModel,
    });
  }

  return {
    promoted: false,
    method: "llm",
    llmPasses,
    // M#sr0: a non-promoted loop must never report `earlyStopReason=null`. If
    // the loop ran its passes without an explicit early stop (or skipped the
    // final gate), default to `no_improvement` so the failure is observable.
    earlyStopReason: resolveNonPromotedEarlyStopReason({
      earlyStopReason,
      hasDeterministicProgress,
      improvedSyntax: finalSyntaxResult.errors.length < initialSyntaxErrorCount,
    }),
    remainingErrors: finalSyntaxResult.errors.length,
    improvedSyntax: finalSyntaxResult.errors.length < initialSyntaxErrorCount,
    noContext: false,
    errorManifest: finalErrorManifest,
    introducedBlockers,
    unresolvedBlockers,
    ...loopSignals(false),
  };
}
