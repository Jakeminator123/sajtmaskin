import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `tryServerRepairLoop` flyttar raden till `repairing` innan den gör något
 * annat. Kraschar den utan att en samtidig användarredigering hunnit flytta
 * `files_json`, släpps leasen i `finally` medan inget sätter ett terminalt
 * tillstånd — versionen låg kvar i `repairing`. `triggerServerVerification`
 * har alltid parat stale-grenen med `failVersionVerification`; build-error-
 * vägen gjorde det inte.
 */

const failVersionVerification = vi.hoisted(() => vi.fn());
const failVersionVerificationIfUnleased = vi.hoisted(() => vi.fn());
const resetVersionVerificationToPending = vi.hoisted(() => vi.fn());
const getRunningVersionLease = vi.hoisted(() => vi.fn());
const getVersionById = vi.hoisted(() => vi.fn());
const getVersionFilesSnapshot = vi.hoisted(() => vi.fn());
const tryServerRepairLoop = vi.hoisted(() => vi.fn());
const triggerServerVerification = vi.hoisted(() => vi.fn());
const acquireVerifyLease = vi.hoisted(() => vi.fn());
const releaseVerifyLease = vi.hoisted(() => vi.fn());
const isRepairTargetHead = vi.hoisted(() => vi.fn());
const isServerVerifyEligible = vi.hoisted(() => vi.fn());
const logQualityGateFailuresBestEffort = vi.hoisted(() => vi.fn());
const emitBusEvent = vi.hoisted(() => vi.fn());
const loadServerVerifyF3ReadinessContext = vi.hoisted(() => vi.fn());
const evaluateServerOwnedF3Readiness = vi.hoisted(() => vi.fn());
const persistF3ReadinessHold = vi.hoisted(() => vi.fn());
const holdVersionForIntegrationMigration = vi.hoisted(() => vi.fn());
const readServerRepairBudget = vi.hoisted(() => vi.fn());
const settleFailedOrder = vi.hoisted(() => vi.fn());
const markQualityGateOpenRepair = vi.hoisted(() => vi.fn());
const restoreQualityGateOpenRepair = vi.hoisted(() => vi.fn());
const settleRepairInterruptedByOurFault = vi.hoisted(() => vi.fn());
const admitOurCostRunForChat = vi.hoisted(() => vi.fn());
const recordOurCostRunForChat = vi.hoisted(() => vi.fn());
// F07: this entry (a deploy repair) records the verdict itself; loaded on use.
vi.mock("@/lib/db/services/generation-billing", () => ({ settleFailedOrder, markQualityGateOpenRepair,
  restoreQualityGateOpenRepair, settleRepairInterruptedByOurFault, admitOurCostRunForChat, recordOurCostRunForChat }));
vi.mock("@/lib/db/services/server-repair-budget", () => ({ readServerRepairBudget }));

vi.mock("@/lib/db/chat-repository-pg", () => ({
  failVersionVerification,
  failVersionVerificationIfUnleased,
  resetVersionVerificationToPending,
  getRunningVersionLease,
  getVersionById,
}));
vi.mock("@/lib/db/chat-repository/version-lifecycle", () => ({
  holdVersionForIntegrationMigration,
}));
vi.mock("@/lib/gen/version-manager", () => ({ getVersionFilesSnapshot }));
vi.mock("./repair-execution", () => ({ tryServerRepairLoop }));
vi.mock("./verify-run", () => ({ triggerServerVerification }));
vi.mock("./failures", () => ({ logQualityGateFailuresBestEffort }));
vi.mock("./lease", () => ({
  inflight: new Set<string>(),
  acquireVerifyLease,
  releaseVerifyLease,
  isRepairTargetHead,
  isServerVerifyEligible,
}));
vi.mock("@/lib/logging/event-bus", () => ({ emit: emitBusEvent }));
vi.mock("@/lib/logging/event-bus-subscribers", () => ({}));
vi.mock("@/lib/logging/event-bus-error-log-sink", () => ({}));
vi.mock("./f3-readiness", () => ({
  loadServerVerifyF3ReadinessContext,
  evaluateServerOwnedF3Readiness,
  persistF3ReadinessHold,
  resolveSnapshotFilesRevision: ({
    filesRevision,
    filesJson,
  }: {
    filesRevision?: string | null;
    filesJson: string;
  }) => filesRevision?.trim() || `md5:${filesJson.length}`,
}));

import { isAutoRepairBuildErrorEnabled, triggerBuildErrorRepair, repairBuildErrorUnderLease } from "./build-error-trigger";

const chatId = "chat-be";
const versionId = "version-be";
const BASE_FILES_JSON = JSON.stringify([{ path: "app/page.tsx", content: "x" }]);

function snapshot(filesJson: string) {
  return {
    files: [{ path: "app/page.tsx", content: "x", language: "tsx" }],
    filesJson,
    lifecycleStage: "design",
    filesRevision: "rev-a",
    verificationState: "failed",
    parentVersionId: null,
    editKind: null,
  };
}

function run() {
  return triggerBuildErrorRepair({
    chatId,
    versionId,
    force: true,
    buildError: { stage: "next-build", message: "boom" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  readServerRepairBudget.mockResolvedValue({ status: "history_unknown" });
  isServerVerifyEligible.mockReturnValue(true);
  isRepairTargetHead.mockResolvedValue(true);
  acquireVerifyLease.mockResolvedValue({ proceed: true, runId: "run-1" });
  releaseVerifyLease.mockResolvedValue(undefined);
  failVersionVerification.mockResolvedValue(undefined);
  failVersionVerificationIfUnleased.mockResolvedValue(null);
  resetVersionVerificationToPending.mockResolvedValue({ id: versionId });
  getRunningVersionLease.mockResolvedValue(null);
  getVersionById.mockResolvedValue({
    id: versionId,
    verification_state: "failed",
    files_revision: null,
  });
  getVersionFilesSnapshot.mockResolvedValue(snapshot(BASE_FILES_JSON));
  triggerServerVerification.mockResolvedValue(undefined);
  loadServerVerifyF3ReadinessContext.mockResolvedValue({
    orchestrationSnapshot: null,
    projectId: "proj_1",
  });
  evaluateServerOwnedF3Readiness.mockResolvedValue({
    ready: true,
    ok: true,
    spec: { requirements: [] },
  });
  persistF3ReadinessHold.mockResolvedValue(undefined);
  holdVersionForIntegrationMigration.mockResolvedValue("applied");
  settleFailedOrder.mockResolvedValue(undefined);
  markQualityGateOpenRepair.mockResolvedValue({ previous: null });
  restoreQualityGateOpenRepair.mockResolvedValue(true);
  admitOurCostRunForChat.mockResolvedValue(null);
  recordOurCostRunForChat.mockResolvedValue(undefined);
  settleRepairInterruptedByOurFault.mockResolvedValue(true);
});

// SM-198/SM-199: the manual deploy repair's own request, after the route's
// billing preflight. Its loop's verdicts name it (R2), and it is the
// version's open repair once the loop starts, so a verdict that names no
// request (the watchdog, a later run aborting this hung row) stops it too.
describe("triggerBuildErrorRepair — deployreparationens egen begäran (SM-198, SM-199)", () => {
  const repairRequest = { claimKey: "deploy-req", ordinaryPaid: true };
  const runWithRequest = () => triggerBuildErrorRepair({ chatId, versionId, force: true, repairRequest,
    buildError: { stage: "vercel-deploy", message: "boom" } });

  it("markerar begäran som öppen reparation innan loopen kör och namnger den i loopens utslag", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true });

    await runWithRequest();

    expect(markQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, repairRequest });
    expect(markQualityGateOpenRepair.mock.invocationCallOrder[0]).toBeLessThan(tryServerRepairLoop.mock.invocationCallOrder[0]!);
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "rejected",
      source: "build_error_repair", repairRequest });
  });

  it("namnger begäran när loopen kraschar (vårt fel)", async () => {
    tryServerRepairLoop.mockRejectedValue(new Error("repair exploded"));

    await runWithRequest();

    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair", repairRequest });
  });

  it.each(["lease_lost", "time_budget_exceeded"] as const)("namnger begäran när %s fäller raden", async (reason) => {
    resetVersionVerificationToPending.mockResolvedValue(null);
    failVersionVerificationIfUnleased.mockResolvedValue({ applied: true });
    tryServerRepairLoop.mockResolvedValue({ stop: { reason, retryable: true }, reverifyCurrent: false });

    await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "holder", snapshot: snapshot(BASE_FILES_JSON) as never,
      force: true, repairRequest, buildError: { stage: "vercel-deploy", message: "boom" } });

    expect(settleFailedOrder).toHaveBeenCalledWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair_interrupted", repairRequest });
  });

  it("namnger inte sin egen begäran när den avbryter en tidigare körnings hängda rad: den öppna reparationen tar det", async () => {
    getVersionById.mockResolvedValue({ id: versionId, verification_state: "repairing", files_revision: "rev-a" });
    failVersionVerificationIfUnleased.mockResolvedValueOnce({ applied: true });
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: true, buildOriginated: true });

    await runWithRequest();

    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair_aborted" });
  });

  it("ger platsen tillbaka när loopen aldrig startar (F3-hold) och markerar ingenting utan begäran (automatisk reparation)", async () => {
    const previous = { claimKey: "autofix-req", ordinaryPaid: true };
    markQualityGateOpenRepair.mockResolvedValue({ previous });
    getVersionFilesSnapshot.mockResolvedValue({ ...snapshot(BASE_FILES_JSON), lifecycleStage: "integrations" });
    evaluateServerOwnedF3Readiness.mockResolvedValue({ ready: false, ok: false, reason: "missing_env", retryable: false });
    await runWithRequest();
    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(restoreQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith({ chatId, versionId,
      claimKey: "deploy-req", previous });
    vi.clearAllMocks();

    getVersionFilesSnapshot.mockResolvedValue(snapshot(BASE_FILES_JSON));
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true });
    await run();
    expect(tryServerRepairLoop).toHaveBeenCalled();
    expect(markQualityGateOpenRepair).not.toHaveBeenCalled();
    expect(settleFailedOrder).toHaveBeenCalledWith({ chatId, versionId, verdict: "rejected", source: "build_error_repair" });
  });

  it("en markering som misslyckas stoppar inte reparationen", async () => {
    markQualityGateOpenRepair.mockRejectedValue(new Error("db down"));
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true });

    const outcome = await runWithRequest();

    expect(outcome.started).toBe(true);
    expect(tryServerRepairLoop).toHaveBeenCalledTimes(1);
  });

  // Point 1 of the review of #2246: the ordinary case, where the row goes
  // back to `pending` without a verdict.
  it.each(["lease_lost", "time_budget_exceeded"] as const)(
    "stoppar begäran som vårt fel när %s lämnar tillbaka raden till pending",
    async (reason) => {
      tryServerRepairLoop.mockResolvedValue({ stop: { reason, retryable: true }, reverifyCurrent: false,
        codeCheck: "reproduced" });

      await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "holder", snapshot: snapshot(BASE_FILES_JSON) as never,
        force: true, repairRequest, buildError: { stage: "vercel-deploy", message: "boom" } });

      expect(resetVersionVerificationToPending).toHaveBeenCalledWith(versionId, expect.any(String), "holder");
      expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, repairRequest,
        source: "build_error_repair_interrupted" });
      expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
      expect(settleFailedOrder).not.toHaveBeenCalled();
    },
  );

  it("utan begäran (automatisk reparation) går raden till pending utan stopp", async () => {
    tryServerRepairLoop.mockResolvedValue({ stop: { reason: "time_budget_exceeded", retryable: true },
      reverifyCurrent: false });

    await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "holder", snapshot: snapshot(BASE_FILES_JSON) as never,
      force: true, buildError: { stage: "next-build", message: "boom" } });

    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
  });

  it("ger platsen tillbaka till den reparation den ersatte när loopen inte sparade något", async () => {
    const previous = { claimKey: "autofix-req", ordinaryPaid: true };
    markQualityGateOpenRepair.mockResolvedValue({ previous });
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "reproduced" });

    await runWithRequest();

    expect(restoreQualityGateOpenRepair).toHaveBeenCalledExactlyOnceWith({ chatId, versionId,
      claimKey: "deploy-req", previous });
    expect(settleFailedOrder.mock.invocationCallOrder[0]).toBeLessThan(
      restoreQualityGateOpenRepair.mock.invocationCallOrder[0]!);
  });

  it("behåller platsen när loopen sparade en reparation", async () => {
    tryServerRepairLoop.mockImplementation(async (input: { onRepairAvailable: (payload: unknown) => void }) => {
      input.onRepairAvailable({ versionId, summary: "fixed", repairAvailableAt: "2026-12-14T00:00:00.000Z" });
      return { reverifyCurrent: false, buildOriginated: true, codeCheck: "reproduced" };
    });

    const outcome = await runWithRequest();

    expect(outcome.repairAvailable).toBe(true);
    expect(restoreQualityGateOpenRepair).not.toHaveBeenCalled();
  });
});

// Samordnarens beslut 2026-12-14: the deploy repair follows the repair rule
// only for a code error its loop reproduced before the fixer ran.
describe("triggerBuildErrorRepair — deployreparationen och kodfelet (samordnarens beslut 2026-12-14)", () => {
  const repairRequest = { claimKey: "deploy-req", ordinaryPaid: true };
  const deployRun = (withRequest = true) => triggerBuildErrorRepair({ chatId, versionId, force: true,
    repairProvenance: { origin: "deploy-repair", deploymentId: "dep-1" },
    ...(withRequest && { repairRequest }),
    buildError: { stage: "vercel-deploy", message: "boom" } });

  it("ett kodfel som loopen återskapade följer reparationsregeln: `rejected`, inget vårt fel", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "reproduced" });

    const outcome = await deployRun();

    expect(outcome.ourCost).toBeUndefined();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "rejected",
      source: "build_error_repair", repairRequest });
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
  });

  it("en kontroll som inte kunde avgöra kör fixern på vår bekostnad: `our_fault` och begäran stoppas", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "undecided" });

    const outcome = await deployRun();

    expect(outcome).toMatchObject({ started: true, ourCost: true, codeCheck: "undecided" });
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair", repairRequest });
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, repairRequest,
      source: "build_error_repair_our_cost" });
  });

  it("fixerns leverantörsfel är vårt fel också när koden återskapades (punkt 4)", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "reproduced",
      fixerProviderFault: true });

    const outcome = await deployRun();

    expect(outcome).toMatchObject({ ourCost: true, fixerProviderFault: true });
    expect(settleFailedOrder).toHaveBeenCalledWith(expect.objectContaining({ verdict: "our_fault" }));
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledOnce();
  });

  it("ett fel som vår byggkontroll inte återskapade är inget kodfel: ingen fixer, inget utslag, vår kostnad", async () => {
    tryServerRepairLoop.mockImplementation(async (input: { onRepairAvailable: (payload: unknown) => void }) => {
      input.onRepairAvailable({ versionId, summary: null, repairAvailableAt: "2026-12-14T00:00:00.000Z" });
      return { reverifyCurrent: false, buildOriginated: true, codeCheck: "not_reproduced" };
    });

    const outcome = await deployRun();

    expect(outcome).toMatchObject({ repairAvailable: true, ourCost: true, codeCheck: "not_reproduced" });
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledOnce();
    expect(restoreQualityGateOpenRepair).not.toHaveBeenCalled();
  });

  it("en krasch i loopen innan kontrollen svarat är vår kostnad", async () => {
    tryServerRepairLoop.mockRejectedValue(new Error("repair exploded"));

    const outcome = await deployRun();

    expect(outcome.ourCost).toBe(true);
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ verdict: "our_fault" }));
  });

  it("utan begäran stoppas ingen begäran, men utslaget blir ändå vårt", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "undecided" });

    await deployRun(false);

    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair" });
    expect(settleRepairInterruptedByOurFault).not.toHaveBeenCalled();
  });

  it("gäller bara deployreparationen: den automatiska vägen behåller `rejected`", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "undecided" });

    const outcome = await run();

    expect(outcome.ourCost).toBeUndefined();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "rejected",
      source: "build_error_repair" });
    expect(tryServerRepairLoop.mock.calls[0]![0]).not.toHaveProperty("beforeFixer");
    expect(recordOurCostRunForChat).not.toHaveBeenCalled();
  });
});

// PR E (`SM-223`, the owner's decision 2026-12-14): the deploy repair's fixer
// at our cost is limited by the internal guard (three per version, ten per
// account in 24 hours); a reproduced code error follows the repair rule.
describe("triggerBuildErrorRepair — skyddet mot omtag på vår bekostnad (SM-223)", () => {
  const repairRequest = { claimKey: "deploy-req", ordinaryPaid: true };
  const refusal = { scope: "version" as const, runs: 3, reopensAt: new Date("2026-12-15T10:00:00.000Z") };
  const deployRun = () => triggerBuildErrorRepair({ chatId, versionId, force: true, repairRequest,
    repairProvenance: { origin: "deploy-repair", deploymentId: "dep-1" },
    buildError: { stage: "vercel-deploy", message: "boom" } });
  /** The loop asks the guard as the real one does, after its check and before its fixer. */
  const loopAsking = (codeCheck: "reproduced" | "undecided", extra: Record<string, unknown> = {}) =>
    tryServerRepairLoop.mockImplementation(async (input: { beforeFixer?: (signal: { codeCheck: string }) => Promise<unknown> }) => {
      const refused = await input.beforeFixer?.({ codeCheck });
      return { reverifyCurrent: false, buildOriginated: true, codeCheck, ...extra, ...(refused ? { ourCostGuard: refused } : {}) };
    });

  it("reserverar körningen under begärans nyckel innan fixern, och räknar den en gång", async () => {
    loopAsking("undecided");

    const outcome = await deployRun();

    expect(admitOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, runKey: "deploy-req",
      reason: "deploy_repair_our_cost", reserve: true });
    expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, runKey: "deploy-req",
      reason: "deploy_repair_our_cost" });
    expect(outcome).toMatchObject({ ourCost: true });
    expect(outcome).not.toHaveProperty("ourCostGuard");
  });

  it("vid taket: ingen fixer, vårt fel utan utslag mot koden, begäran stoppas och räknas inte igen", async () => {
    admitOurCostRunForChat.mockResolvedValue(refusal);
    loopAsking("undecided");

    const outcome = await deployRun();

    expect(outcome).toMatchObject({ ourCost: true, ourCostGuard: refusal });
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair", repairRequest });
    expect(settleRepairInterruptedByOurFault).toHaveBeenCalledOnce();
    expect(recordOurCostRunForChat).not.toHaveBeenCalled();
    expect(restoreQualityGateOpenRepair).toHaveBeenCalledOnce();
  });

  it("ett kodfel som loopen återskapade frågar aldrig skyddet: reparationsregeln gäller", async () => {
    admitOurCostRunForChat.mockResolvedValue(refusal);
    loopAsking("reproduced");

    const outcome = await deployRun();

    expect(admitOurCostRunForChat).not.toHaveBeenCalled();
    expect(outcome.ourCost).toBeUndefined();
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ verdict: "rejected" }));
  });

  it("fixerns leverantörsfel efter ett återskapat kodfel räknas i efterhand", async () => {
    loopAsking("reproduced", { fixerProviderFault: true });

    await deployRun();

    expect(admitOurCostRunForChat).not.toHaveBeenCalled();
    expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ runKey: "deploy-req" }));
  });

  it("en grind som klarade koden oförändrad körde ingen fixer och räknas inte", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true, codeCheck: "not_reproduced" });

    await deployRun();

    expect(recordOurCostRunForChat).not.toHaveBeenCalled();
  });

  it.each(["lease_lost", "time_budget_exceeded"] as const)("%s som lämnar raden till pending räknas", async (reason) => {
    tryServerRepairLoop.mockResolvedValue({ stop: { reason, retryable: true }, reverifyCurrent: false, codeCheck: "reproduced" });

    await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "holder", snapshot: snapshot(BASE_FILES_JSON) as never,
      force: true, repairRequest, buildError: { stage: "vercel-deploy", message: "boom" } });

    expect(recordOurCostRunForChat).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, runKey: "deploy-req",
      reason: "deploy_repair_our_cost" });
  });
});

describe("triggerBuildErrorRepair — terminalt tillstånd efter krasch", () => {
  it.each(["lease_lost", "time_budget_exceeded"] as const)(
    "leaves repairing when %s cannot be reset under the lost holder",
    async (reason) => {
      resetVersionVerificationToPending.mockResolvedValue(null);
      tryServerRepairLoop.mockResolvedValue({ stop: { reason, retryable: true }, reverifyCurrent: false });
      const outcome = await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "existing-holder",
        snapshot: snapshot(BASE_FILES_JSON) as never, force: true,
        buildError: { stage: "next-build", message: "boom" } });
      expect(outcome.verification).toEqual({ kind: "stop", reason, retryable: true });
      expect(failVersionVerification).not.toHaveBeenCalled();
      expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(versionId, expect.any(String), {
        verificationState: "repairing", filesRevision: "rev-a",
      });
      // The fallback matched no row (null): nothing is recorded.
      expect(settleFailedOrder).not.toHaveBeenCalled();
    },
  );

  it.each(["lease_lost", "time_budget_exceeded"] as const)(
    "F07: %s whose fallback fails the row stops the open order as our fault",
    async (reason) => {
      resetVersionVerificationToPending.mockResolvedValue(null);
      failVersionVerificationIfUnleased.mockResolvedValue({ applied: true });
      tryServerRepairLoop.mockResolvedValue({ stop: { reason, retryable: true }, reverifyCurrent: false });
      await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "existing-holder",
        snapshot: snapshot(BASE_FILES_JSON) as never, force: true,
        buildError: { stage: "next-build", message: "boom" } });
      expect(settleFailedOrder).toHaveBeenCalledWith({ chatId, versionId, verdict: "our_fault",
        source: "build_error_repair_interrupted" });
    },
  );

  it("held build-error repair returns lease STOP without wrapper acquisition/release or terminal failure", async () => {
    tryServerRepairLoop.mockResolvedValue({ stop: { reason: "lease_lost", retryable: true }, reverifyCurrent: false });
    const outcome = await repairBuildErrorUnderLease({ chatId, versionId, holderRunId: "existing-holder",
      snapshot: snapshot(BASE_FILES_JSON) as never, force: true, contextRetryUsed: true,
      buildError: { stage: "next-build", message: "boom" } });
    expect(outcome.verification).toEqual({ kind: "stop", reason: "lease_lost", retryable: true });
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(versionId, expect.any(String), "existing-holder");
    expect(failVersionVerificationIfUnleased).not.toHaveBeenCalled();
    expect(tryServerRepairLoop).toHaveBeenCalledWith(expect.objectContaining({
      runId: "existing-holder", baseFilesJson: BASE_FILES_JSON, baseFilesRevision: "rev-a",
      forceBuildGate: true, repairAuthority: "manual", contextRetryUsed: true,
    }));
    for (const mock of [acquireVerifyLease, releaseVerifyLease, getVersionFilesSnapshot, failVersionVerification,
      triggerServerVerification, readServerRepairBudget]) expect(mock).not.toHaveBeenCalled();
  });
  it("reads persisted automatic bootstrap on the actual revision without seeding before repair", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: false, buildOriginated: true });
    await triggerBuildErrorRepair({ chatId, versionId, buildError: { stage: "next-build", message: "boom" } });
    expect(readServerRepairBudget).toHaveBeenCalledWith({ chatId, versionId, runId: "run-1", filesRevision: "rev-a" });
    expect(readServerRepairBudget.mock.invocationCallOrder[0]).toBeLessThan(tryServerRepairLoop.mock.invocationCallOrder[0]);
    expect(tryServerRepairLoop).toHaveBeenCalledWith(expect.objectContaining({ repairAuthority: "automatic" }));
  });

  it("manual force never initializes/resets automatic capacity or grants future cron authority", async () => {
    tryServerRepairLoop.mockResolvedValue({ reverifyCurrent: true, buildOriginated: true });
    const result = await triggerBuildErrorRepair({ chatId, versionId, force: true, buildError: { stage: "next-build", message: "boom" } });
    expect(readServerRepairBudget).not.toHaveBeenCalled();
    expect(tryServerRepairLoop).toHaveBeenCalledWith(expect.objectContaining({ repairAuthority: "manual" }));
    expect(triggerServerVerification).not.toHaveBeenCalled();
    expect(result.verification).toEqual({ kind: "superseded", cause: "files", forceBuildCheck: true, contextRetryUsed: false });
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(versionId, expect.any(String), "run-1");
    expect(failVersionVerification).not.toHaveBeenCalled();
  });

  it("durably holds a before-first F3 migration decision and skips the repair loop", async () => {
    getVersionFilesSnapshot.mockResolvedValue({
      ...snapshot(BASE_FILES_JSON),
      lifecycleStage: "integrations",
    });
    evaluateServerOwnedF3Readiness.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "integration_migration_required",
      retryable: false,
    });

    const result = await run();

    expect(holdVersionForIntegrationMigration).toHaveBeenCalledWith(
      versionId,
      expect.objectContaining({
        filesJson: BASE_FILES_JSON,
        editKind: null,
        orchestrationSnapshot: null,
      }),
      "run-1",
    );
    expect(result.skippedReason).toBe("f3_readiness_hold");
    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
  });
  it("failar versionen när repair-loopen kraschar och filerna står kvar", async () => {
    tryServerRepairLoop.mockRejectedValue(new Error("repair exploded"));

    await run();

    expect(failVersionVerification).toHaveBeenCalledWith(
      versionId,
      "Server verification could not complete.",
      "run-1",
    );
    // Ingen redigering skedde, så ingen re-verify av B ska schemaläggas.
    expect(triggerServerVerification).not.toHaveBeenCalled();
    expect(releaseVerifyLease).toHaveBeenCalledWith(versionId, "run-1");
    // F07: vår egen krasch; en öppen beställning stoppas som vårt fel.
    expect(settleFailedOrder).toHaveBeenCalledExactlyOnceWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair" });
  });

  it("returns typed supersession instead of re-entering after release when files advance", async () => {
    tryServerRepairLoop.mockRejectedValue(new Error("repair exploded"));
    getVersionFilesSnapshot
      .mockResolvedValueOnce(snapshot(BASE_FILES_JSON))
      .mockResolvedValueOnce(snapshot(JSON.stringify([{ path: "app/page.tsx", content: "B" }])));

    const result = await run();

    // B får nå ett ärligt terminalt tillstånd på egna meriter — den får aldrig
    // failas från en överkörd repair av A.
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(triggerServerVerification).not.toHaveBeenCalled();
    expect(result.verification).toEqual({ kind: "superseded", cause: "files", forceBuildCheck: true, contextRetryUsed: false });
    expect(resetVersionVerificationToPending).toHaveBeenCalledWith(versionId, expect.any(String), "run-1");
  });

  it("failar inte en version som aldrig nådde repair-loopen", async () => {
    // Kastet kom före `repairing` — raden är orörd och ett fail vore ett nytt
    // falskt rött.
    getVersionFilesSnapshot.mockRejectedValue(new Error("db hiccup"));

    await run();

    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(triggerServerVerification).not.toHaveBeenCalled();
  });

  it("startar inget arbete när leasen inte kan bevisas (DB-fel)", async () => {
    acquireVerifyLease.mockResolvedValue({ proceed: false, reason: "lease_unavailable" });

    const outcome = await run();

    expect(outcome).toEqual({
      started: false,
      repairAvailable: false,
      skippedReason: "lease_unavailable",
    });
    expect(getVersionFilesSnapshot).not.toHaveBeenCalled();
    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(releaseVerifyLease).not.toHaveBeenCalled();
  });

  it("lämnar ett lyckat utfall orört", async () => {
    tryServerRepairLoop.mockResolvedValue({
      reverifyCurrent: false,
      contextCasMiss: false,
      integrationMigrationHoldApplied: false,
      integrationMigrationStop: null,
      buildOriginated: true,
    });

    const outcome = await run();

    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(outcome.started).toBe(true);
  });

  it("maps an applied after-repair migration hold to the existing readiness hold outcome", async () => {
    tryServerRepairLoop.mockResolvedValue({
      reverifyCurrent: false,
      contextCasMiss: false,
      integrationMigrationHoldApplied: true,
      integrationMigrationStop: "applied",
      buildOriginated: true,
    });

    const outcome = await run();

    expect(outcome).toEqual({
      started: false,
      repairAvailable: false,
      skippedReason: "f3_readiness_hold",
      verification: { kind: "stop", reason: "integration_migration_required", retryable: false },
    });
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(triggerServerVerification).not.toHaveBeenCalled();
  });

  it("maps an unavailable stopped migration hold without reporting an ordinary repair failure", async () => {
    tryServerRepairLoop.mockResolvedValue({
      reverifyCurrent: false,
      contextCasMiss: false,
      integrationMigrationHoldApplied: false,
      integrationMigrationStop: "unavailable",
      buildOriginated: true,
    });

    const outcome = await run();

    expect(outcome.skippedReason).toBe("f3_readiness_hold");
    expect(failVersionVerification).not.toHaveBeenCalled();
    expect(triggerServerVerification).not.toHaveBeenCalled();
  });

  it("L1: F3-readiness-hold startar ingen repair och promoverar inte", async () => {
    getVersionFilesSnapshot.mockResolvedValue({
      ...snapshot(BASE_FILES_JSON),
      lifecycleStage: "integrations",
      filesRevision: "rev_f3",
      parentVersionId: "ver_f2",
    });
    evaluateServerOwnedF3Readiness.mockResolvedValue({
      ready: false,
      ok: false,
      reason: "missing_env",
      retryable: false,
      spec: { requirements: [] },
      readiness: { ready: false, missingByIntegration: [] },
    });

    const outcome = await run();

    expect(outcome).toEqual({
      started: false,
      repairAvailable: false,
      skippedReason: "f3_readiness_hold",
      verification: { kind: "stop", reason: "missing_env", retryable: false },
    });
    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(persistF3ReadinessHold).toHaveBeenCalledWith(
      expect.objectContaining({
        at: "before_first_gate",
        result: expect.objectContaining({ reason: "missing_env" }),
      }),
    );
  });
});

describe("isAutoRepairBuildErrorEnabled — default på överallt sedan 2026-09-11", () => {
  it("är på i production utan explicit flagga (var av tills 40 dagars prod visade 3/3 lyckade reparationer)", () => {
    expect(isAutoRepairBuildErrorEnabled({ VERCEL_ENV: "production" })).toBe(true);
    expect(isAutoRepairBuildErrorEnabled({ VERCEL_ENV: "production", NODE_ENV: "production" })).toBe(
      true,
    );
    expect(isAutoRepairBuildErrorEnabled({})).toBe(true);
  });

  it("förblir på i preview och development", () => {
    expect(isAutoRepairBuildErrorEnabled({ VERCEL_ENV: "preview" })).toBe(true);
    expect(isAutoRepairBuildErrorEnabled({ NODE_ENV: "development" })).toBe(true);
  });

  it("stängs av bara av ett explicit nej — kill-switchen", () => {
    for (const value of ["0", "false", "off", "no", " OFF ", "No"]) {
      expect(isAutoRepairBuildErrorEnabled({ SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR: value })).toBe(
        false,
      );
    }
  });

  it("behandlar ett explicit ja och okända värden som på", () => {
    for (const value of ["1", "true", "on", "yes", "", "maybe"]) {
      expect(isAutoRepairBuildErrorEnabled({ SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR: value })).toBe(
        true,
      );
    }
  });
});

describe("triggerBuildErrorRepair — env-gaten utan force", () => {
  it("hoppar över när kill-switchen är satt", async () => {
    const previous = process.env.SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR;
    process.env.SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR = "0";
    try {
      const outcome = await triggerBuildErrorRepair({
        chatId,
        versionId,
        buildError: { stage: "next-build", message: "boom" },
      });
      expect(outcome).toEqual({
        started: false,
        repairAvailable: false,
        skippedReason: "auto_repair_disabled",
      });
      expect(acquireVerifyLease).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR;
      else process.env.SAJTMASKIN_AUTO_REPAIR_BUILD_ERROR = previous;
    }
  });
});

describe("triggerBuildErrorRepair — hung repairing without fresh lease (C1/C2)", () => {
  it("fails the hung row before starting a forced retry", async () => {
    getVersionById.mockResolvedValue({
      id: versionId,
      verification_state: "repairing",
      files_revision: "rev-1",
      verification_summary: "Server-side repair in progress.",
    });
    getRunningVersionLease.mockResolvedValue({
      runId: "zombie",
      status: "running",
      createdAt: new Date(Date.now() - 16 * 60_000),
      updatedAt: new Date(Date.now() - 14 * 60_000),
      leaseExpiresAt: new Date(Date.now() + 60_000),
    });
    failVersionVerificationIfUnleased.mockResolvedValue({ applied: true });
    tryServerRepairLoop.mockResolvedValue({
      supersededByUserEdit: false,
      buildOriginated: true,
    });

    await run();

    expect(failVersionVerificationIfUnleased).toHaveBeenCalledWith(
      versionId,
      expect.stringContaining("avbröts"),
      { verificationState: "repairing", filesRevision: "rev-1" },
    );
    expect(acquireVerifyLease).toHaveBeenCalledOnce();
    expect(tryServerRepairLoop).toHaveBeenCalledOnce();
    // F07: en tidigare reparation av oss dog; en öppen beställning stoppas som vårt fel.
    expect(settleFailedOrder).toHaveBeenCalledWith({ chatId, versionId, verdict: "our_fault",
      source: "build_error_repair_aborted" });
  });

  it("does not start a silent auto-repair loop after failing the hung row", async () => {
    getVersionById.mockResolvedValue({
      id: versionId,
      verification_state: "repairing",
      files_revision: null,
    });
    getRunningVersionLease.mockResolvedValue(null);

    const outcome = await triggerBuildErrorRepair({
      chatId,
      versionId,
      buildError: { stage: "next-build", message: "boom" },
    });

    expect(failVersionVerificationIfUnleased).toHaveBeenCalledOnce();
    expect(acquireVerifyLease).not.toHaveBeenCalled();
    expect(tryServerRepairLoop).not.toHaveBeenCalled();
    expect(outcome.started).toBe(false);
    // The fail matched no row (null): nothing is recorded.
    expect(settleFailedOrder).not.toHaveBeenCalled();
  });
});
