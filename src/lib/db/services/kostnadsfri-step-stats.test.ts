// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import type { KostnadsfriQuickBuilderStats } from "@/lib/kostnadsfri/mail-register-contract";
import {
  buildKostnadsfriStepFunnel,
  getKostnadsfriAccountSavedBySlug,
  getKostnadsfriRegisterSteps,
  getKostnadsfriStepFunnel,
  readDirectLinkMailIds,
  readKostnadsfriStepFacts,
} from "./kostnadsfri-step-stats";

const sqlite = new DatabaseSync(":memory:");
// Postgres split_part: 1-based, '' past the end.
sqlite.function("split_part", (value, delimiter, index) =>
  String(value ?? "").split(String(delimiter))[Number(index) - 1] ?? "");
const read = vi.fn((query: string) => query);
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return { db: drizzle(async (query, params) => {
    read(query);
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    const bindings = Object.fromEntries(params.map((value, index) => [`$${index + 1}`, typeof value === "boolean" ? Number(value) : value]));
    return { rows: statement.all(bindings) };
  }) };
});

const A = "a".repeat(32); // text, first, direct link, in period
const B = "b".repeat(32); // animated, first, direct link, in period
const F = "f".repeat(32); // follow-up with a direct link
const O = "0".repeat(32); // first with a direct link, accepted before the period
const U = "c".repeat(32); // first, accepted, no direct link (classic mail)
const N = "e".repeat(32); // scheduled, never accepted
const ref = (id: string) => `kostnadsfri-klick/rent/${id}`;
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const trace = (mailId: string, variant = "rent") => ({ mailId, variant });

const marker = { version: 1, projectId: "p", chatId: "c", initialVersionId: "v", priorTextEdits: 0, expiresAt: 1 };
const pages = [
  { slug: "bolag", extra_data: { quickDemo: { mailTraces: { h1: trace(A), h2: trace(A), h3: trace(F), h4: trace(O) } }, quickBuilder: marker } },
  { slug: "bolag2", extra_data: { quickDemo: { mailTraces: { h5: trace(B, "animated") } } } },
  { slug: "klassisk", extra_data: { profile: {} } },
];

function insertView(path: string, referrer: string | null, createdAt: string) {
  sqlite.prepare("insert into page_views (path, referrer, created_at) values (?, ?, ?)").run(path, referrer, createdAt);
}

beforeEach(() => {
  read.mockReset();
  read.mockImplementation((query: string) => query);
  sqlite.exec(`
    drop table if exists page_views;
    drop table if exists kostnadsfri_mail_events;
    drop table if exists users;
    create table page_views (id integer primary key, path text, session_id text, user_id text, ip_address text,
      user_agent text, referrer text, created_at text);
    create table kostnadsfri_mail_events (message_id text primary key, slug text, step text, variant text,
      outcome text, smtp_accepted_at text);
    create table users (id text, email text, provider text);
  `);
  const mail = sqlite.prepare("insert into kostnadsfri_mail_events values (?, ?, ?, ?, ?, ?)");
  mail.run(A, "bolag", "first", "text", "accepted", daysAgo(10));
  mail.run(B, "bolag2", "first", "animated", "accepted", daysAgo(9));
  mail.run(F, "bolag", "follow", "text", "accepted", daysAgo(5));
  mail.run(O, "bolag", "first", "text", "accepted", daysAgo(120));
  mail.run(U, "klassisk", "first", "text", "accepted", daysAgo(8));
  mail.run(N, "bolag", "first", "text", "scheduled", null);
});
afterAll(() => sqlite.close());

describe("readKostnadsfriStepFacts", () => {
  it("collapses repeated rows for one mail and step into one fact with the first time", async () => {
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(1));
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(3));
    insertView("/kostnadsfri/bolag/alina", `kostnadsfri-klick/rent/${A.toUpperCase()}`, daysAgo(2));
    const { facts, complete } = await readKostnadsfriStepFacts({ days: 90 });
    expect(complete).toBe(true);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({ slug: "bolag", step: "alina", rows: 3, mail: { messageId: A, variant: "text", mailStep: "first" } });
    expect(Math.abs(facts[0].firstAt.getTime() - new Date(daysAgo(3)).getTime())).toBeLessThan(5_000);
  });

  it("gives mail=null for another slug's mail id, an unaccepted mail and a missing referrer", async () => {
    insertView("/kostnadsfri/bolag2/alina", ref(A), daysAgo(1));
    insertView("/kostnadsfri/bolag/bygge", ref(N), daysAgo(1));
    insertView("/kostnadsfri/bolag/byggstart", null, daysAgo(1));
    insertView("/kostnadsfri/bolag/fraga1-besvarad", "https://example.com/x", daysAgo(1));
    const { facts } = await readKostnadsfriStepFacts({ days: 90 });
    expect(facts).toHaveLength(4);
    expect(facts.every((fact) => fact.mail === null)).toBe(true);
  });

  it("treats a row written before the mail was accepted as unlinked", async () => {
    // The operator opens the prepared /q link 11 days ago; A is accepted 10 days ago.
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(11));
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(2));
    const { facts } = await readKostnadsfriStepFacts({ days: 90 });
    expect(facts.map((fact) => [fact.mail?.messageId ?? null, fact.rows])).toEqual([[A, 1], [null, 1]]);
    expect(Math.abs(facts[0].firstAt.getTime() - new Date(daysAgo(2)).getTime())).toBeLessThan(5_000);
  });

  it("ignores deeper paths, classic paths and quick events", async () => {
    for (const path of ["/kostnadsfri/bolag/alina/x", "/kostnadsfri/bolag", "/kostnadsfri/bolag/verifierad",
      "/kostnadsfri/bolag/snabbvisning", "/annat/bolag/alina", "/kostnadsfri/bolag/alinax"]) {
      insertView(path, ref(A), daysAgo(1));
    }
    expect((await readKostnadsfriStepFacts({ days: 90 })).facts).toEqual([]);
  });

  it("filters by window and slug and reports a hit cap as incomplete", async () => {
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(100));
    insertView("/kostnadsfri/bolag/bygge", ref(A), daysAgo(2));
    insertView("/kostnadsfri/bolag2/bygge", ref(B), daysAgo(1));
    expect((await readKostnadsfriStepFacts({ days: 90 })).facts.map((f) => `${f.slug}/${f.step}`))
      .toEqual(["bolag2/bygge", "bolag/bygge"]);
    expect((await readKostnadsfriStepFacts({ days: 90, slugs: ["bolag"] })).facts.map((f) => f.slug)).toEqual(["bolag"]);
    const capped = await readKostnadsfriStepFacts({ days: 90, limit: 1 });
    expect(capped).toMatchObject({ complete: false, facts: [{ slug: "bolag2" }] });
  });
});

describe("getKostnadsfriRegisterSteps", () => {
  it("lists each verified mail with the first time per step and counts unlinked rows", async () => {
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(3));
    insertView("/kostnadsfri/bolag/alina", ref(A), daysAgo(2));
    insertView("/kostnadsfri/bolag/bygge", ref(A), daysAgo(2));
    insertView("/kostnadsfri/bolag/alina", ref(F), daysAgo(1));
    insertView("/kostnadsfri/bolag/alina", null, daysAgo(1));
    insertView("/kostnadsfri/bolag/alina", null, daysAgo(1));
    const { bySlug, complete } = await getKostnadsfriRegisterSteps({ days: 90, slugs: ["bolag", "bolag2"] });
    expect(complete).toBe(true);
    const steps = bySlug.get("bolag")!;
    expect(steps.byMail.map((entry) => entry.messageId)).toEqual([A, F]);
    expect(steps.byMail[0]).toMatchObject({ variant: "text", mailStep: "first" });
    expect(Object.keys(steps.byMail[0].firstAt)).toEqual(["alina", "bygge"]);
    expect(steps.byMail[1]).toMatchObject({ mailStep: "follow" });
    expect(steps.unlinked).toEqual({ alina: 2 });
    expect(bySlug.has("bolag2")).toBe(false);
  });

  it("does not query for an empty page", async () => {
    expect(await getKostnadsfriRegisterSteps({ days: 90, slugs: [] })).toEqual({ bySlug: new Map(), complete: true });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("getKostnadsfriAccountSavedBySlug", () => {
  it("is true only for a claimed campaign account and false for every other requested slug", async () => {
    sqlite.prepare("insert into users values (?, ?, ?)").run("u1", kostnadsfriCampaignEmail("bolag"), "kostnadsfri_claimed");
    sqlite.prepare("insert into users values (?, ?, ?)").run("u2", kostnadsfriCampaignEmail("bolag2"), "kostnadsfri");
    const saved = await getKostnadsfriAccountSavedBySlug(["bolag", "bolag2", "saknas"]);
    expect([...saved]).toEqual([["bolag", true], ["bolag2", false], ["saknas", false]]);
  });
});

describe("readDirectLinkMailIds", () => {
  it("reads stored traces even when the proposal itself is expired, and drops malformed ones", () => {
    expect([...readDirectLinkMailIds({ quickDemo: { expiresAt: 1, mailTraces: {
      x: trace(A), y: trace(A), z: trace(B, "animated"), bad: trace("nope"), odd: trace(F, "text"), n: null,
    } } })]).toEqual([A, B]);
    for (const extra of [null, "x", {}, { quickDemo: null }, { quickDemo: { mailTraces: [trace(A)] } }]) {
      expect(readDirectLinkMailIds(extra).size).toBe(0);
    }
  });
});

describe("getKostnadsfriStepFunnel", () => {
  const checkedAt = "2026-12-07T10:00:00.000Z";
  const builders = (bolag: KostnadsfriQuickBuilderStats | null) =>
    new Map<string, KostnadsfriQuickBuilderStats | null>([
      ["bolag", bolag], ["bolag2", null], ["klassisk", { activated: false, completedEdits: 0, mailMessageId: null }],
    ]);

  function seedJourneys() {
    for (const [path, id, days] of [
      ["alina", A, 4], ["alina", A, 3], ["fraga1-besvarad", A, 3], ["fraga2-hoppad", A, 3], ["fraga3-besvarad", A, 3],
      ["bygge", A, 3], ["byggstart", A, 3],
      ["alina", F, 2], ["alina", O, 2],
    ] as const) insertView(`/kostnadsfri/bolag/${path}`, ref(id), daysAgo(days));
    for (const path of ["alina", "fraga1-hoppad", "fraga2-hoppad", "fraga3-hoppad", "bygge"]) {
      insertView(`/kostnadsfri/bolag2/${path}`, ref(B), daysAgo(2));
    }
    insertView("/kostnadsfri/klassisk/alina", ref(U), daysAgo(2));
    insertView("/kostnadsfri/klassisk/alina", null, daysAgo(2));
    insertView("/kostnadsfri/klassisk/alina", null, daysAgo(1));
    insertView("/kostnadsfri/bolag/alina", null, daysAgo(1));
    // Jocke's classic path leaves its own rows; they never enter the step read.
    insertView("/kostnadsfri/klassisk", null, daysAgo(2));
    insertView("/kostnadsfri/klassisk/verifierad", null, daysAgo(2));
  }

  it("counts distinct cohort mails per step and variant and keeps the rest outside the cohort", async () => {
    seedJourneys();
    sqlite.prepare("insert into users values (?, ?, ?)").run("u1", kostnadsfriCampaignEmail("bolag"), "kostnadsfri_claimed");
    const funnel = await getKostnadsfriStepFunnel({
      days: 90, pages, checkedAt, quickBuilders: builders({ activated: true, completedEdits: 2, mailMessageId: A }),
    });
    expect(funnel).toMatchObject({ available: true, complete: true, windowDays: 90, checkedAt });
    expect(funnel.groups.map((group) => group.variant)).toEqual(["all", "text", "animated"]);
    const [all, text, animated] = funnel.groups;
    expect(all.counts).toEqual({
      accepted: 2, opened: 2, answered: 1, pressedBuild: 2, buildStarted: 1,
      firstBuildDone: 1, changedAgain: 1, accountSaved: 1,
    });
    expect(text.counts).toEqual({
      accepted: 1, opened: 1, answered: 1, pressedBuild: 1, buildStarted: 1,
      firstBuildDone: 1, changedAgain: 1, accountSaved: 1,
    });
    expect(animated.counts).toEqual({
      accepted: 1, opened: 1, answered: 0, pressedBuild: 1, buildStarted: 0,
      firstBuildDone: 0, changedAgain: 0, accountSaved: 0,
    });
    expect([all.buildFactsUnknown, text.buildFactsUnknown, animated.buildFactsUnknown]).toEqual([1, 0, 1]);
    expect(all.questions).toEqual([
      { position: 1, answered: 1, skipped: 1 },
      { position: 2, answered: 0, skipped: 2 },
      { position: 3, answered: 1, skipped: 1 },
    ]);
    // F (follow-up), O (before the period) and U (no direct link) are verified but outside the cohort.
    expect(funnel.outsideCohort).toEqual({
      alina: 3, "fraga1-besvarad": 0, "fraga1-hoppad": 0, "fraga2-besvarad": 0, "fraga2-hoppad": 0,
      "fraga3-besvarad": 0, "fraga3-hoppad": 0, bygge: 0, byggstart: 0,
    });
    // Rows without a mail id count per invitation: klassisk (twice) and bolag.
    expect(funnel.unlinked).toMatchObject({ alina: 2, bygge: 0 });
  });

  it("keeps all three groups with zeros when nothing happened", async () => {
    const funnel = await getKostnadsfriStepFunnel({ days: 90, pages: [], checkedAt, quickBuilders: new Map() });
    expect(funnel.groups.map((group) => [group.variant, group.counts.accepted, group.counts.accountSaved]))
      .toEqual([["all", 0, 0], ["text", 0, 0], ["animated", 0, 0]]);
    expect(funnel.groups[0].questions.map((q) => q.position)).toEqual([1, 2, 3]);
    expect(read.mock.calls.some(([query]) => query.includes('"users"'))).toBe(false);
  });

  it("attributes the build steps through activationMailId when the SMTP binding is missing", async () => {
    seedJourneys();
    const viaMarker = { ...pages[0], extra_data: { ...pages[0].extra_data, quickBuilder: { ...marker, activationMailId: A } } };
    const run = (qb: KostnadsfriQuickBuilderStats | null, page: { slug: string; extra_data: unknown } = viaMarker) =>
      getKostnadsfriStepFunnel({ days: 90, pages: [page, pages[1]], checkedAt, quickBuilders: builders(qb) });
    const first = await run({ activated: true, completedEdits: 1, mailMessageId: null });
    expect(first.groups[0].counts).toMatchObject({ firstBuildDone: 1, changedAgain: 0, accountSaved: 0 });
    const otherMail = await run({ activated: true, completedEdits: 3, mailMessageId: F });
    expect(otherMail.groups[0].counts).toMatchObject({ firstBuildDone: 0, changedAgain: 0 });
    const noAttribution = await run({ activated: true, completedEdits: 3, mailMessageId: null }, pages[0]);
    expect(noAttribution.groups[0].counts).toMatchObject({ firstBuildDone: 0, changedAgain: 0 });
    const unknown = await run(null);
    expect(unknown.groups[0]).toMatchObject({ buildFactsUnknown: 2, counts: { firstBuildDone: 0 } });
  });

  it("keeps a build without step rows out of the build steps and reports it on its own", async () => {
    // A recipient who built through the older flow, before the step rows existed.
    sqlite.prepare("insert into users values (?, ?, ?)").run("u1", kostnadsfriCampaignEmail("bolag"), "kostnadsfri_claimed");
    const funnel = await getKostnadsfriStepFunnel({
      days: 90, pages, checkedAt, quickBuilders: builders({ activated: true, completedEdits: 2, mailMessageId: A }),
    });
    expect(funnel.groups[0].counts).toEqual({
      accepted: 2, opened: 0, answered: 0, pressedBuild: 0, buildStarted: 0,
      firstBuildDone: 0, changedAgain: 0, accountSaved: 0,
    });
    expect(funnel.groups.map((group) => group.builtWithoutSteps)).toEqual([1, 1, 0]);
  });

  it("reports accountSaved as unknown when the users read fails and keeps the rest", async () => {
    seedJourneys();
    read.mockImplementation((query: string) => {
      if (query.includes('from "users"')) throw new Error("users unavailable");
      return query;
    });
    const funnel = await getKostnadsfriStepFunnel({
      days: 90, pages, checkedAt, quickBuilders: builders({ activated: true, completedEdits: 1, mailMessageId: A }),
    });
    expect(funnel.available).toBe(true);
    expect(funnel.groups.map((group) => group.counts.accountSaved)).toEqual([null, null, null]);
    expect(funnel.groups[0].counts).toMatchObject({ accepted: 2, firstBuildDone: 1 });
  });

  it.each(['from "page_views"', 'from "kostnadsfri_mail_events"'])(
    "is unavailable instead of zero when a source read fails: %s",
    async (source) => {
      read.mockImplementation((query: string) => {
        if (query.includes(source)) throw new Error("unavailable");
        return query;
      });
      expect(await getKostnadsfriStepFunnel({ days: 30, pages, checkedAt, quickBuilders: new Map() })).toEqual({
        available: false, complete: false, windowDays: 30, checkedAt, groups: [], outsideCohort: null, unlinked: null,
      });
    },
  );

  it("passes a capped step read on as incomplete", () => {
    const funnel = buildKostnadsfriStepFunnel({
      days: 90, checkedAt, facts: [], complete: false, acceptedFirstMails: [], pages: [],
      quickBuilders: new Map(), claimedBySlug: new Map(),
    });
    expect(funnel).toMatchObject({ available: true, complete: false });
  });
});
