import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {}, pool: null }));

import * as errors from "@/lib/db/services/version-errors";
import { resolveDeployTypecheckAdvisoryGate } from "@/lib/db/engine-version-lifecycle";
import type { VersionErrorLog } from "@/lib/db/services/shared";
import { resolveLatestGateAdvisoryChecks } from "../gate-failure-summary";
import type { QualityGateCheckResult } from "../preview-quality-gate";
import * as steps from "./gate-steps";
import {
  BACKGROUND_TYPECHECK_BUDGET_MS,
  runBackgroundDesignTypecheck,
} from "./background-typecheck";

const NOW = 1_800_000_000_000;
const TS_ERROR = "app/page.tsx(12,9): error TS2322: Type 'string' is not assignable to type 'number'.";
const page = { path: "app/page.tsx", content: "export default function Page(){return null}", language: "tsx" as const };

let rows: Array<Record<string, unknown>>;

function snapshot(files: Array<{ path: string; content: string; language?: string }> = [page], filesRevision = "rev-1") {
  return {
    files, filesJson: JSON.stringify(files), filesRevision, lifecycleStage: "design", parentVersionId: null,
    editKind: null, verificationState: "pending", releaseState: "draft", verificationSummary: null,
  } as never;
}

function laneReturns(results: QualityGateCheckResult[]) {
  vi.spyOn(steps, "evaluateVersionGateSnapshot").mockResolvedValue({
    exportable: [], passed: results.every((result) => result.passed), advisory: false, visualQA: undefined,
    gateResult: { results, verifyLaneDurationMs: 6_000, firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null },
  } as never);
}

const typecheck = (passed: boolean, output: string, extra: Partial<QualityGateCheckResult> = {}): QualityGateCheckResult =>
  ({ check: "typecheck", passed, exitCode: passed ? 0 : 2, output, durationMs: 4_700, ...extra });

async function run(extra: Partial<Parameters<typeof runBackgroundDesignTypecheck>[0]> = {}) {
  return runBackgroundDesignTypecheck({ chatId: "chat-1", versionId: "ver-1", snapshot: snapshot(), ...extra });
}

/** What the publish lock reads, newest first, for the given current revision. */
function publishGate(currentFilesRevision: string | null = "rev-1") {
  return resolveDeployTypecheckAdvisoryGate({
    version: { lifecycle_stage: "design" } as never,
    latestGateAdvisoryChecks: resolveLatestGateAdvisoryChecks([...rows].reverse() as unknown as VersionErrorLog[],
      { currentFilesRevision }),
  });
}

beforeEach(() => {
  rows = [];
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(errors, "createEngineVersionErrorLogs").mockImplementation(async (batch) => {
    rows.push(...(batch as never[]));
    return [] as never;
  });
});
afterEach(() => vi.restoreAllMocks());

describe("runBackgroundDesignTypecheck", () => {
  it("TS-fel: advisory-rad med filrevision spärrar publiceringen", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    expect(await run()).toMatchObject({ kind: "advisory", checks: ["typecheck"] });
    expect(rows).toEqual([expect.objectContaining({ level: "warning", category: "quality-gate:typecheck-advisory",
      meta: expect.objectContaining({ filesRevision: "rev-1", advisoryChecks: ["typecheck"] }) })]);
    expect(publishGate()).toMatchObject({ allowed: false, code: "DEPLOY_TYPECHECK_ADVISORY" });
  });

  it("importerat projekt: typfel ger info-rad, ingen spärr", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    expect(await run({ imported: true })).toMatchObject({ kind: "type_errors_not_blocking", reason: "imported_repo" });
    expect(rows).toEqual([expect.objectContaining({ level: "info", category: "quality-gate:background-typecheck" })]);
    expect(publishGate()).toEqual({ allowed: true });
  });

  it.each(["next.config.mjs", "next.config.ts"])("%s med ignoreBuildErrors: true ger info-rad, ingen spärr", async (path) => {
    laneReturns([typecheck(false, TS_ERROR)]);
    const config = { path, content: "export default { typescript: { ignoreBuildErrors: true } };" };
    expect(await run({ snapshot: snapshot([page, config]) })).toMatchObject({ reason: "ignore_build_errors" });
    expect(publishGate()).toEqual({ allowed: true });
  });

  it.each([
    ["dödad tsc (OOM)", "Killed", 137],
    ["timeout utan diagnostik", "Command timed out after 900000 ms", 124],
  ])("%s utan error TS ger info-rad utan besked", async (_label, output, exitCode) => {
    laneReturns([typecheck(false, output, { exitCode })]);
    expect(await run()).toMatchObject({ kind: "inconclusive" });
    expect(rows).toEqual([expect.objectContaining({ level: "info", meta: expect.objectContaining({ inconclusive: true }) })]);
    expect(publishGate()).toEqual({ allowed: true });
  });

  it("tak på 120 s när kedjans deadline ligger långt bort", async () => {
    laneReturns([typecheck(true, "")]);
    await run({ verifyDeadlineEpochMs: NOW + 900_000 });
    expect(steps.evaluateVersionGateSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      verifyDeadlineEpochMs: NOW + BACKGROUND_TYPECHECK_BUDGET_MS }));
  });

  it("lämnar marginal före kedjans deadline så raden hinner skrivas", async () => {
    laneReturns([typecheck(true, "")]);
    await run({ verifyDeadlineEpochMs: NOW + 60_000 });
    // Literal 10 s, not the constant: a test that reads the constant passes for
    // any margin, zero included (granskningen av #2114, N8).
    expect(steps.evaluateVersionGateSnapshot).toHaveBeenCalledWith(expect.objectContaining({
      verifyDeadlineEpochMs: NOW + 60_000 - 10_000 }));
  });
});

describe("publiceringsspärren läser bara besked för aktuell filrevision", () => {
  it("en advisory-rad för en äldre filrevision spärrar inte", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    await run();
    expect(publishGate("rev-2")).toEqual({ allowed: true });
  });

  it("en senare ren bakgrundskörning rensar en äldre advisory", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    await run();
    laneReturns([typecheck(true, "")]);
    await run();
    expect(publishGate()).toEqual({ allowed: true });
  });

  it("en senare körning utan besked rensar inte en äldre advisory", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    await run();
    laneReturns([typecheck(false, "Killed", { exitCode: 137 })]);
    await run();
    expect(publishGate()).toMatchObject({ allowed: false, code: "DEPLOY_TYPECHECK_ADVISORY" });
  });

  it("utan känd aktuell revision läses raden som förut", async () => {
    laneReturns([typecheck(false, TS_ERROR)]);
    await run();
    expect(publishGate(null)).toMatchObject({ allowed: false });
  });
});
