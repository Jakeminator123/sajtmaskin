import { NextRequest, NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/auth/admin";
import { resolveDomainPurchaseReadiness } from "@/lib/domains/purchase-readiness";

export const maxDuration = 20;

/**
 * GET /api/admin/domains/readiness[?probe=1]
 *
 * What is still missing before customers can search, buy and connect a .se
 * domain. `probe=1` also asks Loopia about one registered name, which is a
 * read and never an order.
 */
export async function GET(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  try {
    const readiness = await resolveDomainPurchaseReadiness({
      probe: req.nextUrl.searchParams.get("probe") === "1",
    });
    return NextResponse.json({ success: true, ...readiness });
  } catch {
    console.error("[API/admin/domains/readiness] GET failed");
    return NextResponse.json(
      { success: false, error: "Kunde inte läsa läget för domänköp." },
      { status: 500 },
    );
  }
}
