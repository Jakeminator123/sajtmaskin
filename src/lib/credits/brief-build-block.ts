import { dbConfigured } from "@/lib/db/client";
import { hasKostnadsfriCampaignEntitlement } from "@/lib/db/services/kostnadsfri-campaign";
import type { User } from "@/lib/db/services/shared";
import { isTestUser } from "@/lib/db/services/users";
import { readAccountBuildBlock, type AccountBuildBlock } from "./quality-gate-build-block";

export { accountBuildBlockResponse, qualityGateBuildBlockResponse } from "./quality-gate-build-block";

/**
 * F07 step 2 (D04, point B): the Deep Brief (`/api/ai/brief`) is a build's
 * first model call, so the account's build block refuses it like the build
 * start does (`prepareGenerationCredits`): the quality-gate block, and since
 * F07 step 5 the cap on orders that ended without a version at cost 0. Test
 * accounts are never blocked, and neither is a project with a free-build
 * invitation: the build start decides whether its campaign benefit applies.
 * Every read fails open, like the build start's: a failed invitation read or
 * an unreadable block lets the brief run. `projectId`: the caller's own
 * project, or null for a new one.
 */
export async function readBriefQualityGateBuildBlock(input: {
  user: User;
  projectId: string | null;
}): Promise<AccountBuildBlock | null> {
  if (!dbConfigured || isTestUser(input.user)) return null;
  if (input.projectId) {
    try {
      if (await hasKostnadsfriCampaignEntitlement(input.projectId, input.user.id)) return null;
    } catch (error) {
      console.warn("[credits] Project invitation unreadable; the brief skips the build block:", error);
      return null;
    }
  }
  return readAccountBuildBlock(input.user.id);
}
