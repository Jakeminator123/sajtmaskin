import { NextRequest, NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/auth/admin";
import { getAdminPurchaseStats } from "@/lib/db/services/admin-purchases";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/purchases — creditköp för `/admin` (H26).
 * Samma adminkontroll som övriga `/api/admin/*`. Listan visar kontot så som
 * `/admin/anvandare` redan gör; loggen får bara felets namn.
 */
export async function GET(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  try {
    const stats = await getAdminPurchaseStats();
    return NextResponse.json(
      { success: true, stats },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error(
      "[API/admin/purchases] GET failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return NextResponse.json(
      { success: false, error: "Kunde inte hämta creditköpen." },
      { status: 500 },
    );
  }
}
