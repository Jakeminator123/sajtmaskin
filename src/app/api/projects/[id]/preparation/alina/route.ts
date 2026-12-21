/**
 * Alina in the customer's preparation before the first build (L5c PR N,
 * contract §4): one question, answered with the component library as tools.
 * The same NDJSON stream as the admin lab (`/api/admin/alina-library/chat`),
 * with these differences:
 *
 * - Access: the signed-in owner of THIS project only (401, then 404 for «not
 *   found» and «not yours» alike), and only inside the preparation's own
 *   audience (`ALINA_PREPARATION_AUDIENCE`, apart from the avatar's; outside
 *   it 404).
 * - Caps: the per-minute bucket `openclaw:chat` (answered in Swedish here),
 *   30 questions per project and day and 90 per account and day in the
 *   preparation (`admitPreparationAlinaTurn`, closed when the counter cannot
 *   be read: 503), then the account's daily cap for all of Alina
 *   (`admitOpenClawChatTurn`).
 * - Context: built HERE from the project's own name, its draft (prompt and
 *   requirements) and its confirmed facts; every question reminds her that
 *   only this project counts (pilot 2 F4). The body carries only the question
 *   and the conversation ticket; `project`, `lane`, `sketch` and
 *   `baseRevision` from the client are refused (strict schema).
 * - The sketch comes from the server's draft; a draft without one gives an
 *   empty sketch with the start page `/` in the customer's colour mode, so
 *   Alina can propose a first sketch (`preparationStartSketch`).
 *   Every `sketch` and `proposals` event carries the draft revision the
 *   question was asked from, so the panel can tell a late change from a fresh
 *   one, and a sketch change is always a proposal there: nothing is saved
 *   without the customer's click.
 * - Tools: a subset of the lab (`CUSTOMER_*` in `../_route/alina-turn.ts`), plus the
 *   project chat's public page reader and web search within a shared per-question cap.
 *   No build directive, no install plans, no project profile.
 * - Sources: a registry whose licence is marked but not verified is neither
 *   searched in Sajtmaskin's catalogue nor put on the sketch
 *   (`preparationSourceRefusal`, owner decision 2026-12-14).
 * - Lane `fast` only. One own-cost `llm_usage` row per round
 *   (`alina_preparation`, `meta.projectId`, `meta.preparationRevision`).
 *
 * Nothing here writes a chat, a message or Alina's history in the database
 * (`engine_chats`, `engine_messages`, `agent_messages`): the conversation
 * lives in the gateway under its own key, and what reaches the build is the
 * customer's requirements and choices, never the conversation.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { LIBRARY_LIMITS, type LibraryChatEvent, type LibraryLane, type LibraryTurnEvent } from "@/lib/alina-library/contract";
import { readExistingLibraryItemSource } from "@/lib/alina-library/library-facts.server";
import { runLibraryTurn } from "@/lib/alina-library/library-loop.server";
import { createPreparationWebProvider } from "@/lib/alina-library/providers/preparation-web.server";
import { createPresentationToolProvider } from "@/lib/alina-library/providers/presentation.server";
import { catalogueLicenceUnverified, createSajtmaskinToolProvider } from "@/lib/alina-library/providers/sajtmaskin.server";
import { createStudioToolProvider } from "@/lib/alina-library/providers/studio.server";
import { createSketchToolProvider } from "@/lib/alina-library/sketch/tools.server";
import { restrictToolProvider, type LibraryToolProvider } from "@/lib/alina-library/tool-provider";
import { readRequestJsonWithLimit } from "@/lib/api/read-limited-body";
import type { PreparationFacts } from "@/lib/builder/preparation/types";
import { OPENCLAW } from "@/lib/config";
import { readPreparationDraft, readPreparationFacts } from "@/lib/db/services/build-preparation";
import { alinaConversation, demoAlinaScope } from "@/lib/openclaw/alina-scope";
import {
  admitOpenClawChatTurn,
  admitPreparationAlinaTurn,
  PREPARATION_ALINA_MINUTE_COPY,
  PREPARATION_ALINA_UNAVAILABLE_COPY,
} from "@/lib/openclaw/chat-quota";
import { withRateLimit } from "@/lib/rate-limit";
import { preparationAlinaAdmits, preparationAlinaConfigured } from "../_route/alina-access";
import {
  CUSTOMER_PRESENTATION_TOOLS,
  CUSTOMER_SKETCH_TOOLS,
  CUSTOMER_STUDIO_TOOLS,
  preparationContext,
  preparationSourceRefusal,
  preparationStartSketch,
} from "../_route/alina-turn";
import { resolvePreparationOwner } from "../_route/owner";

export const runtime = "nodejs";
export const maxDuration = 300;

/** A question and a ticket: nothing larger is ever needed. */
const BODY_MAX_BYTES = 16 * 1024;
/** Ends the turn with an `error` event before the platform cuts the stream at `maxDuration`. */
const TURN_DEADLINE_MS = 285_000;
/** Contract §4: the customer's preparation runs on the fast lane only. */
const PREPARATION_LANE: LibraryLane = "fast";
const privateHeaders = { "Cache-Control": "private, no-store" };

const requestSchema = z.strictObject({
  question: z.string().trim().min(1).max(LIBRARY_LIMITS.maxQuestionChars),
  session: z.string().max(110).optional(),
});

function failure(status: number, error: string, code: string) {
  return NextResponse.json({ error, code }, { status, headers: privateHeaders });
}

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  // Counted from the start of the request, so slow preparation cannot push the turn past `maxDuration`.
  const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
  let resolved: Awaited<ReturnType<typeof resolvePreparationOwner>>;
  try {
    resolved = await resolvePreparationOwner(request, (await params).id);
  } catch (error) {
    console.error("[API/preparation/alina] owner unreadable:", error instanceof Error ? error.message : "unknown");
    return failure(503, PREPARATION_ALINA_UNAVAILABLE_COPY, "alina_unavailable");
  }
  if ("response" in resolved) return resolved.response;
  const { owner, user, projectName } = resolved;
  // Outside the audience the route does not exist for this account (no new flag).
  if (!preparationAlinaAdmits(user)) return failure(404, "Hittades inte.", "not_found");
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return failure(415, "Skicka frågan som JSON.", "unsupported_media_type");
  }

  const response = await withRateLimit(
    request,
    "openclaw:chat",
    async () => {
      if (!preparationAlinaConfigured()) return failure(503, PREPARATION_ALINA_UNAVAILABLE_COPY, "alina_unavailable");
      const body = await readRequestJsonWithLimit<unknown>(request, BODY_MAX_BYTES);
      if (!body.ok) {
        return body.reason === "too_large"
          ? failure(413, "Frågan är för stor.", "too_large")
          : failure(400, "Frågan kunde inte läsas.", "invalid_body");
      }
      const parsed = requestSchema.safeParse(body.value);
      if (!parsed.success) return failure(400, "Frågan kunde inte läsas.", "invalid_body");

      // The ticket is bound to the account AND the project: one project's ticket continues nothing in another.
      const scope = demoAlinaScope(`${user.id}:preparation:${owner.projectId}`, parsed.data.session, OPENCLAW.gatewayToken);
      if (!scope) {
        return parsed.data.session
          ? failure(409, "Starta ett nytt samtal.", "session_invalid")
          : failure(503, PREPARATION_ALINA_UNAVAILABLE_COPY, "alina_unavailable");
      }
      const runId = scope.ticket.split(".")[0];
      // Apart from the builder chat's conversation `(…, projectId, chatId)` (contract §4).
      const sessionUser = alinaConversation(user.id, "builder", "preparation", owner.projectId, runId);

      let draft: Awaited<ReturnType<typeof readPreparationDraft>>;
      try {
        draft = await readPreparationDraft(owner);
      } catch (error) {
        console.error("[API/preparation/alina] draft unreadable:", owner.projectId, error instanceof Error ? error.message : "unknown");
        return failure(503, PREPARATION_ALINA_UNAVAILABLE_COPY, "alina_unavailable");
      }
      let facts: PreparationFacts | null = null;
      try {
        facts = await readPreparationFacts(owner);
      } catch (error) {
        // The facts only inform Alina; without them she answers from the requirements.
        console.warn("[API/preparation/alina] facts unreadable:", owner.projectId, error instanceof Error ? error.message : "unknown");
      }
      const baseRevision = draft?.revision ?? null;

      const studio = createStudioToolProvider({ signal: request.signal });
      try {
        await studio.tools();
      } catch (error) {
        console.warn("[API/preparation/alina] library tools unavailable:", error instanceof Error ? error.message : "unknown");
        return failure(503, PREPARATION_ALINA_UNAVAILABLE_COPY, "alina_unavailable");
      }

      // The caps count only a question that is about to be answered: the project's day, the
      // account's day in the preparation (both closed when the counter cannot be read), then
      // the account's day for all of Alina.
      const preparationDay = await admitPreparationAlinaTurn(owner.projectId, user.id);
      if (!preparationDay.ok) return failure(preparationDay.status, preparationDay.message, preparationDay.code);
      const accountDay = await admitOpenClawChatTurn(request, user.id);
      if (!accountDay.ok) return failure(accountDay.status, accountDay.message, "account_day_cap");

      // Without a sketch in the draft Alina starts from an empty one (page `/`), so she can
      // propose a first sketch. Every change she makes is the customer's proposal on the
      // client; nothing is saved here.
      const sketch = createSketchToolProvider(draft?.basis.sketch ?? preparationStartSketch(draft?.basis ?? null), {
        readSource: (ref, signal) => readExistingLibraryItemSource(ref, signal),
        refuseSource: preparationSourceRefusal,
      });
      const providers: LibraryToolProvider[] = [
        restrictToolProvider(studio, (name) => CUSTOMER_STUDIO_TOOLS.has(name)),
        createSajtmaskinToolProvider({ excludeRegistry: catalogueLicenceUnverified }),
        restrictToolProvider(
          createPresentationToolProvider({ sketchRevision: () => sketch?.current().revision ?? null }),
          (name) => CUSTOMER_PRESENTATION_TOOLS.has(name),
        ),
        ...(sketch ? [restrictToolProvider(sketch, (name) => CUSTOMER_SKETCH_TOOLS.has(name))] : []),
        createPreparationWebProvider(request, user.id, parsed.data.question),
      ];

      const stop = new AbortController();
      const signal = AbortSignal.any([request.signal, stop.signal, deadline]);
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let ended = false;
          let closed = false;
          const emit = (turnEvent: LibraryTurnEvent) => {
            if (closed || ended) return;
            // The lookups (tool names and arguments) and a directive are not the customer's to see.
            if (turnEvent.type === "trace" || turnEvent.type === "directive") return;
            if (turnEvent.type === "done" || turnEvent.type === "error") ended = true;
            // A change says which revision it was made from, so a late one is never applied by itself.
            const event: LibraryChatEvent =
              turnEvent.type === "sketch" || turnEvent.type === "proposals" ? { ...turnEvent, baseRevision } : turnEvent;
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
            } catch {
              closed = true;
            }
          };
          emit({ type: "session", session: scope.ticket });
          void runLibraryTurn({
            question: parsed.data.question,
            project: preparationContext(draft?.basis ?? null, facts, projectName) || null,
            lane: PREPARATION_LANE,
            sessionUser,
            isNewSession: parsed.data.session === undefined,
            providers,
            signal,
            emit,
            userName: user.name,
            userId: user.id,
            sketchTools: Boolean(sketch),
            surface: { kind: "preparation", projectId: owner.projectId, preparationRevision: baseRevision },
          })
            .catch((error: unknown) => {
              console.error("[API/preparation/alina] turn failed:", error instanceof Error ? error.message : "unknown");
            })
            .finally(() => {
              if (!ended) emit({ type: "error", message: PREPARATION_ALINA_UNAVAILABLE_COPY });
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
    { userId: user.id, rateLimitErrorCode: MINUTE_CAP_CODE },
  );
  return response.status === 429 ? withMinuteCopy(response) : response;
}

const MINUTE_CAP_CODE = "preparation_minute_cap";

/** The per-minute limiter answers in English; in this surface the customer reads Swedish. */
async function withMinuteCopy(response: Response): Promise<Response> {
  const body = (await response.clone().json().catch(() => null)) as { code?: unknown } | null;
  if (body?.code !== MINUTE_CAP_CODE) return response;
  return NextResponse.json(
    { error: PREPARATION_ALINA_MINUTE_COPY, code: MINUTE_CAP_CODE },
    { status: 429, headers: { ...privateHeaders, "Retry-After": response.headers.get("Retry-After") ?? "60" } },
  );
}
