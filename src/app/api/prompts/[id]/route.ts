import { NextRequest, NextResponse } from "next/server";
import { withRateLimit } from "@/lib/rate-limit";
import { deletePromptHandoffCache, getCachedPromptHandoff } from "@/lib/data/redis";
import {
  consumePromptHandoffForOwner,
  getPromptHandoffByIdForOwner,
} from "@/lib/db/services/projects";
import { getCurrentUser } from "@/lib/auth/auth";
import { ensureSessionIdFromRequest } from "@/lib/auth/session";
import { publicAuditHandoffView } from "@/lib/builder/audit-handoff";
import { GUIDED_BUILD_SOURCE, readGuidedChoices } from "@/lib/builder/guided-build-choices";

interface RouteParams {
  params: Promise<{ id: string }>;
}

function normalizeId(value: string | null | undefined): string | null {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
}

function canUseCachedPrompt(
  cached: Awaited<ReturnType<typeof getCachedPromptHandoff>>,
  owner: { userId: string | null; sessionId: string | null },
) {
  if (!cached) return false;
  const cachedUserId = normalizeId(cached.userId);
  const cachedSessionId = normalizeId(cached.sessionId);

  if (owner.userId && cachedUserId && owner.userId === cachedUserId) {
    return true;
  }

  if (!cachedUserId && owner.sessionId && cachedSessionId && owner.sessionId === cachedSessionId) {
    return true;
  }

  return false;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  const session = ensureSessionIdFromRequest(request);
  const attachSessionCookie = (response: Response) => {
    const setCookies = session.setCookies ?? (session.setCookie ? [session.setCookie] : []);
    for (const setCookie of setCookies) {
      response.headers.append("Set-Cookie", setCookie);
    }
    return response;
  };
  return withRateLimit(request, "prompt:consume", async () => {
    const { id } = await params;
    const promptId = id?.trim();
    if (!promptId) {
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "promptId is required" }, { status: 400 }),
      );
    }

    const user = await getCurrentUser(request).catch(() => null);
    const ownerScope = {
      userId: user?.id ?? null,
      sessionId: session.sessionId,
    };
    if (!ownerScope.userId && !ownerScope.sessionId) {
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 }),
      );
    }

    const cached = await getCachedPromptHandoff(promptId);
    const cachedPrompt = canUseCachedPrompt(cached, ownerScope) ? cached!.prompt : null;
    const consumed = await consumePromptHandoffForOwner(promptId, ownerScope);
    const row = consumed ?? (await getPromptHandoffByIdForOwner(promptId, ownerScope));
    await deletePromptHandoffCache(promptId);
    if (!row || (row.source === GUIDED_BUILD_SOURCE && (!user?.id || row.user_id !== user.id))) {
      console.warn("[API/prompts] Prompt handoff not found:", promptId);
      return attachSessionCookie(
        NextResponse.json({ success: false, error: "Prompt not found" }, { status: 404 }),
      );
    }
    const publicView = publicAuditHandoffView(row.source, row.payload);
    let guided = null;
    if (row.source === GUIDED_BUILD_SOURCE) {
      const guidedChoices = readGuidedChoices(row.source, row.payload);
      if (!guidedChoices || !row.project_id) {
        return attachSessionCookie(
          NextResponse.json(
            {
              success: false,
              code: "GUIDED_HANDOFF_INVALID",
              error: "Beställningens sparade byggval kunde inte läsas.",
            },
            { status: 409 },
          ),
        );
      }
      const { getOwnedGuidedProject } = await import("@/lib/db/services/audit-build-handoff");
      const project = await getOwnedGuidedProject(row.project_id, row.user_id!, undefined, row.payload);
      if (!project) {
        return attachSessionCookie(
          NextResponse.json(
            {
              success: false,
              code: "GUIDED_PROJECT_MISSING",
              error: "Projektet för byggförsöket finns inte längre.",
            },
            { status: 409 },
          ),
        );
      }
      guided = { guidedChoices, chatId: project.pendingMessage ? null : project.chatId, prompt: project.pendingMessage ?? row.prompt };
    }
    return attachSessionCookie(
      NextResponse.json({
        success: true,
        prompt: cachedPrompt ?? row.prompt,
        source: row.source || null,
        projectId: row.project_id || null,
        consumedAt: row.consumed_at ? String(row.consumed_at) : null,
        alreadyConsumed: !consumed && Boolean(row.consumed_at),
        ...guided,
        payloadKind: publicView.payloadKind,
        domain: publicView.domain,
      }),
    );
  });
}
