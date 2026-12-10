import { describe, expect, it, vi } from "vitest";
import { serviceTierPriceFactor } from "@/lib/billing/model-cost";

vi.mock("../../../config/ai_models/manifest.json", async (importOriginal) => {
  const actual = await importOriginal<{ default: { workloads: Array<Record<string, unknown>> } }>();
  return {
    default: {
      ...actual.default,
      workloads: actual.default.workloads.map((workload) =>
        workload.id === "qa_short_circuit" ? { ...workload, serviceTier: "priority" } : workload,
      ),
    },
  };
});

const { getServiceTierOverview } = await import("./service-tier-overview");

describe("getServiceTierOverview", () => {
  it("shows standard by default, the manifest tier with its price and skips untiered calls", () => {
    const overview = getServiceTierOverview({});
    const byId = new Map(overview.rows.map((row) => [row.id, row]));

    expect(overview.envTier).toBeNull();
    expect(byId.get("domain_suggestions")).toMatchObject({
      tier: "default",
      source: "standard",
      priceFactor: 1,
    });
    expect(byId.get("qa_short_circuit")).toMatchObject({
      tier: "priority",
      source: "manifest",
      priceFactor: 2,
    });
    expect(byId.has("runtime_embeddings_query")).toBe(false);
    expect(byId.has("transcribe")).toBe(false);
  });

  it("reports the env override on every row", () => {
    const overview = getServiceTierOverview({ OPENAI_SERVICE_TIER: "default" });

    expect(overview.envTier).toBe("default");
    expect(overview.rows.every((row) => row.source === "env" && row.tier === "default")).toBe(true);
  });
});

describe("serviceTierPriceFactor", () => {
  it("reads the factor from pricing.json and knows nothing about auto", () => {
    expect(serviceTierPriceFactor("openai/gpt-6.2-sol", "priority")).toBe(2);
    expect(serviceTierPriceFactor("gpt-6.2-astra", "fast")).toBe(2);
    expect(serviceTierPriceFactor("gpt-6.2-sol", "default")).toBe(1);
    expect(serviceTierPriceFactor("gpt-6.2-sol", "auto")).toBeNull();
    expect(serviceTierPriceFactor("gpt-6.2-sol", "flex")).toBeNull();
  });
});
