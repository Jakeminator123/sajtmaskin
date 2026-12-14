import { beforeEach, describe, expect, it, vi } from "vitest";

const getCurrentUser = vi.hoisted(() => vi.fn());
const createTransaction = vi.hoisted(() => vi.fn());
const getTransactionByIdempotency = vi.hoisted(() => vi.fn());
const isTestUser = vi.hoisted(() => vi.fn(() => false));
const resolvePricingSettings = vi.hoisted(() =>
  vi.fn(async () => ({ creditActionPrices: {} as Record<string, unknown> })),
);
const getKostnadsfriCampaignPolicy = vi.hoisted(() => vi.fn());
const isKostnadsfriCampaignProject = vi.hoisted(() => vi.fn());

vi.mock("@/lib/auth/auth", () => ({ getCurrentUser }));
vi.mock("@/lib/db/services/transactions", () => ({
  createTransaction,
  getTransactionByIdempotency,
}));
vi.mock("@/lib/db/services/users", () => ({ isTestUser }));
vi.mock("@/lib/db/services/pricing-settings", () => ({ resolvePricingSettings }));
vi.mock("@/lib/db/services/kostnadsfri-campaign", () => ({
  getKostnadsfriCampaignPolicy,
}));
vi.mock("@/lib/db/services/kostnadsfri-campaign-project", () => ({
  isKostnadsfriCampaignProject,
}));

const { prepareCredits, remainingCreditsAfterCharge } = await import("./server");
const { FREE_GENERATION_ACCOUNT_PROMISE } = await import("./pricing");

function account(overrides: Record<string, unknown> = {}) {
  return {
    id: "user_1",
    email: "user@example.com",
    diamonds: 0,
    free_generation_available: true,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  isTestUser.mockReturnValue(false);
  getTransactionByIdempotency.mockResolvedValue(null);
  resolvePricingSettings.mockResolvedValue({ creditActionPrices: {} });
  getKostnadsfriCampaignPolicy.mockResolvedValue(null);
  isKostnadsfriCampaignProject.mockResolvedValue(false);
});

describe("prepareCredits kostnadsfri campaign", () => {
  it("admits an existing account through the project-bound campaign slot", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    getKostnadsfriCampaignPolicy.mockResolvedValue({
      entitlementId: "campaign_1",
      benefit: { entitlementId: "campaign_1", phase: "initial" },
    });

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      {},
      {
        sessionId: "sess_1",
        allowFreeGeneration: true,
        campaignProjectId: "project_1",
        campaignPhase: "initial",
      },
    );

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.campaignBenefit).toEqual({
      entitlementId: "campaign_1",
      phase: "initial",
    });
    await prepared.commit();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["initial", "failed initial retry"],
    ["followup", "follow-up after the initial version"],
  ] as const)("admits the %s slot selected for a %s", async (phase, _scenario) => {
    getCurrentUser.mockResolvedValue(
      account({ diamonds: 0, free_generation_available: false }),
    );
    getKostnadsfriCampaignPolicy.mockResolvedValue({
      entitlementId: "campaign_1",
      benefit: { entitlementId: "campaign_1", phase },
    });

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      {},
      {
        sessionId: "sess_1",
        allowFreeGeneration: true,
        campaignProjectId: "project_1",
        campaignPhase: "continuation",
        campaignChatId: "chat_1",
      },
    );

    expect(getKostnadsfriCampaignPolicy).toHaveBeenCalledWith({
      projectId: "project_1",
      userId: "user_1",
      sessionId: "sess_1",
      phase: "continuation",
      chatId: "chat_1",
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.campaignBenefit).toEqual({ entitlementId: "campaign_1", phase });
  });

  it("blocks general first-free fallback after the project's campaign slot is exhausted", async () => {
    const user = account({ diamonds: 0, free_generation_available: true });
    getCurrentUser.mockResolvedValue(user);
    getKostnadsfriCampaignPolicy.mockResolvedValue({
      entitlementId: "campaign_1",
      benefit: null,
    });

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      {},
      {
        sessionId: "sess_1",
        allowFreeGeneration: true,
        campaignProjectId: "project_1",
        campaignPhase: "followup",
        campaignChatId: "chat_1",
      },
    );

    expect(prepared.ok).toBe(false);
    if (!prepared.ok) {
      expect(prepared.response.status).toBe(402);
      // H25: byggaren öppnar köpvägen på ett kreditavslag, men inte i ett
      // kampanjprojekt. Svaret säger därför att avslaget gäller ett sådant.
      await expect(prepared.response.json()).resolves.toMatchObject({
        insufficientCredits: true,
        campaignProject: true,
      });
    }
    expect(user.free_generation_available).toBe(true);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("does not mark an ordinary project's credit refusal as a campaign project", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    getKostnadsfriCampaignPolicy.mockResolvedValue(null);

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      {},
      {
        sessionId: "sess_1",
        allowFreeGeneration: true,
        campaignProjectId: "project_1",
        campaignPhase: "continuation",
        campaignChatId: "chat_1",
      },
    );

    expect(prepared.ok).toBe(false);
    if (!prepared.ok) {
      expect(prepared.response.status).toBe(402);
      const body = await prepared.response.json();
      expect(body).toMatchObject({ insufficientCredits: true });
      expect(body).not.toHaveProperty("campaignProject");
    }
    expect(isKostnadsfriCampaignProject).not.toHaveBeenCalled();
  });

  // Ägarbeslut 2026-12-07: kampanjens gratisbyggen gäller bara Låg, Mellan och
  // Hög. Grinden skickar körningens nivå, och policyn ger ingen gratisplats på
  // Extra hög; bygget prissätts som andra betalda byggen.
  const extraHighInCampaign = {
    sessionId: "sess_1",
    allowFreeGeneration: true,
    campaignProjectId: "project_1",
    campaignPhase: "continuation" as const,
    campaignChatId: "chat_1",
  };

  it("asks the campaign policy with the run's tier and lets an account with credits pay for Extra hög", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 10_000, free_generation_available: true }));
    getKostnadsfriCampaignPolicy.mockResolvedValue({ entitlementId: "campaign_1", benefit: null });

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "ultra" },
      extraHighInCampaign,
    );

    expect(getKostnadsfriCampaignPolicy).toHaveBeenCalledWith(expect.objectContaining({ modelTier: "ultra" }));
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.campaignBenefit).toBeNull();
    expect(prepared.usingFreeGeneration).toBe(false);
    expect(prepared.freeGenerationTierAllowed).toBe(false);
    expect(prepared.campaignProject).toBe(true);
  });

  it("refuses Extra hög on an unsaved campaign account with the campaign project's credit refusal", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    getKostnadsfriCampaignPolicy.mockResolvedValue({ entitlementId: "campaign_1", benefit: null });

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "ultra" },
      extraHighInCampaign,
    );

    expect(prepared.ok).toBe(false);
    if (prepared.ok) return;
    expect(prepared.response.status).toBe(402);
    await expect(prepared.response.json()).resolves.toMatchObject({
      insufficientCredits: true,
      campaignProject: true,
      error: expect.stringContaining("Du har 0 credits."),
    });
  });

  // Planläget räknas inte mot kampanjen (inget `campaignProjectId` i
  // prövningen), men kunden i ett kampanjprojekt ska se avslaget som före H25.
  const planModeInCampaignProject = {
    sessionId: "sess_1",
    allowFreeGeneration: false,
    fixedPriceOnly: true,
    campaignProjectId: null,
    campaignPhase: "continuation" as const,
    campaignChatId: "chat_1",
    campaignRefusalProjectId: "project_1",
  };

  it("marks a plan-mode credit refusal in a campaign project without evaluating the campaign", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    isKostnadsfriCampaignProject.mockResolvedValue(true);

    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "ultra" },
      planModeInCampaignProject,
    );

    expect(prepared.ok).toBe(false);
    if (!prepared.ok) {
      expect(prepared.response.status).toBe(402);
      await expect(prepared.response.json()).resolves.toMatchObject({
        insufficientCredits: true,
        campaignProject: true,
      });
    }
    expect(isKostnadsfriCampaignProject).toHaveBeenCalledWith("project_1", "user_1");
    expect(getKostnadsfriCampaignPolicy).not.toHaveBeenCalled();
  });

  it("leaves a plan-mode credit refusal unmarked in an ordinary project, or when the lookup fails", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    isKostnadsfriCampaignProject
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error("db down"));

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const prepared = await prepareCredits(
        new Request("https://example.test"),
        "prompt.refine",
        { modelId: "ultra" },
        planModeInCampaignProject,
      );
      expect(prepared.ok).toBe(false);
      if (!prepared.ok) {
        expect(prepared.response.status).toBe(402);
        const body = await prepared.response.json();
        expect(body).toMatchObject({ insufficientCredits: true });
        expect(body).not.toHaveProperty("campaignProject");
      }
    }
    expect(isKostnadsfriCampaignProject).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });

  it.each([
    ["prompt.create", "premium", 10],
    ["prompt.refine", "ultra", 25],
  ] as const)(
    "still gates and charges a plan-mode %s in a campaign project on the fixed price alone",
    async (action, modelId, fixedPrice) => {
      isKostnadsfriCampaignProject.mockResolvedValue(true);
      const plainPlanMode = { sessionId: "sess_1", allowFreeGeneration: false, fixedPriceOnly: true };

      // Med saldo: inget kampanjsteg, ingen gratisversion, det fasta priset dras.
      getCurrentUser.mockResolvedValue(account({ diamonds: 40, free_generation_available: true }));
      const plan = await prepareCredits(
        new Request("https://example.test"),
        action,
        { modelId },
        planModeInCampaignProject,
      );
      expect(plan).toMatchObject({
        ok: true,
        cost: fixedPrice,
        usingFreeGeneration: false,
        campaignBenefit: null,
        campaignProject: false,
      });
      if (!plan.ok) return;
      await plan.commit({ rejectIfNegative: true });
      expect(createTransaction).toHaveBeenCalledOnce();
      expect(createTransaction.mock.calls[0]?.[0]).toBe("user_1");
      expect(createTransaction.mock.calls[0]?.[2]).toBe(-fixedPrice);
      // Uppslagningen görs bara för ett avslag, aldrig för en godkänd körning.
      expect(isKostnadsfriCampaignProject).not.toHaveBeenCalled();

      // Utan saldo: samma krav och samma besked som i ett vanligt projekt.
      getCurrentUser.mockResolvedValue(
        account({ diamonds: fixedPrice - 1, free_generation_available: true }),
      );
      const short = await prepareCredits(
        new Request("https://example.test"),
        action,
        { modelId },
        planModeInCampaignProject,
      );
      const ordinary = await prepareCredits(
        new Request("https://example.test"),
        action,
        { modelId },
        plainPlanMode,
      );
      expect(short.ok).toBe(false);
      expect(ordinary.ok).toBe(false);
      if (!short.ok && !ordinary.ok) {
        const shortBody = await short.response.json();
        const ordinaryBody = await ordinary.response.json();
        expect(shortBody).toMatchObject({ required: fixedPrice, current: fixedPrice - 1 });
        expect({ ...shortBody, campaignProject: undefined }).toEqual({
          ...ordinaryBody,
          campaignProject: undefined,
        });
        expect(short.response.status).toBe(ordinary.response.status);
      }
      expect(getKostnadsfriCampaignPolicy).not.toHaveBeenCalled();
    },
  );

  it("treats a reserved last slot as verifying instead of exhausted or paid", async () => {
    getCurrentUser.mockResolvedValue(account());
    getKostnadsfriCampaignPolicy.mockResolvedValue({ entitlementId: "campaign_1", benefit: null, quickRemaining: 1, quickVerifying: 1 });
    const options = { allowFreeGeneration: true, campaignProjectId: "project_1", campaignPhase: "continuation" as const, campaignChatId: "chat_1" };
    const result = await prepareCredits(new Request("https://example.test"), "prompt.refine", {}, options);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(409);
      expect(await result.response.json()).toMatchObject({ insufficientCredits: false, error: expect.stringContaining("verifieras") });
    }

    getKostnadsfriCampaignPolicy.mockResolvedValue({ entitlementId: "campaign_1", benefit: { entitlementId: "campaign_1", phase: "quick_followup_3" }, quickRemaining: 1, quickVerifying: 0 });
    const afterFailure = await prepareCredits(new Request("https://example.test"), "prompt.refine", {}, options);
    expect(afterFailure).toMatchObject({ ok: true, campaignBenefit: { phase: "quick_followup_3" } });
    if (afterFailure.ok) await afterFailure.commit();
    expect(createTransaction).not.toHaveBeenCalled();
  });
});

describe("prepareCredits campaign accounts", () => {
  it("blocks hosting until the campaign account is saved, even with credits", async () => {
    for (const provider of ["kostnadsfri", "kostnadsfri_claimed"]) {
      getCurrentUser.mockResolvedValue(account({ diamonds: 500, provider }));
      for (const action of ["deploy.production", "deploy.preview"] as const) {
        const prepared = await prepareCredits(new Request("https://example.test"), action);
        expect(prepared.ok).toBe(false);
        if (!prepared.ok) {
          expect(prepared.response.status).toBe(403);
          await expect(prepared.response.json()).resolves.toMatchObject({
            code: "campaign_account_unclaimed",
          });
        }
      }
    }
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("does not block a normal account from deploying", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 500, provider: "email" }));
    const prepared = await prepareCredits(new Request("https://example.test"), "deploy.production");
    expect(prepared.ok).toBe(true);
  });
});

describe("prepareCredits account-bound free generation", () => {
  it("requires an account for generation", async () => {
    getCurrentUser.mockResolvedValue(null);
    const prepared = await prepareCredits(new Request("https://example.test"), "prompt.create");
    expect(prepared.ok).toBe(false);
    if (!prepared.ok) expect(prepared.response.status).toBe(401);
  });

  it("allows the entitlement only on a version-settled generation path", async () => {
    getCurrentUser.mockResolvedValue(account());
    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      {},
      { allowFreeGeneration: true },
    );

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.usingFreeGeneration).toBe(true);
    await prepared.commit();
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it("does not turn template imports into unlimited free generations", async () => {
    getCurrentUser.mockResolvedValue(account());
    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.template",
      {},
      { allowFreeGeneration: true },
    );
    expect(prepared.ok).toBe(false);
    if (!prepared.ok) expect(prepared.response.status).toBe(402);
  });

  it("does not use the entitlement when the caller did not opt into settlement", async () => {
    getCurrentUser.mockResolvedValue(account());
    const prepared = await prepareCredits(new Request("https://example.test"), "prompt.create");
    expect(prepared.ok).toBe(false);
    if (!prepared.ok) expect(prepared.response.status).toBe(402);
  });

  // H25: flaggan står kvar efter gratisbygget, så ändringen direkt efter går
  // igenom på nollsaldo på Hög men aldrig på Extra hög.
  it("lets a change right after the free build through on a zero balance", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0 }));
    const change = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "premium" },
      { allowFreeGeneration: true },
    );
    expect(change).toMatchObject({ ok: true, usingFreeGeneration: true });

    const ultra = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "ultra" },
      { allowFreeGeneration: true },
    );
    expect(ultra.ok).toBe(false);
    if (!ultra.ok) expect(ultra.response.status).toBe(402);
  });

  // H25: flaggan står nu kvar efter gratisbygget. Samma anrop som
  // anropsställena gör får ändå aldrig gå gratis.
  it.each([
    [
      "planläge",
      "prompt.refine",
      { modelId: "premium" },
      {
        allowFreeGeneration: false,
        fixedPriceOnly: true,
        campaignProjectId: null,
        campaignPhase: "continuation",
        campaignChatId: "chat_1",
      },
    ],
    ["manuell reparation", "prompt.refine", { modelId: "premium" }, { allowFreeGeneration: false }],
    ["mallimport", "prompt.template", { quality: "premium" }, { sessionId: "sess_1", idempotencyKey: "op_1" }],
    ["ZIP- eller GitHub-import", "prompt.create", { modelId: "pro" }, { sessionId: "sess_1", fixedPriceOnly: true }],
    [
      "kampanjprojekt",
      "prompt.refine",
      { modelId: "premium" },
      {
        allowFreeGeneration: true,
        campaignProjectId: "project_1",
        campaignPhase: "continuation",
        campaignChatId: "chat_1",
      },
    ],
    ["Extra hög", "prompt.create", { modelId: "ultra" }, { allowFreeGeneration: true }],
  ] as const)(
    "keeps %s paid while the account still has free versions left",
    async (_path, action, context, options) => {
      getKostnadsfriCampaignPolicy.mockResolvedValue(
        "campaignProjectId" in options && options.campaignProjectId
          ? { entitlementId: "campaign_1", benefit: null }
          : null,
      );
      getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: true }));
      const broke = await prepareCredits(new Request("https://example.test"), action, context, options);
      expect(broke.ok).toBe(false);
      if (!broke.ok) expect(broke.response.status).toBe(402);

      getCurrentUser.mockResolvedValue(account({ diamonds: 500, free_generation_available: true }));
      const paying = await prepareCredits(new Request("https://example.test"), action, context, options);
      expect(paying).toMatchObject({ ok: true, usingFreeGeneration: false });
    },
  );

  it.each(["prompt.create", "prompt.refine"] as const)(
    "tells a guest about the three free versions on %s",
    async (action) => {
      getCurrentUser.mockResolvedValue(null);
      const prepared = await prepareCredits(new Request("https://example.test"), action);
      expect(prepared.ok).toBe(false);
      if (!prepared.ok) {
        expect(prepared.response.status).toBe(401);
        await expect(prepared.response.json()).resolves.toMatchObject({
          error: expect.stringContaining(FREE_GENERATION_ACCOUNT_PROMISE),
        });
      }
    },
  );
});

describe("H03: startkrav, negativt saldo och gratisnivåer", () => {
  it("gates a build on the start requirement while the fixed charge stays the action price", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 124, free_generation_available: false }));
    const short = await prepareCredits(new Request("https://example.test"), "prompt.create", {
      modelId: "premium",
    });
    expect(short.ok).toBe(false);
    if (!short.ok) {
      expect(short.response.status).toBe(402);
      await expect(short.response.json()).resolves.toMatchObject({
        insufficientCredits: true,
        required: 125,
        current: 124,
        error: expect.stringContaining("minst 125 credits"),
      });
    }

    getCurrentUser.mockResolvedValue(account({ diamonds: 125, free_generation_available: false }));
    const enough = await prepareCredits(new Request("https://example.test"), "prompt.create", {
      modelId: "premium",
    });
    expect(enough.ok).toBe(true);
    if (!enough.ok) return;
    expect(enough.cost).toBe(10);
    await enough.commit();
    expect(createTransaction).toHaveBeenCalledWith(
      "user_1",
      "prompt_create",
      -10,
      expect.any(String),
      undefined,
      undefined,
      { idempotencyKey: undefined },
    );
  });

  it("H20: charges under a key given at commit, without that key ever passing the gate", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 70, free_generation_available: false }));
    const check = await prepareCredits(new Request("https://example.test"), "prompt.refine", { modelId: "premium" });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    // The build order is accepted after the gate, so the gate never looked the key up.
    expect(getTransactionByIdempotency).not.toHaveBeenCalled();
    expect(check.usingExistingEntitlement).toBe(false);
    await check.commit({ rejectIfNegative: true, idempotencyKey: "build_request:order-1" });
    expect(createTransaction).toHaveBeenCalledWith(
      "user_1",
      "prompt_refine",
      -check.cost,
      expect.any(String),
      undefined,
      undefined,
      { rejectIfNegative: true, idempotencyKey: "build_request:order-1" },
    );
  });

  it("H20 meets H25: a run on one of the free versions charges nothing, also under the order's key", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: true }));
    const check = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      { modelId: "premium" },
      { allowFreeGeneration: true },
    );
    expect(check).toMatchObject({ ok: true, usingFreeGeneration: true });
    if (!check.ok) return;
    // A free run that ends without a version (a question, an empty answer)
    // reaches the fixed charge with the order's key. It must stay free.
    await check.commit({ rejectIfNegative: true, idempotencyKey: "build_request:order-1" });
    expect(createTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ["prompt.create", "premium", 10],
    ["prompt.refine", "super", 30],
  ] as const)(
    "gates a plan-mode %s on %s on the fixed price it draws, not the build start requirement",
    async (action, modelId, fixedPrice) => {
      getCurrentUser.mockResolvedValue(account({ diamonds: 40, free_generation_available: false }));
      const plan = await prepareCredits(
        new Request("https://example.test"),
        action,
        { modelId },
        { allowFreeGeneration: false, fixedPriceOnly: true },
      );
      expect(plan).toMatchObject({ ok: true, cost: fixedPrice });

      getCurrentUser.mockResolvedValue(
        account({ diamonds: fixedPrice - 1, free_generation_available: false }),
      );
      const short = await prepareCredits(
        new Request("https://example.test"),
        action,
        { modelId },
        { allowFreeGeneration: false, fixedPriceOnly: true },
      );
      expect(short.ok).toBe(false);
      if (!short.ok) {
        await expect(short.response.json()).resolves.toMatchObject({ required: fixedPrice });
      }

      // En vanlig byggkörning med samma saldo kräver fortfarande startkravet.
      getCurrentUser.mockResolvedValue(account({ diamonds: 40, free_generation_available: false }));
      const build = await prepareCredits(new Request("https://example.test"), action, { modelId });
      expect(build.ok).toBe(false);
    },
  );

  it("still blocks a plan-mode run while the balance is negative", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: -4, free_generation_available: false }));
    const plan = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      { modelId: "pro" },
      { fixedPriceOnly: true },
    );
    expect(plan.ok).toBe(false);
  });

  it("blocks every new build while the balance is negative, even the free or campaign one", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: -4, free_generation_available: true }));
    const free = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      {},
      { allowFreeGeneration: true },
    );
    expect(free.ok).toBe(false);
    if (!free.ok) {
      expect(free.response.status).toBe(402);
      await expect(free.response.json()).resolves.toMatchObject({
        insufficientCredits: true,
        current: -4,
        error: expect.stringContaining("Fyll på"),
      });
    }

    getKostnadsfriCampaignPolicy.mockResolvedValue({
      entitlementId: "campaign_1",
      benefit: { entitlementId: "campaign_1", phase: "followup" },
    });
    const campaign = await prepareCredits(
      new Request("https://example.test"),
      "prompt.refine",
      {},
      { allowFreeGeneration: true, campaignProjectId: "project_1", campaignPhase: "continuation" },
    );
    expect(campaign.ok).toBe(false);
    expect(createTransaction).not.toHaveBeenCalled();
  });

  // Ägarbeslut 2026-12-12 («ja 2»): one of the two booked free repairs of a
  // version waived after our fault needs no balance, as on the manual repair
  // route. Nothing else gets past the requirement.
  it.each([0, -4])("lets a booked free repair through on a balance of %d, and nothing else", async (diamonds) => {
    getCurrentUser.mockResolvedValue(account({ diamonds, free_generation_available: false }));
    const request = new Request("https://example.test");

    const free = await prepareCredits(request, "prompt.refine", { modelId: "premium" }, {
      allowFreeGeneration: true,
      startRequirementWaived: true,
    });
    expect(free).toMatchObject({ ok: true, usingFreeGeneration: false });

    const ordinary = await prepareCredits(request, "prompt.refine", { modelId: "premium" }, { allowFreeGeneration: true });
    expect(ordinary.ok).toBe(false);
    if (!ordinary.ok) {
      expect(ordinary.response.status).toBe(402);
      await expect(ordinary.response.json()).resolves.toMatchObject({ insufficientCredits: true, current: diamonds });
    }
  });

  // Granskarbeslut 2026-12-12 på Jakobs uttryckliga delegation, antaget av
  // Jakob samma dag: a booked free repair always costs 0, also when it ends
  // without a version. The old fixed `prompt.refine` rule (H20) does not
  // override that promise; a paid repair and every other run keep it.
  it("never charges a booked free repair the fixed price, while the same run without the booking pays it", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 500, free_generation_available: false }));
    const request = new Request("https://example.test");
    const free = await prepareCredits(request, "prompt.refine", { modelId: "premium" }, {
      startRequirementWaived: true,
    });
    expect(free.ok).toBe(true);
    if (!free.ok) return;
    expect(free.cost).toBeGreaterThan(0);
    await free.commit({ rejectIfNegative: true, idempotencyKey: "order-1" });
    await free.refund();
    expect(createTransaction).not.toHaveBeenCalled();

    const paid = await prepareCredits(request, "prompt.refine", { modelId: "premium" });
    expect(paid.ok).toBe(true);
    if (!paid.ok) return;
    await paid.commit({ rejectIfNegative: true });
    expect(createTransaction).toHaveBeenCalledExactlyOnceWith(
      "user_1",
      "prompt_refine",
      -paid.cost,
      expect.any(String),
      undefined,
      undefined,
      { rejectIfNegative: true, idempotencyKey: undefined },
    );
  });

  it("still lets a test account and an already-paid retry through on a negative balance", async () => {
    isTestUser.mockReturnValue(true);
    getCurrentUser.mockResolvedValue(account({ diamonds: -4 }));
    expect((await prepareCredits(new Request("https://example.test"), "prompt.create")).ok).toBe(
      true,
    );

    isTestUser.mockReturnValue(false);
    getTransactionByIdempotency.mockResolvedValue({ id: "tx_1" });
    const retry = await prepareCredits(
      new Request("https://example.test"),
      "wizard.enrich",
      {},
      { idempotencyKey: "11111111-1111-4111-8111-111111111111" },
    );
    expect(retry.ok).toBe(true);
  });

  // H19: Låg, Mellan och Hög får den kostnadsfria första genereringen (gratisrätten för Hög står kvar).
  it.each(["pro", "max", "premium"])("keeps the free first generation on %s", async (modelId) => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0 }));
    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      { modelId },
      { allowFreeGeneration: true },
    );
    expect(prepared).toMatchObject({ ok: true, usingFreeGeneration: true, freeGenerationTierAllowed: true });
  });

  it.each(["ultra"])("does not spend the free first generation on %s", async (modelId) => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0 }));
    const blocked = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      { modelId },
      { allowFreeGeneration: true },
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      await expect(blocked.response.json()).resolves.toMatchObject({
        error: expect.stringContaining("gäller nivåerna Låg, Mellan och Hög"),
      });
    }

    getCurrentUser.mockResolvedValue(account({ diamonds: 500 }));
    const paid = await prepareCredits(
      new Request("https://example.test"),
      "prompt.create",
      { modelId },
      { allowFreeGeneration: true },
    );
    expect(paid).toMatchObject({ ok: true, usingFreeGeneration: false, freeGenerationTierAllowed: false });
  });
});

describe("prepareCredits durable entitlement helper (B1 ledger)", () => {
  it("passes the durable key to the atomic debit", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 22, free_generation_available: false }));
    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "wizard.enrich",
      {},
      { idempotencyKey: "11111111-1111-4111-8111-111111111111" },
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    await prepared.commit();
    expect(createTransaction).toHaveBeenCalledWith(
      "user_1",
      "wizard_enrich",
      -11,
      "Wizard-analys",
      undefined,
      undefined,
      { idempotencyKey: "11111111-1111-4111-8111-111111111111" },
    );
  });

  it("allows a retry with no remaining balance when the key is already entitled", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 0, free_generation_available: false }));
    getTransactionByIdempotency.mockResolvedValue({
      id: "tx_1",
      user_id: "user_1",
      type: "wizard_enrich",
      idempotency_key: "11111111-1111-4111-8111-111111111111",
    });
    const prepared = await prepareCredits(
      new Request("https://example.test"),
      "wizard.enrich",
      {},
      { idempotencyKey: "11111111-1111-4111-8111-111111111111" },
    );
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    expect(prepared.usingExistingEntitlement).toBe(true);
    await prepared.commit();
    expect(createTransaction).not.toHaveBeenCalled();
  });
});

describe("prepareCredits reads the operator-set price", () => {
  it("charges the price from pricing_settings, not the constant", async () => {
    resolvePricingSettings.mockResolvedValue({ creditActionPrices: { wizard: 19 } });
    getCurrentUser.mockResolvedValue(account({ diamonds: 22, free_generation_available: false }));

    const prepared = await prepareCredits(new Request("https://example.test"), "wizard.enrich");

    expect(prepared.cost).toBe(19);
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    // Anroparen får samma prislista, så importens förval inte läser den igen (H19).
    expect(prepared.creditActionPrices).toEqual({ wizard: 19 });
    expect(resolvePricingSettings).toHaveBeenCalledTimes(1);
    await prepared.commit();
    expect(createTransaction).toHaveBeenCalledWith(
      "user_1",
      "wizard_enrich",
      -19,
      "Wizard-analys",
      undefined,
      undefined,
      { idempotencyKey: undefined },
    );
  });

  it("keeps the gate working when the price row cannot be read", async () => {
    // resolvePricingSettings degrades to defaults rather than throwing; the
    // gate must still produce today's price instead of failing the request.
    resolvePricingSettings.mockResolvedValue({ creditActionPrices: {} });
    getCurrentUser.mockResolvedValue(account({ diamonds: 22, free_generation_available: false }));

    const prepared = await prepareCredits(new Request("https://example.test"), "wizard.enrich");

    expect(prepared.cost).toBe(11);
  });
});

describe("remainingCreditsAfterCharge", () => {
  it("follows the server charge, not a stale client price", () => {
    const clientGuess = 30 - 15;
    const remaining = remainingCreditsAfterCharge({
      diamonds: 30,
      cost: 25,
      charged: true,
    });
    expect(remaining).toBe(5);
    expect(remaining).not.toBe(clientGuess);
  });

  it("leaves the balance unchanged when the charge was skipped", () => {
    expect(remainingCreditsAfterCharge({ diamonds: 30, cost: 25, charged: false })).toBe(30);
  });
});

// F-11 (bugglistan 2026-12-14), G10: återbetalningen hade ingen nyckel, så ett
// nytt försök efter ett fel kunde ge en andra återbetalning.
describe("prepareCredits refund idempotency (F-11)", () => {
  it("refunds under the same key as the charge it returns, so a retry never refunds twice", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 500, free_generation_available: false }));
    const check = await prepareCredits(new Request("https://example.test"), "deploy.production", {
      target: "production",
    });
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    expect(check.cost).toBeGreaterThan(0);
    await check.commit({ rejectIfNegative: true, idempotencyKey: "deploy:dep_1" });
    await check.refund();
    await check.refund();

    const [charge, ...refunds] = createTransaction.mock.calls;
    expect(charge?.[6]).toEqual({ rejectIfNegative: true, idempotencyKey: "deploy:dep_1" });
    expect(refunds).toHaveLength(2);
    for (const refund of refunds) {
      expect(refund[1]).toBe(`${charge?.[1]}_refund`);
      expect(refund[2]).toBe(check.cost);
      expect(refund[6]).toEqual({ idempotencyKey: "deploy:dep_1" });
    }
  });

  it("refunds without a key when the charge had none (unchanged for keyless callers)", async () => {
    getCurrentUser.mockResolvedValue(account({ diamonds: 500, free_generation_available: false }));
    const check = await prepareCredits(new Request("https://example.test"), "deploy.production", {
      target: "production",
    });
    if (!check.ok) throw new Error("expected an allowed deploy");
    await check.commit({ rejectIfNegative: true });
    await check.refund();
    expect(createTransaction.mock.calls[1]?.[6]).toEqual({ idempotencyKey: null });
  });
});
