import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { readRequestTextWithLimit } from "@/lib/api/read-limited-body";
import { getCurrentUser } from "@/lib/auth/auth";
import { consumeQuickStart, QuickStartDenied, releaseQuickStart } from "@/lib/db/services/kostnadsfri-quick-start";
import { quickEnabled } from "@/lib/kostnadsfri/quick-access";
import { QUICK_START_BUSY_RETRY_AFTER_SECONDS, QUICK_START_ID_PATTERN } from "@/lib/kostnadsfri/quick-start";
import { withRateLimit } from "@/lib/rate-limit";

/**
 * Builder side of the Alina start: releases the server-composed first prompt,
 * again only while nothing of its build has reached the server
 * (`consumeQuickStart`). The URL only ever carried the opaque id; nothing here
 * trusts the page. `busy` (503 with `Retry-After`) decides nothing: the chat's
 * lock is held or unreadable, so the builder keeps the id and asks again.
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

/** `busy` (503): the chat's lock is held or unreadable, nothing is decided, and the builder asks again. */
function replyBusy(data: object) {
  return NextResponse.json(data, {
    status: 503,
    headers: { ...headers, "Retry-After": String(QUICK_START_BUSY_RETRY_AFTER_SECONDS) },
  });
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
    const { action, ...start } = parsed.data;
    try {
      if (action === "release") {
        const { httpStatus, ...result } = await releaseQuickStart({ ...start, user });
        return reply(result, httpStatus);
      }
      // No step row here: `byggstart` is written by the build route once the build reaches it.
      const { httpStatus, ...result } = await consumeQuickStart({ ...start, checkOnly: action === "check", user });
      return result.status === "busy" ? replyBusy(result) : reply(result, httpStatus);
    } catch (error) {
      if (error instanceof QuickStartDenied) return reply({ error: error.message }, 403);
      console.error("[kostnadsfri/quick-start] Starten kunde inte lämnas ut", error instanceof Error ? error.name : "unknown");
      return reply({ error: "Bygget kunde inte startas just nu. Försök igen." }, 503);
    }
  });
}
