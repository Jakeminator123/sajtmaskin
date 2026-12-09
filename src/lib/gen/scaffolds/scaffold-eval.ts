import fs from "node:fs/promises";
import path from "node:path";
import type { BuildIntent } from "@/lib/builder/build-intent";
import { getInterpretationMode, type InterpretationMode } from "@/lib/ai-models/load-manifest";
import { matchScaffold, matchScaffoldAuto, type ScaffoldQueryContext } from "./matcher";
import { readBriefStarter } from "./starter";
import { inferCapabilities } from "../capability-inference";

export interface ScaffoldEvalCase {
  id: string;
  prompt: string;
  buildIntent?: BuildIntent;
  expectedScaffold: string;
  acceptableScaffolds?: string[];
  mustHaveFeatures?: string[];
  mustNotBe?: string[];
  previewOutcome?: "ok" | "white";
  /**
   * SAJ-46/SAJ-56: optional brief context so eval cases can mirror what
   * orchestrate.ts feeds into matchScaffoldAuto in production. When set,
   * `runScaffoldSelectionEval` forwards these to the matcher so eval scores
   * reflect real selection behaviour, not a stripped-down baseline.
   */
  queryContext?: ScaffoldQueryContext;
  /**
   * Plan 2026-12-08 PR-7: a starter recorded from a real brief (live eval).
   * Read only when `scaffoldSelection` runs in `interpretation`, as in
   * `resolve-base`; otherwise the matcher's pick is the selected outcome.
   */
  starter?: { scaffoldId: string; variantId?: string | null };
}

export interface ScaffoldEvalCaseResult {
  id: string;
  expected: string;
  /** What the build would use: the starter in `interpretation`, else the Auto matcher. */
  selectedTop1: string | null;
  selectedSource: "starter" | "matcher";
  selectedTop1Correct: boolean;
  keywordTop1: string | null;
  semanticTop1: string | null;
  semanticTop3: string[];
  keywordTop1Correct: boolean;
  semanticTop1Correct: boolean;
  semanticTop3Correct: boolean;
  semanticMethod: string;
  semanticConfidence: string;
  semanticUnavailableReason: string | null;
}

export interface ScaffoldEvalSummary {
  total: number;
  /** `matching.scaffoldSelection` as the build reads it (`keyword` = today's matcher). */
  selectionMode: InterpretationMode;
  /** Decides the eval lane (plan 2026-12-08 PR-7): the outcome the build would select. */
  selectedTop1Accuracy: number;
  /** Cases whose recorded starter decided (interpretation only). */
  starterDecided: number;
  keywordTop1Accuracy: number;
  semanticTop1Accuracy: number;
  semanticTop3Accuracy: number;
  genericFallbackRate: number;
  semanticUnavailableRate: number;
  appAuthMisclassificationRate: number;
  previewWhiteRate: number | null;
}

export interface ScaffoldEvalReport {
  timestamp: string;
  results: ScaffoldEvalCaseResult[];
  summary: ScaffoldEvalSummary;
}

function isGenericFallback(scaffoldId: string | null): boolean {
  return scaffoldId === "landing-page" || scaffoldId === "base-nextjs";
}

function isAppFamily(scaffoldId: string | null): boolean {
  return (
    scaffoldId === "dashboard" ||
    scaffoldId === "app-shell" ||
    scaffoldId === "auth-pages"
  );
}

function matchesExpectation(
  scaffoldId: string | null,
  expectedScaffold: string,
  acceptableScaffolds: string[] = [],
): boolean {
  if (!scaffoldId) return false;
  return scaffoldId === expectedScaffold || acceptableScaffolds.includes(scaffoldId);
}

function asPercentage(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number(((numerator / denominator) * 100).toFixed(2));
}

export async function runScaffoldSelectionEval(
  cases: ScaffoldEvalCase[],
): Promise<ScaffoldEvalReport> {
  const results: ScaffoldEvalCaseResult[] = [];
  const selectionMode = getInterpretationMode("scaffoldSelection");
  let selectedTop1Hits = 0;
  let starterDecided = 0;
  let keywordTop1Hits = 0;
  let semanticTop1Hits = 0;
  let semanticTop3Hits = 0;
  let genericFallbackCount = 0;
  let semanticUnavailableCount = 0;
  let appAuthExpectedCount = 0;
  let appAuthMisclassificationCount = 0;
  let previewOutcomeCount = 0;
  let previewWhiteCount = 0;

  for (const entry of cases) {
    const buildIntent = entry.buildIntent ?? "website";
    const keyword = matchScaffold(entry.prompt, buildIntent);
    // SAJ-46/SAJ-56: align eval with `orchestrate.ts` — pass capabilities
    // (always inferable from the prompt) and queryContext (if the case
    // ships one). Otherwise eval measures a sanitized matcher path that
    // never runs in production.
    const capabilities = inferCapabilities(entry.prompt);
    const semantic = await matchScaffoldAuto(entry.prompt, buildIntent, {
      useEmbeddings: true,
      capabilities,
      queryContext: entry.queryContext,
    });
    const semanticTop3 = semantic.meta.topCandidates.map((candidate) => candidate.id);
    const keywordTop1 = keyword?.id ?? null;
    const semanticTop1 = semantic.scaffold?.id ?? null;
    const acceptable = entry.acceptableScaffolds ?? [];

    const keywordTop1Correct = matchesExpectation(keywordTop1, entry.expectedScaffold, acceptable);
    const semanticTop1Correct = matchesExpectation(semanticTop1, entry.expectedScaffold, acceptable);
    const semanticTop3Correct =
      semanticTop3.includes(entry.expectedScaffold) ||
      acceptable.some((candidate) => semanticTop3.includes(candidate));
    // Same rule as resolve-base: a valid starter decides in `interpretation`;
    // otherwise the Auto matcher (keyword-free there) is the outcome.
    const starter = selectionMode === "interpretation" && entry.starter
      ? readBriefStarter({ starter: entry.starter }).scaffold
      : null;
    const selectedTop1 = starter?.id ?? semanticTop1;
    const selectedTop1Correct = matchesExpectation(selectedTop1, entry.expectedScaffold, acceptable);
    if (selectedTop1Correct) selectedTop1Hits += 1;
    if (starter) starterDecided += 1;

    if (keywordTop1Correct) keywordTop1Hits += 1;
    if (semanticTop1Correct) semanticTop1Hits += 1;
    if (semanticTop3Correct) semanticTop3Hits += 1;
    if (semantic.meta.selectionMethod === "default" && isGenericFallback(semanticTop1)) {
      genericFallbackCount += 1;
    }
    if (semantic.meta.semanticUnavailableReason) {
      semanticUnavailableCount += 1;
    }

    const expectsAppFamily = isAppFamily(entry.expectedScaffold);
    if (expectsAppFamily) {
      appAuthExpectedCount += 1;
      if (!isAppFamily(semanticTop1)) {
        appAuthMisclassificationCount += 1;
      }
    }

    if (entry.previewOutcome) {
      previewOutcomeCount += 1;
      if (entry.previewOutcome === "white") previewWhiteCount += 1;
    }

    results.push({
      id: entry.id,
      expected: entry.expectedScaffold,
      selectedTop1,
      selectedSource: starter ? "starter" : "matcher",
      selectedTop1Correct,
      keywordTop1,
      semanticTop1,
      semanticTop3,
      keywordTop1Correct,
      semanticTop1Correct,
      semanticTop3Correct,
      semanticMethod: semantic.meta.selectionMethod,
      semanticConfidence: semantic.meta.selectionConfidence,
      semanticUnavailableReason: semantic.meta.semanticUnavailableReason,
    });
  }

  return {
    timestamp: new Date().toISOString(),
    results,
    summary: {
      total: cases.length,
      selectionMode,
      selectedTop1Accuracy: asPercentage(selectedTop1Hits, cases.length),
      starterDecided,
      keywordTop1Accuracy: asPercentage(keywordTop1Hits, cases.length),
      semanticTop1Accuracy: asPercentage(semanticTop1Hits, cases.length),
      semanticTop3Accuracy: asPercentage(semanticTop3Hits, cases.length),
      genericFallbackRate: asPercentage(genericFallbackCount, cases.length),
      semanticUnavailableRate: asPercentage(semanticUnavailableCount, cases.length),
      appAuthMisclassificationRate: asPercentage(
        appAuthMisclassificationCount,
        appAuthExpectedCount,
      ),
      previewWhiteRate:
        previewOutcomeCount > 0 ? asPercentage(previewWhiteCount, previewOutcomeCount) : null,
    },
  };
}

export async function loadScaffoldEvalCasesFromFile(
  filePath: string,
): Promise<ScaffoldEvalCase[]> {
  const raw = await fs.readFile(filePath, "utf-8");
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("Scaffold eval data must be an array");
  }
  return parsed as ScaffoldEvalCase[];
}

export function resolveDefaultScaffoldEvalPath(repoRoot: string): string {
  return path.join(repoRoot, "data", "scaffold-eval", "prompts.json");
}

/** Same paths the canvas and Backoffice "Eval exact-hit" panel already read. */
export async function writeScaffoldSelectionReport(
  report: ScaffoldEvalReport,
  repoRoot = process.cwd(),
): Promise<{ latestPath: string; timestampPath: string }> {
  const reportDir = path.join(repoRoot, "data", "scaffold-eval", "reports");
  const latestPath = path.join(reportDir, "scaffold-selection-latest.json");
  const timestampPath = path.join(
    reportDir,
    `scaffold-selection-${report.timestamp.replace(/[:.]/g, "-")}.json`,
  );
  await fs.mkdir(reportDir, { recursive: true });
  const body = `${JSON.stringify(report, null, 2)}\n`;
  await fs.writeFile(latestPath, body, "utf-8");
  await fs.writeFile(timestampPath, body, "utf-8");
  return { latestPath, timestampPath };
}
