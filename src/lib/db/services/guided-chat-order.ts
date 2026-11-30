import { and, asc, eq, sql } from "drizzle-orm";
import { GUIDED_BUILD_SOURCE, readGuidedChoices } from "@/lib/builder/guided-build-choices";
import { db } from "@/lib/db/client";
import { appProjects, engineChats, promptHandoffs } from "@/lib/db/schema";

/** Older orders have no guidedChatId. Only the project's first chat can resume those orders. */
export async function getGuidedChoicesForFirstChat(projectId: string, chatId: string, userId: string) {
  const [order] = await db
    .select({ chatId: engineChats.id, source: promptHandoffs.source, payload: promptHandoffs.payload })
    .from(appProjects)
    .innerJoin(promptHandoffs, eq(promptHandoffs.project_id, appProjects.id))
    .innerJoin(engineChats, eq(engineChats.projectId, appProjects.id))
    .where(and(
      eq(appProjects.id, projectId), eq(appProjects.user_id, userId),
      eq(promptHandoffs.user_id, userId), eq(promptHandoffs.source, GUIDED_BUILD_SOURCE),
      sql`(not (${promptHandoffs.payload} ? 'guidedChatId') or ${engineChats.id} = ${promptHandoffs.payload}->>'guidedChatId')`,
    ))
    .orderBy(asc(engineChats.createdAt), asc(engineChats.id))
    .limit(1);
  return order?.chatId === chatId ? readGuidedChoices(order.source, order.payload) : null;
}
