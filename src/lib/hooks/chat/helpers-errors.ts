function toNumber(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function getRetryAfterSeconds(
  response: Response | null,
  errorData: Record<string, unknown> | null,
): number | null {
  const direct = toNumber(errorData?.retryAfter ?? errorData?.retry_after);
  if (direct !== null) return direct;
  const header = response?.headers.get("Retry-After");
  return header ? toNumber(header) : null;
}

function looksLikeUnsupportedModelError(message: string | null | undefined): boolean {
  const normalized = String(message ?? "").toLowerCase();
  if (!normalized) return false;
  return (
    normalized.includes("model") &&
    (normalized.includes("invalid") ||
      normalized.includes("unknown") ||
      normalized.includes("unsupported") ||
      normalized.includes("not allowed") ||
      normalized.includes("not supported"))
  );
}

/** Sajtmaskin login-refusal, not an AI-provider API-key failure. */
export const SAJT_MASKIN_AUTH_REQUIRED_FALLBACK =
  "Skapa ett konto eller logga in för att generera.";

export function isSajtmaskinAuthRequired(
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  if (!errorData || typeof errorData !== "object") return false;
  if (errorData.requiresAuth === true) return true;
  return errorData.code === "auth_required";
}

/**
 * Kreditgrindens avslag (`prepareCredits`): 402 med `insufficientCredits`.
 * Grinden ligger före user-raden, så turen är aldrig nedskriven (H25 D3).
 * En 402 utan flaggan (till exempel AI-tjänstens kvot) är något annat.
 *
 * Ett avslag i ett kampanjprojekt (`campaignProject` i svaret) räknas inte
 * hit: där gäller felbeskedet från före H25, utan köpväg och utan sparad
 * text. Kampanjen är jämförelsegrupp i en mätning, och ett osparat
 * kampanjkonto kan inte köpa credits.
 */
export function isInsufficientCreditsRefusal(
  status: number,
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  return (
    status === 402 &&
    errorData?.insufficientCredits === true &&
    errorData.campaignProject !== true
  );
}

export function readAuthRequiredMessage(
  errorData: Record<string, unknown> | null | undefined,
): string {
  const error = typeof errorData?.error === "string" ? errorData.error.trim() : "";
  if (error) return error;
  const message = typeof errorData?.message === "string" ? errorData.message.trim() : "";
  return message || SAJT_MASKIN_AUTH_REQUIRED_FALLBACK;
}

export class BuilderAuthRequiredError extends Error {
  readonly code = "auth_required" as const;
  constructor(message = SAJT_MASKIN_AUTH_REQUIRED_FALLBACK) {
    super(message);
    this.name = "BuilderAuthRequiredError";
  }
}

export function isBuilderAuthRequiredError(error: unknown): error is BuilderAuthRequiredError {
  return error instanceof BuilderAuthRequiredError;
}

/** A paid preparation without a saved cost receipt must not silently trigger another paid fallback. */
export class BriefUsageReceiptError extends Error {}

/**
 * Projekttakets avslag (`projectLimitResponseBody`): 403 med `limitReached`.
 * Samma kropp från byggstarten, `/api/projects` och briefen (SM-156).
 */
export function isProjectLimitRefusal(
  status: number,
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  return status === 403 && errorData?.limitReached === true;
}

/**
 * SM-156: briefen nekades av projekttaket innan något modellanrop gjordes.
 * Bygget startar inte; meddelandet är serverns besked, samma som byggstartens.
 */
export class ProjectLimitRefusalError extends Error {
  override name = "ProjectLimitRefusalError";
}

const BRIEF_ROUTE_SESSION_ERROR = "unauthorized";

function isErrorRecord(
  errorData: Record<string, unknown> | null | undefined,
): errorData is Record<string, unknown> {
  return Boolean(errorData) && typeof errorData === "object";
}

function readBriefErrorString(
  errorData: Record<string, unknown> | null | undefined,
): string {
  return typeof errorData?.error === "string" ? errorData.error.trim() : "";
}

/** Explicit provider unauthorized — not Sajtmaskin login. */
export function isProviderUnauthorizedCode(
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  return errorData?.code === "unauthorized";
}

/**
 * Bodies from `validateBriefModelForHttp` when OPENAI_API_KEY / ANTHROPIC_API_KEY
 * is missing: `{ error: "Missing … API key", setup: "…_API_KEY…" }` and no
 * `code: "unauthorized"`.
 */
export function isMissingProviderApiKeyBody(
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  if (!isErrorRecord(errorData)) return false;
  const error = readBriefErrorString(errorData);
  if (/^Missing (?:OpenAI|Anthropic) API key$/u.test(error)) return true;
  const setup = typeof errorData.setup === "string" ? errorData.setup : "";
  return /(?:OPENAI|ANTHROPIC)_API_KEY/u.test(setup);
}

/**
 * `/api/ai/brief` login vs provider-key 401. Fail-safe: only known
 * Sajtmaskin-auth contracts open login. Unknown 401 bodies stay on the
 * API-key path so a missing provider key cannot block create behind login.
 *
 * Login: `requiresAuth` / `auth_required`; the route's session body
 * `{ error: "unauthorized" }`; empty/unreadable 401 (stale session).
 * Not login: `validateBriefModelForHttp` missing-key bodies;
 * explicit `{ code: "unauthorized" }`.
 */
export function isBriefRouteAuthRefusal(
  status: number,
  errorData: Record<string, unknown> | null | undefined,
): boolean {
  if (isSajtmaskinAuthRequired(errorData)) return true;
  if (status !== 401) return false;
  if (isProviderUnauthorizedCode(errorData)) return false;
  if (isMissingProviderApiKeyBody(errorData)) return false;
  if (!isErrorRecord(errorData) || Object.keys(errorData).length === 0) return true;
  return readBriefErrorString(errorData) === BRIEF_ROUTE_SESSION_ERROR;
}

export function buildApiErrorMessage(params: {
  response: Response;
  errorData: Record<string, unknown> | null;
  fallbackMessage: string;
}): string {
  const { response, errorData, fallbackMessage } = params;
  const status = response.status;
  // Projekttaket (403 + limitReached): serverns besked säger vad användaren kan göra.
  if (
    errorData?.limitReached === true &&
    typeof errorData.error === "string" &&
    errorData.error.trim()
  ) {
    return errorData.error;
  }
  const code = typeof errorData?.code === "string" ? errorData.code : "";
  const retryAfter = getRetryAfterSeconds(response, errorData);

  if (status === 429 || code === "rate_limit") {
    const suffix = retryAfter ? ` Prova igen om ${retryAfter}s.` : "";
    return `Rate limit: för många förfrågningar.${suffix}`;
  }
  if (status === 402) {
    const serverError =
      (typeof errorData?.error === "string" && errorData.error) ||
      (typeof errorData?.message === "string" && errorData.message) ||
      "";
    if (serverError) return serverError;
    return "Kvoten är slut för AI-tjänsten. Kontrollera plan/billing.";
  }
  if (code === "quota_exceeded") {
    return "Kvoten är slut för AI-tjänsten. Kontrollera plan/billing.";
  }
  if (isSajtmaskinAuthRequired(errorData)) {
    return readAuthRequiredMessage(errorData);
  }
  if (status === 401 || code === "unauthorized") {
    return "API-nyckel saknas eller är ogiltig.";
  }
  if (status === 403 || code === "forbidden") {
    return "Åtkomst nekad av AI-tjänsten (403). Kontrollera behörigheter.";
  }
  if (status === 422 || code === "unprocessable_entity_error") {
    const nestedMsg =
      typeof (errorData?.error as Record<string, unknown>)?.message === "string"
        ? ((errorData!.error as Record<string, unknown>).message as string)
        : typeof errorData?.message === "string"
          ? errorData.message
          : null;
    if (nestedMsg?.toLowerCase().includes("attachment size")) {
      return "Bilagan är för stor (max 3 MB). Försök med en mindre fil.";
    }
    if (looksLikeUnsupportedModelError(nestedMsg)) {
      return `Model ID avvisades av AI-tjänsten: "${nestedMsg}". Byt till en giltig byggmodell (GPT-4.1, GPT-5.3 Codex, GPT-5.4 eller GPT-5.1 Codex Max).`;
    }
    return nestedMsg || "Ogiltigt anrop (422). Kontrollera bilagor och meddelande.";
  }

  const errorText = typeof errorData?.error === "string" ? errorData.error : "";
  const messageText = typeof errorData?.message === "string" ? errorData.message : "";
  // `{ error: "<kod>", message: "<text till kunden>" }`: visa texten, inte koden.
  const directMessage = errorText && messageText && /^[a-z0-9_]+$/.test(errorText)
    ? messageText
    : errorText || messageText;
  if (looksLikeUnsupportedModelError(directMessage)) {
    return `Model ID avvisades av AI-tjänsten: "${directMessage}". Byt till en giltig byggmodell (GPT-4.1, GPT-5.3 Codex, GPT-5.4 eller GPT-5.1 Codex Max).`;
  }

  let message = directMessage || fallbackMessage;
  if (!message.includes("HTTP")) {
    message = `${message} (HTTP ${status})`;
  }
  return message;
}

/**
 * Abort reason when the client gives up a silent build stream. Named
 * AbortError so every abort-shaped check still treats it as the client's own
 * abort; the sender tells it apart to read the build's state instead.
 */
export class StreamStalledError extends Error {
  override name = "AbortError";
  constructor() {
    super("Byggströmmen var tyst för länge");
  }
}

export function isStreamStalled(signal: AbortSignal | null | undefined): boolean {
  return Boolean(signal?.aborted && signal.reason instanceof StreamStalledError);
}

/**
 * Abort reason when the customer presses Avbryt. The server stops the build
 * too, so its order is finished: the same text sent again (Laga always is)
 * orders anew instead of following the stopped build. Leaving the chat aborts
 * without this reason and keeps the order, so coming back reconnects.
 */
export class BuildCancelledError extends Error {
  override name = "AbortError";
  constructor() {
    super("Bygget avbröts");
  }
}

export function isBuildCancelled(signal: AbortSignal | null | undefined): boolean {
  return Boolean(signal?.aborted && signal.reason instanceof BuildCancelledError);
}

/**
 * The build stream closed without a `done` frame and without the server
 * reporting an error. A function the platform killed (its time ceiling, a
 * crash) ends its response like that: the body just stops, with nothing for
 * the browser to report as a network error.
 */
export class StreamEndedEarlyError extends Error {
  constructor() {
    super("Streamen avslutades innan genereringen var klar. Försök igen.");
  }
}

/**
 * The response stream broke on the way, not by our own abort: every error the
 * sender used to report as "Anslutningen bröts" ({@link isNetworkError}), and
 * a body that stopped before `done` ({@link StreamEndedEarlyError}).
 * Browsers report a lost connection as a TypeError (iOS "Load failed" after
 * the page was in the background, Chrome offline or a network change). Once
 * the server accepted the order, its receipt says what the build became.
 */
export function isBrokenStream(error: unknown, signal: AbortSignal | null | undefined): boolean {
  return !signal?.aborted && (isNetworkError(error) || error instanceof StreamEndedEarlyError);
}

/**
 * A 409 from the build lock. The lock may belong to a build that is still
 * ending (its cleanup releases it), so say that nothing started and when to
 * try again instead of only "wait".
 */
export const GENERATION_IN_PROGRESS_MESSAGE =
  "Ett annat bygge pågår eller håller på att avslutas, så det här startade inte. Försök igen om en stund.";

/**
 * User-facing copy when a codegen SSE connection drops (new chat or follow-up). Do not retry via a non-streaming POST.
 * A retry of the same order resends its `x-build-request-id` (`build-request.ts`), so the server opens the build that
 * already started instead of starting a second one: that is why «try again without changing anything» is safe.
 */
export const CREATE_CHAT_CONNECTION_BROKEN_MESSAGE =
  "Anslutningen bröts innan svaret kom fram, så vi vet inte om bygget hann starta. Försök igen utan att ändra " +
  "något: har bygget redan startat öppnas det, annars startar det nu.";

export function isNetworkError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (error instanceof Error) {
    return /network|fetch|connection|reset/i.test(error.message);
  }
  return false;
}

export function isAbortLikeError(error: unknown): boolean {
  if (!error) return false;

  if (error instanceof DOMException) {
    return error.name === "AbortError";
  }

  if (error instanceof Error) {
    return (
      error.name === "AbortError" ||
      /aborted|aborterror|bodystreambuffer was aborted/i.test(error.message)
    );
  }

  if (typeof error === "object" && error !== null) {
    const maybeName = "name" in error ? error.name : null;
    const maybeMessage = "message" in error ? error.message : null;
    return (
      maybeName === "AbortError" ||
      (typeof maybeMessage === "string" &&
        /aborted|aborterror|bodystreambuffer was aborted/i.test(maybeMessage))
    );
  }

  return false;
}

/**
 * Distinguishes a *client-initiated* abort (user pressed stop, route
 * change, hot-reload, etc.) from an abort-shaped error that surfaced
 * because the *server/provider* tore down the stream. We swallow the
 * former silently; we surface the latter as a toast so the user knows
 * the model didn't actually finish.
 *
 * Pass the AbortController whose signal was attached to the original
 * `fetch()`. When that controller's `.aborted` is true at the time of
 * the catch, the abort came from us.
 */
export function isClientInitiatedAbort(
  error: unknown,
  controller: AbortController | null | undefined,
): boolean {
  if (!isAbortLikeError(error)) return false;
  return Boolean(controller?.signal?.aborted);
}

export function buildStreamErrorMessage(errorData: Record<string, unknown> | null): string {
  const code = typeof errorData?.code === "string" ? errorData.code : "";
  const retryAfter = toNumber(errorData?.retryAfter ?? errorData?.retry_after);
  const rawMessage =
    (typeof errorData?.message === "string" && errorData.message) ||
    (typeof errorData?.error === "string" && errorData.error) ||
    "";

  if (code === "rate_limit") {
    const suffix = retryAfter ? ` Prova igen om ${retryAfter}s.` : "";
    return `Rate limit: för många förfrågningar.${suffix}`;
  }
  if (code === "quota_exceeded") {
    return "Kvoten är slut för AI-tjänsten. Kontrollera plan/billing.";
  }
  if (isSajtmaskinAuthRequired(errorData)) {
    return readAuthRequiredMessage(errorData);
  }
  if (code === "unauthorized") {
    return "API-nyckel saknas eller är ogiltig.";
  }
  if (code === "forbidden") {
    return "Åtkomst nekad av AI-tjänsten (403). Kontrollera behörigheter.";
  }
  if (code === "preview_unavailable") {
    return "Preview-version kunde inte fastställas från streamen. Försök igen eller kör reparera preview.";
  }
  if (looksLikeUnsupportedModelError(rawMessage)) {
    return `Model ID avvisades av AI-tjänsten: "${rawMessage}". Byt till en giltig byggmodell (GPT-4.1, GPT-5.3 Codex, GPT-5.4 eller GPT-5.1 Codex Max).`;
  }
  if (rawMessage.toLowerCase().includes("no preview version was generated")) {
    return "Preview-version saknas efter streamen. Försök igen eller kör reparera preview.";
  }
  return rawMessage || "Stream error";
}
