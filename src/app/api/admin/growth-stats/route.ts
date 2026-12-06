import { NextRequest, NextResponse } from "next/server";
import { requireAdminAccess } from "@/lib/auth/admin";
import { getAdminGrowthStats } from "@/lib/db/services/admin-growth-stats";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/growth-stats — konton och nedladdningar för `/admin` (H17).
 * Samma adminkontroll som övriga `/api/admin/*`; svaret innehåller bara antal.
 */
export async function GET(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  try {
    const stats = await getAdminGrowthStats();
    return NextResponse.json(
      { success: true, stats },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error(
      "[API/admin/growth-stats] GET failed:",
      error instanceof Error ? error.name : "unknown",
    );
    return NextResponse.json(
      { success: false, error: "Kunde inte hämta konton och nedladdningar." },
      { status: 500 },
    );
  }
}
