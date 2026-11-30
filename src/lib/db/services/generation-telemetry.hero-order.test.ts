import { expect, it, vi } from "vitest";
import { getVersionHeroChoice } from "./generation-telemetry";

const query = vi.hoisted(() => vi.fn());
vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("@/lib/db/client", async () => {
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const { Pool } = await import("pg");
  const pool = new Pool();
  vi.spyOn(pool, "query").mockImplementation(query);
  return { db: drizzle(pool) };
});

it("reads a correction against the chat head and its live revision in the same SQL statement", async () => {
  const revision = "a".repeat(32);
  const choice = { kind: "image", url: "https://assets.test/photo.jpg", placement: "before-title" };
  query.mockResolvedValueOnce({ rows: [[choice]] }).mockResolvedValueOnce({ rows: [] });
  expect(await getVersionHeroChoice("v1", revision, "owned-chat")).toEqual(choice);
  const [{ text }, args] = query.mock.calls[0];
  expect(text).toContain("CASE WHEN files_revision = $3 AND lifecycle_stage = 'design' THEN id END");
  expect(text).toContain("WHERE chat_id = $4 ORDER BY version_number DESC LIMIT 1");
  expect(args.slice(0, 4)).toEqual(["v1", revision, revision, "owned-chat"]);
  expect(await getVersionHeroChoice("v1", revision)).toBeUndefined();
  expect(query.mock.calls[1][0].text).not.toContain("ORDER BY version_number");
});
