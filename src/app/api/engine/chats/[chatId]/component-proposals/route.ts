import { NextResponse } from "next/server";
import { z } from "zod";
import { withRateLimit } from "@/lib/rate-limit";
import { getEngineChatByIdForRequest } from "@/lib/tenant";
import { getVersionsByChat } from "@/lib/db/chat-repository-pg";
import { OPENCLAW } from "@/lib/config";
import { componentProposalIdSchema, parseProposeComponentsAction } from "@/lib/openclaw/component-proposal";
import { resolveComponentProposal } from "@/lib/openclaw/component-proposal.server";
import { createComponentCatalog } from "@/lib/openclaw/component-proposal-catalog.server";
import { OPENCLAW_CHAT_MAX_CONTENT_CHARS } from "@/lib/openclaw/message-validation";
import { readRegistryChoiceBase } from "@/lib/openclaw/registry-choice.server";

export const runtime = "nodejs";

const bodySchema = z.strictObject({
  proposalId: componentProposalIdSchema,
  versionId: z.string().min(1).max(200),
  customerRequest: z.string().trim().min(1).max(OPENCLAW_CHAT_MAX_CONTENT_CHARS),
  action: z.unknown(),
});

/**
 * Löser ett komponentförslag för chattens senaste version. Ren läsning: inga
 * projektfiler ändras och ingen version skapas. Samma endpoint används av
 * Sajtagentens `propose_components` och av plusknappens sökning utan agent.
 */
export async function POST(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  return withRateLimit(req, "registry:proposals", async () => {
    try {
      const { chatId } = await ctx.params;
      const chat = await getEngineChatByIdForRequest(req, chatId);
      if (!chat) return NextResponse.json({ ok: false, error: "chat_not_found" }, { status: 404 });

      const body = bodySchema.safeParse(await req.json().catch(() => null));
      const action = body.success ? parseProposeComponentsAction(body.data.action) : null;
      if (!body.success || !action) {
        return NextResponse.json({ ok: false, error: "invalid_body" }, { status: 400 });
      }

      const [latest] = await getVersionsByChat(chat.id);
      if (!latest || latest.id !== body.data.versionId) {
        return NextResponse.json({
          ok: false,
          error: "stale_version",
          message: "Sajten har en nyare version. Be om ett nytt förslag från den senaste versionen.",
        }, { status: 409 });
      }

      const base = await readRegistryChoiceBase(chat.id, latest, chat.messages);
      const result = await resolveComponentProposal({
        chatId: chat.id,
        proposalId: body.data.proposalId,
        version: { id: latest.id, filesRevision: latest.files_revision ?? null },
        action,
        customerRequest: body.data.customerRequest,
        catalog: createComponentCatalog(),
        signingKey: OPENCLAW.gatewayToken,
        verifiedInstallAvailable: Boolean(base),
      });
      if (!result.ok) return NextResponse.json({ ok: false, error: result.reason }, { status: 200 });

      return NextResponse.json(
        { ok: true, proposal: result.proposal, base },
        { headers: { "Cache-Control": "private, no-store" } },
      );
    } catch (error) {
      console.error("[API/component-proposals] Error:", error instanceof Error ? error.message : "unknown");
      return NextResponse.json({ ok: false, error: "proposal_failed" }, { status: 500 });
    }
  });
}
