import { resolveQuickImageToken } from "@/lib/db/services/kostnadsfri-quick-mail-link";
import { readQuickEmailImage } from "@/lib/kostnadsfri/quick-email-image-store";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, noarchive",
  });
  try {
    if (!/^[A-Za-z0-9_-]{27}$/.test(token) || !(await resolveQuickImageToken(token))) {
      return new Response(null, { status: 404, headers });
    }
    const image = await readQuickEmailImage(token, request.headers.get("if-none-match") ?? undefined);
    if (!image) return new Response(null, { status: 404, headers });
    headers.set("Cache-Control", "private, no-cache");
    headers.set("ETag", image.blob.etag);
    if (image.statusCode === 304) return new Response(null, { status: 304, headers });
    headers.set("Content-Type", "image/jpeg");
    headers.set("Content-Length", String(image.blob.size));
    return new Response(image.stream, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
