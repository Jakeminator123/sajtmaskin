import { createHmac } from "node:crypto";
import { BlobNotFoundError, get, head, put } from "@vercel/blob";

export const MAX_QUICK_EMAIL_IMAGE_BYTES = 600_000;

function imagePath(token: string): string | null {
  const seed = process.env.KOSTNADSFRI_PASSWORD_SEED?.trim();
  if (!seed || !process.env.BLOB_READ_WRITE_TOKEN || !/^[A-Za-z0-9_-]{27}$/.test(token)) return null;
  const digest = createHmac("sha256", seed).update("kostnadsfri-mail-image-v1\0" + token).digest("hex");
  return `kostnadsfri/mail-images/v1/${digest}.jpg`;
}

function validMetadata(blob: { pathname: string; contentType: string; size: number }, path: string) {
  return blob.pathname === path && blob.contentType === "image/jpeg" && blob.size > 0 && blob.size <= MAX_QUICK_EMAIL_IMAGE_BYTES;
}

export async function hasQuickEmailImage(token: string, signal: AbortSignal): Promise<boolean> {
  const path = imagePath(token);
  if (!path) throw new Error("Image store unavailable");
  try {
    return validMetadata(await head(path, { token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal }), path);
  } catch (error) {
    if (error instanceof BlobNotFoundError) return false;
    throw error;
  }
}

export async function saveQuickEmailImage(token: string, jpeg: Buffer, signal: AbortSignal): Promise<boolean> {
  const path = imagePath(token);
  if (!path || jpeg.length < 4 || jpeg.length > MAX_QUICK_EMAIL_IMAGE_BYTES
    || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) return false;
  try {
    const result = await put(path, jpeg, {
      access: "public", contentType: "image/jpeg", addRandomSuffix: false, allowOverwrite: false,
      token: process.env.BLOB_READ_WRITE_TOKEN, abortSignal: signal,
    });
    return result.pathname === path && result.contentType === "image/jpeg";
  } catch {
    // Another instance may have created the immutable screenshot for this invitation.
    return hasQuickEmailImage(token, signal);
  }
}

export async function readQuickEmailImage(token: string, etag?: string) {
  const path = imagePath(token);
  if (!path) return null;
  const result = await get(path, {
    access: "public", token: process.env.BLOB_READ_WRITE_TOKEN, ifNoneMatch: etag, abortSignal: AbortSignal.timeout(6_000),
  });
  if (!result || result.blob.pathname !== path) return null;
  if (result.statusCode === 200 && !validMetadata(result.blob, path)) {
    await result.stream.cancel();
    return null;
  }
  return result;
}
