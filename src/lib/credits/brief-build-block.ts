import { dbConfigured } from "@/lib/db/client";
import type { QualityGateBuildBlock } from "@/lib/db/services/generation-billing";
import { hasKostnadsfriCampaignEntitlement } from "@/lib/db/services/kostnadsfri-campaign";
import type { User } from "@/lib/db/services/shared";
import { isTestUser } from "@/lib/db/services/users";
import { readQualityGateBuildBlock } from "./quality-gate-build-block";

export { qualityGateBuildBlockResponse } from "./quality-gate-build-block";

/**
 * F07 step 2 (D04, point B): the Deep Brief (`/api/ai/brief`) is a build's
 * first model call, so the account's quality-gate build block refuses it like
 * the build start does (`prepareGenerationCredits`). Test accounts are never
 * blocked, and neither is a project with a free-build invitation: the build
 * start decides whether its campaign benefit applies. Every read fails open,
 * like the build start's: a failed invitation read or an unreadable block
 * lets the brief run. `projectId`: the caller's own project, or null for a
 * new one.
 */
export async function readBriefQualityGateBuildBlock(input: {
  user: User;
  projectId: string | null;
}): Promise<Extract<QualityGateBuildBlock, { blocked: true }> | null> {
  if (!dbConfigured || isTestUser(input.user)) return null;
  if (input.projectId) {
    try {
      if (await hasKostnadsfriCampaignEntitlement(input.projectId, input.user.id)) return null;
    } catch (error) {
      console.warn("[credits] Project invitation unreadable; the brief skips the build block:", error);
      return null;
    }
  }
  const block = await readQualityGateBuildBlock(input.user.id);
  return block.blocked ? block : null;
}
