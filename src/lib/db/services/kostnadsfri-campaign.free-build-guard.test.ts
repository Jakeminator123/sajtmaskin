import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  appProjects,
  engineGenerationLogs,
  engineMessages,
  generationBillings,
  kostnadsfriCampaignEntitlements,
  kostnadsfriPages,
} from "@/lib/db/schema";

/**
 * getKostnadsfriCampaignPolicy end to end with the D5 cost guards: the policy
 * rows come from fixtures, and every generation_billings and engine_messages
 * read (reserved slots and both guard counters) runs its real SQL against
 * SQLite, including the subquery over kostnadsfri_pages.
 */
const state = vi.hoisted(() => ({
  tx: null as unknown,
}));

vi.mock("@/lib/db/client", () => ({
  db: {
    transaction: async (fn: (tx: unknown) => unknown) => fn(state.tx),
    select: (fields?: unknown) => (state.tx as { select: (fields?: unknown) => unknown }).select(fields),
  },
  dbConfigured: true,
}));

const { getKostnadsfriCampaignPolicy, kostnadsfriQuickTierLocked } = await import("./kostnadsfri-campaign");

const dialect = new PgDialect();
const marker = {
  version: 1 as const, projectId: "project", chatId: "chat", initialVersionId: "seed", priorTextEdits: 0,
  expiresAt: Date.UTC(2030, 0, 1), origin: "mail" as const,
};
const quickPage = { id: 7, slug: "example-ab", status: "active", expires_at: null, extra_data: { quickBuilder: marker } };
const quickEntitlement = {
  id: "ent", user_id: "user", session_id: null, kostnadsfri_page_id: 7, invitation_slug: "example-ab",
  project_id: "project", initial_chat_id: "chat", initial_version_id: "seed", followup_version_id: null,
};
/** The classic campaign's password leads to the same quick builder, without the mail origin. */
const { origin: _origin, ...classicMarker } = marker;
const verifiedQuickPage = { ...quickPage, extra_data: { quickBuilder: classicMarker } };
const classicPage = { id: 8, slug: "klassisk-ab", status: "active", expires_at: null, extra_data: {} };
const classicEntitlement = {
  id: "classic-ent", user_id: "user", session_id: null, kostnadsfri_page_id: 8, invitation_slug: "klassisk-ab",
  project_id: "project", initial_chat_id: null, initial_version_id: null, followup_version_id: null,
};

let sqlite: DatabaseSync;
let seq = 0;

function runSql(query: SQL) {
  const built = dialect.sqlToQuery(query);
  const bindings = Object.fromEntries(built.params.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
  return sqlite.prepare(built.sql).all(bindings);
}

function useFixture(page: object, entitlement: object) {
  const rowsFor = (table: unknown) => {
    if (table === appProjects) return [{ userId: "user" }];
    if (table === kostnadsfriCampaignEntitlements) return [entitlement];
    if (table === kostnadsfriPages) return [page];
    throw new Error("Unexpected table");
  };
  state.tx = {
    select: (fields?: Record<string, SQL>) => ({
      from: (table: unknown) => ({
        where: (where: SQL) => {
          if (table === generationBillings || table === engineMessages || table === engineGenerationLogs) {
            const columns = sql.join(Object.entries(fields ?? {}).map(([key, value]) => sql`${value} as ${sql.identifier(key)}`), sql`, `);
            return Promise.resolve(runSql(sql`select ${columns} from ${table} where ${where}`));
          }
          const rows = rowsFor(table);
          const shaped = fields && "extra" in fields
            ? rows.map((row) => ({ extra: (row as { extra_data: unknown }).extra_data }))
            : fields && "pageId" in fields
              ? rows.map((row) => ({ pageId: (row as { kostnadsfri_page_id: unknown }).kostnadsfri_page_id }))
              : rows;
          return { limit: () => Object.assign(Promise.resolve(shaped), { for: async () => shaped }) };
        },
      }),
    }),
    update: () => { throw new Error("The policy must not write in these cases"); },
  };
}

/** Like production: every row of a quick chat has `free_generation_eligible = false`. */
function bill(row: { entitlement?: string | null; phase?: string | null; breakdown?: object | null; at: string; chat?: string; applied?: boolean }) {
  sqlite.prepare("insert into generation_billings values (?, ?, ?, ?, ?, 0, ?, ?)").run(
    `v${++seq}`, row.chat ?? "chat", row.entitlement ?? null, row.phase ?? null, row.applied ? 1 : 0,
    row.breakdown ? JSON.stringify(row.breakdown) : null, row.at,
  );
}

/** One admitted build: the follow-up stream writes the customer's row only after the credit gate. */
function turn(at: string, chat = "chat") {
  sqlite.prepare("insert into engine_messages values (?, ?, 'user', ?)").run(`m${++seq}`, chat, at);
}

/** The failed generation row `generation-stream.ts` writes for a turn. */
function failedLog(at: string, errorMessage: string, chat = "chat") {
  sqlite.prepare("insert into engine_generation_logs values (?, ?, 0, ?, ?)").run(`l${++seq}`, chat, errorMessage, at);
}

function storePage(id: number, extra: object) {
  sqlite.prepare("insert into kostnadsfri_pages values (?, ?)").run(id, JSON.stringify(extra));
}

const quickPolicy = (modelTier?: string) =>
  getKostnadsfriCampaignPolicy({ projectId: "project", userId: "user", phase: "continuation", chatId: "chat", modelTier });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T10:00:00.000Z"));
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`create table generation_billings (version_id text, chat_id text, campaign_entitlement_id text,
    campaign_phase text, campaign_free_applied integer, free_generation_eligible integer, price_breakdown text, created_at text)`);
  sqlite.exec("create table engine_messages (id text, chat_id text, role text, created_at text)");
  sqlite.exec("create table engine_generation_logs (id text, chat_id text, success integer, error_message text, created_at text)");
  sqlite.exec("create table kostnadsfri_pages (id integer, extra_data text)");
  storePage(7, quickPage.extra_data);
  useFixture(quickPage, quickEntitlement);
});

afterEach(() => {
  sqlite.close();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("quick campaign policy with cost guards", () => {
  it("gives the first quick slot when no guard applies", async () => {
    await expect(quickPolicy()).resolves.toEqual({
      entitlementId: "ent", quickRemaining: 3, quickVerifying: 0,
      benefit: { entitlementId: "ent", phase: "quick_followup_1" },
    });
  });

  it("grants campaign-free generation only at Låg, Mellan or Hög", async () => {
    for (const tier of ["pro", "max", "premium"]) {
      expect((await quickPolicy(tier))?.benefit?.phase).toBe("quick_followup_1");
    }
    await expect(quickPolicy("ultra")).resolves.toEqual({
      entitlementId: "ent", quickRemaining: 3, quickVerifying: 0, benefit: null, quickBlocked: "tier",
    });
  });

  it("counts admitted builds of direct-link builders per Stockholm day, also ones still running", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "3");
    storePage(9, { quickBuilder: { ...marker, chatId: "other-chat-1" } });
    storePage(10, { quickBuilder: { ...classicMarker, chatId: "classic-chat" } });
    turn("2026-12-06T22:00:00.000Z", "other-chat-1"); // yesterday in Stockholm
    turn("2026-12-07T06:00:00.000Z", "other-chat-1"); // billed later or never: counted at admission
    turn("2026-12-07T06:30:00.000Z", "classic-chat"); // password path: never counted
    turn("2026-12-07T06:40:00.000Z", "unrelated-chat"); // ordinary project: never counted
    turn("2026-12-07T07:00:00.000Z"); // this invitation, aborted before any billing row
    // Two admitted, one of them failed (no billing row): under the cap and under three failures.
    expect((await quickPolicy())?.benefit?.phase).toBe("quick_followup_1");

    turn("2026-12-07T09:00:00.000Z", "other-chat-1");
    await expect(quickPolicy()).resolves.toMatchObject({ benefit: null, quickBlocked: "daily_cap", quickRemaining: 3 });

    vi.setSystemTime(new Date("2026-12-07T22:59:00.000Z")); // 23:59 in Stockholm, same day
    expect((await quickPolicy())?.quickBlocked).toBe("daily_cap");
    vi.setSystemTime(new Date("2026-12-07T23:01:00.000Z")); // 00:01 next day in Stockholm
    const nextDay = await quickPolicy();
    expect(nextDay?.benefit?.phase).toBe("quick_followup_1");
    expect(nextDay?.quickBlocked).toBeUndefined();
  });

  it("turns free quick builds off with 0", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "0");
    await expect(quickPolicy()).resolves.toEqual({
      entitlementId: "ent", quickRemaining: 3, quickVerifying: 0, benefit: null, quickBlocked: "disabled",
    });
  });

  it("refuses the fourth attempt after three failed free attempts, counting runs that never billed", async () => {
    // Aborted or errored: a turn without a billing row.
    turn("2026-12-05T10:00:00.000Z");
    // Released: a turn whose version lost its slot.
    turn("2026-12-05T10:10:00.000Z");
    bill({ entitlement: null, phase: null, breakdown: { quickBuilderEntitlementId: "ent" }, at: "2026-12-05T10:12:00.000Z" });
    // Succeeded: a turn with its kept slot is not a failure.
    turn("2026-12-05T10:20:00.000Z");
    bill({ entitlement: "ent", phase: "quick_followup_1", at: "2026-12-05T10:22:00.000Z" });
    // Another invitation's failures never count here.
    turn("2026-12-05T10:30:00.000Z", "other-chat");
    turn("2026-12-05T10:31:00.000Z", "other-chat");
    turn("2026-12-05T10:32:00.000Z", "other-chat");
    expect((await quickPolicy())?.benefit?.phase).toBe("quick_followup_2");

    // Ineligible version: a turn that ended without any billing row.
    turn("2026-12-05T10:40:00.000Z");
    await expect(quickPolicy()).resolves.toMatchObject({ benefit: null, quickBlocked: "failed_attempts" });
  });

  // Jakobs beslut 2026-12-10: spärren räknar bara kundens egna misslyckanden.
  it("does not count turns that failed because of us, but blocks on the third customer failure", async () => {
    const { OUR_FAULT_LOG_PREFIX } = await import("@/lib/db/chat-repository/generation-logs");
    for (const [at, detail] of [
      ["2026-12-05T10:00:00.000Z", "Något gick fel hos Sajtmaskin, inte hos dig. (insufficient_quota)"],
      ["2026-12-05T10:10:00.000Z", "Något gick tillfälligt fel hos Sajtmaskin, inte hos dig. (504)"],
      ["2026-12-05T10:20:00.000Z", "Engine streaming failed"],
    ]) {
      turn(at);
      failedLog(at.replace(":00.000Z", ":30.000Z"), `${OUR_FAULT_LOG_PREFIX}${detail}`);
    }
    expect((await quickPolicy())?.benefit?.phase).toBe("quick_followup_1");

    turn("2026-12-05T10:30:00.000Z");
    failedLog("2026-12-05T10:30:30.000Z", "Underlaget blev för långt för att bygga på en gång.");
    turn("2026-12-05T10:40:00.000Z");
    expect((await quickPolicy())?.benefit?.phase).toBe("quick_followup_1");
    turn("2026-12-05T10:50:00.000Z");
    await expect(quickPolicy()).resolves.toMatchObject({ benefit: null, quickBlocked: "failed_attempts" });
  });

  it("gives change 3 after one failed attempt and two kept builds", async () => {
    turn("2026-12-05T10:00:00.000Z");
    bill({ entitlement: "ent", phase: "quick_followup_1", applied: true, at: "2026-12-05T10:02:00.000Z" });
    turn("2026-12-05T10:10:00.000Z"); // aborted
    turn("2026-12-05T10:20:00.000Z");
    bill({ entitlement: "ent", phase: "quick_followup_2", applied: true, at: "2026-12-05T10:22:00.000Z" });
    await expect(quickPolicy("max")).resolves.toMatchObject({
      benefit: { entitlementId: "ent", phase: "quick_followup_3" },
    });
    expect((await quickPolicy("max"))?.quickBlocked).toBeUndefined();
  });

  it("does not add a guard when no quick slot is left", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "0");
    for (const phase of ["quick_followup_1", "quick_followup_2", "quick_followup_3"]) {
      bill({ entitlement: "ent", phase, at: "2026-12-07T08:00:00.000Z" });
    }
    await expect(quickPolicy()).resolves.toEqual({ entitlementId: "ent", quickRemaining: 3, quickVerifying: 3, benefit: null });
  });
});

describe("quick builder reached through the classic password", () => {
  beforeEach(() => useFixture(verifiedQuickPage, quickEntitlement));

  it("is never blocked by the cap or the failures", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "0");
    for (let i = 0; i < 5; i += 1) turn(`2026-12-07T0${i}:00:00.000Z`);
    await expect(quickPolicy("premium")).resolves.toEqual({
      entitlementId: "ent", quickRemaining: 3, quickVerifying: 0,
      benefit: { entitlementId: "ent", phase: "quick_followup_1" },
    });
  });

  // Ägarbeslut 2026-12-07: the tier rule holds on every path, not only D5's mail link.
  it("gives a free change only at Låg, Mellan or Hög, never at Extra hög", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "0");
    for (let i = 0; i < 5; i += 1) turn(`2026-12-07T0${i}:00:00.000Z`);
    for (const tier of ["pro", "max", "premium"]) {
      expect((await quickPolicy(tier))?.benefit?.phase).toBe("quick_followup_1");
    }
    await expect(quickPolicy("ultra")).resolves.toEqual({
      entitlementId: "ent", quickRemaining: 3, quickVerifying: 0, benefit: null, quickBlocked: "tier",
    });
  });
});

describe("classic campaign policy under the cap", () => {
  const classicPolicy = () =>
    getKostnadsfriCampaignPolicy({ projectId: "project", userId: "user", phase: "initial", chatId: null, modelTier: "premium" });

  beforeEach(() => useFixture(classicPage, classicEntitlement));

  it("keeps the classic first free build when the quick cap is reached", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "1");
    turn("2026-12-07T08:00:00.000Z");
    turn("2026-12-07T09:00:00.000Z");
    await expect(classicPolicy()).resolves.toEqual({
      entitlementId: "classic-ent", benefit: { entitlementId: "classic-ent", phase: "initial" },
    });
  });

  it("keeps the classic first free build when free quick builds are off", async () => {
    vi.stubEnv("KOSTNADSFRI_DAILY_FREE_BUILDS", "0");
    await expect(classicPolicy()).resolves.toEqual({
      entitlementId: "classic-ent", benefit: { entitlementId: "classic-ent", phase: "initial" },
    });
  });

  it("gives the guide's first build and its follow-up free only up to Hög", async () => {
    const guidePolicy = (phase: "initial" | "continuation", modelTier: string, chatId: string | null) =>
      getKostnadsfriCampaignPolicy({ projectId: "project", userId: "user", phase, chatId, modelTier });
    await expect(guidePolicy("initial", "ultra", null)).resolves.toEqual({ entitlementId: "classic-ent", benefit: null });
    for (const tier of ["pro", "max", "premium"]) {
      expect((await guidePolicy("initial", tier, null))?.benefit?.phase).toBe("initial");
    }

    useFixture(classicPage, { ...classicEntitlement, initial_chat_id: "guide-chat", initial_version_id: "v1" });
    expect((await guidePolicy("continuation", "premium", "guide-chat"))?.benefit?.phase).toBe("followup");
    await expect(guidePolicy("continuation", "ultra", "guide-chat")).resolves.toEqual({
      entitlementId: "classic-ent", benefit: null,
    });
  });

  // Återinträde (ägarbeslut 2026-12-07) leads back after the end date, but the
  // guide's unused free change ends with it, like the quick builder's changes.
  const guideAfter = (phase: "initial" | "continuation", chatId: string | null) =>
    getKostnadsfriCampaignPolicy({ projectId: "project", userId: "user", phase, chatId, modelTier: "premium" });
  const builtGuide = { ...classicEntitlement, initial_chat_id: "guide-chat", initial_version_id: "v1" };

  it.each([
    ["status expired", { status: "expired" }],
    ["expires_at passed", { expires_at: new Date("2026-12-07T09:59:59.000Z") }],
  ])("gives no free build or change of the guide after the invitation's end date (%s)", async (_label, ended) => {
    useFixture({ ...classicPage, ...ended }, builtGuide);
    await expect(guideAfter("continuation", "guide-chat")).resolves.toEqual({
      entitlementId: "classic-ent", benefit: null,
    });
    useFixture({ ...classicPage, ...ended }, classicEntitlement);
    await expect(guideAfter("initial", null)).resolves.toEqual({ entitlementId: "classic-ent", benefit: null });
  });

  it("still gives the guide's unused change just before the end date", async () => {
    useFixture({ ...classicPage, expires_at: new Date("2026-12-07T10:00:01.000Z") }, builtGuide);
    expect((await guideAfter("continuation", "guide-chat"))?.benefit?.phase).toBe("followup");
  });
});

describe("kostnadsfriQuickTierLocked", () => {
  const locked = (modelTier: string | null, chatId = "chat") =>
    kostnadsfriQuickTierLocked({ projectId: "project", chatId, modelTier });

  it("locks Extra hög in the marker chat of a direct-link builder", async () => {
    await expect(locked("ultra")).resolves.toBe(true);
  });

  it("never locks Låg, Mellan or Hög, another chat, or a missing tier", async () => {
    for (const tier of ["pro", "max", "premium", null]) await expect(locked(tier)).resolves.toBe(false);
    await expect(locked("ultra", "another-chat")).resolves.toBe(false);
  });

  it("leaves the classic password path and classic projects alone", async () => {
    useFixture(verifiedQuickPage, quickEntitlement);
    await expect(locked("ultra")).resolves.toBe(false);
    useFixture(classicPage, classicEntitlement);
    await expect(locked("ultra")).resolves.toBe(false);
  });
});
