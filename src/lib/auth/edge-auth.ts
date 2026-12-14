/**
 * JWT verification and admin check for the proxy.
 *
 * Uses Web Crypto (globalThis.crypto.subtle), like the rest of the proxy's
 * import graph. Structure, claims, expiry and the length cap come from
 * `session-token.ts`, shared with the Node path in `auth.ts`, so the two
 * checks accept exactly the same tokens (6A-08, 13A-13, 6B-12).
 *
 * The password fingerprint (`pwf`, F-03) is not checked here: the proxy
 * never reads the user row. Every route that serves account data goes
 * through `getCurrentUser`, which does. The one surface gated only here is
 * Alina's private presenter assets (static video files): a token from before
 * a password change still opens them until it expires.
 */

import { getAuthTokenFromRequest } from "@/lib/auth/host-cookies";
import {
  base64UrlToBytes,
  parseSessionClaims,
  splitSessionToken,
  type SessionTokenClaims,
} from "@/lib/auth/session-token";

async function importHmacVerifyKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

/**
 * Verify a HS256 JWT and return the claims, or null on failure.
 * `crypto.subtle.verify` compares the MAC in constant time; the old string
 * comparison (`!==`) did not.
 */
export async function verifyTokenEdge(
  token: string,
  jwtSecret: string,
): Promise<SessionTokenClaims | null> {
  try {
    if (!jwtSecret) return null;
    const parts = splitSessionToken(token);
    if (!parts) return null;

    const key = await importHmacVerifyKey(jwtSecret);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlToBytes(parts.signature),
      new TextEncoder().encode(parts.signingInput),
    );
    if (!valid) return null;

    return parseSessionClaims(parts.body);
  } catch {
    return null;
  }
}

/**
 * Extract the JWT token string from a request's cookies or Authorization header.
 */
export function getTokenFromRequestEdge(request: Request): string | null {
  return getAuthTokenFromRequest(request);
}

/**
 * Check if an email belongs to an admin.
 *
 * Reads ADMIN_EMAILS (comma-separated), SUPERADMIN_EMAIL, and TEST_USER_EMAIL
 * directly from process.env. TEST_USER_EMAIL is local-only (F-25): ignored on
 * Vercel preview and production, the same rule as `isLocalOnlyTestUserIgnored`
 * in env.ts, inlined so the proxy does not import the env schema.
 */
export function isAdminEmailEdge(email: string): boolean {
  const lower = email.toLowerCase();

  const adminEmails = (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  if (adminEmails.includes(lower)) return true;

  const superadmin = (process.env.SUPERADMIN_EMAIL || "").trim().toLowerCase();
  if (superadmin && lower === superadmin) return true;

  const vercelEnv = process.env.VERCEL_ENV?.trim().toLowerCase();
  if (vercelEnv === "preview" || vercelEnv === "production") return false;

  const testUser = (process.env.TEST_USER_EMAIL || "").trim().toLowerCase();
  if (testUser && lower === testUser) return true;

  return false;
}
