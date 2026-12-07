import { stopBuildRequest } from "@/lib/db/services/build-request";
import { releaseChatGenerationLock } from "@/lib/gen/stream/generation-lock";
import { stopGenerationHere } from "@/lib/gen/stream/generation-work";
import { consumeRateLimit } from "@/lib/rate-limit";

const noStore = { headers: { "Cache-Control": "no-store" } };

/**
 * Avbryt for an order the caller has proven they own. The receipt carries the
 * stop to the instance running the build (it polls the receipt); an instance
 * that runs it here stops it at once. The build's locks are released by their
 * tokens now, so the next order can start without waiting for the stopped
 * build's cleanup. What the stopped build is charged is decided by the build
 * itself, exactly as before.
 *
 * Counted per account: a stop for an order the server has not admitted writes
 * a tombstone row, so an unbounded caller could fill the receipt table. A
 * limiter that cannot be reached lets the stop through; Avbryt must work then.
 */
export async function stopOwnedBuild(userId: string, projectId: string, key: string, chatId: string | null): Promise<Response> {
  if (await consumeRateLimit("build:stop", `user:${userId}`) === "limited") {
    return Response.json({ error: "Too many requests" }, { status: 429, ...noStore });
  }
  const stop = await stopBuildRequest(userId, projectId, key, chatId);
  if (!stop) return Response.json({ error: "Invalid build request id" }, { status: 400 });
  if (!stop.stopped) return Response.json(stop.outcome ?? { state: "unknown" }, noStore);
  stopGenerationHere(stop.id);
  await Promise.all(stop.locks.map((lock) => releaseChatGenerationLock(lock).catch(() => {})));
  return Response.json({ state: "stopped" }, noStore);
}
