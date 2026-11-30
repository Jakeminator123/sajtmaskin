// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getKostnadsfriQuickBuilderBySlug } from "./kostnadsfri-quick-builder-stats";

const sqlite = new DatabaseSync(":memory:");
const read = vi.fn();
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  return { db: drizzle(async (query, params) => {
    read();
    const statement = sqlite.prepare(query);
    statement.setReturnArrays(true);
    const bindings = Object.fromEntries(params.map((value, index) => [`$${index + 1}`, value]));
    return { rows: statement.all(bindings) };
  }) };
});

const id = "a".repeat(32);
const marker = { version: 1, projectId: "project", chatId: "chat", initialVersionId: "seed", priorTextEdits: 0, expiresAt: 1 };
const active = { id: 7, slug: "bolag", extra_data: { quickBuilder: marker } };
const legacy = { id: 8, slug: "tidigare", extra_data: null };
const inactive = { activated: false, completedEdits: 0, mailMessageId: null };

beforeEach(() => {
  read.mockReset();
  sqlite.exec(`
    drop table if exists kostnadsfri_campaign_entitlements;
    drop table if exists engine_chats;
    drop table if exists engine_versions;
    drop table if exists generation_billings;
    drop table if exists kostnadsfri_mail_events;
    create table kostnadsfri_campaign_entitlements (
      id text, invitation_slug text, kostnadsfri_page_id integer, project_id text,
      initial_chat_id text, initial_version_id text, mail_message_id text);
    create table engine_chats (id text, project_id text);
    create table engine_versions (id text, chat_id text);
    create table generation_billings (
      id text, campaign_entitlement_id text, campaign_phase text, version_id text, chat_id text,
      campaign_free_applied integer);
    create table kostnadsfri_mail_events (
      message_id text, slug text, kostnadsfri_page_id integer, outcome text, smtp_accepted_at text);
    insert into kostnadsfri_campaign_entitlements values ('ent', 'bolag', 7, 'project', 'chat', 'seed', '${id}');
    insert into engine_chats values ('chat', 'project');
    insert into engine_versions values ('seed', 'chat'), ('v1', 'chat'), ('v2', 'chat'), ('v3', 'chat');
    insert into kostnadsfri_mail_events values ('${id}', 'bolag', 7, 'accepted', '2026-11-30T12:00:00Z');
  `);
});
afterAll(() => sqlite.close());

describe("quick builder register projection", () => {
  it("uses one query for marked invitations and counts distinct completed normal-engine phases before settlement", async () => {
    sqlite.exec(`
      insert into generation_billings values
        ('a', 'ent', 'quick_followup_1', 'v1', 'chat', 0),
        ('b', 'ent', 'quick_followup_1', 'v2', 'chat', 1),
        ('c', 'ent', 'quick_followup_2', 'v3', 'chat', 1),
        ('d', 'other-ent', 'quick_followup_3', 'v1', 'chat', 1),
        ('e', 'ent', 'initial', 'seed', 'chat', 1),
        ('f', 'ent', 'followup', 'v3', 'chat', 1);
    `);
    const rows = await getKostnadsfriQuickBuilderBySlug([active, legacy, { ...active, slug: "inga-bevis" }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(rows.get("bolag")).toEqual({ activated: true, completedEdits: 2, mailMessageId: id });
    expect(rows.get("tidigare")).toEqual(inactive);
    expect(rows.get("inga-bevis")).toBeNull();
  });

  it("does not turn old text edits or a seed into a completed builder edit", async () => {
    const row = { ...active, extra_data: { quickBuilder: { ...marker, priorTextEdits: 2 }, quickDemo: { completed: ["a", "b"] } } };
    expect((await getKostnadsfriQuickBuilderBySlug([row])).get("bolag")).toEqual({
      activated: true, completedEdits: 0, mailMessageId: id,
    });
  });

  it.each([
    "update kostnadsfri_campaign_entitlements set kostnadsfri_page_id = 8",
    "update engine_chats set project_id = 'other'",
    "update kostnadsfri_campaign_entitlements set initial_version_id = 'v1'",
    "delete from engine_versions where id = 'seed'",
    "insert into generation_billings values ('a','ent','quick_followup_1','seed','chat',1)",
    "insert into generation_billings values ('a','ent','quick_followup_1','missing','chat',1)",
    "insert into generation_billings values ('a','ent','quick_followup_1','v1','foreign',1)",
    "update engine_versions set chat_id='foreign' where id='v1'; insert into generation_billings values ('a','ent','quick_followup_1','v1','chat',1)",
  ])("preserves unknown for an incomplete or mismatched binding: %s", async (sql) => {
    sqlite.exec(sql);
    expect((await getKostnadsfriQuickBuilderBySlug([active])).get("bolag")).toBeNull();
  });

  it.each([
    "update kostnadsfri_mail_events set outcome = 'scheduled'",
    "update kostnadsfri_mail_events set smtp_accepted_at = null",
    "update kostnadsfri_mail_events set slug = 'annan'",
    "update kostnadsfri_mail_events set kostnadsfri_page_id = 8",
    "update kostnadsfri_campaign_entitlements set mail_message_id = null",
    "delete from kostnadsfri_mail_events",
  ])("exposes only a matching accepted receipt for the bound invitation: %s", async (sql) => {
    sqlite.exec(sql);
    const row = { ...active, extra_data: { quickBuilder: { ...marker, activationMailId: id } } };
    expect((await getKostnadsfriQuickBuilderBySlug([row])).get("bolag")).toEqual({
      activated: true, completedEdits: 0, mailMessageId: null,
    });
  });

  it("preserves known legacy zero and malformed-marker unknown without a query, also when the builder source fails", async () => {
    const malformed = { ...active, slug: "trasig", extra_data: { quickBuilder: {} } };
    const first = await getKostnadsfriQuickBuilderBySlug([legacy, malformed]);
    expect(read).not.toHaveBeenCalled();
    expect(first.get("tidigare")).toEqual(inactive);
    expect(first.get("trasig")).toBeNull();
    read.mockImplementationOnce(() => { throw new Error("unavailable"); });
    const second = await getKostnadsfriQuickBuilderBySlug([active, legacy]);
    expect(second.get("bolag")).toBeNull();
    expect(second.get("tidigare")).toEqual(inactive);
  });

  it("picks up a late accepted receipt only when linked back to the entitlement", async () => {
    const project = { activated: true, completedEdits: 0, mailMessageId: null };
    sqlite.exec("update kostnadsfri_campaign_entitlements set mail_message_id = null");
    expect((await getKostnadsfriQuickBuilderBySlug([active])).get("bolag")).toEqual(project);
    sqlite.prepare("update kostnadsfri_campaign_entitlements set mail_message_id = ?").run(id);
    expect((await getKostnadsfriQuickBuilderBySlug([active])).get("bolag")).toEqual({ ...project, mailMessageId: id });
  });
});
