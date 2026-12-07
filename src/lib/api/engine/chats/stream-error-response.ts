/**
 * Shared error-path for engine chat stream POST routes.
 *
 * Both `create-chat-stream-post.ts` (init) and `chat-message-stream-post.ts`
 * (follow-up) catch any error thrown by the pre-stream plumbing (schema
 * validation, orchestration, credits, etc.) and respond with the same
 * structured payload:
 *
 *  1. log to `errorLog("engine", ...)` with requestId
 *  2. record prompt-to-done telemetry as `"aborted"` (if `req.signal.aborted`)
 *     or `"failed"`
 *  3. devLog one line of type `comm.error.<variant>`
 *  4. return `NextResponse.json({ error, code, retryAfter }, { status })`
 *     passed through `normalizeProviderError`
 *
 * Extracted 2026-04-21. Behavior-preserving.
 */

import { NextResponse } from "next/server";
import { recordPromptToDone } from "@/lib/observability/metrics";
import { normalizeProviderError } from "@/lib/providers/errors/normalize-provider-error";
import { devLogAppend } from "@/lib/logging/dev-log";
import { errorLog } from "@/lib/utils/debug";
import { generationAbortSignal } from "@/lib/gen/stream/generation-work";

export type StreamErrorKind = "init" | "followup";

export interface BuildStreamErrorResponseParams {
  err: unknown;
  req: Request;
  requestId: string;
  promptStartedAt: number;
  kind: StreamErrorKind;
  /**
   * Log prefix shown in `errorLog("engine", ...)`. Example:
   *   - init:     "Create chat error"
   *   - followup: "Send message error"
   */
  logLabel: string;
  /**
   * `devLog.type` string. Example:
   *   - init:     "comm.error.create"
   *   - followup: "comm.error.send"
   */
  devLogType: string;
  /** Extra fields merged into the devLog row (e.g. `{ chatId: null }`). */
  devLogExtras?: Record<string, unknown>;
  /** If set, the returned Response is passed through this wrapper (session cookie, etc.). */
  attachSessionCookie?: (response: Response) => Response;
}

export function buildStreamErrorResponse(
  params: BuildStreamErrorParams,
): Response {
  const {
    err,
    req,
    requestId,
    promptStartedAt,
    kind,
    logLabel,
    devLogType,
    devLogExtras,
    attachSessionCookie,
  } = params;

  errorLog("engine", `${logLabel} (requestId=${requestId})`, err);
  try {
    recordPromptToDone(
      Date.now() - promptStartedAt,
      // The build's own signal: a build that ran on after its customer left and
      // then failed is a failure, not an abort (H24).
      generationAbortSignal(req)?.aborted ? "aborted" : "failed",
      kind,
    );
  } catch {
    // Telemetry is fail-safe.
  }
  const normalized = normalizeProviderError(err);
  devLogAppend("latest", {
    type: devLogType,
    ...(devLogExtras ?? {}),
    message: normalized.message,
    code: normalized.code,
  });
  const response = NextResponse.json(
    {
      error: normalized.message,
      code: normalized.code,
      retryAfter: normalized.retryAfter ?? null,
    },
    { status: normalized.status },
  );
  return attachSessionCookie ? attachSessionCookie(response) : response;
}

// Re-export under a stable alias so future refactors can rename the params
// type without breaking callers.
export type BuildStreamErrorParams = BuildStreamErrorResponseParams;

// ──────────────────────────────────────────────────────────────────────
// Success-path wrap for engine chat stream responses.
// ──────────────────────────────────────────────────────────────────────
//
// Both init and follow-up POST routes return the same shape on success:
// SSE headers + wrapStreamForPromptToDoneMetric(engineStream) + attach
// session cookie. Centralising it here keeps the two handlers focused on
// their business logic.

import { createSSEHeaders } from "@/lib/streaming";
import { wrapStreamForPromptToDoneMetric } from "@/lib/observability/prompt-to-done-stream";

export interface BuildEngineStreamResponseParams {
  engineStream: ReadableStream<Uint8Array>;
  req: Request;
  promptStartedAt: number;
  kind: StreamErrorKind;
  attachSessionCookie: (response: Response) => Response;
  /** Additional headers to set on the SSE response (optional). */
  extraHeaders?: HeadersInit;
  /**
   * P0 stream-abort recovery (2026-04-26). Threaded through to
   * `wrapStreamForPromptToDoneMetric` so the wrapper can emit a
   * `site.aborted` devLog row when the stream closes without seeing
   * a terminal `done` SSE frame (transport abort, server-restart,
   * source pipe error). Init streams may not have a chatId yet at
   * call time — callers may pass null/undefined and the wrapper will
   * skip the devLog row but still record the prompt-to-done metric.
   */
  chatId?: string | null;
  versionId?: string | null;
}

export function buildEngineStreamResponse(
  params: BuildEngineStreamResponseParams,
): Response {
  const headers = new Headers(createSSEHeaders());
  if (params.extraHeaders) {
    const extras = new Headers(params.extraHeaders);
    extras.forEach((value, key) => headers.set(key, value));
  }
  return params.attachSessionCookie(
    new Response(
      wrapStreamForPromptToDoneMetric(params.engineStream, {
        kind: params.kind,
        promptStartedAt: params.promptStartedAt,
        signal: generationAbortSignal(params.req),
        chatId: params.chatId ?? null,
        versionId: params.versionId ?? null,
      }),
      { headers },
    ),
  );
}
