import { and, asc, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { nanoid } from "nanoid";
import { db } from "@/lib/db/client";
import { appProjects, engineChats, promptHandoffs } from "@/lib/db/schema";
import { GUIDED_BUILD_SOURCE } from "@/lib/builder/guided-build-choices";
import type { InitBuildChoices } from "@/lib/builder/init-build-choices";
import { canCreateProject } from "@/lib/projects/project-cleanup";
import {
  buildAuditDisplayPrompt,
  serializeAuditHandoffIdentity,
  type AuditHandoffPayload,
} from "@/lib/builder/audit-handoff";
import { assertDbConfigured } from "./shared";
import { lockProjectOwner } from "./project-owner";

export class AuditBuildHandoffError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?:
      | "AUDIT_HANDOFF_PROJECT_MISSING"
      | "GUIDED_ATTEMPT_CONFLICT"
      | "GUIDED_PROJECT_MISSING"
      | "GUIDED_PROJECT_LIMIT",
  ) {
    super(message);
  }
}

type Attempt = {
  attemptId: string;
  userId: string;
  isPaidUser: boolean;
};

// project_data.chat_id can be client-supplied. Use the engine chat's project
// binding and recheck the account on that project before returning an id.
export async function getOwnedGuidedProject(
  projectId: string,
  userId: string,
  database: Pick<typeof db, "select"> = db,
  payload?: Record<string, unknown> | null,
): Promise<{ id: string; chatId: string | null; pendingMessage: string | null } | null> {
  const boundId = payload?.guidedChatId;
  if (boundId != null && (typeof boundId !== "string" || !boundId)) return null;
  const [project] = await database
    .select({
      id: appProjects.id,
      chatId: engineChats.id,
      // Only a bound guided chat with exactly its initial user message and no artifact can resume.
      // LIMIT 2 keeps completed conversations cheap to reopen.
      pendingMessage: typeof boundId === "string" ? sql<string | null>`(
        select min(initial.content) from (
          select role, content from engine_messages where chat_id = ${engineChats.id} limit 2
        ) initial
        having count(*) = 1 and min(initial.role) = 'user'
          and not exists (select 1 from engine_versions where chat_id = ${engineChats.id})
      )` : sql<null>`null`,
    })
    .from(appProjects)
    .leftJoin(engineChats, and(
      eq(engineChats.projectId, appProjects.id),
      // A null binding is a new, unstarted order. Only legacy orders lack the field.
      boundId === null ? sql`false` : boundId ? eq(engineChats.id, boundId) : undefined,
    ))
    .where(and(eq(appProjects.id, projectId), eq(appProjects.user_id, userId)))
    .orderBy(asc(engineChats.createdAt), asc(engineChats.id))
    .limit(1);
  if (boundId && project?.chatId !== boundId) return null;
  return project ?? null;
}

export function createAuditProjectHandoff(params: Attempt & { payload: AuditHandoffPayload }) {
  return createOwnedProjectHandoff({
    ...params,
    source: "audit",
    prompt: buildAuditDisplayPrompt(params.payload),
  });
}

export function createGuidedProjectHandoff(
  params: Attempt & { prompt: string; choices: InitBuildChoices },
) {
  return createOwnedProjectHandoff({
    ...params,
    source: GUIDED_BUILD_SOURCE,
    payload: { guidedChoices: params.choices },
  });
}

/** Existing tables/PK only. Failed transactions create no project; ambiguous ACK retries reuse it. */
async function createOwnedProjectHandoff(
  params: Attempt & {
    source: "audit" | typeof GUIDED_BUILD_SOURCE;
    prompt: string;
    payload: Record<string, unknown>;
  },
): Promise<{ projectId: string; promptId: string; consumed: boolean; chatId?: string | null }> {
  assertDbConfigured();
  if (
    !params.userId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.attemptId)
  ) {
    throw new AuditBuildHandoffError("Ogiltigt byggförsök.", 400);
  }
  const guided = params.source === GUIDED_BUILD_SOURCE;
  const promptId = `${guided ? "guided" : "audit"}_${createHash("sha256")
    .update(JSON.stringify([params.userId, params.attemptId.toLowerCase()]))
    .digest("hex")}`;
  return db.transaction(async (tx) => {
    await lockProjectOwner(tx, params.userId);
    // Share the existing lock with audit attempts, including during rollouts.
    // The lock lasts only for the transaction, not for browser/network/cache work.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`audit-build:${params.userId}`}, 0))`,
    );
    const [existing] = await tx
      .select()
      .from(promptHandoffs)
      .where(and(eq(promptHandoffs.id, promptId), eq(promptHandoffs.user_id, params.userId)))
      .limit(1);
    if (existing) {
      if (
        existing.source !== params.source ||
        (guided && existing.prompt !== params.prompt) ||
        serializeAuditHandoffIdentity(guided ? { guidedChoices: existing.payload?.guidedChoices } : existing.payload) !==
          serializeAuditHandoffIdentity(params.payload) ||
        !existing.project_id
      ) {
        throw new AuditBuildHandoffError(
          guided
            ? "Byggförsöket har redan sparats med en annan beställning."
            : "Byggförsöket matchar inte denna analys.",
          409,
          guided ? "GUIDED_ATTEMPT_CONFLICT" : undefined,
        );
      }
      const project = guided
        ? await getOwnedGuidedProject(existing.project_id, params.userId, tx, existing.payload)
        : (
            await tx
              .select()
              .from(appProjects)
              .where(
                and(
                  eq(appProjects.id, existing.project_id),
                  eq(appProjects.user_id, params.userId),
                ),
              )
              .limit(1)
          )[0];
      if (!project)
        throw new AuditBuildHandoffError(
          "Projektet för byggförsöket finns inte längre.",
          409,
          guided ? "GUIDED_PROJECT_MISSING" : "AUDIT_HANDOFF_PROJECT_MISSING",
        );
      return {
        projectId: project.id,
        promptId,
        consumed: Boolean(existing.consumed_at),
        ...(guided && "chatId" in project ? { chatId: project.pendingMessage ? null : project.chatId } : {}),
      };
    }
    const limit = await canCreateProject(params.userId, null, params.isPaidUser, tx);
    if (!limit.allowed)
      throw new AuditBuildHandoffError(
        limit.reason || "Projektgränsen har nåtts.",
        403,
        guided ? "GUIDED_PROJECT_LIMIT" : undefined,
      );
    const prompt = params.prompt;
    const projectId = nanoid();
    const now = new Date();
    await tx.insert(appProjects).values({
      id: projectId,
      user_id: params.userId,
      name: guided ? prompt.slice(0, 80) : `Audit - ${now.toLocaleDateString("sv-SE")}`,
      category: params.source,
      description: prompt.substring(0, 100),
      created_at: now,
      updated_at: now,
    });
    await tx.insert(promptHandoffs).values({
      id: promptId,
      prompt,
      source: params.source,
      project_id: projectId,
      user_id: params.userId,
      payload: guided ? { ...params.payload, guidedChatId: null } : params.payload,
      created_at: now,
    });
    return { projectId, promptId, consumed: false, ...(guided ? { chatId: null } : {}) };
  });
}
