import { NextRequest, NextResponse } from "next/server";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { recordKostnadsfriFunnelEvents } from "@/lib/db/services/kostnadsfri-funnel-events";
import { isInviteSlug } from "@/lib/kostnadsfri/analytics-paths";
import { pageFunnelBatchSchema } from "@/lib/kostnadsfri/funnel-events";
import { quickEnabled, readQuickDemoForReentry } from "@/lib/kostnadsfri/quick-access";
import { quickMailTraceForToken } from "@/lib/kostnadsfri/quick-mail-link";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * POST /api/kostnadsfri/<slug>/steg — förslagssidans händelser till
 * trattloggen (2026-12-08). Tar bara emot från sidan som öppnats med mejlets
 * korta länk: `x-quick-view` måste vara den 27 tecken långa token som utfärdats
 * för ett mejl till just den här inbjudan. Mejl-id:t tas ur den tokenen, aldrig
 * ur något annat webbläsaren skickar. Den klassiska vägen (lång nyckel) får 403.
 *
 * Svarar 204 utan kropp, 503 när inbjudan inte kan läsas eller loggen inte kan
 * skrivas. Statistik: ett fel här får aldrig påverka sidan, och raderna styr
 * ingenting.
 */

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
const MAX_BODY_BYTES = 4_096;

function status(code: number) {
  return new NextResponse(null, { status: code, headers });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  if (!quickEnabled()) return status(403);
  const { slug } = await params;
  if (!isInviteSlug(slug) || request.headers.get("origin") !== request.nextUrl.origin) return status(403);
  return withRateLimit(request, "kostnadsfri:steg", async () => {
    const body = await readRequestTextWithLimit(request, MAX_BODY_BYTES);
    if (!body.ok) return status(413);
    let json: unknown;
    try {
      json = JSON.parse(body.text);
    } catch {
      return status(400);
    }
    const parsed = pageFunnelBatchSchema.safeParse(json);
    if (!parsed.success) return status(400);

    let page: Awaited<ReturnType<typeof getKostnadsfriPageBySlug>>;
    try {
      page = await getKostnadsfriPageBySlug(slug);
    } catch {
      console.error("[kostnadsfri/steg] Kunde inte läsa inbjudan");
      return status(503);
    }
    // Same reach as the page itself: past the proposal's time limit a page that
    // opened the builder still shows (återinträde), so its events still count.
    const draft = page ? readQuickDemoForReentry(page) : null;
    const trace = page && draft ? quickMailTraceForToken(request.headers.get("x-quick-view"), page, draft, "view") : null;
    if (!trace) return status(403);

    try {
      await recordKostnadsfriFunnelEvents(parsed.data.events.map(({ event, value }) => ({
        slug,
        messageId: trace.mailId,
        visitId: parsed.data.visitId,
        event,
        value,
      })));
    } catch {
      console.error("[kostnadsfri/steg] Kunde inte spara händelserna");
      return status(503);
    }
    return status(204);
  });
}
