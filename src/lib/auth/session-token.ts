/**
 * Regler för sessionens JWT (HS256) som Node-vägen (`auth.ts`) och proxyn
 * (`edge-auth.ts`) delar: längdtak, tre delar, kanonisk signatur, claims och
 * utgång. Signaturen prövas av var och en med sin runtimes tidskonstanta
 * primitiv; allt annat står här, så att de två kontrollerna inte kan glida
 * isär igen (6A-08, 13A-13, 6B-12). Inga importer: filen ska gå i proxyn.
 */

export const MAX_SESSION_TOKEN_CHARS = 8_192;

/** Längden på {@link SessionTokenClaims.pwf} som `auth.ts` skriver. */
export const PASSWORD_FINGERPRINT_CHARS = 22;

export interface SessionTokenClaims {
  userId: string;
  email: string;
  iat: number;
  exp: number;
  /**
   * Fingeravtryck av lösenordshashen (F-03). Prövas bara där användarraden
   * läses (Node-vägen). Saknas i token som utfärdades före fältet.
   */
  pwf?: string;
}

export interface SessionTokenParts {
  /** `header.body`, det som signeras. */
  signingInput: string;
  body: string;
  signature: string;
}

// HMAC-SHA256 ger 32 byte = 43 tecken base64url utan utfyllnad. Sista tecknet
// bär bara 4 bitar, så en kanonisk kodning slutar på ett av de här 16 tecknen.
// Utan kravet skulle proxyns bytejämförelse godta en signatur som Node-vägens
// strängjämförelse nekar.
const CANONICAL_HS256_SIGNATURE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function splitSessionToken(token: string): SessionTokenParts | null {
  if (typeof token !== "string" || token.length > MAX_SESSION_TOKEN_CHARS) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  if (!header || !body || !BASE64URL.test(header) || !BASE64URL.test(body)) return null;
  if (!CANONICAL_HS256_SIGNATURE.test(signature)) return null;
  return { signingInput: `${header}.${body}`, body, signature };
}

export function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  let base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4 !== 0) base64 += "=";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Claims ur en redan signaturprövad kropp, eller null. Kräver `userId`,
 * `email`, heltalen `iat` och `exp`, att `exp` inte ligger före `iat` och att
 * token inte har gått ut.
 */
export function parseSessionClaims(
  body: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionTokenClaims | null {
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(base64UrlToBytes(body)));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const claims = payload as Record<string, unknown>;
  const { userId, email, iat, exp, pwf } = claims;
  if (typeof userId !== "string" || !userId || typeof email !== "string" || !email) return null;
  if (!isNonNegativeInteger(iat) || !isNonNegativeInteger(exp) || exp < iat || exp < nowSeconds) {
    return null;
  }
  if (pwf !== undefined && (typeof pwf !== "string" || pwf.length !== PASSWORD_FINGERPRINT_CHARS)) {
    return null;
  }
  return { userId, email, iat, exp, ...(pwf === undefined ? {} : { pwf }) };
}
