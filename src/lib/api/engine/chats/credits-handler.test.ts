import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const attachVersionToPendingUsageAsync = vi.hoisted(() => vi.fn());
const getLlmUsageContext = vi.hoisted(() => vi.fn(() => ({ claimKey: "claim_1" })));
const establishGenerationBilling = vi.hoisted(() => vi.fn());
const settleGenerationBilling = vi.hoisted(() => vi.fn());
const reattributeGenerationBillingUsage = vi.hoisted(() => vi.fn());
const recordQualityGateStopWithRetries = vi.hoisted(() => vi.fn());
const recordOurFaultRepairInterruption = vi.hoisted(() => vi.fn());
const recordUnbilledOrder = vi.hoisted(() => vi.fn());
const dbState = vi.hoisted(() => ({ configured: true }));

vi.mock("@/lib/observability/llm-usage", () => ({
  attachVersionToPendingUsageAsync,
  getLlmUsageContext,
}));
vi.mock("@/lib/db/services/generation-billing", () => ({
  establishGenerationBilling,
  settleGenerationBilling,
  reattributeGenerationBillingUsage,
  recordQualityGateStopWithRetries,
  recordOurFaultRepairInterruption,
}));
vi.mock("@/lib/db/client", () => ({
  get dbConfigured() { return dbState.configured; },
  db: {},
}));
vi.mock("@/lib/db/services/unbilled-order-block", () => ({ recordUnbilledOrder }));
vi.mock("@/lib/db/services/transactions", () => ({
  InsufficientCreditsError: class InsufficientCreditsError extends Error {
    readonly code = "INSUFFICIENT_CREDITS";
    constructor(
      readonly required: number,
      readonly available: number,
    ) {
      super(`Insufficient credits: need ${required}, have ${available}`);
      this.name = "InsufficientCreditsError";
    }
  },
}));

const { createCommitCreditsOnce, createUnbilledOrderRecorder } = await import("./credits-handler");

function creditCheck(overrides: Record<string, unknown> = {}) {
  return {
    ok: true as const,
    cost: 10,
    action: "prompt.create" as const,
    context: {},
    user: { id: "user_1" },
    isTest: false,
    sessionId: "session_1",
    guestUsageType: null,
    commit: vi.fn(async () => undefined),
    refund: vi.fn(async () => undefined),
    ...overrides,
  };
}

beforeEach(() => {
  attachVersionToPendingUsageAsync.mockResolvedValue(undefined);
  establishGenerationBilling.mockResolvedValue(undefined);
  settleGenerationBilling.mockResolvedValue(undefined);
  reattributeGenerationBillingUsage.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  establishGenerationBilling.mockReset();
  settleGenerationBilling.mockReset();
  vi.restoreAllMocks();
});

describe("createCommitCreditsOnce", () => {
  it("persists and attaches the separate brief receipt before settling, exactly once", async () => {
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never, { briefUsageClaimKey: " brief-claim " });
    await commit({ chatId: "chat_1", versionId: "version_1" });
    await commit({ chatId: "chat_1", versionId: "version_1" });
    expect(establishGenerationBilling).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ versionId: "version_1", claimKey: "claim_1", claimKeys: ["brief-claim"] }));
    expect(reattributeGenerationBillingUsage).toHaveBeenCalledExactlyOnceWith({ chatId: "chat_1", versionId: "version_1", claimKeys: ["claim_1", "brief-claim"] });
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(reattributeGenerationBillingUsage.mock.invocationCallOrder[0]!);
    expect(attachVersionToPendingUsageAsync.mock.invocationCallOrder[0]).toBeLessThan(reattributeGenerationBillingUsage.mock.invocationCallOrder[0]!);
    expect(reattributeGenerationBillingUsage.mock.invocationCallOrder[0]).toBeLessThan(settleGenerationBilling.mock.invocationCallOrder[0]!);
    expect(check.commit).not.toHaveBeenCalled();
  });

  it("F07: records finalize's verdict on the marker before the usage is attached, so a failed attachment keeps it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    recordQualityGateStopWithRetries.mockResolvedValue(true);
    attachVersionToPendingUsageAsync.mockRejectedValue(new Error("usage store unavailable"));
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1",
      qualityGateVerdict: "rejected" });
    // F07 step 2 (R2): the request is named, so a paid autofix booking on a
    // version whose order is already stopped is stopped on its own.
    expect(recordQualityGateStopWithRetries).toHaveBeenCalledExactlyOnceWith({ chatId: "chat_1", versionId: "version_1",
      verdict: "rejected", repairRequest: { claimKey: "claim_1" } });
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(recordQualityGateStopWithRetries.mock.invocationCallOrder[0]!);
    expect(recordQualityGateStopWithRetries.mock.invocationCallOrder[0]).toBeLessThan(attachVersionToPendingUsageAsync.mock.invocationCallOrder[0]!);
    expect(settleGenerationBilling).not.toHaveBeenCalled();
  });

  it("F07: records no verdict without one, nor on a version our own interruption already waived", async () => {
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1" });
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_2",
      interruptedByOurFault: true, qualityGateVerdict: "rejected" });
    expect(recordQualityGateStopWithRetries).not.toHaveBeenCalled();
    expect(settleGenerationBilling).toHaveBeenCalledTimes(2);
  });

  it("does not settle a partial bill if the separate brief attachment fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    reattributeGenerationBillingUsage.mockRejectedValue(new Error("brief attachment unavailable"));
    await createCommitCreditsOnce(creditCheck() as never, { briefUsageClaimKey: "brief-claim" })({ chatId: "chat_1", versionId: "version_1" });
    expect(establishGenerationBilling).toHaveBeenCalledOnce();
    expect(establishGenerationBilling).toHaveBeenCalledWith(expect.objectContaining({ claimKeys: ["brief-claim"] }));
    expect(settleGenerationBilling).not.toHaveBeenCalled();
  });

  it("keeps cache-hit/legacy generations and targetless work on the existing billing path", async () => {
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1" });
    await createCommitCreditsOnce(creditCheck() as never, { briefUsageClaimKey: "brief-claim" })();
    expect(reattributeGenerationBillingUsage).not.toHaveBeenCalled();
  });

  it("retries the atomic marker with both receipts and never leaves a generation-only marker on failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    establishGenerationBilling.mockRejectedValue(new Error("marker write failed"));
    await expect(createCommitCreditsOnce(creditCheck() as never, { briefUsageClaimKey: "brief-claim" })({ chatId: "chat_1", versionId: "version_1" })).rejects.toThrow("marker write failed");
    expect(establishGenerationBilling).toHaveBeenCalledTimes(3);
    for (const [input] of establishGenerationBilling.mock.calls) expect(input).toMatchObject({ claimKey: "claim_1", claimKeys: ["brief-claim"] });
    expect(attachVersionToPendingUsageAsync).not.toHaveBeenCalled();
    expect(reattributeGenerationBillingUsage).not.toHaveBeenCalled();
    expect(settleGenerationBilling).not.toHaveBeenCalled();
  });

  it("uses usage settlement instead of the fixed debit for a finalized version", async () => {
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);

    await commit({ chatId: "chat_1", versionId: "version_1" });
    await commit({ chatId: "chat_1", versionId: "version_1" });

    expect(attachVersionToPendingUsageAsync).toHaveBeenCalledTimes(1);
    expect(attachVersionToPendingUsageAsync).toHaveBeenCalledWith("chat_1", "version_1", "claim_1");
    expect(settleGenerationBilling).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "version_1",
      userId: "user_1",
      isTest: false,
    });
    expect(establishGenerationBilling).toHaveBeenCalledWith({
      chatId: "chat_1",
      versionId: "version_1",
      userId: "user_1",
      isTest: false,
      claimKey: "claim_1",
    });
    expect(check.commit).not.toHaveBeenCalled();
  });

  // Ägarbeslut 2026-12-12: the marker of a version recovered after our fault
  // carries the waiver; every other target keeps the exact marker it had.
  it("forwards a recovered version's interruption by our fault to its marker", async () => {
    const check = creditCheck();
    await createCommitCreditsOnce(check as never)({
      chatId: "chat_1",
      versionId: "version_1",
      campaignGenerationEligible: false,
      interruptedByOurFault: true,
    });

    expect(establishGenerationBilling).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat_1",
      versionId: "version_1",
      userId: "user_1",
      isTest: false,
      claimKey: "claim_1",
      interruptedByOurFault: true,
    });
    expect(settleGenerationBilling).toHaveBeenCalledOnce();
    expect(check.commit).not.toHaveBeenCalled();
  });

  // F07 (N2 on #2230): a recovered version a stop that was not our fault cut
  // short closes its order on the marker; with our fault the waiver decides.
  it.each([
    ["a stop that was not our fault", {}, { recoveredAfterStreamAbort: true }],
    ["our fault", { interruptedByOurFault: true }, { interruptedByOurFault: true }],
  ])("forwards a recovered version after %s to its marker", async (_label, target, expected) => {
    await createCommitCreditsOnce(creditCheck() as never)({
      chatId: "chat_1",
      versionId: "version_1",
      campaignGenerationEligible: false,
      recoveredAfterStreamAbort: true,
      ...target,
    });

    expect(establishGenerationBilling).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat_1",
      versionId: "version_1",
      userId: "user_1",
      isTest: false,
      claimKey: "claim_1",
      ...expected,
    });
  });

  // A version finalize saved after the provider's stream stopped before its
  // final event keeps its campaign eligibility; the marker writer ignores the
  // waiver on a campaign marker (`generation-billing.ts`).
  it.each([
    ["an ordinary chat", {}],
    ["a quick builder chat", {
      campaignBenefit: { entitlementId: "campaign_1", phase: "quick_followup_1" },
      campaignProject: true,
    }],
  ])("forwards the waiver of a version saved after an interrupted stream in %s", async (_label, overrides) => {
    const check = creditCheck(overrides);
    await createCommitCreditsOnce(check as never)({
      chatId: "chat_1",
      versionId: "version_1",
      campaignGenerationEligible: true,
      interruptedByOurFault: true,
    });

    expect(establishGenerationBilling).toHaveBeenCalledOnce();
    expect(establishGenerationBilling).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "version_1", interruptedByOurFault: true }),
    );
    expect(check.commit).not.toHaveBeenCalled();
  });

  // Granskningsfynd på #2201: the waiver line counts only versions whose
  // marker this charge wrote with the waiver.
  it.each([
    ["a fresh marker with the waiver", { streamInterruptionWaived: true }, true],
    ["an existing marker or a campaign marker", { streamInterruptionWaived: false }, false],
  ])("tells post-finalize whether it wrote the waiver: %s", async (_label, marker, written) => {
    establishGenerationBilling.mockResolvedValue(marker);
    const onStreamInterruptionWaiver = vi.fn();
    const commit = createCommitCreditsOnce(creditCheck() as never);

    await commit({ chatId: "chat_1", versionId: "version_1", interruptedByOurFault: true }, { onStreamInterruptionWaiver });

    expect(onStreamInterruptionWaiver).toHaveBeenCalledExactlyOnceWith(written);
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(onStreamInterruptionWaiver.mock.invocationCallOrder[0]!);
  });

  // SM-180 (F07 step 2): an autofix in place that our fault cut short found
  // the version's marker, so no waiver was written; its own request is our
  // cost, recorded before the settlement.
  it("SM-180: waives the request of a version our fault cut short when the marker already existed", async () => {
    establishGenerationBilling.mockResolvedValue({ streamInterruptionWaived: false });
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1", interruptedByOurFault: true });
    expect(recordOurFaultRepairInterruption).toHaveBeenCalledExactlyOnceWith({
      chatId: "chat_1", versionId: "version_1", claimKey: "claim_1",
    });
    expect(recordOurFaultRepairInterruption.mock.invocationCallOrder[0]).toBeLessThan(settleGenerationBilling.mock.invocationCallOrder[0]!);
  });

  it.each([
    ["a fresh marker that carries the waiver", { streamInterruptionWaived: true }, { interruptedByOurFault: true }],
    ["a version our fault did not cut", { streamInterruptionWaived: false }, {}],
  ])("SM-180: waives no request for %s", async (_label, marker, target) => {
    establishGenerationBilling.mockResolvedValue(marker);
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1", ...target });
    expect(recordOurFaultRepairInterruption).not.toHaveBeenCalled();
    expect(settleGenerationBilling).toHaveBeenCalledOnce();
  });

  it("asks nothing about the waiver for a version our fault did not cut", async () => {
    const onStreamInterruptionWaiver = vi.fn();
    await createCommitCreditsOnce(creditCheck() as never)({ chatId: "chat_1", versionId: "version_1" }, { onStreamInterruptionWaiver });
    expect(onStreamInterruptionWaiver).not.toHaveBeenCalled();
  });

  it("refuses a quick builder recovered version before any marker, also after our fault", async () => {
    const check = creditCheck({
      campaignBenefit: { entitlementId: "campaign_1", phase: "quick_followup_1" },
      campaignProject: true,
    });
    await expect(createCommitCreditsOnce(check as never)({
      chatId: "chat_1",
      versionId: "recovered",
      campaignGenerationEligible: false,
      interruptedByOurFault: true,
    })).rejects.toThrow("Ingen gratistur har förbrukats");
    expect(establishGenerationBilling).not.toHaveBeenCalled();
  });

  it("settles an account-bound free generation through the same version ledger", async () => {
    const check = creditCheck({ usingFreeGeneration: true });
    const commit = createCommitCreditsOnce(check as never);
    await commit({ chatId: "chat_1", versionId: "version_1" });

    expect(check.commit).not.toHaveBeenCalled();
    expect(settleGenerationBilling).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", isTest: false }),
    );
  });

  it("freezes the campaign entitlement and phase on the successful version marker", async () => {
    const check = creditCheck({
      campaignBenefit: { entitlementId: "campaign_1", phase: "followup" },
      campaignProject: true,
    });
    const commit = createCommitCreditsOnce(check as never);
    await commit({ chatId: "chat_1", versionId: "version_2" });

    expect(establishGenerationBilling).toHaveBeenCalledWith(
      expect.objectContaining({
        campaignEntitlementId: "campaign_1",
        campaignPhase: "followup",
        freeGenerationEligible: false,
      }),
    );
  });

  it("spends a quick builder slot only on a normal preview-ready full version", async () => {
    const check = creditCheck({
      campaignBenefit: { entitlementId: "campaign_1", phase: "quick_followup_1" },
      campaignProject: true,
    });
    await createCommitCreditsOnce(check as never)();
    await expect(createCommitCreditsOnce(check as never)({ chatId: "chat_1", versionId: "aborted", campaignGenerationEligible: false }))
      .rejects.toThrow("Ingen gratistur har förbrukats");
    expect(establishGenerationBilling).not.toHaveBeenCalled();

    await createCommitCreditsOnce(check as never)({ chatId: "chat_1", versionId: "version_2", campaignGenerationEligible: true });
    expect(establishGenerationBilling).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      campaignEntitlementId: "campaign_1", campaignPhase: "quick_followup_1", versionId: "version_2", freeGenerationEligible: false,
    }));
  });

  it("uses the existing fixed charge for non-version actions", async () => {
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);
    await commit();
    expect(check.commit).toHaveBeenCalledTimes(1);
    expect(establishGenerationBilling).not.toHaveBeenCalled();
    expect(settleGenerationBilling).not.toHaveBeenCalled();
  });

  it("guards a targetless fixed commit against a raced negative balance", async () => {
    const { InsufficientCreditsError } = await import("@/lib/db/services/transactions");
    const error = new InsufficientCreditsError(4, 0);
    const check = creditCheck({ commit: vi.fn().mockRejectedValue(error) });
    const commit = createCommitCreditsOnce(check as never, {
      rejectIfNegativeFixedCommit: true,
    });

    await expect(commit()).rejects.toBe(error);
    expect(check.commit).toHaveBeenCalledOnce();
    expect(check.commit).toHaveBeenCalledWith({ rejectIfNegative: true });
    expect(establishGenerationBilling).not.toHaveBeenCalled();
  });

  it.each([
    ["a build that ended without a version", {}],
    ["a plan turn", { rejectIfNegativeFixedCommit: true }],
  ] as const)("H20: ties the fixed charge of %s to its build order", async (_label, options) => {
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never, { ...options, fixedChargeKey: " build_request:order-1 " });
    await commit();
    expect(check.commit).toHaveBeenCalledOnce();
    expect(check.commit).toHaveBeenCalledWith({ rejectIfNegative: true, idempotencyKey: "build_request:order-1" });
  });

  it("H20: a version settles through its own ledger and never spends the order's fixed-charge key", async () => {
    const check = creditCheck();
    await createCommitCreditsOnce(check as never, { fixedChargeKey: "build_request:order-1" })({ chatId: "chat_1", versionId: "version_1" });
    expect(check.commit).not.toHaveBeenCalled();
    expect(settleGenerationBilling).toHaveBeenCalledOnce();
  });

  it("H03: keeps the targetless charge-after path tolerant but never overdraws it", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new Error("fixed debit unavailable");
    const check = creditCheck({ commit: vi.fn().mockRejectedValue(error) });
    const commit = createCommitCreditsOnce(check as never);

    await expect(commit()).resolves.toBeUndefined();
    expect(check.commit).toHaveBeenCalledWith({ rejectIfNegative: true });
    expect(errorSpy).toHaveBeenCalledWith("[credits] Failed to charge:", error);
  });

  it("establishes the retry marker before attachment and leaves attachment failure pending", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    attachVersionToPendingUsageAsync.mockRejectedValue(new Error("usage attachment unavailable"));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);

    await commit({ chatId: "chat_1", versionId: "version_1" });

    expect(establishGenerationBilling).toHaveBeenCalledOnce();
    expect(attachVersionToPendingUsageAsync).toHaveBeenCalledOnce();
    expect(settleGenerationBilling).not.toHaveBeenCalled();
    expect(establishGenerationBilling.mock.invocationCallOrder[0]).toBeLessThan(
      attachVersionToPendingUsageAsync.mock.invocationCallOrder[0]!,
    );
    expect(check.commit).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[generation-billing] Kunde inte efterstämpla usage:",
      expect.any(Error),
    );
  });

  it("retries a transient marker failure before attachment and settlement", async () => {
    establishGenerationBilling.mockRejectedValueOnce(new Error("marker unavailable"));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);

    await commit({ chatId: "chat_1", versionId: "version_1" });

    expect(establishGenerationBilling).toHaveBeenCalledTimes(2);
    expect(attachVersionToPendingUsageAsync).toHaveBeenCalledOnce();
    expect(settleGenerationBilling).toHaveBeenCalledOnce();
    expect(check.commit).not.toHaveBeenCalled();
  });

  it("stops before attachment and settlement when the marker persistently fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    establishGenerationBilling.mockRejectedValue(new Error("marker unavailable"));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);

    await expect(commit({ chatId: "chat_1", versionId: "version_1" })).rejects.toThrow(
      "marker unavailable",
    );

    expect(establishGenerationBilling).toHaveBeenCalledTimes(3);
    expect(attachVersionToPendingUsageAsync).not.toHaveBeenCalled();
    expect(settleGenerationBilling).not.toHaveBeenCalled();
    expect(check.commit).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[generation-billing] Kunde inte spara completion-markören:",
      expect.any(Error),
    );
  });

  it("retries a transient settlement error without a standalone debit", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    settleGenerationBilling.mockRejectedValueOnce(new Error("db unavailable"));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);
    await commit({ chatId: "chat_1", versionId: "version_1" });
    expect(check.commit).not.toHaveBeenCalled();
    expect(settleGenerationBilling).toHaveBeenCalledTimes(2);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("H03: never fails a delivered version on settlement; the pending marker stays for reconciliation", async () => {
    // Avräkningen skriver av det som inte ryms i övertrasseringen (E3) och
    // kastar inte längre för otillräckligt saldo. Ett fel som ändå kommer är
    // tillfälligt och får inte göra en sparad version till ett fel i strömmen.
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { InsufficientCreditsError } = await import("@/lib/db/services/transactions");
    settleGenerationBilling.mockRejectedValue(new InsufficientCreditsError(2, 0));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);

    await expect(commit({ chatId: "chat_1", versionId: "version_1" })).resolves.toBeUndefined();
    expect(settleGenerationBilling).toHaveBeenCalledTimes(3);
    expect(check.commit).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[generation-billing] Kunde inte debitera completion-markören:",
      expect.any(Error),
    );
  });

  it("H03: a build on a tier without free generation never claims the account's free generation", async () => {
    const check = creditCheck({ freeGenerationTierAllowed: false });
    await createCommitCreditsOnce(check as never)({ chatId: "chat_1", versionId: "version_1" });

    expect(establishGenerationBilling).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: "version_1", freeGenerationEligible: false }),
    );
  });

  it("H03: tells the customer in the stream when the build went below zero and part was written off", async () => {
    settleGenerationBilling.mockResolvedValue({
      status: "written_off",
      creditsCharged: 22,
      creditsAddedThisRun: 22,
      creditsRefundedThisRun: 0,
      creditsWrittenOff: 8,
      balanceAfter: -10,
    });
    const onSettlementNotice = vi.fn();

    await createCommitCreditsOnce(creditCheck() as never)(
      { chatId: "chat_1", versionId: "version_1" },
      { onSettlementNotice },
    );

    expect(onSettlementNotice).toHaveBeenCalledExactlyOnceWith({
      balance: -10,
      writtenOffCredits: 8,
      message: expect.stringContaining("Saldot är nu -10 credits och 8 credits har skrivits av"),
    });
  });

  it("H03: tells the customer when the build went below zero without a write-off", async () => {
    settleGenerationBilling.mockResolvedValue({
      status: "charged",
      creditsCharged: 14,
      creditsAddedThisRun: 14,
      creditsRefundedThisRun: 0,
      creditsWrittenOff: 0,
      balanceAfter: -2,
    });
    const onSettlementNotice = vi.fn();

    await createCommitCreditsOnce(creditCheck() as never)(
      { chatId: "chat_1", versionId: "version_1" },
      { onSettlementNotice },
    );

    expect(onSettlementNotice).toHaveBeenCalledExactlyOnceWith({
      balance: -2,
      writtenOffCredits: 0,
      message: "Bygget kostade 14 credits. Saldot är nu -2 credits. Fyll på innan nästa bygge.",
    });
  });

  it.each([
    ["the balance stays at or above zero", 0],
    ["no user is charged (test account)", null],
  ])("H03: sends no notice when %s", async (_label, balanceAfter) => {
    settleGenerationBilling.mockResolvedValue({
      status: "charged",
      creditsCharged: 12,
      creditsAddedThisRun: 12,
      creditsRefundedThisRun: 0,
      creditsWrittenOff: 0,
      balanceAfter,
    });
    const onSettlementNotice = vi.fn();
    await createCommitCreditsOnce(creditCheck() as never)(
      { chatId: "chat_1", versionId: "version_1" },
      { onSettlementNotice },
    );
    expect(onSettlementNotice).not.toHaveBeenCalled();
  });

  it("H03: a failing notice receiver never fails the delivered build", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    settleGenerationBilling.mockResolvedValue({
      status: "written_off",
      creditsCharged: 22,
      creditsAddedThisRun: 22,
      creditsRefundedThisRun: 0,
      creditsWrittenOff: 8,
      balanceAfter: -10,
    });

    await expect(
      createCommitCreditsOnce(creditCheck() as never)(
        { chatId: "chat_1", versionId: "version_1" },
        {
          onSettlementNotice: () => {
            throw new Error("stream closed");
          },
        },
      ),
    ).resolves.toBeUndefined();
    expect(settleGenerationBilling).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledWith(
      "[generation-billing] Kunde inte skicka saldobeskedet:",
      expect.any(Error),
    );
  });

  it("keeps a persistent failure out of the standalone credit ledger", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    settleGenerationBilling.mockRejectedValue(new Error("db unavailable"));
    const check = creditCheck();
    const commit = createCommitCreditsOnce(check as never);
    await commit({ chatId: "chat_1", versionId: "version_1" });
    expect(settleGenerationBilling).toHaveBeenCalledTimes(3);
    expect(check.commit).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "[generation-billing] Kunde inte debitera completion-markören:",
      expect.any(Error),
    );
  });
});

// F07 step 5 (SM-209): the stream's report of an order that ended without a
// version at cost 0 becomes one row toward the account's cap.
describe("createUnbilledOrderRecorder", () => {
  const order = { counts: true, chatId: "chat_1", projectId: "proj_1", buildRequestId: "build_request:order-1" };
  const check = (overrides: Record<string, unknown> = {}) =>
    ({ user: { id: "user_1" }, isTest: false, campaignBenefit: null, ...overrides }) as never;

  beforeEach(() => {
    recordUnbilledOrder.mockReset().mockResolvedValue(true);
    getLlmUsageContext.mockReturnValue({ claimKey: "claim_1" });
    dbState.configured = true;
  });

  it("records the run under the account, keyed on the request's claim key", async () => {
    const record = createUnbilledOrderRecorder(check(), order);
    await record!("stream_ended_without_version", "counted");
    expect(recordUnbilledOrder).toHaveBeenCalledExactlyOnceWith({
      userId: "user_1", projectId: "proj_1", chatId: "chat_1", runKey: "claim_1",
      reason: "stream_ended_without_version", buildRequestId: "build_request:order-1", kind: "counted",
    });
  });

  // SM-214: the stream names the cap; the recorder passes it on.
  it("records an ending that is not counted toward the cap of its own", async () => {
    await createUnbilledOrderRecorder(check(), order)!("change_not_applied", "uncounted");
    expect(recordUnbilledOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      reason: "change_not_applied", kind: "uncounted",
    }));
  });

  // SM-215: a system autofix the server verified was not the customer's start,
  // so even its counted endings go to the cap of its own, never to the five.
  it.each([
    ["a start the block refuses (closed order)", true],
    ["a start the block never refuses (open order)", false],
  ])("records every ending of a verified system autofix toward the cap of its own: %s", async (_label, counts) => {
    const record = createUnbilledOrderRecorder(check(), { ...order, counts, systemStarted: true });
    await record!("done_empty_output", "counted");
    expect(recordUnbilledOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      reason: "done_empty_output", kind: "uncounted",
    }));
  });

  it("records no verified system autofix of a test account or a campaign benefit", () => {
    expect(createUnbilledOrderRecorder(check({ isTest: true }), { ...order, counts: false, systemStarted: true }))
      .toBeUndefined();
    expect(createUnbilledOrderRecorder(check({ campaignBenefit: { entitlementId: "e1", phase: "initial" } }),
      { ...order, counts: false, systemStarted: true })).toBeUndefined();
  });

  it("keys a run without a claim key on one key per recorder", async () => {
    getLlmUsageContext.mockReturnValue({ claimKey: null } as never);
    const record = createUnbilledOrderRecorder(check(), { ...order, buildRequestId: undefined });
    await record!("a", "counted");
    await record!("b", "uncounted");
    const keys = recordUnbilledOrder.mock.calls.map(([input]) => (input as { runKey: string }).runKey);
    expect(keys[0]).toMatch(/^run:/);
    expect(keys[1]).toBe(keys[0]);
    expect(recordUnbilledOrder.mock.calls[0]![0]).toMatchObject({ buildRequestId: null });
  });

  it.each([
    ["a start the build block never refuses (plan, free repair, open order)", check(), { ...order, counts: false }],
    ["a test account", check({ isTest: true }), order],
    ["a campaign benefit", check({ campaignBenefit: { entitlementId: "e1", phase: "initial" } }), order],
  ])("never counts %s", (_label, credit, input) => {
    expect(createUnbilledOrderRecorder(credit, input)).toBeUndefined();
  });

  it("writes nothing without a database", async () => {
    dbState.configured = false;
    await createUnbilledOrderRecorder(check(), order)!("x", "counted");
    expect(recordUnbilledOrder).not.toHaveBeenCalled();
  });

  it("never throws: a failed write is logged as an error and the cap misses that order", async () => {
    recordUnbilledOrder.mockRejectedValue(new Error("db blink"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(createUnbilledOrderRecorder(check(), order)!("x", "counted")).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledWith(
      "[generation-billing] Could not count the unbilled order (F07 step 5); the cap misses it:",
      expect.any(Error),
    );
    errors.mockRestore();
  });
});
