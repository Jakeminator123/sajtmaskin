// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { mediaLibrary, transactions, users } from "@/lib/db/schema";
import { MediaUploadPolicyError } from "./upload-policy-error";

const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  owner: vi.fn(),
  quota: vi.fn(),
  createTransaction: vi.fn(),
  lock: vi.fn(),
  ledgerRead: vi.fn(),
  mediaRead: vi.fn(),
  candidates: vi.fn(),
}));

const dialect = new PgDialect();
type Row = { amount: number };
const state: { ledger: Record<string, Row | undefined>; media: object[] } = { ledger: {}, media: [] };

function where(table: unknown, predicate: SQL) {
  const query = dialect.sqlToQuery(predicate);
  if (table === users) {
    return { for: async (mode: string) => { mocks.lock(mode, query.params); return [{ id: query.params[0] }]; } };
  }
  if (table === transactions) {
    return { limit: async () => {
      mocks.ledgerRead(query.params);
      const row = state.ledger[String(query.params[1])];
      return row ? [row] : [];
    } };
  }
  expect(table).toBe(mediaLibrary);
  return { limit: async () => { mocks.mediaRead(query); return state.media; } };
}

const tx = { select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => where(table, predicate) }) }) };

vi.mock("@/lib/db/client", () => ({
  db: {
    transaction: mocks.transaction,
    // Only the sweep reads outside a transaction.
    select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => ({
      orderBy: () => ({ limit: async (limit: number) => {
        expect(table).toBe(transactions);
        return mocks.candidates(dialect.sqlToQuery(predicate), limit);
      } }),
    }) }) }),
  },
}));
vi.mock("@/lib/db/services/media", () => ({
  requireMediaUploadProject: mocks.owner,
  getMediaLibraryCounts: mocks.quota,
}));
vi.mock("@/lib/db/services/transactions", () => ({ createTransaction: mocks.createTransaction }));

import {
  IMAGE_GENERATION_DEBIT,
  IMAGE_GENERATION_DELIVERED,
  IMAGE_GENERATION_REFUND,
  ImageOrderSettledError,
  markImageGenerationDelivered,
  refundImageGeneration,
  refundStaleImageGenerations,
  reserveImageGeneration,
} from "./image-generation-store";

const requestId = "17f20503-6c24-4c16-946b-35dbbce2af2f";
const filename = "bild-" + requestId + ".webp";
const order = { projectId: "site", prompt: "Verkstad", format: "landscape" as const, requestId, maxCredits: 2 };
const url = "https://x.public.blob.vercel-storage.com/owner/projects/site/media-library/" + filename;
const savedImage = { id: "77", url, filename, mimeType: "image/webp", projectId: "site" };

beforeEach(() => {
  vi.resetAllMocks();
  state.ledger = {};
  state.media = [];
  mocks.transaction.mockImplementation((callback) => callback(tx));
  mocks.quota.mockResolvedValue({ images: 199 });
  mocks.candidates.mockReturnValue([]);
});

describe("reserveImageGeneration: a new order", () => {
  it("checks the owned site, locks the account and debits once with the order ID as key", async () => {
    await expect(reserveImageGeneration("owner", order, 2)).resolves.toEqual({ kind: "new" });
    expect(mocks.transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "read committed" });
    expect(mocks.owner).toHaveBeenCalledExactlyOnceWith("owner", "site", tx);
    expect(mocks.lock).toHaveBeenCalledExactlyOnceWith("update", ["owner"]);
    expect(mocks.ledgerRead).toHaveBeenCalledExactlyOnceWith(["owner", IMAGE_GENERATION_DEBIT, requestId]);
    expect(mocks.quota).toHaveBeenCalledExactlyOnceWith("owner", "site", tx);
    expect(mocks.createTransaction).toHaveBeenCalledExactlyOnceWith(
      "owner", IMAGE_GENERATION_DEBIT, -2, expect.any(String), undefined, undefined,
      { executor: tx, idempotencyKey: requestId, rejectIfNegative: true },
    );
  });

  it("debits nothing for a site the user does not own", async () => {
    mocks.owner.mockRejectedValue(new MediaUploadPolicyError("Sajten hittades inte.", 404));
    await expect(reserveImageGeneration("owner", order, 2)).rejects.toMatchObject({ status: 404 });
    expect(mocks.lock).not.toHaveBeenCalled();
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("stops at the site's image quota before the debit", async () => {
    mocks.quota.mockResolvedValue({ images: 200 });
    await expect(reserveImageGeneration("owner", order, 2)).rejects.toMatchObject({ status: 400 });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("refuses a price above the approved maximum and accepts exactly the maximum", async () => {
    await expect(reserveImageGeneration("owner", { ...order, maxCredits: 1 }, 2))
      .rejects.toMatchObject({ status: 409 });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
    await expect(reserveImageGeneration("owner", { ...order, maxCredits: 2 }, 2)).resolves.toEqual({ kind: "new" });
  });
});

describe("reserveImageGeneration: a repeated order ID never refunds", () => {
  beforeEach(() => {
    state.ledger[IMAGE_GENERATION_DEBIT] = { amount: -2 };
  });

  it("returns the delivered image, looked up by user and order filename only", async () => {
    state.ledger[IMAGE_GENERATION_DELIVERED] = { amount: 0 };
    state.media = [savedImage];
    await expect(reserveImageGeneration("owner", order, 1)).resolves.toEqual({
      kind: "done", image: { id: "77", url, filename, mimeType: "image/webp" }, credits: 2,
    });
    expect(mocks.mediaRead).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ params: ["owner", filename] }));
    expect(mocks.quota).not.toHaveBeenCalled();
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("refuses an order ID reused for another of the user's sites (fynd 1)", async () => {
    state.ledger[IMAGE_GENERATION_DELIVERED] = { amount: 0 };
    state.media = [{ ...savedImage, projectId: "other-site" }];
    await expect(reserveImageGeneration("owner", order, 2)).resolves.toEqual({ kind: "other_site" });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("keeps the charge when the delivered image was deleted (fynd 1)", async () => {
    state.ledger[IMAGE_GENERATION_DELIVERED] = { amount: 0 };
    await expect(reserveImageGeneration("owner", order, 2)).resolves.toEqual({ kind: "removed" });
    expect(mocks.ledgerRead).not.toHaveBeenCalledWith(["owner", IMAGE_GENERATION_REFUND, requestId]);
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("reports an already refunded order", async () => {
    state.ledger[IMAGE_GENERATION_REFUND] = { amount: 2 };
    await expect(reserveImageGeneration("owner", order, 2)).resolves.toEqual({ kind: "refunded" });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("leaves an old undelivered order to the sweep instead of refunding it", async () => {
    await expect(reserveImageGeneration("owner", order, 2)).resolves.toEqual({ kind: "in_progress" });
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });
});

describe("delivery receipt and refunds", () => {
  it("writes a zero-credit receipt under the account lock, keyed by the order", async () => {
    await markImageGenerationDelivered(tx as never, "owner", requestId);
    expect(mocks.lock).toHaveBeenCalledExactlyOnceWith("update", ["owner"]);
    expect(mocks.ledgerRead).toHaveBeenCalledExactlyOnceWith(["owner", IMAGE_GENERATION_REFUND, requestId]);
    expect(mocks.createTransaction).toHaveBeenCalledExactlyOnceWith(
      "owner", IMAGE_GENERATION_DELIVERED, 0, expect.any(String), undefined, undefined,
      { executor: tx, idempotencyKey: requestId },
    );
  });

  it("refuses to deliver an order that was already refunded", async () => {
    state.ledger[IMAGE_GENERATION_REFUND] = { amount: 2 };
    await expect(markImageGenerationDelivered(tx as never, "owner", requestId))
      .rejects.toBeInstanceOf(ImageOrderSettledError);
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });

  it("refunds the debited amount once, keyed by the order", async () => {
    state.ledger[IMAGE_GENERATION_DEBIT] = { amount: -2 };
    await expect(refundImageGeneration("owner", requestId)).resolves.toBe(true);
    expect(mocks.lock).toHaveBeenCalledExactlyOnceWith("update", ["owner"]);
    expect(mocks.createTransaction).toHaveBeenCalledExactlyOnceWith(
      "owner", IMAGE_GENERATION_REFUND, 2, expect.any(String), undefined, undefined,
      { executor: tx, idempotencyKey: requestId },
    );
  });

  it("never refunds a delivered order or an order without a debit", async () => {
    await expect(refundImageGeneration("owner", requestId)).resolves.toBe(false);
    state.ledger[IMAGE_GENERATION_DEBIT] = { amount: -2 };
    state.ledger[IMAGE_GENERATION_DELIVERED] = { amount: 0 };
    await expect(refundImageGeneration("owner", requestId)).resolves.toBe(false);
    expect(mocks.createTransaction).not.toHaveBeenCalled();
  });
});

describe("refundStaleImageGenerations (fynd 2)", () => {
  const now = new Date("2026-12-10T05:00:00.000Z");

  it("selects only unsettled debits older than ten minutes within the last week", async () => {
    await expect(refundStaleImageGenerations(now)).resolves.toEqual({ checked: 0, refunded: 0, errors: 0 });
    const [[query, limit]] = mocks.candidates.mock.calls;
    expect(limit).toBe(25);
    expect(query.params).toEqual([
      IMAGE_GENERATION_DEBIT,
      new Date("2026-12-10T04:50:00.000Z").toISOString(),
      new Date("2026-12-03T05:00:00.000Z").toISOString(),
      IMAGE_GENERATION_DELIVERED,
      IMAGE_GENERATION_REFUND,
    ]);
    expect(query.sql).toContain('"transactions"."created_at" <= $2');
    expect(query.sql).toContain('"transactions"."created_at" > $3');
    expect(query.sql).toContain("not exists");
    expect(query.sql).toContain('settled.user_id = "transactions"."user_id"');
    expect(query.sql).toContain('settled.idempotency_key = "transactions"."idempotency_key"');
  });

  it("refunds each dead order through the same guarded refund and counts failures", async () => {
    mocks.candidates.mockReturnValue([
      { userId: "owner", requestId },
      { userId: "other", requestId: "second" },
    ]);
    state.ledger[IMAGE_GENERATION_DEBIT] = { amount: -1 };
    mocks.createTransaction.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("db"));
    await expect(refundStaleImageGenerations(now)).resolves.toEqual({ checked: 2, refunded: 1, errors: 1 });
    expect(mocks.createTransaction).toHaveBeenNthCalledWith(
      1, "owner", IMAGE_GENERATION_REFUND, 1, expect.any(String), undefined, undefined,
      { executor: tx, idempotencyKey: requestId },
    );
    expect(mocks.createTransaction).toHaveBeenNthCalledWith(
      2, "other", IMAGE_GENERATION_REFUND, 1, expect.any(String), undefined, undefined,
      { executor: tx, idempotencyKey: "second" },
    );
  });
});
