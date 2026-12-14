/**
 * Health Check API
 * ================
 * GET /api/health - Check system status including Redis
 *
 * `ok` är false när Redis är påslaget men inte svarar på PING (F-29). Ett
 * vanligt anrop svarar ändå 200: byggaren läser `features` härifrån och tolkar
 * ett annat svar än 200 som att funktionerna saknas. En övervakning frågar
 * `?probe=1` och får 503 när `ok` är false.
 */

import { NextResponse } from "next/server";
import { getRedis } from "@/lib/data/redis";
import { FEATURES } from "@/lib/config";

export async function GET(request: Request) {
  const probe = new URL(request.url).searchParams.get("probe") === "1";
  const imageGenReason = FEATURES.useBuilderImageGenerations
    ? null
    : "OPENAI_API_KEY saknas — bildinstruktioner i prompt kräver OpenAI (own engine).";
  const checks: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    features: {
      redis: FEATURES.useRedisCache,
      /** Own-engine builder: prompt image-generation instructions (OpenAI). */
      imageGenerations: FEATURES.useBuilderImageGenerations,
      vercel: FEATURES.useVercelApi,
      vercelBlob: FEATURES.useVercelBlob,
    },
    featureReasons: {
      imageGenerations: imageGenReason,
      vercelBlob: FEATURES.useVercelBlob ? null : "Missing BLOB_READ_WRITE_TOKEN",
    },
  };

  // Utan Redis är appen frisk (minneskarta lokalt); med Redis påslaget måste
  // det svara, annars delar instanserna inte förhandsvisningar och cache.
  let ok = true;

  // Test Redis connection
  if (FEATURES.useRedisCache) {
    try {
      const redis = getRedis();
      if (redis) {
        const pong = await redis.ping();
        ok = pong === "PONG";

        checks.redis = {
          status: ok ? "connected" : "degraded",
        };
      } else {
        ok = false;
        checks.redis = {
          status: "client_null",
          error: "Redis client returned null",
        };
      }
    } catch {
      ok = false;
      // Connection errors can contain credentials in message, stack or cause.
      console.error("[API/health] Redis check failed");
      checks.redis = {
        status: "error",
      };
    }
  } else {
    checks.redis = {
      status: "disabled",
      reason: "REDIS_URL/KV_URL not configured",
    };
  }

  return NextResponse.json(
    { ok, ...checks },
    {
      status: probe && !ok ? 503 : 200,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
