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
import { KOSTNADSFRI_DRAFT_EDIT_KIND } from "@/lib/kostnadsfri/draft-version";
import { newQuickDemo, quickInviteUrl, QUICK_ATTEMPT_LIMIT, QUICK_EDIT_LEASE_MS } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { prepareQuickMailTokens } from "@/lib/kostnadsfri/quick-mail-link";
import { QUICK_START_ID_PATTERN, readQuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import { buildCampaignFirstBuildContext } from "@/lib/kostnadsfri/campaign-first-build";
import { DRAFT_LAYOUTS, draftLookLayout, draftLookPalette, type DraftLookId } from "@/lib/kostnadsfri/draft-look";
import { isThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { QUICK_THEMES } from "@/lib/kostnadsfri/quick-site-themes";
import type { KostnadsfriPage } from "./shared";
import { openQuickBuilder } from "./kostnadsfri-builder";
import { readCampaignFirstBuildInput } from "./kostnadsfri-quick-start";

const effects = vi.hoisted(() => ({ invalidate: vi.fn(), transaction: vi.fn(), select: vi.fn(), lockHeld: vi.fn(async () => false) }));
vi.mock("@/lib/db/client", () => ({ db: { transaction: effects.transaction, select: effects.select }, dbConfigured: true }));
vi.mock("@/lib/projects/project-list-cache", () => ({ invalidateProjectListCache: effects.invalidate }));
vi.mock("@/lib/gen/stream/generation-lock", async (original) => ({
  ...await original<typeof import("@/lib/gen/stream/generation-lock")>(),
  isChatGenerationLockHeld: effects.lockHeld,
}));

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
  let failProjectData = false;
  let savepoint = 0;
  const invitationLocks: unknown[] = [];
  const writer = drizzle(async (query, params) => {
    if (/^select pg_advisory_xact_lock\b/i.test(query)) return { rows: [] };
    if (/from "kostnadsfri_pages".* for update$/i.test(query)) invitationLocks.push(params[0]);
    if (failTelemetry && /^insert into "generation_telemetry"/i.test(query)) {
      failTelemetry = false;
      throw new Error("fixture telemetry write interrupted");
    }
    if (failProjectData && /^insert into "project_data"/i.test(query)) {
      failProjectData = false;
      throw new Error("fixture project data write interrupted");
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
  return { db, writer, transaction, invitationLocks, interruptTelemetry() { failTelemetry = true; },
    interruptProjectData() { failProjectData = true; } };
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
  effects.select.mockImplementation((...args: Parameters<typeof fixture.writer.select>) => fixture.writer.select(...args));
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
    // Opened with the long view key and edit key (the password path's quick link): no mail origin, no D5 guards.
    expect(first.marker).not.toHaveProperty("origin");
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
    // Kampanjens gratisbygge startar på förvalet Hög (ägarbeslut 2026-12-11).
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
  ])("denies a replay after %s without allocating another project", async (_type, statement, value) => {
    await openQuickBuilder(input);
    fixture.db.prepare(statement).run(value);
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 403 });
    expect(persistedRows().projects).toHaveLength(1);
    expect(persistedRows().versions).toHaveLength(1);
  });

  // Återinträde (ägarbeslut 2026-12-07): the same keys lead back to the same project.
  it("hands back the opened project after the invitation's end date and the proposal's time limit, never a new one", async () => {
    const first = await openQuickBuilder(input);
    fixture.db.prepare("UPDATE kostnadsfri_pages SET expires_at = ?").run(new Date(0).toISOString());
    const ended = await openQuickBuilder(input);
    expect(ended.marker).toEqual(first.marker);
    expect(ended.quickStartId).toBeNull();

    fixture.db.prepare("UPDATE kostnadsfri_pages SET expires_at = NULL").run();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(draft.expiresAt + 1);
      const late = await openQuickBuilder(input);
      expect(late.marker).toEqual(first.marker);
    } finally {
      vi.useRealTimers();
    }
    expect(persistedRows().projects).toHaveLength(1);
    expect(persistedRows().versions).toHaveLength(1);
    expect(persistedRows().entitlements).toHaveLength(1);
  });

  it("opens nothing once the owner has closed the invitation by hand, even with an opened project", async () => {
    await openQuickBuilder(input);
    fixture.db.prepare("UPDATE kostnadsfri_pages SET status = 'expired'").run();
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 403 });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(draft.expiresAt + 1);
      await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 403 });
    } finally {
      vi.useRealTimers();
    }
    expect(persistedRows().projects).toHaveLength(1);
  });

  it("opens nothing for a proposal past its time limit that never opened the builder", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(draft.expiresAt + 1);
      await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 403 });
    } finally {
      vi.useRealTimers();
    }
    expect(persistedRows().projects).toHaveLength(0);
  });

  describe("mail token start right and the pending Alina start", () => {
    const mailId = "b".repeat(32);
    let mailToken: string;
    const answers = [
      { questionId: "focus" as const, position: 1 as const, kind: "choice" as const, choiceId: "offering-0", label: "Kaffe" },
      { questionId: "action" as const, position: 2 as const, kind: "skipped" as const },
      { questionId: "edge" as const, position: 3 as const, kind: "text" as const, text: "Lugnt och varmt" },
    ];
    const storedExtra = () => JSON.parse(String(fixture.db.prepare("SELECT extra_data FROM kostnadsfri_pages").get()?.extra_data));
    beforeEach(() => {
      const page = { id: 17, slug, company_name: draft.site.companyName, status: "active", expires_at: null } as KostnadsfriPage;
      const prepared = prepareQuickMailTokens(page, draft, { mailId, variant: "rent" });
      draft = prepared.next!;
      mailToken = prepared.view;
      fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickDemo', json(?))").run(JSON.stringify(draft));
    });

    it("opens with the 27-char mail token alone but never with the long view key alone", async () => {
      await expect(openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: input.viewKey })).rejects.toMatchObject({ status: 403 });
      expect(persistedRows().projects).toHaveLength(0);
      const opened = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken });
      expect(opened.quickStartId).toBeNull();
      expect(storedExtra()).not.toHaveProperty("quickStart");
      // Without Alina's answers the draft stays an imported repository the customer edits.
      expect(persistedRows().versions[0].edit_kind).toBe("imported_repo");
      // D5: only a builder opened from the mail's own link carries the cost guards.
      expect(opened.marker.origin).toBe("mail");
      expect(storedExtra().quickBuilder.origin).toBe("mail");
      expect(persistedRows().events).toEqual([`/kostnadsfri/${slug}/demokonto`, `/kostnadsfri/${slug}/skapad`]);
    });

    it("stores one pending start with the project and writes the question and build steps in the same transaction", async () => {
      const opened = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken, start: { answers } });
      expect(opened.quickStartId).toMatch(QUICK_START_ID_PATTERN);
      const record = readQuickStartRecord(storedExtra());
      expect(record).toMatchObject({
        id: opened.quickStartId, projectId: opened.marker.projectId, chatId: opened.marker.chatId,
        initialVersionId: opened.marker.initialVersionId, answers, consumedAt: null,
        correlation: `kostnadsfri-klick/rent/${mailId}`,
      });
      expect(storedExtra()).toHaveProperty("quickBuilder");
      // The draft is a reference for the first build, not an imported repository:
      // no import baseline on the chat and no import telemetry row.
      const stored = persistedRows();
      expect(stored.versions).toEqual([expect.objectContaining({
        id: opened.marker.initialVersionId, version_number: 1, edit_kind: KOSTNADSFRI_DRAFT_EDIT_KIND,
      })]);
      expect(String(stored.chats[0].orchestration_snapshot)).not.toContain("importedRepo");
      expect(stored.telemetry).toHaveLength(0);
      expect(String(stored.messages[0].content)).toContain("ren startpunkt");
      expect(persistedRows().events).toEqual([
        `/kostnadsfri/${slug}/demokonto`, `/kostnadsfri/${slug}/skapad`,
        `/kostnadsfri/${slug}/fraga1-besvarad`, `/kostnadsfri/${slug}/fraga2-hoppad`, `/kostnadsfri/${slug}/fraga3-besvarad`,
        `/kostnadsfri/${slug}/bygge`,
      ]);
      const referrers = fixture.db.prepare("SELECT referrer FROM page_views WHERE path LIKE '%fraga%' OR path LIKE '%bygge'").all();
      expect(referrers.map(row => row.referrer)).toEqual(Array(4).fill(`kostnadsfri-klick/rent/${mailId}`));

      // A replay, even with new answers, returns the open id and overwrites nothing.
      const replay = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken,
        start: { answers: [{ questionId: "focus", position: 1, kind: "skipped" }] } });
      expect(replay.quickStartId).toBe(opened.quickStartId);
      expect(readQuickStartRecord(storedExtra())).toEqual(record);
      expect(persistedRows().events).toHaveLength(6);

      // Taken by the builder, but its build never reached the server (a lost answer,
      // a reload before the send): a later open hands the same id out again.
      fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickStart.consumedAt', ?)").run(Date.now());
      const reopen = () => openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken });
      expect((await reopen()).quickStartId).toBe(opened.quickStartId);
      // A held or unreadable lock decides nothing: the id goes out, and the builder waits.
      effects.lockHeld.mockResolvedValueOnce(true);
      expect((await reopen()).quickStartId).toBe(opened.quickStartId);
      expect(effects.lockHeld).toHaveBeenCalledWith(opened.marker.chatId);
      // A customer turn written without the start (a failed build's) is no build of it either.
      fixture.db.prepare("INSERT INTO engine_messages (id, chat_id, role, content) VALUES ('turn-1', ?, 'user', 'Bygg')").run(opened.marker.chatId);
      expect((await reopen()).quickStartId).toBe(opened.quickStartId);
      fixture.db.prepare("DELETE FROM engine_messages WHERE id = 'turn-1'").run();
      // The route took a turn carrying the start (`sentAt`), or a later version: no id.
      fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickStart.sentAt', ?)").run(Date.now());
      expect((await reopen()).quickStartId).toBeNull();
      fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_remove(extra_data, '$.quickStart.sentAt')").run();
      expect((await reopen()).quickStartId).toBe(opened.quickStartId);
      fixture.db.prepare("INSERT INTO engine_versions (id, chat_id, version_number, files_json) VALUES ('v2', ?, 2, '[]')").run(opened.marker.chatId);
      expect((await reopen()).quickStartId).toBeNull();
      expect(persistedRows().projects).toHaveLength(1);
    });

    it("stores the draft's look picked on the cube with the start, and the first build reads it as its reference", async () => {
      // A themed draft: the photo templates have one look.
      const site = prepareQuickSite({ companyName: "Jalles Taxi AB", industry: "Transport – Taxi", businessDescription: "Taxitrafik i Kiruna." })!;
      if (!isThemedQuickSite(site)) throw new Error("the fixture is a themed draft");
      const page = { id: 17, slug, company_name: site.companyName, status: "active", expires_at: null } as KostnadsfriPage;
      const prepared = prepareQuickMailTokens(page, newQuickDemo(site), { mailId, variant: "rent" });
      fixture.db.prepare("UPDATE kostnadsfri_pages SET extra_data = json_set(extra_data, '$.quickDemo', json(?))").run(JSON.stringify(prepared.next));
      const own = site.look as DraftLookId;
      // Another palette and another layout than the draft's own.
      const picked = ((own < 3 ? 3 : 0) + ((own + 1) % 3)) as DraftLookId;

      const opened = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: prepared.view, start: { answers: [], look: picked } });
      expect(readQuickStartRecord(storedExtra())).toMatchObject({ id: opened.quickStartId, answers: [], look: picked });
      // The builder's first version is the draft as the page showed it; the stored proposal keeps its own look.
      const files = JSON.parse(String(persistedRows().versions[0].files_json)) as Array<{ path: string; content: string }>;
      expect(files.find((file) => file.path === "app/layout.tsx")?.content).toContain(`l${draftLookLayout(picked)} p${draftLookPalette(picked)}`);
      expect(storedExtra().quickDemo.site.look).toBe(own);

      const input = await readCampaignFirstBuildInput({ projectId: opened.marker.projectId, chatId: opened.marker.chatId });
      if (!input || input === "unreadable_draft") throw new Error("the first build reads the invitation's start");
      expect(input.look).toBe(picked);
      const reference = buildCampaignFirstBuildContext(input);
      const palette = QUICK_THEMES[site.template].palettes[draftLookPalette(picked)];
      expect(reference).toContain(`- Colours: background ${palette[0]}, text ${palette[1]}`);
      expect(reference).toContain(`- Look chosen by the company: ${DRAFT_LAYOUTS[draftLookLayout(picked)].cue}`);
    });

    it("ignores answers sent with any other key and never stores a client-reported mail id on the new steps", async () => {
      const forged = `kostnadsfri-klick/animated/${"f".repeat(32)}`;
      // The classic page's long view key and edit key: the start is ignored, the old events keep what they stored.
      const classic = await openQuickBuilder({ ...input, correlation: forged, start: { answers } });
      expect(classic.quickStartId).toBeNull();
      expect(storedExtra()).not.toHaveProperty("quickStart");
      expect(fixture.db.prepare("SELECT path, referrer FROM page_views ORDER BY id").all()).toEqual([
        { path: `/kostnadsfri/${slug}/demokonto`, referrer: forged },
        { path: `/kostnadsfri/${slug}/skapad`, referrer: forged },
      ]);
    });

    it("stores only the server-verified mail id on the start and its steps, whatever the client reports", async () => {
      const forged = `kostnadsfri-klick/animated/${"f".repeat(32)}`;
      const opened = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken, correlation: forged, start: { answers } });
      expect(readQuickStartRecord(storedExtra())).toMatchObject({ id: opened.quickStartId, correlation: `kostnadsfri-klick/rent/${mailId}` });
      const steps = fixture.db.prepare("SELECT referrer FROM page_views WHERE path LIKE '%fraga%' OR path LIKE '%bygge'").all();
      expect(steps.map(row => row.referrer)).toEqual(Array(4).fill(`kostnadsfri-klick/rent/${mailId}`));
    });

    it("hands the open start back when the visitor comes back later with only the mail link (a capped day)", async () => {
      const opened = await openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken, start: { answers } });
      // A later visit: the returning view's «Fortsätt där ni slutade» sends no answers, another session.
      const later = await openQuickBuilder({ slug, sessionId: "next-day-session", userId: ownerId, viewKey: mailToken });
      expect(later.quickStartId).toBe(opened.quickStartId);
      expect(later.marker).toEqual(opened.marker);
      expect(persistedRows().projects).toHaveLength(1);
    });

    it("rolls the pending start back with the project when the transaction fails", async () => {
      // An Alina start writes no import telemetry, so a later write is interrupted instead.
      fixture.interruptProjectData();
      await expect(openQuickBuilder({ slug, sessionId, userId: ownerId, viewKey: mailToken, start: { answers } })).rejects.toBeTruthy();
      expect(storedExtra()).not.toHaveProperty("quickStart");
      expect(persistedRows().events).toEqual([]);
    });
  });

  it("preserves a legacy invitation binding instead of replacing its project", async () => {
    fixture.db.prepare("INSERT INTO kostnadsfri_campaign_entitlements (id, invitation_slug, project_id, user_id) VALUES (?, ?, ?, ?)")
      .run("legacy-entitlement", slug, "legacy-project", ownerId);
    await expect(openQuickBuilder(input)).rejects.toMatchObject({ status: 409 });
    expect(persistedRows().entitlements).toEqual([expect.objectContaining({ id: "legacy-entitlement", project_id: "legacy-project" })]);
    expect(persistedRows().projects).toHaveLength(0);
  });
});
