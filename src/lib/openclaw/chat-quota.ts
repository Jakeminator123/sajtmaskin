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
