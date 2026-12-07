import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnalyticsStats } from "../types";

const stats: AnalyticsStats = {
  days: 30,
  totalPageViews: "120",
  uniqueVisitors: 40,
  totalUsers: 5,
  totalProjects: 3,
  metricScopes: {
    totalPageViews: "period",
    uniqueVisitors: "period",
    totalUsers: "period",
    totalProjects: "period",
  },
  recentPageViews: [],
  dailyViews: [],
  topReferrers: [],
};

vi.mock("../../lib/use-admin-resource", () => ({
  useAdminResource: () => ({ data: stats, loading: false, error: null, status: 200, reload: vi.fn() }),
}));

const { StatistikSection } = await import("./statistik-section");

afterEach(cleanup);

describe("H26: StatistikSection", () => {
  it("shows no frozen guest build or guest change counters", () => {
    render(<StatistikSection />);

    expect(screen.getByText("Nya konton")).toBeTruthy();
    expect(screen.queryByText("Gästbyggen")).toBeNull();
    expect(screen.queryByText("Gäständringar")).toBeNull();
    expect(screen.queryByText(/totalt sedan start/)).toBeNull();
    expect(screen.getByText(/Byggen, ändringar och köp per konto finns på Översikt/)).toBeTruthy();
  });
});
