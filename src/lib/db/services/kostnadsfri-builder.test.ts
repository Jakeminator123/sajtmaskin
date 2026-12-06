// @vitest-environment node
import { createHash } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { getTableColumns, getTableName } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appProjects, domainOrders, engineChats, engineMessages, engineVersions, generationTelemetry,
  kostnadsfriCampaignEntitlements, kostnadsfriMailEvents, kostnadsfriPages, pageViews, projectData, users,
} from "@/lib/db/schema";
import { KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER, KOSTNADSFRI_CAMPAIGN_PROVIDER } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { newQuickDemo, quickInviteUrl, QUICK_ATTEMPT_LIMIT, QUICK_EDIT_LEASE_MS } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import type { KostnadsfriPage } from "./shared";
import { openQuickBuilder } from "./kostnadsfri-builder";

const effects = vi.hoisted(() => ({ invalidate: vi.fn(), transaction: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ db: { transaction: effects.transaction }, dbConfigured: true }));
vi.mock("@/lib/projects/project-list-cache", () => ({ invalidateProjectListCache: effects.invalidate }));

// The real service, repositories and Drizzle SQL run through an in-memory
// adapter. The FIFO models write transactions and actual SQLite savepoints
// exercise rollback. It does not model independent PostgreSQL row locks.
function createFixture() {
  const db = new DatabaseSync(":memory:");
  db.function("now", () => new Date().toISOString());
  db.function("btrim", (value) => value == null ? null : String(value).trim());
  db.function("md5", { deterministic: true }, (value) => createHash("md5").update(String(value)).digest("hex"));
  db.function("jsonb_concat", (left, right) => JSON.stringify({ ...JSON.parse(String(left)), ...JSON.parse(String(right)) }));
  const tables: Array<[PgTable, string?]> = [
    [appProjects, "PRIMARY KEY (id)"], [domainOrders], [engineChats, "PRIMARY KEY (id)"],
    [engineMessages, "PRIMARY KEY (id)"], [engineVersions, "PRIMARY KEY (id), UNIQUE (chat_id, version_number)"],
    [generationTelemetry, "PRIMARY KEY (id)"], [kostnadsfriCampaignEntitlements, "PRIMARY KEY (id), UNIQUE (project_id), UNIQUE (invitation_slug)"],
    [kostnadsfriMailEvents, "PRIMARY KEY (message_id)"], [kostnadsfriPages, "PRIMARY KEY (id), UNIQUE (slug)"],
    [pageViews], [projectData, "PRIMARY KEY (project_id)"], [users, "PRIMARY KEY (id), UNIQUE (email)"],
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
  let tail: Promise<unknown> = Promise.resolve();
  let failTelemetry = false;
  let savepoint = 0;
  const invitationLocks: unknown[] = [];
  const writer = drizzle(async (query, params) => {
    if (/^select pg_advisory_xact_lock\b/i.test(query)) return { rows: [] };
    if (/from "kostnadsfri_pages".* for update$/i.test(query)) invitationLocks.push(params[0]);
    if (failTelemetry && /^insert into "generation_telemetry"/i.test(query)) {
      failTelemetry = false;
      throw new Error("fixture telemetry write interrupted");
    }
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
  type Work<T> = (transaction: typeof writer) => Promise<T>;
  async function nestedTransaction<T>(callback: Work<T>) {
    const name = `nested_${++savepoint}`;
    db.exec(`SAVEPOINT ${name}`);
    try {
      const result = await callback(writer);
      db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    }
  }
  const execute = writer.execute.bind(writer);
  Object.assign(writer, {
    transaction: nestedTransaction,
    // pg-proxy returns raw rows directly, while the repository uses node-pg's result envelope.
    async execute(query: Parameters<typeof execute>[0]) { return { rows: await execute(query) }; },
  });
  function transaction<T>(callback: Work<T>) {
    const result = tail.then(async () => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await callback(writer);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
    tail = result.catch(() => undefined);
    return result;
  }
  return { db, transaction, invitationLocks, interruptTelemetry() { failTelemetry = true; } };
}

const slug = "provekafe-ab";
const ownerId = "campaign-owner";
const sessionId = "guest-session";
let fixture: ReturnType<typeof createFixture>;
let input: Parameters<typeof openQuickBuilder>[0];
let draft: ReturnType<typeof newQuickDemo>;

function persistedRows() {
  return {
    projects: fixture.db.prepare("SELECT * FROM app_projects").all(),
    chats: fixture.db.prepare("SELECT * FROM engine_chats").all(),
    messages: fixture.db.prepare("SELECT * FROM engine_messages").all(),
    versions: fixture.db.prepare("SELECT * FROM engine_versions").all(),
    entitlements: fixture.db.prepare("SELECT * FROM kostnadsfri_campaign_entitlements").all(),
    projectData: fixture.db.prepare("SELECT * FROM project_data").all(),
    telemetry: fixture.db.prepare("SELECT * FROM generation_telemetry").all(),
    events: fixture.db.prepare("SELECT path FROM page_views ORDER BY id").all().map(row => row.path),
  };
}

beforeEach(() => {
  vi.stubEnv("QUICK_KOSTNADSFRI", "1");
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", "quick-builder-test-only");
  fixture = createFixture();
  effects.transaction.mockImplementation(fixture.transaction);
  effects.invalidate.mockReset().mockResolvedValue(undefined);
  const site = prepareQuickSite({ companyName: "Provekafé AB", industry: "Restaurang/Café", businessDescription: "Kafé med kaffe och bakverk." })!;
  draft = newQuickDemo(site);
  const extra = { quickDemo: draft, profile: { orgNumber: "5560000000" } };
  const page = { id: 17, slug, company_name: site.companyName, status: "active", expires_at: null, extra_data: extra } as KostnadsfriPage;
  fixture.db.prepare("INSERT INTO kostnadsfri_pages (id, slug, company_name, industry, status, extra_data) VALUES (?, ?, ?, ?, ?, ?)")
    .run(page.id, slug, page.company_name, "Restaurang/Café", "active", JSON.stringify(extra));
  fixture.db.prepare("INSERT INTO users (id, email, provider) VALUES (?, ?, ?)").run(ownerId, kostnadsfriCampaignEmail(slug), KOSTNADSFRI_CAMPAIGN_PROVIDER);
  const url = new URL(quickInviteUrl(page, draft));
  input = { slug, sessionId, userId: ownerId, viewKey: url.searchParams.get("visa"), editKey: new URLSearchParams(url.hash.slice(1)).get("demo")! };
});

afterEach(() => {
  fixture.db.close();
  vi.unstubAllEnvs();
});

describe("openQuickBuilder transaction", () => {
  it.each([
    { pageId: 17, acceptedAt: "2026-11-01T09:00:00Z", shouldBind: true },
    { pageId: 18, acceptedAt: "2026-11-01T09:00:00Z", shouldBind: false },
    { pageId: 17, acceptedAt: null, shouldBind: false },
  ])("validates the exact page and SMTP acceptance at activation ($pageId, $acceptedAt)", async ({ pageId, acceptedAt, shouldBind }) => {
    const mailId = "a".repeat(32);
    fixture.db.prepare("INSERT INTO kostnadsfri_mail_events (message_id, slug, kostnadsfri_page_id, outcome, smtp_accepted_at) VALUES (?, ?, ?, 'accepted', ?)")
      .run(mailId, slug, pageId, acceptedAt);
    await openQuickBuilder({ ...input, correlation: `kostnadsfri-klick/rent/${mailId}` });
    expect(persistedRows().entitlements[0].mail_message_id).toBe(shouldBind ? mailId : null);
  });

  it("publishes one ordinary project, editable v1 and baseline across concurrent opens and replays", async () => {
    const [first, second] = await Promise.all([openQuickBuilder(input), openQuickBuilder({ ...input, sessionId: "second-session" })]);
    const replay = await openQuickBuilder(input);
    expect(second.marker).toEqual(first.marker);
    expect(replay.marker).toEqual(first.marker);
    expect(fixture.invitationLocks).toEqual([slug, slug, slug]);
    const { projectId, chatId, initialVersionId } = first.marker;
    const rows = persistedRows();
    expect(rows.projects).toEqual([expect.objectContaining({ id: projectId, user_id: ownerId, name: "Provekafé AB" })]);
    expect(rows.chats).toEqual([expect.objectContaining({ id: chatId, project_id: projectId })]);
    expect(rows.versions).toEqual([expect.objectContaining({ id: initialVersionId, chat_id: chatId, version_number: 1, edit_kind: "imported_repo" })]);
    expect(rows.messages).toEqual([expect.objectContaining({ id: rows.versions[0].message_id, chat_id: chatId, role: "assistant" })]);
    expect(rows.entitlements).toEqual([expect.objectContaining({ project_id: projectId, user_id: ownerId, initial_chat_id: chatId, initial_version_id: initialVersionId, kostnadsfri_page_id: 17 })]);
    const files = JSON.parse(String(rows.versions[0].files_json)) as Array<{ path: string; content: string }>;
    expect(files.map(file => file.path)).toEqual(expect.arrayContaining(["package.json", "app/layout.tsx", "app/page.tsx", "app/globals.css", "public/bilder/foto-1.webp"]));
    expect(files.find(file => file.path === "app/page.tsx")?.content).toMatch(/<h1[ >]/);
    expect(files.find(file => file.path === "app/page.tsx")?.content).not.toMatch(/iframe|dangerouslySetInnerHTML/);
    expect(rows.projectData).toEqual([expect.objectContaining({ project_id: projectId, chat_id: chatId, current_code: files.find(file => file.path === "app/page.tsx")?.content })]);
    // H19: kampanjens gratisbygge startar på förvalet Hög.
    expect(JSON.parse(String(rows.chats[0].orchestration_snapshot))).toMatchObject({ importedRepoMode: true, lastVersionId: initialVersionId, modelTier: "premium" });
    expect(rows.telemetry).toEqual([expect.objectContaining({ version_id: initialVersionId, chat_id: chatId, preview_success: null })]);
    expect(rows.events).toEqual([`/kostnadsfri/${slug}/demokonto`, `/kostnadsfri/${slug}/skapad`]);
    expect(effects.invalidate).toHaveBeenCalledOnce();
  });

  it("rolls back every write if baseline telemetry fails, then succeeds on retry", async () => {
    fixture.interruptTelemetry();
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ cause: { message: "fixture telemetry write interrupted" } });
    expect(persistedRows()).toEqual({ projects: [], chats: [], messages: [], versions: [], entitlements: [], projectData: [], telemetry: [], events: [] });
    const extra = fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get();
    expect(JSON.parse(String(extra?.extra_data))).not.toHaveProperty("quickBuilder");
    expect(effects.invalidate).not.toHaveBeenCalled();
    const { marker } = await openQuickBuilder(input);
    const rows = persistedRows();
    expect(rows.projects).toHaveLength(1);
    expect(rows.telemetry).toEqual([expect.objectContaining({ version_id: marker.initialVersionId, preview_success: null })]);
    expect(JSON.parse(String(rows.chats[0].orchestration_snapshot))).toMatchObject({ lastVersionId: marker.initialVersionId });
  });

  it("waits for an active text edit and preserves spent turns after that lease expires", async () => {
    const pending = { id: "attempt", lease: "lease", since: Date.now() };
    const update = fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickDemo', json(?))");
    update.run(JSON.stringify({ ...draft, pending, completed: ["text-turn"] }));
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 409 });
    expect(persistedRows().projects).toHaveLength(0);
    update.run(JSON.stringify({ ...draft, pending: { ...pending, since: Date.now() - QUICK_EDIT_LEASE_MS - 1000 }, completed: ["text-turn"] }));
    const opened = await openQuickBuilder(input);
    expect(opened.marker.priorTextEdits).toBe(1);
    expect(opened.draft).toMatchObject({ pending: null, attempts: QUICK_ATTEMPT_LIMIT });
  });

  it.each([
    ["transfer", "UPDATE users SET provider = ?", KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER],
    ["unsubscribe", "UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.unsubscribedAt', ?)", new Date().toISOString()],
    ["expiry", "UPDATE kostnadsfri_pages SET expires_at = ?", new Date(0).toISOString()],
  ])("denies a replay after %s without allocating another project", async (_type, statement, value) => {
    await openQuickBuilder(input);
    fixture.db.prepare(statement).run(value);
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 403 });
    expect(persistedRows().projects).toHaveLength(1);
    expect(persistedRows().versions).toHaveLength(1);
  });

  it("preserves a legacy invitation binding instead of replacing its project", async () => {
    fixture.db.prepare("INSERT INTO kostnadsfri_campaign_entitlements (id, invitation_slug, project_id, user_id) VALUES (?, ?, ?, ?)")
      .run("legacy-entitlement", slug, "legacy-project", ownerId);
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 409 });
    expect(persistedRows().entitlements).toEqual([expect.objectContaining({ id: "legacy-entitlement", project_id: "legacy-project" })]);
    expect(persistedRows().projects).toHaveLength(0);
  });
});
