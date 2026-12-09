import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import { getEngineChatByIdForRequest } from "@/lib/tenant";
import { COMPONENT_PROPOSAL_NAMESPACES } from "@/lib/openclaw/registry-item-id";
import {
  REGISTRY_DIRECTORY_MAX_HITS_PER_QUERY,
  REGISTRY_DIRECTORY_MAX_QUERIES,
  registryDirectorySearchSchema,
} from "@/lib/openclaw/registry-directory-search";
import { getRegistryDirectory, searchRegistryDirectory } from "@/lib/shadcn/registry-directory";

export const runtime = "nodejs";

const bodySchema = z.strictObject({
  queries: z.array(z.string().trim().min(2).max(80)).min(1).max(REGISTRY_DIRECTORY_MAX_QUERIES),
});

/**
 * Alinas `search_registries`: shadcn-katalogens register som matchar upp till
 * två sökfraser, med besked om vilka som är påslagna i Sajtmaskin. Ren
 * läsning utan modellanrop. Servern läser bara katalogens fasta adress; inga
 * adresser, ingen kod och ingen registerpost lämnar routen.
 */
export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "registry:proposals", async () => {
    try {
      const { chatId } = await ctx.params;
      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) return NextResponse.json({ ok: false, error: "chat_not_found" }, { status: 404 });

      const body = bodySchema.safeParse(await req.json().catch(() => null));
      if (!body.success) return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });

      const directory = await getRegistryDirectory();
      const enabled = new Set<string>(COMPONENT_PROPOSAL_NAMESPACES);
      const search = registryDirectorySearchSchema.parse({
        totalRegistries: directory.entries.length,
        totalItems: directory.totalItems,
        enabled: [...enabled],
        results: [...new Set(body.data.queries)].map((query) => ({
          query,
          hits: searchRegistryDirectory(directory.entries, query, {
            limit: REGISTRY_DIRECTORY_MAX_HITS_PER_QUERY,
            enabled,
          }).map((hit) => ({
            name: hit.name,
            ...(hit.description && { description: hit.description }),
            ...(hit.itemCount !== null && { itemCount: hit.itemCount }),
            health: hit.health === "unavailable" ? "unknown" : hit.health,
            enabled: hit.enabled,
          })),
        })),
      });
      return NextResponse.json({ ok: true, search }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      console.error("[API/registry-directory] Error:", error instanceof Error ? error.message : "unknown");
      return NextResponse.json({ ok: false, error: "search_failed" }, { status: 500 });
    }
  });
}
