import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServiceTierOverview } from "@/lib/ai-models/service-tier-overview";

const resource = vi.hoisted(() => ({ data: null as ServiceTierOverview | null }));
vi.mock("../../lib/use-admin-resource", () => ({
  useAdminResource: () => ({
    data: resource.data,
    loading: false,
    error: null,
    status: 200,
    reload: vi.fn(),
  }),
}));

const { ServiceTierCard, formatPriceFactor } = await import("./service-tier-card");

afterEach(cleanup);

describe("ServiceTierCard", () => {
  it("shows each workload's tier, its price against standard and what sets it", () => {
    resource.data = {
      envTier: null,
      defaultTier: "default",
      rows: [
        { id: "qa_short_circuit", title: "Snabbsvar", model: "gpt-6.2-sol", tier: "priority", source: "manifest", priceFactor: 2 },
        { id: "live_review", title: "Live review", model: "gpt-6.2-astra", tier: "default", source: "standard", priceFactor: 1 },
      ],
    };
    render(<ServiceTierCard />);

    const fast = screen.getByText("qa_short_circuit").closest("tr")!;
    expect(within(fast).getByText("Fast")).toBeTruthy();
    expect(within(fast).getByText("2×")).toBeTruthy();
    expect(within(fast).getByText("manifestet")).toBeTruthy();
    const standard = screen.getByText("live_review").closest("tr")!;
    expect(within(standard).getByText("Standard")).toBeTruthy();
    expect(within(standard).getByText("1×")).toBeTruthy();
  });

  it("says when OPENAI_SERVICE_TIER overrides every row", () => {
    resource.data = { envTier: "priority", defaultTier: "default", rows: [] };
    render(<ServiceTierCard />);

    expect(screen.getByText(/OPENAI_SERVICE_TIER=priority styr alla anrop/)).toBeTruthy();
  });

  it("formats unknown prices honestly", () => {
    expect(formatPriceFactor({ tier: "auto", priceFactor: null })).toBe("okänt");
    expect(formatPriceFactor({ tier: "flex", priceFactor: null })).toBe("pris saknas");
    expect(formatPriceFactor({ tier: "priority", priceFactor: 2.5 })).toBe("2,5×");
  });
});
