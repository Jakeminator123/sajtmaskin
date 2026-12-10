// @vitest-environment node
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/lib/db/schema";
import { imageGenerationFilename } from "../../src/lib/media/image-generation-contract";
import { checkDbEnvTarget, loadDbTargets, resolveConfiguredDbUrl } from "./check-db-env-target.mjs";

const state = vi.hoisted(() => ({ db: null as NodePgDatabase<typeof schema> | null }));
vi.mock("@/lib/db/client", () => ({
  get db() { return state.db; },
  dbConfigured: true,
}));

const configured = resolveConfiguredDbUrl(process.env);
const target = configured && checkDbEnvTarget({
  expect: "dev",
  urlValue: configured.value,
  targets: loadDbTargets(),
}).ok && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(configured.value).hostname)
  ? configured.value : null;

if (!target && process.env.REQUIRE_POSTGRES_TESTS === "1") {
  throw new Error("Image order ledger tests require isolated localhost Postgres.");
}

const initialBalance = 10;
const credits = 2;
const AFTER_STALE = 11 * 60 * 1000;

describe.skipIf(!target)("paid image orders in isolated Postgres", () => {
  const fixtures: { userId: string; projectIds: string[] }[] = [];
  let pool: Pool;
  let db: NodePgDatabase<typeof schema>;
  let store: typeof import("../../src/lib/media/image-generation-store");
  let media: typeof import("../../src/lib/db/services/media");

  beforeAll(async () => {
    pool = new Pool({
      connectionString: target!,
      max: 4,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 8_000,
    });
    db = drizzle(pool, { schema });
    state.db = db;
    store = await import("../../src/lib/media/image-generation-store");
    media = await import("../../src/lib/db/services/media");
  });

  afterAll(async () => {
    if (!pool) return;
    try {
      if (fixtures.length === 0) return;
      const userIds = fixtures.map(({ userId }) => userId);
      const projectIds = fixtures.flatMap(({ projectIds }) => projectIds);
      await db.transaction(async (tx) => {
        await tx.delete(schema.transactions).where(inArray(schema.transactions.user_id, userIds));
        await tx.delete(schema.mediaLibrary).where(inArray(schema.mediaLibrary.user_id, userIds));
        await tx.delete(schema.appProjects).where(inArray(schema.appProjects.id, projectIds));
        await tx.delete(schema.users).where(inArray(schema.users.id, userIds));
      });
    } finally {
      await pool.end();
    }
  });

  async function prepare() {
    const tag = "image-order-test-" + randomUUID();
    const userId = tag + "-owner";
    const projectIds = [tag + "-site", tag + "-other-site"];
    fixtures.push({ userId, projectIds });
    await db.transaction(async (tx) => {
      await tx.insert(schema.users).values({ id: userId, email: userId + "@example.invalid", diamonds: initialBalance });
      for (const id of projectIds) {
        await tx.insert(schema.appProjects).values({ id, user_id: userId, name: "Image order test" });
      }
    });
    const order = {
      projectId: projectIds[0], prompt: "Verkstad", format: "landscape" as const,
      requestId: randomUUID(), maxCredits: credits,
    };
    return { userId, otherProjectId: projectIds[1], order };
  }

  /** The service's library write, without the model call or Blob. */
  function deliver(userId: string, order: { projectId: string; requestId: string }) {
    const filename = imageGenerationFilename(order.requestId);
    const path = [userId, "projects", order.projectId, "media-library", filename].join("/");
    return media.saveMediaLibraryItem(
      userId, filename, filename, path, "image/webp", 16,
      "https://test-store.public.blob.vercel-storage.com/" + path, order.projectId, "Verkstad", ["ai-genererad"],
      (tx) => store.markImageGenerationDelivered(tx, userId, order.requestId),
    );
  }

  function ledger(userId: string) {
    return db.select({ type: schema.transactions.type, amount: schema.transactions.amount })
      .from(schema.transactions).where(eq(schema.transactions.user_id, userId))
      .orderBy(schema.transactions.type);
  }

  async function balance(userId: string) {
    const [row] = await db.select({ diamonds: schema.users.diamonds })
      .from(schema.users).where(eq(schema.users.id, userId));
    return row.diamonds;
  }

  async function sweepFor(userId: string, now: Date) {
    // Other suites may leave image debits; loop until this account is settled.
    for (let round = 0; round < 10; round += 1) {
      const result = await store.refundStaleImageGenerations(now, 100);
      if (result.checked < 100) return;
    }
    throw new Error("Sweep did not settle " + userId);
  }

  it("never refunds a delivered image, after deletion or for another own site", async () => {
    const { userId, otherProjectId, order } = await prepare();
    await expect(store.reserveImageGeneration(userId, order, credits)).resolves.toEqual({ kind: "new" });
    const item = await deliver(userId, order);

    const done = await store.reserveImageGeneration(userId, order, credits);
    expect(done).toMatchObject({ kind: "done", credits, image: { id: String(item.id) } });
    await expect(store.reserveImageGeneration(userId, { ...order, projectId: otherProjectId }, credits))
      .resolves.toEqual({ kind: "other_site" });

    // deleteMediaLibraryItem's hard row delete, without its Blob call.
    await db.delete(schema.mediaLibrary).where(and(
      eq(schema.mediaLibrary.user_id, userId), eq(schema.mediaLibrary.id, item.id),
    ));
    await expect(store.reserveImageGeneration(userId, order, credits)).resolves.toEqual({ kind: "removed" });
    await expect(store.reserveImageGeneration(userId, { ...order, projectId: otherProjectId }, credits))
      .resolves.toEqual({ kind: "removed" });
    await expect(store.refundImageGeneration(userId, order.requestId)).resolves.toBe(false);
    await sweepFor(userId, new Date(Date.now() + AFTER_STALE));

    await expect(balance(userId)).resolves.toBe(initialBalance - credits);
    await expect(ledger(userId)).resolves.toEqual([
      { type: store.IMAGE_GENERATION_DELIVERED, amount: 0 },
      { type: store.IMAGE_GENERATION_DEBIT, amount: -credits },
    ]);
  });

  it("refunds a dead undelivered order once, only after the stale threshold", async () => {
    const { userId, order } = await prepare();
    await store.reserveImageGeneration(userId, order, credits);

    await sweepFor(userId, new Date(Date.now() + 5 * 60 * 1000));
    await expect(balance(userId)).resolves.toBe(initialBalance - credits);

    await sweepFor(userId, new Date(Date.now() + AFTER_STALE));
    await sweepFor(userId, new Date(Date.now() + AFTER_STALE));
    await expect(balance(userId)).resolves.toBe(initialBalance);
    await expect(ledger(userId)).resolves.toEqual([
      { type: store.IMAGE_GENERATION_DEBIT, amount: -credits },
      { type: store.IMAGE_GENERATION_REFUND, amount: credits },
    ]);
    await expect(store.reserveImageGeneration(userId, order, credits)).resolves.toEqual({ kind: "refunded" });
  });

  it("rolls back a late delivery after the refund, so the library gets no free image", async () => {
    const { userId, order } = await prepare();
    await store.reserveImageGeneration(userId, order, credits);
    await expect(store.refundImageGeneration(userId, order.requestId)).resolves.toBe(true);

    await expect(deliver(userId, order)).rejects.toBeInstanceOf(store.ImageOrderSettledError);
    const rows = await db.select({ id: schema.mediaLibrary.id }).from(schema.mediaLibrary)
      .where(eq(schema.mediaLibrary.user_id, userId));
    expect(rows).toEqual([]);
    await expect(balance(userId)).resolves.toBe(initialBalance);
  });
});
