import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const set = vi.hoisted(() => vi.fn());
const where = vi.hoisted(() => vi.fn());

vi.mock("../client", () => ({
  db: {
    update: () => ({
      set: (values: unknown) => {
        set(values);
        return { where: (condition: unknown) => where(condition) };
      },
    }),
  },
}));

import { replaceVersionMessageUiPart } from "./messages";

function renderSql(value: unknown): { sql: string; params: unknown[] } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const query = new PgDialect().sqlToQuery(value as any);
  return { sql: query.sql.replace(/\s+/g, " ").toLowerCase(), params: query.params };
}

const input = {
  chatId: "c1", versionId: "v1", messageId: "m1", filesRevision: "rev1",
  part: { type: "sketch-render-receipt", v: 1, checked: true },
};

describe("replaceVersionMessageUiPart (Leverans 4 §5 B)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    where.mockResolvedValue({ rowCount: 1 });
  });

  it("replaces only its own entry type, keeps the others in order, and appends the new one", async () => {
    expect(await replaceVersionMessageUiPart(input)).toBe(true);
    const { sql, params } = renderSql(set.mock.calls[0][0].uiParts);
    expect(sql).toContain("jsonb_array_elements(coalesce(\"engine_messages\".\"ui_parts\", '[]'::jsonb)) with ordinality");
    expect(sql).toContain("order by existing.ordinality");
    expect(sql).toContain("existing.value ->> 'type' is distinct from $1");
    expect(sql).toContain("|| jsonb_build_array($2::jsonb)");
    expect(params).toEqual(["sketch-render-receipt", JSON.stringify(input.part)]);
  });

  it("writes only while the message is the version's message and the version still holds the checked files", async () => {
    await replaceVersionMessageUiPart(input);
    const { sql, params } = renderSql(where.mock.calls[0][0]);
    expect(sql).toContain("\"engine_messages\".\"id\" = $1");
    expect(sql).toContain("\"engine_messages\".\"chat_id\" = $2");
    expect(sql).toContain("jsonb_typeof(coalesce(\"engine_messages\".\"ui_parts\", '[]'::jsonb)) = 'array'");
    expect(sql).toMatch(/exists \( select 1 from "engine_versions" where "engine_versions"\."id" = \$3 and "engine_versions"\."chat_id" = \$4 and "engine_versions"\."message_id" = \$5 and "engine_versions"\."files_revision" = \$6 \)/);
    expect(params).toEqual(["m1", "c1", "v1", "c1", "m1", "rev1"]);
    expect(sql).not.toContain("@>");
  });

  it("keeps an entry that matches keepIf, and reports a row it did not write", async () => {
    where.mockResolvedValue({ rowCount: 0 });
    const keepIf = { type: "sketch-render-receipt", filesRevision: "rev1", checked: true };
    expect(await replaceVersionMessageUiPart({ ...input, keepIf })).toBe(false);
    const { sql, params } = renderSql(where.mock.calls[0][0]);
    expect(sql).toContain("not (coalesce(\"engine_messages\".\"ui_parts\", '[]'::jsonb) @> $7::jsonb)");
    expect(params.at(-1)).toBe(JSON.stringify([keepIf]));
  });
});
