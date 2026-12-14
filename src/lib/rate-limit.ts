import { Ratelimit } from "@upstash/ratelimit";
import { Redis } from "@upstash/redis";
import { REDIS_KEY_PREFIX } from "./config";
import {
  noteRedisFailure,
  REDIS_QUOTA_BREAKER_MS,
  redisBreakerOpen,
  redisFailureReason,
  shouldLogRedisFailure,
} from "./redis-quota-breaker";

const _resolvedRestUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const _resolvedRestToken =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
const _redisNamespace = REDIS_KEY_PREFIX.replace(/:$/, "");

// Texten följer vad `getLimiter` gör (10A-06): utan delad räknare räknar
// produktionen bara i minnet med uttryckligt tillstånd; annars svarar
// `withRateLimit` 503 och `consumeRateLimit` följer sin `failClosed`.
if (process.env.NODE_ENV === "production" && !_resolvedRestUrl) {
  console.warn(
    isTruthyEnv(process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD)
      ? "[RateLimit] WARNING: Using in-memory rate limiting in production (SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD). This is unreliable in serverless. Set UPSTASH_REDIS_REST_URL (or KV_REST_API_URL via Vercel integration)."
      : "[RateLimit] WARNING: No shared rate-limit store in production: withRateLimit routes answer 503, consumeRateLimit follows failClosed. Set UPSTASH_REDIS_REST_URL (or KV_REST_API_URL via Vercel integration).",
  );
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const rateLimitStore = new Map<string, RateLimitEntry>();
const MEMORY_STORE_CLEANUP_INTERVAL = 128;
let memoryStoreOperations = 0;

interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

export const RATE_LIMITS: Record<string, RateLimitConfig> = {
  "auth:register": { maxRequests: 5, windowMs: 15 * 60 * 1000 },
  "auth:login": { maxRequests: 20, windowMs: 15 * 60 * 1000 },
  "auth:admin-handoff": { maxRequests: 10, windowMs: 60 * 1000 },
  "auth:resend-verification": { maxRequests: 6, windowMs: 60 * 60 * 1000 },
  // "Glömt lösenord?": begäran mejlar, så snålare per IP. Kontot har dessutom
  // egen cooldown i password-reset-tjänsten (skyddar mot mejlbomb via flera IP).
  "auth:password-reset-request": { maxRequests: 5, windowMs: 60 * 60 * 1000 },
  "auth:password-reset": { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  // The invitation password logs into the page's campaign account, so it is a
  // credential: durable per-IP bucket across instances.
  "kostnadsfri:verify": { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  "kostnadsfri:demo": { maxRequests: 45, windowMs: 60 * 1000 },
  // Trattloggen (2026-12-08): förslagssidan och byggaren skickar händelser i
  // små omgångar. Egen bucket, så att statistiken aldrig tar demo-routens
  // budget (bygget) eller tvärtom.
  "kostnadsfri:steg": { maxRequests: 60, windowMs: 60 * 1000 },
  "kostnadsfri:claim": { maxRequests: 10, windowMs: 15 * 60 * 1000 },
  "contact:submit": { maxRequests: 10, windowMs: 10 * 60 * 1000 },
  "audit:create": { maxRequests: 4, windowMs: 10 * 60 * 1000 },
  // Cheap abuse guard. The delivered-report quota is owned separately by
  // public-analys-quota so failed/duplicate runs do not spend the daily use.
  "analys:public:attempt": { maxRequests: 3, windowMs: 10 * 60 * 1000 },
  "analyze:website": { maxRequests: 10, windowMs: 60 * 1000 },
  "analyze:presentation": { maxRequests: 8, windowMs: 60 * 1000 },
  "wizard:quick-scrape": { maxRequests: 20, windowMs: 60 * 1000 },
  "analytics:pageview": { maxRequests: 60, windowMs: 60 * 1000 },
  "kostnadsfri:unsubscribe": { maxRequests: 30, windowMs: 60 * 60 * 1000 },
  "media:upload": { maxRequests: 20, windowMs: 60 * 1000 },
  "media:upload-url": { maxRequests: 12, windowMs: 60 * 1000 },
  "media:video-generation": { maxRequests: 12, windowMs: 60 * 1000 },
  "media:image-generation": { maxRequests: 12, windowMs: 60 * 1000 },
  "unsplash:search": { maxRequests: 30, windowMs: 60 * 1000 },
  "unsplash:download": { maxRequests: 60, windowMs: 60 * 1000 },
  "audio:transcribe": { maxRequests: 10, windowMs: 60 * 1000 },
  "text:extract": { maxRequests: 20, windowMs: 60 * 1000 },
  "text:analyze": { maxRequests: 20, windowMs: 60 * 1000 },
  "openclaw:chat": { maxRequests: 20, windowMs: 60 * 1000 },
  // H04 (ägarbeslut 2026-12-06): Alinas dygnstak per gäst-IP och per konto.
  // Gästernas gemensamma dygnstak ställs i `OPENCLAW.guestDailyTurnCap`.
  "openclaw:chat:guest-day": { maxRequests: 30, windowMs: 24 * 60 * 60 * 1000 },
  "openclaw:chat:account-day": { maxRequests: 300, windowMs: 24 * 60 * 60 * 1000 },
  // L5c PR N (samordnarens beslut 2026-12-14): Alinas frågor i förberedelsen
  // före första bygget, per projekt och dygn, utöver kontots dygnstak ovan.
  // Stängt vid lagringsfel; kontotaket för förberedelsen (90) står i chat-quota.ts.
  "alina:preparation:project-day": { maxRequests: 30, windowMs: 24 * 60 * 60 * 1000 },
  "openclaw:source-page": { maxRequests: 8, windowMs: 60 * 1000 },
  "openclaw:read-task": { maxRequests: 6, windowMs: 60 * 60 * 1000 },
  // ALINABILD: Alinas egna sidbilder har en egen bucket, så att de aldrig tar
  // kundens bilagor och granskningar ur `openclaw:read-task`.
  "openclaw:page-view": { maxRequests: 20, windowMs: 60 * 60 * 1000 },
  // B1: Alinas egna webbsökningar (betalt OpenAI-anrop), utöver taket per kundfråga.
  "openclaw:agent-web-search": { maxRequests: 10, windowMs: 60 * 60 * 1000 },
  "openclaw:tips": { maxRequests: 20, windowMs: 60 * 1000 },
  // Sajtagentens beständiga historik i buildern: en läsning per chattbyte och
  // en skrivning per avslutad tur, så bucketen är rymligare än chat-routen.
  "openclaw:agent-messages": { maxRequests: 60, windowMs: 60 * 1000 },
  // OC_DEBUG Mode B bug-hunt: each call drives real generation/repair for up to
  // maxDuration, so a tight bucket caps runaway cost/load even if the operator
  // token leaks. Without an explicit entry it would inherit the 90/min default.
  "openclaw:debug-run": { maxRequests: 6, windowMs: 60 * 1000 },
  "did:chat": { maxRequests: 20, windowMs: 60 * 1000 },
  "template:init": { maxRequests: 10, windowMs: 60 * 1000 },
  "domains:suggest": { maxRequests: 15, windowMs: 60 * 1000 },
  "domains:save": { maxRequests: 15, windowMs: 60 * 1000 },
  "domains:link": { maxRequests: 10, windowMs: 60 * 1000 },
  "domains:verify": { maxRequests: 15, windowMs: 60 * 1000 },
  "domains:check": { maxRequests: 20, windowMs: 60 * 1000 },
  // Every accepted POST reserves a domain name and creates a Stripe session,
  // so a loose bucket would let one client park a lot of names at once.
  "domains:purchase": { maxRequests: 8, windowMs: 60 * 1000 },
  "domains:whois": { maxRequests: 30, windowMs: 60 * 1000 },
  "download:create": { maxRequests: 10, windowMs: 60 * 1000 },
  "chat:create": { maxRequests: 15, windowMs: 60 * 1000 },
  "message:send": { maxRequests: 30, windowMs: 60 * 1000 },
  // Avbryt (H24): ett stopp för en order som servern inte hunnit anta lämnar
  // en gravsten i kvittotabellen. Bucketen följer message:send, så ett stopp
  // per skickad order alltid ryms, och räknas per konto.
  "build:stop": { maxRequests: 30, windowMs: 60 * 1000 },
  "deployment:create": { maxRequests: 8, windowMs: 60 * 1000 },
  // A3: manuell "Publicera om med fix" — driver en riktig LLM-repair-loop, så
  // håll den tight (i linje med engine:repair) för att kapa runaway-kostnad.
  "deployment:repair": { maxRequests: 6, windowMs: 60 * 1000 },
  "blob:export": { maxRequests: 8, windowMs: 60 * 1000 },
  "ai:chat": { maxRequests: 30, windowMs: 60 * 1000 },
  "ai:brief": { maxRequests: 30, windowMs: 60 * 1000 },
  "ai:prompt-assist": { maxRequests: 20, windowMs: 60 * 1000 },
  // Community item hydrate: returns full registry JSON (incl. Pro sources via
  // the shared SHADCNBLOCKS_API_KEY). Cap per authenticated user — the
  // item route must pass verified (non-guest) userId into withRateLimit.
  "shadcn:community-item": { maxRequests: 30, windowMs: 60 * 1000 },
  // Community index is metadata-only (files stripped) but still hits upstream
  // on cold cache — keep below the generic read bucket.
  "shadcn:community-index": { maxRequests: 60, windowMs: 60 * 1000 },
  // Komponentförslag: ren läsning utan modellanrop, men kan slå mot registren
  // vid kall cache.
  "registry:proposals": { maxRequests: 30, windowMs: 60 * 1000 },
  "figma:preview": { maxRequests: 20, windowMs: 60 * 1000 },
  "github:export": { maxRequests: 8, windowMs: 60 * 1000 },
  "fetch:html": { maxRequests: 12, windowMs: 60 * 1000 },
  "inspector:capture": { maxRequests: 12, windowMs: 60 * 1000 },
  // Launches serverless Chromium (up to 60s) — must stay far below default.
  "projects:thumbnail": { maxRequests: 4, windowMs: 60 * 1000 },
  "inspector:element-map": { maxRequests: 20, windowMs: 60 * 1000 },
  "inspector:ai-match": { maxRequests: 10, windowMs: 60 * 1000 },
  read: { maxRequests: 150, windowMs: 60 * 1000 },
  default: { maxRequests: 90, windowMs: 60 * 1000 },
  "preview-session:create": { maxRequests: 15, windowMs: 60 * 1000 },
  // Effektbrytaren: varje sparad ändring utan levande förhandsvisning startar
  // en session, så bucketen följer preview-session:create.
  "site-effects:apply": { maxRequests: 15, windowMs: 60 * 1000 },
  "preview-session:status": { maxRequests: 60, windowMs: 60 * 1000 },
  "preview-session:heartbeat": { maxRequests: 120, windowMs: 60 * 1000 },
  "preview-session:hibernate": { maxRequests: 60, windowMs: 60 * 1000 },
  "preview-session:destroy": { maxRequests: 30, windowMs: 60 * 1000 },
  "csp:report": { maxRequests: 100, windowMs: 60 * 1000 },
  // v0 Platform API - separate limit to track v0 usage specifically
  "v0:generate": { maxRequests: 20, windowMs: 60 * 1000 },
  "v0:stream": { maxRequests: 30, windowMs: 60 * 1000 },
  // B1.4 — distinct buckets per route so a tight repair-loop on one chat
  // doesn't exhaust the budget for unrelated polls (deployment status,
  // readiness, etc.) on another chat.
  "v0:deployments-list": { maxRequests: 60, windowMs: 60 * 1000 },
  "v0:deployments-single": { maxRequests: 60, windowMs: 60 * 1000 },
  "v0:deployments-events": { maxRequests: 60, windowMs: 60 * 1000 },
  "engine:quality-gate": { maxRequests: 12, windowMs: 60 * 1000 },
  "engine:repair": { maxRequests: 12, windowMs: 60 * 1000 },
  "engine:postchecks:request": { maxRequests: 60, windowMs: 60 * 1000 },
  "engine:postchecks": { maxRequests: 2, windowMs: 60 * 1000 },
  "engine:readiness": { maxRequests: 60, windowMs: 60 * 1000 },
  // Polled by `useVersionStatus` (default 4s while a version is non-terminal).
  // 60/min matches engine:readiness — same client cadence pattern.
  "engine:version-status": { maxRequests: 60, windowMs: 60 * 1000 },
  "engine:product-postcheck": { maxRequests: 12, windowMs: 60 * 1000 },
  "preferences:get": { maxRequests: 60, windowMs: 60 * 1000 },
  "preferences:patch": { maxRequests: 20, windowMs: 60 * 1000 },
};

let _cachedRedis: Redis | null = null;
let _cachedRedisConfigKey: string | null = null;
const _cachedLimiters = new Map<string, Ratelimit>();

function isTruthyEnv(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === "production";
}

function allowMemoryRateLimitFallback(): boolean {
  return (
    !isProductionRuntime() || isTruthyEnv(process.env.SAJTMASKIN_RATE_LIMIT_ALLOW_MEMORY_IN_PROD)
  );
}

function trustForwardedForHeader(): boolean {
  return !isProductionRuntime() || isTruthyEnv(process.env.SAJTMASKIN_TRUST_X_FORWARDED_FOR);
}

function resolveRedisCredentials(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) return null;
  return { url, token };
}

function getRedis(): { redis: Redis; cacheKey: string } | null {
  const creds = resolveRedisCredentials();
  if (!creds) {
    _cachedRedis = null;
    _cachedRedisConfigKey = null;
    return null;
  }

  const cacheKey = `${creds.url}:${creds.token}`;
  if (_cachedRedis && _cachedRedisConfigKey === cacheKey) {
    return { redis: _cachedRedis, cacheKey };
  }

  _cachedRedis = new Redis({ url: creds.url, token: creds.token });
  _cachedRedisConfigKey = cacheKey;
  return { redis: _cachedRedis, cacheKey };
}

function getLimiter(
  endpoint: string,
  limits: RateLimitConfig,
  timeoutMs?: number,
): { mode: "upstash"; limiter: Ratelimit } | { mode: "memory" } | { mode: "unconfigured" } {
  const redisConnection = getRedis();
  if (!redisConnection) {
    return allowMemoryRateLimitFallback() ? { mode: "memory" } : { mode: "unconfigured" };
  }

  const key = `${redisConnection.cacheKey}:${endpoint}:${limits.maxRequests}:${limits.windowMs}:${timeoutMs ?? "default"}`;
  const cached = _cachedLimiters.get(key);
  if (cached) return { mode: "upstash", limiter: cached };

  const limiter = new Ratelimit({
    redis: redisConnection.redis,
    limiter: Ratelimit.fixedWindow(
      limits.maxRequests,
      `${Math.max(1, Math.floor(limits.windowMs / 1000))} s`,
    ),
    prefix: `sajtmaskin:${_redisNamespace}:ratelimit:${endpoint}`,
    ...(timeoutMs ? { timeout: timeoutMs } : {}),
  });
  _cachedLimiters.set(key, limiter);
  return { mode: "upstash", limiter };
}

/**
 * The caller's address as the platform reports it, or "unknown". `x-real-ip`
 * wins; `x-forwarded-for` is read only outside production or with
 * SAJTMASKIN_TRUST_X_FORWARDED_FOR.
 */
export function getClientIp(request: Request): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  const forwardedIp = trustForwardedForHeader()
    ? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    : null;
  return realIp || forwardedIp || "unknown";
}

/**
 * Rate-limit identity. Only a VERIFIED user id may override the IP key —
 * guest/session identifiers are client-controlled (cookie / x-session-id
 * header) and would let callers rotate themselves into fresh buckets.
 */
export function getClientId(request: Request, identity?: { userId?: string }): string {
  const userId = identity?.userId?.trim();
  if (userId) return `user:${userId}`;
  return `ip:${getClientIp(request)}`;
}

export function checkRateLimit(
  clientId: string,
  endpoint: string,
  config?: RateLimitConfig,
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const key = `${clientId}:${endpoint}`;
  const limits = config || RATE_LIMITS[endpoint] || RATE_LIMITS["default"];

  memoryStoreOperations += 1;
  if (memoryStoreOperations >= MEMORY_STORE_CLEANUP_INTERVAL) {
    memoryStoreOperations = 0;
    cleanupExpiredEntries(now);
  }

  const entry = rateLimitStore.get(key);

  if (!entry || entry.resetAt <= now) {
    const newEntry: RateLimitEntry = {
      count: 1,
      resetAt: now + limits.windowMs,
    };
    rateLimitStore.set(key, newEntry);

    return {
      allowed: true,
      remaining: limits.maxRequests - 1,
      resetAt: newEntry.resetAt,
    };
  }

  if (entry.count >= limits.maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      resetAt: entry.resetAt,
    };
  }

  entry.count++;
  rateLimitStore.set(key, entry);

  return {
    allowed: true,
    remaining: limits.maxRequests - entry.count,
    resetAt: entry.resetAt,
  };
}

function cleanupExpiredEntries(now: number): void {
  for (const [key, entry] of rateLimitStore.entries()) {
    if (entry.resetAt <= now) {
      rateLimitStore.delete(key);
    }
  }
}

/** @internal Test-only visibility for deterministic memory-store cleanup. */
export function resetMemoryRateLimitStoreForTests(): void {
  rateLimitStore.clear();
  memoryStoreOperations = 0;
}

/** @internal Test-only visibility for deterministic memory-store cleanup. */
export function memoryRateLimitEntryCountForTests(): number {
  return rateLimitStore.size;
}

export type RateLimitDecision = "allowed" | "limited" | "unavailable";

/**
 * Consume one request from a named bucket and return the decision, for callers
 * that word their own refusal (a daily quota, say). Same Upstash buckets and dev
 * memory fallback as `withRateLimit`.
 *
 * With `failClosed`, every case where the shared counter cannot be read answers
 * "unavailable": Upstash missing, failing or timing out, and the production
 * memory override too, since a per-instance counter caps nothing on serverless.
 * Without it, storage trouble admits the request.
 */
export async function consumeRateLimit(
  endpoint: string,
  clientId: string,
  options?: { limits?: RateLimitConfig; failClosed?: boolean },
): Promise<RateLimitDecision> {
  const limits = options?.limits ?? RATE_LIMITS[endpoint] ?? RATE_LIMITS["default"];
  const failClosed = options?.failClosed === true;
  const storageTrouble: RateLimitDecision = failClosed ? "unavailable" : "allowed";
  try {
    const limiter = getLimiter(endpoint, limits, failClosed ? 2_000 : undefined);
    if (limiter.mode === "unconfigured") return storageTrouble;
    if (limiter.mode === "memory") {
      if (failClosed && isProductionRuntime()) return "unavailable";
      return checkRateLimit(clientId, endpoint, limits).allowed ? "allowed" : "limited";
    }
    // After a quota error Upstash refuses every command: answer as for a failure.
    if (redisBreakerOpen("rest")) return storageTrouble;
    const { success, reason } = await limiter.limiter.limit(clientId);
    if (reason === "timeout") return storageTrouble;
    return success ? "allowed" : "limited";
  } catch (error) {
    noteRedisFailure("rest", error);
    if (shouldLogRedisFailure("ratelimit:quota")) {
      console.error(`[RateLimit] Quota check failed for ${endpoint}:`, redisFailureReason(error));
    }
    return storageTrouble;
  }
}

function logDegradedRateLimit(endpoint: string, error: unknown): void {
  if (!shouldLogRedisFailure("ratelimit:degraded")) return;
  console.warn(
    `[RateLimit] Distributed limiter unavailable (${endpoint}); counting per instance in memory for at least ${REDIS_QUOTA_BREAKER_MS / 1000} s: ${redisFailureReason(error)}`,
  );
}

function rateLimitUnavailable(endpoint: string, error: unknown, mode: string): Response {
  if (shouldLogRedisFailure("ratelimit:closed")) {
    console.error(`[RateLimit] Distributed limiter failed for ${endpoint}:`, redisFailureReason(error));
  }
  return new Response(JSON.stringify({ error: "Rate limiting is temporarily unavailable" }), {
    status: 503,
    headers: {
      "Content-Type": "application/json",
      "X-RateLimit-Mode": mode,
    },
  });
}

const BREAKER_OPEN = new Error("Skipped: Upstash request quota was exceeded moments ago");

function createRateLimitHeaders(result: {
  remaining: number;
  resetAt: number;
}): Record<string, string> {
  return {
    "X-RateLimit-Remaining": result.remaining.toString(),
    "X-RateLimit-Reset": Math.ceil(result.resetAt / 1000).toString(),
  };
}

/**
 * Run `handler` inside the endpoint's bucket. When the shared counter cannot be
 * asked (the client cannot be built, Upstash fails, or its request quota was
 * exceeded moments ago), a limiter with `failClosedOnTimeout` answers 503, as
 * before. Every other limiter counts in this instance's memory instead (the
 * counter local development uses) and marks the answer
 * `X-RateLimit-Mode: degraded`: weaker across instances, never unlimited, and
 * never a 500. A timeout still admits unless `failClosedOnTimeout` is set.
 */
export async function withRateLimit(
  request: Request,
  endpoint: string,
  handler: () => Promise<Response>,
  options?: {
    userId?: string;
    /** Only after authorizing this exact resource; never use an unverified request value. */
    verifiedResourceId?: string;
    failClosedOnTimeout?: boolean;
    rateLimitErrorCode?: string;
  },
): Promise<Response> {
  const resourceId = options?.verifiedResourceId?.trim();
  const clientId = resourceId ? `resource:${resourceId}` : getClientId(request, options);
  const limits = RATE_LIMITS[endpoint] || RATE_LIMITS["default"];
  let limiter: ReturnType<typeof getLimiter>;
  let storageError: unknown = null;
  try {
    limiter = getLimiter(endpoint, limits, options?.failClosedOnTimeout ? 2_000 : undefined);
  } catch (error) {
    if (options?.failClosedOnTimeout) return rateLimitUnavailable(endpoint, error, "unavailable");
    limiter = { mode: "memory" };
    storageError = error;
  }
  let rateLimitMode: string = limiter.mode;

  let result: { allowed: boolean; remaining: number; resetAt: number } | null = null;

  if (limiter.mode === "upstash") {
    let distributedResult: Awaited<ReturnType<Ratelimit["limit"]>> | null = null;
    if (redisBreakerOpen("rest")) {
      storageError = BREAKER_OPEN;
    } else {
      try {
        distributedResult = await limiter.limiter.limit(clientId);
      } catch (error) {
        noteRedisFailure("rest", error);
        storageError = error;
      }
    }
    if (distributedResult) {
      const { success, remaining, reset, reason } = distributedResult;
      if (reason === "timeout" && options?.failClosedOnTimeout) {
        return new Response(JSON.stringify({ error: "Rate limiting is temporarily unavailable" }), {
          status: 503,
          headers: {
            "Content-Type": "application/json",
            "X-RateLimit-Mode": rateLimitMode,
          },
        });
      }
      result = {
        allowed: success,
        remaining: Math.max(0, Number(remaining ?? 0)),
        resetAt: typeof reset === "number" ? reset : Date.now() + limits.windowMs,
      };
    } else if (options?.failClosedOnTimeout) {
      return rateLimitUnavailable(endpoint, storageError, rateLimitMode);
    }
  } else if (limiter.mode === "unconfigured") {
    return new Response(
      JSON.stringify({
        error: "Rate limiting is not configured",
      }),
      {
        status: 503,
        headers: {
          "Content-Type": "application/json",
          "X-RateLimit-Mode": rateLimitMode,
        },
      },
    );
  }

  if (!result) {
    // Memory mode, or the shared counter failed for a limiter that admits on
    // storage trouble: this instance's counter decides.
    if (storageError !== null) {
      logDegradedRateLimit(endpoint, storageError);
      rateLimitMode = "degraded";
    }
    result = checkRateLimit(clientId, endpoint, limits);
  }

  if (!result.allowed) {
    return new Response(
      JSON.stringify({
        error: "Too many requests",
        retryAfter: Math.ceil((result.resetAt - Date.now()) / 1000),
        ...(options?.rateLimitErrorCode ? { code: options.rateLimitErrorCode } : {}),
      }),
      {
        status: 429,
        headers: {
          "Content-Type": "application/json",
          ...createRateLimitHeaders(result),
          "Retry-After": Math.ceil((result.resetAt - Date.now()) / 1000).toString(),
          "X-RateLimit-Mode": rateLimitMode,
        },
      },
    );
  }

  const response = await handler();
  const clonedResponse = response.clone();

  const headers = new Headers(clonedResponse.headers);
  // A nested, narrower limiter owns its response metadata (including 429).
  Object.entries(createRateLimitHeaders(result)).forEach(([key, value]) => {
    if (!headers.has(key)) headers.set(key, value);
  });
  if (!headers.has("X-RateLimit-Mode")) headers.set("X-RateLimit-Mode", rateLimitMode);

  return new Response(clonedResponse.body, {
    status: clonedResponse.status,
    statusText: clonedResponse.statusText,
    headers,
  });
}
