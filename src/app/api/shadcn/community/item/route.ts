import { NextResponse } from "next/server";
import { requireNotBot } from "@/lib/bot-protection";
import { withRateLimit } from "@/lib/rate-limit";
import { getRequestUserId } from "@/lib/tenant";
import { readRegistryItemSource } from "@/lib/shadcn/community-registry-fetch";
import { getRegistryDescriptor } from "@/lib/shadcn/registry-descriptors";
import { SHADCNBLOCKS_NAMESPACE } from "@/lib/shadcn/community-registry-catalog";

export const runtime = "nodejs";

const ITEM_TIMEOUT_MS = 8_000;
const MAX_REGISTRY_PARAM_CHARS = 128;
const MAX_ITEM_NAME_CHARS = 200;

/**
 * GET /api/shadcn/community/item?registry=@shadcnblocks&name=hero1
 *
 * Returns the source of an item from any descriptor registry with the
 * `insert` surface (`registry-descriptors.ts`), for logged-in builders.
 * `@sajtmaskin` is read in-process; HTTP registries go through
 * `readRegistryItemSource`, which attaches a descriptor's own key only.
 * Never echoes the key in error bodies. Guests/anonymous callers get 401 —
 * the response can include Pro source files paid for by the server key.
 */
export async function GET(req: Request) {
  const botError = requireNotBot(req);
  if (botError) return botError;

  // Same posture as /api/shadcn/describe: spends the shared Pro key / may
  // return paid source, so anonymous/guest sessions must not scrape it.
  // Resolve identity first so withRateLimit can key verified users (thumbnail
  // pattern). Guests/anonymous still enter the IP bucket, then 401.
  const userId = await getRequestUserId(req);
  const verifiedUserId =
    userId && !userId.startsWith("guest:") ? userId : undefined;

  return withRateLimit(
    req,
    "shadcn:community-item",
    async () => {
      if (!verifiedUserId) {
        return NextResponse.json({ error: "unauthorized" }, { status: 401 });
      }

      const { searchParams } = new URL(req.url);
      const registry = searchParams.get("registry")?.trim() || SHADCNBLOCKS_NAMESPACE;
      const name = searchParams.get("name")?.trim();

      if (!name) {
        return NextResponse.json({ error: "name is required" }, { status: 400 });
      }
      if (
        registry.length > MAX_REGISTRY_PARAM_CHARS ||
        name.length > MAX_ITEM_NAME_CHARS
      ) {
        return NextResponse.json({ error: "Invalid registry item query" }, { status: 400 });
      }

      if (!getRegistryDescriptor(registry)?.surfaces.includes("insert")) {
        return NextResponse.json(
          { error: `Unsupported community registry: ${registry}` },
          { status: 400 },
        );
      }

      let item;
      try {
        item = await readRegistryItemSource(registry, name, {
          signal: AbortSignal.timeout(ITEM_TIMEOUT_MS),
        });
      } catch (err) {
        console.error("[API/shadcn/community/item] Fetch failed:", err);
        return NextResponse.json(
          { error: "Community registry fetch failed" },
          { status: 502 },
        );
      }
      if (!item) {
        return NextResponse.json(
          { error: "Community registry item is unavailable" },
          { status: 404 },
        );
      }

      return NextResponse.json(item, {
        headers: { "Cache-Control": "private, no-store" },
      });
    },
    verifiedUserId ? { userId: verifiedUserId } : undefined,
  );
}
