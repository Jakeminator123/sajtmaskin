/**
 * One non-streaming chat completion for the library turn, with client-supplied
 * function tools. Deliberately small and separate from the builder chat's
 * gateway client: no Fast route, no fallback, no streaming.
 *
 * The conversation lives in the gateway under `user`: send it on every
 * request, and send only the new messages (the gateway keeps the transcript).
 */
import { OPENCLAW } from "@/lib/config";
import { extractGatewayAssistantText } from "@/lib/openclaw/gateway-response";
import type { LibraryLane } from "./contract";
import type { LibraryFunctionTool } from "./tool-provider";

export const LIBRARY_GATEWAY_TIMEOUT_MS = 90_000;

/** The gateway agent per lane (same agents as the builder chat). */
export const LIBRARY_LANE_MODELS: Readonly<Record<LibraryLane, string>> = {
  fast: "openclaw:sajtagenten-fast",
  balanced: "openclaw:sajtagenten-balanced",
  strong: "openclaw:sajtagenten",
};

export type LibraryGatewayMessage =
  | { role: "system" | "user"; content: string }
  | { role: "tool"; tool_call_id: string; content: string };

export interface LibraryToolCall {
  id: string;
  name: string;
  /** The raw JSON string the model wrote. */
  arguments: string;
}

export type LibraryGatewayErrorKind = "not_configured" | "aborted" | "timeout" | "network" | "auth" | "rate_limit" | "rejected" | "upstream" | "invalid";

export type LibraryGatewayResult =
  | {
      ok: true;
      status: number;
      text: string;
      toolCalls: LibraryToolCall[];
      finishReason: string | null;
      usage: Record<string, unknown> | null;
      ms: number;
    }
  | {
      ok: false;
      status: number | null;
      error: LibraryGatewayErrorKind;
      /** Swedish, safe to show. Never names the infrastructure. */
      message: string;
      ms: number;
    };

export interface LibraryGatewayRequest {
  lane: LibraryLane;
  /** The conversation key (`alina-<hash>`). */
  sessionUser: string;
  messages: LibraryGatewayMessage[];
  tools: LibraryFunctionTool[];
  toolChoice: "auto" | "none";
  signal: AbortSignal;
}

const MESSAGES: Record<LibraryGatewayErrorKind, string> = {
  not_configured: "Alina är inte inställd i den här miljön.",
  aborted: "Frågan avbröts.",
  timeout: "Alina tog för lång tid på sig. Försök igen.",
  network: "Alina gick inte att nå just nu. Försök igen om en stund.",
  auth: "Alina är inte rätt inställd just nu. Det behöver ses över.",
  rate_limit: "Alina har många samtal just nu. Försök igen om en stund.",
  rejected: "Alina kunde inte läsa frågan. Försök formulera den kortare.",
  upstream: "Alina kunde inte svara just nu. Försök igen.",
  invalid: "Alinas svar gick inte att läsa. Försök igen.",
};

export function isLibraryGatewayConfigured(): boolean {
  return Boolean(OPENCLAW.gatewayUrl && OPENCLAW.gatewayToken);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function failure(error: LibraryGatewayErrorKind, status: number | null, started: number): LibraryGatewayResult {
  return { ok: false, status, error, message: MESSAGES[error], ms: Date.now() - started };
}

function statusKind(status: number): LibraryGatewayErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 400 || status === 413 || status === 422) return "rejected";
  return "upstream";
}

/** Tool calls from a non-streaming chat completion (`choices[0].message.tool_calls`). */
export function readToolCalls(payload: unknown): LibraryToolCall[] {
  const choice = isRecord(payload) && Array.isArray(payload.choices) ? payload.choices[0] : null;
  const message = isRecord(choice) && isRecord(choice.message) ? choice.message : null;
  const calls = message && Array.isArray(message.tool_calls) ? message.tool_calls : [];
  return calls.flatMap((call, index) => {
    if (!isRecord(call) || !isRecord(call.function) || typeof call.function.name !== "string") return [];
    const args = call.function.arguments;
    return [{
      id: typeof call.id === "string" && call.id ? call.id : `call_${index}`,
      name: call.function.name,
      arguments: typeof args === "string" ? args : args === undefined ? "" : JSON.stringify(args),
    }];
  });
}

export async function postLibraryGatewayTurn(request: LibraryGatewayRequest): Promise<LibraryGatewayResult> {
  const started = Date.now();
  if (!isLibraryGatewayConfigured()) return failure("not_configured", null, started);
  if (request.signal.aborted) return failure("aborted", null, started);
  const timeout = AbortSignal.timeout(LIBRARY_GATEWAY_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${OPENCLAW.gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${OPENCLAW.gatewayToken}` },
      body: JSON.stringify({
        model: LIBRARY_LANE_MODELS[request.lane],
        stream: false,
        user: request.sessionUser,
        messages: request.messages,
        ...(request.tools.length && { tools: request.tools, tool_choice: request.toolChoice }),
      }),
      signal: AbortSignal.any([request.signal, timeout]),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    if (request.signal.aborted) return failure("aborted", null, started);
    return failure(timeout.aborted ? "timeout" : "network", null, started);
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.warn(
      `[alina-library/gateway] lane=${request.lane} status=${response.status}`,
      detail.replace(/\s+/g, " ").slice(0, 300),
    );
    return failure(statusKind(response.status), response.status, started);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (request.signal.aborted) return failure("aborted", response.status, started);
    if (timeout.aborted) return failure("timeout", response.status, started);
    return failure("invalid", response.status, started);
  }
  const choice = isRecord(payload) && Array.isArray(payload.choices) && isRecord(payload.choices[0]) ? payload.choices[0] : null;
  if (!choice) return failure("invalid", response.status, started);
  return {
    ok: true,
    status: response.status,
    text: extractGatewayAssistantText(payload).text,
    toolCalls: readToolCalls(payload),
    finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : null,
    usage: isRecord(payload) && isRecord(payload.usage) ? payload.usage : null,
    ms: Date.now() - started,
  };
}
