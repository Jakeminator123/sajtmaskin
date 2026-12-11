import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../app/q-image/[token]/route";
import {
  hasQuickPageGif,
  isGifBytes,
  MAX_QUICK_EMAIL_GIF_BYTES,
  readQuickPageGif,
  removeQuickPageGif,
  saveQuickPageGif,
} from "./quick-email-gif-store";
import { saveQuickEmailImage } from "./quick-email-image-store";

const dependencies = vi.hoisted(() => ({ head: vi.fn(), put: vi.fn(), get: vi.fn(), del: vi.fn(), resolver: vi.fn() }));
vi.mock("@vercel/blob", () => ({
  head: dependencies.head, put: dependencies.put, get: dependencies.get, del: dependencies.del,
  BlobNotFoundError: class extends Error {},
}));
vi.mock("@/lib/db/services/kostnadsfri-quick-mail-link", () => ({ resolveQuickImageToken: dependencies.resolver }));
import { BlobNotFoundError } from "@vercel/blob";

type Stored = { bytes: Buffer; contentType: string; etag: string };
const storage = new Map<string, Stored>();
let writes = 0;
const newToken = () => randomBytes(20).toString("base64url");
const metadata = (pathname: string, stored: Stored) => ({
  pathname, contentType: stored.contentType, size: stored.bytes.length, etag: stored.etag,
});
const gif = (size = 64, version = "GIF89a") =>
  Buffer.concat([Buffer.from(version, "latin1"), Buffer.alloc(size - 7, 1), Buffer.from([0x3b])]);
const jpeg = Buffer.from([0xff, 0xd8, 0x31, 0x32, 0xff, 0xd9]);
const readImage = (token: string, headers?: HeadersInit) =>
  GET(new Request("http://localhost/q-image/" + token, { headers }), { params: Promise.resolve({ token }) });
const signal = () => AbortSignal.timeout(1_000);

beforeEach(() => {
  vi.resetAllMocks();
  storage.clear();
  writes = 0;
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", randomBytes(32).toString("hex"));
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "local-mocked-sdk");
  vi.stubEnv("VERCEL_ENV", undefined);
  dependencies.head.mockImplementation(async (path: string) => {
    const stored = storage.get(path);
    if (!stored) throw new BlobNotFoundError();
    return metadata(path, stored);
  });
  dependencies.put.mockImplementation(async (path: string, bytes: Buffer, options: { contentType: string; allowOverwrite?: boolean }) => {
    if (storage.has(path) && !options.allowOverwrite) throw new Error("already exists");
    const stored = { bytes, contentType: options.contentType, etag: `"v${++writes}"` };
    storage.set(path, stored);
    return metadata(path, stored);
  });
  dependencies.get.mockImplementation(async (path: string, options: { ifNoneMatch?: string }) => {
    const stored = storage.get(path);
    if (!stored) return null;
    const blob = metadata(path, stored);
    if (options.ifNoneMatch === blob.etag) return { statusCode: 304, blob, stream: null };
    return { statusCode: 200, blob, stream: new Response(new Uint8Array(stored.bytes)).body };
  });
  dependencies.del.mockImplementation(async (path: string) => { storage.delete(path); });
  dependencies.resolver.mockResolvedValue({ page: { id: 42 }, draft: {} });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("page GIF bytes", () => {
  it.each([
    ["GIF89a", true, gif(64)],
    ["GIF87a", true, gif(64, "GIF87a")],
    ["the maximum size", true, gif(MAX_QUICK_EMAIL_GIF_BYTES)],
    ["one byte over the maximum", false, gif(MAX_QUICK_EMAIL_GIF_BYTES + 1)],
    ["a missing trailer", false, Buffer.concat([gif(64).subarray(0, 63), Buffer.from([0x00])])],
    ["a wrong signature", false, Buffer.concat([Buffer.from("GIF90a", "latin1"), gif(64).subarray(6)])],
    ["a JPEG", false, jpeg],
    ["a stub of a header", false, Buffer.from("GIF89a;", "latin1")],
    ["nothing", false, Buffer.alloc(0)],
  ])("%s is valid: %s", (_label, valid, bytes) => {
    expect(isGifBytes(bytes)).toBe(valid);
  });

  it("stores under a page-keyed, replaceable path that does not reveal the page", async () => {
    expect(await saveQuickPageGif(42, gif(64), signal())).toBe(true);
    const [path, , options] = dependencies.put.mock.calls[0]!;
    expect(path).toMatch(/^kostnadsfri\/mail-gifs\/v1\/[a-f0-9]{64}\.gif$/);
    expect(options).toMatchObject({ access: "public", contentType: "image/gif", addRandomSuffix: false, allowOverwrite: true });
    expect(await saveQuickPageGif(42, gif(80), signal())).toBe(true);
    expect(dependencies.put.mock.calls[1]![0]).toBe(path);
    expect(await saveQuickPageGif(43, gif(64), signal())).toBe(true);
    expect(dependencies.put.mock.calls[2]![0]).not.toBe(path);
    expect(await saveQuickPageGif(42, jpeg, signal())).toBe(false);
    expect(dependencies.put).toHaveBeenCalledTimes(3);
  });

  it("reports no GIF and refuses to write without the store credentials", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    expect(await hasQuickPageGif(42)).toBe(false);
    expect(await saveQuickPageGif(42, gif(), signal())).toBe(false);
    await expect(removeQuickPageGif(42, signal())).rejects.toThrow();
    expect(dependencies.put).not.toHaveBeenCalled();
  });
});

describe("/q-image chooses the page GIF over the draft JPEG", () => {
  it("serves the draft JPEG exactly as before when the page has no GIF", async () => {
    const token = newToken();
    expect(await saveQuickEmailImage(token, jpeg, signal())).toBe(true);
    const response = await readImage(token);
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "cache-control": "private, no-cache",
      "content-length": String(jpeg.length),
      "content-type": "image/jpeg",
      etag: '"v1"',
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, noarchive",
    });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
    expect((await readImage(token, { "if-none-match": '"v1"' })).status).toBe(304);
  });

  it("serves the GIF for every invitation link of the page, with its own ETag and 304", async () => {
    const [first, second] = [newToken(), newToken()];
    await saveQuickEmailImage(first, jpeg, signal());
    const animation = gif(200);
    await saveQuickPageGif(42, animation, signal());
    for (const token of [first, second]) {
      const response = await readImage(token);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/gif");
      expect(response.headers.get("Content-Length")).toBe(String(animation.length));
      expect(response.headers.get("ETag")).toBe('"v2"');
      expect(response.headers.get("Cache-Control")).toBe("private, no-cache");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(animation);
    }
    expect((await readImage(first, { "if-none-match": '"v2"' })).status).toBe(304);
    // A client holding the JPEG's ETag gets the GIF, not a stale 304.
    expect((await readImage(first, { "if-none-match": '"v1"' })).headers.get("Content-Type")).toBe("image/gif");
  });

  it("follows a replaced GIF and falls back to the JPEG after removal", async () => {
    const token = newToken();
    await saveQuickEmailImage(token, jpeg, signal());
    await saveQuickPageGif(42, gif(100), signal());
    const replacement = gif(120);
    await saveQuickPageGif(42, replacement, signal());
    const replaced = await readImage(token, { "if-none-match": '"v2"' });
    expect(replaced.status).toBe(200);
    expect(Buffer.from(await replaced.arrayBuffer())).toEqual(replacement);
    expect(await removeQuickPageGif(42, signal())).toBe(true);
    expect(await removeQuickPageGif(42, signal())).toBe(false);
    const fallback = await readImage(token, { "if-none-match": '"v3"' });
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("Content-Type")).toBe("image/jpeg");
    expect(Buffer.from(await fallback.arrayBuffer())).toEqual(jpeg);
  });

  it("keeps the 404 and 503 behaviour and never writes from the public route", async () => {
    const token = newToken();
    await saveQuickPageGif(42, gif(), signal());
    dependencies.resolver.mockResolvedValueOnce(null);
    expect((await readImage(token)).status).toBe(404);
    expect((await readImage("no-token")).status).toBe(404);
    expect(dependencies.get).not.toHaveBeenCalled();
    dependencies.resolver.mockResolvedValueOnce({ page: { id: 43 }, draft: {} });
    expect((await readImage(token)).status).toBe(404);
    // The GIF read fails and the invitation has no JPEG: nothing to serve.
    dependencies.get.mockRejectedValueOnce(new Error("unavailable"));
    expect((await readImage(token)).status).toBe(404);
    // Both reads fail: the store is down.
    dependencies.get.mockRejectedValue(new Error("unavailable"));
    expect((await readImage(token)).status).toBe(503);
    expect(dependencies.put).toHaveBeenCalledTimes(1);
    expect(dependencies.del).not.toHaveBeenCalled();
  });

  it("serves the JPEG when only the GIF read fails", async () => {
    const token = newToken();
    await saveQuickEmailImage(token, jpeg, signal());
    await saveQuickPageGif(42, gif(), signal());
    dependencies.get.mockRejectedValueOnce(new Error("timeout"));
    const response = await readImage(token, { "if-none-match": '"v2"' });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/jpeg");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(jpeg);
  });

  it("finds the GIF when the database hands out the page id as text", async () => {
    const token = newToken();
    const animation = gif(150);
    await saveQuickPageGif(42, animation, signal());
    dependencies.resolver.mockResolvedValue({ page: { id: "42" }, draft: {} });
    const response = await readImage(token);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("image/gif");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(animation);
  });
});

describe("one namespace for production, the original path everywhere else", () => {
  // Invented seed: the real one is a single value for every Vercel environment.
  const seed = "invented-test-seed-not-a-secret";
  const originalPath = (id: string) =>
    `kostnadsfri/mail-gifs/v1/${createHmac("sha256", seed).update("kostnadsfri-mail-gif-v1\0" + id).digest("hex")}.gif`;
  const storedPath = async (vercelEnv: string | undefined, id: number | string = 42) => {
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    dependencies.put.mockClear();
    expect(await saveQuickPageGif(id, gif(64), signal())).toBe(true);
    return dependencies.put.mock.calls[0]![0] as string;
  };
  beforeEach(() => { vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", seed); });

  it.each([["preview"], ["development"], [undefined], [""], ["staging"]])(
    "keeps the original staging path when VERCEL_ENV is %j",
    async (vercelEnv) => {
      expect(await storedPath(vercelEnv)).toBe(originalPath("42"));
      expect(await storedPath(vercelEnv, "43")).toBe(originalPath("43"));
    },
  );

  it("gives production another path for the same page id and seed, in its own folder", async () => {
    const production = await storedPath("production");
    expect(production).toMatch(/^kostnadsfri\/mail-gifs\/production\/v1\/[a-f0-9]{64}\.gif$/);
    for (const other of ["preview", "development", undefined]) {
      const path = await storedPath(other);
      expect(path).not.toBe(production);
      // Not only the folder: the digest itself differs too.
      expect(path.split("/").pop()).not.toBe(production.split("/").pop());
    }
  });

  it.each([[" production "], ["PRODUCTION"], ["Production\n"]])("treats VERCEL_ENV %j as production", async (vercelEnv) => {
    expect(await storedPath(vercelEnv)).toBe(await storedPath("production"));
  });

  it("never lets a staging upload be read in production, or the other way round", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await saveQuickPageGif(42, gif(64), signal())).toBe(true);
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await hasQuickPageGif(42)).toBe(false);
    expect(await readQuickPageGif(42)).toBeNull();
    expect(await removeQuickPageGif(42, signal())).toBe(false);
    expect(await saveQuickPageGif(42, gif(80), signal())).toBe(true);
    vi.stubEnv("VERCEL_ENV", "development");
    expect(await hasQuickPageGif(42)).toBe(true);
    expect(storage.get(originalPath("42"))!.bytes.length).toBe(64);
    expect(storage.size).toBe(2);
  });
});

describe("page ids as numbers and as text", () => {
  it("uses one path for 42 and \"42\", in every store call", async () => {
    expect(await saveQuickPageGif("42", gif(64), signal())).toBe(true);
    expect(await saveQuickPageGif(42, gif(80), signal())).toBe(true);
    expect(dependencies.put.mock.calls[1]![0]).toBe(dependencies.put.mock.calls[0]![0]);
    expect(await hasQuickPageGif("42")).toBe(true);
    expect(await hasQuickPageGif("9007199254740993")).toBe(false);
    expect(await removeQuickPageGif("42", signal())).toBe(true);
    expect(await hasQuickPageGif(42)).toBe(false);
  });

  it.each([0, -1, 4.5, Number.NaN, "0", "042", "4.5", "-1", "abc", "", " 42", "1".repeat(20)])(
    "refuses the id %j",
    async (id) => {
      expect(await saveQuickPageGif(id, gif(), signal())).toBe(false);
      expect(await hasQuickPageGif(id)).toBe(false);
      await expect(removeQuickPageGif(id, signal())).rejects.toThrow();
      expect(dependencies.put).not.toHaveBeenCalled();
      expect(dependencies.head).not.toHaveBeenCalled();
    },
  );
});
