/**
 * JSON-RPC client for the library bridge ("registerbiblioteket").
 *
 * The bridge sits in front of the Shadcn Registry Studio MCP server and takes
 * one stateless JSON-RPC 2.0 message per POST (`tools/list`, `tools/call`,
 * `initialize`). The address is `ALINA_LIBRARY_MCP_URL` (the full URL ending in
 * `/mcp`), the key `ALINA_LIBRARY_TOKEN`. Every tool is a read, so a network
 * error or a 5xx gets one retry. Errors carry a kind and a short English
 * message for the server log; neither the address nor the key ever goes into
 * one. Swedish text for people comes from `libraryProblemText`.
 */
import { getServerEnv } from "@/lib/env";

export const LIBRARY_CALL_TIMEOUT_MS = 20_000;
const TOOLS_CACHE_MS = 10 * 60_000;
const MAX_TOOL_LIST_PAGES = 5;
const MCP_PROTOCOL_VERSION = "2025-06-18";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type LibraryFailureKind =
  | "not_configured"
  | "aborted"
  | "timeout"
  | "network"
  | "http"
  | "protocol"
  | "rpc";

export class LibraryClientError extends Error {
  readonly kind: LibraryFailureKind;
  readonly status: number | null;

  constructor(kind: LibraryFailureKind, message: string, status: number | null = null) {
    super(message);
    this.name = "LibraryClientError";
    this.kind = kind;
    this.status = status;
  }
}

/** One tool as the bridge lists it. */
export interface LibraryMcpTool {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LibraryCallResult {
  /** False when the tool itself reported an error (`isError`) or rejected the arguments. */
  ok: boolean;
  /** `structuredContent`, else the text parsed as JSON, else the raw text. */
  value: unknown;
  /** The tool's text content, joined. */
  text: string;
  /** Size of the bridge's answer in bytes. */
  bytes: number;
  /**
   * True when the failure is the protocol's, not the tool's own answer: a
   * JSON-RPC error, or an `isError` text shaped like one (unknown tool or
   * method, invalid arguments, an MCP error code). It is never the library's
   * lasting no about an item, whatever its text says (Q1 on #2270).
   */
  protocolError?: boolean;
}

export interface LibraryServerInfo {
  name: string | null;
  version: string | null;
}

interface LibraryEndpoint {
  url: string;
  token: string;
}

/**
 * The bridge address, or null when it is missing or unsafe. Plain http is
 * accepted only on the loopback interface (the local dev bridge on
 * `http://127.0.0.1:4319/mcp`), so the key never crosses a network unencrypted.
 */
function readEndpoint(): LibraryEndpoint | null {
  const env = getServerEnv();
  const raw = env.ALINA_LIBRARY_MCP_URL?.trim();
  const token = env.ALINA_LIBRARY_TOKEN?.trim();
  if (!raw || !token) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname));
  return secure ? { url: url.href, token } : null;
}

export function isLibraryConfigured(): boolean {
  return readEndpoint() !== null;
}

/** Swedish sentence for an admin or a customer. Never names the infrastructure. */
export function libraryProblemText(error: unknown): string {
  const kind = error instanceof LibraryClientError ? error.kind : "network";
  switch (kind) {
    case "not_configured":
      return "Registerbiblioteket är inte inställt i den här miljön.";
    case "aborted":
      return "Frågan till registerbiblioteket avbröts.";
    case "timeout":
      return "Registerbiblioteket svarade inte i tid. Försök igen om en stund.";
    case "http":
      return error instanceof LibraryClientError && (error.status === 401 || error.status === 403)
        ? "Registerbiblioteket nekade åtkomst. Nyckeln behöver kontrolleras."
        : "Registerbiblioteket svarade med ett fel. Försök igen om en stund.";
    case "protocol":
    case "rpc":
      return "Registerbiblioteket gav ett svar som inte gick att läsa.";
    default:
      return "Registerbiblioteket gick inte att nå just nu.";
  }
}

let nextRequestId = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** The JSON-RPC message with our id, from a JSON body or an SSE stream. */
function readRpcMessage(body: string, contentType: string, id: number): Record<string, unknown> {
  const candidates: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const line of body.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      try {
        candidates.push(JSON.parse(trimmed.slice(5).trim()));
      } catch {
        // A keep-alive or a non-JSON line.
      }
    }
  } else {
    try {
      candidates.push(JSON.parse(body));
    } catch {
      throw new LibraryClientError("protocol", "Library answer is not JSON");
    }
  }
  const messages = candidates.flatMap((candidate) => (Array.isArray(candidate) ? candidate : [candidate]));
  const match = messages.find((message) => isRecord(message) && message.id === id);
  if (!isRecord(match)) throw new LibraryClientError("protocol", "Library answer has no matching JSON-RPC message");
  return match;
}

async function rpcOnce(
  endpoint: LibraryEndpoint,
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<{ result: unknown; bytes: number }> {
  signal?.throwIfAborted();
  const id = nextRequestId++;
  const timeout = AbortSignal.timeout(LIBRARY_CALL_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const fail = (error: unknown): never => {
    if (signal?.aborted) throw new LibraryClientError("aborted", "Library call aborted");
    if (timeout.aborted) throw new LibraryClientError("timeout", `Library call timed out after ${LIBRARY_CALL_TIMEOUT_MS} ms`);
    if (error instanceof LibraryClientError) throw error;
    throw new LibraryClientError("network", "Library request failed");
  };

  let response: Response;
  try {
    response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${endpoint.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: combined,
      cache: "no-store",
      // The token is for this address only.
      redirect: "error",
    });
  } catch (error) {
    return fail(error);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new LibraryClientError("http", `Library answered HTTP ${response.status}`, response.status);
  }
  let body: string;
  try {
    body = await response.text();
  } catch (error) {
    return fail(error);
  }
  const message = readRpcMessage(body, response.headers.get("content-type") ?? "", id);
  if (isRecord(message.error)) {
    const code = typeof message.error.code === "number" ? message.error.code : null;
    const text = typeof message.error.message === "string" ? message.error.message.slice(0, 300) : "";
    throw new LibraryClientError("rpc", `JSON-RPC error ${code ?? "?"}: ${text}`);
  }
  if (!("result" in message)) throw new LibraryClientError("protocol", "JSON-RPC answer has no result");
  return { result: message.result, bytes: new TextEncoder().encode(body).byteLength };
}

function retryable(error: unknown): boolean {
  return (
    error instanceof LibraryClientError &&
    (error.kind === "network" || (error.kind === "http" && (error.status ?? 0) >= 500))
  );
}

/** Every method the app calls is a read, so one retry is safe. */
async function rpc(
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal | undefined,
): Promise<{ result: unknown; bytes: number }> {
  const endpoint = readEndpoint();
  if (!endpoint) throw new LibraryClientError("not_configured", "Library is not configured");
  try {
    return await rpcOnce(endpoint, method, params, signal);
  } catch (error) {
    if (!retryable(error) || signal?.aborted) throw error;
    return rpcOnce(endpoint, method, params, signal);
  }
}

function toTool(value: unknown): LibraryMcpTool | null {
  if (!isRecord(value) || typeof value.name !== "string" || !value.name) return null;
  const annotations = isRecord(value.annotations) ? value.annotations : {};
  const title =
    typeof value.title === "string" ? value.title : typeof annotations.title === "string" ? annotations.title : null;
  return {
    name: value.name,
    title,
    description: typeof value.description === "string" ? value.description : "",
    inputSchema: isRecord(value.inputSchema) ? value.inputSchema : { type: "object", properties: {} },
  };
}

let toolCache: { at: number; tools: LibraryMcpTool[] } | null = null;
let toolLoad: Promise<LibraryMcpTool[]> | null = null;

async function loadTools(signal: AbortSignal | undefined): Promise<LibraryMcpTool[]> {
  const tools: LibraryMcpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_LIST_PAGES; page += 1) {
    const { result } = await rpc("tools/list", cursor ? { cursor } : {}, signal);
    if (!isRecord(result) || !Array.isArray(result.tools)) {
      throw new LibraryClientError("protocol", "tools/list answer has no tools");
    }
    tools.push(...result.tools.flatMap((tool) => toTool(tool) ?? []));
    cursor = typeof result.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}

/** The bridge's tools, cached for ten minutes per process. */
export async function listLibraryTools(signal?: AbortSignal): Promise<LibraryMcpTool[]> {
  if (toolCache && Date.now() - toolCache.at < TOOLS_CACHE_MS) return toolCache.tools;
  // A shared load must not die with the first caller's signal.
  toolLoad ??= loadTools(undefined)
    .then((tools) => {
      toolCache = { at: Date.now(), tools };
      return tools;
    })
    .finally(() => {
      toolLoad = null;
    });
  if (!signal) return toolLoad;
  signal.throwIfAborted();
  return Promise.race([
    toolLoad,
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(new LibraryClientError("aborted", "Library call aborted")), {
        once: true,
      }),
    ),
  ]);
}

function joinedText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("\n");
}

/**
 * An `isError` text that an MCP server writes for a protocol failure rather
 * than the tool's answer. Some servers turn a thrown protocol error into a tool
 * error («MCP error -32602: Tool get_registry_item not found», «Unknown tool: x»,
 * «Input validation error: …»), so the text is all there is to go on.
 */
const PROTOCOL_ERROR_TEXT =
  /\bMCP error -32\d{3}\b|\bJSON-RPC error\b|\bunknown (?:tool|method)\b|\btool\s+["'`]?[\w.-]+["'`]?\s+(?:not found|does not exist|is not registered)\b|\bmethod not found\b|\binvalid (?:params|arguments|request)\b|\binput validation error\b|\bparse error\b/iu;

/** True when an error text has the shape of a protocol failure (`PROTOCOL_ERROR_TEXT`), also inside a tool's answer. */
export function isProtocolErrorText(text: string): boolean {
  return PROTOCOL_ERROR_TEXT.test(text);
}

/**
 * Call one library tool. A tool-level failure (`isError`, invalid arguments,
 * unknown tool) comes back as `ok: false` with the library's own text, so the
 * model can correct itself; a protocol failure also carries `protocolError`.
 * Transport failures throw `LibraryClientError`.
 */
export async function callLibraryTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<LibraryCallResult> {
  let answer: { result: unknown; bytes: number };
  try {
    answer = await rpc("tools/call", { name, arguments: args }, signal);
  } catch (error) {
    if (error instanceof LibraryClientError && error.kind === "rpc") {
      const text = error.message;
      return { ok: false, value: { error: text }, text, bytes: 0, protocolError: true };
    }
    throw error;
  }
  const result = isRecord(answer.result) ? answer.result : {};
  const text = joinedText(result.content);
  let value: unknown = result.structuredContent;
  if (value === undefined) {
    try {
      value = text ? JSON.parse(text) : null;
    } catch {
      value = text;
    }
  }
  const ok = result.isError !== true;
  return { ok, value, text, bytes: answer.bytes, ...(!ok && isProtocolErrorText(text) && { protocolError: true }) };
}

export async function readLibraryServerInfo(signal?: AbortSignal): Promise<LibraryServerInfo> {
  const { result } = await rpc(
    "initialize",
    {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "sajtmaskin-alina-library", version: "1" },
    },
    signal,
  );
  const info = isRecord(result) && isRecord(result.serverInfo) ? result.serverInfo : {};
  return {
    name: typeof info.name === "string" ? info.name : null,
    version: typeof info.version === "string" ? info.version : null,
  };
}

/** Clears the tool cache. Tests only. */
export function resetLibraryClientForTests(): void {
  toolCache = null;
  toolLoad = null;
}
