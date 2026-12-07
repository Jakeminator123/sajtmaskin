import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";

const accountRows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));
const downloadRow = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const firstDownload = vi.hoisted(() => ({ value: null as Date | null }));
const downloadWhere = vi.hoisted(() => ({ value: null as SQL | null }));
const funnelRows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));
const funnelQuery = vi.hoisted(() => ({ value: null as SQL | null }));
const privilegedEmails = vi.hoisted(() => ({ value: [] as string[] }));

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("./users", () => ({ privilegedAccountEmails: () => privilegedEmails.value }));
vi.mock("@/lib/db/client", async () => {
  const { pageViews, users } = await import("@/lib/db/schema");
  return {
    db: {
      execute: async (query: SQL) => {
        funnelQuery.value = query;
        return { rows: funnelRows.value };
      },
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
const { accountOriginForProvider, getAdminGrowthStats, privilegedAccountSql } = await import(
  "./admin-growth-stats"
);

function resetState() {
  accountRows.value = [];
  downloadRow.value = {};
  firstDownload.value = null;
  downloadWhere.value = null;
  funnelRows.value = [];
  funnelQuery.value = null;
  privilegedEmails.value = [];
}

describe("H17: getAdminGrowthStats", () => {
  beforeEach(resetState);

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

const zeroFunnel = { accounts: 0, built: 0, builtTwice: 0, usedFreeBuild: 0, purchased: 0 };

describe("H26: funnel from account to purchase", () => {
  beforeEach(resetState);

  it("reports zero at every step and no excluded accounts when nothing exists", async () => {
    const stats = await getAdminGrowthStats(new Date("2026-12-07T12:00:00Z"));

    const empty = { voluntary: zeroFunnel, campaign: zeroFunnel };
    expect(stats.funnel).toEqual({
      total: empty,
      periods: { day: empty, week: empty, month: empty },
      excludedAccounts: 0,
    });
  });

  it("counts an account that built, changed, used the free build and bought at every step of its cohort", async () => {
    funnelRows.value = [
      // Byggt två versioner, första gratis, och köpt: skapat senaste veckan.
      { provider: "email", privileged: false, versions: 2, usedFree: true, purchased: true, total: 1, day: 0, week: 1, month: 1 },
      // Registrerat men aldrig byggt: skapat senaste dygnet.
      { provider: "google", privileged: false, versions: 0, usedFree: false, purchased: false, total: "1", day: 1, week: 1, month: 1 },
      // Byggt en gång och köpt utan gratisbygge, äldre än 30 dagar.
      { provider: null, privileged: "f", versions: 1, usedFree: false, purchased: "t", total: 1, day: 0, week: 0, month: 0 },
    ];

    const stats = await getAdminGrowthStats(new Date("2026-12-07T12:00:00Z"));

    expect(stats.funnel.total.voluntary).toEqual({
      accounts: 3, built: 2, builtTwice: 1, usedFreeBuild: 1, purchased: 2,
    });
    expect(stats.funnel.periods.week.voluntary).toEqual({
      accounts: 2, built: 1, builtTwice: 1, usedFreeBuild: 1, purchased: 1,
    });
    expect(stats.funnel.periods.day.voluntary).toEqual({ ...zeroFunnel, accounts: 1 });
    expect(stats.funnel.total.campaign).toEqual(zeroFunnel);
  });

  it("leaves admin and test accounts out of every step and says how many", async () => {
    privilegedEmails.value = ["admin@example.test", "test@example.test"];
    funnelRows.value = [
      { provider: "email", privileged: true, versions: 2, usedFree: false, purchased: true, total: 2, day: 1, week: 2, month: 2 },
      { provider: "email", privileged: false, versions: 1, usedFree: true, purchased: false, total: 1, day: 1, week: 1, month: 1 },
    ];

    const stats = await getAdminGrowthStats(new Date("2026-12-07T12:00:00Z"));

    expect(stats.funnel.excludedAccounts).toBe(2);
    expect(stats.funnel.total.voluntary).toEqual({
      accounts: 1, built: 1, builtTwice: 0, usedFreeBuild: 1, purchased: 0,
    });
    expect(stats.funnel.periods.day.voluntary.purchased).toBe(0);

    const compiled = new PgDialect().sqlToQuery(funnelQuery.value!);
    expect(compiled.sql).toContain("lower(btrim(u.email)) in ($1, $2)");
    expect(compiled.params.slice(0, 2)).toEqual(["admin@example.test", "test@example.test"]);
    expect(compiled.sql).toContain("FROM generation_billings");
    expect(compiled.sql).toContain("type = 'purchase'");
    expect(compiled.sql).toMatch(/GROUP BY 1, 2, 3, 4, 5/);
    expect(JSON.stringify(stats)).not.toContain("@");
  });

  it("keeps Kostnadsfri campaign accounts, saved and unsaved, apart from voluntary accounts", async () => {
    funnelRows.value = [
      { provider: "kostnadsfri", privileged: false, versions: 2, usedFree: true, purchased: false, total: 4, day: 1, week: 2, month: 4 },
      { provider: "kostnadsfri_claimed", privileged: false, versions: 1, usedFree: true, purchased: false, total: 1, day: 0, week: 1, month: 1 },
    ];

    const stats = await getAdminGrowthStats(new Date("2026-12-07T12:00:00Z"));

    expect(stats.funnel.total.campaign).toEqual({
      accounts: 5, built: 5, builtTwice: 4, usedFreeBuild: 5, purchased: 0,
    });
    expect(stats.funnel.total.voluntary).toEqual(zeroFunnel);
  });

  it("matches no account when no admin or test address is configured", () => {
    privilegedEmails.value = [];
    const compiled = new PgDialect().sqlToQuery(privilegedAccountSql(sql`u.email`));
    expect(compiled.sql).toBe("false");
    expect(compiled.params).toEqual([]);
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
