import { NextRequest, NextResponse } from "next/server";
import { getServiceTierOverview } from "@/lib/ai-models/service-tier-overview";
import { requireAdminAccess } from "@/lib/auth/admin";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/ai-service-tiers — the OpenAI tier per manifest workload
 * (standard or Fast) and its price against standard. Read-only: the value is
 * edited in the manifest (backoffice) or overridden with `OPENAI_SERVICE_TIER`.
 */
export async function GET(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  return NextResponse.json(
    { success: true, overview: getServiceTierOverview() },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
