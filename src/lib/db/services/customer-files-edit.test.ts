import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

// SM-201 (the second correction round on #2244): the server's record of the
// customer's own file save, read by the system autofix's verification.
const where = vi.hoisted(() => ({ value: undefined as unknown }));
const rows = vi.hoisted(() => ({ value: [] as unknown[] }));
const select = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/client", () => ({
  dbConfigured: true,
  db: {
    select: (...args: unknown[]) => {
      select(...args);
      return {
        from: () => ({
          where: (condition: unknown) => {
            where.value = condition;
            return { limit: () => Promise.resolve(rows.value) };
          },
        }),
      };
    },
  },
}));

import {
  carryCustomerFilesEdit,
  customerFilesEditReceiptId,
  hasCustomerFilesEdit,
  recordCustomerFilesEdit,
} from "./customer-files-edit";

const render = (query: unknown) =>
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new PgDialect().sqlToQuery(query as any);

describe("customer files edit record", () => {
  beforeEach(() => {
    select.mockClear();
    where.value = undefined;
    rows.value = [];
  });

  it("uses a server-chosen id that a nanoid diagnostic can never take", () => {
    expect(customerFilesEditReceiptId("ver-1")).toBe("customer-files-edit:ver-1");
  });

  it("reads the record by its ids only, for every version asked about", async () => {
    rows.value = [{ id: "customer-files-edit:v2" }];
    await expect(hasCustomerFilesEdit(["v3", "v2"])).resolves.toBe(true);
    expect(render(where.value).params).toEqual(["customer-files-edit:v3", "customer-files-edit:v2"]);
  });

  it("answers false without a record, and without a query for no version", async () => {
    await expect(hasCustomerFilesEdit(["v3"])).resolves.toBe(false);
    select.mockClear();
    await expect(hasCustomerFilesEdit([])).resolves.toBe(false);
    expect(select).not.toHaveBeenCalled();
  });

  it("writes one row per version from the version's own chat, keeping the first", async () => {
    const statements: unknown[] = [];
    await recordCustomerFilesEdit({ execute: async (query) => { statements.push(query); } }, "ver-1",
      new Date("2026-12-14T08:00:00.000Z"));
    const { sql, params } = render(statements[0]);
    expect(sql.toLowerCase()).toContain("insert into engine_version_error_logs");
    expect(sql.toLowerCase()).toContain("from engine_versions");
    expect(sql.toLowerCase()).toContain("on conflict (id) do nothing");
    expect(params).toEqual(expect.arrayContaining(["customer-files-edit:ver-1", "customer-edit:files", "ver-1"]));
  });

  // The rests (b) and (c) on #2244: a version built on an edited base carries
  // the record, so the chain stays the customer's however many steps follow.
  it("carries a base's record to the new version, keyed by the bases' record ids", async () => {
    const statements: unknown[] = [];
    await carryCustomerFilesEdit({ execute: async (query) => { statements.push(query); } },
      { chatId: "chat-1", versionId: "v3", sourceVersionIds: ["v2", "v1", "v2", null] });
    expect(statements).toHaveLength(1);
    const { sql, params } = render(statements[0]);
    expect(sql.toLowerCase()).toContain("insert into engine_version_error_logs");
    expect(sql.toLowerCase()).toContain("from engine_version_error_logs source");
    expect(sql.toLowerCase()).toContain("on conflict (id) do nothing");
    expect(params).toEqual(expect.arrayContaining([
      "customer-files-edit:v3", "chat-1", "v3", "customer-edit:files",
      "customer-files-edit:v2", "customer-files-edit:v1",
    ]));
    expect(params.filter((param) => param === "customer-files-edit:v2")).toHaveLength(1);
  });

  it("runs nothing for a version with no base, or with itself as the base", async () => {
    const execute = vi.fn();
    await carryCustomerFilesEdit({ execute }, { chatId: "chat-1", versionId: "v1", sourceVersionIds: [null, undefined] });
    await carryCustomerFilesEdit({ execute }, { chatId: "chat-1", versionId: "v1", sourceVersionIds: ["v1", ""] });
    expect(execute).not.toHaveBeenCalled();
  });
});
