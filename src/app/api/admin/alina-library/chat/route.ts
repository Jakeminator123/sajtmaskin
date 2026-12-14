import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  LIBRARY_LANES,
  LIBRARY_LIMITS,
  type LibraryChatEvent,
  type LibraryLane,
  type LibraryTurnEvent,
} from "@/lib/alina-library/contract";
import { isLibraryConfigured, libraryProblemText } from "@/lib/alina-library/library-client.server";
import { readExistingLibraryItemSource } from "@/lib/alina-library/library-facts.server";
import { isLibraryGatewayConfigured } from "@/lib/alina-library/library-gateway.server";
import { runLibraryTurn } from "@/lib/alina-library/library-loop.server";
import { LIBRARY_PROJECT_MAX_CHARS } from "@/lib/alina-library/library-prompt";
import { createPresentationToolProvider } from "@/lib/alina-library/providers/presentation.server";
import { createSajtmaskinToolProvider } from "@/lib/alina-library/providers/sajtmaskin.server";
import { createStudioToolProvider } from "@/lib/alina-library/providers/studio.server";
import { createSketchToolProvider } from "@/lib/alina-library/sketch/tools.server";
import type { LibraryToolProvider } from "@/lib/alina-library/tool-provider";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import { requireAdminAccess } from "@/lib/auth/admin";
import { OPENCLAW } from "@/lib/config";
import { alinaConversation, demoAlinaScope } from "@/lib/openclaw/alina-scope";
import { withRateLimit } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 300;

const BODY_MAX_BYTES = 256 * 1024;
/** Ends the turn with an `error` event before the platform cuts the stream at `maxDuration`. */
const TURN_DEADLINE_MS = 285_000;
const DEFAULT_LANE: LibraryLane = "fast";
const privateHeaders = { "Cache-Control": "private, no-store" };

const requestSchema = z.strictObject({
  question: z.string().trim().min(1).max(LIBRARY_LIMITS.maxQuestionChars),
  session: z.string().max(110).optional(),
  lane: z.enum(LIBRARY_LANES).optional(),
  project: z.string().max(LIBRARY_PROJECT_MAX_CHARS).optional(),
  /** Passed through untouched; the sketch provider validates it. */
  sketch: z.unknown().optional(),
  /** The build basis revision the lab read the sketch from; echoed on every `sketch` event. */
  baseRevision: z.number().int().min(1).nullable().optional(),
});

/**
 * Admin lab: one question to Alina with the component library as tools.
 * Streams NDJSON, one `LibraryChatEvent` per line: `session` first (the ticket
 * for the next question), then rounds, traces, proposals, a directive and the
 * answer, and always `done` or `error` last.
 */
export async function POST(request: NextRequest) {
  // Counted from the start of the request, so slow preparation cannot push the turn past `maxDuration`.
  const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
  const access = await requireAdminAccess(request);
  if (!access.ok) return access.response;
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return NextResponse.json({ error: "Skicka frågan som JSON." }, { status: 415 });
  }
  return withRateLimit(
    request,
    "openclaw:chat",
    async () => {
      if (!isLibraryGatewayConfigured() || !isLibraryConfigured()) {
        return NextResponse.json(
          { error: "Registerlabbet är inte inställt i den här miljön." },
          { status: 503, headers: privateHeaders },
        );
      }
      const body = await readRequestJsonWithLimit<unknown>(request, BODY_MAX_BYTES);
      if (!body.ok) {
        return NextResponse.json(
          { error: body.reason === "too_large" ? "Frågan är för stor." : "Frågan kunde inte läsas." },
          { status: body.reason === "too_large" ? 413 : 400 },
        );
      }
      const parsed = requestSchema.safeParse(body.value);
      if (!parsed.success) return NextResponse.json({ error: "Frågan kunde inte läsas." }, { status: 400 });

      const scope = demoAlinaScope(access.user.id, parsed.data.session, OPENCLAW.gatewayToken);
      if (!scope) {
        // 409 for a ticket that cannot be used, so the lab can tell it from a missing admin login (401, 403).
        return NextResponse.json(
          { error: "Starta ett nytt samtal." },
          { status: parsed.data.session ? 409 : 503, headers: privateHeaders },
        );
      }
      // A conversation of its own in the gateway, apart from the demo's under the same ticket.
      const runId = scope.ticket.split(".")[0];
      const sessionUser = alinaConversation(access.user.id, "demo", "alina-library", runId);

      const studio = createStudioToolProvider({ signal: request.signal });
      try {
        await studio.tools();
      } catch (error) {
        console.warn("[alina-library/chat] library tools unavailable:", error instanceof Error ? error.message : "unknown");
        return NextResponse.json({ error: libraryProblemText(error) }, { status: 503, headers: privateHeaders });
      }
      const sketch = createSketchToolProvider(parsed.data.sketch, {
        readSource: (ref, signal) => readExistingLibraryItemSource(ref, signal),
      });
      const providers: LibraryToolProvider[] = [
        studio,
        createSajtmaskinToolProvider(),
        createPresentationToolProvider({ sketchRevision: () => sketch?.current().revision ?? null }),
        ...(sketch ? [sketch] : []),
      ];

      const stop = new AbortController();
      const signal = AbortSignal.any([request.signal, stop.signal, deadline]);
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let ended = false;
          let closed = false;
          const baseRevision = parsed.data.baseRevision ?? null;
          const emit = (turnEvent: LibraryTurnEvent) => {
            if (closed || ended) return;
            if (turnEvent.type === "done" || turnEvent.type === "error") ended = true;
            // A sketch change says which revision it was made from, so a late one cannot overwrite a newer save.
            const event: LibraryChatEvent = turnEvent.type === "sketch" ? { ...turnEvent, baseRevision } : turnEvent;
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            } catch {
              closed = true;
            }
          };
          emit({ type: "session", session: scope.ticket });
          void runLibraryTurn({
            question: parsed.data.question,
            project: parsed.data.project ?? null,
            lane: parsed.data.lane ?? DEFAULT_LANE,
            sessionUser,
            isNewSession: parsed.data.session === undefined,
            providers,
            signal,
            emit,
            userName: access.user.name,
            userId: access.user.id,
            sketchTools: Boolean(sketch),
          })
            .catch((error: unknown) => {
              console.error("[alina-library/chat] turn failed:", error instanceof Error ? error.message : "unknown");
            })
            .finally(() => {
              if (!ended) emit({ type: "error", message: "Alina kunde inte svara just nu. Försök igen." });
              if (!closed) {
                closed = true;
                try {
                  controller.close();
                } catch {
                  // The reader already went away.
                }
              }
            });
        },
        cancel() {
          stop.abort();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          ...privateHeaders,
          "X-Accel-Buffering": "no",
        },
      });
    },
    { userId: access.user.id },
  );
}
