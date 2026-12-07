import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGrowthStats } from "@/lib/db/services/admin-growth-stats";
import { GrowthStatsCard } from "./growth-stats-card";

afterEach(cleanup);

const counts = (all: number) => ({
  all,
  voluntary: all - 3,
  campaignUnclaimed: 2,
  campaignClaimed: 1,
});
const downloads = { total: 6, zip: 3, github: 1, quickDemo: 2, accounts: 2 };
const zeroFunnel = { accounts: 0, built: 0, builtTwice: 0, usedFreeBuild: 0, purchased: 0 };
const funnel = { voluntary: zeroFunnel, campaign: zeroFunnel };

function stats(trackedSince: string | null): AdminGrowthStats {
  return {
    generatedAt: "2026-12-06T12:00:00.000Z",
    accounts: { total: counts(1234), periods: { day: counts(4), week: counts(9), month: counts(30) } },
    downloads: { periods: { day: downloads, week: downloads, month: downloads }, trackedSince },
    funnel: { total: funnel, periods: { day: funnel, week: funnel, month: funnel }, excludedAccounts: 0 },
  };
}

describe("H17: GrowthStatsCard", () => {
  it("shows account origins and downloads as counts", () => {
    render(<GrowthStatsCard stats={stats("2026-12-06T08:00:00.000Z")} loading={false} error={null} onRetry={vi.fn()} />);

    const total = screen.getByText("Alla konton").closest("tr")!;
    expect(within(total).getAllByRole("cell").map((cell) => cell.textContent)).toEqual([
      "Alla konton", (1234).toLocaleString("sv-SE"), "4", "9", "30",
    ]);
    expect(screen.getByText("Kostnadsfri, osparade kampanjkonton")).toBeTruthy();
    expect(screen.getByText("Kostnadsfri, sparade kampanjkonton")).toBeTruthy();
    const unique = screen.getByText("Unika konton som laddat ner").closest("tr")!;
    expect(within(unique).getAllByText("2")).toHaveLength(3);
    expect(screen.getByText(/mäts sedan/)).toBeTruthy();
  });

  it("says ZIP and GitHub are not measured yet instead of showing a silent zero", () => {
    render(<GrowthStatsCard stats={stats(null)} loading={false} error={null} onRetry={vi.fn()} />);

    expect(screen.getByText(/mäts från och med nu; ingen nedladdning är registrerad ännu/)).toBeTruthy();
  });
});
