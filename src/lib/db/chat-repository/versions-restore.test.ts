import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTableName, type SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { QuickEditBaseChangedError } from "@/lib/gen/quick-edit/types";

// F-01 (bugglistan 2026-12-14): återställ/rollback skrev en rad med
// standardvärdena (`design`, `pending`, ingen förälder) och utan grindens
// logg, så en underkänd version kunde återställas och publiceras.

const state = vi.hoisted(() => ({
  order: [] as string[],
  inserts: [] as string[],
  source: null as Record<string, unknown> | null,
  versionInsert: null as { sql: string; params: unknown[] } | null,
  evidenceCopy: null as { sql: string; params: unknown[] } | null,
  restoreSource: null as { sql: string; params: unknown[] } | null,
}));

vi.mock("../client", () => ({ dbConfigured: true, db: {} }));
vi.mock("../services/version-errors", () => ({ SERVER_REPAIR_BUDGET_LOG_CATEGORY: "server-repair:budget" }));
vi.mock("../services/server-repair-budget", () => ({
  isServerPostcheckResumeDue: vi.fn(),
  writeServerFinalizeBootstrap: vi.fn(),
}));
vi.mock("./internal", () => ({
  uuid: () => `id-${state.order.length}`,
  toRow: (row: Record<string, unknown>) => row,
  loadVersionById: async (_executor: unknown, id: string) => ({
    id, chat_id: "chat_1", version_number: 4, files_revision: "rev-source",
  }),
}));

import { addAssistantMessageAndCreateDraftVersion, RESTORE_GATE_EVIDENCE_CATEGORIES } from "./versions";

function fakeSelect(fields: Record<string, unknown> | undefined) {
  const query = { table: "", joined: false, lock: null as string | null };
  const chain = {
    from(table: Table) { query.table = getTableName(table); return chain; },
    leftJoin() { query.joined = true; return chain; },
    where() { return chain; },
    orderBy() { return chain; },
    limit() { return chain; },
    for(mode: string) { query.lock = mode; return chain; },
    then(resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) {
      try {
        if (query.table === "engine_messages") return Promise.resolve(resolve([{ id: "message" }]));
        if (query.table === "engine_versions" && !query.joined && fields && "verificationSummary" in fields) {
          state.order.push(`source_lock:${query.lock}`);
          return Promise.resolve(resolve(state.source ? [state.source] : []));
        }
        // `readVersionAssistantParts`: the source's own message parts.
        return Promise.resolve(resolve(state.source ? [{
          uiParts: null, messageId: "source_message", lifecycleStage: state.source.lifecycleStage,
          parentVersionId: state.source.parentVersionId, filesRevision: state.source.filesRevision,
          versionNumber: 1,
        }] : []));
      } catch (error) {
        return Promise.resolve(reject(error));
      }
    },
  };
  return chain;
}

const tx = {
  select: (fields?: Record<string, unknown>) => fakeSelect(fields),
  insert: (table: Table) => ({
    values: async () => {
      state.inserts.push(getTableName(table));
      state.order.push(`insert:${getTableName(table)}`);
    },
  }),
  update: (table: Table) => ({
    set: () => ({
      where: async () => { state.order.push(`update:${getTableName(table)}`); },
    }),
  }),
  execute: async (statement: SQL) => {
    const query = new PgDialect().sqlToQuery(statement);
    if (query.sql.includes("INSERT INTO engine_versions")) {
      state.versionInsert = query;
      state.order.push("insert:engine_versions");
      return { rows: [{ id: query.params[0] }] };
    }
    // #2249: kundens filsparning följer med från källan (`carryCustomerFilesEdit`).
    if (query.sql.includes("'customer_files_edit'")) {
      state.order.push("carry:customer_files_edit");
      return { rows: [] };
    }
    // SM-202 and SM-232: the copy records its source, so it shares the source's repair cap.
    if (query.sql.includes("'rootVersionId'")) {
      state.restoreSource = query;
      state.order.push("record:restore_source");
      return { rows: [] };
    }
    if (query.sql.includes("INSERT INTO engine_version_error_logs")) {
      state.evidenceCopy = query;
      state.order.push("copy:gate_evidence");
      return { rows: [] };
    }
    throw new Error(`unexpected statement: ${query.sql}`);
  },
};
const database = { transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never;

function restore(sourceFilesRevision = "rev-source", editKind: string | null = "restore") {
  return addAssistantMessageAndCreateDraftVersion(
    "chat_1",
    "Restored snapshot from version 1.",
    "[]",
    { editKind, sourceVersionId: "source", sourceFilesRevision },
    database,
  );
}

/** Columns in `insertDraftVersionRow`'s VALUES order. */
function insertedColumns() {
  const params = state.versionInsert!.params;
  return {
    releaseState: params[7],
    verificationState: params[8],
    verificationSummary: params[9],
    lifecycleStage: params[12],
    parentVersionId: params[13],
    editKind: params[14],
  };
}

describe("addAssistantMessageAndCreateDraftVersion — restore (F-01)", () => {
  beforeEach(() => {
    state.order = [];
    state.inserts = [];
    state.versionInsert = null;
    state.evidenceCopy = null;
    state.restoreSource = null;
    state.source = {
      id: "source", lifecycleStage: "design", parentVersionId: null, releaseState: "draft",
      verificationState: "failed", verificationSummary: "Typkontrollen föll", filesRevision: "rev-source",
    };
  });

  it("keeps a failed source failed, locks it after the chat and copies the gate's evidence", async () => {
    await restore();
    expect(insertedColumns()).toEqual({
      releaseState: "draft",
      verificationState: "failed",
      verificationSummary: "Typkontrollen föll",
      lifecycleStage: "design",
      parentVersionId: null,
      editKind: "restore",
    });
    expect(state.order.slice(0, 7)).toEqual([
      "insert:engine_messages",
      "update:engine_chats",
      "source_lock:share",
      "insert:engine_versions",
      // En återställd version bär källans kundsparning, så gratis systemautofix
      // förblir nekad för den (#2244, #2249).
      "carry:customer_files_edit",
      "copy:gate_evidence",
      // SM-202: kopian delar källans reparationstak, i samma transaktion.
      "record:restore_source",
    ]);
    const copyId = String(state.versionInsert!.params[0]);
    expect(state.restoreSource!.params).toEqual(expect.arrayContaining([
      `restore-source:${copyId}`, "chat_1", copyId, "restore:source", "restore_source", "source",
    ]));
    const copy = state.evidenceCopy!;
    expect(copy.sql).toContain("SELECT");
    expect(copy.sql).toContain("FROM engine_version_error_logs");
    expect(copy.params).toEqual(expect.arrayContaining([
      "chat_1", "source", ...RESTORE_GATE_EVIDENCE_CATEGORIES,
    ]));
    expect(RESTORE_GATE_EVIDENCE_CATEGORIES).toEqual([
      "preflight:quality-gate",
      "quality-gate:typecheck-advisory",
      "quality-gate:background-typecheck",
      "preview:install-peer-fallback",
    ]);
  });

  it("keeps an F3 source's stage and parent; a promoted source becomes passed, never promoted", async () => {
    state.source = {
      ...state.source, lifecycleStage: "integrations", parentVersionId: "design_parent",
      releaseState: "promoted", verificationState: "passed", verificationSummary: null,
    };
    await restore();
    expect(insertedColumns()).toMatchObject({
      releaseState: "draft", verificationState: "passed",
      lifecycleStage: "integrations", parentVersionId: "design_parent",
    });
  });

  it("refuses when the source was rewritten after its files were read, and writes no version", async () => {
    await expect(restore("rev-before-repair")).rejects.toEqual(
      new QuickEditBaseChangedError("stale_base_revision"),
    );
    expect(state.versionInsert).toBeNull();
    expect(state.evidenceCopy).toBeNull();
  });

  it("refuses when the source is gone", async () => {
    state.source = null;
    await expect(restore()).rejects.toBeInstanceOf(QuickEditBaseChangedError);
    expect(state.versionInsert).toBeNull();
  });

  // G5: en återställning bokar ingen betalmarkör och öppnar ingen
  // kvalitetsgrindsorder, så upprepad återställning ger inga nya gratis
  // reparationer (reparationen av kopian blir en vanlig betald).
  it("writes no billing marker, so repeated restores open no free repairs", async () => {
    await restore();
    await restore();
    expect(state.inserts).toEqual(["engine_messages", "engine_messages"]);
    expect(state.order.filter((step) => step.includes("generation_billings"))).toEqual([]);
  });

  it("leaves non-restore writers on today's defaults (no source lock, no evidence copy)", async () => {
    await restore("rev-source", null);
    expect(insertedColumns()).toMatchObject({
      verificationState: "pending", verificationSummary: null, lifecycleStage: "design", editKind: null,
    });
    expect(state.order).not.toContain("source_lock:share");
    expect(state.evidenceCopy).toBeNull();
    expect(state.restoreSource).toBeNull();
  });

  // SM-232: en snabbändring (också effektbrytaren) kopierar källan utan
  // markör, så den skriver samma källkvitto och delar källans reparationstak.
  it("records a quick edit's source in its own transaction, so a quick edit never resets the repair cap", async () => {
    await restore("rev-source", "quick_edit");
    expect(insertedColumns()).toMatchObject({ editKind: "quick_edit", verificationState: "pending" });
    const versionAt = state.order.indexOf("insert:engine_versions");
    expect(versionAt).toBeGreaterThan(-1);
    expect(state.order.indexOf("record:restore_source")).toBeGreaterThan(versionAt);
    const copyId = String(state.versionInsert!.params[0]);
    expect(state.restoreSource!.params).toEqual(expect.arrayContaining([
      `restore-source:${copyId}`, "chat_1", copyId, "restore:source", "quick_edit_source", "source",
    ]));
    // A quick edit copies no gate evidence and books no billing marker.
    expect(state.evidenceCopy).toBeNull();
    expect(state.order.filter((step) => step.includes("generation_billings"))).toEqual([]);
  });
});
