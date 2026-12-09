import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import { getEngineChatByIdForRequest } from "@/lib/tenant";
import { createComponentCatalog } from "@/lib/openclaw/component-proposal-catalog.server";
import {
  COMPONENT_SEARCH_MAX_HITS_PER_QUERY,
  COMPONENT_SEARCH_MAX_QUERIES,
  COMPONENT_SEARCH_MAX_REGISTRIES,
  componentSearchRegistrySchema,
  componentSearchResultSchema,
  type ComponentSearchResult,
} from "@/lib/openclaw/component-search";
import { REGISTRY_CHOICES } from "@/lib/openclaw/registry-choice";
import { COMPONENT_PROPOSAL_NAMESPACES } from "@/lib/openclaw/registry-item-id";

export const runtime = "nodejs";

const bodySchema = z.strictObject({
  queries: z.array(z.string().trim().min(2).max(80)).min(1).max(COMPONENT_SEARCH_MAX_QUERIES),
  registries: z.array(componentSearchRegistrySchema).min(1).max(COMPONENT_SEARCH_MAX_REGISTRIES).optional(),
});

function clip(value: string | undefined, max: number): string | undefined {
  const text = value?.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Sajtagentens `search_components`: rankade registerträffar för upp till tre
 * sökfraser, ur samma katalog som förslagsytan. Ren läsning utan modellanrop:
 * inga projektfiler ändras, ingen version skapas och ingen blockkälla lämnar
 * servern (bara id, titel, beskrivning och kategori).
 */
export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "registry:proposals", async () => {
    try {
      const { chatId } = await ctx.params;
      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) return NextResponse.json({ ok: false, error: "chat_not_found" }, { status: 404 });

      const body = bodySchema.safeParse(await req.json().catch(() => null));
      if (!body.success) return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });

      // Begränsad sökning: bara påslagna register; resten sägs tillbaka.
      const requested = body.data.registries ? [...new Set(body.data.registries)] : null;
      const allowed = new Set<string>(COMPONENT_PROPOSAL_NAMESPACES);
      const registries = requested?.filter((namespace) => allowed.has(namespace));
      const ignoredRegistries = requested?.filter((namespace) => !allowed.has(namespace)) ?? [];

      const catalog = createComponentCatalog();
      const results: ComponentSearchResult[] = await Promise.all(
        [...new Set(body.data.queries)].map(async (query) => {
          const hits = registries && registries.length === 0
            ? []
            : await catalog.search(query, {
              limit: COMPONENT_SEARCH_MAX_HITS_PER_QUERY,
              ...(registries && { registries }),
            }).catch(() => []);
          return componentSearchResultSchema.parse({
            query,
            hits: hits.map((hit) => {
              const description = clip(hit.description, 400);
              return {
                id: hit.id,
                title: clip(hit.title, 160) ?? hit.id,
                ...(description && { description }),
                ...(hit.category && { category: hit.category.slice(0, 60) }),
                installMode: Object.hasOwn(REGISTRY_CHOICES, hit.id) ? "verified" : "reference",
              };
            }),
          });
        }),
      );

      return NextResponse.json(
        { ok: true, results, ...(ignoredRegistries.length > 0 && { ignoredRegistries }) },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      console.error("[API/component-search] Error:", error instanceof Error ? error.message : "unknown");
      return NextResponse.json({ ok: false, error: "search_failed" }, { status: 500 });
    }
  });
}
