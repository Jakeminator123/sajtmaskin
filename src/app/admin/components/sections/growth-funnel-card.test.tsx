import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminGrowthStats, FunnelBySegment } from "@/lib/db/services/admin-growth-stats";
import { GrowthFunnelCard, formatFunnelStep } from "./growth-funnel-card";

afterEach(cleanup);

const zero = { accounts: 0, built: 0, builtTwice: 0, usedFreeBuild: 0, purchased: 0 };
const segments = (voluntaryAccounts: number): FunnelBySegment => ({
  voluntary: { accounts: voluntaryAccounts, built: 2, builtTwice: 1, usedFreeBuild: 2, purchased: 1 },
  campaign: { accounts: 4, built: 4, builtTwice: 3, usedFreeBuild: 4, purchased: 0 },
});

function stats(): AdminGrowthStats {
  const accounts = { all: 0, voluntary: 0, campaignUnclaimed: 0, campaignClaimed: 0 };
  const downloads = { total: 0, zip: 0, github: 0, quickDemo: 0, accounts: 0 };
  return {
    generatedAt: "2026-12-07T12:00:00.000Z",
    accounts: { total: accounts, periods: { day: accounts, week: accounts, month: accounts } },
    downloads: { periods: { day: downloads, week: downloads, month: downloads }, trackedSince: null },
    funnel: {
      total: segments(3),
      periods: {
        day: { voluntary: zero, campaign: zero },
        week: segments(3),
        month: segments(3),
      },
      excludedAccounts: 2,
    },
  };
}

function cells(label: string, index: number): string[] {
  const row = screen.getAllByText(label)[index]!.closest("tr")!;
  return within(row).getAllByRole("cell").map((cell) => cell.textContent ?? "");
}

describe("H26: GrowthFunnelCard", () => {
  it("shows each step as count and share of the cohort, per account group", () => {
    render(<GrowthFunnelCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    expect(cells("Konton", 0)).toEqual(["Konton", "3", "0", "3", "3"]);
    expect(cells("Byggt minst en gång", 0)).toEqual([
      "Byggt minst en gång", "2 (67 %)", "0", "2 (67 %)", "2 (67 %)",
    ]);
    expect(cells("Köpt credits minst en gång", 0)[1]).toBe("1 (33 %)");
    // Kampanjkontona står i en egen grupp under de frivilliga.
    expect(cells("Byggt minst en gång", 1)[1]).toBe("4 (100 %)");
    expect(cells("Köpt credits minst en gång", 1)[1]).toBe("0 (0 %)");
  });

  // H25: en gratisversion kan vara en ändring, till exempel den första efter
  // en import, så raden får inte kalla den ett bygge.
  it("calls the free step a free version, since it can be a change and not a build", () => {
    render(<GrowthFunnelCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    expect(cells("Fått minst en version gratis", 0)[1]).toBe("2 (67 %)");
    expect(cells("Fått minst en version gratis", 1)[1]).toBe("4 (100 %)");
    expect(screen.queryByText("Fått ett bygge gratis")).toBeNull();
    expect(
      screen.getByText(/gratis betyder en av kontots gratisversioner eller kampanjens/),
    ).toBeTruthy();
    expect(screen.queryByText(/kontots gratisbygge/)).toBeNull();
  });

  it("says the periods are cohorts and that admin and test accounts are left out", () => {
    render(<GrowthFunnelCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    expect(screen.getByText(/Kohort: varje kolumn räknar konton skapade i perioden/)).toBeTruthy();
    expect(screen.getByText("Skapade senaste 7 dagarna")).toBeTruthy();
    expect(screen.getByText(/Admin- och testkonton räknas inte \(2 st\)/)).toBeTruthy();
  });

  it("shows a bare count when the cohort is empty instead of dividing by zero", () => {
    expect(formatFunnelStep(0, 0)).toBe("0");
    expect(formatFunnelStep(1, 3)).toBe("1 (33 %)");
  });
});
