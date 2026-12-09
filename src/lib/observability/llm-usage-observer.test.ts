import { afterEach, describe, expect, it, vi } from "vitest";

const createLlmUsageRecord = vi.hoisted(() => vi.fn());

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ dbConfigured: true }));
vi.mock("@/lib/db/services/llm-usage", () => ({ createLlmUsageRecord }));

const { observeLlmUsage, recordLlmUsageAsync } = await import("./llm-usage");

const ENV_KEYS = ["POSTGRES_URL", "POSTGRES_URL_NON_POOLING", "STORAGE_POSTGRES_URL", "STORAGE_POSTGRES_URL_NON_POOLING", "DATABASE_URL"];

describe("observeLlmUsage", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    createLlmUsageRecord.mockReset();
  });

  it("ser varje byggd rad utan databas och avregistreras", async () => {
    for (const key of ENV_KEYS) vi.stubEnv(key, "");
    const seen: unknown[] = [];
    const stop = observeLlmUsage((record) => seen.push(record));
    await recordLlmUsageAsync({ phase: "brief", workload: "customer_intent", model: "openai/gpt-6.2-sol",
      usage: { inputTokens: 100, outputTokens: 20 }, durationMs: 12 });
    stop();
    await recordLlmUsageAsync({ phase: "brief", model: "openai/gpt-6.2-sol", usage: { inputTokens: 1 } });
    expect(seen).toEqual([expect.objectContaining({
      phase: "brief", workload: "customer_intent", model: "gpt-6.2-sol", provider: "openai",
      inputTokens: 100, outputTokens: 20, durationMs: 12,
    })]);
    expect(createLlmUsageRecord).not.toHaveBeenCalled();
  });

  it("hoppar över tomma rader och låter en trasig lyssnare inte stoppa nästa", async () => {
    for (const key of ENV_KEYS) vi.stubEnv(key, "");
    const seen: string[] = [];
    const stopBroken = observeLlmUsage(() => {
      throw new Error("trasig");
    });
    const stop = observeLlmUsage((record) => seen.push(record.phase));
    await recordLlmUsageAsync({ phase: "brief", model: "openai/gpt-6.2-sol", usage: {} });
    await expect(recordLlmUsageAsync({ phase: "codegen", model: "openai/gpt-6.2-sol", usage: { outputTokens: 3 } }))
      .resolves.toBeUndefined();
    stopBroken();
    stop();
    expect(seen).toEqual(["codegen"]);
  });
});
