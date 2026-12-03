import { NextResponse } from "next/server";
import { requireNotBot } from "@/lib/bot-protection";
import { withRateLimit } from "@/lib/rate-limit";
import {
  queryCommunityRegistryIndex,
  SHADCNBLOCKS_NAMESPACE,
} from "@/lib/shadcn/community-registry-index";
import { isBrowsableRegistry } from "@/lib/shadcn/registry-descriptors";

export const runtime = "nodejs";
export const revalidate = 300;
const MAX_QUERY_VALUE_CHARS = 256;

/**
 * GET /api/shadcn/community/index
 *
 * Publicerat registerindex (ingen nyckel; `files` strippas). Query:
 * - namespace (default @shadcnblocks; any descriptor with `browse` + `index`)
 * - q, category, limit, cursor
 *
 * `force` is intentionally not exposed — public callers must not bypass the
 * two-hour in-memory cache (upstream bandwidth / parse load).
 */
export async function GET(req: Request) {
  return withRateLimit(req, "shadcn:community-index", async () => {
    const botError = requireNotBot(req);
    if (botError) return botError;

    const { searchParams } = new URL(req.url);
    const namespace = (searchParams.get("namespace")?.trim() || SHADCNBLOCKS_NAMESPACE) as string;
    const q = searchParams.get("q")?.trim() || undefined;
    const category = searchParams.get("category")?.trim() || undefined;
    const cursor = searchParams.get("cursor")?.trim() || undefined;
    if (
      namespace.length > MAX_QUERY_VALUE_CHARS ||
      (q?.length ?? 0) > MAX_QUERY_VALUE_CHARS ||
      (category?.length ?? 0) > MAX_QUERY_VALUE_CHARS ||
      (cursor?.length ?? 0) > MAX_QUERY_VALUE_CHARS
    ) {
      return NextResponse.json({ error: "Invalid community registry query" }, { status: 400 });
    }
    if (!isBrowsableRegistry(namespace)) {
      return NextResponse.json(
        { error: `Unsupported community namespace: ${namespace}` },
        { status: 400 },
      );
    }

    const limitRaw = searchParams.get("limit");
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;

    try {
      const page = await queryCommunityRegistryIndex({
        namespace,
        q,
        category,
        cursor,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return NextResponse.json(page);
    } catch (error: unknown) {
      console.error("[API/shadcn/community/index] Fetch failed:", error);
      return NextResponse.json({ error: "Community registry index failed" }, { status: 502 });
    }
  });
}
