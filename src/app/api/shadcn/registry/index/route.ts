import { NextResponse } from "next/server";
import { getRegistryIndexWithCache } from "@/lib/shadcn/registry-cache";
import { getRegistryBaseUrl } from "@/lib/shadcn/registry-url";

export const runtime = "nodejs";
export const revalidate = 300;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const style = searchParams.get("style")?.trim() || undefined;

  // No `force` bypass: only the cron refresh (CRON_SECRET) rewrites the cache.
  try {
    const baseUrl = getRegistryBaseUrl();
    const cache = await getRegistryIndexWithCache({ baseUrl, style });
    return NextResponse.json(cache.index);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Registry request failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
