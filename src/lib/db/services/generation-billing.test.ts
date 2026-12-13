import { describe, expect, it, vi } from "vitest";
import { CREDIT_PACKAGE_VAT_PERCENT } from "@/lib/billing/credit-packages";
import priceTable from "@/../config/ai_models/pricing.json";
import { calculateModelCost, MODEL_PRICE_VERSION } from "@/lib/billing/model-cost";
import { FREE_GENERATION_VERSIONS } from "@/lib/credits/pricing";

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: true }));

const {
  ADMIN_REVENUE_GROSS_PERCENT,
  billedOreTowardAdminRevenue,
  buildGenerationQuote,
  isGenerationBillingMarkerFreeForRepair,
  isRepairBookedOnWaivedVersion,
  mapGenerationBillingUserSummary,
  PRICE_TABLE_CONTENT_VERSION,
  priceTableContentVersion,
  QUALITY_GATE_BUILD_BLOCK_CODE,
  QUALITY_GATE_BUILD_BLOCK_REJECTIONS,
  QUALITY_GATE_BUILD_BLOCK_WINDOW_MS,
  QUALITY_GATE_REJECTED_UNBILLED_STATUS,
  QUALITY_GATE_VERSION_REPAIR_CAP,
  QUALITY_GATE_VERSION_REPAIR_CAP_CODE,
  qualityGateBuildBlockMessage,
  qualityGateVersionRepairCapMessage,
  readQualityGateStop,
  readStreamInterruptionRepairs,
  readStreamInterruptionWaived,
  readWrittenOffCredits,
  resolveGenerationChargeDecision,
  resolveSettlementBalanceChange,
  resolveVersionGateState,
  STREAM_INTERRUPTED_UNBILLED_STATUS,
  STREAM_INTERRUPTION_FREE_REPAIRS,
  STREAM_INTERRUPTION_REPAIR_CAP_SV,
  STREAM_INTERRUPTION_REPAIR_OFFER_SV,
  summarizeGenerationBillingRows,
  updateGenerationBillingSettings,
  VERIFICATION_FAILED_UNBILLED_STATUS,
} = await import("./generation-billing");

describe("H03: avräkning över saldot (ägarbeslut E3)", () => {
  it("charges in full when the balance covers the usage", () => {
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 21, chargedCredits: 0, writtenOffCredits: 0, balance: 30 }),
    ).toEqual({ creditsToAdd: 21, creditsToRefund: 0, writtenOffCredits: 0, writtenOffThisRun: 0 });
  });

  it("draws the balance down to at most -10 and writes off the rest", () => {
    // Saldo 12, bygget kostar 30: 22 dras (saldo -10) och 8 skrivs av.
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 30, chargedCredits: 0, writtenOffCredits: 0, balance: 12 }),
    ).toEqual({ creditsToAdd: 22, creditsToRefund: 0, writtenOffCredits: 8, writtenOffThisRun: 8 });
  });

  it("writes off everything when the balance is already at the overdraft limit", () => {
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 5, chargedCredits: 0, writtenOffCredits: 0, balance: -10 }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 0, writtenOffCredits: 5, writtenOffThisRun: 5 });
  });

  it("never collects a written-off amount on a later re-settlement, even after a top-up", () => {
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 30, chargedCredits: 22, writtenOffCredits: 8, balance: 500 }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 0, writtenOffCredits: 8, writtenOffThisRun: 0 });
    // Sen usage höjer kostnaden: bara den nya delen debiteras.
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 33, chargedCredits: 22, writtenOffCredits: 8, balance: 500 }),
    ).toEqual({ creditsToAdd: 3, creditsToRefund: 0, writtenOffCredits: 8, writtenOffThisRun: 0 });
  });

  it("releases the write-off before refunding when the version later becomes cheaper or free", () => {
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 25, chargedCredits: 22, writtenOffCredits: 8, balance: -10 }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 0, writtenOffCredits: 3, writtenOffThisRun: 0 });
    expect(
      resolveSettlementBalanceChange({ desiredCredits: 0, chargedCredits: 22, writtenOffCredits: 8, balance: -10 }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 22, writtenOffCredits: 0, writtenOffThisRun: 0 });
  });

  it("counts written-off credits as already settled so incomplete usage neither re-charges nor frees the version", () => {
    const decision = resolveGenerationChargeDecision({
      hasOwner: true,
      ownerIsTest: false,
      hasCompletePrice: false,
      hasEstimatedPrice: false,
      llmCalls: 2,
      hasIncompleteUsage: true,
      calculatedCredits: 0,
      lockedCredits: 22 + 8,
      existingFreeGenerationApplied: false,
      freeGenerationEligible: true,
      freeGenerationAvailable: true,
      freeGenerationsUsed: 0,
    });
    expect(decision).toMatchObject({ desiredCredits: 30, status: "needs_reconciliation", freeGenerationApplied: false });
    expect(
      resolveSettlementBalanceChange({
        desiredCredits: decision.desiredCredits,
        chargedCredits: 22,
        writtenOffCredits: 8,
        balance: 500,
      }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 0, writtenOffCredits: 8, writtenOffThisRun: 0 });
  });

  it("reads only a positive integer write-off from the stored price breakdown", () => {
    expect(readWrittenOffCredits({ writtenOffCredits: 8, calls: [] })).toBe(8);
    expect(readWrittenOffCredits({ writtenOffCredits: "8" })).toBe(0);
    expect(readWrittenOffCredits({ writtenOffCredits: -1 })).toBe(0);
    expect(readWrittenOffCredits(null)).toBe(0);
    expect(readWrittenOffCredits([])).toBe(0);
  });
});

describe("H03: avräkningens kreditvärde kan inte sättas över listpriset", () => {
  it("rejects a credit value above the list price per credit before touching the database", async () => {
    await expect(
      updateGenerationBillingSettings({ markupMultiplier: 2, usdToSek: 10.5, sekPerCredit: 3, updatedBy: "admin_1" }),
    ).rejects.toThrow(/mellan 0,01 och 1,00 kr, som är listpriset för en credit/);
    await expect(
      updateGenerationBillingSettings({ markupMultiplier: 2, usdToSek: 10.5, sekPerCredit: 1.01, updatedBy: "admin_1" }),
    ).rejects.toBeInstanceOf(RangeError);
  });
});

function usageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "usage_1",
    run_id: null,
    chat_id: "chat_1",
    version_id: "version_1",
    user_id: "user_1",
    session_id: null,
    phase: "codegen",
    workload: null,
    provider: "openai",
    model: "gpt-5.6-luna",
    model_tier: null,
    input_tokens: 1_000,
    cached_input_tokens: 0,
    cache_write_tokens: 0,
    output_tokens: 100,
    reasoning_tokens: 0,
    cost_microusd: null,
    pricing_version: null,
    cost_breakdown: null,
    duration_ms: null,
    ok: true,
    error_code: null,
    meta: null,
    created_at: new Date("2026-08-12T10:00:00.000Z"),
    ...overrides,
  };
}

describe("buildGenerationQuote", () => {
  it("includes the attached client brief in the real test's four-call frozen-cost quote", () => {
    const costs = [33172, 4, 3, 188282];
    const phases = ["brief", "embeddings", "embeddings", "codegen"];
    const quote = buildGenerationQuote(costs.map((cost, index) => usageRow({ id: `usage_${index}`, phase: phases[index], cost_microusd: cost, pricing_version: "frozen-test" })) as never);
    expect(quote.llmCalls).toBe(4);
    expect(quote.providerCostMicroUsd).toBe(221461);
    expect(quote.breakdown.find(row => row.phase === "brief")?.costUsd).toBe(0.033172);
  });

  it("uses the immutable per-call cost snapshot when present", () => {
    const frozen = calculateModelCost("gpt-5.6-luna", {
      inputTokens: 1_000,
      cachedInputTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 100,
    });
    const quote = buildGenerationQuote([
      usageRow({
        cost_microusd: 123,
        pricing_version: "frozen-v1",
        cost_breakdown: { ...frozen, priceVersion: "frozen-v1" },
      }) as never,
    ]);

    expect(quote.providerCostMicroUsd).toBe(123);
    expect(quote.pricingVersions).toEqual(["frozen-v1"]);
    expect(quote.breakdown[0]?.costUsd).toBe(0.000123);
  });

  it("flags incomplete and unknown-model usage for reconciliation", () => {
    const quote = buildGenerationQuote([
      usageRow({
        id: "incomplete",
        input_tokens: null,
        cached_input_tokens: null,
        cache_write_tokens: null,
        output_tokens: null,
        reasoning_tokens: null,
      }) as never,
      usageRow({ id: "unknown", model: "provider-model-without-price" }) as never,
    ]);

    expect(quote.incompleteUsageIds).toEqual(["incomplete"]);
    expect(quote.unpricedModels).toEqual(["provider-model-without-price"]);
  });

  it("surfaces estimated price models in the quote", () => {
    const quote = buildGenerationQuote([usageRow({ model: "gpt-5.3-codex" }) as never]);
    expect(quote.estimatedModels).toEqual(["gpt-5.3-codex"]);
  });

  // SM-170: a failed call with tokens is our provider cost only, also a cut
  // response (the coordinator's decision on finding F1 of #2235).
  it("counts a failed call with tokens, also a cut response, as our cost and never as the customer's", () => {
    const quote = buildGenerationQuote([
      usageRow({ id: "ok", cost_microusd: 1_000 }),
      usageRow({ id: "cut", ok: false, error_code: "output_truncated", cost_microusd: 200 }),
      usageRow({ id: "provider", ok: false, error_code: "provider_stream_error", cost_microusd: 30 }),
      usageRow({ id: "no-code", ok: false, error_code: null, cost_microusd: 4 }),
    ] as never);

    expect(quote.providerCostMicroUsd).toBe(1_234);
    expect(quote.customerCostMicroUsd).toBe(1_000);
    expect(quote.llmCalls).toBe(4);
    expect(quote.outputTokens).toBe(400);
    expect(quote.incompleteUsageIds).toEqual([]);
    expect(quote.breakdown.map(({ usageId, errorCode, customerBillable }) => ({ usageId, errorCode, customerBillable }))).toEqual([
      { usageId: "ok", errorCode: undefined, customerBillable: undefined },
      { usageId: "cut", errorCode: "output_truncated", customerBillable: false },
      { usageId: "provider", errorCode: "provider_stream_error", customerBillable: false },
      { usageId: "no-code", errorCode: undefined, customerBillable: false },
    ]);
  });

  it("keeps a failed call's missing price and estimate out of the customer's price", () => {
    const quote = buildGenerationQuote([
      usageRow({ id: "ok" }),
      usageRow({ id: "failed-unpriced", ok: false, error_code: "invalid_model_output", model: "provider-model-without-price" }),
      usageRow({ id: "failed-estimated", ok: false, error_code: "review_error", model: "gpt-5.3-codex" }),
    ] as never);

    expect(quote.unpricedModels).toEqual([]);
    expect(quote.ownCostUnpricedModels).toEqual(["provider-model-without-price"]);
    expect(quote.estimatedModels).toEqual([]);
    expect(quote.providerCostMicroUsd).toBeGreaterThan(quote.customerCostMicroUsd);
  });

  // SM-175, finding F3 on #2235: adding a missing price changes neither
  // `schemaVersion` nor `verifiedAt`, so the marker's version reads the models.
  it("gives the price table a new content version when a model gets a price, with the same MODEL_PRICE_VERSION", () => {
    const models = priceTable.models as Record<string, unknown>;
    expect(priceTableContentVersion(models)).toBe(PRICE_TABLE_CONTENT_VERSION);
    const [firstKey] = Object.keys(models);
    const { [firstKey!]: _dropped, ...withoutOne } = models;
    expect(priceTableContentVersion(withoutOne)).not.toBe(PRICE_TABLE_CONTENT_VERSION);
    const repriced = { ...models, [firstKey!]: { ...(models[firstKey!] as object), estimated: true, label: "changed" } };
    expect(priceTableContentVersion(repriced)).not.toBe(PRICE_TABLE_CONTENT_VERSION);
    expect(`${priceTable.schemaVersion}:${priceTable.verifiedAt}`).toBe(MODEL_PRICE_VERSION);
  });

  // Finding F4 on #2235: a cut response without a price never makes the
  // customer's price incomplete (it did not before SM-170 either).
  it("keeps a cut response without a price out of the customer's price", () => {
    const quote = buildGenerationQuote([
      usageRow({ id: "ok" }),
      usageRow({ id: "cut", ok: false, error_code: "output_truncated", model: "provider-model-without-price" }),
    ] as never);
    expect(quote.unpricedModels).toEqual([]);
    expect(quote.ownCostUnpricedModels).toEqual(["provider-model-without-price"]);
  });
});

function decisionFromQuote(
  rows: Array<ReturnType<typeof usageRow>>,
  overrides: Partial<Parameters<typeof resolveGenerationChargeDecision>[0]> = {},
) {
  const quote = buildGenerationQuote(rows as never);
  return {
    quote,
    decision: resolveGenerationChargeDecision({
      hasOwner: true,
      ownerIsTest: false,
      hasCompletePrice:
        quote.llmCalls > 0 &&
        quote.unpricedModels.length === 0 &&
        quote.incompleteUsageIds.length === 0,
      hasEstimatedPrice: quote.estimatedModels.length > 0,
      llmCalls: quote.llmCalls,
      hasIncompleteUsage: quote.incompleteUsageIds.length > 0,
      calculatedCredits: 7,
      lockedCredits: 0,
      existingFreeGenerationApplied: false,
      freeGenerationEligible: true,
      freeGenerationAvailable: false,
      freeGenerationsUsed: 0,
      ...overrides,
    }),
  };
}

const failedTokenlessRow = () =>
  usageRow({
    id: "failed-brief",
    phase: "brief",
    ok: false,
    error_code: "provider_timeout",
    input_tokens: null,
    cached_input_tokens: null,
    cache_write_tokens: null,
    output_tokens: null,
    reasoning_tokens: null,
    cost_microusd: null,
    cost_breakdown: null,
  });

const pendingUsageRow = () =>
  usageRow({
    id: "pending-usage",
    ok: true,
    input_tokens: null,
    cached_input_tokens: null,
    cache_write_tokens: null,
    output_tokens: null,
    reasoning_tokens: null,
  });

describe("settlement snapshot with failed or pending usage", () => {
  it("charges the priced amount when a failed tokenless row sits beside a priced call", () => {
    const priced = usageRow({ id: "priced-codegen" });
    const { quote, decision } = decisionFromQuote([failedTokenlessRow(), priced]);
    const pricedOnly = buildGenerationQuote([priced as never]);

    expect(quote.incompleteUsageIds).toEqual([]);
    expect(quote.providerCostMicroUsd).toBe(pricedOnly.providerCostMicroUsd);
    expect(quote.providerCostMicroUsd).toBeGreaterThan(0);
    expect(decision).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
    });
  });

  it("still settles as usage_incomplete when a succeeded row has no tokens yet", () => {
    const { quote, decision } = decisionFromQuote([
      pendingUsageRow(),
      usageRow({ id: "priced-codegen" }),
    ]);

    expect(quote.incompleteUsageIds).toEqual(["pending-usage"]);
    expect(decision).toMatchObject({
      desiredCredits: 0,
      status: "usage_incomplete",
      freeGenerationApplied: false,
    });
  });

  it("charges the priced row when a failed unknown-model row sits beside it", () => {
    const priced = usageRow({ id: "priced-codegen" });
    const failedUnknown = usageRow({
      id: "failed-unknown",
      phase: "brief",
      ok: false,
      error_code: "provider_timeout",
      model: "unknown",
      input_tokens: null,
      cached_input_tokens: null,
      cache_write_tokens: null,
      output_tokens: null,
      reasoning_tokens: null,
      cost_microusd: null,
      cost_breakdown: null,
    });
    const { quote, decision } = decisionFromQuote([failedUnknown, priced]);
    const pricedOnly = buildGenerationQuote([priced as never]);

    expect(quote.incompleteUsageIds).toEqual([]);
    expect(quote.unpricedModels).toEqual([]);
    expect(quote.providerCostMicroUsd).toBe(pricedOnly.providerCostMicroUsd);
    expect(quote.providerCostMicroUsd).toBeGreaterThan(0);
    expect(decision).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
    });
  });

  it("still applies the free entitlement when a failed tokenless row is present", () => {
    const { quote, decision } = decisionFromQuote(
      [failedTokenlessRow(), usageRow({ id: "priced-codegen" })],
      { freeGenerationAvailable: true, calculatedCredits: 7 },
    );

    expect(quote.incompleteUsageIds).toEqual([]);
    expect(decision).toMatchObject({
      desiredCredits: 0,
      status: "free_generation",
      freeGenerationApplied: true,
      shouldClaimFreeGeneration: true,
    });
  });
});

describe("resolveGenerationChargeDecision", () => {
  const complete = {
    hasOwner: true,
    ownerIsTest: false,
    hasCompletePrice: true,
    hasEstimatedPrice: false,
    llmCalls: 2,
    hasIncompleteUsage: false,
    calculatedCredits: 7,
    lockedCredits: 0,
    existingFreeGenerationApplied: false,
    freeGenerationEligible: true,
    freeGenerationAvailable: true,
    freeGenerationsUsed: 0,
  };

  it("claims an account-bound version without debiting credits", () => {
    expect(resolveGenerationChargeDecision(complete)).toMatchObject({
      desiredCredits: 0,
      status: "free_generation",
      freeGenerationApplied: true,
      shouldClaimFreeGeneration: true,
    });
  });

  // H25: kontots tre första färdiga versioner är gratis. Flaggan stängs först
  // när den tredje avräknas, och den fjärde debiteras.
  it.each([
    { used: 0, version: "first", exhausted: false },
    { used: 1, version: "second", exhausted: false },
    { used: 2, version: "third", exhausted: true },
  ])("gives the $version version free and closes the flag only on the third", ({ used, exhausted }) => {
    expect(
      resolveGenerationChargeDecision({ ...complete, freeGenerationsUsed: used }),
    ).toMatchObject({
      desiredCredits: 0,
      status: "free_generation",
      freeGenerationApplied: true,
      shouldClaimFreeGeneration: true,
      freeGenerationExhausted: exhausted,
    });
  });

  it("debits the fourth version even when the flag is still open", () => {
    expect(
      resolveGenerationChargeDecision({ ...complete, freeGenerationsUsed: FREE_GENERATION_VERSIONS }),
    ).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
      shouldClaimFreeGeneration: false,
      freeGenerationExhausted: false,
    });
  });

  it("gives no new free version to an account whose flag is already closed", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        freeGenerationAvailable: false,
        freeGenerationsUsed: 1,
      }),
    ).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
      shouldClaimFreeGeneration: false,
    });
  });

  it.each([1, 2])(
    "never gives an ineligible marker (Extra hög, campaign, repair) a free slot after %i used",
    (used) => {
      expect(
        resolveGenerationChargeDecision({
          ...complete,
          freeGenerationEligible: false,
          freeGenerationsUsed: used,
        }),
      ).toMatchObject({
        desiredCredits: 7,
        status: "charged",
        freeGenerationApplied: false,
        shouldClaimFreeGeneration: false,
        freeGenerationExhausted: false,
      });
    },
  );

  it("uses the campaign slot before the account's general first generation", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        campaignFreeEligible: true,
        existingCampaignFreeApplied: false,
      }),
    ).toMatchObject({
      desiredCredits: 0,
      status: "campaign_free_generation",
      campaignFreeApplied: true,
      shouldClaimCampaignFree: true,
      freeGenerationApplied: false,
      shouldClaimFreeGeneration: false,
    });
  });

  it("keeps repeated settlement of a campaign version idempotently free", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        freeGenerationAvailable: true,
        campaignFreeEligible: false,
        existingCampaignFreeApplied: true,
      }),
    ).toMatchObject({
      desiredCredits: 0,
      status: "campaign_free_generation",
      campaignFreeApplied: true,
      shouldClaimCampaignFree: false,
      freeGenerationApplied: false,
      shouldClaimFreeGeneration: false,
    });
  });

  it("keeps repeated settlement of the free version idempotently free", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        existingFreeGenerationApplied: true,
        freeGenerationAvailable: false,
      }),
    ).toMatchObject({
      desiredCredits: 0,
      status: "free_generation",
      shouldClaimFreeGeneration: false,
    });
  });

  it("debits the next version after the entitlement has been consumed", () => {
    expect(
      resolveGenerationChargeDecision({ ...complete, freeGenerationAvailable: false }),
    ).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
    });
  });

  it("never claims the free site generation for a post-processing-only marker", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        freeGenerationEligible: false,
      }),
    ).toMatchObject({
      desiredCredits: 7,
      status: "charged",
      freeGenerationApplied: false,
      shouldClaimFreeGeneration: false,
    });
  });

  it.each([
    {
      label: "no usage",
      input: { hasCompletePrice: false, llmCalls: 0, hasIncompleteUsage: false },
      status: "no_usage",
    },
    {
      label: "incomplete usage",
      input: { hasCompletePrice: false, llmCalls: 1, hasIncompleteUsage: true },
      status: "usage_incomplete",
    },
    {
      label: "unpriced usage",
      input: { hasCompletePrice: false, llmCalls: 1, hasIncompleteUsage: false },
      status: "unpriced",
    },
  ])("claims the entitlement without hiding $label reconciliation state", ({ input, status }) => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        ...input,
      }),
    ).toMatchObject({
      desiredCredits: 0,
      status,
      freeGenerationApplied: true,
      shouldClaimFreeGeneration: true,
    });
  });

  it("keeps incomplete reconciliation status even on an already-free version", () => {
    expect(
      resolveGenerationChargeDecision({
        ...complete,
        hasCompletePrice: false,
        llmCalls: 1,
        hasIncompleteUsage: true,
        lockedCredits: 3,
        existingFreeGenerationApplied: true,
        freeGenerationAvailable: false,
      }),
    ).toMatchObject({
      desiredCredits: 0,
      status: "needs_reconciliation",
      freeGenerationApplied: true,
      shouldClaimFreeGeneration: false,
    });
  });

  // Ägarbeslut 2026-12-12: a version recovered after our fault.
  describe("with the stream-interruption waiver", () => {
    const waived = { ...complete, streamInterruptionWaived: true };

    it.each([
      ["has a free version left", {}],
      ["has no free version left", { freeGenerationAvailable: false }],
    ])("charges nothing and takes no free version when the account %s", (_label, account) => {
      expect(resolveGenerationChargeDecision({ ...waived, ...account })).toEqual({
        desiredCredits: 0,
        status: STREAM_INTERRUPTED_UNBILLED_STATUS,
        freeGenerationApplied: false,
        shouldClaimFreeGeneration: false,
        freeGenerationExhausted: false,
        campaignFreeApplied: false,
        shouldClaimCampaignFree: false,
      });
    });

    it("keeps the reconciliation status while the usage is incomplete, still at zero credits", () => {
      expect(
        resolveGenerationChargeDecision({
          ...waived,
          hasCompletePrice: false,
          llmCalls: 1,
          hasIncompleteUsage: true,
        }),
      ).toMatchObject({ desiredCredits: 0, status: "usage_incomplete", shouldClaimFreeGeneration: false });
    });

    it("leaves test accounts and the campaign slot exactly as before", () => {
      expect(resolveGenerationChargeDecision({ ...waived, ownerIsTest: true })).toMatchObject({
        desiredCredits: 0,
        status: "test",
      });
      expect(
        resolveGenerationChargeDecision({ ...waived, campaignFreeEligible: true }),
      ).toMatchObject({ status: "campaign_free_generation", shouldClaimCampaignFree: true });
    });

    // Ägarbeslut 2026-12-12 («ja 2»): repairs past the two free ones are
    // ordinary repairs, charged on their own usage only.
    describe("with paid repairs past the free ones", () => {
      const paidRepairs = { hasCompletePrice: true, hasEstimatedPrice: false, calculatedCredits: 3 };

      it("charges only the paid repairs' usage and takes no free version", () => {
        expect(
          resolveGenerationChargeDecision({ ...waived, streamInterruptionPaidRepairs: paidRepairs }),
        ).toEqual({
          desiredCredits: 3,
          status: "charged",
          freeGenerationApplied: false,
          shouldClaimFreeGeneration: false,
          freeGenerationExhausted: false,
          campaignFreeApplied: false,
          shouldClaimCampaignFree: false,
        });
      });

      it("labels an estimated price on the paid repairs", () => {
        expect(
          resolveGenerationChargeDecision({
            ...waived,
            streamInterruptionPaidRepairs: { ...paidRepairs, hasEstimatedPrice: true },
          }),
        ).toMatchObject({ desiredCredits: 3, status: "charged_estimated" });
      });

      it("keeps the credits already charged while the paid repairs' usage is incomplete", () => {
        expect(
          resolveGenerationChargeDecision({
            ...waived,
            hasCompletePrice: false,
            hasIncompleteUsage: true,
            lockedCredits: 2,
            streamInterruptionPaidRepairs: { ...paidRepairs, hasCompletePrice: false, calculatedCredits: 0 },
          }),
        ).toMatchObject({ desiredCredits: 2, status: "needs_reconciliation" });
      });

      it("stays unbilled while a booked paid repair has no usage yet", () => {
        expect(
          resolveGenerationChargeDecision({
            ...waived,
            streamInterruptionPaidRepairs: { ...paidRepairs, calculatedCredits: 0 },
          }),
        ).toMatchObject({ desiredCredits: 0, status: STREAM_INTERRUPTED_UNBILLED_STATUS });
      });

      it("never charges a marker without the waiver differently", () => {
        expect(
          resolveGenerationChargeDecision({ ...complete, freeGenerationAvailable: false, streamInterruptionPaidRepairs: paidRepairs }),
        ).toMatchObject({ desiredCredits: 7, status: "charged" });
      });
    });
  });

  // D04 (point A): a version the mandatory quality gate finally stopped costs 0
  // and consumes none of the account's free versions.
  describe("with a final quality-gate stop", () => {
    const rejected = { ...complete, qualityGateStop: "rejected" as const };

    it.each([
      ["has a free version left", {}],
      ["has no free version left", { freeGenerationAvailable: false }],
    ])("charges nothing and takes no free version when the account %s", (_label, account) => {
      expect(resolveGenerationChargeDecision({ ...rejected, ...account })).toEqual({
        desiredCredits: 0,
        status: QUALITY_GATE_REJECTED_UNBILLED_STATUS,
        freeGenerationApplied: false,
        shouldClaimFreeGeneration: false,
        freeGenerationExhausted: false,
        campaignFreeApplied: false,
        shouldClaimCampaignFree: false,
      });
    });

    it("gives back the free version the version took at finalize, and refunds what it was charged", () => {
      expect(
        resolveGenerationChargeDecision({ ...rejected, existingFreeGenerationApplied: true }),
      ).toMatchObject({ desiredCredits: 0, freeGenerationApplied: false, shouldClaimFreeGeneration: false });
      expect(
        resolveGenerationChargeDecision({ ...rejected, freeGenerationAvailable: false, lockedCredits: 7 }),
      ).toMatchObject({ desiredCredits: 0, status: QUALITY_GATE_REJECTED_UNBILLED_STATUS });
    });

    it("charges only paid repairs past the free ones, on their own usage", () => {
      expect(
        resolveGenerationChargeDecision({
          ...rejected,
          streamInterruptionPaidRepairs: { hasCompletePrice: true, hasEstimatedPrice: false, calculatedCredits: 3 },
        }),
      ).toMatchObject({ desiredCredits: 3, status: "charged", freeGenerationApplied: false });
    });

    it("keeps the stream waiver's own status when both apply", () => {
      expect(
        resolveGenerationChargeDecision({ ...rejected, streamInterruptionWaived: true }),
      ).toMatchObject({ desiredCredits: 0, status: STREAM_INTERRUPTED_UNBILLED_STATUS });
    });

    it("leaves test accounts and the campaign slot exactly as before", () => {
      expect(resolveGenerationChargeDecision({ ...rejected, ownerIsTest: true })).toMatchObject({ status: "test" });
      expect(
        resolveGenerationChargeDecision({ ...rejected, campaignFreeEligible: true }),
      ).toMatchObject({ status: "campaign_free_generation", shouldClaimCampaignFree: true });
    });

    // Point D: our own fault is told apart from a rejection of the code, but
    // costs the customer exactly as little.
    it("gives our own fault its own status, at the same zero cost", () => {
      expect(
        resolveGenerationChargeDecision({ ...complete, qualityGateStop: "our_fault", existingFreeGenerationApplied: true }),
      ).toEqual({
        desiredCredits: 0,
        status: VERIFICATION_FAILED_UNBILLED_STATUS,
        freeGenerationApplied: false,
        shouldClaimFreeGeneration: false,
        freeGenerationExhausted: false,
        campaignFreeApplied: false,
        shouldClaimCampaignFree: false,
      });
    });

    it("charges an ordinary marker without a stop exactly as before", () => {
      expect(resolveGenerationChargeDecision({ ...complete, freeGenerationAvailable: false, qualityGateStop: null }))
        .toMatchObject({ desiredCredits: 7, status: "charged" });
    });
  });
});

describe("resolveVersionGateState (D04)", () => {
  it.each([
    [{ verificationState: "passed", releaseState: "promoted" }, "approved"],
    [{ verificationState: "passed", releaseState: "draft" }, "approved"],
    // An advisory warning promotes; a promoted row stays approved.
    [{ verificationState: "failed", releaseState: "promoted" }, "approved"],
    [{ verificationState: "failed", releaseState: "draft" }, "failed"],
    // A gate switched off, unavailable or not configured leaves the row pending.
    [{ verificationState: "pending", releaseState: "draft" }, "open"],
    [{ verificationState: "verifying", releaseState: "draft" }, "open"],
    [{ verificationState: "repairing", releaseState: "draft" }, "open"],
    [{ verificationState: "repair_available", releaseState: "draft" }, "open"],
    [{ verificationState: "superseded", releaseState: "draft" }, "open"],
  ] as const)("reads %o as %s", (row, state) => {
    expect(resolveVersionGateState(row)).toBe(state);
  });
});

describe("readQualityGateStop (D04)", () => {
  it("reads only a known verdict on the marker's price breakdown", () => {
    expect(readQualityGateStop({ qualityGateStop: "rejected", calls: [] })).toBe("rejected");
    expect(readQualityGateStop({ qualityGateStop: "our_fault" })).toBe("our_fault");
    expect(readQualityGateStop({ qualityGateStop: "approved" })).toBeNull();
    expect(readQualityGateStop({ qualityGateStop: true })).toBeNull();
    expect(readQualityGateStop({ streamInterruptionWaived: true })).toBeNull();
    expect(readQualityGateStop(null)).toBeNull();
    expect(readQualityGateStop([{ qualityGateStop: "rejected" }])).toBeNull();
  });
});

describe("quality-gate build block (D04, point B)", () => {
  it("stops after three rejections in a rolling day", () => {
    expect(QUALITY_GATE_BUILD_BLOCK_REJECTIONS).toBe(3);
    expect(QUALITY_GATE_BUILD_BLOCK_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(QUALITY_GATE_BUILD_BLOCK_CODE).toBe("quality_gate_build_block");
  });

  // Fynd F4 on #2231: the text is true in each state; it promises a repair
  // only while a stopped version still has a free one.
  it.each([
    [
      "free repairs left",
      { freeRepairsLeft: true },
      "Tre av dina beställningar har stoppats av den tekniska kvalitetskontrollen det senaste dygnet. " +
        "De kostade inga credits. Nya byggen kan startas igen 2026-12-13 10:30; kontakta oss om du behöver bygga tidigare. " +
        "Stoppade versioner som har kostnadsfria reparationer kvar kan fortfarande repareras.",
    ],
    [
      "free repairs used, or a refused paid repair",
      { freeRepairsLeft: false },
      "Tre av dina beställningar har stoppats av den tekniska kvalitetskontrollen det senaste dygnet. " +
        "De kostade inga credits. Nya byggen och betalda reparationer är pausade till 2026-12-13 10:30; " +
        "kontakta oss om du behöver bygga tidigare.",
    ],
  ])("explains in short Swedish why, that it cost nothing and when it lifts (%s)", (_state, options, expected) => {
    const text = qualityGateBuildBlockMessage(new Date("2026-12-13T09:30:00Z"), options);
    expect(text).toBe(expected);
    expect(text).not.toMatch(/waiver|marker|verdict|gate/i);
  });

  it("promises no repair when nothing says one is left", () => {
    const text = qualityGateBuildBlockMessage(new Date("2026-12-13T09:30:00Z"));
    expect(text).toMatch(/betalda reparationer är pausade/);
    expect(text).not.toMatch(/kan fortfarande repareras/);
  });
});

// SM-200: the coordinator's decision 2026-12-13 under policy B.
describe("the repair cap per version (SM-200)", () => {
  it("stops after three rejected repairs of one version in the block's rolling day", () => {
    expect(QUALITY_GATE_VERSION_REPAIR_CAP).toBe(3);
    expect(QUALITY_GATE_VERSION_REPAIR_CAP_CODE).toBe("quality_gate_version_repair_cap");
  });

  it("explains in short Swedish why, that the repairs cost nothing, when it lifts and what still works", () => {
    const text = qualityGateVersionRepairCapMessage(new Date("2026-12-13T09:30:00Z"));
    expect(text).toBe(
      "Den här versionen har reparerats tre gånger det senaste dygnet utan att klara den tekniska kvalitetskontrollen. " +
        "Reparationerna kostade inga credits. Nya reparationer av versionen kan startas igen 2026-12-13 10:30; " +
        "du kan ändra själv eller kontakta oss.",
    );
    expect(text).not.toMatch(/waiver|marker|verdict|gate/i);
    // V3 on #2232: the account block may hold too, so the text never promises a new build.
    expect(text).not.toMatch(/bygga/i);
  });
});

describe("readStreamInterruptionWaived", () => {
  it("reads only an explicit true flag on the marker's price breakdown", () => {
    expect(readStreamInterruptionWaived({ streamInterruptionWaived: true, calls: [] })).toBe(true);
    expect(readStreamInterruptionWaived({ streamInterruptionWaived: "true" })).toBe(false);
    expect(readStreamInterruptionWaived({ calls: [] })).toBe(false);
    expect(readStreamInterruptionWaived(null)).toBe(false);
    expect(readStreamInterruptionWaived([{ streamInterruptionWaived: true }])).toBe(false);
  });
});

describe("free repairs on a waived version (ägarbeslut 2026-12-12, «ja 2»)", () => {
  it("allows exactly two and tells the customer in short Swedish why the next one costs", () => {
    expect(STREAM_INTERRUPTION_FREE_REPAIRS).toBe(2);
    expect(STREAM_INTERRUPTION_REPAIR_CAP_SV).toMatch(/två kostnadsfria reparationerna/);
    expect(STREAM_INTERRUPTION_REPAIR_CAP_SV).toMatch(/credits som vanligt/);
    expect(STREAM_INTERRUPTION_REPAIR_CAP_SV).not.toMatch(/waiver|claim|marker|stream/i);
    // The refusal before a paid repair says what it costs and that nothing
    // starts without the customer's choice.
    expect(STREAM_INTERRUPTION_REPAIR_OFFER_SV).toMatch(/två kostnadsfria reparationerna/);
    expect(STREAM_INTERRUPTION_REPAIR_OFFER_SV).toMatch(/credits som vanligt/);
    expect(STREAM_INTERRUPTION_REPAIR_OFFER_SV).toMatch(/startar först när du väljer det/);
    expect(STREAM_INTERRUPTION_REPAIR_OFFER_SV).not.toMatch(/waiver|claim|marker|stream/i);
  });

  it("reads the booked repairs by request key and ignores malformed values", () => {
    expect(readStreamInterruptionRepairs({
      streamInterruptionWaived: true,
      streamInterruptionRepairs: { free: ["a", " b ", "a", 3], paid: ["c"] },
    })).toEqual({ free: ["a", "b"], paid: ["c"] });
    expect(readStreamInterruptionRepairs({ streamInterruptionRepairs: { free: "a" } })).toEqual({ free: [], paid: [] });
    expect(readStreamInterruptionRepairs({ streamInterruptionRepairs: [] })).toEqual({ free: [], paid: [] });
    expect(readStreamInterruptionRepairs(null)).toEqual({ free: [], paid: [] });
  });
});

describe("isGenerationBillingMarkerFreeForRepair", () => {
  const paid = {
    freeGenerationEligible: true,
    freeGenerationApplied: false,
    campaignFreeApplied: false,
    campaignEntitlementId: null,
    campaignPhase: null,
  };

  it("keeps an ordinary unpaid marker on the paid repair path", () => {
    expect(isGenerationBillingMarkerFreeForRepair(paid)).toBe(false);
  });

  it("treats a settled campaign-free version as free for repair", () => {
    expect(
      isGenerationBillingMarkerFreeForRepair({
        ...paid,
        freeGenerationEligible: false,
        campaignFreeApplied: true,
        campaignEntitlementId: "campaign_1",
        campaignPhase: "initial",
      }),
    ).toBe(true);
  });

  it("treats a reserved campaign marker as free before settlement applies the flag", () => {
    expect(
      isGenerationBillingMarkerFreeForRepair({
        ...paid,
        freeGenerationEligible: false,
        campaignEntitlementId: "campaign_1",
        campaignPhase: "followup",
      }),
    ).toBe(true);
  });

  it("still treats the account's ordinary free generation as free", () => {
    expect(
      isGenerationBillingMarkerFreeForRepair({
        ...paid,
        freeGenerationApplied: true,
      }),
    ).toBe(true);
  });

  it("treats a version recovered after our fault as free, since its usage settles at zero", () => {
    expect(
      isGenerationBillingMarkerFreeForRepair({
        ...paid,
        freeGenerationEligible: false,
        streamInterruptionWaived: true,
      }),
    ).toBe(true);
  });

  it("treats a version the quality gate finally stopped as free, like the stream waiver (D04)", () => {
    expect(isGenerationBillingMarkerFreeForRepair({ ...paid, qualityGateStopped: true })).toBe(true);
  });
});

describe("isRepairBookedOnWaivedVersion (D04)", () => {
  const paid = {
    freeGenerationEligible: true,
    freeGenerationApplied: false,
    campaignFreeApplied: false,
    campaignEntitlementId: null,
    campaignPhase: null,
  };

  it("books repairs on a waived version, whichever waiver it has", () => {
    expect(isRepairBookedOnWaivedVersion({ ...paid, streamInterruptionWaived: true })).toBe(true);
    expect(isRepairBookedOnWaivedVersion({ ...paid, qualityGateStopped: true })).toBe(true);
  });

  // The stop gives the free version back at settlement: until that settlement
  // ran, the slot must not make the repair free outside the shared two.
  it("books on a stopped version whose free version settlement has not given back yet", () => {
    expect(isRepairBookedOnWaivedVersion({ ...paid, qualityGateStopped: true, freeGenerationApplied: true })).toBe(true);
    // The stream waiver keeps its own rule.
    expect(isRepairBookedOnWaivedVersion({ ...paid, streamInterruptionWaived: true, freeGenerationApplied: true })).toBe(false);
  });

  it("books nothing on an ordinary marker or one free for another reason", () => {
    expect(isRepairBookedOnWaivedVersion(paid)).toBe(false);
    expect(isRepairBookedOnWaivedVersion({ ...paid, qualityGateStopped: true, quickVerificationAttempt: true })).toBe(false);
    expect(
      isRepairBookedOnWaivedVersion({ ...paid, qualityGateStopped: true, campaignEntitlementId: "c", campaignPhase: "initial" }),
    ).toBe(false);
  });
});

describe("summarizeGenerationBillingRows", () => {
  const free = {
    creditsCharged: 0,
    sekPerCreditOre: 300,
    providerCostOre: 300,
  };
  const paid = {
    creditsCharged: 2,
    sekPerCreditOre: 300,
    providerCostOre: 200,
  };

  it("gives negative margin equal to cost when a free generation charged no credits", () => {
    expect(summarizeGenerationBillingRows([free])).toEqual({
      providerCostOre: 300,
      billableOre: 0,
      marginOre: -300,
    });
  });

  it("uses the row's credit value after rounding, at most the list price, net of VAT", () => {
    // 2 credits från en äldre rad på 3 kr räknas till listpriset 1 kr (PENG-1):
    // 2 kr brutto = 1,60 kr exkl. 25 % moms.
    expect(
      billedOreTowardAdminRevenue({
        creditsCharged: 2,
        sekPerCreditOre: 300,
      }),
    ).toBe(160);
    expect(
      summarizeGenerationBillingRows([
        {
          creditsCharged: 2,
          sekPerCreditOre: 300,
          providerCostOre: 180,
        },
      ]),
    ).toEqual({
      providerCostOre: 180,
      billableOre: 160,
      marginOre: -20,
    });
  });

  it("subtracts both costs from the paid generation's net credit value", () => {
    expect(summarizeGenerationBillingRows([paid, free])).toEqual({
      providerCostOre: 500,
      billableOre: 160,
      marginOre: -340,
    });
  });

  it("H03 åtgärd 9: shows Debiterat and Marginal net of VAT at 1 kr per credit", () => {
    expect(CREDIT_PACKAGE_VAT_PERCENT).toBe(25);
    expect(ADMIN_REVENUE_GROSS_PERCENT).toBe(100 + CREDIT_PACKAGE_VAT_PERCENT);
    // Bygget kostar 10,50 kr; med X2 debiteras 21 credits = 21 kr brutto.
    // Netto är 16,80 kr, alltså marginal +6,30 kr (0,6 gånger kostnaden),
    // inte +10,50 kr som bruttot hade visat.
    expect(
      summarizeGenerationBillingRows([
        { creditsCharged: 21, sekPerCreditOre: 100, providerCostOre: 1_050 },
      ]),
    ).toEqual({ providerCostOre: 1_050, billableOre: 1_680, marginOre: 630 });
  });

  it("H03 åtgärd 9: never counts written-off credits as revenue", () => {
    // Saldo 12, bygget kostar 30: 22 dras och 8 skrivs av. Bara de 22
    // debiterade är intäkt; avskrivningen syns enbart i kortet «Avskrivet».
    const { creditsToAdd, writtenOffCredits } = resolveSettlementBalanceChange({
      desiredCredits: 30,
      chargedCredits: 0,
      writtenOffCredits: 0,
      balance: 12,
    });
    expect(writtenOffCredits).toBe(8);
    expect(
      summarizeGenerationBillingRows([
        { creditsCharged: creditsToAdd, sekPerCreditOre: 100, providerCostOre: 1_500 },
      ]),
    ).toEqual({ providerCostOre: 1_500, billableOre: 1_760, marginOre: 260 });
  });

  it("does not count a test row as revenue", () => {
    expect(
      summarizeGenerationBillingRows([
        {
          creditsCharged: 0,
          sekPerCreditOre: 300,
          providerCostOre: 250,
        },
      ]),
    ).toEqual({
      providerCostOre: 250,
      billableOre: 0,
      marginOre: -250,
    });
  });
});

describe("mapGenerationBillingUserSummary", () => {
  it("keeps öre as integers on already-aggregated totals", () => {
    expect(
      mapGenerationBillingUserSummary({
        userId: "user_1",
        name: "Ada",
        email: "ada@example.com",
        generations: 2,
        creditsCharged: 14,
        freeGenerations: 1,
        providerCostOre: 1500,
        billableOre: 4200,
      }),
    ).toMatchObject({
      providerCostOre: 1500,
      billableOre: 4200,
      marginOre: 2700,
    });
  });
});
