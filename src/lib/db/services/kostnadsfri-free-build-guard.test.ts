import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: false }));

const { OUR_FAULT_LOG_PREFIX } = await import("@/lib/db/chat-repository/generation-logs");
const { QUICK_BUILDER_OUR_FAULT_FIELD } = await import("@/lib/kostnadsfri/quick-builder-campaign");

const {
  KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT,
  KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS,
  countFailedQuickFreeAttempts,
  countQuickFreeBuildsToday,
  decideQuickFreeBuildBlock,
  readKostnadsfriDailyFreeBuildLimit,
  stockholmDayStart,
} = await import("./kostnadsfri-free-build-guard");

type GuardTx = Parameters<typeof countQuickFreeBuildsToday>[0];

describe("readKostnadsfriDailyFreeBuildLimit", () => {
  it.each([
    [undefined, KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["", KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["abc", KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["-3", KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["1.5", KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["99999999999999999999", KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT],
    ["0", 0],
    ["12", 12],
    [" 40 ", 40],
  ])("reads %j as %i", (raw, expected) => {
    expect(readKostnadsfriDailyFreeBuildLimit({ KOSTNADSFRI_DAILY_FREE_BUILDS: raw })).toBe(expected);
  });

  it("defaults to the owner's backstop of 150 and reads process.env by default", () => {
    expect(KOSTNADSFRI_DAILY_FREE_BUILDS_DEFAULT).toBe(150);
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "7");
    try {
      expect(readKostnadsfriDailyFreeBuildLimit()).toBe(7);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("decideQuickFreeBuildBlock", () => {
  const open = { limit: 150, usedToday: 0, failedAttempts: 0 };

  it("lets Låg, Mellan and Hög through and blocks Extra hög and Super", () => {
    for (const modelTier of ["pro", "max", "premium", undefined, null]) {
      expect(decideQuickFreeBuildBlock({ ...open, modelTier })).toBeNull();
    }
    expect(decideQuickFreeBuildBlock({ ...open, modelTier: "ultra" })).toBe("tier");
    expect(decideQuickFreeBuildBlock({ ...open, modelTier: "super" })).toBe("tier");
  });

  it("refuses the fourth attempt after three failed free attempts", () => {
    expect(decideQuickFreeBuildBlock({ ...open, failedAttempts: KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS - 1 })).toBeNull();
    expect(decideQuickFreeBuildBlock({ ...open, failedAttempts: KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS })).toBe("failed_attempts");
  });

  it("allows build N and blocks build N+1 of the day", () => {
    expect(decideQuickFreeBuildBlock({ ...open, limit: 5, usedToday: 4 })).toBeNull();
    expect(decideQuickFreeBuildBlock({ ...open, limit: 5, usedToday: 5 })).toBe("daily_cap");
  });

  it("orders disabled > tier > failed_attempts > daily_cap", () => {
    const all = { limit: 0, usedToday: 9, failedAttempts: 3, modelTier: "ultra" };
    expect(decideQuickFreeBuildBlock(all)).toBe("disabled");
    expect(decideQuickFreeBuildBlock({ ...all, limit: 9 })).toBe("tier");
    expect(decideQuickFreeBuildBlock({ ...all, limit: 9, modelTier: "premium" })).toBe("failed_attempts");
    expect(decideQuickFreeBuildBlock({ ...all, limit: 9, modelTier: "premium", failedAttempts: 0 })).toBe("daily_cap");
  });
});

describe("stockholmDayStart", () => {
  it.each([
    ["winter day", "2026-12-07T10:00:00.000Z", "2026-12-06T23:00:00.000Z"],
    ["summer day", "2026-07-01T12:00:00.000Z", "2026-06-30T22:00:00.000Z"],
    ["just after Stockholm midnight, still the previous UTC day", "2026-12-07T23:30:00.000Z", "2026-12-07T23:00:00.000Z"],
    ["just before Stockholm midnight", "2026-12-07T22:59:59.999Z", "2026-12-06T23:00:00.000Z"],
    ["spring-forward day", "2026-03-29T12:00:00.000Z", "2026-03-28T23:00:00.000Z"],
    ["fall-back day", "2026-10-25T12:00:00.000Z", "2026-10-24T22:00:00.000Z"],
  ])("%s", (_label, now, expected) => {
    expect(stockholmDayStart(new Date(now)).toISOString()).toBe(expected);
  });
});

describe("admission counters (SQL run against SQLite)", () => {
  let sqlite: DatabaseSync;
  const dialect = new PgDialect();

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`create table generation_billings (version_id text, chat_id text, campaign_entitlement_id text,
      campaign_phase text, free_generation_eligible integer, price_breakdown text, created_at text)`);
    sqlite.exec("create table engine_messages (id text, chat_id text, role text, created_at text)");
    sqlite.exec("create table engine_generation_logs (id text, chat_id text, success integer, error_message text, created_at text)");
    sqlite.exec("create table kostnadsfri_pages (id integer, extra_data text)");
    const mail = (chatId: string) => ({ quickBuilder: { version: 1, chatId, origin: "mail" } });
    sqlite.prepare("insert into kostnadsfri_pages values (1, ?)").run(JSON.stringify(mail("mail-a")));
    sqlite.prepare("insert into kostnadsfri_pages values (2, ?)").run(JSON.stringify(mail("mail-b")));
    sqlite.prepare("insert into kostnadsfri_pages values (3, ?)").run(JSON.stringify({ quickBuilder: { version: 1, chatId: "verified" } }));
    sqlite.prepare("insert into kostnadsfri_pages values (4, ?)").run(JSON.stringify({ profile: {} }));
  });
  afterEach(() => sqlite.close());

  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: async (where: SQL) => {
          const query = dialect.sqlToQuery(sql`select count(*) as count from ${table} where ${where}`);
          const bindings = Object.fromEntries(query.params.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
          return sqlite.prepare(query.sql).all(bindings);
        },
      }),
    }),
  } as unknown as GuardTx;

  let seq = 0;
  function message(chat: string, at: string, role = "user") {
    sqlite.prepare("insert into engine_messages values (?, ?, ?, ?)").run(`m${++seq}`, chat, role, at);
  }
  /** The failed generation row `generation-stream.ts` writes for a turn. */
  function failedLog(chat: string, at: string, errorMessage: string) {
    sqlite.prepare("insert into engine_generation_logs values (?, ?, 0, ?, ?)").run(`l${++seq}`, chat, errorMessage, at);
  }
  /** Production writes `free_generation_eligible = false` for every row of a quick chat. */
  function bill(row: { chat: string; entitlement?: string | null; phase?: string | null; breakdown?: object | null; eligible?: boolean }) {
    sqlite.prepare("insert into generation_billings values (?, ?, ?, ?, ?, ?, '2026-12-01T00:00:00.000Z')").run(
      `v${++seq}`, row.chat, row.entitlement ?? null, row.phase ?? null, row.eligible === true ? 1 : 0,
      row.breakdown ? JSON.stringify(row.breakdown) : null,
    );
  }

  it("counts admitted builds of direct-link builders since Stockholm midnight, so build N+1 is blocked and the next day resets", async () => {
    const limit = 3;
    const morning = new Date("2026-12-07T08:00:00.000Z");
    message("mail-a", "2026-12-06T22:30:00.000Z"); // yesterday in Stockholm
    message("mail-a", "2026-12-06T23:00:00.000Z"); // exactly Stockholm midnight
    message("mail-a", "2026-12-07T07:00:00.000Z", "assistant"); // not a customer turn
    message("verified", "2026-12-07T07:10:00.000Z"); // password path: never counted
    message("ordinary", "2026-12-07T07:20:00.000Z"); // not a kostnadsfri builder
    message("mail-b", "2026-12-07T07:30:00.000Z"); // running or aborted: still counted

    const used = await countQuickFreeBuildsToday(tx, morning);
    expect(used).toBe(2);
    expect(decideQuickFreeBuildBlock({ limit, usedToday: used, failedAttempts: 0 })).toBeNull();

    message("mail-b", "2026-12-07T08:00:00.000Z");
    const full = await countQuickFreeBuildsToday(tx, morning);
    expect(full).toBe(3);
    expect(decideQuickFreeBuildBlock({ limit, usedToday: full, failedAttempts: 0 })).toBe("daily_cap");

    const nextStockholmDay = new Date("2026-12-07T23:30:00.000Z");
    const reset = await countQuickFreeBuildsToday(tx, nextStockholmDay);
    expect(reset).toBe(0);
    expect(decideQuickFreeBuildBlock({ limit, usedToday: reset, failedAttempts: 0 })).toBeNull();
  });

  it("counts every admitted build in the chat that did not keep a version as failed", async () => {
    message("mail-a", "2026-12-01T10:00:00.000Z"); // aborted: no billing row
    message("mail-a", "2026-12-01T10:10:00.000Z"); // released attempt
    bill({ chat: "mail-a", breakdown: { quickBuilderEntitlementId: "ent" } });
    message("mail-a", "2026-12-01T10:20:00.000Z"); // kept free slot
    bill({ chat: "mail-a", entitlement: "ent", phase: "quick_followup_1", breakdown: { quickBuilderEntitlementId: "ent" } });
    bill({ chat: "mail-a" }); // post-processing marker without a turn
    message("mail-a", "2026-12-01T10:30:00.000Z", "assistant");
    message("mail-b", "2026-12-01T10:40:00.000Z"); // another invitation
    expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(2);

    message("mail-a", "2026-12-01T11:00:00.000Z"); // ineligible version: no billing row
    expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(3);
    expect(await countFailedQuickFreeAttempts(tx, "mail-b")).toBe(1);
    expect(await countFailedQuickFreeAttempts(tx, "empty")).toBe(0);
  });

  it("counts kept quick slots without the free-generation flag, so one failure and two kept builds leave change 3 open", async () => {
    message("mail-a", "2026-12-01T10:00:00.000Z"); // first build, kept
    bill({ chat: "mail-a", entitlement: "ent", phase: "quick_followup_1" });
    message("mail-a", "2026-12-01T10:10:00.000Z"); // aborted: no billing row
    message("mail-a", "2026-12-01T10:20:00.000Z"); // second build, kept
    bill({ chat: "mail-a", entitlement: "ent", phase: "quick_followup_2" });
    const failed = await countFailedQuickFreeAttempts(tx, "mail-a");
    expect(failed).toBe(1);
    expect(decideQuickFreeBuildBlock({ limit: 150, usedToday: 3, failedAttempts: failed, modelTier: "max" })).toBeNull();

    // The flag alone keeps nothing: a row with it but without a quick slot is no kept build.
    message("mail-a", "2026-12-01T10:30:00.000Z");
    bill({ chat: "mail-a", eligible: true });
    expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(2);
    // Neither does a slot of the classic campaign's phases.
    message("mail-a", "2026-12-01T10:40:00.000Z");
    bill({ chat: "mail-a", entitlement: "ent", phase: "followup" });
    expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(3);
  });

  // D4 (2026-12-07): första bygget och två ändringar är gratis. Första bygget är
  // chattens första kundtur och tar `quick_followup_1`; utkastet (version 1) har
  // bara ett assistentmeddelande och ingen kundtur.
  describe("the first build after Alina's questions", () => {
    function firstBuild(at: string) {
      message("mail-a", at);
    }
    function keep(phase: string) {
      bill({ chat: "mail-a", entitlement: "ent", phase, breakdown: { quickBuilderEntitlementId: "ent" } });
    }

    it("(a) a kept first build holds slot 1 and is no failed attempt", async () => {
      message("mail-a", "2026-12-07T06:59:00.000Z", "assistant"); // the seeded draft
      firstBuild("2026-12-07T07:00:00.000Z");
      keep("quick_followup_1");
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(0);
    });

    it("(b) a kept first build and one kept change count nothing", async () => {
      firstBuild("2026-12-07T07:00:00.000Z");
      keep("quick_followup_1");
      message("mail-a", "2026-12-07T07:10:00.000Z");
      keep("quick_followup_2");
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(0);
    });

    it("(c) a kept first build and three failed changes block the next free build", async () => {
      firstBuild("2026-12-07T07:00:00.000Z");
      keep("quick_followup_1");
      message("mail-a", "2026-12-07T07:10:00.000Z"); // aborted: no billing row
      message("mail-a", "2026-12-07T07:20:00.000Z"); // released: slot given back
      bill({ chat: "mail-a", breakdown: { quickBuilderEntitlementId: "ent" } });
      message("mail-a", "2026-12-07T07:30:00.000Z"); // failed: the customer's
      failedLog("mail-a", "2026-12-07T07:31:00.000Z", "Underlaget blev för långt för att bygga på en gång.");
      const failed = await countFailedQuickFreeAttempts(tx, "mail-a");
      expect(failed).toBe(3);
      expect(decideQuickFreeBuildBlock({ limit: 150, usedToday: 4, failedAttempts: failed })).toBe("failed_attempts");
    });

    it("(d) a first build that kept no slot counts as one failed attempt, unless it failed because of us", async () => {
      firstBuild("2026-12-07T07:00:00.000Z"); // released: verification failed
      bill({ chat: "mail-a", breakdown: { quickBuilderEntitlementId: "ent" } });
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(1);

      message("mail-b", "2026-12-07T07:00:00.000Z"); // first build hit our quota
      failedLog("mail-b", "2026-12-07T07:01:00.000Z", `${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      expect(await countFailedQuickFreeAttempts(tx, "mail-b")).toBe(0);
    });

    // Granskarbeslut 2026-12-12 på Jakobs uttryckliga delegation: vårt fel ska
    // inte förbruka kundens kampanjförsök. A version saved after our provider's
    // stream stopped writes no row of ours; its marker carries the mark
    // instead, and keeps it when verification later releases the slot.
    it("(e) a version our provider cut short is no failed attempt, also after verification released its slot", async () => {
      const ours = { [QUICK_BUILDER_OUR_FAULT_FIELD]: true };
      firstBuild("2026-12-07T07:00:00.000Z"); // saved after our stream stopped, released
      bill({ chat: "mail-a", breakdown: { quickBuilderEntitlementId: "ent", ...ours } });
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(0);

      message("mail-a", "2026-12-07T07:10:00.000Z"); // the same kind of version, kept: counted once
      bill({ chat: "mail-a", entitlement: "ent", phase: "quick_followup_1", breakdown: ours });
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(0);

      message("mail-a", "2026-12-07T07:20:00.000Z"); // released without the mark: the customer's
      bill({ chat: "mail-a", breakdown: { quickBuilderEntitlementId: "ent" } });
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(1);
    });
  });

  // Jakobs beslut 2026-12-10: bara kundens egna misslyckanden räknas.
  describe("a turn that failed because of us", () => {
    const quota = `${OUR_FAULT_LOG_PREFIX}Något gick fel hos Sajtmaskin, inte hos dig. (insufficient_quota)`;

    it("counts neither against the three failed attempts nor against the day", async () => {
      const morning = new Date("2026-12-07T08:00:00.000Z");
      message("mail-a", "2026-12-07T07:00:00.000Z"); // quota spent: ours
      failedLog("mail-a", "2026-12-07T07:01:00.000Z", quota);
      message("mail-a", "2026-12-07T07:10:00.000Z"); // our own code failed
      failedLog("mail-a", "2026-12-07T07:11:00.000Z", `${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      message("mail-a", "2026-12-07T07:20:00.000Z"); // provider timeout: ours
      failedLog("mail-a", "2026-12-07T07:21:00.000Z", `${OUR_FAULT_LOG_PREFIX}Något gick tillfälligt fel hos Sajtmaskin, inte hos dig. (504)`);
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(0);
      expect(await countQuickFreeBuildsToday(tx, morning)).toBe(0);
      expect(decideQuickFreeBuildBlock({ limit: 150, usedToday: 0, failedAttempts: 0 })).toBeNull();
    });

    it("still counts the customer's own failures, and the third one blocks as before", async () => {
      message("mail-a", "2026-12-07T07:00:00.000Z"); // ours
      failedLog("mail-a", "2026-12-07T07:01:00.000Z", quota);
      message("mail-a", "2026-12-07T07:10:00.000Z"); // the customer's: no mark
      failedLog("mail-a", "2026-12-07T07:11:00.000Z", "Underlaget blev för långt för att bygga på en gång.");
      message("mail-a", "2026-12-07T07:20:00.000Z"); // the customer's: aborted, no row
      expect(await countFailedQuickFreeAttempts(tx, "mail-a")).toBe(2);
      expect(decideQuickFreeBuildBlock({ limit: 150, usedToday: 3, failedAttempts: 2 })).toBeNull();

      message("mail-a", "2026-12-07T07:30:00.000Z"); // third customer failure
      const failed = await countFailedQuickFreeAttempts(tx, "mail-a");
      expect(failed).toBe(KOSTNADSFRI_MAX_FAILED_FREE_ATTEMPTS);
      expect(decideQuickFreeBuildBlock({ limit: 150, usedToday: 4, failedAttempts: failed })).toBe("failed_attempts");
      expect(await countQuickFreeBuildsToday(tx, new Date("2026-12-07T08:00:00.000Z"))).toBe(3);
    });

    it("subtracts only marks of direct-link chats from the day, and only today's", async () => {
      message("mail-b", "2026-12-07T07:00:00.000Z");
      failedLog("mail-b", "2026-12-07T07:01:00.000Z", quota);
      failedLog("mail-a", "2026-12-06T22:00:00.000Z", quota); // yesterday in Stockholm
      failedLog("ordinary", "2026-12-07T07:05:00.000Z", quota); // not a direct-link builder
      message("mail-a", "2026-12-07T07:10:00.000Z");
      expect(await countQuickFreeBuildsToday(tx, new Date("2026-12-07T08:00:00.000Z"))).toBe(1);
      expect(await countFailedQuickFreeAttempts(tx, "mail-b")).toBe(0);
    });

    it("does not lend yesterday's mark a turn that started after it", async () => {
      // Turn A: admitted 23:58 Stockholm yesterday, our failure logged 00:03.
      message("mail-a", "2026-12-06T22:58:00.000Z");
      failedLog("mail-a", "2026-12-06T23:03:00.000Z", `${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      // Turn B: same chat, starts 00:10 today and counts.
      message("mail-a", "2026-12-06T23:10:00.000Z");
      expect(await countQuickFreeBuildsToday(tx, new Date("2026-12-07T08:00:00.000Z"))).toBe(1);
    });

    it("gives back only turns that started today, not one admitted before midnight", async () => {
      // Admitted 23:58 Stockholm yesterday (not counted today); our failure is logged 00:03.
      message("mail-a", "2026-12-06T22:58:00.000Z");
      failedLog("mail-a", "2026-12-06T23:03:00.000Z", `${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      message("mail-b", "2026-12-07T07:00:00.000Z");
      message("mail-b", "2026-12-07T07:10:00.000Z");
      failedLog("mail-b", "2026-12-07T07:11:00.000Z", `${OUR_FAULT_LOG_PREFIX}Engine streaming failed`);
      expect(await countQuickFreeBuildsToday(tx, new Date("2026-12-07T08:00:00.000Z"))).toBe(1);
    });
  });
});

