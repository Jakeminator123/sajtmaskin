import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const updateWhere = vi.hoisted(() => ({ value: undefined as unknown }));
const returningRows = vi.hoisted(() => ({ value: [] as Array<{ id: string }> }));
const insertedValues = vi.hoisted(() => ({ value: undefined as Record<string, unknown> | undefined }));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        insertedValues.value = values;
        return { returning: () => Promise.resolve([values]) };
      },
    }),
    select: () => ({ from: () => ({ where: (where: unknown) => {
      updateWhere.value = where;
      const rows = Promise.resolve(returningRows.value);
      return { limit: () => rows, then: rows.then.bind(rows) };
    } }) }),
    update: () => ({
      set: () => ({
        where: (where: unknown) => {
          updateWhere.value = where;
          return {
            returning: () => Promise.resolve(returningRows.value),
          };
        },
      }),
    }),
  },
}));

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));

import {
  calculateCustomerCharge,
  DEFAULT_MARKUP_BASIS_POINTS,
  DEFAULT_SEK_PER_CREDIT_ORE,
  DEFAULT_USD_TO_SEK_ORE,
  MODEL_PRICE_VERSION,
  SERVED_TIER_PRICE_VERSION,
} from "@/lib/billing/model-cost";
import { TYPICAL_GENERATION_CREDITS } from "@/lib/credits/pricing";
import {
  estimateGenerationCredits,
  TYPICAL_GENERATION_USAGE,
  TYPICAL_TIER_MODELS,
  typicalBucketServiceTier,
} from "@/lib/credits/typical-generation-cost";
import { buildLlmUsageRecord, type RecordLlmUsageInput } from "@/lib/observability/llm-usage";
import { buildGenerationQuote } from "./generation-billing";
import {
  attachVersionToUnassignedLlmUsage,
  createLlmUsageRecord,
  hasRecordedBriefUsageClaim,
  sumChatImageCostMicroUsd,
} from "./llm-usage";

/** Writes a call the way `recordLlmUsageAsync` does and returns the row it inserted. */
async function recordedRow(input: RecordLlmUsageInput): Promise<Record<string, unknown>> {
  const record = buildLlmUsageRecord(input);
  if (!record) throw new Error("buildLlmUsageRecord returned no row");
  await createLlmUsageRecord(record);
  return { ...(insertedValues.value ?? {}), created_at: new Date("2026-12-11T15:00:00.000Z") };
}

/** What settlement draws for a version with these rows, at the default settings (X2, 10,50, 1 kr). */
function customerCharge(rows: unknown[]) {
  const quote = buildGenerationQuote(rows as never);
  return calculateCustomerCharge({
    providerCostMicroUsd: quote.providerCostMicroUsd,
    usdToSekOre: DEFAULT_USD_TO_SEK_ORE,
    markupBasisPoints: DEFAULT_MARKUP_BASIS_POINTS,
    sekPerCreditOre: DEFAULT_SEK_PER_CREDIT_ORE,
  });
}

describe("createLlmUsageRecord: the cost is frozen at the tier OpenAI served (ägarbeslut 2026-12-11)", () => {
  // gpt-6.2-astra, 100k in + 10k out: standard $8/$40 = $1.20, Fast $16/$80 = $2.40.
  const usage = { inputTokens: 100_000, outputTokens: 10_000 };

  it("freezes a Fast call at the Fast price and says so", async () => {
    await createLlmUsageRecord({ phase: "codegen", model: "gpt-6.2-astra", priceTier: "priority", ...usage });
    expect(insertedValues.value).toMatchObject({
      cost_microusd: 2_400_000,
      pricing_version: SERVED_TIER_PRICE_VERSION,
      cost_breakdown: expect.objectContaining({
        priceTier: "priority",
        priceVersion: SERVED_TIER_PRICE_VERSION,
        rates: expect.objectContaining({ input: 16, output: 80 }),
      }),
    });
    expect(insertedValues.value).not.toHaveProperty("priceTier");
  });

  it("freezes a standard call at the standard price, as before", async () => {
    await createLlmUsageRecord({ phase: "codegen", model: "gpt-6.2-astra", priceTier: "standard", ...usage });
    expect(insertedValues.value).toMatchObject({
      cost_microusd: 1_200_000,
      pricing_version: SERVED_TIER_PRICE_VERSION,
      cost_breakdown: expect.objectContaining({ priceTier: "standard" }),
    });
    await createLlmUsageRecord({ phase: "codegen", model: "gpt-6.2-astra", ...usage });
    expect(insertedValues.value).toMatchObject({ cost_microusd: 1_200_000, pricing_version: MODEL_PRICE_VERSION });
    expect(insertedValues.value?.cost_breakdown).not.toHaveProperty("priceTier");
  });

  it("keeps a cost the caller already knows and a tier without rates at standard", async () => {
    await createLlmUsageRecord({ phase: "image", model: "gpt-6.2-astra", priceTier: "priority", costMicroUsd: 7, ...usage });
    expect(insertedValues.value).toMatchObject({ cost_microusd: 7, pricing_version: MODEL_PRICE_VERSION });
    // GPT-6.1 Sol has no Fast rates in pricing.json.
    await createLlmUsageRecord({ phase: "codegen", model: "gpt-6.1-sol", priceTier: "priority", ...usage });
    expect(insertedValues.value).toMatchObject({ cost_microusd: 300_000, pricing_version: MODEL_PRICE_VERSION });
  });

  it("draws the markup times what OpenAI charged for a Fast call from the customer", async () => {
    const fast = await recordedRow({
      phase: "codegen", model: "gpt-6.2-astra", usage, versionId: "ver_1", chatId: "chat_1",
      providerMetadata: { openai: { serviceTier: "priority" } },
    });
    // The frozen cost equals our cost at the served tier in meta, so the admin's
    // served-tier delta is 0 for a new row and nothing is counted twice.
    expect(fast.meta).toMatchObject({ priceTier: "priority", tierCostMicroUsd: fast.cost_microusd });
    const charge = customerCharge([fast]);
    // $2.40 × 10,50 = 25,20 kr; X2 = 50,40 kr; 51 credits at 1 kr each.
    expect(charge).toEqual({ providerCostOre: 2_520, billableOre: 5_040, credits: 51 });
    expect(charge.billableOre).toBe((charge.providerCostOre * DEFAULT_MARKUP_BASIS_POINTS) / 10_000);
    const standard = await recordedRow({
      phase: "codegen", model: "gpt-6.2-astra", usage, versionId: "ver_1", chatId: "chat_1",
      providerMetadata: { openai: { serviceTier: "default" } },
    });
    expect(customerCharge([standard])).toEqual({ providerCostOre: 1_260, billableOre: 2_520, credits: 26 });
  });

  it.each(["max", "premium"] as const)(
    "shows the same typical %s credits before a build as settlement draws for that profile",
    async (tier) => {
      for (const bound of ["low", "high"] as const) {
        const profile = TYPICAL_GENERATION_USAGE.promptCreate[tier][bound];
        const rows = [];
        for (const bucket of ["build", "support"] as const) {
          rows.push(await recordedRow({
            phase: bucket === "build" ? "codegen" : "verifier",
            model: TYPICAL_TIER_MODELS[tier][bucket],
            usage: profile[bucket],
            versionId: "ver_1",
            chatId: "chat_1",
            // OpenAI answers with the tier it served; Fast is reported as `priority`.
            providerMetadata: { openai: { serviceTier: typicalBucketServiceTier(bucket) } },
          }));
        }
        const drawn = customerCharge(rows).credits;
        expect({ tier, bound, drawn }).toEqual({
          tier,
          bound,
          drawn: TYPICAL_GENERATION_CREDITS.promptCreate[tier][bound],
        });
        expect(drawn).toBe(estimateGenerationCredits(tier, profile));
      }
    },
  );
});

describe("createLlmUsageRecord (H23)", () => {
  const usage = { inputTokens: 10_000, outputTokens: 1_000 };

  it("prices an OpenClaw agent alias as its price model and keeps the alias as the model", async () => {
    await createLlmUsageRecord({ phase: "openclaw", model: "openclaw:sajtagenten", priceModel: "gpt-6.2-astra", ...usage });
    // gpt-6.2-astra: $8 in and $40 out per million tokens (config/ai_models/pricing.json).
    expect(insertedValues.value).toMatchObject({
      model: "openclaw:sajtagenten",
      cost_microusd: 120_000,
      cost_breakdown: expect.objectContaining({ priceModel: "gpt-6.2-astra" }),
    });
    expect(insertedValues.value).not.toHaveProperty("priceModel");
  });

  it("leaves an unpriced alias without cost when no price model is given", async () => {
    await createLlmUsageRecord({ phase: "openclaw", model: "openclaw:sajtagenten", ...usage });
    expect(insertedValues.value).toMatchObject({ cost_microusd: null, cost_breakdown: null });
  });
});

function renderWhere(): { sql: string; params: unknown[] } {
  const query = new PgDialect().sqlToQuery(updateWhere.value as never);
  return { sql: query.sql.toLowerCase(), params: query.params };
}

describe("attachVersionToUnassignedLlmUsage", () => {
  beforeEach(() => {
    updateWhere.value = undefined;
    returningRows.value = [];
  });

  it("lets an exact claim-key retry attach early rows even after a later verifier row was versioned", async () => {
    // First attribution only saw the verifier row; the earlier provider rows
    // arrived late and are still unversioned when the settlement retry runs.
    // The global MAX(versioned.created_at) cutoff would incorrectly reject
    // those earlier rows even though all three rows share this exact request key.
    returningRows.value = [{ id: "provider-early-1" }, { id: "provider-early-2" }];

    await expect(
      attachVersionToUnassignedLlmUsage("chat-1", "version-1", {
        claimKey: "request-claim-1",
      }),
    ).resolves.toBe(2);

    const { sql, params } = renderWhere();
    expect(sql).toContain('version_id" is null');
    expect(sql).toContain("->> 'claimkey'");
    expect(params).toContain("request-claim-1");
    expect(sql).not.toContain("max(prior.created_at)");
  });

  it("keeps the prior-version cutoff for legacy attribution without a claim key", async () => {
    await attachVersionToUnassignedLlmUsage("chat-1", "version-2");

    const { sql } = renderWhere();
    expect(sql).toContain("max(prior.created_at)");
    expect(sql).not.toContain("->> 'claimkey'");
  });

  it("keeps parallel exact runs isolated by claim key", async () => {
    await attachVersionToUnassignedLlmUsage("chat-1", "version-a", {
      claimKey: "parallel-a",
    });

    const { sql, params } = renderWhere();
    expect(sql).toContain("->> 'claimkey'");
    expect(params).toContain("parallel-a");
    expect(params).not.toContain("parallel-b");
  });
});

describe("sumChatImageCostMicroUsd (BILD 2)", () => {
  it("sums the site's image rows only, paid failures included", async () => {
    returningRows.value = [{ total: "84000" } as never];
    await expect(sumChatImageCostMicroUsd("chat-1")).resolves.toBe(84_000);
    const { sql, params } = renderWhere();
    expect(params).toEqual(["chat-1", "image"]);
    expect(sql).toContain('"llm_usage"."chat_id" = $1');
    expect(sql).toContain('"llm_usage"."phase" = $2');
    expect(sql).not.toContain('"ok"');
    returningRows.value = [];
    await expect(sumChatImageCostMicroUsd("chat-1")).resolves.toBe(0);
  });
});

describe("hasRecordedBriefUsageClaim", () => {
  it("requires an actual fresh brief row for the exact owner and request, not merely a drained write", async () => {
    returningRows.value = [];
    await expect(hasRecordedBriefUsageClaim("owner-1", "brief-claim")).resolves.toBe(false);
    const { sql, params } = renderWhere();
    expect(params).toEqual(expect.arrayContaining(["owner-1", "brief", "brief-claim"]));
    expect(sql).toContain('"llm_usage"."user_id"');
    expect(sql).toContain("->> 'claimkey'");
    expect(sql).toContain('"llm_usage"."chat_id" is null');
    expect(sql).toContain('"llm_usage"."version_id" is null');
    returningRows.value = [{ id: "brief-row" }];
    await expect(hasRecordedBriefUsageClaim("owner-1", "brief-claim")).resolves.toBe(true);
  });
});
