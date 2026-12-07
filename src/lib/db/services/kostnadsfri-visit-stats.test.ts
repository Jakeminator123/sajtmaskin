import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const limit = vi.hoisted(() => vi.fn());
const join = vi.hoisted(() => vi.fn());
const where = vi.hoisted(() => vi.fn());
vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("@/lib/db/client", () => {
  const select = {
    from: () => select,
    leftJoin: (table: unknown, condition: SQL) => { join(table, condition); return select; },
    where: (condition: SQL) => { where(condition); return select; },
    orderBy: () => select,
    limit,
  };
  return { db: { select: () => select } };
});

import { getKostnadsfriVisitStats } from "./kostnadsfri";
import { kostnadsfriMailEvents } from "@/lib/db/schema";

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

  it("reconciles earlier reported clicks on reread and keeps unlinked diagnostics outside the SMTP cohort", async () => {
    const id = "b".repeat(32);
    const event = {
      path: "/kostnadsfri/kafe-ab/snabbvisning", referrer: `kostnadsfri-klick/rent/${id}`, acceptedVariant: null,
      created_at: new Date("2026-11-30T07:00:00Z"),
    };
    // The mocked rows below represent one click before and after the mail registration is accepted.
    limit.mockResolvedValueOnce([event]).mockResolvedValueOnce([
      { ...event, acceptedVariant: "animated" },
      { ...event, path: "/kostnadsfri/annat-ab/snabbvisning" },
      { ...event, referrer: null },
      { ...event, path: "/kostnadsfri/kafe-ab/wizard", acceptedVariant: "animated" },
    ]);
    const previous = await getKostnadsfriVisitStats(90);
    expect(previous.recent[0].mail).toEqual({ messageId: id, variant: "text", status: "reported" });
    expect(previous.perSlug[0].quickByMail.reported.views).toBe(1);
    const current = await getKostnadsfriVisitStats(90);
    expect(current.recent.map((row) => row.mail)).toEqual([
      { messageId: id, variant: "animated", status: "confirmed" },
      { messageId: id, variant: "text", status: "reported" },
      null, null,
    ]);
    const counts = current.perSlug.find((row) => row.slug === "kafe-ab")!;
    expect([counts.quick.views, counts.quickByMail.confirmed.views, counts.quickByMail.reported.views, counts.quickByMail.unattributed.views])
      .toEqual([2, 1, 0, 1]);
    const mailJoin = join.mock.calls.find(([table]) => table === kostnadsfriMailEvents)!;
    const compiled = new PgDialect().sqlToQuery(mailJoin[1] as SQL);
    expect(compiled.sql).toContain('"kostnadsfri_mail_events"."message_id" = lower(split_part("page_views"."referrer"');
    expect(compiled.sql).toContain('"kostnadsfri_mail_events"."slug" = split_part("page_views"."path"');
    expect(compiled.sql).toContain('"kostnadsfri_mail_events"."outcome" = ');
    expect(compiled.params).toContain("accepted");
  });

  it("keeps direct-link step rows out of the capped read so the legacy numbers mean what they meant", async () => {
    limit.mockResolvedValueOnce([]);
    await getKostnadsfriVisitStats(90);
    const compiled = new PgDialect().sqlToQuery(where.mock.calls.at(-1)![0] as SQL);
    expect(compiled.sql).toContain(`split_part("page_views"."path", '/', 4) not in`);
    expect(compiled.params).toEqual(expect.arrayContaining(["/kostnadsfri/%", "alina", "bygge", "byggstart", "fraga3-hoppad"]));
  });
});
