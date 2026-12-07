import { beforeEach, describe, expect, it, vi } from "vitest";

const tablesRead = vi.hoisted(() => ({ value: [] as unknown[] }));

vi.mock("@/lib/db/client", () => {
  const select = () => {
    const query = {
      from: (table: unknown) => {
        tablesRead.value.push(table);
        return query;
      },
      where: () => query,
      groupBy: () => query,
      orderBy: () => query,
      limit: () => query,
      then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve([{ count: 1 }]).then(resolve),
    };
    return query;
  };
  return { db: { select }, dbConfigured: true };
});
vi.mock("./shared", () => ({ assertDbConfigured: () => undefined }));

const { guestUsage } = await import("@/lib/db/schema");
const { getAnalyticsStats } = await import("./analytics");

describe("H26: getAnalyticsStats", () => {
  beforeEach(() => {
    tablesRead.value = [];
  });

  it("no longer reads the frozen guest_usage counters or returns them", async () => {
    const stats = await getAnalyticsStats(30);

    expect(tablesRead.value.length).toBeGreaterThan(0);
    expect(tablesRead.value).not.toContain(guestUsage);
    expect(stats).not.toHaveProperty("totalGenerations");
    expect(stats).not.toHaveProperty("totalRefines");
    expect(Object.values(stats.metricScopes)).not.toContain("all_time");
  });
});
