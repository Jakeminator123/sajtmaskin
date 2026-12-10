/**
 * Map provider (OpenAI / Anthropic / etc.) error codes to user-facing
 * Swedish messages, so the chat UI shows actionable text instead of the
 * generic "Stream error" / "Engine generation failed" string.
 *
 * Background: SAJ-8 (handoff FIXA — B3). Before this helper, "Stream error"
 * masked provider failures entirely.
 *
 * The reader is the CUSTOMER, never the operator. The model key and its
 * account are Sajtmaskin's (there is no bring-your-own-key path), so a
 * provider fault gets one of two neutral texts: the fault is ours, and whether
 * trying again soon can help. They promise nothing about credits: the same
 * text reaches a run that still saves a partial version after the error, and
 * that version is charged as usual (`generation-stream.ts`). The
 * operator's detail is the `code` (`insufficient_quota`, …), which the server
 * keeps in its logs and in the failed generation row (`generation-stream.ts`).
 *
 * The helper is intentionally small — it covers the codes the team has
 * observed in production. Unknown errors use a safe public fallback.
 */

import { APIConnectionError } from "openai";
import { isTransientDbError } from "@/lib/db/transient-error";

export type ProviderErrorClassification = {
  /** User-facing Swedish message. Always set. */
  userMessage: string;
  /** Best-effort provider error code, if extractable. */
  code: string | null;
  /** True when the error is permanent for this generation (no retry will help). */
  permanent: boolean;
  /**
   * True when the failure is OUR account's or the provider's — an invalid key,
   * an exhausted quota, a missing permission, a capacity/outage response. The
   * model never produced anything the user asked for, and nothing the user
   * could write would have changed the outcome, so a run that ends this way
   * must not spend the user's credits (`generation-stream.ts`).
   *
   * Deliberately false for request-shape failures (too long a prompt): the
   * model did run against real input, and the user can act on it.
   */
  providerFault: boolean;
};

type Mapping = { sv: string; permanent: boolean; providerFault?: boolean };

/**
 * Our fault, and it will not pass by itself (spent balance, revoked key,
 * missing permission, retired model): trying again right away cannot help.
 */
const OUR_FAULT_PERMANENT_SV =
  "Något gick fel hos Sajtmaskin, inte hos dig. Det hjälper inte att försöka igen direkt, eftersom vi först måste rätta felet. Försök igen senare.";

/** Our fault, but passing (overload, timeout, a server error upstream). */
const OUR_FAULT_TRANSIENT_SV =
  "Något gick tillfälligt fel hos Sajtmaskin, inte hos dig. Försök igen om en liten stund.";

/** Public text for `output_truncated`; `stream-format.ts` emits it directly. */
export const OUTPUT_TRUNCATED_SV =
  "Svaret blev för långt och kan ha klippts av. Försök igen och be om en mindre ändring i taget.";

const CODE_TO_USER_MESSAGE: Record<string, Mapping> = {
  insufficient_quota: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  // OpenAI's Responses API reports an empty prepaid balance with this code and
  // `type: insufficient_quota`; only `code` is read here, so it needs its own row.
  credit_balance_exhausted: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  rate_limit_exceeded: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  context_length_exceeded: { sv: "Underlaget blev för långt för att bygga på en gång. Försök med en kortare beskrivning eller en mindre ändring i taget.", permanent: true },
  invalid_api_key: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  permission_denied: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  model_not_found: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  server_error: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  service_unavailable: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  output_truncated: { sv: OUTPUT_TRUNCATED_SV, permanent: false },
};

const STATUS_TO_USER_MESSAGE: Record<number, Mapping> = {
  401: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  402: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  403: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  413: { sv: "Det du skickade är för stort. Försök med kortare text eller färre och mindre filer.", permanent: true },
  429: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  500: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  502: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  503: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  504: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
};

/**
 * Every catalog row. Several rows share a public text, so each text must
 * belong to exactly one `permanent`/`providerFault` pair: the exact-text match
 * in {@link classifyProviderError} returns the first row with that text.
 */
export const PROVIDER_ERROR_CATALOG: readonly Mapping[] = [
  ...Object.values(CODE_TO_USER_MESSAGE),
  ...Object.values(STATUS_TO_USER_MESSAGE),
];

/**
 * Every error object worth inspecting: the error itself plus its `cause`
 * chain, depth-capped so a self-referencing cause cannot spin.
 *
 * The chain matters because the AI SDK wraps. A provider `401` arrives as an
 * `AI_APICallError` nested inside `NoOutputGeneratedError`, whose own message
 * is the useless "No output generated. Check the stream for errors." Reading
 * only the outer error is why a revoked prod key surfaced to users as a
 * generic empty-output warning (prod, 2026-07-28).
 */
function errorChain(err: unknown, maxDepth = 5): object[] {
  const chain: object[] = [];
  let current = err;
  const seen = new Set<unknown>();
  while (current && typeof current === "object" && !seen.has(current) && chain.length < maxDepth) {
    seen.add(current);
    chain.push(current);
    current = (current as { cause?: unknown }).cause;
  }
  return chain;
}

/**
 * Every provider error code in the chain, outermost first.
 *
 * A list rather than the first hit: the outer wrapper often carries a transport
 * code of its own (`UND_ERR_SOCKET`, `ECONNRESET`), and returning that would
 * hide a mapped `insufficient_quota` sitting one `cause` deeper — the run would
 * then be billed as a normal failure instead of a provider fault.
 */
function providerCodeCandidates(err: unknown): string[] {
  const codes: string[] = [];
  for (const node of errorChain(err)) {
    const e = node as {
      code?: unknown;
      error?: { code?: unknown };
      data?: { error?: { code?: unknown } };
    };
    for (const c of [e.code, e.error?.code, e.data?.error?.code]) {
      if (typeof c === "string" && c.trim()) codes.push(c.trim());
    }
  }
  return codes;
}

/** Rejection of the schema supplied by the application, before model output. */
export function isProviderOutputSchemaRejected(err: unknown): boolean {
  if (providerCodeCandidates(err).includes("invalid_json_schema")) return true;
  return errorChain(err).some(node => {
    const failure = node as { statusCode?: number; message?: string };
    return failure.statusCode === 400 && typeof failure.message === "string" &&
      /^invalid schema for response_format\b/i.test(failure.message);
  });
}

/** Same reasoning as {@link providerCodeCandidates}, for HTTP statuses. */
function providerStatusCandidates(err: unknown): number[] {
  const statuses: number[] = [];
  for (const node of errorChain(err)) {
    const e = node as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
    for (const v of [e.status, e.statusCode, e.response?.status]) {
      if (typeof v === "number" && Number.isFinite(v)) statuses.push(v);
    }
  }
  return statuses;
}

/**
 * `Object.hasOwn`, never a bare index: a provider code of `constructor` or
 * `toString` would otherwise hit `Object.prototype` and return a truthy
 * non-mapping, so `mapped.sv` would be `undefined` and the user would lose the
 * message entirely while the type claimed a string.
 */
function lookupMapping<K extends string | number>(
  table: Record<K, Mapping>,
  key: K | null,
): Mapping | null {
  if (key === null) return null;
  return Object.hasOwn(table, key) ? table[key] : null;
}

function extractMessage(err: unknown, fallback: string): string {
  if (!err) return fallback;
  if (typeof err === "string") return err.trim() || fallback;
  if (typeof err === "object") {
    const e = err as { message?: unknown };
    if (typeof e.message === "string" && e.message.trim()) return e.message.trim();
  }
  return fallback;
}

/**
 * Classify an error from a provider call into a user-facing Swedish
 * message + retry hint. Raw provider messages are never public diagnostics.
 */
export function classifyProviderError(
  err: unknown,
  fallback = "Ett oväntat fel uppstod. Försök igen.",
): ProviderErrorClassification {
  const rawMessage = extractMessage(err, fallback);

  // Only catalog codes are public. Unmapped codes can contain arbitrary
  // provider/application data and remain in the sanitized internal diagnostic.
  const codes = providerCodeCandidates(err);
  const mappedCode = codes.find((c) => Object.hasOwn(CODE_TO_USER_MESSAGE, c)) ?? null;
  const code = mappedCode;

  const codeMapping = lookupMapping(CODE_TO_USER_MESSAGE, mappedCode);
  if (codeMapping) {
    return {
      userMessage: codeMapping.sv,
      code,
      permanent: codeMapping.permanent,
      providerFault: codeMapping.providerFault === true,
    };
  }

  const statuses = providerStatusCandidates(err);
  const mappedStatus = statuses.find((s) => Object.hasOwn(STATUS_TO_USER_MESSAGE, s)) ?? null;
  const statusMapping = lookupMapping(STATUS_TO_USER_MESSAGE, mappedStatus);
  if (statusMapping) {
    return {
      userMessage: statusMapping.sv,
      code,
      permanent: statusMapping.permanent,
      providerFault: statusMapping.providerFault === true,
    };
  }

  // A downstream stream may classify an already public payload again. Match
  // only our exact catalog text; arbitrary provider text never becomes trusted.
  const publicMapping = PROVIDER_ERROR_CATALOG.find((mapping) => mapping.sv === rawMessage);
  if (publicMapping) {
    return {
      userMessage: publicMapping.sv,
      code,
      permanent: publicMapping.permanent,
      providerFault: publicMapping.providerFault === true,
    };
  }
  return { userMessage: fallback, code, permanent: false, providerFault: false };
}

/**
 * Network codes `isTransientDbError` does not list: undici's own socket and
 * timeout codes, and a failed DNS lookup.
 */
const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function isNetworkFailure(node: object): boolean {
  // The OpenAI SDK's transport failure; `.name` is "Error", so test the class.
  if (node instanceof APIConnectionError) return true;
  const code = (node as { code?: unknown }).code;
  if (typeof code === "string" && NETWORK_ERROR_CODES.has(code)) return true;
  // Undici's fetch: `TypeError("fetch failed")` with the socket error as `cause`.
  return node instanceof TypeError && node.message === "fetch failed";
}

function isUnconfiguredDatabase(node: object): boolean {
  const message = (node as { message?: unknown }).message;
  return typeof message === "string" && message.startsWith("Database not configured.");
}

/**
 * True when the error, or one of its causes, comes from our infrastructure:
 * - the database's connection or contention (`isTransientDbError`: class 08,
 *   deadlock, too many connections, shutdown, pg-pool's connect timeout, a
 *   dropped connection, socket codes), or an unconfigured database;
 * - the network (OpenAI's `APIConnectionError`/`APIConnectionTimeoutError`,
 *   undici's `fetch failed` and socket codes).
 * A data or schema error from Postgres (22021, 22P05, 23505, 23514, 42703 …) is
 * not ours: it comes from what the model produced. Neither is a plain `Error`:
 * finalize throws those when it refuses the model's answer (`runner.ts`,
 * `finalize-merge.ts`). Names are never trusted, only classes and codes.
 */
export function isInfrastructureError(err: unknown): boolean {
  if (isTransientDbError(err)) return true;
  return errorChain(err).some((node) => isNetworkFailure(node) || isUnconfiguredDatabase(node));
}

/**
 * A turn that failed because of us, not the customer (Jakobs beslut
 * 2026-12-10): a provider fault in the catalog (`providerFault`: our account,
 * quota, a capacity or timeout response) or an infrastructure error
 * ({@link isInfrastructureError}: database connection, network). Everything else is the
 * customer's turn, like a silent model: catalog rows without `providerFault`
 * (too long a prompt, a truncated answer, too large an upload) and errors where
 * finalize refuses the model's answer, which cost a whole generation.
 */
export function isOurFault(err: unknown, classified: ProviderErrorClassification): boolean {
  return classified.providerFault || isInfrastructureError(err);
}
