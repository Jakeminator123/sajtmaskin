import { getCurrentUser } from "@/lib/auth/auth";
import { getChatProjectId } from "@/lib/db/chat-repository/chats";
import { getProjectByIdForOwner } from "@/lib/db/services/projects";
import { readBuildRequestOutcome, validBuildRequestId } from "@/lib/db/services/build-request";

export const runtime = "nodejs";

/** Observing an accepted order must never re-enter admission or generation. */
export async function GET(req: Request, ctx: { params: Promise<{ chatId: string }> }) {
  const key = req.headers.get("x-build-request-id");
  if (!key || !validBuildRequestId(key)) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  const user = await getCurrentUser(req);
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { chatId } = await ctx.params;
  const projectId = await getChatProjectId(chatId);
  if (!projectId || !await getProjectByIdForOwner(projectId, { userId: user.id })) return Response.json({ error: "Chat not found" }, { status: 404 });
  const outcome = await readBuildRequestOutcome(user.id, projectId, key, chatId);
  return Response.json(outcome, { headers: { "Cache-Control": "no-store" } });
}
