import { describe, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => vi.fn());
vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("@/lib/db/client", () => {
  const select = {
    from: () => select,
    leftJoin: () => select,
    where: () => select,
    orderBy: () => select,
    limit,
  };
  return { db: { select: () => select } };
});

import { getKostnadsfriVisitStats } from "./kostnadsfri";

describe("getKostnadsfriVisitStats", () => {
  it("counts demo events independently of classic visits, wizard steps and other invitations", async () => {
    const quickEvents = [
      "snabbvisning", "snabbvisning", "demokonto", "nedladdning", "demoonskemal", "demoandring", "demofel",
    ];
    const paths = [
      ...quickEvents.map((event) => `/kostnadsfri/demo-ab/${event}`),
      "/kostnadsfri/historik-ab", "/kostnadsfri/historik-ab", "/kostnadsfri/historik-ab/verifierad",
      "/kostnadsfri/historik-ab/wizard", "/kostnadsfri/historik-ab/konto", "/kostnadsfri/historik-ab/skapad",
    ];
    limit.mockResolvedValueOnce(paths.map((path) => ({
      path, session_id: "session-1", created_at: new Date("2026-11-30T07:00:00Z"),
    })));

    const stats = await getKostnadsfriVisitStats(90);
    expect(stats.perSlug.find((row) => row.slug === "demo-ab")).toMatchObject({
      visits: 0, uniqueVisitors: 0, verified: 0, wizardDone: 0, authShown: 0, started: 0,
      quick: { views: 2, accounts: 1, downloads: 1, requests: 1, edits: 1, errors: 1 },
    });
    expect(stats.perSlug.find((row) => row.slug === "historik-ab")).toMatchObject({
      visits: 2, uniqueVisitors: 1, verified: 1, wizardDone: 1, authShown: 1, started: 1,
      quick: { views: 0, accounts: 0, downloads: 0, requests: 0, edits: 0, errors: 0 },
    });
    expect(stats.recent.filter((row) => row.slug === "demo-ab").map((row) => row.event)).toEqual(quickEvents);
  });
});
