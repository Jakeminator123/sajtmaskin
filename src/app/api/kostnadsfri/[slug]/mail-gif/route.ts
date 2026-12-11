import { NextResponse, type NextRequest } from "next/server";
import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { hasKostnadsfriApiKey } from "@/lib/kostnadsfri/api-key";
import {
  isGifBytes,
  MAX_QUICK_EMAIL_GIF_BYTES,
  quickPageGifStoreAvailable,
  removeQuickPageGif,
  saveQuickPageGif,
} from "@/lib/kostnadsfri/quick-email-gif-store";

export const runtime = "nodejs";

/**
 * Operator route for a page's animated mail image (same `x-api-key` as
 * `POST /api/kostnadsfri`). PUT stores or replaces the GIF from the raw body
 * (`Content-Type: image/gif`); DELETE removes it. While a GIF exists every
 * `/q-image/` link of the page serves it instead of the draft JPEG.
 */

type Context = { params: Promise<{ slug: string }> };

const reply = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const failure = (error: string, status: number) => reply({ success: false, error }, status);

async function pageFor(context: Context) {
  const { slug } = await context.params;
  return /^[a-z0-9-]{1,200}$/.test(slug) ? getKostnadsfriPageBySlug(slug) : null;
}

/** The body up to `max` bytes, or null when it is larger. */
async function readBody(request: Request, max: number): Promise<Buffer | null> {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(Buffer.from(value));
  }
}

function logFailure(operation: string, error: unknown) {
  console.error(`[API/kostnadsfri/mail-gif] Failed to ${operation} (${error instanceof Error ? error.name : typeof error})`);
}

export async function PUT(request: NextRequest, context: Context) {
  try {
    if (!hasKostnadsfriApiKey(request)) return failure("Unauthorized", 401);
    const page = await pageFor(context);
    if (!page) return failure("Page not found", 404);
    const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (type !== "image/gif") return failure("Content-Type must be image/gif", 415);
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > MAX_QUICK_EMAIL_GIF_BYTES) return failure(`GIF is larger than ${MAX_QUICK_EMAIL_GIF_BYTES} bytes`, 413);
    if (!quickPageGifStoreAvailable()) return failure("Image store unavailable", 503);
    const gif = await readBody(request, MAX_QUICK_EMAIL_GIF_BYTES);
    if (!gif) return failure(`GIF is larger than ${MAX_QUICK_EMAIL_GIF_BYTES} bytes`, 413);
    if (!isGifBytes(gif)) return failure("Body is not a complete GIF (GIF87a/GIF89a ... 0x3B)", 422);
    if (!(await saveQuickPageGif(page.id, gif, AbortSignal.timeout(15_000)))) {
      return failure("Image store unavailable", 503);
    }
    return reply({ success: true, slug: page.slug, bytes: gif.length });
  } catch (error) {
    logFailure("store GIF", error);
    return failure("Internal error", 500);
  }
}

export async function DELETE(request: NextRequest, context: Context) {
  try {
    if (!hasKostnadsfriApiKey(request)) return failure("Unauthorized", 401);
    const page = await pageFor(context);
    if (!page) return failure("Page not found", 404);
    if (!quickPageGifStoreAvailable()) return failure("Image store unavailable", 503);
    const removed = await removeQuickPageGif(page.id, AbortSignal.timeout(10_000));
    return reply({ success: true, slug: page.slug, removed });
  } catch (error) {
    logFailure("remove GIF", error);
    return failure("Internal error", 500);
  }
}
