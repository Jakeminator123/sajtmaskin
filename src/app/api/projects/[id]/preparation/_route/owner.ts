import { NextResponse } from "next/server";
import type { z } from "zod/v4";
import { getCurrentUser } from "@/lib/auth/auth";
import { getSessionIdFromRequest } from "@/lib/auth/session";
import type { PreparationOwner } from "@/lib/db/services/build-preparation";
import { getProjectByIdForOwner } from "@/lib/db/services/projects";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";

const MAX_PROJECT_ID_CHARS = 200;

export function preparationError(status: number, error: string, message: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, message, ...extra }, { status });
}

/**
 * The account comes from the session, never from the body; the project id in
 * the URL is only a pointer, proven to be the account's own. A guest's
 * unclaimed session project is claimed on the way, as everywhere else
 * (`getProjectByIdForOwner`), which is how a draft survives the return from
 * sign-in. «Not found» and «not yours» get the same 404.
 */
export async function resolvePreparationOwner(
  request: Request,
  projectIdParam: string,
): Promise<{ owner: PreparationOwner; user: PreparationUser; projectName: string | null } | { response: NextResponse }> {
  const user = await getCurrentUser(request);
  if (!user?.id) {
    return { response: preparationError(401, "unauthorized", "Logga in för att spara och bekräfta byggunderlaget.") };
  }
  const projectId = projectIdParam.trim();
  const project = projectId && projectId.length <= MAX_PROJECT_ID_CHARS
    ? await getProjectByIdForOwner(projectId, { userId: user.id, sessionId: getSessionIdFromRequest(request) })
    : null;
  if (!project || project.user_id !== user.id) {
    return { response: preparationError(404, "not_found", "Projektet hittades inte.") };
  }
  return {
    owner: { userId: user.id, projectId: project.id },
    // An unsaved campaign account carries the company's name, not a person's (as `alina-local.ts`).
    user: { id: user.id, name: isUnclaimedCampaignAccount(user) ? null : user.name ?? null, email: user.email ?? null },
    // Alina's question names the project it is about (pilot 2 F4, 2026-12-14).
    projectName: typeof project.name === "string" && project.name.trim() ? project.name.trim() : null,
  };
}

/** The signed-in account behind an owner: Alina's audience check and her greeting read it (L5c PR N). */
export type PreparationUser = { id: string; name: string | null; email: string | null };

/** A strict body or a 422 that names the issues. Unreadable JSON is a schema error too. */
export async function readStrictBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<{ body: T } | { response: NextResponse }> {
  const raw = await request.json().catch(() => undefined);
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return { response: preparationError(422, "invalid_body", "Underlaget kunde inte läsas.", { details: parsed.error.issues }) };
  }
  return { body: parsed.data };
}
