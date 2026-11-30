import { expect, it, vi } from "vitest";
import { getConfirmedHeroSource, getVersionHeroChoice } from "./version-hero-orders";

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
  query.mockResolvedValueOnce({ rows: [{ choice }] }).mockResolvedValueOnce({ rows: [] });
  expect(await getConfirmedHeroSource("owned-chat", "owner", { versionId: "v2", filesRevision: "b".repeat(32) }, { versionId: "v1", filesRevision: revision })).toEqual(choice);
  const [{ text }, args] = query.mock.calls[0];
  expect(text).toContain("newer.version_number > head.version_number");
  expect(text).toContain("v.chat_id = head.chat_id");
  expect(text).toContain("p.user_id =");
  expect(text).toContain("part->>'filesRevision' = v.files_revision");
  expect(text).toContain("t.files_revision = v.files_revision");
  expect(args).toEqual(["v2", "b".repeat(32), "owned-chat", "owner", "v1", revision]);
  expect(await getVersionHeroChoice("v1", revision)).toBeUndefined();
  expect(query.mock.calls[1][0].text).not.toContain("newer.version_number");
});
