import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/auth";
import { campaignAccountBlockedBody, isCampaignAccountProvider } from "./campaign-account";

/**
 * Servergrinden för nedladdning och export (ägarbeslut 2026-12-08: «Ladda hem
 * eller publicera – så ska man få regga sig som kund»). Ett kampanjkonto får
 * bygga men inte ta med sig koden förrän kunden registrerat sig; byggarens
 * modal är bara vägen dit, och den här kontrollen gör att ett direkt API-anrop
 * inte går runt den. Vanliga konton, admin och gäster utan inloggning påverkas
 * inte.
 *
 * `user` skickas när routen redan har slagit upp kontot.
 */
export async function refuseCampaignAccountDownload(
  request: Request,
  user?: { provider?: string | null } | null,
): Promise<NextResponse | null> {
  const current = user === undefined ? await getCurrentUser(request) : user;
  if (!current || !isCampaignAccountProvider(current.provider)) return null;
  return NextResponse.json(campaignAccountBlockedBody("download"), { status: 403 });
}
