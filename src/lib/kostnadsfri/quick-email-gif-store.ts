import { createHmac } from "node:crypto";
import { BlobNotFoundError, del, get, head, put } from "@vercel/blob";

/**
 * Operator-uploaded animated mail image for one kostnadsfri page. Keyed by the
 * page, not by the invitation token, so one upload covers every `/q-image/`
 * link of the page. Replaceable; without it `/q-image/` serves the JPEG.
 */
export const MAX_QUICK_EMAIL_GIF_BYTES = 1_500_000;
/** Header (6) + logical screen descriptor (7) + trailer (1). */
const MIN_GIF_BYTES = 14;
/** Short edge cache: a replaced or removed GIF can still be served for this long. */
const GIF_CACHE_SECONDS = 60;
/** A page id as the database driver hands it out: a number, or the bigint as text in hosted databases. */
type QuickPageId = number | string;

export function isGifBytes(bytes: Uint8Array): boolean {
  if (bytes.length < MIN_GIF_BYTES || bytes.length > MAX_QUICK_EMAIL_GIF_BYTES) return false;
  const signature = Buffer.from(bytes.buffer, bytes.byteOffset, 6).toString("latin1");
  return (signature === "GIF87a" || signature === "GIF89a") && bytes[bytes.length - 1] === 0x3b;
}

/** One decimal text per page, whether the id arrives as 42 or "42". */
function pageKey(pageId: unknown): string | null {
  if (typeof pageId === "number") return Number.isSafeInteger(pageId) && pageId > 0 ? String(pageId) : null;
  return typeof pageId === "string" && /^[1-9]\d{0,18}$/.test(pageId) ? pageId : null;
}

/**
 * The Blob token and the seed are one value for every Vercel environment, the
 * page ids are not: Preview and Development share the DEV database, Production
 * has its own. Production therefore gets its own namespace, in the HMAC input and
 * in the folder, so a GIF uploaded via staging or locally for DEV page N is never
 * served for PROD page N, and the other way round. Every other environment
 * (including a missing `VERCEL_ENV`) keeps the original path. Read per call.
 */
function isProductionStore(): boolean {
  return process.env.VERCEL_ENV?.trim().toLowerCase() === "production";
}

function gifPath(pageId: QuickPageId): string | null {
  const seed = process.env.KOSTNADSFRI_PASSWORD_SEED?.trim();
  const key = pageKey(pageId);
  if (!seed || !process.env.BLOB_READ_WRITE_TOKEN || !key) return null;
  const production = isProductionStore();
  const label = production ? "kostnadsfri-mail-gif-v1-production\0" : "kostnadsfri-mail-gif-v1\0";
  const digest = createHmac("sha256", seed).update(label + key).digest("hex");
  return production ? `kostnadsfri/mail-gifs/production/v1/${digest}.gif` : `kostnadsfri/mail-gifs/v1/${digest}.gif`;
}

function validMetadata(blob: { pathname: string; contentType: string; size: number }, path: string) {
  return blob.pathname === path && blob.contentType === "image/gif" && blob.size >= MIN_GIF_BYTES
    && blob.size <= MAX_QUICK_EMAIL_GIF_BYTES;
}

export const quickPageGifStoreAvailable = () => gifPath(1) !== null;

/** False when the page has no GIF or the store is not configured. */
export async function hasQuickPageGif(pageId: QuickPageId, signal: AbortSignal = AbortSignal.timeout(3_000)): Promise<boolean> {
  const path = gifPath(pageId);
  if (!path) return false;
  try {
    return validMetadata(await head(path, { token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal }), path);
  } catch (error) {
    if (error instanceof BlobNotFoundError) return false;
    throw error;
  }
}

/** Stores or replaces the page GIF. False on invalid bytes, missing store or failed write. */
export async function saveQuickPageGif(pageId: QuickPageId, gif: Uint8Array, signal: AbortSignal): Promise<boolean> {
  const path = gifPath(pageId);
  if (!path || !isGifBytes(gif)) return false;
  try {
    const result = await put(path, Buffer.from(gif), {
      access: "public", contentType: "image/gif", addRandomSuffix: false, allowOverwrite: true,
      cacheControlMaxAge: GIF_CACHE_SECONDS, token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal,
    });
    return result.pathname === path && result.contentType === "image/gif";
  } catch {
    return false;
  }
}

/** Removes the page GIF. `false` when there was none. Throws when the store is unavailable. */
export async function removeQuickPageGif(pageId: QuickPageId, signal: AbortSignal): Promise<boolean> {
  const path = gifPath(pageId);
  if (!path) throw new Error("GIF store unavailable");
  if (!(await hasQuickPageGif(pageId, signal))) return false;
  await del(path, { token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal });
  return true;
}

/** The page GIF for `/q-image/`, or null when the page has none (the caller then serves the JPEG). */
export async function readQuickPageGif(pageId: QuickPageId, etag?: string) {
  const path = gifPath(pageId);
  if (!path) return null;
  const result = await get(path, {
    access: "public", token: process.env.BLOB_READ_WRITE_TOKEN, ifNoneMatch: etag,
    abortSignal: AbortSignal.timeout(4_000),
  });
  if (!result || result.blob.pathname !== path) return null;
  if (result.statusCode === 200 && !validMetadata(result.blob, path)) {
    await result.stream.cancel();
    return null;
  }
  return result;
}
