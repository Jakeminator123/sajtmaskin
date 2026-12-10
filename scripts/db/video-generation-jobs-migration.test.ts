// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MIGRATION_ORDER } from "./migration-order.mjs";

const name = "add-video-generation-jobs.sql";
const sql = readFileSync(new URL("../../src/lib/db/migrations/" + name, import.meta.url), "utf8");

it("adds durable paid video orders after the existing core tables and enforces scoped UUID replay", () => {
  expect(MIGRATION_ORDER).toContain(name);
  expect(sql).toContain("CREATE TABLE IF NOT EXISTS video_generation_jobs");
  expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS video_generation_jobs_user_request_unique\s+ON video_generation_jobs\(user_id, request_id\)/);
  expect(sql).toContain("CHECK (credits > 0)");
  expect(sql).toContain("source_media_id BIGINT NOT NULL");
  expect(sql).toContain("result_media_id BIGINT REFERENCES media_library(id) ON DELETE SET NULL");
});

it("keeps video order inputs and provider references out of the public Data API", () => {
  expect(sql).toContain("ALTER TABLE video_generation_jobs ENABLE ROW LEVEL SECURITY");
  expect(sql).toContain("REVOKE ALL ON TABLE video_generation_jobs FROM PUBLIC");
  expect(sql).toContain("REVOKE ALL ON TABLE video_generation_jobs FROM anon");
  expect(sql).toContain("REVOKE ALL ON TABLE video_generation_jobs FROM authenticated");
  expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE video_generation_jobs TO service_role");
});

it("lets a text-to-video order omit the start image and records the paid Runway model", () => {
  const alter = "alter-video-generation-jobs-text-to-video.sql";
  const text = readFileSync(new URL("../../src/lib/db/migrations/" + alter, import.meta.url), "utf8");
  expect(MIGRATION_ORDER.indexOf(alter)).toBeGreaterThan(MIGRATION_ORDER.indexOf(name));
  expect(text).toContain("ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT 'gen4_turbo'");
  expect(text).toContain("ALTER COLUMN source_media_id DROP NOT NULL");
  expect(text).toContain("ALTER COLUMN source_url DROP NOT NULL");
  // A start image is either fully present or fully absent, never half a row.
  expect(text).toContain("CHECK ((source_media_id IS NULL) = (source_url IS NULL))");
  expect(text).toMatch(/IF NOT EXISTS \(\s*SELECT 1 FROM pg_constraint\s+WHERE conname = 'video_generation_jobs_source_check'/);
  expect(text).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
});
