import { resolveQuickReadToken } from "@/lib/db/services/kostnadsfri-quick-mail-link";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let invite;
  try {
    invite = await resolveQuickReadToken(token);
  } catch {
    return new Response(null, { status: 503, headers });
  }
  if (!invite) return new Response(null, { status: 404, headers });
  // Relative redirects stay on this host. The browser preserves the original
  // fragment; the server never receives or returns the edit capability here.
  return new Response(null, { status: 307, headers: {
    ...headers, Location: `/kostnadsfri/${encodeURIComponent(invite.page.slug)}?visa=${token}`,
  } });
}
