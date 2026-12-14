import { describe, expect, it } from "vitest";
import { APICallError, RetryError } from "ai";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { APIConnectionError, APIConnectionTimeoutError } from "openai";
import { DatabaseError } from "pg";

import {
  classifyProviderError,
  isInfrastructureError,
  isOurFault,
  isRequestTooLarge,
  OUR_FAULT_PERMANENT_SV,
  OUR_FAULT_TRANSIENT_SV,
  OUTPUT_TRUNCATED_SV,
  PROVIDER_ERROR_CATALOG,
  STREAM_INCOMPLETE_CODE,
  STREAM_INCOMPLETE_SV,
} from "./provider-error-messages";

/** Our fault, and trying again right away cannot help. */
const OUR_FAULT_PERMANENT = /hos Sajtmaskin, inte hos dig.*hjälper inte att försöka igen direkt/;
/** Our fault, and it passes: try again soon. */
const OUR_FAULT_TRANSIENT = /tillfälligt fel hos Sajtmaskin, inte hos dig.*om en liten stund/;

describe("classifyProviderError (B3)", () => {
  it("maps insufficient_quota code to Swedish + permanent=true", () => {
    const result = classifyProviderError({ code: "insufficient_quota", message: "ignored" });
    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.permanent).toBe(true);
    expect(result.code).toBe("insufficient_quota");
  });

  // Weekly eval run 2026-08-17: the Responses API answered every codegen call
  // with `code: credit_balance_exhausted`, which had no row here, so the run was
  // billed and reported as an ordinary failure instead of a provider fault.
  it("maps credit_balance_exhausted to a permanent provider fault", () => {
    const result = classifyProviderError({
      data: { error: { type: "insufficient_quota", code: "credit_balance_exhausted" } },
      message: "You have no credits remaining.",
    });
    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.permanent).toBe(true);
    expect(result.providerFault).toBe(true);
  });

  it("maps rate_limit_exceeded to Swedish + permanent=false (retry)", () => {
    const result = classifyProviderError({ code: "rate_limit_exceeded" });
    expect(result.userMessage).toMatch(OUR_FAULT_TRANSIENT);
    expect(result.permanent).toBe(false);
  });

  it("maps context_length_exceeded to Swedish", () => {
    const result = classifyProviderError({ code: "context_length_exceeded" });
    expect(result.userMessage).toMatch(/för långt.*kortare beskrivning/);
    expect(result.permanent).toBe(true);
  });

  it("extracts code from nested data.error.code (AI SDK shape)", () => {
    const result = classifyProviderError({ data: { error: { code: "insufficient_quota" } } });
    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.code).toBe("insufficient_quota");
  });

  it("falls back to status mapping when code is unknown but status matches", () => {
    const result = classifyProviderError({ status: 401, code: "unknown_code", message: "ignored" });
    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.permanent).toBe(true);
  });

  it("uses a safe public fallback when no mapping matches", () => {
    const result = classifyProviderError({ status: 418, message: "I am a teapot" });
    expect(result.userMessage).toBe("Ett oväntat fel uppstod. Försök igen.");
    expect(result.permanent).toBe(false);
  });

  it("falls back to provided default when message is missing", () => {
    const result = classifyProviderError({ status: 418 }, "fallback msg");
    expect(result.userMessage).toBe("fallback msg");
  });

  it("handles plain string errors", () => {
    const result = classifyProviderError("boom");
    expect(result.userMessage).toBe("Ett oväntat fel uppstod. Försök igen.");
    expect(result.permanent).toBe(false);
  });

  // Prod 2026-07-28: a revoked OPENAI_API_KEY reached users as the AI SDK's
  // English "No output generated" wrapper, because the 401 sat one `cause`
  // level down. Nothing told them the key was the problem.
  it("reads status through the cause chain (AI SDK NoOutputGeneratedError wrapper)", () => {
    const apiError = Object.assign(new Error("Incorrect API key provided: sk-proj-***"), {
      statusCode: 401,
    });
    const wrapper = Object.assign(new Error("No output generated. Check the stream for errors."), {
      cause: apiError,
    });

    const result = classifyProviderError(wrapper, "Engine streaming failed");

    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.permanent).toBe(true);
    expect(result.providerFault).toBe(true);
    // The raw provider text echoes the key prefix — it must not become the
    // user-facing message.
    expect(result.userMessage).not.toMatch(/sk-proj/);
  });

  it("reads a provider code nested two causes deep", () => {
    const inner = Object.assign(new Error("quota"), { code: "insufficient_quota" });
    const middle = Object.assign(new Error("wrapped"), { cause: inner });
    const outer = Object.assign(new Error("wrapped twice"), { cause: middle });

    const result = classifyProviderError(outer);

    expect(result.code).toBe("insufficient_quota");
    expect(result.providerFault).toBe(true);
  });

  it("does not spin on a self-referencing cause", () => {
    const looping = new Error("loop") as Error & { cause?: unknown };
    looping.cause = looping;

    const result = classifyProviderError(looping);

    expect(result.userMessage).toBe("Ett oväntat fel uppstod. Försök igen.");
    expect(result.providerFault).toBe(false);
  });

  it("maps 429 to a retryable provider fault", () => {
    const result = classifyProviderError({ status: 429 });
    expect(result.userMessage).toMatch(OUR_FAULT_TRANSIENT);
    expect(result.permanent).toBe(false);
    expect(result.providerFault).toBe(true);
  });

  it("treats an over-long request as the user's scope, not a provider fault", () => {
    const result = classifyProviderError({ code: "context_length_exceeded" });
    expect(result.providerFault).toBe(false);
  });

  it("leaves unmapped errors chargeable (no false provider fault)", () => {
    const result = classifyProviderError({ status: 418, message: "I am a teapot" });
    expect(result.providerFault).toBe(false);
  });

  // Granskning 2026-07-29: att ta första FUNNA koden lät en transportkod på
  // wrappern dölja en mappad kvot-kod längre in — körningen debiterades då som
  // ett vanligt fel i stället för provider-fault.
  it("prefers a mapped code over an outer transport code", () => {
    const inner = Object.assign(new Error("quota"), { code: "insufficient_quota" });
    const outer = Object.assign(new Error("socket hang up"), {
      code: "UND_ERR_SOCKET",
      cause: inner,
    });

    const result = classifyProviderError(outer);

    expect(result.code).toBe("insufficient_quota");
    expect(result.providerFault).toBe(true);
  });

  it("prefers a mapped status over an outer unmapped one", () => {
    const inner = Object.assign(new Error("unauthorized"), { status: 401 });
    const outer = Object.assign(new Error("gateway"), { status: 418, cause: inner });

    const result = classifyProviderError(outer);

    expect(result.userMessage).toMatch(OUR_FAULT_PERMANENT);
    expect(result.providerFault).toBe(true);
  });

  it("keeps unmapped codes out of the public payload", () => {
    const inner = Object.assign(new Error("inner"), { code: "also_unknown" });
    const outer = Object.assign(new Error("outer"), { code: "unknown_code", cause: inner });

    expect(classifyProviderError(outer).code).toBeNull();
  });

  // En prototypnyckel gav en truthy icke-mappning, så `userMessage` blev
  // `undefined` fast typen lovade en sträng.
  it.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
    "does not treat the prototype key %s as a mapping",
    (code) => {
      const result = classifyProviderError({ code, message: "raw provider text" });

      expect(typeof result.userMessage).toBe("string");
      expect(result.userMessage).toBe("Ett oväntat fel uppstod. Försök igen.");
      expect(result.providerFault).toBe(false);
    },
  );

  it.each([
    new Error("Failed query: secret-prompt sk-proj-secret0123456789"),
    { message: "prompt: private business text", code: "sk-proj-secret0123456789" },
    "postgres://user:secret@db/private",
  ])("keeps unknown diagnostic content out of classification", (error) => {
    const classified = classifyProviderError(error);
    expect(classified).toEqual({ userMessage: "Ett oväntat fel uppstod. Försök igen.", code: null, permanent: false, providerFault: false });
  });

  it("preserves the safe mapped diagnosis on downstream reclassification", () => {
    const first = classifyProviderError({ status: 401 });
    expect(classifyProviderError({ message: first.userMessage })).toEqual(first);
  });

  it.each([
    { status: 401 }, { status: 503 }, { code: "context_length_exceeded" }, { status: 413 }, { code: "output_truncated" },
    { code: "provider_stream_incomplete" },
  ])(
    "reclassifies its own public text to the same verdict (%o)",
    (error) => {
      const first = classifyProviderError(error);
      const again = classifyProviderError({ message: first.userMessage });
      expect({ permanent: again.permanent, providerFault: again.providerFault })
        .toEqual({ permanent: first.permanent, providerFault: first.providerFault });
    },
  );

  // Several rows share a text now; the exact-text match returns the first row
  // with that text, so a shared text must never carry two verdicts.
  it("gives every public text exactly one permanent/providerFault verdict", () => {
    const verdicts = new Map<string, string>();
    for (const row of PROVIDER_ERROR_CATALOG) {
      const verdict = `${row.permanent}/${row.providerFault === true}`;
      expect(verdicts.get(row.sv) ?? verdict).toBe(verdict);
      verdicts.set(row.sv, verdict);
    }
  });
});

// Kvotfel 2026-12-09: a spent account balance reached the customer as
// "OpenAI-kvoten slut. Fyll på i ditt OpenAI-konto." The key and the account
// are Sajtmaskin's; the customer can do nothing about either.
// SM-214: a request the provider refused as too long or too large is one the
// customer can repeat, so its ending counts toward the cap of ten.
describe("isRequestTooLarge", () => {
  it.each([
    ["the provider's too-long code", { code: "context_length_exceeded", message: "This model's maximum context length" }],
    ["a 413 without a code", { status: 413, message: "Request Entity Too Large" }],
  ])("reads %s, also after a second classification of the public text", (_label, error) => {
    const classified = classifyProviderError(error);
    expect(isRequestTooLarge(classified)).toBe(true);
    expect(isRequestTooLarge(classifyProviderError({ message: classified.userMessage }))).toBe(true);
  });

  it.each([
    ["an unclassified error", new Error("unexpected state")],
    ["a provider fault", { status: 503, message: "Service Unavailable" }],
    ["a cut answer", { code: "output_truncated", message: "cut" }],
  ])("never reads %s", (_label, error) => {
    expect(isRequestTooLarge(classifyProviderError(error))).toBe(false);
  });
});

describe("customer text for a provider fault", () => {
  const CREDIT_PROMISE = /drar inget|kostar inget|debiteras inte|ditt konto|credits?\b/i;
  const providerFaultErrors: Array<[string, unknown]> = [
    ...[
      "insufficient_quota",
      "credit_balance_exhausted",
      "rate_limit_exceeded",
      "invalid_api_key",
      "permission_denied",
      "model_not_found",
      "server_error",
      "service_unavailable",
    ].map((code): [string, unknown] => [code, { code }]),
    ...[401, 402, 403, 429, 500, 502, 503, 504].map((status): [string, unknown] => [String(status), { status }]),
  ];

  it.each(providerFaultErrors)("%s names no operator detail and says the fault is ours", (_label, error) => {
    const result = classifyProviderError(error);
    expect(result.providerFault).toBe(true);
    expect(result.userMessage).not.toMatch(/OpenAI|API/);
    expect(result.userMessage).not.toMatch(/provider|kvot/i);
    expect(result.userMessage).toMatch(/hos Sajtmaskin, inte hos dig/);
    // No promise about credits: a 5xx/429 mid-stream can still save and charge
    // a partial version, and it reaches the customer with this same text.
    expect(result.userMessage).not.toMatch(CREDIT_PROMISE);
    expect(result.userMessage).toMatch(result.permanent ? OUR_FAULT_PERMANENT : OUR_FAULT_TRANSIENT);
  });

  it("covers every provider-fault row in the catalog", () => {
    for (const row of PROVIDER_ERROR_CATALOG.filter((entry) => entry.providerFault === true)) {
      expect(row.sv).not.toMatch(/OpenAI|API/);
      expect(row.sv).not.toMatch(/provider|kvot/i);
      expect(row.sv).not.toMatch(CREDIT_PROMISE);
    }
  });

  // Mergvakten 2026-12-09 (F1): the same text reaches a run that still saves
  // and charges a partial version, so it may promise nothing about credits.
  // Three texts since the interrupted stream became a provider fault (2026-12-12).
  it("promises nothing about charges in any provider-fault text", () => {
    const texts = new Set(PROVIDER_ERROR_CATALOG.filter((row) => row.providerFault === true).map((row) => row.sv));
    expect(texts).toEqual(new Set([OUR_FAULT_PERMANENT_SV, OUR_FAULT_TRANSIENT_SV, STREAM_INCOMPLETE_SV]));
    for (const text of texts) expect(text).not.toMatch(CREDIT_PROMISE);
  });

  it("keeps the operator's code for the logs", () => {
    expect(classifyProviderError({ code: "insufficient_quota" }).code).toBe("insufficient_quota");
    expect(classifyProviderError({ data: { error: { code: "invalid_api_key" } } }).code).toBe("invalid_api_key");
  });

  it("tells the customer what to do when the request itself is too large", () => {
    for (const result of [
      classifyProviderError({ code: "context_length_exceeded" }),
      classifyProviderError({ status: 413 }),
      classifyProviderError({ code: "output_truncated" }),
    ]) {
      expect(result.providerFault).toBe(false);
      expect(result.userMessage).toMatch(/Försök/);
      expect(result.userMessage).not.toMatch(/prompt|scope|trunkera|kontext|provider|OpenAI/i);
    }
    expect(classifyProviderError({ code: "output_truncated" }).userMessage).toBe(OUTPUT_TRUNCATED_SV);
  });
});

// Bygge B2 on preview 2026-12-11: the model stream stopped before the
// provider's final event, after tool calls, and the chat said nothing true.
describe("an interrupted model stream", () => {
  it("tells the customer in Swedish that nothing was saved and what to do", () => {
    expect(STREAM_INCOMPLETE_SV).toBe(
      "Bygget avbröts innan någon kod hann skrivas, och ingen version sparades. Starta bygget igen med samma beskrivning.",
    );
    expect(classifyProviderError({ code: STREAM_INCOMPLETE_CODE, message: "ignored" }).userMessage)
      .toBe(STREAM_INCOMPLETE_SV);
  });

  it("names no internal or English word and promises nothing about credits", () => {
    expect(STREAM_INCOMPLETE_SV).not.toMatch(/Own-engine|preview|model|text events|stream|provider/i);
    expect(STREAM_INCOMPLETE_SV).not.toMatch(/kredit|credit|drar inget|kostar inget|debiter/i);
  });

  // Ägarbeslut 2026-12-12: «Ska en avbruten leverantörsström räknas som vårt
  // fel, alltså gratis för kunden?» «ja». The catalog row is the switch.
  it("is a passing provider fault and ours, so the run charges nothing", () => {
    expect(classifyProviderError({ code: STREAM_INCOMPLETE_CODE })).toEqual({
      userMessage: STREAM_INCOMPLETE_SV,
      code: STREAM_INCOMPLETE_CODE,
      permanent: false,
      providerFault: true,
    });
    expect(isOurFault({ code: STREAM_INCOMPLETE_CODE }, classifyProviderError({ code: STREAM_INCOMPLETE_CODE })))
      .toBe(true);
    // Its public text read back downstream keeps the verdict.
    expect(classifyProviderError({ message: STREAM_INCOMPLETE_SV }).providerFault).toBe(true);
  });

  it("leaves a truncated answer the customer's turn", () => {
    expect(classifyProviderError({ code: "output_truncated" }).providerFault).toBe(false);
    expect(isOurFault({ code: "output_truncated" }, classifyProviderError({ code: "output_truncated" }))).toBe(false);
  });
});

// Jakobs beslut 2026-12-10: spärren räknar bara kundens egna misslyckanden.
/**
 * Real error objects as the libraries throw them (granskningsfynd F5): Drizzle
 * wraps the driver's error in `DrizzleQueryError` (whose `.name` is "Error"),
 * node-postgres sets `code` and `severity` on a `DatabaseError` after parsing
 * the server's message, and `pg-pool`/`pg` throw plain `Error`s without a code
 * for a connect timeout and a dropped connection.
 */
function pgError(code: string, message: string): DatabaseError {
  const error = new DatabaseError(message, 0, "error");
  Object.assign(error, { code, severity: "ERROR" });
  return error;
}
const query = (cause: Error) => new DrizzleQueryError("insert into engine_messages ...", [], cause);
/** What `streamText` leaves after three failed attempts: no `cause`, no status. */
function retryError(statusCode: number): RetryError {
  const attempt = () => new APICallError({
    message: `HTTP ${statusCode}`, url: "https://api.openai.com/v1/responses",
    requestBodyValues: {}, statusCode, isRetryable: statusCode !== 400,
  });
  return new RetryError({
    message: `Failed after 3 attempts. Last error: HTTP ${statusCode}`,
    reason: "maxRetriesExceeded",
    errors: [attempt(), attempt(), attempt()],
  });
}

describe("isOurFault", () => {
  it.each([
    ["a spent quota", { code: "insufficient_quota" }, true],
    ["a revoked key", { status: 401 }, true],
    ["a provider timeout", { status: 504 }, true],
    ["a capacity response", { code: "rate_limit_exceeded" }, true],
    ["the pool's connect timeout", new Error("timeout exceeded when trying to connect"), true],
    ["the pool's connect timeout inside a failed query", query(new Error("timeout exceeded when trying to connect")), true],
    ["a dropped connection inside a failed query", query(new Error("Connection terminated unexpectedly")), true],
    ["an admin shutdown (57P01) inside a failed query", query(pgError("57P01", "terminating connection due to administrator command")), true],
    ["a deadlock (40P01) inside a failed query", query(pgError("40P01", "deadlock detected")), true],
    ["too many connections (53300)", pgError("53300", "sorry, too many clients already"), true],
    ["OpenAI's connection error", new APIConnectionError({ message: "Connection error." }), true],
    ["OpenAI's connection timeout", new APIConnectionTimeoutError({ message: "Request timed out." }), true],
    ["undici's fetch failure", new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }),
    }), true],
    ["undici's socket error", Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }), true],
    ["an unconfigured database", new Error("Database not configured. Set POSTGRES_URL."), true],
    ["too long a prompt", { code: "context_length_exceeded" }, false],
    ["a truncated answer", { code: "output_truncated" }, false],
    ["too large an upload", { status: 413 }, false],
    ["a NUL byte in text (22021)", query(pgError("22021", 'invalid byte sequence for encoding "UTF8": 0x00')), false],
    ["a \\u0000 escape in jsonb (22P05)", query(pgError("22P05", "unsupported Unicode escape sequence")), false],
    ["our own unique race (23505)", query(pgError("23505", "duplicate key value violates unique constraint")), true],
    ["a check violation (23514)", query(pgError("23514", "new row violates check constraint")), false],
    ["an undefined column (42703)", query(pgError("42703", 'column "x" does not exist')), true],
    ["an undefined table (42P01)", query(pgError("42P01", 'relation "x" does not exist')), true],
    ["missing privileges (42501)", query(pgError("42501", "permission denied for table x")), true],
    ["a statement timeout (57014)", query(pgError("57014", "canceling statement due to statement timeout")), true],
    ["a full disk (53100)", pgError("53100", "could not extend file"), true],
    ["an internal error (XX000)", pgError("XX000", "internal error"), true],
    ["a jsonb over the size limit (54000)", query(pgError("54000", "total size of jsonb array elements exceeds the maximum")), false],
    ["pg's connect timeout", new Error("timeout expired"), true],
    ["a client no longer queryable", new Error("Client has encountered a connection error and is not queryable"), true],
    ["the pool's own connection timeout", new Error("Connection terminated due to connection timeout"), true],
    ["a refusal quoting the model's text with a pg phrase", new Error('Dossier path conflict: "app/Connection terminated unexpectedly/page.tsx"'), false],
    ["a refusal quoting the pool's text mid-message", new Error("Kunde inte spara: Cannot use a pool after calling end on the pool"), false],
    ["a refusal starting with model text", Object.assign(new Error("Connection terminated unexpectedly"), { code: "DOSSIER_CONFLICT" }), false],
    ["a failed query whose params carry a pg phrase", new DrizzleQueryError("insert into engine_messages ...", ["Connection terminated unexpectedly"], pgError("22021", "invalid byte sequence")), false],
    ["a failed query whose params carry another pg phrase", new DrizzleQueryError("insert into engine_messages ...", ["sorry, too many clients already"], pgError("23514", "new row violates check constraint")), false],
    ["a pg error quoting the value", query(pgError("22P02", 'invalid input syntax for type uuid: "connection terminated"')), false],
    // Granskningsfynd N5 på #2115: infrastructure the customer cannot cause.
    ["a read-only database after failover (25006)", query(pgError("25006", "cannot execute INSERT in a read-only transaction")), true],
    ["a rotated database password (28P01)", query(pgError("28P01", 'password authentication failed for user "postgres"')), true],
    ["a missing schema (3F000)", query(pgError("3F000", 'schema "x" does not exist')), true],
    // Granskningsfynd P5 på #2120.
    ["a missing database (3D000)", query(pgError("3D000", 'database "x" does not exist')), true],
    // Granskningsfynd P3 på #2120: `errors` is followed only for Error
    // instances, never for a list of validation issues that carry a code.
    ["a validation error whose issues carry a socket code", Object.assign(new Error("Invalid input"), {
      errors: [{ code: "ECONNRESET", message: "Expected string" }],
    }), false],
    // Granskningsfynd P4 på #2120: Drizzle's wrapper never decides by text,
    // also if its message stops opening with "Failed query:".
    ["a failed query whose message opens with a pg phrase", Object.assign(
      new DrizzleQueryError("insert into engine_messages ...", [], pgError("22021", "invalid byte sequence")),
      { message: "Connection terminated unexpectedly" },
    ), false],
    ["a pool used after end", new Error("Cannot use a pool after calling end on the pool"), true],
    ["pg's SSL handshake failure", new Error("There was an error establishing an SSL connection"), true],
    ["a server without SSL", new Error("The server does not support SSL connections"), true],
    ["another transaction state (25P02) stays the customer's", query(pgError("25P02", "current transaction is aborted")), false],
    // Granskningsfynd N1 på #2115: the attempts of a RetryError decide.
    ["a provider 503 after three attempts", retryError(503), true],
    ["a provider 429 after three attempts", retryError(429), true],
    ["a dropped network on every attempt", new RetryError({
      message: "Failed after 3 attempts. Last error: fetch failed",
      reason: "maxRetriesExceeded",
      errors: [new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed")],
    }), true],
    ["a refused request after retries", retryError(400), false],
    ["finalize refusing the registry block", new Error("Det valda registerblocket kunde inte verifieras i resultatfilerna."), false],
    ["finalize refusing the section", new Error("Kundens befintliga innehåll i den valda sektionen kunde inte verifieras för monteringen."), false],
    ["finalize refusing changed dossier bytes", new Error("[dossiers] post-removal-verbatim-mutation: x:y"), false],
    ["a plain TypeError that is no fetch failure", new TypeError("Cannot read properties of undefined"), false],
  ])("%s", (_label, error, ours) => {
    expect(isOurFault(error, classifyProviderError(error))).toBe(ours);
  });

  it("does not trust a hand-set name: only real infrastructure errors count", () => {
    const named = (name: string) => Object.assign(new Error("Failed query: insert"), { name });
    expect(isInfrastructureError(named("DrizzleQueryError"))).toBe(false);
    expect(isInfrastructureError(named("APIConnectionError"))).toBe(false);
  });
});
