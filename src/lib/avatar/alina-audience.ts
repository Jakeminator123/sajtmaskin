/**
 * Who gets Alina's talking avatar from the hosted talserver (H30, owner
 * decision 2026-12-07). `ALINA_AVATAR_AUDIENCE` is a comma list:
 *
 * - `admin` (default): administrators only, as before H30.
 * - `accounts`: every signed-in account, including the campaign's unsaved
 *   account. Anonymous visitors keep plain text.
 * - `campaign`: the visitor on the campaign mail's link (`/q/<token>`, H30
 *   PR B) gets Alina's spoken greeting and questions there. It admits no
 *   account by itself: it lets the page's signed pass (`alina-campaign-pass.ts`)
 *   speak the page's own script, within the page's own daily cap.
 *
 * Administrators are always included. An unknown value is ignored, so a typo
 * keeps the avatar closed rather than open. No server imports: `src/proxy.ts`
 * reads this for the scene's private files.
 */
import type { NextRequest } from "next/server";

export type AlinaAudience = { accounts: boolean; campaign: boolean };

/**
 * What a customer sees for every refusal or talserver error: never the
 * director's texts about RunPod, payment status or the emergency brake.
 */
export const ALINA_VOICE_UNAVAILABLE_COPY =
  "Alinas röst är inte tillgänglig just nu. Hon svarar som vanligt i text.";

export function parseAlinaAudience(raw: string | null | undefined): AlinaAudience {
  const values = (raw ?? "").split(",").map((value) => value.trim().toLowerCase());
  return { accounts: values.includes("accounts"), campaign: values.includes("campaign") };
}

export function alinaAudience(): AlinaAudience {
  return parseAlinaAudience(process.env.ALINA_AVATAR_AUDIENCE);
}

/** Signed-in accounts only: `campaign` never admits an account (H30 PR B). */
export function alinaAudienceAdmits(
  audience: AlinaAudience,
  visitor: { signedIn: boolean; admin: boolean },
): boolean {
  return visitor.admin || (visitor.signedIn && audience.accounts);
}

/**
 * A browser write must come from this site. `forwardAlina` checks it, and the
 * speech route checks it before a customer's reply is charged (H30).
 */
export function alinaSameOrigin(request: NextRequest): boolean {
  const origin = request.nextUrl.protocol + "//" + (request.headers.get("host") ?? request.nextUrl.host);
  return request.method !== "POST" || request.headers.get("origin") === origin;
}
