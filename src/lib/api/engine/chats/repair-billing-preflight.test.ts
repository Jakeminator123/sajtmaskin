import { beforeEach, describe, expect, it, vi } from "vitest";

// SM-199: the repair route's billing preflight, shared with the deploy repair
// («Publicera om med fix»). The repair route's own tests drive it through the
// route; these pin the rules once more without a route, and the deploy
// repair's variant (no version-state check: a published version is finalized).

const getGenerationBillingMarkerPolicy = vi.hoisted(() => vi.fn());
const getQualityGateVersionRepairCap = vi.hoisted(() => vi.fn());
const bookStreamInterruptionRepair = vi.hoisted(() => vi.fn());
const releaseStreamInterruptionRepair = vi.hoisted(() => vi.fn());
const establishGenerationBilling = vi.hoisted(() => vi.fn());
const appendGenerationBillingClaimKey = vi.hoisted(() => vi.fn());
const prepareCredits = vi.hoisted(() => vi.fn());
const paidRepairBuildBlockRefusal = vi.hoisted(() => vi.fn());
const readRestoreGroupVersionIds = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({ dbConfigured: true }));
vi.mock("@/lib/db/services/restore-lineage", () => ({
  readRestoreGroupVersionIds,
  RESTORE_SOURCE_LOG_CATEGORY: "restore:source",
}));
vi.mock("@/lib/db/services/generation-billing", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/db/services/generation-billing")>(),
  getGenerationBillingMarkerPolicy,
  getQualityGateVersionRepairCap,
  bookStreamInterruptionRepair,
  releaseStreamInterruptionRepair,
  establishGenerationBilling,
  appendGenerationBillingClaimKey,
}));
vi.mock("@/lib/credits/server", () => ({ prepareCredits }));
vi.mock("@/lib/credits/quality-gate-build-block", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/credits/quality-gate-build-block")>(),
  paidRepairBuildBlockRefusal,
}));
vi.mock("@/lib/models/repair-tier", () => ({
  resolveRepairTierPlan: () => ({ fixerTier: "fixer-tier", fixerModel: "fixer-model", preflightTier: "preflight-tier" }),
}));

const { prepareRepairBilling } = await import("./repair-billing-preflight");

const ORDINARY_MARKER = {
  freeGenerationEligible: false,
  freeGenerationApplied: false,
  campaignFreeApplied: false,
  campaignEntitlementId: null,
  campaignPhase: null,
};
const WAIVED_MARKER = { ...ORDINARY_MARKER, streamInterruptionWaived: true };
const req = new Request("http://localhost/api/v0/deployments/repair", { method: "POST" });
const deployInput = { chatId: "chat_1", versionId: "ver_1", chat: { model: "pro" }, claimKey: "req_1", acceptPaidRepair: false };

beforeEach(() => {
  vi.clearAllMocks();
  getGenerationBillingMarkerPolicy.mockResolvedValue(ORDINARY_MARKER);
  getQualityGateVersionRepairCap.mockResolvedValue({ capped: false });
  bookStreamInterruptionRepair.mockResolvedValue("free");
  releaseStreamInterruptionRepair.mockResolvedValue(undefined);
  establishGenerationBilling.mockResolvedValue({ streamInterruptionWaived: false });
  appendGenerationBillingClaimKey.mockResolvedValue(undefined);
  prepareCredits.mockResolvedValue({ ok: true, user: { id: "user_1" }, isTest: false });
  paidRepairBuildBlockRefusal.mockResolvedValue(null);
  readRestoreGroupVersionIds.mockImplementation(async ({ versionId }: { versionId: string }) => [versionId]);
});

describe("prepareRepairBilling (SM-199)", () => {
  it("prövar en vanlig reparation mot kreditgrinden med fixerns startkrav och sätter begärans nyckel på markören", async () => {
    const result = await prepareRepairBilling(req, deployInput);

    expect(prepareCredits).toHaveBeenCalledWith(req, "prompt.refine", { modelId: "preflight-tier" }, { allowFreeGeneration: false });
    expect(appendGenerationBillingClaimKey).toHaveBeenCalledWith({ versionId: "ver_1", claimKey: "req_1" });
    // An ordinary repair of the version is the original order's: the block never refuses it (F5 on #2231).
    expect(paidRepairBuildBlockRefusal).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, booking: null, notice: null, paidClaimKey: "req_1" });
  });

  it("svarar med kreditgrindens avslag och skriver ingenting", async () => {
    prepareCredits.mockResolvedValueOnce({ ok: false, response: Response.json({ code: "insufficient_credits" }, { status: 402 }) });
    const result = await prepareRepairBilling(req, deployInput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(402);
    expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
    expect(establishGenerationBilling).not.toHaveBeenCalled();
  });

  it("deployreparationen: en version utan markör nekas inte för sitt versionsläge och får en icke-gratis markör", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(null);
    const result = await prepareRepairBilling(req, deployInput);
    expect(result).toMatchObject({ ok: true, paidClaimKey: "req_1" });
    expect(establishGenerationBilling).toHaveBeenCalledWith({
      chatId: "chat_1", versionId: "ver_1", userId: "user_1", isTest: false, claimKey: "req_1",
      freeGenerationEligible: false, usageStartsAtNow: true,
    });
  });

  it("reparationsrutten: en version utan markör som inte är fälld nekas med 409 innan något skrivs", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(null);
    const result = await prepareRepairBilling(req, { ...deployInput, verificationState: "verifying" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(await result.response.json()).toMatchObject({ code: "generation_not_finalized" });
    expect(prepareCredits).not.toHaveBeenCalled();
  });

  it("en gratis bokning på en avskriven version kör utan kreditgrind och lämnas till anroparen", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(WAIVED_MARKER);
    const result = await prepareRepairBilling(req, deployInput);
    expect(prepareCredits).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, booking: { claimKey: "req_1", paid: false }, notice: null, paidClaimKey: null });
  });

  it("utan kundens ja efter de två gratis nekas reparationen med 409", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(WAIVED_MARKER);
    bookStreamInterruptionRepair.mockResolvedValueOnce("cap_reached");
    const result = await prepareRepairBilling(req, deployInput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(await result.response.json()).toMatchObject({ code: "repair_cap_reached", paidRepairOffer: true });
    expect(prepareCredits).not.toHaveBeenCalled();
  });

  it("en betald bokning nekas av kontots spärr och lämnas tillbaka", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(WAIVED_MARKER);
    bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
    paidRepairBuildBlockRefusal.mockResolvedValueOnce(Response.json({ code: "quality_gate_build_block" }, { status: 403 }));
    const result = await prepareRepairBilling(req, { ...deployInput, acceptPaidRepair: true });
    expect(bookStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver_1", chatId: "chat_1", claimKey: "req_1", acceptPaid: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver_1", claimKey: "req_1", includePaid: true });
  });

  it("en betald bokning som släpps in bär beskedet och begärans nyckel", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(WAIVED_MARKER);
    bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
    const result = await prepareRepairBilling(req, { ...deployInput, acceptPaidRepair: true });
    expect(result).toMatchObject({ ok: true, booking: { claimKey: "req_1", paid: true }, paidClaimKey: "req_1" });
    if (result.ok) expect(result.notice).toEqual(expect.any(String));
    // A paid booking already carries the request key.
    expect(appendGenerationBillingClaimKey).not.toHaveBeenCalled();
  });

  it("versionens tak nekar en reparation som inte är gratis", async () => {
    getQualityGateVersionRepairCap.mockResolvedValueOnce({ capped: true, reopensAt: new Date("2026-12-15T00:00:00Z") });
    const result = await prepareRepairBilling(req, deployInput);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(await result.response.json()).toMatchObject({ code: "quality_gate_version_repair_cap", limitReached: true });
    expect(prepareCredits).not.toHaveBeenCalled();
  });

  // SM-202: en återställning (restore eller rollback) skapar en ny version utan
  // markör. Taket räknas på hela återställningsgruppen, så återställningen
  // nollar det inte, och en markörlös kopia läser det också.
  describe("taket efter en återställning (SM-202)", () => {
    const restoredInput = { ...deployInput, versionId: "ver_restored", verificationState: "failed" };
    const reopensAt = new Date("2026-12-15T00:00:00Z");

    it("en markörlös återställd version nekas när gruppens stopp når taket, före kreditgrind och markör", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValueOnce(null);
      readRestoreGroupVersionIds.mockResolvedValueOnce(["ver_restored", "ver_source", "ver_sibling"]);
      getQualityGateVersionRepairCap.mockResolvedValueOnce({ capped: true, rejections: 3, reopensAt });
      const result = await prepareRepairBilling(req, restoredInput);
      expect(readRestoreGroupVersionIds).toHaveBeenCalledWith({ chatId: "chat_1", versionId: "ver_restored" });
      expect(getQualityGateVersionRepairCap).toHaveBeenCalledExactlyOnceWith({ versionId: "ver_restored", chatId: "chat_1",
        restoreGroupVersionIds: ["ver_restored", "ver_source", "ver_sibling"] });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.response.status).toBe(403);
        expect(await result.response.json()).toMatchObject({ code: "quality_gate_version_repair_cap", limitReached: true });
      }
      expect(prepareCredits).not.toHaveBeenCalled();
      expect(establishGenerationBilling).not.toHaveBeenCalled();
    });

    it("källan med markör räknar också sina återställda kopiors stopp", async () => {
      readRestoreGroupVersionIds.mockResolvedValueOnce(["ver_1", "ver_restored"]);
      getQualityGateVersionRepairCap.mockResolvedValueOnce({ capped: true, rejections: 3, reopensAt });
      const result = await prepareRepairBilling(req, deployInput);
      expect(getQualityGateVersionRepairCap).toHaveBeenCalledExactlyOnceWith({ versionId: "ver_1", chatId: "chat_1",
        restoreGroupVersionIds: ["ver_1", "ver_restored"] });
      expect(result.ok).toBe(false);
      expect(prepareCredits).not.toHaveBeenCalled();
    });

    it("en markörlös version utan grupp läser inget tak, som förut", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValueOnce(null);
      const result = await prepareRepairBilling(req, restoredInput);
      expect(getQualityGateVersionRepairCap).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, paidClaimKey: "req_1" });
    });

    it("en version med markör utan grupp läser taket på sin egen markör, som förut", async () => {
      await prepareRepairBilling(req, deployInput);
      expect(getQualityGateVersionRepairCap).toHaveBeenCalledExactlyOnceWith({ versionId: "ver_1", chatId: "chat_1" });
    });

    it("gruppen som inte går att läsa ger 503 och inget arbete", async () => {
      getGenerationBillingMarkerPolicy.mockResolvedValueOnce(null);
      readRestoreGroupVersionIds.mockRejectedValueOnce(new Error("db blink"));
      const result = await prepareRepairBilling(req, restoredInput);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(await result.response.json()).toMatchObject({ code: "billing_preflight_unavailable" });
      expect(prepareCredits).not.toHaveBeenCalled();
    });
  });

  it("svarar 503 och lämnar tillbaka bokningen när kontrollen inte kan slutföras", async () => {
    getGenerationBillingMarkerPolicy.mockResolvedValueOnce(WAIVED_MARKER);
    bookStreamInterruptionRepair.mockResolvedValueOnce("paid");
    prepareCredits.mockRejectedValueOnce(new Error("db down"));
    const result = await prepareRepairBilling(req, { ...deployInput, acceptPaidRepair: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(await result.response.json()).toMatchObject({ code: "billing_preflight_unavailable" });
    expect(releaseStreamInterruptionRepair).toHaveBeenCalledWith({ versionId: "ver_1", claimKey: "req_1", includePaid: true });
  });
});
