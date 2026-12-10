import { NextResponse } from "next/server";
import { isCronRefreshAuthorized } from "@/lib/cron-auth";
import { pruneKostnadsfriFunnelEvents } from "@/lib/db/services/kostnadsfri-funnel-events";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Dagligt jobb (`crons` i `vercel.json`): raderar trattloggens rader äldre än
 * 730 dagar (två år) i små batchar (issue #2051). Samma skydd som de andra
 * schemalagda jobben: utan `CRON_SECRET` eller med fel hemlighet svarar det 401.
 */
export async function GET(request: Request) {
  if (!process.env.CRON_SECRET?.trim() || !isCronRefreshAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const result = await pruneKostnadsfriFunnelEvents();
    return NextResponse.json({
      deleted: result.deleted,
      batches: result.batches,
      complete: result.complete,
      cutoff: result.cutoff.toISOString(),
    });
  } catch {
    console.error("[KostnadsfriFunnel] Retention prune failed");
    return NextResponse.json({ error: "Prune unavailable" }, { status: 503 });
  }
}
