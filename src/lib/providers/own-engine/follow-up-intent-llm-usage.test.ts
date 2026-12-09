import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateObject = vi.hoisted(() => vi.fn());
const insertValues = vi.hoisted(() => vi.fn((_row: unknown) => ({
  returning: async () => [{ chat_id: null, version_id: null }],
})));

// Replay provider responses and capture the insert without any DB or provider connection.
vi.mock("ai", () => ({ generateObject }));
vi.mock("@/lib/builder/direct-model", () => ({ createDirectModel: () => "test-model" }));
vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: { insert: () => ({ values: insertValues }) },
}));

import { MATCH_FOLLOW_UP_INTENT_ENV_KEY } from "@/lib/ai-models/load-manifest";
import { DB_ENV_VARS } from "@/lib/db/env";
import { flushPendingUsageWrites } from "@/lib/observability/llm-usage";
import { classifyFollowUpIntentWithStrategy } from "./follow-up-intent-router";

const MESSAGE = "Ändra rubriken till Hej från mätprovet";
const LABELS = { llmIntent: "capability-add", keywordIntent: "clear-refine" };
// The mocked response carries no service_tier, so the row says its tier is unknown.
const UNKNOWN_TIER = { priceTier: "unknown", priceTierStatus: "unknown", tierCostMicroUsd: expect.any(Number) };

describe("follow-up classifier usage insert", () => {
  beforeEach(() => {
    generateObject.mockReset();
    insertValues.mockClear();
    for (const key of DB_ENV_VARS) vi.stubEnv(key, undefined);
    vi.stubEnv("DATABASE_URL", "postgresql://test:test@127.0.0.1:1/fixture");
    vi.stubEnv("VERCEL_ENV", "preview");
  });

  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "", "small_llm", "keyword"])(
    "does not call or insert with the environment value %j",
    async (value) => {
      vi.stubEnv(MATCH_FOLLOW_UP_INTENT_ENV_KEY, value);
      expect(await classifyFollowUpIntentWithStrategy(MESSAGE)).toBe("clear-refine");
      await flushPendingUsageWrites();
      expect(generateObject).not.toHaveBeenCalled();
      expect(insertValues).not.toHaveBeenCalled();
    },
  );

  it.each([
    { usage: { inputTokens: 120, outputTokens: 4 }, input: 120, output: 4, tier: UNKNOWN_TIER },
    // No tokens: nothing to price, so no tier fields either.
    { usage: undefined, input: null, output: null, tier: {} },
  ])("inserts both labels once with provider usage $usage", async ({ usage, input, output, tier }) => {
    vi.stubEnv(MATCH_FOLLOW_UP_INTENT_ENV_KEY, "small-llm");
    generateObject.mockResolvedValueOnce({ object: { intent: LABELS.llmIntent }, usage });

    expect(await classifyFollowUpIntentWithStrategy(MESSAGE)).toBe(LABELS.llmIntent);
    await flushPendingUsageWrites();

    expect(generateObject).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      phase: "classifier",
      workload: "match_classifier",
      ok: true,
      meta: { ...LABELS, ...tier },
      input_tokens: input,
      output_tokens: output,
    }));
    expect(JSON.stringify(insertValues.mock.calls[0][0])).not.toContain(MESSAGE);
  });

  it("retains usage on an invalid reply as a single failed comparison", async () => {
    vi.stubEnv(MATCH_FOLLOW_UP_INTENT_ENV_KEY, "small-llm");
    const invalidLabel = "free text outside the intent enum";
    generateObject.mockResolvedValueOnce({
      object: { intent: invalidLabel },
      usage: { inputTokens: 120, outputTokens: 4 },
    });

    expect(await classifyFollowUpIntentWithStrategy(MESSAGE)).toBe(LABELS.keywordIntent);
    await flushPendingUsageWrites();

    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      ok: false,
      error_code: "UnexpectedFollowUpIntent",
      meta: { keywordIntent: LABELS.keywordIntent, ...UNKNOWN_TIER },
      input_tokens: 120,
      output_tokens: 4,
    }));
    expect(JSON.stringify(insertValues.mock.calls[0][0])).not.toContain(invalidLabel);
  });

  it("keeps the served tier when the reply has an invalid label", async () => {
    vi.stubEnv(MATCH_FOLLOW_UP_INTENT_ENV_KEY, "small-llm");
    generateObject.mockResolvedValueOnce({
      object: { intent: "not a label" },
      usage: { inputTokens: 120, outputTokens: 4 },
      providerMetadata: { openai: { serviceTier: "priority" } },
    });

    expect(await classifyFollowUpIntentWithStrategy(MESSAGE)).toBe(LABELS.keywordIntent);
    await flushPendingUsageWrites();

    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      ok: false,
      meta: expect.objectContaining({ serviceTier: "priority", priceTier: "priority", priceTierStatus: "priced" }),
    }));
  });

  it("records the keyword fallback and billed usage on a provider failure", async () => {
    vi.stubEnv(MATCH_FOLLOW_UP_INTENT_ENV_KEY, "small-llm");
    generateObject.mockRejectedValueOnce(Object.assign(new Error("unparseable response"), {
      name: "NoObjectGeneratedError",
      usage: { inputTokens: 90, outputTokens: 0 },
    }));

    expect(await classifyFollowUpIntentWithStrategy(MESSAGE)).toBe(LABELS.keywordIntent);
    await flushPendingUsageWrites();

    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      ok: false,
      error_code: "NoObjectGeneratedError",
      meta: { keywordIntent: LABELS.keywordIntent, ...UNKNOWN_TIER },
      input_tokens: 90,
      output_tokens: 0,
    }));
  });
});
