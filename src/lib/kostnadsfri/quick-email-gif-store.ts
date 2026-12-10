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
/** Short edge cache: a replaced or removed GIF must not linger. Reads bypass the cache anyway. */
const GIF_CACHE_SECONDS = 60;

export function isGifBytes(bytes: Uint8Array): boolean {
  if (bytes.length < MIN_GIF_BYTES || bytes.length > MAX_QUICK_EMAIL_GIF_BYTES) return false;
  const signature = Buffer.from(bytes.buffer, bytes.byteOffset, 6).toString("latin1");
  return (signature === "GIF87a" || signature === "GIF89a") && bytes[bytes.length - 1] === 0x3b;
}

function gifPath(pageId: number): string | null {
  const seed = process.env.KOSTNADSFRI_PASSWORD_SEED?.trim();
  if (!seed || !process.env.BLOB_READ_WRITE_TOKEN || !Number.isSafeInteger(pageId) || pageId <= 0) return null;
  const digest = createHmac("sha256", seed).update("kostnadsfri-mail-gif-v1\0" + pageId).digest("hex");
  return `kostnadsfri/mail-gifs/v1/${digest}.gif`;
}

function validMetadata(blob: { pathname: string; contentType: string; size: number }, path: string) {
  return blob.pathname === path && blob.contentType === "image/gif" && blob.size >= MIN_GIF_BYTES
    && blob.size <= MAX_QUICK_EMAIL_GIF_BYTES;
}

export const quickPageGifStoreAvailable = () => gifPath(1) !== null;

/** False when the page has no GIF or the store is not configured. */
export async function hasQuickPageGif(pageId: number, signal: AbortSignal = AbortSignal.timeout(3_000)): Promise<boolean> {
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
export async function saveQuickPageGif(pageId: number, gif: Uint8Array, signal: AbortSignal): Promise<boolean> {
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
export async function removeQuickPageGif(pageId: number, signal: AbortSignal): Promise<boolean> {
  const path = gifPath(pageId);
  if (!path) throw new Error("GIF store unavailable");
  if (!(await hasQuickPageGif(pageId, signal))) return false;
  await del(path, { token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal });
  return true;
}

/** The page GIF for `/q-image/`, or null when the page has none (the caller then serves the JPEG). */
export async function readQuickPageGif(pageId: number, etag?: string) {
  const path = gifPath(pageId);
  if (!path) return null;
  const result = await get(path, {
    access: "public", token: process.env.BLOB_READ_WRITE_TOKEN, ifNoneMatch: etag, useCache: false,
    abortSignal: AbortSignal.timeout(6_000),
  });
  if (!result || result.blob.pathname !== path) return null;
  if (result.statusCode === 200 && !validMetadata(result.blob, path)) {
    await result.stream.cancel();
    return null;
  }
  return result;
}
