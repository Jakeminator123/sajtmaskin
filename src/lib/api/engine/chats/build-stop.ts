import { stopBuildRequest } from "@/lib/db/services/build-request";
import { releaseChatGenerationLock } from "@/lib/gen/stream/generation-lock";
import { stopGenerationHere } from "@/lib/gen/stream/generation-work";

const noStore = { headers: { "Cache-Control": "no-store" } };

/**
 * Avbryt for an order the caller has proven they own. The receipt carries the
 * stop to the instance running the build (it polls the receipt); an instance
 * that runs it here stops it at once. The build's locks are released by their
 * tokens now, so the next order can start without waiting for the stopped
 * build's cleanup. What the stopped build is charged is decided by the build
 * itself, exactly as before.
 */
export async function stopOwnedBuild(userId: string, projectId: string, key: string, chatId: string | null): Promise<Response> {
  const stop = await stopBuildRequest(userId, projectId, key, chatId);
  if (!stop) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  if (!stop.stopped) return Response.json(stop.outcome ?? { state: "unknown" }, noStore);
  stopGenerationHere(stop.id);
  await Promise.all(stop.locks.map((lock) => releaseChatGenerationLock(lock).catch(() => {})));
  return Response.json({ state: "stopped" }, noStore);
}
