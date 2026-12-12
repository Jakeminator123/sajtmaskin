/**
 * Client side of `POST /api/admin/alina-library/chat`: sends one question and
 * yields the NDJSON events as they arrive. Pure (no React), so the lab can swap
 * it for a canned transport and the tests can feed it arbitrary chunks.
 */

import type { LibraryChatEvent, LibraryChatRequest } from "@/lib/alina-library/contract";

export const LIBRARY_CHAT_ENDPOINT = "/api/admin/alina-library/chat";

/** Sends one question and yields Alina's events until `done` or `error`. */
export type LibraryTransport = (
  request: LibraryChatRequest,
  signal: AbortSignal,
) => AsyncIterable<LibraryChatEvent>;

export class LibraryStreamError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "LibraryStreamError";
    this.status = status;
  }
}

const EVENT_TYPES: ReadonlySet<string> = new Set<LibraryChatEvent["type"]>([
  "session",
  "round",
  "trace",
  "proposals",
  "directive",
  "sketch",
  "answer",
  "done",
  "error",
]);

/**
 * One NDJSON line → event. Blank lines, broken JSON and unknown event types
 * give null: the stream goes on, and a stream that never reaches `done` is
 * reported by the caller as cut short.
 */
export function parseLibraryEventLine(line: string): LibraryChatEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string" || !EVENT_TYPES.has(type)) return null;
  return value as LibraryChatEvent;
}

/** Reads a byte stream of NDJSON events. Robust to lines split across chunks. */
export async function* readLibraryEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<LibraryChatEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const event = parseLibraryEventLine(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (event) yield event;
        newline = buffer.indexOf("\n");
      }
    }
    finished = true;
    buffer += decoder.decode();
    const last = parseLibraryEventLine(buffer);
    if (last) yield last;
  } finally {
    // The consumer stopped early (break, abort): let the server know.
    if (!finished) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

const ADMIN_MESSAGE = "Du behöver vara inloggad som admin.";

/**
 * The error text of a failed request: `{ error }` JSON, short plain text, or a
 * fallback. 401 and 403 always ask for an admin login: their bodies are the
 * auth layer's own words («Forbidden», an origin code), not text for the lab.
 * A conversation ticket that cannot be used comes as 409 with its own text.
 */
export async function readErrorMessage(response: Response): Promise<string> {
  if (response.status === 401 || response.status === 403) return ADMIN_MESSAGE;
  let text = "";
  try {
    text = await response.text();
  } catch {
    text = "";
  }
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      const message = typeof parsed.error === "string" ? parsed.error : parsed.message;
      if (typeof message === "string" && message.trim()) return message.trim();
    } catch {
      const plain = text.trim();
      if (plain && plain.length <= 300 && !plain.startsWith("<")) return plain;
    }
  }
  return `Servern svarade med fel (${response.status}).`;
}

export interface StreamLibraryChatOptions {
  fetchImpl?: typeof fetch;
  endpoint?: string;
}

/** POSTs the question and yields the events of the answer. Throws `LibraryStreamError` on a non-2xx answer. */
export async function* streamLibraryChat(
  request: LibraryChatRequest,
  signal: AbortSignal,
  options: StreamLibraryChatOptions = {},
): AsyncGenerator<LibraryChatEvent, void, undefined> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl(options.endpoint ?? LIBRARY_CHAT_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify(request),
    cache: "no-store",
    signal,
  });
  if (!response.ok) {
    throw new LibraryStreamError(await readErrorMessage(response), response.status);
  }
  if (!response.body) {
    throw new LibraryStreamError("Servern skickade inget svar.", response.status);
  }
  yield* readLibraryEvents(response.body);
}

/** The real transport, used when the lab gets none injected. */
export const fetchLibraryChat: LibraryTransport = (request, signal) => streamLibraryChat(request, signal);

export function describeStreamError(error: unknown): string {
  if (error instanceof LibraryStreamError) return error.message;
  if (error instanceof TypeError) return "Kunde inte nå servern. Kontrollera nätet och försök igen.";
  if (error instanceof Error && error.message) return error.message;
  return "Något gick fel när Alina svarade.";
}
