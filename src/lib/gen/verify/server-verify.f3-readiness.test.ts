import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * L1: server-verify must not promote an F3 version without the shared
 * readiness gate (env, F2 parent, L2 postcheck domain).
 */

const promoteVersion = vi.hoisted(() => vi.fn());
const failVersionVerification = vi.hoisted(() => vi.fn());
const resetVersionVerificationToPending = vi.hoisted(() => vi.fn());
const saveRepairedFiles = vi.hoisted(() => vi.fn());
const updateVersionFiles = vi.hoisted(() => vi.fn());
const markVersionVerifying = vi.hoisted(() => vi.fn());
const markVersionRepairing = vi.hoisted(() => vi.fn());
const acquireVersionLease = vi.hoisted(() => vi.fn());
const releaseVersionLease = vi.hoisted(() => vi.fn());
const renewVersionLease = vi.hoisted(() => vi.fn());
const getPreferredVersion = vi.hoisted(() => vi.fn());
const getLatestVersion = vi.hoisted(() => vi.fn());
const getChat = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const markVersionSupersededByRepair = vi.hoisted(() => vi.fn());
const holdVersionForIntegrationMigration = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const runQualityGateOnExportable = vi.hoisted(() => vi.fn());
const qualityGateAllPassed = vi.hoisted(() => vi.fn());
const shouldPromoteAfterRepair = vi.hoisted(() => vi.fn());
const isQualityGateConfigured = vi.hoisted(() => vi.fn(() => true));
const maybeAnalyzeVisualQAForPassedExportable = vi.hoisted(() => vi.fn(() => null));
const buildExportableProject = vi.hoisted(() => vi.fn());
const chatUsesVerbatimRepo = vi.hoisted(() => vi.fn());
const createEngineVersionErrorLogs = vi.hoisted(() => vi.fn());
const emitBusEvent = vi.hoisted(() => vi.fn());
const checkTier3ReadinessForVersion = vi.hoisted(() => vi.fn());
const runLlmRepairGate = vi.hoisted(() => vi.fn());
const runAutoFix = vi.hoisted(() => vi.fn());
const runDeterministicImportRepair = vi.hoisted(() => vi.fn());
const runRepairLoop = vi.hoisted(() => vi.fn());
const readServerRepairBudget = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/services/server-repair-budget", () => ({ readServerRepairBudget }));

vi.mock("@/lib/db/client", () => ({ dbConfigured: true, db: {}, pool: null }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  promoteVersion,
  failVersionVerification,
  resetVersionVerificationToPending,
  saveRepairedFiles,
  updateVersionFiles,
  markVersionVerifying,
  markVersionRepairing,
  acquireVersionLease,
  releaseVersionLease,
  renewVersionLease,
  getPreferredVersion,
  getLatestVersion,
  getChat,
  getVersionById,
  markVersionSupersededByRepair,
}));
vi.mock("@/lib/db/chat-repository/version-lifecycle", () => ({
  holdVersionForIntegrationMigration,
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFilesSnapshot }));
vi.mock("@/lib/gen/export/build-exportable-project", () => ({
  buildExportableProject,
  chatUsesVerbatimRepo,
}));
vi.mock("@/lib/db/services/version-errors", () => ({ createEngineVersionErrorLogs }));
vi.mock("@/lib/logging/event-bus", () => ({ emit: emitBusEvent }));
vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/logging/error-log-rag", () => ({ appendErrorLogEvent: vi.fn() }));
vi.mock("@/lib/logging/recurring-patterns-reader", () => ({
  readRecurringPatternsForChat: () => [],
}));
vi.mock("@/lib/gen/autofix/pipeline", () => ({ runAutoFix }));
vi.mock("@/lib/gen/autofix/deterministic-import-repair", () => ({
  runDeterministicImportRepair,
}));
vi.mock("@/lib/gen/autofix/llm-repair-gate", () => {
  class RepairLedger {
    static hydrate() { return new RepairLedger(); }
  }
  return { RepairLedger, runLlmRepairGate };
});
vi.mock("./preview-quality-gate", () => ({
  QualityGateUnavailableError: class QualityGateUnavailableError extends Error {},
  QualityGateNotConfiguredError: class QualityGateNotConfiguredError extends Error {},
  isQualityGateConfigured,
  runQualityGateOnExportable,
  qualityGateAllPassed,
  shouldPromoteAfterRepair,
  maybeAnalyzeVisualQAForPassedExportable,
}));
vi.mock("./repair-loop", () => ({
  runRepairLoop,
  runDeterministicRepairPrepass: vi.fn(),
  buildGroupedRepairErrorContext: () => ({ errorManifest: [], contextLines: [] }),
  buildRepairErrorContextLines: () => [],
}));
vi.mock("./tier3-readiness", () => ({
  checkTier3ReadinessForVersion,
  serverOwnedF3ReadinessParams: (input: Record<string, unknown>) => ({
    ...input,
    requireF2Parent: true,
    productPostcheckVersionId: input.parentVersionId ?? undefined,
  }),
  md5FilesRevision: (json: string) => `md5:${String(json).length}`,
}));

import { serializeCodeProject } from "@/lib/gen/parser";
import { triggerServerVerification, verifyVersionUnderLease } from "./server-verify";

const chatId = "chat-l1";
const versionId = "ver-f3";

const pageFile = {
  path: "app/page.tsx",
  content: "export default function Page(){return null}",
  language: "tsx",
};
const projectFiles = [pageFile];
const filesJson = JSON.stringify(projectFiles);

function gatePass() {
  return {
    results: [
      {
        check: "typecheck",
        passed: true,
        repairable: false,
        failureKind: null,
        exitCode: 0,
        output: "",
        durationMs: 10,
      },
      {
        check: "build",
        passed: true,
        repairable: false,
        failureKind: null,
        exitCode: 0,
        output: "",
        durationMs: 20,
      },
    ],
    verifyLaneDurationMs: 30,
    firstFailureCheck: null,
    jobStartedAt: null,
    jobFinishedAt: null,
  };
}

function gateFailTypecheck() {
  return {
    results: [
      {
        check: "typecheck",
        passed: false,
        repairable: true,
        failureKind: "code" as const,
        exitCode: 2,
        output: "app/page.tsx(1,1): error TS2322",
        durationMs: 10,
      },
    ],
    verifyLaneDurationMs: 10,
    firstFailureCheck: "typecheck",
    jobStartedAt: null,
    jobFinishedAt: null,
  };
}

beforeEach(() => {
  // A pre-existing trusted bootstrap is read under this run's real lease/revision.
  readServerRepairBudget.mockReset().mockImplementation(async (target: { chatId: string; versionId: string; runId: string; filesRevision: string }) => {
    expect(target).toMatchObject({ chatId, versionId, runId: "run-l1", filesRevision: expect.any(String) });
    return { status: "ready", snapshot: { scopeId: `${versionId}:original`, filesRevision: target.filesRevision, finalize: [], consumed: [] } };
  });
  promoteVersion.mockReset().mockResolvedValue({ id: versionId });
  failVersionVerification.mockReset().mockResolvedValue(null);
  resetVersionVerificationToPending.mockReset().mockResolvedValue({ id: versionId });
  saveRepairedFiles.mockReset().mockResolvedValue({ status: "failed" });
  updateVersionFiles.mockReset().mockResolvedValue(true);
  markVersionVerifying.mockReset().mockResolvedValue(null);
  markVersionRepairing.mockReset().mockResolvedValue(null);
  acquireVersionLease.mockReset().mockResolvedValue({ runId: "run-l1" });
  releaseVersionLease.mockReset().mockResolvedValue(undefined);
    renewVersionLease.mockReset().mockResolvedValue(true);
  getPreferredVersion.mockReset().mockResolvedValue({ id: versionId });
  getLatestVersion.mockReset().mockResolvedValue({ id: versionId });
  getChat.mockReset().mockResolvedValue({
    id: chatId,
    project_id: "proj_1",
    orchestration_snapshot: null,
  });
  getVersionById.mockReset().mockResolvedValue({
    id: versionId,
    verification_state: "verifying",
    verification_summary: null,
    release_state: "draft",
  });
  markVersionSupersededByRepair.mockReset().mockResolvedValue(null);
  holdVersionForIntegrationMigration.mockReset().mockResolvedValue("applied");
  getVersionFilesSnapshot.mockReset().mockResolvedValue({
    files: projectFiles,
    filesJson,
    lifecycleStage: "integrations",
    filesRevision: "rev_f3",
    parentVersionId: "ver_f2",
    verificationState: "pending",
    editKind: null,
  });
  runQualityGateOnExportable.mockReset().mockResolvedValue(gatePass());
  qualityGateAllPassed.mockReset().mockReturnValue(true);
  shouldPromoteAfterRepair.mockReset().mockResolvedValue({
    promote: false,
    results: gateFailTypecheck().results,
    verifyLaneDurationMs: 1,
    firstFailureCheck: "typecheck",
    jobStartedAt: null,
    jobFinishedAt: null,
  });
  isQualityGateConfigured.mockReset().mockReturnValue(true);
  maybeAnalyzeVisualQAForPassedExportable.mockReset().mockReturnValue(null);
  buildExportableProject.mockReset().mockImplementation(async (files: typeof pageFile[]) => files);
  chatUsesVerbatimRepo.mockReset().mockResolvedValue(false);
  createEngineVersionErrorLogs.mockReset().mockResolvedValue(undefined);
  emitBusEvent.mockReset();
  runLlmRepairGate.mockReset();
  runRepairLoop.mockReset();
  runAutoFix.mockReset().mockImplementation(async (content: string) => ({
    fixedContent: content,
    fixes: [],
  }));
  runDeterministicImportRepair.mockReset().mockImplementation((content: string) => ({
    content,
    fixed: false,
    fixes: [],
    handledCodes: [],
    cannotFindSummary: { resolved: [], residual: [] },
  }));
  checkTier3ReadinessForVersion.mockReset().mockResolvedValue({
    ready: true,
    ok: true,
    spec: { requirements: [] },
  });
});

describe("triggerServerVerification F3 readiness (L1)", () => {
  it("held verification uses the supplied raw snapshot without acquiring/releasing or re-reading it", async () => {
    const heldSnapshot = await getVersionFilesSnapshot();
    getVersionFilesSnapshot.mockClear();
    const outcome = await verifyVersionUnderLease({ chatId, versionId, holderRunId: "run-l1", snapshot: heldSnapshot });
    expect(outcome).toMatchObject({ kind: "continue", filesRevision: "rev_f3", vmGatePassed: true, promoted: true });
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(buildExportableProject).toHaveBeenCalledWith(heldSnapshot.files, expect.anything());
    expect(promoteVersion).toHaveBeenCalledWith(versionId, expect.any(String), "run-l1");
  });

  it("held migration CAS miss reports bounded context supersession without a new gate or snapshot", async () => {
    const heldSnapshot = await getVersionFilesSnapshot();
    getVersionFilesSnapshot.mockClear();
    checkTier3ReadinessForVersion.mockResolvedValue({ ready: false, ok: false,
      reason: "integration_migration_required", retryable: false });
    holdVersionForIntegrationMigration.mockResolvedValue("cas_miss");
    expect(await verifyVersionUnderLease({ chatId, versionId, holderRunId: "run-l1", snapshot: heldSnapshot,
      forceBuildCheck: true })).toEqual({ kind: "superseded", cause: "context", forceBuildCheck: true, contextRetryUsed: true });
    expect(acquireVersionLease).not.toHaveBeenCalled();
    expect(releaseVersionLease).not.toHaveBeenCalled();
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
  });
  it("(a) missing env → ingen promotion", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "missing_env",
      retryable: false,
      spec: { requirements: [] },
      readiness: { ready: false, missingByIntegration: [] },
    });

    await triggerServerVerification({ chatId, versionId });

    expect(promoteVersion).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "server-verify:f3-readiness",
          meta: expect.objectContaining({ reason: "missing_env", at: "before_first_gate" }),
        }),
      ]),
    );
  });

  it("(b) blockerad F2-parent → ingen promotion", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "product_postcheck_blocked",
      verdict: "blocked",
      retryable: false,
    });

    await triggerServerVerification({ chatId, versionId });

    expect(promoteVersion).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
  });

  it("(c) pending/indeterminate → ingen promotion, retry", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "product_postcheck_pending",
      verdict: "pending",
      retryable: true,
    });

    await triggerServerVerification({ chatId, versionId });

    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "server-verify:f3-readiness",
          level: "warning",
          meta: expect.objectContaining({
            reason: "product_postcheck_pending",
            retryable: true,
          }),
        }),
      ]),
    );
  });

  it("(d) DB-fel i readiness → ingen promotion", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "readiness_unavailable",
      retryable: true,
    });

    await triggerServerVerification({ chatId, versionId });

    expect(promoteVersion).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
  });

  it("(e) readiness körs om efter reparation och före promotion", async () => {
    // Skyddade scaffoldfiler läggs alltid tillbaka från förra versionen; utan
    // dem stannar reparationen före grinden och promotion prövas aldrig.
    const baseFiles = [
      pageFile,
      { path: "app/icon.svg", content: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>", language: "svg" },
      {
        path: "app/api/placeholder/route.ts",
        content: "export function GET(){return new Response(null)}",
        language: "ts",
      },
    ];
    getVersionFilesSnapshot.mockResolvedValue({
      files: baseFiles,
      filesJson: JSON.stringify(baseFiles),
      lifecycleStage: "integrations",
      filesRevision: "rev_f3",
      parentVersionId: "ver_f2",
      verificationState: "pending",
      editKind: null,
    });
    const fixedContent = serializeCodeProject([
      { ...pageFile, content: "export default function Page(){return <main/>}" },
    ]);
    runQualityGateOnExportable.mockResolvedValue(gateFailTypecheck());
    qualityGateAllPassed.mockReturnValue(false);
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: true,
      results: gatePass().results,
      verifyLaneDurationMs: 5,
      firstFailureCheck: null,
      jobStartedAt: null,
      jobFinishedAt: null,
    });
    saveRepairedFiles.mockResolvedValue({
      status: "saved",
      version: { id: versionId, verification_summary: "ok", repair_available_at: null },
    });
    // Utfallet samlas här och prövas efter anropet: ett expect i mocken kastar
    // in i produktionskodens catch och kan sväljas där.
    const attempts: Array<{ promoted: boolean; stop?: true }> = [];
    runRepairLoop.mockImplementation(async (params: {
      onAttemptPromotion: (
        content: string,
        method: "deterministic" | "llm",
      ) => Promise<{ promoted: boolean; stop?: true }>;
    }) => {
      const attempt = await params.onAttemptPromotion(fixedContent, "deterministic");
      attempts.push(attempt);
      return {
        promoted: attempt.promoted,
        stopped: attempt.stop === true,
        method: "deterministic",
        llmPasses: 0,
      };
    });

    await triggerServerVerification({ chatId, versionId });

    // Kontrollen i mocken krävde `stop: true`, men den kastade in i
    // produktionskodens catch och syntes aldrig. Readiness är grön båda
    // gångerna här, så reparationen går vidare till grinden och sparas för
    // godkännande; readiness efter reparationen kommer före den grinden.
    expect(attempts).toEqual([{ promoted: true }]);
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[0]).toBeLessThan(
      runQualityGateOnExportable.mock.invocationCallOrder[0],
    );
    expect(runRepairLoop).toHaveBeenCalled();
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(2);
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[1]).toBeGreaterThan(
      runRepairLoop.mock.invocationCallOrder[0],
    );
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[1]).toBeLessThan(
      shouldPromoteAfterRepair.mock.invocationCallOrder[0],
    );
    expect(saveRepairedFiles).toHaveBeenCalledTimes(1);
    expect(promoteVersion).not.toHaveBeenCalled();
  });

  it("after_repair migration hold is durable and never falls through to terminal failure", async () => {
    const fixedContent = serializeCodeProject([
      { ...pageFile, content: "export default function Page(){return <main/>}" },
    ]);
    runQualityGateOnExportable.mockResolvedValue(gateFailTypecheck());
    qualityGateAllPassed.mockReturnValue(false);
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: true,
      results: gatePass().results,
      verifyLaneDurationMs: 5,
      firstFailureCheck: null,
      jobStartedAt: null,
      jobFinishedAt: null,
    });
    checkTier3ReadinessForVersion
      .mockResolvedValueOnce({ ready: true, ok: true, spec: { requirements: [] } })
      .mockResolvedValueOnce({
        ready: false,
        ok: false,
        reason: "integration_migration_required",
        retryable: false,
      });
    const attempts: Array<{ promoted: boolean; stop?: true }> = [];
    runRepairLoop.mockImplementation(async (params: {
      onAttemptPromotion: (
        content: string,
        method: "deterministic" | "llm",
      ) => Promise<{ promoted: boolean; stop?: true }>;
    }) => {
      const attempt = await params.onAttemptPromotion(fixedContent, "deterministic");
      attempts.push(attempt);
      return {
        promoted: attempt.promoted,
        stopped: attempt.stop === true,
        method: "deterministic",
        llmPasses: 0,
      };
    });

    await triggerServerVerification({ chatId, versionId });

    expect(attempts).toEqual([expect.objectContaining({ promoted: false, stop: true })]);
    expect(holdVersionForIntegrationMigration).toHaveBeenCalledWith(
      versionId,
      expect.objectContaining({
        filesRevision: "rev_f3",
        filesJson,
        editKind: null,
        orchestrationSnapshot: null,
      }),
      "run-l1",
    );
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(resetVersionVerificationToPending).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "passed" }),
    );
  });

  it("settles an exhausted after-repair context retry while preserving the repair payload", async () => {
    const fixedContent = serializeCodeProject([
      { ...pageFile, content: "export default function Page(){return <main/>}" },
    ]);
    runQualityGateOnExportable.mockResolvedValue(gateFailTypecheck());
    qualityGateAllPassed.mockReturnValue(false);
    shouldPromoteAfterRepair.mockResolvedValue({
      promote: true,
      results: gatePass().results,
      verifyLaneDurationMs: 5,
      firstFailureCheck: null,
      jobStartedAt: null,
      jobFinishedAt: null,
    });
    checkTier3ReadinessForVersion
      .mockResolvedValueOnce({ ready: true, ok: true, spec: { requirements: [] } })
      .mockResolvedValueOnce({
        ready: false,
        ok: false,
        reason: "integration_migration_required",
        retryable: false,
      });
    holdVersionForIntegrationMigration.mockResolvedValueOnce("cas_miss");
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        verificationSummary: null,
        releaseState: "draft",
        editKind: null,
      })
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "repairing",
        verificationSummary: "Server-side repair in progress.",
        releaseState: "draft",
        editKind: null,
      });
    runRepairLoop.mockImplementation(async (params: {
      onAttemptPromotion: (
        content: string,
        method: "deterministic" | "llm",
      ) => Promise<{ promoted: boolean; stop?: true }>;
    }) => {
      const attempt = await params.onAttemptPromotion(fixedContent, "deterministic");
      return {
        promoted: attempt.promoted,
        stopped: attempt.stop === true,
        method: "deterministic",
        llmPasses: 0,
      };
    });

    await triggerServerVerification({ chatId, versionId, contextRetryUsed: true });

    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      versionId,
      expect.stringContaining("changed after repair"),
      "run-l1",
      {
        expected: expect.objectContaining({
          verificationState: "repairing",
          verificationSummary: "Server-side repair in progress.",
        }),
        preserveRepairPayload: true,
      },
    );
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(acquireVersionLease).toHaveBeenCalledTimes(1);
  });

  it("(e-pass) readiness före första gaten och omedelbart före promotion", async () => {
    await triggerServerVerification({ chatId, versionId });

    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(2);
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[0]).toBeLessThan(
      runQualityGateOnExportable.mock.invocationCallOrder[0],
    );
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[1]).toBeLessThan(
      promoteVersion.mock.invocationCallOrder[0],
    );
    expect(checkTier3ReadinessForVersion.mock.invocationCallOrder[1]).toBeGreaterThan(
      runQualityGateOnExportable.mock.invocationCallOrder[0],
    );
    expect(promoteVersion).toHaveBeenCalledWith(
      versionId,
      "Automatic server verification passed.",
      "run-l1",
    );
  });

  it("(f) passed + ready preview + env ok → promotion", async () => {
    await triggerServerVerification({ chatId, versionId });

    expect(promoteVersion).toHaveBeenCalledWith(
      versionId,
      "Automatic server verification passed.",
      "run-l1",
    );
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({ t: "version.verifier.done", outcome: "passed" }),
    );
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId,
        chatId,
        parentVersionId: "ver_f2",
        requireF2Parent: true,
        filesRevision: "rev_f3",
      }),
    );
  });

  it("normal passed path turns a typed migration hold into a non-green pending outcome", async () => {
    promoteVersion.mockResolvedValue("integration_migration_required");

    await triggerServerVerification({ chatId, versionId });

    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ t: "version.verifier.done", outcome: "passed" }),
    );
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.verifier.done",
        outcome: "pending",
        reason: "integration_migration_required",
      }),
    );
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(resetVersionVerificationToPending).not.toHaveBeenCalled();
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "server-verify:f3-readiness",
          meta: expect.objectContaining({
            reason: "integration_migration_required",
            retryable: false,
            retryPending: false,
            at: "before_promotion",
          }),
        }),
      ]),
    );
  });

  it("before_first_gate persists a revision-bound migration hold before any green or failure", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      verdict: "blocked",
      retryable: false,
    });
    await triggerServerVerification({ chatId, versionId });
    expect(holdVersionForIntegrationMigration).toHaveBeenCalledWith(
      versionId,
      expect.objectContaining({
        verificationState: "pending",
        filesRevision: "rev_f3",
        filesJson,
        editKind: null,
        orchestrationSnapshot: null,
      }),
      "run-l1",
    );
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "passed" }),
    );
  });

  it("returns context supersession to the chain without swapping its raw snapshot or reacquiring", async () => {
    checkTier3ReadinessForVersion
      .mockResolvedValueOnce({
        ready: false,
        ok: false,
        reason: "integration_migration_required",
        retryable: false,
      })
      .mockResolvedValue({ ready: true, ok: true, spec: { requirements: [] } });
    holdVersionForIntegrationMigration.mockResolvedValueOnce("cas_miss");
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        editKind: null,
      })
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        editKind: null,
      });
    getChat
      .mockResolvedValueOnce({
        id: chatId,
        project_id: "proj_1",
        orchestration_snapshot: { contractIntegrations: [{ providerKey: "clerk" }] },
      })
      .mockResolvedValueOnce({
        id: chatId,
        project_id: "proj_1",
        orchestration_snapshot: { contractIntegrations: [{ providerKey: "auth0" }] },
      });

    await triggerServerVerification({ chatId, versionId });

    expect(getVersionFilesSnapshot).toHaveBeenCalledTimes(1);
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(1);
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(acquireVersionLease).toHaveBeenCalledTimes(1);
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("does not recurse or fail when a CAS-miss fresh read is unavailable", async () => {
    checkTier3ReadinessForVersion.mockResolvedValueOnce({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      retryable: false,
    });
    holdVersionForIntegrationMigration.mockResolvedValueOnce("cas_miss");
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        editKind: null,
      })
      .mockResolvedValueOnce(null);

    await triggerServerVerification({ chatId, versionId });

    expect(getVersionFilesSnapshot).toHaveBeenCalledTimes(1);
    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(1);
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("stops on a fresh terminal snapshot after a before-first context CAS miss", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      retryable: false,
    });
    holdVersionForIntegrationMigration.mockResolvedValueOnce("cas_miss");
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        verificationSummary: null,
        releaseState: "draft",
        editKind: null,
      })
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "passed",
        verificationSummary: "Already promoted by the current row.",
        releaseState: "promoted",
        editKind: null,
      });

    await triggerServerVerification({ chatId, versionId });

    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(1);
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(resetVersionVerificationToPending).not.toHaveBeenCalled();
  });

  it("settles an exhausted before-first context retry with a full-row CAS", async () => {
    checkTier3ReadinessForVersion.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      retryable: false,
    });
    holdVersionForIntegrationMigration.mockResolvedValue("cas_miss");
    const current = {
      files: projectFiles,
      filesJson,
      lifecycleStage: "integrations" as const,
      filesRevision: "rev_f3",
      parentVersionId: "ver_f2",
      verificationState: "verifying" as const,
      verificationSummary: "Verifying current provider context.",
      releaseState: "draft" as const,
      editKind: null,
    };
    getVersionFilesSnapshot.mockResolvedValue(current);

    await triggerServerVerification({ chatId, versionId, contextRetryUsed: true });

    expect(checkTier3ReadinessForVersion).toHaveBeenCalledTimes(1);
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      versionId,
      expect.stringContaining("decision context changed"),
      "run-l1",
      {
        expected: expect.objectContaining({
          filesJson,
          verificationState: "verifying",
          filesRevision: "rev_f3",
          editKind: null,
          releaseState: "draft",
          verificationSummary: "Verifying current provider context.",
        }),
        preserveRepairPayload: false,
      },
    );
    expect(markVersionVerifying).not.toHaveBeenCalled();
    expect(runQualityGateOnExportable).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("settles an exhausted before-promotion context retry without another re-entry", async () => {
    checkTier3ReadinessForVersion
      .mockResolvedValueOnce({ ready: true, ok: true, spec: { requirements: [] } })
      .mockResolvedValueOnce({
        ready: false,
        ok: false,
        reason: "integration_migration_required",
        retryable: false,
      });
    holdVersionForIntegrationMigration.mockResolvedValueOnce("cas_miss");
    resetVersionVerificationToPending.mockResolvedValueOnce(null);
    getVersionFilesSnapshot
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "pending",
        verificationSummary: null,
        releaseState: "draft",
        editKind: null,
      })
      .mockResolvedValueOnce({
        files: projectFiles,
        filesJson,
        lifecycleStage: "integrations",
        filesRevision: "rev_f3",
        parentVersionId: "ver_f2",
        verificationState: "verifying",
        verificationSummary: "Automatic verification in progress.",
        releaseState: "draft",
        editKind: null,
      });

    await triggerServerVerification({ chatId, versionId, contextRetryUsed: true });

    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      versionId,
      expect.stringContaining("decision context changed"),
      "run-l1",
      expect.objectContaining({
        expected: expect.objectContaining({ verificationState: "verifying" }),
      }),
    );
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(acquireVersionLease).toHaveBeenCalledTimes(1);
  });

  it("advisory path does not treat a typed migration hold as a successful promotion", async () => {
    getVersionFilesSnapshot.mockResolvedValue({
      files: projectFiles,
      filesJson,
      lifecycleStage: "design",
      filesRevision: "rev_f2",
      parentVersionId: null,
      verificationState: "pending",
    });
    runQualityGateOnExportable.mockResolvedValue(gateFailTypecheck());
    qualityGateAllPassed.mockReturnValue(false);
    promoteVersion.mockResolvedValue("integration_migration_required");

    await triggerServerVerification({ chatId, versionId });

    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ t: "version.verifier.done", outcome: "passed" }),
    );
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.verifier.done",
        outcome: "pending",
        reason: "integration_migration_required",
      }),
    );
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("before_promotion-hold: ingen passed-buss, ingen grön gatelogg, pending istället för promotion", async () => {
    checkTier3ReadinessForVersion
      .mockResolvedValueOnce({
        ready: true,
        ok: true,
        spec: { requirements: [] },
      })
      .mockResolvedValueOnce({
        ready: false,
        ok: false,
        reason: "product_postcheck_pending",
        verdict: "pending",
        retryable: true,
      });

    await triggerServerVerification({ chatId, versionId });

    expect(runQualityGateOnExportable).toHaveBeenCalled();
    expect(promoteVersion).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(
      versionId,
      expect.stringContaining("product_postcheck_pending"),
      "run-l1",
    );
    expect(emitBusEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        t: "version.verifier.done",
        outcome: "pending",
        reason: "product_postcheck_pending",
      }),
    );
    expect(emitBusEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ t: "version.verifier.done", outcome: "passed" }),
    );
    expect(createEngineVersionErrorLogs).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          category: "server-verify:f3-readiness",
          meta: expect.objectContaining({
            reason: "product_postcheck_pending",
            at: "before_promotion",
          }),
        }),
      ]),
    );
    expect(
      createEngineVersionErrorLogs.mock.calls.some((call) =>
        (call[0] as Array<{ category?: string; message?: string }>).some(
          (row) =>
            row.category === "preflight:quality-gate" &&
            row.message === "Server verify passed.",
        ),
      ),
    ).toBe(false);
  });
});
