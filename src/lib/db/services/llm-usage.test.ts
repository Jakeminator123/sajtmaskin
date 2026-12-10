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
  attachVersionToUnassignedLlmUsage,
  createLlmUsageRecord,
  hasRecordedBriefUsageClaim,
  sumChatImageCostMicroUsd,
} from "./llm-usage";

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
