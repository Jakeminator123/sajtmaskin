import { NextRequest, NextResponse } from "next/server";
import { markKostnadsfriPageUnsubscribed } from "@/lib/db/services/kostnadsfri";
import { verifyUnsubscribeToken } from "@/lib/kostnadsfri/unsubscribe";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * One-click List-Unsubscribe (RFC 8058). Gmail POSTs
 * `List-Unsubscribe=One-Click` with the token in the query string.
 * No cookies, no API key — the HMAC is the credential.
 *
 * Same register as a reply with subject «nej tack»: both set
 * `extra_data.unsubscribedAt` on the kostnadsfri page. send.py skips
 * addresses that already have that field.
 *
 * Gränsen räknas per sida när token är äkta, inte per IP: mejltjänsternas
 * one-click-anrop kommer från ett fåtal delade adresser, och en avregistrering
 * får aldrig tappas för att andra mottagare hos samma tjänst klickat samma
 * timme. Skrivningen är idempotent, så en äkta token kan inte missbrukas.
 * Anrop utan äkta token räknas per IP som förut.
 */
export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  const payload = verifyUnsubscribeToken(token);
  if (!payload) {
    return withRateLimit(request, "kostnadsfri:unsubscribe", async () =>
      NextResponse.json({ success: false, error: "Ogiltig avreg-länk." }, { status: 400 }),
    );
  }

  return withRateLimit(request, "kostnadsfri:unsubscribe", () => handleUnsubscribe(payload.slug), {
    verifiedResourceId: payload.slug,
  });
}

async function handleUnsubscribe(slug: string) {
  let page: Awaited<ReturnType<typeof markKostnadsfriPageUnsubscribed>>;
  try {
    page = await markKostnadsfriPageUnsubscribed(slug);
  } catch {
    return NextResponse.json({ success: false, error: "Kunde inte spara avregistreringen." }, { status: 500 });
  }

  if (!page) {
    // Sidans rad är den enda spärrlistan. Saknas raden finns ingenstans att
    // spara, och mottagaren kan inte göra något åt det: svaret förblir 200, men
    // händelsen ska synas i loggen så att adressen kan spärras för hand.
    console.error(`[API/kostnadsfri/unsubscribe] Avregistrering utan sida, inget sparat (slug ${slug})`);
  }

  return NextResponse.json({ success: true });
}
