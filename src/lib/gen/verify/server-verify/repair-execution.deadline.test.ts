import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * C4: the server-verify `onAttemptPromotion` adapter must forward
 * `verifyDeadlineEpochMs` into `shouldPromoteAfterRepair`.
 */

const shouldPromoteAfterRepair = vi.hoisted(() => vi.fn());
const runRepairLoop = vi.hoisted(() => vi.fn());
const markVersionRepairing = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const saveRepairedFiles = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const markVersionSupersededByRepair = vi.hoisted(() => vi.fn());
const renewVersionLease = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const buildExportableProject = vi.hoisted(() => vi.fn());
const chatUsesVerbatimRepo = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const isRepairTargetHead = vi.hoisted(() => vi.fn());
const readServerRepairBudget = vi.hoisted(() => vi.fn());
const hydrateRepairLedger = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/server-repair-budget", () => ({ readServerRepairBudget }));

vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {}, pool: null }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  markVersionRepairing,
  failVersionVerification,
  saveRepairedFiles,
  getChat,
  markVersionSupersededByRepair,
  renewVersionLease,
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFilesSnapshot }));
vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject,
  chatUsesVerbatimRepo,
}));
vi.mock("@/lib/db/services/version-errors", () => ({ createEngineVersionErrorLogs }));
vi.mock("@/lib/logging/event-bus", () => ({ emit: vi.fn() }));
vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent: vi.fn() }));
vi.mock("@/lib/logging/recurring-patterns-reader", () => ({
  readRecurringPatternsForChat: () => [],
}));
vi.mock("@/lib/gen/autofix/llm-repair-gate", () => {
  class RepairLedger {
    static hydrate(...args: unknown[]) { hydrateRepairLedger(...args); return new RepairLedger(); }
  }
  return { RepairLedger, runLlmRepairGate: vi.fn() };
});
vi.mock("../preview-quality-gate", () => ({
  shouldPromoteAfterRepair,
  maybeAnalyzeVisualQAForPassedExportable: vi.fn(() => null),
}));
vi.mock("../repair-loop", () => ({
  runRepairLoop,
  buildGroupedRepairErrorContext: () => ({ errorManifest: [], contextLines: [] }),
  buildRepairErrorContextLines: () => [],
}));
vi.mock("./lease", () => ({ isRepairTargetHead }));
vi.mock("./f3-readiness", () => ({
  evaluateServerOwnedF3Readiness: vi.fn(),
  persistF3ReadinessHold: vi.fn(),
  resolveSnapshotFilesRevision: () => "rev",
}));

import { serializeCodeProject } from "@/lib/gen/parser";
import { OUR_COST_GUARD_REPAIR_SUMMARY, tryServerRepairLoop } from "./repair-execution";

const pageFile = {
  path: "app/page.tsx",
  content: "export default function Page(){return <main/>}",
  language: "tsx",
};
const iconFile = {
  path: "app/icon.svg",
  content: "<svg id='scaffold-icon'/>",
  language: "svg",
};
const placeholderFile = {
  path: "app/api/placeholder/route.ts",
  content: "export async function GET(){return null}",
  language: "ts",
};
const projectFiles = [pageFile, iconFile, placeholderFile];

describe("tryServerRepairLoop threads verifyDeadlineEpochMs (C4)", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.spyOn(Date, "now").mockReturnValue(1_699_999_999_000);
    markVersionRepairing.mockReset().mockResolvedValue(null);
    failVersionVerification.mockReset().mockResolvedValue(null);
    saveRepairedFiles.mockReset().mockResolvedValue({ status: "failed" });
    getChat.mockReset().mockResolvedValue({ id: "chat-c4" });
    markVersionSupersededByRepair.mockReset().mockResolvedValue(null);
    renewVersionLease.mockReset().mockResolvedValue(true);
    getVersionFilesSnapshot.mockReset().mockResolvedValue({
      files: projectFiles,
      filesJson: JSON.stringify(projectFiles),
    });
    buildExportableProject.mockReset().mockImplementation(async (files: typeof projectFiles) => files);
    chatUsesVerbatimRepo.mockReset().mockResolvedValue(false);
    createEngineVersionErrorLogs.mockReset().mockResolvedValue(undefined);
    isRepairTargetHead.mockReset().mockResolvedValue(true);
    shouldPromoteAfterRepair.mockReset().mockResolvedValue({
      promote: false,
      results: [],
      verifyLaneDurationMs: 1,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
    });
    runRepairLoop.mockReset();
    readServerRepairBudget.mockReset().mockResolvedValue({ status: "history_unknown" });
    hydrateRepairLedger.mockReset();
  });

  it("forwards the repair-loop final-gate deadline into shouldPromoteAfterRepair", async () => {
    const verifyDeadlineEpochMs = 1_700_000_000_000;
    runRepairLoop.mockImplementation(
      async (params: {
        onAttemptPromotion: (
          content: string,
          method: "deterministic" | "llm",
          options?: { verifyDeadlineEpochMs?: number },
        ) => Promise<{ promoted: boolean }>;
      }) => {
        await params.onAttemptPromotion(serializeCodeProject(projectFiles), "llm", {
          verifyDeadlineEpochMs,
        });
        return {
          promoted: false,
          method: "llm",
          llmPasses: 1,
          earlyStopReason: "no_improvement",
          remainingErrors: 0,
          improvedSyntax: false,
          noContext: false,
          errorManifest: [],
        };
      },
    );

    await tryServerRepairLoop({
      chatId: "chat-c4",
      versionId: "ver-c4",
      codeFiles: projectFiles,
      baseFilesJson: JSON.stringify(projectFiles),
      failedOutputs: [
        {
          check: "typecheck",
          exitCode: 1,
          output: "TS2322",
        },
      ],
      verifyLaneDurationMs: 10,
      firstFailureCheck: "typecheck",
      jobStartedAt: null,
      jobFinishedAt: null,
      stage: "design",
      repairDeadlineEpochMs: verifyDeadlineEpochMs + 5_000,
      repairAuthority: "manual",
    });

    expect(shouldPromoteAfterRepair).toHaveBeenCalledWith(
      expect.objectContaining({ verifyDeadlineEpochMs }),
    );
  });

  // Samordnarens beslut 2026-12-14 (review of #2246, points 2 and 4): the gate
  // says when it refused the code itself, and the loop's signals reach the caller.
  it("tells the loop when the gate refused the code, and passes the loop's signals on", async () => {
    const seen: Array<{ promoted: boolean; codeRefused?: true }> = [];
    runRepairLoop.mockImplementation(async (params: {
      onAttemptPromotion: (content: string, method: "deterministic" | "llm") => Promise<{ promoted: boolean; codeRefused?: true }>;
    }) => {
      shouldPromoteAfterRepair.mockResolvedValueOnce({ promote: false, verifyLaneDurationMs: 1,
        results: [{ check: "typecheck", passed: false, repairable: true, exitCode: 2, output: "TS2322" }] });
      seen.push(await params.onAttemptPromotion(serializeCodeProject(projectFiles), "deterministic"));
      shouldPromoteAfterRepair.mockResolvedValueOnce({ promote: false, verifyLaneDurationMs: 1,
        results: [{ check: "build", passed: false, repairable: false, exitCode: 1, output: "ENOSPC" }] });
      seen.push(await params.onAttemptPromotion(serializeCodeProject(projectFiles), "llm"));
      return { promoted: false, method: "llm", llmPasses: 1, earlyStopReason: "no_improvement", remainingErrors: 0,
        improvedSyntax: false, noContext: false, errorManifest: [], codeCheck: "reproduced", fixerProviderFault: true };
    });

    const outcome = await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles,
      baseFilesJson: JSON.stringify(projectFiles), failedOutputs: [{ check: "build", exitCode: 1, output: "boom" }],
      verifyLaneDurationMs: 0, firstFailureCheck: "build", jobStartedAt: null, jobFinishedAt: null, stage: "design",
      repairAuthority: "manual" });

    expect(seen).toEqual([{ promoted: false, codeRefused: true }, { promoted: false }]);
    expect(outcome).toMatchObject({ codeCheck: "reproduced", fixerProviderFault: true });
  });

  // N1 on #2246: an install the host failed on our own tooling is no refusal of
  // the code, so the loop's check stays undecided and the fixer runs at our cost.
  it.each([
    ["timeout", "npm install --no-audit --include=dev failed with exit code 124 (timeout)", false],
    ["network", "npm install --no-audit --include=dev failed with exit code 1 (network)", false],
    ["out_of_memory", "npm install --no-audit --include=dev failed with exit code 134 (out_of_memory)", false],
    ["killed_by_signal", "npm install --no-audit --include=dev failed with exit code 137 (killed_by_signal:SIGKILL)", false],
    ["no_output", "npm install --no-audit --include=dev failed with exit code 254 (no_output)", false],
    ["missing_package", "npm install --no-audit --include=dev failed with exit code 1 (missing_package)", true],
    ["peer_conflict", "npm install --no-audit --include=dev failed with exit code 1 (peer_conflict after network)", true],
  ])("an install that failed on %s («%s») refuses the code: %s", async (_kind, output, refused) => {
    const seen: Array<{ promoted: boolean; codeRefused?: true }> = [];
    runRepairLoop.mockImplementation(async (params: {
      onAttemptPromotion: (content: string, method: "deterministic" | "llm") => Promise<{ promoted: boolean; codeRefused?: true }>;
    }) => {
      shouldPromoteAfterRepair.mockResolvedValueOnce({ promote: false, verifyLaneDurationMs: 1,
        results: [{ check: "install", passed: false, repairable: true, failureKind: "code", exitCode: 1, output }] });
      seen.push(await params.onAttemptPromotion(serializeCodeProject(projectFiles), "deterministic"));
      return { promoted: false, method: "deterministic", llmPasses: 0, earlyStopReason: "no_improvement", remainingErrors: 0,
        improvedSyntax: false, noContext: false, errorManifest: [], codeCheck: "undecided" };
    });

    await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles,
      baseFilesJson: JSON.stringify(projectFiles), failedOutputs: [{ check: "install", exitCode: 1, output }],
      verifyLaneDurationMs: 0, firstFailureCheck: "install", jobStartedAt: null, jobFinishedAt: null, stage: "design",
      repairAuthority: "manual" });

    expect(seen).toEqual([refused ? { promoted: false, codeRefused: true } : { promoted: false }]);
  });

  // PR E: the guard on our cost reaches the loop, and its refusal fails the
  // row without a fixer call and is passed on to the caller.
  it("passes the guard on our cost to the loop and fails the row on its refusal", async () => {
    const refusal = { scope: "version" as const, runs: 3, reopensAt: new Date("2026-12-15T10:00:00.000Z") };
    const beforeFixer = vi.fn(async () => refusal);
    runRepairLoop.mockImplementation(async (params: { beforeFixer?: typeof beforeFixer }) => {
      const refused = await params.beforeFixer?.();
      return { promoted: false, method: null, llmPasses: 0, earlyStopReason: null, remainingErrors: 0,
        improvedSyntax: false, noContext: false, errorManifest: [], codeCheck: "undecided", ourCostGuard: refused };
    });

    const outcome = await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles,
      baseFilesJson: JSON.stringify(projectFiles), failedOutputs: [{ check: "build", exitCode: 1, output: "boom" }],
      verifyLaneDurationMs: 0, firstFailureCheck: "build", jobStartedAt: null, jobFinishedAt: null, stage: "design",
      repairAuthority: "manual", beforeFixer });

    expect(beforeFixer).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ codeCheck: "undecided", ourCostGuard: refusal, reverifyCurrent: false });
    expect(failVersionVerification).toHaveBeenCalledWith("ver-c4", OUR_COST_GUARD_REPAIR_SUMMARY, undefined);
  });

  it("hydrates authenticated history with its original scope and retains occupied slots", async () => {
    const identity = { contentHash: "a".repeat(16), diagnosticFingerprint: "b".repeat(16), requiredFiles: ["app/page.tsx"], outcome: "success" as const };
    const consumed = [{ ...identity, passIndex: 0, slot: "primary" as const }];
    readServerRepairBudget.mockResolvedValue({ status: "ready", snapshot: { scopeId: "original:root", filesRevision: "actual-db-revision", finalize: [identity], consumed } });
    runRepairLoop.mockResolvedValue({ stopped: true });
    await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles, baseFilesJson: JSON.stringify(projectFiles),
      baseFilesRevision: "actual-db-revision", runId: "run2", repairScopeId: "caller-must-not-replace-scope",
      failedOutputs: [], verifyLaneDurationMs: 0, firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null });
    expect(readServerRepairBudget).toHaveBeenCalledWith({ chatId: "chat-c4", versionId: "ver-c4", runId: "run2", filesRevision: "actual-db-revision" });
    expect(hydrateRepairLedger).toHaveBeenCalledWith("chat-c4", "original:root", [identity, ...consumed]);
    expect(runRepairLoop).toHaveBeenCalledWith(expect.objectContaining({ repairScopeId: "original:root", serverRepairBudget: {
      target: { chatId: "chat-c4", versionId: "ver-c4", runId: "run2", filesRevision: "actual-db-revision", scopeId: "original:root" }, consumed,
    } }));
  });

  it.each(["before_pass", "before_gate", "before_save"] as const)(
    "renew crossing the original deadline at %s stops without another LLM/gate/save", async (stage) => {
      const deadline = Date.now() + 100;
      renewVersionLease.mockImplementation(async () => { vi.mocked(Date.now).mockReturnValue(deadline); return true; });
      if (stage === "before_save") renewVersionLease.mockResolvedValueOnce(true);
      shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [], verifyLaneDurationMs: 1 });
      const paidStep = vi.fn();
      runRepairLoop.mockImplementation(async (params) => {
        if (stage === "before_pass") { await params.onBeforePass(0); paidStep(); }
        else await params.onAttemptPromotion(serializeCodeProject(projectFiles), "llm");
        return { stopped: true };
      });
      const result = await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", runId: "held",
        codeFiles: projectFiles, baseFilesJson: JSON.stringify(projectFiles), failedOutputs: [],
        verifyLaneDurationMs: 0, firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null,
        stage: "design", repairAuthority: "manual", repairDeadlineEpochMs: deadline });
      expect(result).toMatchObject({ stop: { reason: "time_budget_exceeded", retryable: true } });
      expect(paidStep).not.toHaveBeenCalled();
      expect(saveRepairedFiles).not.toHaveBeenCalled();
      expect(failVersionVerification).not.toHaveBeenCalled();
      if (stage !== "before_save") expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
    },
  );

  it("clamps callback gate and every LLM attempt to the remaining original window", async () => {
    const deadline = Date.now() + 100;
    runRepairLoop.mockImplementation(async (params) => {
      expect(params.llmTimeoutMs).toBe(100);
      vi.mocked(Date.now).mockReturnValue(deadline - 20);
      expect(params.llmRetryTimeoutMs).toBe(20);
      await params.onAttemptPromotion(serializeCodeProject(projectFiles), "deterministic", {
        verifyDeadlineEpochMs: deadline + 5_000,
      });
      vi.mocked(Date.now).mockReturnValue(deadline);
      expect(() => params.llmRetryTimeoutMs).toThrow("time budget exhausted");
      return { stopped: true };
    });
    await tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles,
      baseFilesJson: JSON.stringify(projectFiles), failedOutputs: [], verifyLaneDurationMs: 0,
      firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null, repairAuthority: "manual",
      repairDeadlineEpochMs: deadline });
    expect(shouldPromoteAfterRepair).toHaveBeenCalledWith(expect.objectContaining({ verifyDeadlineEpochMs: deadline }));
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it.each(["before_pass", "before_gate", "before_save"] as const)(
    "renew false or throw at %s returns typed STOP before further paid/gate/save work", async (stage) => {
      for (const throws of [false, true]) {
        vi.clearAllMocks();
        renewVersionLease.mockReset();
        if (stage === "before_save") renewVersionLease.mockResolvedValueOnce(true);
        if (throws) renewVersionLease.mockRejectedValue(new Error("renew unavailable"));
        else renewVersionLease.mockResolvedValue(false);
        shouldPromoteAfterRepair.mockResolvedValue({ promote: true, results: [], verifyLaneDurationMs: 1,
          firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null });
        const paidStep = vi.fn();
        runRepairLoop.mockImplementation(async (params) => {
          if (stage === "before_pass") {
            await params.onBeforePass(0);
            paidStep();
          } else {
            await params.onAttemptPromotion(serializeCodeProject(projectFiles), "llm");
          }
          return { stopped: true };
        });
        const outcome = await tryServerRepairLoop({
          chatId: "chat-c4", versionId: "ver-c4", runId: "held", codeFiles: projectFiles,
          baseFilesJson: JSON.stringify(projectFiles), baseFilesRevision: "actual",
          failedOutputs: [], verifyLaneDurationMs: 0, firstFailureCheck: null,
          jobStartedAt: null, jobFinishedAt: null, stage: "design", repairAuthority: "manual",
        });
        expect(outcome).toMatchObject({ stop: { reason: "lease_lost", retryable: true }, reverifyCurrent: false });
        expect(paidStep).not.toHaveBeenCalled();
        expect(saveRepairedFiles).not.toHaveBeenCalled();
        expect(failVersionVerification).not.toHaveBeenCalled();
        expect(renewVersionLease).toHaveBeenCalledTimes(stage === "before_save" ? 2 : 1);
        if (stage !== "before_save") expect(shouldPromoteAfterRepair).not.toHaveBeenCalled();
      }
    },
  );

  it.each(["missing_revision", "history_unknown", "unavailable"])("never substitutes a fresh automatic ledger after %s", async (reason) => {
    readServerRepairBudget.mockResolvedValue({ status: reason });
    await expect(tryServerRepairLoop({ chatId: "chat-c4", versionId: "ver-c4", codeFiles: projectFiles, baseFilesJson: JSON.stringify(projectFiles),
      baseFilesRevision: reason === "missing_revision" ? undefined : "actual", runId: "run2", failedOutputs: [],
      verifyLaneDurationMs: 0, firstFailureCheck: null, jobStartedAt: null, jobFinishedAt: null })).resolves.toMatchObject({
        stop: { reason: "repair_budget_unavailable", retryable: true },
      });
    expect(runRepairLoop).not.toHaveBeenCalled();
    expect(markVersionRepairing).not.toHaveBeenCalled();
    expect(saveRepairedFiles).not.toHaveBeenCalled();
  });
});
