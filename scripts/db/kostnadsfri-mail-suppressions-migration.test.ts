import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BREAKING_STATEMENTS, maskSqlComments } from "./check-additive-migrations.mjs";
import { MIGRATION_ORDER } from "./migration-order.mjs";
import { KOSTNADSFRI_SUPPRESSION_SOURCES } from "@/lib/kostnadsfri/mail-register-contract";

const filename = "add-kostnadsfri-mail-suppressions.sql";
const sql = readFileSync(join(process.cwd(), "src", "lib", "db", "migrations", filename), "utf8");
const masked = maskSqlComments(sql);

describe("kostnadsfri mail suppressions migration", () => {
  it("is registered last, after every migration that touches the company register", () => {
    expect(MIGRATION_ORDER.at(-1)).toBe(filename);
    expect(MIGRATION_ORDER.indexOf(filename)).toBeGreaterThan(MIGRATION_ORDER.indexOf("add-kostnadsfri-sent.sql"));
  });

  it("is additive: one new table, no breaking statement and no write to an existing table", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.kostnadsfri_mail_suppressions/i);
    for (const statement of BREAKING_STATEMENTS) {
      expect(masked.match(statement.re), statement.id).toBeNull();
    }
    expect(masked).not.toMatch(/\bUPDATE\s+public\b/i);
    expect(masked).not.toMatch(/\bALTER\s+TABLE\s+public\.(?!kostnadsfri_mail_suppressions\b)/i);
    // The only INSERT fills the new table; kostnadsfri_pages is read, never written.
    expect(masked.match(/\bINSERT\s+INTO\s+[\w.]+/gi)).toEqual(["INSERT INTO public.kostnadsfri_mail_suppressions"]);
    expect(masked).toMatch(/ON CONFLICT \(email\) DO NOTHING/i);
  });

  it("keys the list on the address and constrains the source to the contract's values", () => {
    expect(sql).toMatch(/email TEXT PRIMARY KEY CHECK \(email = btrim\(email\) AND email <> '' AND char_length\(email\) <= 320\)/);
    expect(sql).toMatch(/suppressed_at TIMESTAMPTZ NOT NULL DEFAULT NOW\(\)/);
    const sources = /source TEXT NOT NULL CHECK \(source IN \(([^)]*)\)\)/.exec(sql)?.[1];
    expect(sources?.split(",").map((value) => value.trim().replaceAll("'", ""))).toEqual([
      ...KOSTNADSFRI_SUPPRESSION_SOURCES,
    ]);
  });

  it("keeps the list backend-only and gives service_role read and insert only", () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.kostnadsfri_mail_suppressions FROM anon/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.kostnadsfri_mail_suppressions FROM authenticated/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT ON TABLE public\.kostnadsfri_mail_suppressions TO service_role/i);
    expect(sql).not.toMatch(/GRANT[^;]*\b(?:UPDATE|DELETE)\b[^;]*kostnadsfri_mail_suppressions/i);
  });
});
