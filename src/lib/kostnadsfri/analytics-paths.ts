/**
 * Kostnadsfri visit tracking — path conventions.
 *
 * Visits to `/kostnadsfri/<slug>` are already recorded by the global
 * `AnalyticsTracker` into `page_views`. Later steps of the flow are recorded
 * into the same table as synthetic paths so the admin console can show, per
 * slug, how far each invited company got — without a second event table:
 * `verifierad` (password verified) and `skapad` (prompt handoff created after
 * login) server-side; `wizard` (wizard done, Sajtagenten step reached) and
 * `konto` (login/register wall shown) client-reported. Quick demo events
 * have separate server-authored counters.
 *
 * Client-safe: no Node imports (the flow page bundles this file).
 */

export const KOSTNADSFRI_PATH_PREFIX = "/kostnadsfri/";

/** Invite-only offer page. Sibling of the slug prefix, not a funnel path. */
export const KOSTNADSFRI_INFORMATION_PATH = "/kostnadsfri-information";

export const QUICK_EVENT_METRIC = {
  snabbvisning: "views",
  demokonto: "accounts",
  nedladdning: "downloads",
  demoonskemal: "requests",
  demoandring: "edits",
  demofel: "errors",
} as const;

export type KostnadsfriQuickEvent = keyof typeof QUICK_EVENT_METRIC;
export type KostnadsfriQuickStats = Record<(typeof QUICK_EVENT_METRIC)[KostnadsfriQuickEvent], number>;
export type QuickMailStatus = "confirmed" | "reported" | "unattributed";
export type QuickMailCorrelation = {
  messageId: string;
  variant: "text" | "animated" | null;
  status: "reported" | "confirmed";
};

const MAIL_ID = /^[0-9a-f]{32}$/i;

export function quickMailCorrelationReferrer(mailId: string | null, variant: string | null): string | undefined {
  if (!mailId || mailId.length !== 32 || !MAIL_ID.test(mailId)) return undefined;
  const segment = variant === "text" || variant === "rent" ? "rent" : variant === "animated" ? "animated" : "okand";
  return `kostnadsfri-klick/${segment}/${mailId.toLowerCase()}`;
}

export function readQuickMailCorrelation(referrer: string | null, acceptedVariant: string | null): QuickMailCorrelation | null {
  if (!referrer) return null;
  const [source, variant, messageId, ...rest] = referrer.split("/");
  if (rest.length || !messageId || messageId.length !== 32 || !MAIL_ID.test(messageId)) return null;
  const isClick = source === "kostnadsfri-klick" && (variant === "rent" || variant === "animated" || variant === "okand");
  const isLegacy = source === "kostnadsfri-mail" && (variant === "text" || variant === "animated");
  if (!isClick && !isLegacy) return null;
  if (acceptedVariant === "text" || acceptedVariant === "animated") {
    return { messageId: messageId.toLowerCase(), variant: acceptedVariant, status: "confirmed" };
  }
  return {
    messageId: messageId.toLowerCase(),
    variant: variant === "okand" ? null : variant === "animated" ? "animated" : "text",
    status: "reported",
  };
}

export const EMPTY_QUICK_STATS: Readonly<KostnadsfriQuickStats> = {
  views: 0, accounts: 0, downloads: 0, requests: 0, edits: 0, errors: 0,
};

export type KostnadsfriAnalyticsEvent =
  | "besok" | "verifierad" | "wizard" | "konto" | "skapad" | KostnadsfriQuickEvent;

/** How a `/kostnadsfri/<slug>` visit relates to the send register. */
export type KostnadsfriSlugKind = "utskick" | "ej_utskick" | "skrap";

export function isQuickEvent(segment: string): segment is KostnadsfriQuickEvent {
  return Object.hasOwn(QUICK_EVENT_METRIC, segment);
}

/** Same shape the dash lookup accepts: lowercase company slugs, not arbitrary tokens. */
const INVITE_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const INVITE_SLUG_MAX = 120;

export function isInviteSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= INVITE_SLUG_MAX && INVITE_SLUG_RE.test(slug);
}

/**
 * `utskick` — giltig slug som finns i registret (sparad rad).
 * `ej_utskick` — giltig slug men aldrig sparad.
 * `skrap` — versaler, base64 eller annat som generateSlug inte kan ge.
 */
export function classifyKostnadsfriSlug(slug: string, registered: boolean): KostnadsfriSlugKind {
  if (!isInviteSlug(slug)) return "skrap";
  return registered ? "utskick" : "ej_utskick";
}

/** Path of the landing page itself — what the analytics tracker records. */
export function kostnadsfriVisitPath(slug: string): string {
  return `${KOSTNADSFRI_PATH_PREFIX}${slug}`;
}

/** Synthetic path for a funnel step, e.g. `/kostnadsfri/ikea-ab/verifierad`. */
export function kostnadsfriEventPath(
  slug: string,
  event: Exclude<KostnadsfriAnalyticsEvent, "besok">,
): string {
  return `${KOSTNADSFRI_PATH_PREFIX}${slug}/${event}`;
}

/**
 * `verifierad` is written only by the verify route after a correct password,
 * `skapad` only by `POST /api/prompts` when the handoff row is created. A
 * browser beacon (or the page-view tracker on a 404 at that URL) must never
 * record them, or the admin funnel could be forged by anyone who knows the
 * path convention. `besok`, `wizard` and `konto` are client-reported like every
 * other page view: diagnostics that can be inflated, so they must never gate
 * anything.
 */
export function isServerOnlyKostnadsfriPath(path: string): boolean {
  if (parseKostnadsfriStepPath(path)) return true;
  const event = parseKostnadsfriAnalyticsPath(path)?.event;
  return event !== undefined && event !== "besok" && event !== "wizard" && event !== "konto";
}

/**
 * Steps of the direct-link flow with Alina. Server-only: the demo route writes
 * `alina`, the question outcomes and `bygge`; the build route writes
 * `byggstart` once it has taken the first build (`recordQuickStartReceived`).
 * They live beside the quick events on purpose, outside
 * `KostnadsfriAnalyticsEvent`, so the admin funnel types and the register
 * shape do not move until the read side counts them.
 */
export const KOSTNADSFRI_STEP_EVENTS = [
  "alina",
  "fraga1-besvarad",
  "fraga1-hoppad",
  "fraga2-besvarad",
  "fraga2-hoppad",
  "fraga3-besvarad",
  "fraga3-hoppad",
  "bygge",
  "byggstart",
] as const;

export type KostnadsfriStepEvent = (typeof KOSTNADSFRI_STEP_EVENTS)[number];

const STEP_EVENT_SET: ReadonlySet<string> = new Set(KOSTNADSFRI_STEP_EVENTS);

export function isKostnadsfriStepEvent(segment: string): segment is KostnadsfriStepEvent {
  return STEP_EVENT_SET.has(segment);
}

/** Synthetic path for a direct-link step, e.g. `/kostnadsfri/ikea-ab/bygge`. */
export function kostnadsfriStepEventPath(slug: string, event: KostnadsfriStepEvent): string {
  return `${KOSTNADSFRI_PATH_PREFIX}${slug}/${event}`;
}

/** Reverse of `kostnadsfriStepEventPath`; `null` for every other path. */
export function parseKostnadsfriStepPath(
  path: string,
): { slug: string; event: KostnadsfriStepEvent } | null {
  if (!path.startsWith(KOSTNADSFRI_PATH_PREFIX)) return null;
  const rest = path.slice(KOSTNADSFRI_PATH_PREFIX.length).replace(/\/+$/, "");
  const [slug, segment, ...deeper] = rest.split("/");
  if (!slug || !segment || deeper.length > 0 || !isKostnadsfriStepEvent(segment)) return null;
  return { slug, event: segment };
}

export function alinaQuestionStepEvent(
  position: 1 | 2 | 3,
  outcome: "besvarad" | "hoppad",
): KostnadsfriStepEvent {
  return `fraga${position}-${outcome}`;
}

/**
 * Reverse of the two builders above. Returns `null` for anything that is not a
 * kostnadsfri path, including deeper or unknown sub-paths.
 */
export function parseKostnadsfriAnalyticsPath(
  path: string,
): { slug: string; event: KostnadsfriAnalyticsEvent } | null {
  if (!path.startsWith(KOSTNADSFRI_PATH_PREFIX)) return null;
  const rest = path.slice(KOSTNADSFRI_PATH_PREFIX.length).replace(/\/+$/, "");
  if (!rest) return null;

  const [slug, segment, ...deeper] = rest.split("/");
  if (!slug || deeper.length > 0) return null;
  if (segment === undefined || segment === "") return { slug, event: "besok" };
  if (segment === "verifierad" || segment === "wizard" || segment === "konto" || segment === "skapad" || isQuickEvent(segment)) {
    return { slug, event: segment };
  }
  return null;
}
