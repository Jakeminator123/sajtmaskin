import { NextRequest, NextResponse } from "next/server";
import { markKostnadsfriPageUnsubscribed } from "@/lib/db/services/kostnadsfri";
import { suppressKostnadsfriEmail } from "@/lib/db/services/kostnadsfri-mail-suppressions";
import { verifyUnsubscribeToken, type UnsubscribePayload } from "@/lib/kostnadsfri/unsubscribe";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * One-click List-Unsubscribe (RFC 8058). Gmail POSTs
 * `List-Unsubscribe=One-Click` with the token in the query string.
 * No cookies, no API key — the HMAC is the credential.
 *
 * Två skrivningar: `extra_data.unsubscribedAt` på företagets sida (som förut)
 * och tokenens mejladress i spärrlistan `kostnadsfri_mail_suppressions`.
 * Listan gäller adressen oavsett slug, så avregistreringen sparas också när
 * sidans rad saknas, och samma adress under en ny slug får inga fler mejl.
 * Ett «nej tack» i inkorgen skrivs till samma lista genom
 * `POST /api/kostnadsfri/suppressions`.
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

  return withRateLimit(request, "kostnadsfri:unsubscribe", () => handleUnsubscribe(payload), {
    verifiedResourceId: payload.slug,
  });
}

const NOT_SAVED = { success: false, error: "Kunde inte spara avregistreringen." };

async function handleUnsubscribe({ email, slug }: UnsubscribePayload) {
  // De två skrivningarna är oberoende: ett fel i den ena får aldrig hindra den
  // andra. Bara slug och felets typ i loggen, aldrig adressen eller felets text.
  const failed = (what: string, error: unknown) => {
    const kind = error instanceof Error ? error.name : typeof error;
    console.error(`[API/kostnadsfri/unsubscribe] ${what} (slug ${slug}, ${kind})`);
  };

  let page: Awaited<ReturnType<typeof markKostnadsfriPageUnsubscribed>> = null;
  try {
    page = await markKostnadsfriPageUnsubscribed(slug);
  } catch (error) {
    failed("Sidans avregistrering kunde inte sparas", error);
  }

  let listed = false;
  try {
    listed = (await suppressKostnadsfriEmail({ email, source: "one-click" })) !== null;
  } catch (error) {
    // Också läget innan tabellen finns (migreringen inte körd).
    failed("Adressen kom inte in i spärrlistan", error);
  }

  // Varken sida eller lista: inget är sparat, och det ska mottagarens
  // mejltjänst få veta i stället för ett 200 som lovar något som inte hände.
  if (!page && !listed) return NextResponse.json(NOT_SAVED, { status: 500 });

  return NextResponse.json({ success: true });
}
