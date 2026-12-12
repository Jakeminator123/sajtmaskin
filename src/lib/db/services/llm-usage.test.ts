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
import { IMAGE_GENERATION_SERVICE_TIER } from "@/lib/media/image-generation-provider";
import {
  buildLlmUsageRecord,
  observeLlmUsage,
  runWithLlmUsageContext,
  type RecordLlmUsageInput,
} from "@/lib/observability/llm-usage";
import { recordOpenClawChatTurn, type OpenClawChatTurn } from "@/lib/openclaw/gateway-usage";
import { OPENCLAW_GUEST_ROUTE } from "@/lib/openclaw/model-routing";
import { buildGenerationQuote } from "./generation-billing";
import {
  attachChatToUnassignedLlmUsage,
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

describe("the cost journal for Alina's turns and the opening image (K2, K6)", () => {
  // gpt-6.2-sol, Alina's light lane: standard $2 in / $10 out, Fast $4 / $20
  // per million. 100k in + 10k out: standard $0.30, Fast $0.60.
  const gatewayUsage = { prompt_tokens: 100_000, completion_tokens: 10_000, total_tokens: 110_000 };

  /** Writes an Alina turn the way the chat route does and returns the row it inserted. */
  async function alinaRow(turn: Partial<OpenClawChatTurn>): Promise<Record<string, unknown>> {
    let built: Parameters<typeof createLlmUsageRecord>[0] | undefined;
    const stop = observeLlmUsage((record) => { built = record; });
    try {
      recordOpenClawChatTurn(
        {
          route: OPENCLAW_GUEST_ROUTE,
          userId: "user_1",
          guest: false,
          fastMode: false,
          startedAt: Date.now(),
          ...turn,
        },
        { ok: true, observation: { usage: gatewayUsage, sawDone: true, sawError: false, end: "done" } },
      );
    } finally {
      stop();
    }
    if (!built) throw new Error("recordOpenClawChatTurn built no row");
    await createLlmUsageRecord(built);
    return { ...(insertedValues.value ?? {}) };
  }

  it("SM-174: freezes a turn on the Fast route at the Fast price", async () => {
    const fast = await alinaRow({ fastMode: true });
    expect(fast).toMatchObject({
      cost_microusd: 600_000,
      pricing_version: SERVED_TIER_PRICE_VERSION,
      meta: expect.objectContaining({
        priceTier: "priority",
        priceTierStatus: "priced",
        serviceTierSource: "fast_route",
      }),
    });
  });

  it("SM-174: leaves a standard-route turn unknown at the standard price, without guessing a tier", async () => {
    const standard = await alinaRow({ fastMode: false });
    expect(standard).toMatchObject({ cost_microusd: 300_000, pricing_version: MODEL_PRICE_VERSION });
    expect(standard.meta).toMatchObject({ priceTier: "unknown", priceTierStatus: "unknown" });
    expect(standard.meta).not.toHaveProperty("serviceTier");
    expect(standard.meta).not.toHaveProperty("serviceTierSource");
    expect(standard.cost_breakdown).not.toHaveProperty("priceTier");
  });

  it("SM-171: writes the chat, session and owner, and the version only in meta", async () => {
    const row = await alinaRow({
      userId: "guest:sess_1",
      guest: true,
      sessionId: "sess_1",
      chatId: "chat_1",
      projectId: "proj_1",
      versionId: "ver_1",
      conversationId: "alina-abc",
    });
    expect(row).toMatchObject({
      user_id: "guest:sess_1",
      session_id: "sess_1",
      chat_id: "chat_1",
      version_id: null,
      meta: expect.objectContaining({ projectId: "proj_1", versionId: "ver_1", conversationId: "alina-abc" }),
    });
  });

  it("SM-174: marks the opening image's Standard tier without changing its cost or the customer's charge", async () => {
    const image = {
      phase: "image",
      model: "gpt-image-2",
      priceModel: "gpt-image-2",
      usage: { inputTokens: 200, outputTokens: 1_372 },
      chatId: "chat_1",
      versionId: "ver_1",
    } satisfies RecordLlmUsageInput;
    const before = await recordedRow(image);
    const after = await recordedRow({ ...image, serviceTier: IMAGE_GENERATION_SERVICE_TIER });
    expect(before.meta).toMatchObject({ priceTierStatus: "unknown" });
    expect(after.meta).toMatchObject({ priceTier: "standard", priceTierStatus: "priced" });
    expect(after.cost_microusd).toBe(before.cost_microusd);
    expect(customerCharge([after])).toEqual(customerCharge([before]));
  });
});

describe("the shadow calls as our own cost (F30, K2)", () => {
  // gpt-6.2-sol: standard $2 in / $10 out per million; 100k in + 10k out = $0.30.
  const usage = { inputTokens: 100_000, outputTokens: 10_000 };
  const shadowCall = {
    phase: "shadow",
    workload: "customer_interpretation_shadow",
    model: "openai/gpt-6.2-sol",
    usage,
    customerBillable: false,
  } satisfies RecordLlmUsageInput;
  // The run's context once finalize has created the version: every row it writes gets the version.
  const runContext = { chatId: "chat_1", versionId: "ver_1", userId: "user_1", sessionId: "sess_1", claimKey: "req_1" };

  it("is written with its run, chat, session and owner, but without a version or a claim key", async () => {
    const row = await runWithLlmUsageContext(runContext, () => recordedRow(shadowCall));
    expect(row).toMatchObject({
      phase: "shadow",
      run_id: "req_1",
      chat_id: "chat_1",
      user_id: "user_1",
      session_id: "sess_1",
      version_id: null,
      cost_microusd: 300_000,
      meta: expect.objectContaining({ customerBillable: false }),
    });
    expect(row.meta).not.toHaveProperty("claimKey");
    expect(row.meta).not.toHaveProperty("costStatus");
  });

  it("never enters the version's settlement, which reads the rows with the version's id", async () => {
    const [build, shadow] = await runWithLlmUsageContext(runContext, async () => [
      await recordedRow({ phase: "codegen", model: "openai/gpt-6.2-sol", usage }),
      await recordedRow(shadowCall),
    ]);
    // generation-billing.ts settles `llm_usage` WHERE version_id = the version.
    const versionRows = [build, shadow].filter((row) => row.version_id === "ver_1");
    expect(versionRows).toEqual([build]);
    expect(customerCharge(versionRows)).toEqual(customerCharge([build]));
  });

  it.each([
    ["no token counts", { usage: undefined }],
    ["a failed call without usage", { usage: undefined, ok: false, errorCode: "TimeoutError" }],
    ["a model without a price", { model: "openai/no-such-model" }],
  ])("marks %s as unknown cost instead of zero", async (_name, patch) => {
    const row = await recordedRow({ ...shadowCall, ...patch });
    expect(row.cost_microusd).toBeNull();
    expect(row.meta).toMatchObject({ customerBillable: false, costStatus: "unknown" });
  });

  it("leaves the customer's rows as they were", async () => {
    const row = await runWithLlmUsageContext(runContext, () =>
      recordedRow({ phase: "codegen", model: "openai/gpt-6.2-sol", usage }));
    expect(row).toMatchObject({ version_id: "ver_1", meta: expect.objectContaining({ claimKey: "req_1" }) });
    expect(row.meta).not.toHaveProperty("customerBillable");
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

  // K2 (SM-171) and F30: Alina's turns and the shadow calls carry their chat
  // but must never enter a version's billing.
  it.each([undefined, "request-claim-1"])("never stamps a version on Alina's turns or shadow calls (claim key %s)", async (claimKey) => {
    await attachVersionToUnassignedLlmUsage("chat-1", "version-1", { claimKey });
    const { sql, params } = renderWhere();
    expect(sql).toContain(`"llm_usage"."phase" not in ('openclaw', 'shadow')`);
    expect(params).not.toContain("openclaw");
    expect(params).not.toContain("shadow");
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

describe("attachChatToUnassignedLlmUsage", () => {
  it("leaves Alina's turns to the chat the route verified (K2, SM-171), and the shadow rows as written (F30)", async () => {
    await attachChatToUnassignedLlmUsage("sess-1", "chat-1");
    const { sql } = renderWhere();
    expect(sql).toContain(`"llm_usage"."phase" not in ('openclaw', 'shadow')`);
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
