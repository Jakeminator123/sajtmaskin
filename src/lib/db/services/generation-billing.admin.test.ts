import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { CREDIT_PACKAGE_SEK_PER_CREDIT_ORE } from "@/lib/billing/credit-packages";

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

const { ADMIN_REVENUE_GROSS_PERCENT, billedOreTowardAdminRevenue, getGenerationBillingAdminData } =
  await import("./generation-billing");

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
      (sql) => sql.includes("count(*)") && sql.includes("from generation_billings") && !sql.includes("join"),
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
