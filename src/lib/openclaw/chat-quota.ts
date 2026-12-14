import { OPENCLAW } from "@/lib/config";
import { consumeRateLimit, getClientId, getClientIp } from "@/lib/rate-limit";
import { expandIpv6 } from "@/lib/ssrf-address";

/**
 * Alina's daily caps (H04, owner decision 2026-12-06). Signed-out visitors may
 * chat, within 30 turns per IP and day and a shared daily cap for all guests
 * together. Signed-in accounts get 300 turns per day. A refusal is a finished
 * Swedish answer for the customer, not an error code.
 *
 * Guest caps fail closed: when the shared counter cannot be read, guests are
 * asked to sign in. The account cap fails open, so a counter outage does not
 * lock out signed-in customers; the per-minute limiter still applies to them.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const OPENCLAW_GUEST_DAY_BUCKET = "openclaw:chat:guest-day";
export const OPENCLAW_GUEST_GLOBAL_BUCKET = "openclaw:chat:guest-global-day";
export const OPENCLAW_ACCOUNT_DAY_BUCKET = "openclaw:chat:account-day";

export const OPENCLAW_GUEST_DAY_COPY =
  "Du har använt dagens gratisfrågor till Alina. Logga in för att fortsätta chatta.";
export const OPENCLAW_GUEST_GLOBAL_COPY =
  "Alina har tagit emot många gästfrågor i dag. Logga in för att fortsätta chatta.";
export const OPENCLAW_GUEST_UNAVAILABLE_COPY =
  "Alina kan inte ta emot gästfrågor just nu. Logga in för att fortsätta chatta, eller försök igen om en stund.";
/** Matches `OPENCLAW_GUEST_MAX_CONTENT_CHARS` in message-validation.ts. */
export const OPENCLAW_GUEST_TOO_LONG_COPY =
  "Som gäst kan du skriva högst 2 000 tecken per meddelande. " +
  "Korta frågan, eller logga in för att fortsätta.";
export const OPENCLAW_ACCOUNT_DAY_COPY =
  "Du har nått dagens gräns för meddelanden till Alina. Försök igen i morgon.";

export type OpenClawTurnAdmission =
  | { ok: true }
  | { ok: false; status: 429 | 503; message: string };

/**
 * Alina in the customer's preparation before the first build (L5c PR N) has
 * two caps of her own, on top of the account's 300 turns: 30 questions per
 * project and day (`alina:preparation:project-day` in rate-limit.ts) and 90
 * per account and day (coordinator decision on PR #2259, F5, until the owner
 * says otherwise), so a new project per question does not reach the 300.
 * Both fail closed: when the shared counter cannot be read, Alina does not
 * answer and the rest of the preparation works on.
 */
export const PREPARATION_ALINA_PROJECT_DAY_BUCKET = "alina:preparation:project-day";
export const PREPARATION_ALINA_ACCOUNT_DAY_BUCKET = "alina:preparation:account-day";
export const PREPARATION_ALINA_ACCOUNT_DAY_CAP = 90;

/** What the customer reads when Alina cannot answer: the rest of the preparation works on. */
export const PREPARATION_ALINA_UNAVAILABLE_COPY = "Alina svarar inte just nu. Du kan bygga från det som är sparat.";
export const PREPARATION_ALINA_PROJECT_DAY_COPY =
  "Ni har ställt dagens frågor till Alina för det här projektet. Du kan bygga från det som är sparat, eller fråga igen i morgon.";
export const PREPARATION_ALINA_ACCOUNT_DAY_COPY =
  "Du har ställt dagens frågor till Alina i förberedelsen. Du kan bygga från det som är sparat, eller fråga igen i morgon.";
/** The per-minute bucket (`openclaw:chat`) in this surface's own words. */
export const PREPARATION_ALINA_MINUTE_COPY = "Du frågar Alina lite för tätt. Vänta en minut och fråga igen.";

export type PreparationAlinaAdmission =
  | { ok: true }
  | {
      ok: false;
      status: 429 | 503;
      message: string;
      code: "alina_unavailable" | "preparation_day_cap" | "preparation_account_day_cap";
    };

/**
 * Count one question to Alina in a project's preparation: the project's day
 * first, so a project at its cap does not also spend the account's.
 */
export async function admitPreparationAlinaTurn(
  projectId: string,
  userId: string,
): Promise<PreparationAlinaAdmission> {
  const unavailable = { ok: false, status: 503, message: PREPARATION_ALINA_UNAVAILABLE_COPY, code: "alina_unavailable" } as const;
  const project = await consumeRateLimit(PREPARATION_ALINA_PROJECT_DAY_BUCKET, `project:${projectId}`, {
    failClosed: true,
  });
  if (project === "unavailable") return unavailable;
  if (project === "limited") {
    return { ok: false, status: 429, message: PREPARATION_ALINA_PROJECT_DAY_COPY, code: "preparation_day_cap" };
  }
  const account = await consumeRateLimit(PREPARATION_ALINA_ACCOUNT_DAY_BUCKET, `user:${userId}`, {
    failClosed: true,
    limits: { maxRequests: PREPARATION_ALINA_ACCOUNT_DAY_CAP, windowMs: DAY_MS },
  });
  if (account === "unavailable") return unavailable;
  if (account === "limited") {
    return { ok: false, status: 429, message: PREPARATION_ALINA_ACCOUNT_DAY_COPY, code: "preparation_account_day_cap" };
  }
  return { ok: true };
}

/**
 * Key for a guest's own daily bucket. An IPv6 visitor usually holds a whole
 * /64 and can pick a new address per request, so IPv6 counts per /64. An
 * IPv4-mapped address (`::ffff:a.b.c.d`) counts as its IPv4. IPv4 and an
 * unknown client keep the plain `ip:` key. Someone with a larger prefix can
 * still spread over many /64s; the shared guest cap bounds that.
 */
export function openClawGuestClientId(request: Request): string {
  const ip = getClientIp(request);
  if (!ip.includes(":")) return `ip:${ip}`;
  const expanded = expandIpv6(ip);
  if (!expanded) return `ip:${ip}`;
  if (expanded.mappedIpv4 && expanded.hextets[5] === 0xffff) return `ip:${expanded.mappedIpv4}`;
  const prefix = expanded.hextets.slice(0, 4).map((hextet) => hextet.toString(16));
  return `ip:${prefix.join(":")}::/64`;
}

/** Count one Alina turn against the caller's daily caps. */
export async function admitOpenClawChatTurn(
  request: Request,
  userId: string | null,
): Promise<OpenClawTurnAdmission> {
  if (userId) {
    const decision = await consumeRateLimit(
      OPENCLAW_ACCOUNT_DAY_BUCKET,
      getClientId(request, { userId }),
    );
    return decision === "limited"
      ? { ok: false, status: 429, message: OPENCLAW_ACCOUNT_DAY_COPY }
      : { ok: true };
  }

  const globalCap = OPENCLAW.guestDailyTurnCap;
  if (globalCap <= 0) return { ok: false, status: 429, message: OPENCLAW_GUEST_GLOBAL_COPY };

  // Per IP first, so one address that hits its own cap stops spending the
  // shared one.
  const perIp = await consumeRateLimit(OPENCLAW_GUEST_DAY_BUCKET, openClawGuestClientId(request), {
    failClosed: true,
  });
  if (perIp === "unavailable") {
    return { ok: false, status: 503, message: OPENCLAW_GUEST_UNAVAILABLE_COPY };
  }
  if (perIp === "limited") return { ok: false, status: 429, message: OPENCLAW_GUEST_DAY_COPY };

  const shared = await consumeRateLimit(OPENCLAW_GUEST_GLOBAL_BUCKET, "guests", {
    failClosed: true,
    limits: { maxRequests: globalCap, windowMs: DAY_MS },
  });
  if (shared === "unavailable") {
    return { ok: false, status: 503, message: OPENCLAW_GUEST_UNAVAILABLE_COPY };
  }
  if (shared === "limited") return { ok: false, status: 429, message: OPENCLAW_GUEST_GLOBAL_COPY };
  return { ok: true };
}
