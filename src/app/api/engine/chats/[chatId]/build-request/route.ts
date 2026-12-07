import { getCurrentUser } from "@/lib/auth/auth";
import { getChatProjectId } from "@/lib/db/chat-repository/chats";
import { getProjectByIdForOwner } from "@/lib/db/services/projects";
import { readBuildRequestOutcome, readLatestBuildRequest, validBuildRequestId } from "@/lib/db/services/build-request";
import { stopOwnedBuild } from "@/lib/api/engine/chats/build-stop";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ chatId: string }> };

/** The signed-in owner's project for this chat, or null: another user learns nothing, not even that the chat exists. */
async function ownedChatProject(req: Request, ctx: Ctx): Promise<
  { error: Response } | { error?: undefined; userId: string; projectId: string; chatId: string }
> {
  const user = await getCurrentUser(req);
  if (!user) return { error: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  const { chatId } = await ctx.params;
  const projectId = await getChatProjectId(chatId);
  if (!projectId || !await getProjectByIdForOwner(projectId, { userId: user.id })) return { error: Response.json({ error: "Chat not found" }, { status: 404 }) };
  return { userId: user.id, projectId, chatId };
}

/**
 * Observing an accepted order must never re-enter admission or generation.
 * Without an order id: the newest order in this chat, for a customer who comes
 * back after leaving a build running.
 */
export async function GET(req: Request, ctx: Ctx) {
  const key = req.headers.get("x-build-request-id");
  if (key !== null && !validBuildRequestId(key)) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  const owned = await ownedChatProject(req, ctx);
  if (owned.error) return owned.error;
  const outcome = key
    ? await readBuildRequestOutcome(owned.userId, owned.projectId, key, owned.chatId)
    : await readLatestBuildRequest(owned.userId, owned.projectId, owned.chatId);
  return Response.json(outcome, { headers: { "Cache-Control": "no-store" } });
}

/** Avbryt: stop this order's build wherever it runs and release its locks now. */
export async function DELETE(req: Request, ctx: Ctx) {
  const key = req.headers.get("x-build-request-id");
  if (!key || !validBuildRequestId(key)) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  const owned = await ownedChatProject(req, ctx);
  if (owned.error) return owned.error;
  return stopOwnedBuild(owned.userId, owned.projectId, key, owned.chatId);
}
