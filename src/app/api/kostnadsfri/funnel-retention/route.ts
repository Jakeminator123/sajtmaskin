import { NextResponse } from "next/server";
import { isCronRefreshAuthorized } from "@/lib/cron-auth";
import { pruneKostnadsfriFunnelEvents } from "@/lib/db/services/kostnadsfri-funnel-events";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Felets namn och SQLSTATE (`code`, också i Drizzles `cause`) för loggen.
 * Meddelandet loggas inte: Drizzles text bär frågan och dess parametrar.
 */
function describePruneError(error: unknown): { name: string; code: string | null } {
  const name = error instanceof Error ? error.name : typeof error;
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return { name, code };
    current = (current as { cause?: unknown }).cause;
  }
  return { name, code: null };
}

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
    console.info("[KostnadsfriFunnel] Retention prune", {
      deleted: result.deleted,
      batches: result.batches,
      complete: result.complete,
    });
    return NextResponse.json({
      deleted: result.deleted,
      batches: result.batches,
      complete: result.complete,
      cutoff: result.cutoff.toISOString(),
    });
  } catch (error) {
    console.error("[KostnadsfriFunnel] Retention prune failed", describePruneError(error));
    return NextResponse.json({ error: "Prune unavailable" }, { status: 503 });
  }
}
