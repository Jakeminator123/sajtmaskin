import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { addMessage } from "@/lib/db/chat-repository/messages";
import { appProjects, promptHandoffs } from "@/lib/db/schema";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import { getOwnedGuidedProject } from "./audit-build-handoff";

export class GuidedChatStartError extends Error {
  constructor(readonly status: 404 | 409) {
    super(
      status === 404
        ? "Beställningen hittades inte i projektet."
        : "Beställningen kunde inte kopplas till sin chatt i projektet.",
    );
  }
}

type GuidedChatDatabase = Pick<typeof db, "select" | "insert" | "update">;

type GuidedOrder = {
  id: string;
  userId: string;
  projectId: string;
  chatId: string | null;
  pendingMessage: string | null;
  resumeOptions: unknown;
};

/** Older tabs do not send the handoff id. The guided handoff belongs to a dedicated project. */
export async function readGuidedChatStart(
  projectId: string,
  userId: string | null,
  handoffId: string | null,
  dbTransaction?: Pick<typeof db, "select">,
): Promise<GuidedOrder | null> {
  const requestedId = handoffId?.startsWith("guided_") ? handoffId : null;
  if (!userId) {
    if (requestedId) throw new GuidedChatStartError(404);
    return null;
  }
  const database = dbTransaction ?? db;
  const query = database
    .select({ id: promptHandoffs.id, payload: promptHandoffs.payload })
    .from(promptHandoffs)
    .innerJoin(appProjects, eq(appProjects.id, promptHandoffs.project_id))
    .where(
      and(
        eq(promptHandoffs.project_id, projectId),
        eq(promptHandoffs.user_id, userId),
        eq(appProjects.user_id, userId),
        eq(promptHandoffs.source, GUIDED_BUILD_SOURCE),
        requestedId ? eq(promptHandoffs.id, requestedId) : undefined,
      ),
    )
    .limit(1);
  const [order] = await (dbTransaction ? query.for("share", { of: appProjects }) : query);
  if (!order) {
    if (requestedId) throw new GuidedChatStartError(404);
    return null;
  }
  if (!order.payload || typeof order.payload !== "object" || Array.isArray(order.payload)) {
    throw new GuidedChatStartError(409);
  }
  const project = await getOwnedGuidedProject(projectId, userId, database, order.payload);
  if (!project) throw new GuidedChatStartError(409);
  return {
    id: order.id, projectId, userId, chatId: project.chatId,
    pendingMessage: project.pendingMessage,
    resumeOptions: project.pendingMessage ? order.payload.guidedInitOptions : undefined,
  };
}

/** Called inside the project-cap owner's locked transaction, before any generation can settle. */
export async function createGuidedOrderChat<T extends { id: string }>(
  order: GuidedOrder,
  message: string,
  database: GuidedChatDatabase,
  createChat: () => Promise<T>,
  initOptions?: Record<string, unknown>,
): Promise<{ status: "created"; chat: T } | { status: "existing"; chatId: string; pendingMessage: string | null }> {
  const latest = await readGuidedChatStart(order.projectId, order.userId, order.id, database);
  if (!latest) throw new GuidedChatStartError(404);
  if (latest.chatId) return { status: "existing", chatId: latest.chatId, pendingMessage: latest.pendingMessage };
  const chat = await createChat();
  await addMessage(chat.id, "user", message, undefined, undefined, database);
  const bound = await database
    .update(promptHandoffs)
    .set({
      payload: sql`${promptHandoffs.payload} || ${JSON.stringify({ guidedChatId: chat.id, guidedInitOptions: initOptions })}::jsonb`,
    })
    .where(
      and(
        eq(promptHandoffs.id, order.id),
        eq(promptHandoffs.user_id, order.userId),
        eq(promptHandoffs.project_id, order.projectId),
        eq(promptHandoffs.source, GUIDED_BUILD_SOURCE),
        sql`${promptHandoffs.payload}->>'guidedChatId' is null`,
      ),
    )
    .returning({ id: promptHandoffs.id });
  if (bound.length !== 1) throw new GuidedChatStartError(409);
  return { status: "created", chat };
}
