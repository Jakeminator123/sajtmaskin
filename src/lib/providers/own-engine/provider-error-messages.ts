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
 * text reaches a run that still saves a partial version after the error.
 * That version is not charged and takes no free version (ägarbeslut
 * 2026-12-12) unless the customer stopped the run (`generation-stream.ts`). The
 * operator's detail is the `code` (`insufficient_quota`, …), which the server
 * keeps in its logs and in the failed generation row (`generation-stream.ts`).
 *
 * The helper is intentionally small — it covers the codes the team has
 * observed in production. Unknown errors use a safe public fallback.
 */

import { APIConnectionError } from "openai";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { TRANSIENT_PG_CODES, TRANSIENT_SOCKET_CODES } from "@/lib/db/transient-error";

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
export const OUR_FAULT_PERMANENT_SV =
  "Något gick fel hos Sajtmaskin, inte hos dig. Det hjälper inte att försöka igen direkt, eftersom vi först måste rätta felet. Försök igen senare.";

/** Our fault, but passing (overload, timeout, a server error upstream). */
export const OUR_FAULT_TRANSIENT_SV =
  "Något gick tillfälligt fel hos Sajtmaskin, inte hos dig. Försök igen om en liten stund.";

/** The model's answer was cut at its length limit (`stream-format.ts`). */
export const OUTPUT_TRUNCATED_CODE = "output_truncated";

/** Public text for `output_truncated`; `stream-format.ts` emits it directly. */
export const OUTPUT_TRUNCATED_SV =
  "Svaret blev för långt och kan ha klippts av. Försök igen och be om en mindre ändring i taget.";

/**
 * The model's last step ended without the provider's final event and wrote
 * no code (`stream-format.ts`; bygge B2 on preview 2026-12-11). A provider
 * fault (ägarbeslut 2026-12-12: «Ska en avbruten leverantörsström räknas som
 * vårt fel, alltså gratis för kunden?» «ja»): a run without a version charges
 * nothing and is ours for the campaign guard, and a version saved from the
 * steps before it is waived (`generation-stream.ts`). The text promises
 * nothing about credits, like the other provider-fault texts.
 */
export const STREAM_INCOMPLETE_CODE = "provider_stream_incomplete";
export const STREAM_INCOMPLETE_SV =
  "Bygget avbröts innan någon kod hann skrivas, och ingen version sparades. Starta bygget igen med samma beskrivning.";

/** The provider refused the request as too long (`context_length_exceeded`). */
const CONTEXT_TOO_LONG_SV =
  "Underlaget blev för långt för att bygga på en gång. Försök med en kortare beskrivning eller en mindre ändring i taget.";

/** The provider refused the request as too large (HTTP 413). */
const REQUEST_TOO_LARGE_SV =
  "Det du skickade är för stort. Försök med kortare text eller färre och mindre filer.";

const CODE_TO_USER_MESSAGE: Record<string, Mapping> = {
  insufficient_quota: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  // OpenAI's Responses API reports an empty prepaid balance with this code and
  // `type: insufficient_quota`; only `code` is read here, so it needs its own row.
  credit_balance_exhausted: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  rate_limit_exceeded: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  context_length_exceeded: { sv: CONTEXT_TOO_LONG_SV, permanent: true },
  invalid_api_key: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  permission_denied: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  model_not_found: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  server_error: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  service_unavailable: { sv: OUR_FAULT_TRANSIENT_SV, permanent: false, providerFault: true },
  [OUTPUT_TRUNCATED_CODE]: { sv: OUTPUT_TRUNCATED_SV, permanent: false },
  // Ägarbeslut 2026-12-12: an interrupted provider stream is our fault.
  [STREAM_INCOMPLETE_CODE]: { sv: STREAM_INCOMPLETE_SV, permanent: false, providerFault: true },
};

const STATUS_TO_USER_MESSAGE: Record<number, Mapping> = {
  401: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  402: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  403: { sv: OUR_FAULT_PERMANENT_SV, permanent: true, providerFault: true },
  413: { sv: REQUEST_TOO_LARGE_SV, permanent: true },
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
 * Every error object worth inspecting: the error itself plus what it wraps,
 * outermost first, depth- and size-capped so a self-referencing error cannot
 * spin.
 *
 * The chain matters because the AI SDK wraps. A provider `401` arrives as an
 * `AI_APICallError` nested inside `NoOutputGeneratedError`, whose own message
 * is the useless "No output generated. Check the stream for errors." Reading
 * only the outer error is why a revoked prod key surfaced to users as a
 * generic empty-output warning (prod, 2026-07-28).
 *
 * Besides `cause`, the chain follows `lastError` and `errors`: when OpenAI
 * answers 429 or 5xx as the stream starts, the AI SDK tries three times and
 * leaves an `AI_RetryError` with neither `cause` nor status, its attempts in
 * `lastError` and `errors` (granskningsfynd N1 på #2115). The latest attempt
 * comes first. `errors` is followed only for `Error` instances, the shape
 * `RetryError` and `AggregateError` share, never for a validation issue list.
 */
function errorChain(err: unknown, maxDepth = 5, maxNodes = 12): object[] {
  const chain: object[] = [];
  const seen = new Set<unknown>();
  const queue: Array<{ node: unknown; depth: number }> = [{ node: err, depth: 0 }];
  while (queue.length > 0 && chain.length < maxNodes) {
    const { node, depth } = queue.shift()!;
    if (!node || typeof node !== "object" || seen.has(node) || depth >= maxDepth) continue;
    seen.add(node);
    chain.push(node);
    const wrapper = node as { cause?: unknown; lastError?: unknown; errors?: unknown };
    const attempts = Array.isArray(wrapper.errors)
      ? wrapper.errors.filter((attempt): attempt is Error => attempt instanceof Error).reverse()
      : [];
    for (const next of [wrapper.cause, wrapper.lastError, ...attempts]) {
      queue.push({ node: next, depth: depth + 1 });
    }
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
 * `SM-214`: the provider refused the request as too long or too large. The
 * customer can repeat such a request, so an order that ends this way counts
 * toward the cap of ten (`unbilled-order-block.ts`), unlike any other error
 * beside the model's answer. Read from a classification, by its code or its
 * text (the 413 row has no code, and each text belongs to one row).
 */
export function isRequestTooLarge(classified: Pick<ProviderErrorClassification, "code" | "userMessage">): boolean {
  return classified.code === "context_length_exceeded" ||
    classified.userMessage === CONTEXT_TOO_LONG_SV || classified.userMessage === REQUEST_TOO_LARGE_SV;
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

const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * SQLSTATE classes the model's text cannot cause (granskningsfynd F12 på
 * #2110): no SQL identifier in the generation's writes is dynamic, so a schema
 * or privilege error (42) is our drift; resources (53), operator intervention
 * such as a statement timeout or shutdown (57), system I/O (58) and internal
 * errors (XX) are the database's. Rejected credentials (28, a rotated
 * password), a missing database (3D, granskningsfynd P5 på #2120) and a
 * missing schema (3F) are our configuration (granskningsfynd N5 på #2115). Class 08 and the contention codes come from
 * `TRANSIENT_PG_CODES`.
 */
const OUR_SQLSTATE_CLASSES = new Set(["08", "28", "3D", "3F", "42", "53", "57", "58", "XX"]);

/**
 * 23505 is ours too: every unique key the generation writes holds a value we
 * choose (`engine_versions` (chat_id, version_number) with the number
 * computed in SQL and `ON CONFLICT DO NOTHING` plus retries in
 * `versions.ts`, uuid ids, `generation_billings` version and campaign slot,
 * job leases and claim keys), never the model's content. A unique violation is
 * our own race. 25006 is a read-only database, as after a failover; the rest
 * of class 25 (transaction state) stays out.
 */
const OUR_SQLSTATE_CODES = new Set(["23505", "25006"]);

/**
 * The exact openings of the errors pg and pg-pool throw without a code
 * (`pg/lib/client.js`, `pg/lib/connection.js`, `pg-pool/index.js`).
 * Matched with `startsWith`, only on an error without a code that is not
 * Drizzle's query wrapper, whose message carries the query's parameters.
 */
const PG_CONNECTION_MESSAGE_STARTS = [
  "timeout exceeded when trying to connect",
  "timeout expired",
  "Connection terminated",
  "Client has encountered a connection error",
  "Client was closed and is not queryable",
  "Query read timeout",
  "Cannot use a pool after calling end on the pool",
  "There was an error establishing an SSL connection",
  "The server does not support SSL connections",
  "Database not configured.",
];

/** `true`/`false` when the code decides; `null` when the node has no code. */
function oursByCode(node: object): boolean | null {
  const code = (node as { code?: unknown }).code;
  if (typeof code !== "string" || !code) return null;
  const upper = code.toUpperCase();
  if (TRANSIENT_SOCKET_CODES.has(upper) || NETWORK_ERROR_CODES.has(upper)) return true;
  if (!SQLSTATE.test(upper)) return false;
  return TRANSIENT_PG_CODES.has(upper) || OUR_SQLSTATE_CODES.has(upper) ||
    OUR_SQLSTATE_CLASSES.has(upper.slice(0, 2));
}

function isOurInfrastructureNode(node: object): boolean {
  // The OpenAI SDK's transport failure; `.name` is "Error", so test the class.
  if (node instanceof APIConnectionError) return true;
  const byCode = oursByCode(node);
  if (byCode !== null) return byCode;
  // Undici's fetch: `TypeError("fetch failed")` with the socket error as `cause`.
  if (node instanceof TypeError && node.message === "fetch failed") return true;
  if (node instanceof DrizzleQueryError) return false;
  const message = (node as { message?: unknown }).message;
  return typeof message === "string" && PG_CONNECTION_MESSAGE_STARTS.some((start) => message.startsWith(start));
}

/**
 * True when the error, or one it wraps (its causes, a retry's attempts), comes
 * from our infrastructure.
 * The code decides when a link in the chain has one: socket and network codes
 * and the SQLSTATEs above are ours, every other code is not (data errors such
 * as 22021, 22P05, 23514 and 54000 can come from what the model wrote). Text
 * decides only for a link without a code, never for Drizzle's wrapper, and
 * only by the exact opening of pg's and pg-pool's own messages. OpenAI's
 * `APIConnectionError` and undici's `fetch failed` are recognised by class.
 * A plain `Error` from finalize refusing the model's answer is never ours.
 * `isTransientDbError` stays the read routes' 503 rule.
 */
export function isInfrastructureError(err: unknown): boolean {
  return errorChain(err).some(isOurInfrastructureNode);
}

/**
 * A turn that failed because of us, not the customer (Jakobs beslut
 * 2026-12-10): a provider fault in the catalog (`providerFault`: our account,
 * quota, a capacity or timeout response) or an infrastructure error
 * ({@link isInfrastructureError}: database, network). Everything else is the
 * customer's turn, like a silent model: catalog rows without `providerFault`
 * (too long a prompt, a truncated answer, too large an upload) and errors where
 * finalize refuses the model's answer, which cost a whole generation.
 */
export function isOurFault(err: unknown, classified: ProviderErrorClassification): boolean {
  return classified.providerFault || isInfrastructureError(err);
}
