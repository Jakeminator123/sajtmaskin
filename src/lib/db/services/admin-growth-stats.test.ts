import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const accountRows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));
const downloadRow = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const firstDownload = vi.hoisted(() => ({ value: null as Date | null }));
const downloadWhere = vi.hoisted(() => ({ value: null as SQL | null }));

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("@/lib/db/client", async () => {
  const { pageViews, users } = await import("@/lib/db/schema");
  return {
    db: {
      select: (fields: Record<string, unknown>) => ({
        from: (table: unknown) => ({
          groupBy: async () => {
            if (table !== users) throw new Error("unexpected groupBy");
            return accountRows.value;
          },
          where: async (condition: SQL) => {
            if (table !== pageViews) throw new Error("unexpected where");
            if ("at" in fields) return [{ at: firstDownload.value }];
            downloadWhere.value = condition;
            return [downloadRow.value];
          },
        }),
      }),
    },
  };
});

const {
  QUICK_DEMO_DOWNLOAD_PATH_PATTERN,
  SITE_DOWNLOAD_EVENT_PATHS,
  isReservedSiteDownloadPath,
} = await import("@/lib/analytics/site-download-events");
const { isServerOnlyKostnadsfriPath } = await import("@/lib/kostnadsfri/analytics-paths");
const { accountOriginForProvider, getAdminGrowthStats } = await import("./admin-growth-stats");

describe("H17: getAdminGrowthStats", () => {
  beforeEach(() => {
    accountRows.value = [];
    downloadRow.value = {};
    firstDownload.value = null;
    downloadWhere.value = null;
  });

  it("splits accounts into voluntary and Kostnadsfri campaign accounts, saved and unsaved", async () => {
    accountRows.value = [
      { provider: "email", total: "10", day: 1, week: 2, month: 4 },
      { provider: "google", total: 5, day: 0, week: 1, month: 2 },
      { provider: null, total: 1, day: 0, week: 0, month: 0 },
      { provider: "kostnadsfri", total: 7, day: 2, week: 3, month: 6 },
      { provider: "kostnadsfri_claimed", total: 3, day: 0, week: 1, month: 3 },
    ];

    const stats = await getAdminGrowthStats(new Date("2026-12-06T12:00:00Z"));

    expect(stats.accounts.total).toEqual({
      all: 26, voluntary: 16, campaignUnclaimed: 7, campaignClaimed: 3,
    });
    expect(stats.accounts.periods).toEqual({
      day: { all: 3, voluntary: 1, campaignUnclaimed: 2, campaignClaimed: 0 },
      week: { all: 7, voluntary: 3, campaignUnclaimed: 3, campaignClaimed: 1 },
      month: { all: 15, voluntary: 6, campaignUnclaimed: 6, campaignClaimed: 3 },
    });
    expect(JSON.stringify(stats)).not.toContain("@");
  });

  it("counts downloads per kind and unique accounts, and says since when ZIP/GitHub are measured", async () => {
    downloadRow.value = {
      dayZip: 1, dayGithub: 0, dayQuickDemo: 1, dayAccounts: 1,
      weekZip: "3", weekGithub: 1, weekQuickDemo: 2, weekAccounts: 2,
      monthZip: 5, monthGithub: 2, monthQuickDemo: 4, monthAccounts: 4,
    };
    firstDownload.value = new Date("2026-12-07T08:00:00Z");

    const stats = await getAdminGrowthStats(new Date("2026-12-08T12:00:00Z"));

    expect(stats.downloads.periods).toEqual({
      day: { total: 2, zip: 1, github: 0, quickDemo: 1, accounts: 1 },
      week: { total: 6, zip: 3, github: 1, quickDemo: 2, accounts: 2 },
      month: { total: 11, zip: 5, github: 2, quickDemo: 4, accounts: 4 },
    });
    expect(stats.downloads.trackedSince).toBe("2026-12-07T08:00:00.000Z");

    const compiled = new PgDialect().sqlToQuery(downloadWhere.value!);
    expect(compiled.sql).toContain('"page_views"."created_at" >');
    expect(compiled.sql).toContain('"page_views"."path" ~');
    expect(compiled.params).toEqual(expect.arrayContaining([
      SITE_DOWNLOAD_EVENT_PATHS.zip, SITE_DOWNLOAD_EVENT_PATHS.github, QUICK_DEMO_DOWNLOAD_PATH_PATTERN,
    ]));
  });

  it("reports no measurement start before the first ZIP or GitHub download", async () => {
    const stats = await getAdminGrowthStats(new Date("2026-12-06T12:00:00Z"));

    expect(stats.downloads.trackedSince).toBeNull();
    expect(stats.downloads.periods.month).toEqual({
      total: 0, zip: 0, github: 0, quickDemo: 0, accounts: 0,
    });
  });
});

describe("H17: download event paths", () => {
  it("counts only paths the browser beacon may not write", () => {
    const quickDemo = new RegExp(QUICK_DEMO_DOWNLOAD_PATH_PATTERN);
    for (const path of ["/kostnadsfri/demo-ab/nedladdning", "/kostnadsfri/ABC/nedladdning"]) {
      expect(quickDemo.test(path)).toBe(true);
      expect(isServerOnlyKostnadsfriPath(path)).toBe(true);
    }
    for (const path of ["/kostnadsfri/a/b/nedladdning", "/kostnadsfri/demo-ab/nedladdning/", "/kostnadsfri//nedladdning"]) {
      expect(quickDemo.test(path)).toBe(false);
    }
    for (const path of Object.values(SITE_DOWNLOAD_EVENT_PATHS)) {
      expect(isReservedSiteDownloadPath(path)).toBe(true);
    }
    expect(isReservedSiteDownloadPath("/nedladdningar")).toBe(false);
  });

  it("classifies account origin from the provider", () => {
    expect(accountOriginForProvider("kostnadsfri")).toBe("campaignUnclaimed");
    expect(accountOriginForProvider("kostnadsfri_claimed")).toBe("campaignClaimed");
    expect(accountOriginForProvider("email")).toBe("voluntary");
    expect(accountOriginForProvider(null)).toBe("voluntary");
  });
});
