import { getCurrentUser } from "@/lib/auth/auth";
import { validBuildRequestId } from "@/lib/db/services/build-request";
import { resolveAppProjectIdForRequest } from "@/lib/tenant";
import { stopOwnedBuild } from "@/lib/api/engine/chats/build-stop";

export const runtime = "nodejs";

/**
 * Avbryt for a new site before the server has named its chat. The project is
 * resolved exactly as the create stream resolves it (`appProjectId`, else
 * `projectId`), so the stop finds the same order. Another user's project
 * answers 404 and nothing is read or written.
 */
export async function DELETE(req: Request) {
  const key = req.headers.get("x-build-request-id");
  if (!key || !validBuildRequestId(key)) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  const user = await getCurrentUser(req);
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const projectId = await resolveAppProjectIdForRequest(req, {
    appProjectId: params.get("appProjectId"), projectId: params.get("projectId"),
  });
  if (!projectId) return Response.json({ error: "Project not found" }, { status: 404 });
  return stopOwnedBuild(user.id, projectId, key, null);
}
