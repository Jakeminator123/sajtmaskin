import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../../app/q-image/[token]/route";
import { prepareQuickEmailImage } from "./quick-email-image";
import { prepareQuickSite, renderQuickSiteHtml } from "./quick-site";

const dependencies = vi.hoisted(() => ({
  head: vi.fn(), put: vi.fn(), get: vi.fn(), resolver: vi.fn(), after: vi.fn(), capture: vi.fn(),
}));
vi.mock("@vercel/blob", () => ({
  head: dependencies.head, put: dependencies.put, get: dependencies.get, BlobNotFoundError: class extends Error {},
}));
vi.mock("next/server", () => ({ after: dependencies.after }));
vi.mock("@/lib/db/services/kostnadsfri-quick-mail-link", () => ({ resolveQuickImageToken: dependencies.resolver }));
vi.mock("./quick-email-image-capture", () => ({ captureQuickEmailImage: dependencies.capture }));
import { BlobNotFoundError } from "@vercel/blob";

const storage = new Map<string, Buffer>();
const newToken = () => randomBytes(20).toString("base64url");
const metadata = (pathname: string, bytes: Buffer) => ({
  pathname, contentType: "image/jpeg", size: bytes.length, etag: '"stored-preview"',
});
const readImage = (token: string, headers?: HeadersInit) =>
  GET(new Request("http://localhost/q-image/" + token, { headers }), { params: Promise.resolve({ token }) });

beforeEach(() => {
  vi.resetAllMocks();
  storage.clear();
  vi.stubEnv("KOSTNADSFRI_PASSWORD_SEED", randomBytes(32).toString("hex"));
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "local-mocked-sdk");
  dependencies.head.mockImplementation(async (path: string) => {
    const bytes = storage.get(path);
    if (!bytes) throw new BlobNotFoundError();
    return metadata(path, bytes);
  });
  dependencies.put.mockImplementation(async (path: string, bytes: Buffer) => {
    if (storage.has(path)) throw new Error("already exists");
    storage.set(path, bytes);
    return metadata(path, bytes);
  });
  dependencies.get.mockImplementation(async (path: string, options: { ifNoneMatch?: string }) => {
    const bytes = storage.get(path);
    if (!bytes) return null;
    const blob = metadata(path, bytes);
    if (options.ifNoneMatch === blob.etag) return { statusCode: 304, blob, stream: null };
    return { statusCode: 200, blob, stream: new Response(new Uint8Array(bytes)).body };
  });
  dependencies.resolver.mockResolvedValue({ page: {}, draft: {} });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("prepared personal email screenshot", () => {
  it.each(["A&M Café AB", "Melvins Barbershop AB", "Jakobs Vildmarkshotell"])(
    "returns the stored JPEG for the complete approved %s page without opening a browser in the email path",
    async (companyName) => {
      const token = newToken();
      const site = prepareQuickSite({ companyName })!;
      expect(await prepareQuickEmailImage(token, site)).toBe("ready");
      const [path, bytes, options] = dependencies.put.mock.calls[0]!;
      expect(path).toMatch(/^kostnadsfri\/mail-images\/v1\/[a-f0-9]{64}\.jpg$/);
      expect(path).not.toContain(token);
      expect(options).toMatchObject({ access: "public", addRandomSuffix: false, allowOverwrite: false });
      expect(bytes.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      expect(bytes.length).toBeGreaterThan(10_000);
      for (let pass = 0; pass < 2; pass++) {
        const result = await readImage(token);
        expect(result.status).toBe(200);
        expect(result.headers.get("Content-Type")).toBe("image/jpeg");
        expect(Buffer.from(await result.arrayBuffer())).toEqual(bytes);
      }
      expect((await readImage(token, { "if-none-match": '"stored-preview"' })).status).toBe(304);
      expect(dependencies.resolver).toHaveBeenCalledTimes(3);
      expect(dependencies.capture).not.toHaveBeenCalled();
      expect(dependencies.put).toHaveBeenCalledTimes(1);
    },
  );

  it("captures the exact changed HTML and leaves the first stored screenshot immutable on retry", async () => {
    const token = newToken();
    const site = { ...prepareQuickSite({ companyName: "A&M Café AB" })!, heading: "En egen rubrik" };
    dependencies.capture.mockResolvedValue(Buffer.from([0xff, 0xd8, 0x31, 0xff, 0xd9]));
    expect(await prepareQuickEmailImage(token, site)).toBe("ready");
    expect(dependencies.capture).toHaveBeenCalledWith(renderQuickSiteHtml(site), site, expect.any(AbortSignal));
    expect(await prepareQuickEmailImage(token, { ...site, heading: "Ändrad efter utskick" })).toBe("ready");
    expect(dependencies.put).toHaveBeenCalledTimes(1);
    expect(dependencies.capture).toHaveBeenCalledTimes(1);
  });

  it("signals pending while a screenshot is being created, then returns ready for the same token", async () => {
    vi.useFakeTimers();
    const token = newToken();
    const site = { ...prepareQuickSite({ companyName: "Melvins Barbershop AB" })!, heading: "Personlig rubrik" };
    let finish!: (bytes: Buffer) => void;
    dependencies.capture.mockReturnValue(new Promise<Buffer>((resolve) => { finish = resolve; }));
    const first = prepareQuickEmailImage(token, site);
    const retry = prepareQuickEmailImage(token, site);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await first).toBe("pending");
    expect(await retry).toBe("pending");
    expect(dependencies.after).toHaveBeenCalled();
    finish(Buffer.from([0xff, 0xd8, 0x31, 0xff, 0xd9]));
    await dependencies.after.mock.calls[0]![0]();
    expect(await prepareQuickEmailImage(token, site)).toBe("ready");
    expect(dependencies.capture).toHaveBeenCalledTimes(1);
  });

  it("omits pending when after() cannot keep a slow capture alive", async () => {
    vi.useFakeTimers();
    const site = { ...prepareQuickSite({ companyName: "A&M Café AB" })!, heading: "Ny rubrik" };
    let finish!: (bytes: Buffer) => void;
    dependencies.capture.mockReturnValue(new Promise<Buffer>((resolve) => { finish = resolve; }));
    dependencies.after.mockImplementationOnce(() => { throw new Error("no request lifetime"); });
    const result = prepareQuickEmailImage(newToken(), site);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await result).toBe("unavailable");
    expect(dependencies.capture).toHaveBeenCalledOnce();
    finish(Buffer.alloc(0));
  });

  it("omits pending while a store lookup has yet to confirm that an image needs preparing", async () => {
    vi.useFakeTimers();
    const site = prepareQuickSite({ companyName: "A&M Café AB" })!;
    let fail!: (reason: Error) => void;
    dependencies.head.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    const result = prepareQuickEmailImage(newToken(), site);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await result).toBe("unavailable");
    expect(dependencies.capture).not.toHaveBeenCalled();
    fail(new Error("store unavailable"));
    await dependencies.after.mock.calls[0]![0]();
    expect(dependencies.put).not.toHaveBeenCalled();
  });

  it("omits the image on capture or storage failure or missing credentials", async () => {
    const site = { ...prepareQuickSite({ companyName: "A&M Café AB" })!, heading: "Ny rubrik" };
    dependencies.capture.mockRejectedValueOnce(new Error("no browser"));
    expect(await prepareQuickEmailImage(newToken(), site)).toBe("unavailable");
    dependencies.head.mockRejectedValueOnce(new Error("store offline"));
    expect(await prepareQuickEmailImage(newToken(), site)).toBe("unavailable");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    expect(await prepareQuickEmailImage(newToken(), site)).toBe("unavailable");
    expect(dependencies.put).not.toHaveBeenCalled();
    expect(dependencies.after).not.toHaveBeenCalled();
  });

  it("returns unavailable immediately if the JPEG cannot be stored", async () => {
    dependencies.put.mockRejectedValueOnce(new Error("upload failed"));
    const site = prepareQuickSite({ companyName: "A&M Café AB" })!;
    expect(await prepareQuickEmailImage(newToken(), site)).toBe("unavailable");
    expect(dependencies.after).not.toHaveBeenCalled();
  });

  it("does not serve revoked, missing or malformed images and never starts a write from the public route", async () => {
    const token = newToken();
    dependencies.resolver.mockResolvedValueOnce(null);
    expect((await readImage(token)).status).toBe(404);
    expect((await readImage("no-token")).status).toBe(404);
    expect(dependencies.get).not.toHaveBeenCalled();
    expect((await readImage(token)).status).toBe(404);
    dependencies.get.mockRejectedValueOnce(new Error("unavailable"));
    expect((await readImage(token)).status).toBe(503);
    expect(dependencies.put).not.toHaveBeenCalled();
    expect(dependencies.capture).not.toHaveBeenCalled();
  });
});
