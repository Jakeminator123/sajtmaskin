// @vitest-environment node
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appProjects, engineMessages, engineVersions, kostnadsfriCampaignEntitlements, kostnadsfriPages, pageViews, users } from "@/lib/db/schema";
import { buildAlinaQuestions } from "@/lib/kostnadsfri/alina-questions";
import { KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER, KOSTNADSFRI_CAMPAIGN_PROVIDER } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { newQuickDemo } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import {
  acquireChatGenerationLock, releaseChatGenerationLock, resetChatGenerationLocksForTests, withChatWriteLock,
} from "@/lib/gen/stream/generation-lock";
import { QUICK_START_BUSY_MESSAGE, readQuickStartRecord, type QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import {
  addFirstBuildTurn, admitQuickStartTurn, consumeQuickStart, QUICK_START_MESSAGES, QuickStartDenied, readCampaignFirstBuildInput,
  readCampaignRegisterAddress, releaseQuickStart,
} from "./kostnadsfri-quick-start";

const effects = vi.hoisted(() => ({
  transaction: vi.fn(),
  select: vi.fn(),
  policy: vi.fn(),
  lockHeld: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({ db: { transaction: effects.transaction, select: effects.select }, dbConfigured: true }));
vi.mock("./kostnadsfri-campaign", async (original) => ({
  ...await original<typeof import("./kostnadsfri-campaign")>(),
  getKostnadsfriCampaignPolicy: effects.policy,
}));
// The chat's build lock, read when a taken start is asked for again. The scenarios
// below take the real lock (memory, no Redis) and read it through the original.
vi.mock("@/lib/data/redis", () => ({ getRedis: () => null }));
vi.mock("@/lib/gen/stream/generation-lock", async (original) => ({
  ...await original<typeof import("@/lib/gen/stream/generation-lock")>(),
  isChatGenerationLockHeld: effects.lockHeld,
}));

// In-memory adapter in the style of kostnadsfri-builder.test.ts: real Drizzle SQL
// on node:sqlite, FIFO write transactions. It does not model PostgreSQL row locks.
function createFixture() {
  const db = new DatabaseSync(":memory:");
  db.function("now", () => new Date().toISOString());
  db.function("md5", { deterministic: true }, (value) => createHash("md5").update(String(value)).digest("hex"));
  db.function("jsonb_concat", (left, right) => JSON.stringify({ ...JSON.parse(String(left)), ...JSON.parse(String(right)) }));
  const tables: Array<[PgTable, string?]> = [
    [appProjects, "PRIMARY KEY (id)"], [engineMessages, "PRIMARY KEY (id)"], [engineVersions, "PRIMARY KEY (id), UNIQUE (chat_id, version_number)"],
    [kostnadsfriCampaignEntitlements, "PRIMARY KEY (id), UNIQUE (project_id), UNIQUE (invitation_slug)"],
    [kostnadsfriPages, "PRIMARY KEY (id), UNIQUE (slug)"], [pageViews], [users, "PRIMARY KEY (id), UNIQUE (email)"],
  ];
  for (const [table, constraints] of tables) {
    const columns = Object.values(getTableColumns(table)).map((column) => {
      const quoted = `"${column.name}"`;
      if (table === engineVersions && column.name === "files_revision") return `${quoted} TEXT GENERATED ALWAYS AS (md5(files_json)) STORED`;
      if (table === pageViews && column.name === "id") return `${quoted} INTEGER PRIMARY KEY`;
      return `${quoted} ${column.dataType === "number" || column.dataType === "boolean" ? "INTEGER" : "TEXT"}`;
    });
    db.exec(`CREATE TABLE "${getTableName(table)}" (${[...columns, ...(constraints ? [constraints] : [])].join(", ")})`);
  }
  const locks: string[] = [];
  const writer = drizzle(async (query, params) => {
    if (/ for update$/i.test(query)) locks.push(query.match(/from "(\w+)"/i)?.[1] ?? "?");
    const sqliteQuery = query
      .replace(/ for (?:update|share)$/i, "")
      .replace(/::jsonb\b/gi, "")
      .replace(/\bdefault(?=,|\))/gi, "null")
      .replace(/coalesce\(("kostnadsfri_pages"\."extra_data"), '\{\}'\) \|\| (\$\d+)/gi, "jsonb_concat(coalesce($1, '{}'), $2)");
    const statement = db.prepare(sqliteQuery);
    statement.setReturnArrays(true);
    const bindings = Object.fromEntries(params.map((value, index) => [`$${index + 1}`, (typeof value === "boolean" ? Number(value) : value) as SQLInputValue]));
    if (statement.columns().length) return { rows: statement.all(bindings) };
    const result = statement.run(bindings);
    return { rows: [], rowCount: result.changes };
  });
  let tail: Promise<unknown> = Promise.resolve();
  function transaction<T>(callback: (tx: typeof writer) => Promise<T>) {
    const result = tail.then(async () => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const value = await callback(writer);
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
    tail = result.catch(() => undefined);
    return result;
  }
  return { db, writer, transaction, locks };
}

const slug = "provekafe-ab";
const ownerId = "campaign-owner";
const projectId = "quick-project";
const chatId = "quick-chat";
const versionId = "seeded-v1";
const startId = "6f1c2a8e-3b4d-4e5f-8a9b-0c1d2e3f4a5b";
const correlation = `kostnadsfri-klick/rent/${"d".repeat(32)}`;
let fixture: ReturnType<typeof createFixture>;
let owner: { id: string; email: string; provider: string };
let record: QuickStartRecord;

const storedRecord = () => readQuickStartRecord(JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)));
const events = () => fixture.db.prepare("SELECT path, user_id, referrer FROM page_views ORDER BY id").all();
const release = (overrides: Partial<Parameters<typeof releaseQuickStart>[0]> = {}) =>
  releaseQuickStart({ id: startId, projectId, chatId, user: owner, ...overrides });
const consume = (overrides: Partial<Parameters<typeof consumeQuickStart>[0]> = {}) =>
  consumeQuickStart({ id: startId, projectId, chatId, user: owner, ...overrides });
type TurnInput = Parameters<typeof addFirstBuildTurn>[0];
let turnCount = 0;
/** The build route's `chatRepo.addMessage` on the transaction it is given. */
const writeTurn: TurnInput["addTurn"] = async (tx) => {
  turnCount += 1;
  await tx.insert(engineMessages).values({ id: `turn-${turnCount}`, chatId, role: "user", content: "Bygg" });
};
/** The build route writes the customer's turn of the start's first build. */
const addTurn = (overrides: Partial<TurnInput> = {}) =>
  addFirstBuildTurn({ projectId, chatId, userId: ownerId, sessionId: "guest", userAgent: "test", quickStartId: startId,
    firstBuild: true, addTurn: writeTurn, ...overrides });
const admit = (overrides: Partial<Parameters<typeof admitQuickStartTurn>[0]> = {}) =>
  admitQuickStartTurn({ id: startId, projectId, chatId, ...overrides });
const turns = () => fixture.db.prepare("SELECT id FROM engine_messages WHERE role = 'user' ORDER BY id").all();
const laterVersion = () =>
  fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES ('v2', ?, 2, '[]')").run(chatId);
/** A customer turn written without the start (a failed build's turn, or one before 2026-12-12). */
const customerTurn = () =>
  fixture.db.prepare("INSERT INTO engine_messages (id, chat_id, role, content) VALUES ('turn-plain', ?, 'user', 'Bygg')").run(chatId);

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "quick-start-test-only");
  resetChatGenerationLocksForTests();
  turnCount = 0;
  fixture = createFixture();
  effects.transaction.mockReset().mockImplementation(fixture.transaction);
  effects.select.mockReset().mockImplementation((...args: Parameters<typeof fixture.writer.select>) => fixture.writer.select(...args));
  effects.lockHeld.mockReset().mockResolvedValue(false);
  effects.policy.mockReset().mockResolvedValue({ entitlementId: "entitlement", quickRemaining: 3, quickVerifying: 0,
    benefit: { entitlementId: "entitlement", phase: "quick_followup_1" } });
  const site = prepareQuickSite({ companyName: "Provekafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
  const draft = { ...newQuickDemo(site), demoUserId: ownerId };
  const [focus] = buildAlinaQuestions(site);
  record = {
    version: 1, id: startId, projectId, chatId, initialVersionId: versionId, correlation, createdAt: Date.now(), consumedAt: null,
    answers: [
      { questionId: focus.id, position: 1, kind: "choice", choiceId: focus.choices[0].id, label: focus.choices[0].label },
      { questionId: "action", position: 2, kind: "skipped" },
      { questionId: "edge", position: 3, kind: "text", text: "Vi bakar allt själva" },
    ],
  };
  const extra = {
    quickDemo: draft,
    quickBuilder: { version: 1, projectId, chatId, initialVersionId: versionId, priorTextEdits: 0, expiresAt: draft.expiresAt },
    quickStart: record,
    profile: { orgNumber: "556000-0000", businessDescription: "Kafé med kaffe och bakverk.", streetAddress: "Kafégatan 1" },
  };
  owner = { id: ownerId, email: kostnadsfriCampaignEmail(slug), provider: KOSTNADSFRI_CAMPAIGN_PROVIDER };
  fixture.db.prepare("INSERT INTO users (id, email, provider) VALUES (?, ?, ?)").run(owner.id, owner.email, owner.provider);
  fixture.db.prepare("INSERT INTO kostnadsfri_pages (id, slug, company_name, industry, contact_email, contact_name, status, extra_data) VALUES (17, ?, ?, ?, ?, ?, 'active', ?)")
    .run(slug, site.companyName, "Restaurang/Café", "kontakt@provekafe.example", "Pia Provsson", JSON.stringify(extra));
  fixture.db.prepare("INSERT INTO app_projects (id, user_id, name) VALUES (?, ?, ?)").run(projectId, ownerId, site.companyName);
  fixture.db.prepare("INSERT INTO kostnadsfri_campaign_entitlements (id, invitation_slug, kostnadsfri_page_id, project_id, user_id, session_id, initial_chat_id, initial_version_id) VALUES ('entitlement', ?, 17, ?, ?, 'guest', ?, ?)")
    .run(slug, projectId, ownerId, chatId, versionId);
  fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES (?, ?, 1, '[]')").run(versionId, chatId);
});

afterEach(() => {
  resetChatGenerationLocksForTests();
  fixture.db.close();
  vi.unstubAllEnvs();
});

describe("consumeQuickStart", () => {
  it("checks the owner and base without disclosing the prompt or taking the start", async () => {
    await expect(consume({ checkOnly: true, user: { ...owner, id: "another" } })).rejects.toBeInstanceOf(QuickStartDenied);
    expect(await consume({ checkOnly: true })).toEqual({ status: "ready", baseVersionId: versionId, httpStatus: 200 });
    expect(storedRecord()?.consumedAt).toBeNull();
    expect(events()).toEqual([]);
    expect(await consume()).toMatchObject({ status: "started" });
    // Taken, but nothing reached the server yet: still ready. Once the start's turn is in, it is taken.
    expect(await consume({ checkOnly: true })).toMatchObject({ status: "ready" });
    expect(events()).toEqual([]);
    expect(await addTurn()).toBe("added");
    expect(await consume({ checkOnly: true })).toMatchObject({ status: "unavailable", reason: "consumed" });
  });

  it("releases the composed prompt without writing byggstart, and refuses it once the build reached the server", async () => {
    const first = await consume();
    // The first build runs on the new-build default Hög (owner decision 2026-12-11).
    expect(first).toMatchObject({ status: "started", modelTier: "premium", baseVersionId: versionId, httpStatus: 200 });
    if (first.status !== "started") throw new Error("unreachable");
    expect(first.prompt).toContain("Provekafé AB");
    expect(first.prompt).toContain("«Vi bakar allt själva»");
    for (const hidden of ["556000-0000", "kontakt@provekafe.example", "Pia Provsson", "Kafégatan"]) expect(first.prompt).not.toContain(hidden);
    // Alinas råd under bygget följer med svaret: fast manus, inga registeruppgifter.
    expect(first.guide?.tips.at(-1)?.id).toBe("startpunkt");
    expect(first.guide?.goals.length).toBeGreaterThan(1);
    for (const hidden of ["Provekafé", "556000-0000", "kontakt@provekafe.example", "Pia Provsson", "Kafégatan", "Vi bakar allt själva"]) {
      expect(JSON.stringify(first.guide)).not.toContain(hidden);
    }
    expect(effects.policy).toHaveBeenCalledWith({ projectId, userId: ownerId, chatId, phase: "continuation" });
    expect(fixture.locks).toContain("kostnadsfri_pages");
    expect(storedRecord()?.consumedAt).toEqual(expect.any(Number));
    expect(storedRecord()?.answers).toEqual(record.answers);
    // `byggstart` belongs to the build route (addFirstBuildTurn), not to the trade.
    expect(events()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("firstConsumedAt");
    expect(storedRecord()).not.toHaveProperty("sentAt");

    expect(await addTurn()).toBe("added");
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "consumed", httpStatus: 409 });
    expect(QUICK_START_MESSAGES.consumed).toBe("Bygget har redan startats. Följ det i chatten här i byggaren.");
  });

  // A failed build's turn stays in the chat; only a turn carrying the start since it was handed back counts.
  it("does not count a customer turn written without the start", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    customerTurn();
    expect(await consume()).toMatchObject({ status: "started" });
  });

  it("counts any customer turn for a start taken before 2026-12-12 (firstConsumedAt), whose builder sent no id", async () => {
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickStart.firstConsumedAt', 5, '$.quickStart.consumedAt', 5)").run();
    expect(await consume()).toMatchObject({ status: "started" });
    customerTurn();
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "consumed" });
  });

  // Fel 1: the answer with the prompt was lost (or the page reloaded) before the send.
  it("hands a taken start out again while nothing of its build reached the server", async () => {
    const first = await consume();
    const takenAt = storedRecord()?.consumedAt;
    const again = await consume();
    expect(again).toEqual(first);
    expect(storedRecord()?.consumedAt).toBeGreaterThanOrEqual(takenAt!);
    expect(effects.policy).toHaveBeenCalledTimes(2);
    expect(events()).toEqual([]);
  });

  // Fynd 2: a held lock (a build's brief, a crashed build's TTL, a writer's short
  // claim) or an unreadable one does not prove a build of the start: nothing is decided.
  it("answers busy, not consumed, for a taken start while the chat's lock is held or cannot be read", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    effects.policy.mockClear();
    effects.lockHeld.mockResolvedValue(true);
    const busy = { status: "busy", reason: "chat_busy", message: QUICK_START_BUSY_MESSAGE, httpStatus: 503 };
    expect(await consume()).toEqual(busy);
    expect(await consume({ checkOnly: true })).toEqual(busy);
    expect(effects.policy).not.toHaveBeenCalled();
    expect(effects.lockHeld).toHaveBeenCalledWith(chatId);
    // The id stays usable: once the lock is free the start is handed out again.
    effects.lockHeld.mockResolvedValue(false);
    expect(await consume()).toMatchObject({ status: "started" });
    // What is known wins over the lock: the start's turn is in.
    effects.lockHeld.mockResolvedValue(true);
    expect(await addTurn()).toBe("added");
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "consumed" });
  });

  it("answers moved_on for a taken start once the chat has a later version", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES ('v2', ?, 2, '[]')").run(chatId);
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "moved_on", httpStatus: 409 });
  });

  it("keeps the owner check and the free-build guards on a start handed out again", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    await expect(consume({ user: { id: "intruder", email: "someone@example.com", provider: "email" } })).rejects.toBeInstanceOf(QuickStartDenied);
    await expect(consume({ user: { ...owner, provider: KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER } })).rejects.toBeInstanceOf(QuickStartDenied);
    effects.policy.mockResolvedValueOnce({ entitlementId: "entitlement", quickRemaining: 3, quickVerifying: 0, benefit: null, quickBlocked: "daily_cap" });
    expect(await consume()).toMatchObject({ status: "capped", reason: "daily_cap" });
    effects.policy.mockResolvedValueOnce({ entitlementId: "entitlement", quickRemaining: 0, benefit: null });
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "no_free_build" });
    effects.policy.mockResolvedValueOnce(null);
    await expect(consume()).rejects.toBeInstanceOf(QuickStartDenied);
  });

  // Two tabs both get the prompt; the build route admits one turn per start (scenarios below).
  it("gives both of two concurrent tabs the prompt while nothing reached the server, and neither once a build did", async () => {
    const results = await Promise.all([consume(), consume()]);
    expect(results.map((result) => result.status)).toEqual(["started", "started"]);
    expect(events()).toEqual([]);
    expect(await addTurn()).toBe("added");
    const later = await Promise.all([consume(), consume()]);
    expect(later.map((result) => result.status === "unavailable" && result.reason)).toEqual(["consumed", "consumed"]);
  });

  it("refuses another account, a claimed account and a non-owner without consuming", async () => {
    await expect(consume({ user: { id: "intruder", email: "someone@example.com", provider: "email" } })).rejects.toBeInstanceOf(QuickStartDenied);
    await expect(consume({ user: { ...owner, provider: KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER } })).rejects.toBeInstanceOf(QuickStartDenied);
    fixture.db.prepare("UPDATE app_projects SET user_id = 'someone-else'").run();
    await expect(consume()).rejects.toBeInstanceOf(QuickStartDenied);
    fixture.db.prepare("UPDATE app_projects SET user_id = ?").run(ownerId);
    effects.policy.mockResolvedValueOnce(null);
    await expect(consume()).rejects.toBeInstanceOf(QuickStartDenied);
    expect(storedRecord()?.consumedAt).toBeNull();
    expect(events()).toEqual([]);
  });

  it.each([
    ["an unknown id", { id: "00000000-0000-4000-8000-000000000000" }],
    ["another chat", { chatId: "other-chat" }],
    ["another project", { projectId: "other-project" }],
  ])("answers not_found for %s", async (_label, overrides) => {
    expect(await consume(overrides)).toMatchObject({ status: "unavailable", reason: "not_found", httpStatus: 404 });
    expect(storedRecord()?.consumedAt).toBeNull();
  });

  it.each(["daily_cap", "disabled"] as const)("keeps the pending start when the %s guard applies", async (reason) => {
    effects.policy.mockResolvedValueOnce({ entitlementId: "entitlement", quickRemaining: 3, quickVerifying: 0, benefit: null, quickBlocked: reason });
    const result = await consume();
    expect(result).toMatchObject({ status: "capped", reason, httpStatus: 200 });
    if (result.status !== "capped") throw new Error("unreachable");
    expect(result.message).not.toContain("!");
    expect(storedRecord()?.consumedAt).toBeNull();
    expect(events()).toEqual([]);
    expect(await consume()).toMatchObject({ status: "started" });
  });

  it("calls the base page «skissen», as the proposal page does", () => {
    for (const message of Object.values(QUICK_START_MESSAGES)) {
      expect(message).not.toMatch(/grundsida|utkast/i);
      expect(message).not.toContain("!");
    }
    expect(QUICK_START_MESSAGES.daily_cap).toMatch(/^Skissen är sparad\./);
  });

  it("speaks to the recipient as «ni» and never promises a free change when none is left", () => {
    for (const message of Object.values(QUICK_START_MESSAGES)) expect(message).not.toMatch(/\bdu\b/i);
    expect(QUICK_START_MESSAGES.no_free_build).toBe("Bygget kunde inte starta av sig självt. Skissen finns kvar här i byggaren.");
  });

  it("answers no_free_build when no free slot is left or another guard applies", async () => {
    effects.policy.mockResolvedValueOnce({ entitlementId: "entitlement", quickRemaining: 0, benefit: null });
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "no_free_build", httpStatus: 409 });
    effects.policy.mockResolvedValueOnce({ entitlementId: "entitlement", quickRemaining: 3, benefit: null, quickBlocked: "failed_attempts" });
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "no_free_build", httpStatus: 409 });
    expect(storedRecord()?.consumedAt).toBeNull();
  });

  it("answers moved_on once the chat has a version after the seeded one", async () => {
    fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES ('v2', ?, 2, '[]')").run(chatId);
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "moved_on", httpStatus: 409 });
    expect(storedRecord()?.consumedAt).toBeNull();
    expect(events()).toEqual([]);
  });
});

describe("releaseQuickStart", () => {
  it("hands a consumed start back after a failed send, so it can start again", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    // The build failed after the route wrote the start's turn.
    expect(await addTurn()).toBe("added");
    expect(await admit()).toBe("taken");
    expect(await release()).toEqual({ status: "released", httpStatus: 200 });
    expect(storedRecord()).toMatchObject({ consumedAt: null, answers: record.answers });
    expect(storedRecord()).not.toHaveProperty("sentAt");

    // The builder's «Försök igen»: the open start runs again, and the route admits its next turn.
    expect(await consume()).toMatchObject({ status: "started" });
    expect(await admit()).toBe("open");
    expect(await addTurn()).toBe("added");
    expect(turns()).toHaveLength(2);
    // `byggstart` stays one row per start.
    expect(events()).toHaveLength(1);
  });

  it("changes nothing once the build has made a new version", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES ('v2', ?, 2, '[]')").run(chatId);
    expect(await release()).toMatchObject({ status: "unavailable", reason: "moved_on", httpStatus: 409 });
    expect(storedRecord()?.consumedAt).toEqual(expect.any(Number));
  });

  it("is a no-op on an open start and refuses other accounts and unknown starts", async () => {
    expect(await release()).toEqual({ status: "released", httpStatus: 200 });
    expect(storedRecord()?.consumedAt).toBeNull();
    expect(await consume()).toMatchObject({ status: "started" });
    await expect(release({ user: { id: "intruder", email: "someone@example.com", provider: "email" } })).rejects.toBeInstanceOf(QuickStartDenied);
    await expect(release({ user: { ...owner, provider: KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER } })).rejects.toBeInstanceOf(QuickStartDenied);
    expect(await release({ id: "00000000-0000-4000-8000-000000000000" })).toMatchObject({ status: "unavailable", reason: "not_found" });
    expect(await release({ chatId: "other-chat" })).toMatchObject({ status: "unavailable", reason: "not_found" });
    expect(storedRecord()?.consumedAt).toEqual(expect.any(Number));
  });
});

describe("admitQuickStartTurn", () => {
  it("admits the start's first turn and refuses the next one, a later version and another start", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    expect(await admit()).toBe("open");
    expect(await admit({ id: "00000000-0000-4000-8000-000000000000" })).toBe("not_found");
    expect(await admit({ chatId: "other-chat" })).toBe("not_found");
    expect(await admit({ projectId: "other-project" })).toBe("not_found");
    expect(await addTurn()).toBe("added");
    expect(await admit()).toBe("taken");
  });

  it("refuses a turn once the chat has a version after the draft, even without the start's turn", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    laterVersion();
    expect(await admit()).toBe("taken");
    expect(await addTurn()).toBe("taken");
    expect(turns()).toEqual([]);
  });
});

// Fel 2 and fynd 3: `byggstart` says a build reached the server, and it cannot part from the turn.
describe("addFirstBuildTurn", () => {
  const byggstart = { path: `/kostnadsfri/${slug}/byggstart`, user_id: ownerId, referrer: correlation };

  it("writes the turn, sentAt, receivedAt and byggstart together, once, under the invitation's row lock", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    expect(events()).toEqual([]);
    expect(await addTurn()).toBe("added");
    expect(turns()).toHaveLength(1);
    expect(storedRecord()).toMatchObject({ consumedAt: expect.any(Number), sentAt: expect.any(Number), receivedAt: expect.any(Number) });
    expect(events()).toEqual([byggstart]);
    expect(fixture.locks).toContain("kostnadsfri_pages");
    // A second turn of the start writes nothing; a later change in the chat writes only its turn.
    expect(await addTurn()).toBe("taken");
    expect(await addTurn({ quickStartId: null })).toBe("added");
    expect(turns()).toHaveLength(2);
    expect(events()).toHaveLength(1);
  });

  it("writes byggstart for a campaign first build typed in the chat, without taking the start", async () => {
    expect(await addTurn({ quickStartId: null })).toBe("added");
    expect(storedRecord()).toMatchObject({ consumedAt: null, receivedAt: expect.any(Number) });
    expect(storedRecord()).not.toHaveProperty("sentAt");
    expect(events()).toEqual([byggstart]);
  });

  it("writes neither the turn nor the start when the step row fails, and both on the next attempt", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    fixture.db.exec("ALTER TABLE page_views RENAME TO page_views_away");
    await expect(addTurn()).rejects.toThrow();
    expect(turns()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("sentAt");
    expect(storedRecord()).not.toHaveProperty("receivedAt");
    fixture.db.exec("ALTER TABLE page_views_away RENAME TO page_views");
    // The failed turn never built, so the start is still open, and the retry writes both.
    expect(await admit()).toBe("open");
    expect(await consume()).toMatchObject({ status: "started" });
    expect(await addTurn()).toBe("added");
    expect(turns()).toHaveLength(1);
    expect(events()).toEqual([byggstart]);
  });

  it("writes the turn as it is in a chat no invitation points at, and refuses the start's id there", async () => {
    expect(await addTurn({ chatId: "other-chat", quickStartId: null })).toBe("added");
    expect(await addTurn({ projectId: "other-project", quickStartId: null })).toBe("added");
    expect(await addTurn({ chatId: "other-chat" })).toBe("taken");
    expect(turns()).toHaveLength(2);
    expect(events()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("receivedAt");
  });

  it("writes no byggstart for a start that got its row at the consume (firstConsumedAt)", async () => {
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickStart.firstConsumedAt', 5)").run();
    expect(await addTurn({ quickStartId: null })).toBe("added");
    expect(events()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("receivedAt");
  });
});

// Fynd 1: the build route's order for a turn carrying the start, with the real
// chat lock (memory): lock, admission (before the credit gate), the turn, the build.
describe("one build per start", () => {
  let builds: string[];

  beforeEach(async () => {
    builds = [];
    const actual = await vi.importActual<typeof import("@/lib/gen/stream/generation-lock")>("@/lib/gen/stream/generation-lock");
    effects.lockHeld.mockImplementation(actual.isChatGenerationLockHeld);
  });

  async function routeTurn(tab: string, during: { beforeTurn?: () => Promise<void>; afterTurn?: () => Promise<void> } = {}) {
    const locked = await acquireChatGenerationLock(chatId);
    if (locked.status !== "acquired") return "generation_in_progress";
    try {
      if (await admit() !== "open") return "quick_start_taken";
      // The credit gate runs here; the free slot is settled with the version below.
      await during.beforeTurn?.();
      if (await addTurn() === "taken") return "quick_start_taken";
      await during.afterTurn?.();
      builds.push(tab);
      laterVersion();
      return "built";
    } finally {
      await releaseChatGenerationLock(locked.lock);
    }
  }

  it("steps 1–4: two tabs with the prompt give one turn, one byggstart and one build", async () => {
    // 1. Both tabs open the mail link and trade the id: both get the prompt.
    const traded = await Promise.all([consume(), consume()]);
    expect(traded.map((result) => result.status)).toEqual(["started", "started"]);
    const seen: Record<string, unknown> = {};
    // 2. Tab A's send takes the chat's lock and is admitted.
    const a = await routeTurn("A", {
      // While A's brief runs, B asks again: nothing is decided yet.
      beforeTurn: async () => {
        seen.consumeDuringBrief = (await consume()).status;
      },
      // 3. Tab B's send arrives while A builds: the lock refuses it, and B's next ask hears `consumed`.
      afterTurn: async () => {
        seen.sendDuringBuild = await routeTurn("B");
        const asked = await consume();
        seen.consumeDuringBuild = asked.status === "unavailable" ? asked.reason : asked.status;
      },
    });
    expect(a).toBe("built");
    expect(seen).toEqual({ consumeDuringBrief: "busy", sendDuringBuild: "generation_in_progress", consumeDuringBuild: "consumed" });
    // 4. Tab B sends again once A's lock is free: refused before the credit gate.
    expect(await routeTurn("B")).toBe("quick_start_taken");
    expect(builds).toEqual(["A"]);
    expect(turns()).toHaveLength(1);
    expect(events()).toHaveLength(1);
  });

  it("step 5: a frozen tab that wakes after the build, or after a build that died, builds nothing", async () => {
    expect((await Promise.all([consume(), consume()])).map((result) => result.status)).toEqual(["started", "started"]);
    // A's build died after its turn was written (no version); its lock is gone.
    const locked = await acquireChatGenerationLock(chatId);
    if (locked.status !== "acquired") throw new Error("unreachable");
    expect(await admit()).toBe("open");
    expect(await addTurn()).toBe("added");
    await releaseChatGenerationLock(locked.lock);
    // B wakes and sends its old prompt.
    expect(await routeTurn("B")).toBe("quick_start_taken");
    // Or A's build finished first.
    laterVersion();
    expect(await routeTurn("B")).toBe("quick_start_taken");
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "moved_on" });
    expect(builds).toEqual([]);
    expect(turns()).toHaveLength(1);
    expect(events()).toHaveLength(1);
  });

  it("answers busy while a writer's short claim holds the chat", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    const during = await withChatWriteLock(chatId, () => consume());
    expect(during).toMatchObject({ status: "written", value: { status: "busy", httpStatus: 503 } });
    expect(await consume()).toMatchObject({ status: "started" });
  });
});

describe("readCampaignFirstBuildInput", () => {
  const read = (overrides: Partial<Parameters<typeof readCampaignFirstBuildInput>[0]> = {}) =>
    readCampaignFirstBuildInput({ projectId, chatId, ...overrides });
  const editExtra = (edit: (extra: Record<string, unknown>) => void) => {
    const extra = JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)) as Record<string, unknown>;
    edit(extra);
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = ?").run(JSON.stringify(extra));
  };
  const breakDraft = () => editExtra((extra) => { (extra.quickDemo as Record<string, unknown>).site = { companyName: 42 }; });

  it("reads the draft, the company's facts and Alina's answers for the chat the invitation's builder points at", async () => {
    const input = await read();
    expect(input).toMatchObject({ site: { companyName: "Provekafé AB" }, activity: "Kafé med kaffe och bakverk.", answers: record.answers });
  });

  // «Gäller inte»: the turn is an ordinary build, exactly as before the unreadable outcome existed.
  it("answers null when the phase does not apply", async () => {
    expect(await read({ projectId: "other-project" })).toBeNull();
    expect(await read({ chatId: "other-chat" })).toBeNull();
    editExtra((extra) => { delete extra.quickDemo; });
    expect(await read()).toBeNull();
  });

  it("answers null for a draft the policy does not let the builder read: flag off, opted out, closed by hand", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(await read()).toBeNull();
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    editExtra((extra) => { extra.unsubscribedAt = new Date().toISOString(); });
    expect(await read()).toBeNull();
    editExtra((extra) => { delete extra.unsubscribedAt; });
    fixture.db.prepare("UPDATE kostnadsfri_pages SET status = 'expired'").run();
    expect(await read()).toBeNull();
  });

  it("answers unreadable_draft, not null, when the builder points at this chat but the stored draft cannot be read", async () => {
    breakDraft();
    expect(await read()).toBe("unreadable_draft");
    editExtra((extra) => { (extra.quickDemo as Record<string, unknown>).version = 2; });
    expect(await read()).toBe("unreadable_draft");
    // Still «gäller inte» for another chat, or a draft the policy keeps closed.
    expect(await read({ chatId: "other-chat" })).toBeNull();
    fixture.db.prepare("UPDATE kostnadsfri_pages SET status = 'expired'").run();
    expect(await read()).toBeNull();
  });
});

// Owner decision 2026-12-12: the register's address is Alina's analysis basis,
// read on the server for the invitation's own chat and account only.
describe("readCampaignRegisterAddress", () => {
  const read = (overrides: Partial<Parameters<typeof readCampaignRegisterAddress>[0]> = {}) =>
    readCampaignRegisterAddress({ projectId, chatId, userId: ownerId, ...overrides });
  const setProfile = (profile: Record<string, unknown>) => {
    const extra = JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)) as Record<string, unknown>;
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = ?").run(JSON.stringify({ ...extra, profile }));
  };
  beforeEach(() => setProfile({ streetAddress: "Kafégatan 1", postalCode: "41101", city: "Göteborg", orgNumber: "556000-0000" }));

  it("reads the address for the chat the invitation's builder points at, in one query", async () => {
    effects.select.mockClear();
    expect(await read()).toEqual({ street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" });
    expect(effects.select).toHaveBeenCalledTimes(1);
  });

  // Coordinator's decision 2026-12-12: same invitation, same register data and
  // the same account binding, whether the builder came from the mail's link or
  // the classic key or password (a marker without `origin`).
  it("reads the address whichever way the invitation's builder was opened", async () => {
    const marker = () => (JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)) as
      { quickBuilder: Record<string, unknown> }).quickBuilder;
    expect(marker()).not.toHaveProperty("origin");
    expect(await read()).toEqual({ street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" });
    const extra = JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)) as Record<string, unknown>;
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = ?")
      .run(JSON.stringify({ ...extra, quickBuilder: { ...(extra.quickBuilder as object), origin: "mail" } }));
    expect(marker()).toHaveProperty("origin", "mail");
    expect(await read()).toEqual({ street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" });
  });

  it("answers null for another chat, project or account, or an invitation bound elsewhere", async () => {
    expect(await read({ chatId: "other-chat" })).toBeNull();
    expect(await read({ projectId: "other-project" })).toBeNull();
    expect(await read({ userId: "someone-else" })).toBeNull();
    fixture.db.prepare("UPDATE kostnadsfri_campaign_entitlements SET invitation_slug = 'annan-inbjudan'").run();
    expect(await read()).toBeNull();
  });

  // Dokument 06 §3: the owner check and the continuity hold when the company
  // saves the campaign account. The real transfer moves the binding and the
  // project (same id, so Företagsuppgifter on `project_data` stay with it).
  it("follows the binding to the company's own account when the campaign account is saved", async () => {
    const { transferKostnadsfriCampaignAccount } = await import("./kostnadsfri-account");
    for (const table of ["prompt_handoffs", "media_library"]) fixture.db.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("id" TEXT, "user_id" TEXT)`);
    fixture.db.prepare("INSERT INTO users (id, email, provider) VALUES ('company-own', 'agare@kafe.se', 'email')").run();
    expect(await transferKostnadsfriCampaignAccount({ campaignUserId: ownerId, targetUserId: "company-own" }))
      .toEqual({ status: "transferred", projects: 1 });
    expect(fixture.db.prepare("SELECT id, user_id FROM app_projects").all()).toEqual([{ id: projectId, user_id: "company-own" }]);
    expect(await read({ userId: "company-own" })).toEqual({ street: "Kafégatan 1", postalCode: "411 01", city: "Göteborg" });
    // The saved campaign account no longer signs in, and its id reads nothing.
    expect(await read()).toBeNull();
  });

  it("answers null for a c/o address and for an incomplete one", async () => {
    setProfile({ streetAddress: "c/o Revisor AB, Kafégatan 1", postalCode: "41101", city: "Göteborg" });
    expect(await read()).toBeNull();
    setProfile({ streetAddress: "Kafégatan 1", city: "Göteborg" });
    expect(await read()).toBeNull();
  });

  it("answers null where the draft may not be read: flag off, opted out, closed by hand", async () => {
    vi.stubEnv("QUICK_KOSTNADSFRI", "0");
    expect(await read()).toBeNull();
    vi.stubEnv("QUICK_KOSTNADSFRI", "1");
    const extra = JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data)) as Record<string, unknown>;
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = ?").run(JSON.stringify({ ...extra, unsubscribedAt: new Date().toISOString() }));
    expect(await read()).toBeNull();
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = ?").run(JSON.stringify(extra));
    expect(await read()).not.toBeNull();
    fixture.db.prepare("UPDATE kostnadsfri_pages SET status = 'expired'").run();
    expect(await read()).toBeNull();
  });
});
