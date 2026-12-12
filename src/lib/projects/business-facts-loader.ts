/**
 * Server-side read of a project's Företagsuppgifter for the generation stream.
 *
 * Both generation entry points (init in `create-chat-stream-post.ts`, follow-up
 * in `codegen-turn.ts`) call `loadBusinessFactsForProject` with the app project
 * id. A missing project, a missing `project_data` row or a DB hiccup all resolve
 * to `null`: the prompt then simply has no facts block, which is the
 * pre-feature behaviour, and a generation must never fail because of it.
 */
import { getProjectData } from "@/lib/db/services/projects";
import {
  hasBusinessFacts,
  readBusinessFactsFromMeta,
  type BusinessFactsPersisted,
} from "./business-facts-schema";

/**
 * The same read, but a DB error throws instead of reading as «nothing saved».
 * For a caller that must tell the two apart (the register address guard, B9,
 * which lets a turn through on a read error).
 */
export async function readBusinessFactsForProject(
  appProjectId: string | null | undefined,
): Promise<BusinessFactsPersisted | null> {
  const id = appProjectId?.trim();
  if (!id) return null;
  const data = await getProjectData(id);
  const facts = readBusinessFactsFromMeta(
    (data?.meta as Record<string, unknown> | null | undefined) ?? null,
  );
  return hasBusinessFacts(facts) ? facts : null;
}

export async function loadBusinessFactsForProject(
  appProjectId: string | null | undefined,
): Promise<BusinessFactsPersisted | null> {
  try {
    return await readBusinessFactsForProject(appProjectId);
  } catch (error) {
    console.warn("[business-facts] Could not load facts for project", appProjectId?.trim(), error);
    return null;
  }
}
