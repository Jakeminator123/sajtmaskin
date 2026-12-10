import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { drizzle } from "drizzle-orm/pg-proxy";
import { KOSTNADSFRI_FUNNEL_RETENTION_DAYS } from "@/lib/kostnadsfri/funnel-events";

vi.mock("@/lib/db/client", () => ({ db: {}, dbConfigured: true }));

const {
  kostnadsfriFunnelRetentionCutoff,
  pruneKostnadsfriFunnelEvents,
} = await import("./kostnadsfri-funnel-events");

type Pruner = Parameters<typeof pruneKostnadsfriFunnelEvents>[1];

/**
 * Gallringen körs med Drizzles riktiga pg-frågebyggare mot node:sqlite, så att
 * testet ser den SQL som faktiskt skickas: radera i batchar, bara rader äldre
 * än gränsen.
 */
describe("pruneKostnadsfriFunnelEvents", () => {
  const now = new Date("2026-12-10T03:17:00.000Z");
  let sqlite: DatabaseSync;
  let statements: string[];
  let database: Pruner;

  beforeEach(() => {
    sqlite = new DatabaseSync(":memory:");
    sqlite.exec(`create table kostnadsfri_funnel_events (id integer primary key, slug text, message_id text,
      visit_id text, event text, value integer, env text, created_at text)`);
    statements = [];
    database = drizzle(async (query, params, method) => {
      statements.push(query);
      const bindings = Object.fromEntries(params.map((value, index) => [`$${index + 1}`, value as SQLInputValue]));
      const rows = sqlite.prepare(query).all(bindings);
      return { rows: method === "all" ? rows.map((row) => Object.values(row)) : rows };
    }) as unknown as Pruner;
  });
  afterEach(() => sqlite.close());

  let seq = 0;
  function event(at: Date) {
    sqlite.prepare("insert into kostnadsfri_funnel_events values (?, 'abc', null, null, 'klick', null, 'production', ?)")
      .run(++seq, at.toISOString());
  }
  const daysAgo = (days: number, extraMs = 0) => new Date(now.getTime() - days * 86_400_000 - extraMs);
  const remaining = () => sqlite.prepare("select created_at from kostnadsfri_funnel_events order by id").all()
    .map((row) => String(row.created_at));

  it("keeps 730 days, two years, as the one limit", () => {
    expect(KOSTNADSFRI_FUNNEL_RETENTION_DAYS).toBe(730);
    expect(kostnadsfriFunnelRetentionCutoff(now).toISOString()).toBe("2024-12-10T03:17:00.000Z");
  });

  it("deletes only rows older than 730 days, in small batches", async () => {
    for (let i = 0; i < 5; i += 1) event(daysAgo(731 + i));
    event(daysAgo(730, 1)); // a millisecond past the limit
    const boundary = daysAgo(730); // exactly at the limit: kept
    event(boundary);
    event(daysAgo(729));
    event(now);

    const result = await pruneKostnadsfriFunnelEvents({ now, batchSize: 2 }, database);

    expect(result).toEqual({ cutoff: boundary, deleted: 6, batches: 4, complete: true });
    expect(remaining()).toEqual([boundary.toISOString(), daysAgo(729).toISOString(), now.toISOString()]);
    expect(statements).toHaveLength(4);
    for (const statement of statements) {
      expect(statement).toMatch(/^delete from "kostnadsfri_funnel_events" where .* in \(select .* limit \$2\) returning/);
    }
  });

  it("stops at the batch cap and leaves the rest for the next run", async () => {
    for (let i = 0; i < 7; i += 1) event(daysAgo(800 + i));
    event(daysAgo(1));

    const first = await pruneKostnadsfriFunnelEvents({ now, batchSize: 2, maxBatches: 2 }, database);
    expect(first).toMatchObject({ deleted: 4, batches: 2, complete: false });
    expect(remaining()).toHaveLength(4);

    const next = await pruneKostnadsfriFunnelEvents({ now, batchSize: 2, maxBatches: 2 }, database);
    expect(next).toMatchObject({ deleted: 3, batches: 2, complete: true });
    expect(remaining()).toEqual([daysAgo(1).toISOString()]);
  });

  it("does one cheap statement when nothing is old enough", async () => {
    event(daysAgo(10));
    const result = await pruneKostnadsfriFunnelEvents({ now }, database);
    expect(result).toMatchObject({ deleted: 0, batches: 1, complete: true });
    expect(remaining()).toHaveLength(1);
  });
});
