import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { CREDIT_PACKAGE_SEK_PER_CREDIT_ORE } from "@/lib/billing/credit-packages";
import { calculateCustomerCharge } from "@/lib/billing/model-cost";

const execute = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    execute,
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => Promise.resolve(),
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () =>
            Promise.resolve([
              {
                id: "generation",
                markup_basis_points: 28_000,
                usd_to_sek_ore: 1_050,
                sek_per_credit_ore: 300,
                updated_by: null,
                updated_at: new Date("2026-08-12T00:00:00.000Z"),
              },
            ]),
        }),
      }),
    }),
  },
}));

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));

const {
  ADMIN_REVENUE_GROSS_PERCENT,
  billedOreTowardAdminRevenue,
  buildGenerationQuote,
  getGenerationBillingAdminData,
  resolveSettlementBalanceChange,
} = await import("./generation-billing");

function renderSql(value: unknown): string {
  return new PgDialect().sqlToQuery(value as never).sql.toLowerCase();
}

function renderQuery(value: unknown): { sql: string; params: unknown[] } {
  const query = new PgDialect().sqlToQuery(value as never);
  return { sql: query.sql.toLowerCase(), params: query.params };
}

function billedQueries() {
  const rendered = execute.mock.calls.map((call) => renderSql(call[0]));
  return {
    summary: rendered.find(
      (sql) => sql.includes("count(*)") && sql.includes("as \"writtenoffcredits\"") && !sql.includes("group by"),
    ),
    users: rendered.find((sql) => sql.includes("group by gb.user_id")),
  };
}

/** Taket och nämnaren som SQL-vägen räknar kreditvärdet med, lästa ur den renderade frågan. */
function creditValueParams(): Array<{ cap: unknown; divisor: unknown }> {
  return execute.mock.calls
    .map((call) => renderQuery(call[0]))
    .filter(({ sql }) => sql.includes("as \"billableore\"") && sql.includes("sum(round("))
    .map(({ sql, params }) => {
      const match = /least\((?:gb\.)?sek_per_credit_ore, \$(\d+)::integer\) \* 100\.0 \/ \$(\d+)::numeric/.exec(sql);
      return match
        ? { cap: params[Number(match[1]) - 1], divisor: params[Number(match[2]) - 1] }
        : { cap: undefined, divisor: undefined };
    });
}

describe("getGenerationBillingAdminData user totals", () => {
  beforeEach(() => {
    execute.mockReset();
    execute.mockImplementation((query) => {
      const sql = renderSql(query);
      if (sql.includes("group by gb.user_id")) {
        return {
          rows: [
            {
              userId: "user_1",
              name: "Ada",
              email: "ada@example.com",
              generations: 1,
              providerCostOre: 300,
              billableOre: 0,
              creditsCharged: 0,
              freeGenerations: 1,
            },
          ],
        };
      }
      if (sql.includes("openai")) {
        return { rows: [{ openAiProviderCostMicroUsd: 0 }] };
      }
      if (sql.includes("count(*)")) {
        return {
          rows: [
            {
              generations: 1,
              providerCostOre: 300,
              billableOre: 0,
              creditsCharged: 0,
              freeGenerations: 1,
              llmCalls: 1,
            },
          ],
        };
      }
      return { rows: [] };
    });
  });

  it("sums credit value the same way in summary and user totals", async () => {
    await getGenerationBillingAdminData(30, 50, new Date("2026-09-11T00:00:00.000Z"));
    const { summary, users } = billedQueries();

    expect(summary).toBeDefined();
    expect(users).toBeDefined();
    for (const sql of [summary, users]) {
      expect(sql).toMatch(/credits_charged\s*\*\s*least\(\s*(?:gb\.)?sek_per_credit_ore\s*,/);
      expect(sql).not.toMatch(/status\s+in\s*\(/);
      expect(sql).not.toMatch(/filter\s*\(\s*where\s+not/i);
      expect(sql).not.toMatch(/sum\([^)]*provider_cost_ore[^)]*\)\s+filter/i);
    }
  });

  it("H03 åtgärd 9: sums Debiterat net of VAT with the same divisor as the TS path", async () => {
    await getGenerationBillingAdminData(30, 50, new Date("2026-09-11T00:00:00.000Z"));
    const { summary, users } = billedQueries();

    // Bara debiterade credits är intäkt: avskrivna credits (price_breakdown)
    // ingår aldrig i Debiterat, och raden avrundas innan den summeras, precis
    // som billedOreTowardAdminRevenue.
    for (const sql of [summary, users]) {
      expect(sql).toMatch(
        /coalesce\(sum\(round\((?:gb\.)?credits_charged \* least\((?:gb\.)?sek_per_credit_ore, \$\d+::integer\) \* 100\.0 \/ \$\d+::numeric\)\), 0\)::integer as "billableore"/,
      );
    }
    expect(creditValueParams().map(({ divisor }) => divisor)).toEqual([
      ADMIN_REVENUE_GROSS_PERCENT,
      ADMIN_REVENUE_GROSS_PERCENT,
    ]);
    expect(ADMIN_REVENUE_GROSS_PERCENT).toBe(125);
    // Samma rad i TS-vägen: 21 credits à 1 kr = 16,80 kr exkl. moms.
    expect(billedOreTowardAdminRevenue({ creditsCharged: 21, sekPerCreditOre: 100 })).toBe(
      Math.round((21 * 100 * 100) / ADMIN_REVENUE_GROSS_PERCENT),
    );
    expect(billedOreTowardAdminRevenue({ creditsCharged: 21, sekPerCreditOre: 100 })).toBe(1_680);
  });

  it("PENG-1: räknar en äldre rad på 300 öre till listpriset, lika i TS- och SQL-vägen", async () => {
    // En äldre rad drog 8 credits med snapshotet 300 öre. Den räknas till
    // listpriset 1 kr: 8 kr brutto, alltså 6,40 kr netto, inte 19,20 kr.
    const older = { creditsCharged: 8, sekPerCreditOre: 300 };
    expect(billedOreTowardAdminRevenue(older)).toBe(640);
    // Ett sparat värde under listpriset räknas som det är.
    const lower = { creditsCharged: 8, sekPerCreditOre: 50 };
    expect(billedOreTowardAdminRevenue(lower)).toBe(320);

    await getGenerationBillingAdminData(30, 50, new Date("2026-09-11T00:00:00.000Z"));
    // Sammanfattningen och användartotalerna tar samma tak och nämnare.
    const params = creditValueParams();
    expect(params).toEqual([
      { cap: CREDIT_PACKAGE_SEK_PER_CREDIT_ORE, divisor: ADMIN_REVENUE_GROSS_PERCENT },
      { cap: CREDIT_PACKAGE_SEK_PER_CREDIT_ORE, divisor: ADMIN_REVENUE_GROSS_PERCENT },
    ]);
    expect(CREDIT_PACKAGE_SEK_PER_CREDIT_ORE).toBe(100);
    // SQL-vägens rad: ROUND(credits * LEAST(öre, tak) * 100.0 / nämnare).
    const sqlRow = (row: { creditsCharged: number; sekPerCreditOre: number }) =>
      Math.round(
        (row.creditsCharged * Math.min(row.sekPerCreditOre, Number(params[0].cap)) * 100) /
          Number(params[0].divisor),
      );
    expect(sqlRow(older)).toBe(640);
    expect(sqlRow(lower)).toBe(320);
  });

  it("reads the served tier from the version's own usage rows, the same rows as the settlement", async () => {
    await getGenerationBillingAdminData(30, 50, new Date("2026-09-11T00:00:00.000Z"));
    const main = execute.mock.calls.map((call) => renderSql(call[0])).find((sql) => sql.includes("as \"promptexcerpt\""));
    expect(main).toBeDefined();
    const text = main!.replace(/\s+/g, " ");
    expect(text).toContain("from llm_usage lu where lu.version_id = gb.version_id and (gb.usage_started_at is null or lu.created_at >= gb.usage_started_at) and ( lu.ok is not false or coalesce(lu.input_tokens, lu.cached_input_tokens, lu.cache_write_tokens, lu.output_tokens, lu.reasoning_tokens) is not null )");
    expect(text).toContain("sum((lu.meta->>'tiercostmicrousd')::numeric - lu.cost_microusd)");
    expect(text).toContain("where lu.meta->>'pricetierstatus' = 'priced'");
  });

  it("builds Självkostnad and Marginal on our cost at the served tier, in the summary and the user totals (ägarbeslut 2026-12-11)", async () => {
    await getGenerationBillingAdminData(30, 50, new Date("2026-12-11T00:00:00.000Z"));
    const { summary, users } = billedQueries();
    // Same rule as readServedTierCost: the snapshot plus the served-tier difference
    // when a call priced it, else the snapshot. Rows frozen at the served tier add 0.
    const servedCost =
      "sum(case when served.priced_calls > 0 then round(greatest(0, gb.provider_cost_microusd + served.delta_microusd) * gb.usd_to_sek_ore / 1000000.0) else gb.provider_cost_ore end)";
    for (const sql of [summary, users]) {
      const text = sql!.replace(/\s+/g, " ");
      expect(text).toContain("from llm_usage lu where lu.version_id = gb.version_id and (gb.usage_started_at is null or lu.created_at >= gb.usage_started_at) and ( lu.ok is not false or coalesce(lu.input_tokens, lu.cached_input_tokens, lu.cache_write_tokens, lu.output_tokens, lu.reasoning_tokens) is not null )");
      expect(text).toContain(`coalesce(${servedCost}, 0)::integer as "providercostore"`);
      expect(text).not.toMatch(/sum\((?:gb\.)?provider_cost_ore\)/);
    }
    expect(users!.replace(/\s+/g, " ")).toContain(`order by coalesce(${servedCost}, 0) desc`);
  });

  it("maps a free generation's credit-value totals to negative margin", async () => {
    const data = await getGenerationBillingAdminData(
      30,
      50,
      new Date("2026-09-11T00:00:00.000Z"),
    );
    expect(data.users).toEqual([
      {
        userId: "user_1",
        name: "Ada",
        email: "ada@example.com",
        generations: 1,
        providerCostOre: 300,
        billableOre: 0,
        marginOre: -300,
        creditsCharged: 0,
        freeGenerations: 1,
      },
    ]);
    expect(data.summary).toMatchObject({
      providerCostOre: 300,
      billableOre: 0,
    });
  });
});

// Driftkartan 2026-12-10: a Fast build looked half as expensive in admin,
// because the page only read the standard-price snapshot.
describe("getGenerationBillingAdminData served tier per build", () => {
  const generation = {
    id: "gb_1", versionId: "ver_1", versionNumber: 1, chatId: "chat_1", status: "test",
    providerCostMicroUsd: 1_495_000, providerCostOre: 1_570, usdToSekOre: 1_050,
    markupBasisPoints: 20_000, billableOre: 3_140, sekPerCreditOre: 100, creditsCharged: 0,
    priceBreakdown: {},
  };

  function withGeneration(row: Record<string, unknown>) {
    execute.mockReset();
    execute.mockImplementation((query) => {
      const sql = renderSql(query);
      if (sql.includes("as \"promptexcerpt\"")) return { rows: [{ ...generation, ...row }] };
      if (sql.includes("openai")) return { rows: [{ openAiProviderCostMicroUsd: 0 }] };
      return { rows: [] };
    });
  }

  it("shows our cost at the served tier next to the standard price", async () => {
    // 12 priced calls, Fast on the codegen ones: 1,495 USD more than standard.
    withGeneration({ servedTierPricedCalls: 12, servedTierUncertainCalls: 1, servedTierDeltaMicroUsd: "1495000" });
    const { generations } = await getGenerationBillingAdminData(30, 50, new Date("2026-12-11T00:00:00.000Z"));
    expect(generations[0]).toMatchObject({
      providerCostOre: 1_570,
      servedTier: { costMicroUsd: 2_990_000, costOre: 3_140, uncertainCalls: 1 },
    });
    expect(generations[0]).not.toHaveProperty("servedTierDeltaMicroUsd");
  });

  it("says the level is unknown when no call recorded a priced tier", async () => {
    withGeneration({ servedTierPricedCalls: 0, servedTierUncertainCalls: 13, servedTierDeltaMicroUsd: 0 });
    const { generations } = await getGenerationBillingAdminData(30, 50, new Date("2026-12-11T00:00:00.000Z"));
    expect(generations[0]?.servedTier).toBeNull();
  });
});

// Ägarbeslut 2026-12-11: new rows are frozen at the served tier when they are
// written. A row frozen before that is billed at its frozen standard cost, even
// though its meta now says what Fast would have cost: nothing is repriced.
describe("a row frozen before the served tier was billed keeps its frozen cost", () => {
  function usageRow(meta: Record<string, unknown> | null) {
    return {
      id: "usage_1", run_id: null, chat_id: "chat_1", version_id: "ver_1", user_id: "user_1", session_id: null,
      phase: "codegen", workload: null, provider: "openai", model: "gpt-5.6-luna", model_tier: null,
      input_tokens: 1_000, cached_input_tokens: 0, cache_write_tokens: 0, output_tokens: 100, reasoning_tokens: 0,
      cost_microusd: 4_000, pricing_version: "frozen-test", cost_breakdown: null, duration_ms: null, ok: true,
      error_code: null, meta, created_at: new Date("2026-12-10T15:34:15.000Z"),
    };
  }
  const fastMeta = { serviceTier: "priority", priceTier: "priority", priceTierStatus: "priced", tierCostMicroUsd: 8_000 };

  it("prices an old Fast row and a row without tier meta the same", () => {
    const standard = buildGenerationQuote([usageRow(null)] as never);
    const fast = buildGenerationQuote([usageRow(fastMeta)] as never);
    expect(fast.providerCostMicroUsd).toBe(4_000);
    expect(fast.providerCostMicroUsd).toBe(standard.providerCostMicroUsd);
    expect(fast.breakdown.map(({ costUsd }) => costUsd)).toEqual(standard.breakdown.map(({ costUsd }) => costUsd));
  });

  it("neither charges nor refunds an already charged version when it is settled again", () => {
    // An old charged Fast build: 40 rows of 1,20 USD each frozen at standard,
    // charged 1 008 credits (48 USD × 10,50 kr × X2). Fast would be twice that.
    const rows = Array.from({ length: 40 }, (_, index) => ({
      ...usageRow({ ...fastMeta, tierCostMicroUsd: 2_400_000 }),
      id: `usage_${index}`,
      cost_microusd: 1_200_000,
    }));
    const quote = buildGenerationQuote(rows as never);
    expect(quote.providerCostMicroUsd).toBe(48_000_000);
    const charge = calculateCustomerCharge({
      providerCostMicroUsd: quote.providerCostMicroUsd, usdToSekOre: 1_050, markupBasisPoints: 20_000, sekPerCreditOre: 100,
    });
    expect(charge.credits).toBe(1_008);
    expect(
      resolveSettlementBalanceChange({ desiredCredits: charge.credits, chargedCredits: 1_008, writtenOffCredits: 0, balance: 500 }),
    ).toEqual({ creditsToAdd: 0, creditsToRefund: 0, writtenOffCredits: 0, writtenOffThisRun: 0 });
  });
});
