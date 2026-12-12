import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import { getCurrentUser } from "@/lib/auth/auth";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import { consumeQuickStart, QuickStartDenied, releaseQuickStart } from "@/lib/db/services/kostnadsfri-quick-start";
import { quickEnabled } from "@/lib/kostnadsfri/quick-access";
import { QUICK_START_ID_PATTERN } from "@/lib/kostnadsfri/quick-start";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * Builder side of the Alina start: releases the server-composed first prompt
 * once. The URL only ever carried the opaque id; nothing here trusts the page.
 * `action: "release"` hands a consumed start back when the builder's send did
 * not get going, so the customer can try again.
 */
const headers = { "Cache-Control": "private, no-store" };
const requestSchema = z.object({
  id: z.string().regex(QUICK_START_ID_PATTERN),
  projectId: z.string().min(1).max(64),
  chatId: z.string().min(1).max(64),
  action: z.enum(["check", "release"]).optional(),
}).strict();

function reply(data: object, status = 200) {
  return NextResponse.json(data, { status, headers });
}

export async function POST(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin || !quickEnabled()) {
    return reply({ error: "Starten är inte tillgänglig." }, 403);
  }
  return withRateLimit(request, "kostnadsfri:demo", async () => {
    const body = await readRequestTextWithLimit(request, 1_024);
    if (!body.ok) return reply({ error: "Ogiltig begäran." }, 400);
    let json: unknown;
    try { json = JSON.parse(body.text); } catch { return reply({ error: "Ogiltig begäran." }, 400); }
    const parsed = requestSchema.safeParse(json);
    if (!parsed.success) return reply({ error: "Ogiltig begäran." }, 400);
    const user = await getCurrentUser(request);
    if (!user) return reply({ error: "Logga in för att starta bygget." }, 401);
    // Read-only: the step row takes the existing guest session, never a new cookie.
    const sessionId = getSessionIdFromRequest(request) ?? undefined;
    const { action, ...start } = parsed.data;
    try {
      if (action === "release") {
        const { httpStatus, ...result } = await releaseQuickStart({ ...start, user });
        return reply(result, httpStatus);
      }
      const { httpStatus, ...result } = await consumeQuickStart({
        ...start,
        checkOnly: action === "check",
        user,
        sessionId,
        userAgent: request.headers.get("user-agent") ?? undefined,
      });
      return reply(result, httpStatus);
    } catch (error) {
      if (error instanceof QuickStartDenied) return reply({ error: error.message }, 403);
      console.error("[kostnadsfri/quick-start] Starten kunde inte lämnas ut", error instanceof Error ? error.name : "unknown");
      return reply({ error: "Bygget kunde inte startas just nu. Försök igen." }, 503);
    }
  });
}
