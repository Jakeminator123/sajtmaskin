import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BREAKING_STATEMENTS, maskSqlComments } from "./check-additive-migrations.mjs";
import { MIGRATION_ORDER } from "./migration-order.mjs";

const filename = "add-kostnadsfri-funnel-events.sql";
const sql = readFileSync(join(process.cwd(), "src", "lib", "db", "migrations", filename), "utf8");

describe("kostnadsfri funnel events migration", () => {
  it("is registered after the mail event table it extends", () => {
    expect(MIGRATION_ORDER.indexOf(filename)).toBeGreaterThan(
      MIGRATION_ORDER.indexOf("add-kostnadsfri-mail-events.sql"),
    );
  });

  it("is additive: a new table and nullable columns, no breaking statement and no backfill", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.kostnadsfri_funnel_events/i);
    for (const column of ["industry", "industry_theme", "campaign"]) {
      expect(sql).toMatch(new RegExp(`ADD COLUMN IF NOT EXISTS ${column} TEXT;`, "i"));
    }
    const masked = maskSqlComments(sql);
    for (const statement of BREAKING_STATEMENTS) {
      expect(masked.match(statement.re), statement.id).toBeNull();
    }
    // DELETE FROM and TRUNCATE are among the breaking statements above.
    expect(masked).not.toMatch(/\b(?:UPDATE\s+public|INSERT\s+INTO)\b/i);
  });

  it("stores no IP, user agent or mail address and constrains the pseudonymous ids", () => {
    expect(sql).not.toMatch(/\b(?:ip_address|user_agent|recipient|email)\b/i);
    expect(sql).toMatch(/message_id TEXT CHECK \(message_id IS NULL OR message_id ~ '\^\[a-f0-9\]\{32\}\$'\)/);
    expect(sql).toMatch(/visit_id TEXT CHECK \(visit_id IS NULL OR visit_id ~ '\^\[a-f0-9\]\{32\}\$'\)/);
    expect(sql).toMatch(/env TEXT NOT NULL CHECK \(env IN \('production', 'preview', 'development'\)\)/);
  });

  it("keeps the log backend-only and gives service_role read and insert only", () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.kostnadsfri_funnel_events FROM anon/i);
    expect(sql).toMatch(/REVOKE ALL ON TABLE public\.kostnadsfri_funnel_events FROM authenticated/i);
    expect(sql).toMatch(/GRANT SELECT, INSERT ON TABLE public\.kostnadsfri_funnel_events TO service_role/i);
    expect(sql).not.toMatch(/GRANT[^;]*\b(?:UPDATE|DELETE)\b[^;]*kostnadsfri_funnel_events/i);
  });
});
