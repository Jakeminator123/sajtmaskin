import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const dependencies = vi.hoisted(() => ({ head: vi.fn(), put: vi.fn(), del: vi.fn(), pageBySlug: vi.fn() }));
vi.mock("@vercel/blob", () => ({
  head: dependencies.head, put: dependencies.put, del: dependencies.del, get: vi.fn(),
  BlobNotFoundError: class extends Error {},
}));
vi.mock("@/lib/db/services/kostnadsfri", () => ({ getKostnadsfriPageBySlug: dependencies.pageBySlug }));
import { BlobNotFoundError } from "@vercel/blob";
import { MAX_QUICK_EMAIL_GIF_BYTES } from "@/lib/kostnadsfri/quick-email-gif-store";
import { DELETE, PUT } from "./route";

const API_KEY = "test-api-key";
const SLUG = "kafe-exempel-ab";
// Hosted databases hand out the bigint page id as text.
const PAGE_ID = "42";
const storage = new Map<string, Buffer>();
const gif = (size = 64) => Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(size - 7, 1), Buffer.from([0x3b])]);
const context = (slug = SLUG) => ({ params: Promise.resolve({ slug }) });

function request(method: "PUT" | "DELETE", options: { key?: string | null; type?: string; body?: Uint8Array; length?: number } = {}) {
  const headers: Record<string, string> = {};
  const key = options.key === undefined ? API_KEY : options.key;
  if (key !== null) headers["x-api-key"] = key;
  if (method === "PUT") headers["content-type"] = options.type ?? "image/gif";
  if (options.length !== undefined) headers["content-length"] = String(options.length);
  return new NextRequest(`http://localhost/api/kostnadsfri/${SLUG}/mail-gif`, {
    method, headers, ...(options.body && { body: new Uint8Array(options.body) }),
  });
}

async function expectFailure(response: Response, status: number) {
  expect(response.status).toBe(status);
  const text = await response.text();
  expect(text).not.toContain(API_KEY);
  expect(text).not.toContain(process.env.KOSTNADSFRI_PASSWORD_SEED!);
  expect(JSON.parse(text).success).toBe(false);
}

beforeEach(() => {
  vi.resetAllMocks();
  storage.clear();
  vi.stubEnv("KOSTNADSFRI_API_KEY", API_KEY);
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", randomBytes(32).toString("hex"));
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "local-mocked-sdk");
  dependencies.pageBySlug.mockImplementation(async (slug: string) => (slug === SLUG ? { id: PAGE_ID, slug } : null));
  dependencies.head.mockImplementation(async (path: string) => {
    const bytes = storage.get(path);
    if (!bytes) throw new BlobNotFoundError();
    return { pathname: path, contentType: "image/gif", size: bytes.length };
  });
  dependencies.put.mockImplementation(async (path: string, bytes: Buffer, options: { contentType: string }) => {
    storage.set(path, bytes);
    return { pathname: path, contentType: options.contentType };
  });
  dependencies.del.mockImplementation(async (path: string) => { storage.delete(path); });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("PUT /api/kostnadsfri/[slug]/mail-gif", () => {
  it.each([
    ["no key", null],
    ["a wrong key", "wrong-key"],
  ])("rejects %s before touching the page or the store", async (_label, key) => {
    await expectFailure(await PUT(request("PUT", { key, body: gif() }), context()), 401);
    vi.stubEnv("KOSTNADSFRI_API_KEY", "");
    await expectFailure(await PUT(request("PUT", { key: "", body: gif() }), context()), 401);
    expect(dependencies.pageBySlug).not.toHaveBeenCalled();
    expect(dependencies.put).not.toHaveBeenCalled();
  });

  it("stores and then replaces the page GIF with the right key", async () => {
    const first = await PUT(request("PUT", { body: gif(64) }), context());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ success: true, slug: SLUG, bytes: 64 });
    const replaced = await PUT(request("PUT", { type: "image/gif; charset=binary", body: gif(90) }), context());
    expect(replaced.status).toBe(200);
    expect(dependencies.put).toHaveBeenCalledTimes(2);
    expect(dependencies.put.mock.calls[1]![0]).toBe(dependencies.put.mock.calls[0]![0]);
    expect([...storage.values()]).toEqual([gif(90)]);
    expect(dependencies.pageBySlug).toHaveBeenCalledWith(SLUG);
  });

  it("answers 404 for an unknown or malformed slug", async () => {
    await expectFailure(await PUT(request("PUT", { body: gif() }), context("okand-ab")), 404);
    await expectFailure(await PUT(request("PUT", { body: gif() }), context("../etc")), 404);
    expect(dependencies.pageBySlug).toHaveBeenCalledTimes(1);
    expect(dependencies.put).not.toHaveBeenCalled();
  });

  it("rejects wrong content types, invalid bytes and oversize bodies", async () => {
    await expectFailure(await PUT(request("PUT", { type: "image/jpeg", body: gif() }), context()), 415);
    await expectFailure(await PUT(request("PUT", { body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) }), context()), 422);
    await expectFailure(await PUT(request("PUT", { body: gif().subarray(0, 63) }), context()), 422);
    await expectFailure(await PUT(request("PUT"), context()), 422);
    await expectFailure(await PUT(request("PUT", { body: gif(MAX_QUICK_EMAIL_GIF_BYTES + 1) }), context()), 413);
    expect(dependencies.put).not.toHaveBeenCalled();
    expect((await PUT(request("PUT", { body: gif(MAX_QUICK_EMAIL_GIF_BYTES) }), context())).status).toBe(200);
  });

  it("refuses a declared oversize body before reading it", async () => {
    const declared = request("PUT", { body: gif(), length: MAX_QUICK_EMAIL_GIF_BYTES + 1 });
    await expectFailure(await PUT(declared, context()), 413);
    expect(declared.bodyUsed).toBe(false);
    expect(dependencies.put).not.toHaveBeenCalled();
  });

  it("stores under the same path whether the page id is text or a number", async () => {
    expect((await PUT(request("PUT", { body: gif(64) }), context())).status).toBe(200);
    dependencies.pageBySlug.mockResolvedValue({ id: 42, slug: SLUG });
    expect((await PUT(request("PUT", { body: gif(90) }), context())).status).toBe(200);
    expect(dependencies.put.mock.calls[1]![0]).toBe(dependencies.put.mock.calls[0]![0]);
    expect((await (await DELETE(request("DELETE"), context())).json()).removed).toBe(true);
  });

  it("answers 503 without echoing anything when the store is missing or fails", async () => {
    dependencies.put.mockRejectedValueOnce(new Error("upload failed"));
    await expectFailure(await PUT(request("PUT", { body: gif() }), context()), 503);
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    await expectFailure(await PUT(request("PUT", { body: gif() }), context()), 503);
    await expectFailure(await DELETE(request("DELETE"), context()), 503);
  });
});

describe("DELETE /api/kostnadsfri/[slug]/mail-gif", () => {
  it("removes the GIF so the page falls back to its JPEG, and reports when there was none", async () => {
    await expectFailure(await DELETE(request("DELETE", { key: "wrong-key" }), context()), 401);
    await expectFailure(await DELETE(request("DELETE"), context("okand-ab")), 404);
    await PUT(request("PUT", { body: gif() }), context());
    const removed = await DELETE(request("DELETE"), context());
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ success: true, slug: SLUG, removed: true });
    expect(storage.size).toBe(0);
    expect(await (await DELETE(request("DELETE"), context())).json()).toEqual({ success: true, slug: SLUG, removed: false });
    expect(dependencies.del).toHaveBeenCalledTimes(1);
  });
});
