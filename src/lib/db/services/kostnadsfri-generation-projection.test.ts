import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

const rowsByTable = vi.hoisted(() => new Map<unknown, Record<string, unknown>[]>());

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("@/lib/db/client", async () => {
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const dialect = new PgDialect();
  type Row = Record<string, unknown>;
  type Chain = Promise<Row[]> & {
    where: (condition?: SQL) => Chain;
    orderBy: () => Chain;
    limit: () => Chain;
  };
  // Honours the conditions the B3 projection relies on (role, edit_kind, message_id);
  // every other condition (ids, chats) is left to the rows each test sets.
  const filtered = (rows: Row[], condition?: SQL): Row[] => {
    if (!condition) return rows;
    const { sql, params } = dialect.sqlToQuery(condition);
    const role = /"role" = \$(\d+)/.exec(sql);
    return rows.filter((row) =>
      (!role || row.role === params[Number(role[1]) - 1]) &&
      (!/"edit_kind" is null/.test(sql) || row.editKind == null) &&
      (!/"message_id" is not null/.test(sql) || row.messageId != null));
  };
  const query = (rows: Row[]): Chain => {
    const chain: Chain = Object.assign(Promise.resolve(rows), {
      where: (condition?: SQL) => query(filtered(rows, condition)),
      orderBy: () => chain,
      limit: () => chain,
    });
    return chain;
  };
  const select = () => ({ from: (table: PgTable) => query(rowsByTable.get(table) ?? []) });
  return { db: { select, selectDistinct: select } };
});

import {
  engineChats,
  engineGenerationLogs,
  engineMessages,
  engineVersions,
  generationBillings,
  kostnadsfriCampaignEntitlements,
  users,
} from "@/lib/db/schema";
import { getKostnadsfriGenerationBySlug } from "./kostnadsfri";

const entitlement = {
  id: "ent_1",
  invitation_slug: "acme-ab",
  project_id: "proj_1",
  user_id: "user_1",
  initial_chat_id: null as string | null,
  initial_version_id: null,
  initial_claimed_at: null,
  created_at: new Date("2026-10-18T21:00:17Z"),
};
const projectChat = {
  id: "chat_1",
  projectId: "proj_1",
  createdAt: new Date("2026-10-18T21:01:04Z"),
};
const projectVersions = [
  { id: "ver_2", chatId: "chat_1", createdAt: new Date("2026-10-18T21:10:58Z") },
  { id: "ver_1", chatId: "chat_1", createdAt: new Date("2026-10-18T21:05:00Z") },
];
const notStarted = { state: "not-started", completedAt: null, siteId: null };

beforeEach(() => {
  process.env.ADMIN_EMAILS = "admin@example.com";
  rowsByTable.clear();
  rowsByTable.set(kostnadsfriCampaignEntitlements, [entitlement]);
  rowsByTable.set(generationBillings, []);
  rowsByTable.set(users, [{ id: "user_1", email: "admin@example.com" }]);
});

describe("getKostnadsfriGenerationBySlug for an admin builder without a bound chat", () => {
  it("reports the project's first version as succeeded", async () => {
    rowsByTable.set(engineChats, [projectChat]);
    rowsByTable.set(engineVersions, projectVersions);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual({
      state: "succeeded",
      completedAt: "2026-10-18T21:05:00.000Z",
      siteId: "proj_1",
    });
  });

  it("reports a started chat without versions from its latest generation log", async () => {
    rowsByTable.set(engineChats, [projectChat]);
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_1", success: false, createdAt: new Date("2026-10-18T21:03:00Z") },
    ]);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual({ state: "failed", completedAt: null, siteId: null });
  });

  it("stays not-started when the project has no chat yet", async () => {
    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual(notStarted);
  });

  it("ignores chats and versions the project had before the invitation was redeemed", async () => {
    rowsByTable.set(engineChats, [
      { ...projectChat, createdAt: new Date("2026-10-01T09:00:00Z") },
    ]);
    rowsByTable.set(engineVersions, [
      { id: "ver_old", chatId: "chat_1", createdAt: new Date("2026-10-01T09:05:00Z") },
    ]);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual(notStarted);
  });

  it("counts a newer version on a chat that existed before redemption", async () => {
    rowsByTable.set(engineChats, [
      { ...projectChat, createdAt: new Date("2026-10-01T09:00:00Z") },
    ]);
    rowsByTable.set(engineVersions, [
      { id: "ver_old", chatId: "chat_1", createdAt: new Date("2026-10-01T09:05:00Z") },
      { id: "ver_new", chatId: "chat_1", createdAt: new Date("2026-10-18T21:20:00Z") },
    ]);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual({
      state: "succeeded",
      completedAt: "2026-10-18T21:20:00.000Z",
      siteId: "proj_1",
    });
  });
});

// Kriterium B3 (2026-12-12): importerad HTML räknas inte som lyckad AI-generering.
describe("getKostnadsfriGenerationBySlug with an imported initial version", () => {
  const bound = {
    ...entitlement,
    initial_chat_id: "chat_q",
    initial_version_id: "ver_draft",
    initial_claimed_at: new Date("2026-12-12T08:00:00Z"),
  };
  const draft = {
    id: "ver_draft", chatId: "chat_q", createdAt: new Date("2026-12-12T08:00:00Z"), editKind: "kostnadsfri_draft", messageId: "msg_intro",
  };
  const aiVersion = { id: "ver_ai", chatId: "chat_q", createdAt: new Date("2026-12-12T08:09:00Z"), editKind: null, messageId: "msg_ai" };
  // Every builder chat opens with Alina's assistant message next to the draft; only a customer turn starts a build.
  const intro = { chatId: "chat_q", role: "assistant" };
  const customerTurn = { chatId: "chat_q", role: "user", createdAt: new Date("2026-12-12T08:02:00Z") };

  beforeEach(() => {
    rowsByTable.set(kostnadsfriCampaignEntitlements, [bound]);
    rowsByTable.set(users, [{ id: "user_1", email: "kund@example.com" }]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T08:10:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not count the quick builder's draft as a succeeded generation", async () => {
    rowsByTable.set(engineVersions, [draft]);
    rowsByTable.set(engineMessages, [intro]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual(notStarted);
  });

  it("does not count an imported repo either, and is in progress once a customer turn reached the chat", async () => {
    rowsByTable.set(engineVersions, [{ ...draft, editKind: "imported_repo" }]);
    rowsByTable.set(engineMessages, [intro, customerTurn]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "in-progress", completedAt: null, siteId: null,
    });
  });

  // SM-187: a turn that ended without a build (a question to the customer, Avbryt) must not stay in progress.
  it("falls back to not-started when the latest customer turn is older than the in-progress window", async () => {
    rowsByTable.set(engineVersions, [draft]);
    rowsByTable.set(engineMessages, [intro, customerTurn]);
    vi.setSystemTime(new Date("2026-12-12T08:32:01Z")); // 30 min and 1 s after the turn

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual(notStarted);
  });

  it("stays in progress while the latest of several customer turns is fresh", async () => {
    rowsByTable.set(engineVersions, [draft]);
    rowsByTable.set(engineMessages, [intro, customerTurn,
      { ...customerTurn, createdAt: new Date("2026-12-12T09:00:00Z") }]);
    vi.setSystemTime(new Date("2026-12-12T09:15:00Z"));

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "in-progress", completedAt: null, siteId: null,
    });
  });

  it("reports a failed first build from the latest generation log", async () => {
    rowsByTable.set(engineVersions, [draft]);
    rowsByTable.set(engineMessages, [intro, customerTurn]);
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_q", success: false, createdAt: new Date("2026-12-12T08:05:00Z") },
    ]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "failed", completedAt: null, siteId: null,
    });
  });

  it("does not count the integration build's exact-file copy, which has no message, as an AI version", async () => {
    // finalize-design forks the imported repo into an F3 row without edit_kind and without message_id; the AI build then fails.
    rowsByTable.set(engineVersions, [{ ...draft, editKind: "imported_repo" },
      { id: "ver_f3", chatId: "chat_q", createdAt: new Date("2026-12-12T08:03:00Z"), editKind: null, messageId: null }]);
    rowsByTable.set(engineMessages, [intro, customerTurn]);
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_q", success: false, createdAt: new Date("2026-12-12T08:05:00Z") },
    ]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "failed", completedAt: null, siteId: null,
    });
  });

  it("reports the chat's first AI version as the succeeded generation", async () => {
    rowsByTable.set(engineVersions, [draft, aiVersion]);
    rowsByTable.set(engineMessages, [intro, customerTurn]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "succeeded", completedAt: "2026-12-12T08:09:00.000Z", siteId: "proj_1",
    });
  });

  it("keeps an AI-built initial version as succeeded, as before", async () => {
    rowsByTable.set(kostnadsfriCampaignEntitlements, [{ ...bound, initial_version_id: "ver_ai" }]);
    rowsByTable.set(engineVersions, [aiVersion]);

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "succeeded", completedAt: "2026-12-12T08:09:00.000Z", siteId: "proj_1",
    });
  });
});

describe("getKostnadsfriGenerationBySlug keeps the bound-chat projection", () => {
  it("does not fall back to project versions for a real recipient", async () => {
    rowsByTable.set(users, [{ id: "user_1", email: "kund@example.com" }]);
    rowsByTable.set(engineChats, [projectChat]);
    rowsByTable.set(engineVersions, projectVersions);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);

    expect(result.get("acme-ab")).toEqual(notStarted);
  });

  it("lets a bound campaign chat win over the project fallback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-18T21:10:00Z"));
    rowsByTable.set(kostnadsfriCampaignEntitlements, [
      { ...entitlement, initial_chat_id: "chat_bound" },
    ]);
    rowsByTable.set(engineChats, [projectChat]);
    rowsByTable.set(engineVersions, projectVersions);
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_bound", success: true, createdAt: new Date("2026-10-18T21:02:00Z") },
    ]);

    const result = await getKostnadsfriGenerationBySlug(["acme-ab"]);
    vi.useRealTimers();

    expect(result.get("acme-ab")).toEqual({
      state: "in-progress",
      completedAt: null,
      siteId: null,
    });
  });
});

// SM-216: the classic campaign path binds the chat before its first version.
describe("getKostnadsfriGenerationBySlug for a bound chat without a version", () => {
  const bound = { ...entitlement, initial_chat_id: "chat_c" };
  const turn = { chatId: "chat_c", role: "user", createdAt: new Date("2026-12-12T08:02:00Z") };

  beforeEach(() => {
    rowsByTable.set(kostnadsfriCampaignEntitlements, [bound]);
    rowsByTable.set(users, [{ id: "user_1", email: "kund@example.com" }]);
    rowsByTable.set(engineMessages, [{ chatId: "chat_c", role: "assistant", createdAt: new Date("2026-12-12T09:00:00Z") }, turn]);
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is in progress while the customer's latest turn is fresh", async () => {
    vi.setSystemTime(new Date("2026-12-12T08:20:00Z"));

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "in-progress", completedAt: null, siteId: null,
    });
  });

  it("falls back to not-started once the latest turn and log are older than the window", async () => {
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_c", success: true, createdAt: new Date("2026-12-12T08:05:00Z") },
    ]);
    vi.setSystemTime(new Date("2026-12-12T08:35:01Z")); // 30 min and 1 s after the log

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual(notStarted);
  });

  it("stays in progress on a fresh log after an old turn", async () => {
    rowsByTable.set(engineGenerationLogs, [
      { chatId: "chat_c", success: true, createdAt: new Date("2026-12-12T09:00:00Z") },
    ]);
    vi.setSystemTime(new Date("2026-12-12T09:10:00Z"));

    expect((await getKostnadsfriGenerationBySlug(["acme-ab"])).get("acme-ab")).toEqual({
      state: "in-progress", completedAt: null, siteId: null,
    });
  });
});
