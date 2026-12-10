import { NextRequest, NextResponse } from "next/server";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import { getCurrentUser } from "@/lib/auth/auth";
import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { recordKostnadsfriFunnelEvents } from "@/lib/db/services/kostnadsfri-funnel-events";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { KOSTNADSFRI_CAMPAIGN_COOKIE, readSignedKostnadsfriCampaignReceipt } from "@/lib/kostnadsfri/campaign-receipt";
import { builderFunnelBatchSchema } from "@/lib/kostnadsfri/funnel-events";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * POST /api/kostnadsfri/steg — byggarens händelser till trattloggen
 * (2026-12-08) för en inbjudans osparade kampanjkonto. Samma bevis som
 * «Spara kontot» (`/api/kostnadsfri/claim`): inloggad som kampanjkontot och
 * det signerade kampanjkvittot för samma slug. Bara byggare som öppnats från
 * mejlets egen länk (`quickBuilder.origin = "mail"`) räknas; den klassiska
 * vägen spåras inte mer än förut. Mejl-id:t är aktiveringsmejlets, ur
 * inbjudans serverägda markör, aldrig ur något webbläsaren skickar.
 *
 * Svarar 204 utan kropp; 403 när beviset saknas; 503 när kontot eller inbjudan
 * inte kan läsas eller loggen inte kan skrivas.
 */

const headers = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
const MAX_BODY_BYTES = 4_096;

function status(code: number) {
  return new NextResponse(null, { status: code, headers });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) return status(403);
  return withRateLimit(request, "kostnadsfri:steg", async () => {
    const body = await readRequestTextWithLimit(request, MAX_BODY_BYTES);
    if (!body.ok) return status(413);
    let json: unknown;
    try {
      json = JSON.parse(body.text);
    } catch {
      return status(400);
    }
    const parsed = builderFunnelBatchSchema.safeParse(json);
    if (!parsed.success) return status(400);

    let user: Awaited<ReturnType<typeof getCurrentUser>>;
    try {
      user = await getCurrentUser(request);
    } catch {
      console.error("[kostnadsfri/steg] Kunde inte läsa kontot");
      return status(503);
    }
    if (!user || !isUnclaimedCampaignAccount(user)) return status(403);
    const receipt = readSignedKostnadsfriCampaignReceipt(request.cookies.get(KOSTNADSFRI_CAMPAIGN_COOKIE)?.value);
    if (!receipt || user.email !== kostnadsfriCampaignEmail(receipt.slug)) return status(403);
    let page: Awaited<ReturnType<typeof getKostnadsfriPageBySlug>>;
    try {
      page = await getKostnadsfriPageBySlug(receipt.slug);
    } catch {
      console.error("[kostnadsfri/steg] Kunde inte läsa inbjudan");
      return status(503);
    }
    const marker = page ? readQuickBuilderCampaignMarker(page.extra_data) : null;
    if (!page || marker?.origin !== "mail") return status(403);

    try {
      await recordKostnadsfriFunnelEvents(parsed.data.events.map(({ event, value }) => ({
        slug: page.slug,
        messageId: marker.activationMailId ?? null,
        visitId: parsed.data.visitId,
        event,
        value,
      })));
    } catch {
      console.error("[kostnadsfri/steg] Kunde inte spara byggarens händelser");
      return status(503);
    }
    return status(204);
  });
}
