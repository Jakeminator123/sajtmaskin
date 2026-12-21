import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// SM-202: a restored version records where it came from, so the repair cap
// counts the stops of its whole restore group. The real SQL runs against
// Postgres in `scripts/db/restore-repair-cap.postgres.test.ts`; here the
// statements' shape and the reader's answer.
const executed = vi.hoisted(() => ({ statements: [] as unknown[], rows: [] as unknown[] }));

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    execute: async (query: unknown) => {
      executed.statements.push(query);
      return { rows: executed.rows };
    },
  },
}));

import {
  readRestoreGroupVersionIds,
  recordRestoreSource,
  RESTORE_SOURCE_LOG_CATEGORY,
  restoreSourceReceiptId,
} from "./restore-lineage";

const render = (query: unknown) => new PgDialect().sqlToQuery(query as SQL);

describe("restore lineage (SM-202)", () => {
  beforeEach(() => {
    executed.statements = [];
    executed.rows = [];
  });

  it("uses a server-chosen id that a nanoid diagnostic or a copied gate row can never take", () => {
    expect(restoreSourceReceiptId("ver-1")).toBe("restore-source:ver-1");
    // `copyRestoreGateEvidence` writes `restore:<version>:<row>`.
    expect(restoreSourceReceiptId("ver-1").startsWith("restore:")).toBe(false);
  });

  it("writes one row for the restored version, rooted where the source's own chain starts", async () => {
    const statements: unknown[] = [];
    await recordRestoreSource({ execute: async (query) => { statements.push(query); } },
      { chatId: "chat-1", versionId: "ver-copy", sourceVersionId: "ver-source" });
    expect(statements).toHaveLength(1);
    const { sql, params } = render(statements[0]);
    expect(sql).toContain("INSERT INTO engine_version_error_logs");
    expect(sql).toContain("ON CONFLICT (id) DO NOTHING");
    // The root is the source's recorded root, else the source itself.
    expect(sql).toMatch(/'rootVersionId', COALESCE\(\s*\(SELECT source\.meta ->> 'rootVersionId'/);
    expect(params).toEqual([
      "restore-source:ver-copy", "chat-1", "ver-copy", RESTORE_SOURCE_LOG_CATEGORY,
      "Restored from an earlier version; repairs count toward the same repair cap.", "restore_source",
      "ver-source", "restore-source:ver-source", "chat-1", "ver-source",
    ]);
  });

  it("writes a quick edit's record in the same category and id, so it joins its source's group (SM-232)", async () => {
    const statements: unknown[] = [];
    await recordRestoreSource({ execute: async (query) => { statements.push(query); } },
      { chatId: "chat-1", versionId: "ver-edit", sourceVersionId: "ver-source", kind: "quick_edit" });
    const { params } = render(statements[0]);
    expect(params).toEqual([
      "restore-source:ver-edit", "chat-1", "ver-edit", RESTORE_SOURCE_LOG_CATEGORY,
      "Quick edit of an earlier version; repairs count toward the same repair cap.", "quick_edit_source",
      "ver-source", "restore-source:ver-source", "chat-1", "ver-source",
    ]);
  });

  it("reads the group from the version's root, in the version's own chat, always with the version itself", async () => {
    executed.rows = [{ version_id: "ver-root" }, { version_id: "ver-sibling" }, { version_id: "ver-copy" }];
    await expect(readRestoreGroupVersionIds({ chatId: "chat-1", versionId: "ver-copy" }))
      .resolves.toEqual(["ver-copy", "ver-root", "ver-sibling"]);
    const { sql, params } = render(executed.statements[0]);
    expect(sql).toContain("WITH root AS");
    expect(sql).toContain("receipt.meta ->> 'rootVersionId' = root.id");
    // Only the server's own receipts count: a diagnostic in the same category never joins a group.
    expect(sql).toMatch(/receipt\.id = \$\d+::text \|\| receipt\.version_id/);
    expect(params).toEqual([
      "restore-source:ver-copy", "chat-1", "ver-copy", "chat-1", RESTORE_SOURCE_LOG_CATEGORY, "restore-source:",
    ]);
  });

  it("answers the version alone when nothing was restored from or into it", async () => {
    executed.rows = [{ version_id: "ver-1" }];
    await expect(readRestoreGroupVersionIds({ chatId: "chat-1", versionId: "ver-1" })).resolves.toEqual(["ver-1"]);
  });
});
