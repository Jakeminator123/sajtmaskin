import { beforeEach, describe, expect, it, vi } from "vitest";

const triggerBuildErrorRepair = vi.hoisted(() => vi.fn());
const getVercelDeploymentBuildLogText = vi.hoisted(() => vi.fn());
const isQualityGateConfigured = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
}));

vi.mock("@/lib/gen/defaults", () => ({
  REPAIR_LOOP_BUDGET_MS: 600_000,
}));

vi.mock("@/lib/gen/verify/server-verify", () => ({
  triggerBuildErrorRepair,
}));

vi.mock("@/lib/gen/verify/preview-quality-gate", () => ({
  isQualityGateConfigured,
}));

vi.mock("@/lib/vercel/vercel-deploy", () => ({
  getVercelDeploymentBuildLogText,
}));

vi.mock("@/lib/gen/verify/repair-phase-signal", () => ({
  withRepairPhaseSignal: async (_params: unknown, fn: () => Promise<unknown>) => fn(),
  recordRepairPhaseSignal: async () => undefined,
}));

const { runDeployBuildRepair } = await import("./deploy-repair");

describe("runDeployBuildRepair", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isQualityGateConfigured.mockReturnValue(true);
    getVercelDeploymentBuildLogText.mockResolvedValue(null);
    triggerBuildErrorRepair.mockImplementation(
      async (params: { onRepairAvailable?: (p: unknown) => void }) => {
        params.onRepairAvailable?.({
          versionId: "ver_1",
          summary: "Server repair passed quality gate.",
          repairAvailableAt: "2026-07-08T00:00:00.000Z",
        });
        return { started: true, repairAvailable: true };
      },
    );
  });

  it("runs a forced, deadline-bounded build-error repair and returns repair_available", async () => {
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      vercelDeploymentId: "dpl_1",
      fallbackMessage: "fallback",
    });

    expect(result.status).toBe("repair_available");
    expect(result.summary).toBe("Server repair passed quality gate.");

    // Reuses the preview-VM build-error repair path, forced (bypasses the
    // auto-repair env gate) and deadline-bounded — but NEVER redeploys/promotes
    // (triggerBuildErrorRepair only produces repair_available).
    expect(triggerBuildErrorRepair).toHaveBeenCalledTimes(1);
    const call = triggerBuildErrorRepair.mock.calls[0][0];
    expect(call.force).toBe(true);
    expect(typeof call.repairDeadlineEpochMs).toBe("number");
    expect(call.buildError.stage).toBe("vercel-deploy");
    expect(call.repairProvenance).toEqual({
      origin: "deploy-repair",
      deploymentId: "dep_1",
    });
  });

  it("uses the fetched Vercel build-log text as repair context when available", async () => {
    getVercelDeploymentBuildLogText.mockResolvedValue("Module not found: './missing'");

    await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      vercelDeploymentId: "dpl_1",
      fallbackMessage: "fallback message",
    });

    const call = triggerBuildErrorRepair.mock.calls[0][0];
    expect(call.buildError.message).toBe("Module not found: './missing'");
  });

  it("falls back to the supplied message when no build log is available", async () => {
    getVercelDeploymentBuildLogText.mockResolvedValue(null);

    await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      vercelDeploymentId: null,
      fallbackMessage: "fallback message",
    });

    const call = triggerBuildErrorRepair.mock.calls[0][0];
    expect(call.buildError.message).toBe("fallback message");
    // No Vercel id → no log fetch attempted.
    expect(getVercelDeploymentBuildLogText).not.toHaveBeenCalled();
  });

  it("maps a busy lease to repairing", async () => {
    triggerBuildErrorRepair.mockResolvedValue({
      started: false,
      repairAvailable: false,
      skippedReason: "lease_busy",
    });
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      fallbackMessage: "fallback",
    });
    expect(result.status).toBe("repairing");
  });

  it("maps a newer version to superseded", async () => {
    triggerBuildErrorRepair.mockResolvedValue({
      started: false,
      repairAvailable: false,
      skippedReason: "not_latest",
    });
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      fallbackMessage: "fallback",
    });
    expect(result.status).toBe("superseded");
  });

  it("maps file or context supersession to superseded", async () => {
    triggerBuildErrorRepair.mockResolvedValue({
      started: true,
      repairAvailable: false,
      verification: { kind: "superseded", cause: "files", forceBuildCheck: true, contextRetryUsed: false },
    });
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      fallbackMessage: "fallback",
    });
    expect(result).toMatchObject({ status: "superseded", skippedReason: "files" });
  });

  it.each(["lease_lost", "time_budget_exceeded"] as const)(
    "maps retryable %s to unavailable instead of a stuck failure",
    async (reason) => {
      triggerBuildErrorRepair.mockResolvedValue({
        started: true,
        repairAvailable: false,
        verification: { kind: "stop", reason, retryable: true },
      });
      const result = await runDeployBuildRepair({
        chatId: "chat_1",
        versionId: "ver_1",
        deploymentId: "dep_1",
        fallbackMessage: "fallback",
      });
      // Point 1 of the review of #2246: our time budget or lease is our cost.
      expect(result).toEqual({ status: "unavailable", skippedReason: reason, ourFault: true });
    },
  );

  // Samordnarens beslut 2026-12-14: the loop's own check decides whether the
  // failure is a code error before the fixer runs.
  it("marks a repair that ran at our cost, and a failure that was not a code error", async () => {
    const params = { chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1", fallbackMessage: "fallback" };
    triggerBuildErrorRepair.mockImplementation(async (input: { onRepairAvailable?: (p: unknown) => void }) => {
      input.onRepairAvailable?.({ versionId: "ver_1", summary: null, repairAvailableAt: "2026-12-14T00:00:00.000Z" });
      return { started: true, repairAvailable: true, codeCheck: "not_reproduced", ourCost: true };
    });
    expect(await runDeployBuildRepair(params)).toEqual({ status: "repair_available", summary: null,
      repairAvailableAt: "2026-12-14T00:00:00.000Z", ourFault: true, notCodeError: true });

    triggerBuildErrorRepair.mockImplementation(async (input: { onRepairAvailable?: (p: unknown) => void }) => {
      input.onRepairAvailable?.({ versionId: "ver_1", summary: "fixed", repairAvailableAt: "2026-12-14T00:00:00.000Z" });
      return { started: true, repairAvailable: true, codeCheck: "undecided", ourCost: true };
    });
    expect(await runDeployBuildRepair(params)).toEqual({ status: "repair_available", summary: "fixed",
      repairAvailableAt: "2026-12-14T00:00:00.000Z", ourFault: true });

    triggerBuildErrorRepair.mockResolvedValue({ started: true, repairAvailable: false, ourCost: true,
      verification: { kind: "stop", reason: "repair_settled", retryable: false, gateVerdict: "our_fault" } });
    expect(await runDeployBuildRepair(params)).toEqual({ status: "failed", ourFault: true });
  });

  it("returns failed when the loop ran but could not fix the build", async () => {
    triggerBuildErrorRepair.mockResolvedValue({ started: true, repairAvailable: false });
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      fallbackMessage: "fallback",
    });
    expect(result.status).toBe("failed");
  });

  // SM-199: a free booking goes back after our own crash, so the route needs to tell it apart.
  it("marks a failure our own crash gave apart from code the loop could not fix", async () => {
    triggerBuildErrorRepair.mockResolvedValue({
      started: true,
      repairAvailable: false,
      verification: { kind: "stop", reason: "repair_settled", retryable: false, gateVerdict: "our_fault" },
    });
    const params = { chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1", fallbackMessage: "fallback" };
    expect(await runDeployBuildRepair(params)).toEqual({ status: "failed", ourFault: true });

    triggerBuildErrorRepair.mockResolvedValue({
      started: true,
      repairAvailable: false,
      verification: { kind: "stop", reason: "repair_settled", retryable: false, gateVerdict: "rejected" },
    });
    expect(await runDeployBuildRepair(params)).toEqual({ status: "failed" });
  });

  // SM-198/SM-199: the route's request reaches the loop, so its verdicts name it.
  it("passes the route's repair request to the loop only when there is one", async () => {
    const repairRequest = { claimKey: "deploy-req", ordinaryPaid: true };
    const params = { chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1", fallbackMessage: "fallback" };
    await runDeployBuildRepair({ ...params, repairRequest });
    expect(triggerBuildErrorRepair.mock.calls[0][0].repairRequest).toEqual(repairRequest);

    await runDeployBuildRepair(params);
    expect(triggerBuildErrorRepair.mock.calls[1][0]).not.toHaveProperty("repairRequest");
  });

  // PR E (`SM-223`): the guard on our cost refused the fixer; the run is ours.
  it("maps the guard's refusal to our_cost_guard, as our fault, with the refusal for the answer", async () => {
    const refusal = { scope: "account", runs: 10, reopensAt: new Date("2026-12-15T10:00:00.000Z") };
    triggerBuildErrorRepair.mockResolvedValue({ started: true, repairAvailable: false, ourCost: true,
      codeCheck: "undecided", ourCostGuard: refusal,
      verification: { kind: "stop", reason: "repair_settled", retryable: false, gateVerdict: "our_fault" } });
    expect(await runDeployBuildRepair({ chatId: "chat_1", versionId: "ver_1", deploymentId: "dep_1",
      fallbackMessage: "fallback" })).toEqual({ status: "our_cost_guard", ourFault: true, ourCostGuard: refusal });
  });

  it("returns unavailable without running when the quality gate is not configured", async () => {
    isQualityGateConfigured.mockReturnValue(false);
    const result = await runDeployBuildRepair({
      chatId: "chat_1",
      versionId: "ver_1",
      deploymentId: "dep_1",
      fallbackMessage: "fallback",
    });
    expect(result.status).toBe("unavailable");
    expect(triggerBuildErrorRepair).not.toHaveBeenCalled();
  });
});
