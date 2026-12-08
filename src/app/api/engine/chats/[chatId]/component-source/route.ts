import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import { getEngineChatByIdForRequest } from "@/lib/tenant";
import {
  buildComponentSourceTurn,
  buildComponentSourceUnavailableTurn,
  buildLicensedComponentTurn,
} from "@/lib/openclaw/component-source";
import { componentIdSchema } from "@/lib/openclaw/registry-item-id";

export const runtime = "nodejs";

const bodySchema = z.strictObject({ id: componentIdSchema });

/**
 * Sajtagentens `view_component` (B4): källan för ett block ur
 * förslagskatalogen, som den interna tur klienten skickar tillbaka till Alina.
 * Ren läsning. Ett licensierat block (registernyckel krävs) ger bara sin
 * uppbyggnad: källtexten lämnar inte servern.
 */
export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "registry:proposals", async () => {
    try {
      const { chatId } = await ctx.params;
      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) return NextResponse.json({ ok: false, error: "chat_not_found" }, { status: 404 });
      const body = bodySchema.safeParse(await req.json().catch(() => null));
      if (!body.success) return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });

      const { readComponentForAgent } = await import("@/lib/openclaw/component-source.server");
      const read = await readComponentForAgent(body.data.id, { signal: req.signal }).catch(() => null);
      const turn = !read
        ? buildComponentSourceUnavailableTurn(body.data.id)
        : read.overview.licensed
          ? buildLicensedComponentTurn(read.overview)
          : buildComponentSourceTurn(read.overview, read.files);
      return NextResponse.json({ ok: true, turn }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (error) {
      console.error("[API/component-source] Error:", error instanceof Error ? error.message : "unknown");
      return NextResponse.json({ ok: false, error: "source_failed" }, { status: 500 });
    }
  });
}
