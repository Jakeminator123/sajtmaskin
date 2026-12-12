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
import { readQuickStartRecord, type QuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import {
  consumeQuickStart, QUICK_START_MESSAGES, QuickStartDenied, readCampaignFirstBuildInput, recordQuickStartReceived, releaseQuickStart,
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
// The chat's build lock, read when a taken start is asked for again.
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
const receive = (overrides: Partial<Parameters<typeof recordQuickStartReceived>[0]> = {}) =>
  recordQuickStartReceived({ projectId, chatId, userId: ownerId, sessionId: "guest", userAgent: "test", ...overrides });
/** The build route has written the customer's turn: the build reached the server. */
const customerTurn = () =>
  fixture.db.prepare("INSERT INTO engine_messages (id, chat_id, role, content) VALUES ('turn-1', ?, 'user', 'Bygg')").run(chatId);

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "quick-start-test-only");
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
    // Taken, but nothing reached the server yet: still ready. Once the turn is in, it is taken.
    expect(await consume({ checkOnly: true })).toMatchObject({ status: "ready" });
    customerTurn();
    expect(await consume({ checkOnly: true })).toMatchObject({ status: "unavailable", reason: "consumed" });
    expect(events()).toEqual([]);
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
    // `byggstart` belongs to the build route (recordQuickStartReceived), not to the trade.
    expect(events()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("firstConsumedAt");

    customerTurn();
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "consumed", httpStatus: 409 });
    expect(QUICK_START_MESSAGES.consumed).toBe("Bygget har redan startats. Följ det i chatten här i byggaren.");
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

  it("refuses a taken start while a build holds the chat's lock, before asking the policy", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    effects.policy.mockClear();
    // Tab A's send reached the server and holds the lock (or the lock cannot be read).
    effects.lockHeld.mockResolvedValue(true);
    expect(await consume()).toMatchObject({ status: "unavailable", reason: "consumed", httpStatus: 409 });
    expect(await consume({ checkOnly: true })).toMatchObject({ status: "unavailable", reason: "consumed" });
    expect(effects.policy).not.toHaveBeenCalled();
    expect(effects.lockHeld).toHaveBeenCalledWith(chatId);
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

  // Two tabs both get the prompt; the build route's chat lock and stale-base gate let one build through.
  it("gives both of two concurrent tabs the prompt while nothing reached the server, and neither once a build did", async () => {
    const results = await Promise.all([consume(), consume()]);
    expect(results.map((result) => result.status)).toEqual(["started", "started"]);
    customerTurn();
    const later = await Promise.all([consume(), consume()]);
    expect(later.map((result) => result.status === "unavailable" && result.reason)).toEqual(["consumed", "consumed"]);
    expect(events()).toEqual([]);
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
    expect(await release()).toEqual({ status: "released", httpStatus: 200 });
    expect(storedRecord()).toMatchObject({ consumedAt: null, answers: record.answers });

    // A failed build wrote the customer's turn: the open start still runs (the builder's «Försök igen»).
    customerTurn();
    expect(await consume()).toMatchObject({ status: "started" });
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

// Fel 2: `byggstart` says a build reached the server, not that a page got the prompt.
describe("recordQuickStartReceived", () => {
  it("writes byggstart once, when the build route takes the first build, with the correlation stored at bygge", async () => {
    expect(await consume()).toMatchObject({ status: "started" });
    expect(events()).toEqual([]);
    await receive();
    expect(events()).toEqual([{ path: `/kostnadsfri/${slug}/byggstart`, user_id: ownerId, referrer: correlation }]);
    expect(storedRecord()?.receivedAt).toEqual(expect.any(Number));
    expect(fixture.locks).toContain("kostnadsfri_pages");
    // A second turn (a retry after a failed build, a later change) writes nothing.
    await receive();
    expect(events()).toHaveLength(1);
    expect(storedRecord()?.consumedAt).toEqual(expect.any(Number));
  });

  it("writes nothing for another chat or project, or for a start that already got its row at the consume", async () => {
    await receive({ chatId: "other-chat" });
    await receive({ projectId: "other-project" });
    expect(events()).toEqual([]);
    fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickStart.firstConsumedAt', 5)").run();
    await receive();
    expect(events()).toEqual([]);
    expect(storedRecord()).not.toHaveProperty("receivedAt");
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
