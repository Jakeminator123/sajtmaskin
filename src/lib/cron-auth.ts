import { timingSafeEqual } from "node:crypto";

function secretsEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

export function isCronRefreshAuthorized(
  req: Request,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const secret = env.CRON_SECRET?.trim();
  // No secret, no access (13A-07, 13B-03). "No VERCEL_ENV" used to mean
  // local and opened the route, but a host other than Vercel lacks it too.
  // Local development does not need the refresh: the registry index fetches
  // on a cache miss. To call it locally, set CRON_SECRET.
  if (!secret) return false;
  const authHeader = req.headers.get("authorization") || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : authHeader;
  const headerSecret = req.headers.get("x-cron-secret") || "";
  return secretsEqual(bearer, secret) || secretsEqual(headerSecret, secret);
}
