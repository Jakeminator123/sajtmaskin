/**
 * The campaign page's pass for Alina's voice (H30 PR B, owner decision
 * 2026-12-07). The visitor on the campaign mail's link is anonymous until
 * «Bygg vår sajt», so the page's state call (`/api/kostnadsfri/<slug>/demo`)
 * gives a signed, short-lived cookie when `ALINA_AVATAR_AUDIENCE` includes
 * `campaign`. With it the scene's private files open (`src/proxy.ts`) and
 * `/api/alina/*` speaks only that page's own script, charged to that page's
 * daily cap.
 *
 * Value: `<base64url(JSON {slug, exp})>.<base64url(HMAC-SHA256)>`, signed over
 * `"alina-campaign-pass-v1:" + encoded` with `JWT_SECRET` (the proxy's rule:
 * outside production a fixed development secret, in production without a
 * secret no pass is issued or accepted). `exp` is in seconds.
 *
 * Edge-safe: Web Crypto only, no `node:` imports and no `@/lib/env` or
 * `@/lib/config`, because the proxy reads it.
 */
import { isInviteSlug } from "@/lib/kostnadsfri/analytics-paths";
import { alinaAudience } from "./alina-audience";

export const ALINA_CAMPAIGN_PASS_COOKIE = "sajtmaskin_alina_campaign";
/** Two hours, in seconds (the cookie's `maxAge` and the pass's lifetime). */
export const ALINA_CAMPAIGN_PASS_MAX_AGE = 2 * 60 * 60;

const CONTEXT = "alina-campaign-pass-v1:";
const MAX_CHARS = 512;

/** A visitor on the campaign mail's page: speech is owned by `campaign-<slug>`. */
export type AlinaCampaignVisitor = { kind: "campaign"; slug: string };

function passSecret(): string | null {
  return process.env.JWT_SECRET || (process.env.NODE_ENV === "production" ? null : "dev-secret-do-not-use-in-prod");
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  let base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) base64 += "=";
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" },
    false, ["sign", "verify"]);
}

/** A pass for the page `slug`, valid two hours from `now` (ms). Null without a usable secret or slug. */
export async function createAlinaCampaignPass(slug: string, now = Date.now()): Promise<string | null> {
  const secret = passSecret();
  if (!secret || !isInviteSlug(slug)) return null;
  const exp = Math.floor(now / 1000) + ALINA_CAMPAIGN_PASS_MAX_AGE;
  const encoded = encodeBase64Url(new TextEncoder().encode(JSON.stringify({ slug, exp })));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(CONTEXT + encoded));
  return `${encoded}.${encodeBase64Url(new Uint8Array(signature))}`;
}

/** The page a valid, unexpired pass belongs to, or null. The signature is checked by `crypto.subtle.verify`. */
export async function readAlinaCampaignPass(
  value: string | null | undefined,
  now = Date.now(),
): Promise<{ slug: string } | null> {
  const secret = passSecret();
  if (!secret || typeof value !== "string" || value.length > MAX_CHARS) return null;
  const [encoded, signed, extra] = value.split(".");
  if (!encoded || !signed || extra !== undefined) return null;
  const signature = decodeBase64Url(signed);
  if (!signature) return null;
  try {
    const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret), signature as BufferSource,
      new TextEncoder().encode(CONTEXT + encoded));
    if (!valid) return null;
    const bytes = decodeBase64Url(encoded);
    if (!bytes) return null;
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { slug?: unknown; exp?: unknown } | null;
    if (!payload || typeof payload.slug !== "string" || !isInviteSlug(payload.slug)) return null;
    if (typeof payload.exp !== "number" || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(now / 1000)) return null;
    return { slug: payload.slug };
  } catch {
    return null;
  }
}

/**
 * The campaign visitor behind a request: only when the audience includes
 * `campaign` and the request carries a valid pass. The owner always comes from
 * the signed slug, never from the client.
 */
export async function alinaCampaignVisitor(request: {
  cookies: { get(name: string): { value: string } | undefined };
}): Promise<AlinaCampaignVisitor | null> {
  if (!alinaAudience().campaign) return null;
  const pass = await readAlinaCampaignPass(request.cookies.get(ALINA_CAMPAIGN_PASS_COOKIE)?.value);
  return pass ? { kind: "campaign", slug: pass.slug } : null;
}
