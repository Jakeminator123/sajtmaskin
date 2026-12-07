import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { appProjects, kostnadsfriCampaignEntitlements } from "@/lib/db/schema";
import { assertDbConfigured } from "./shared";

/**
 * Whether the project is a campaign project of this user: the user owns it and
 * it has a campaign entitlement. Those are the two conditions under which
 * `getKostnadsfriCampaignPolicy` returns a policy at all, but this is a plain
 * read: no row lock, no claim of the entitlement, no restore of its slots.
 *
 * It exists for one thing: the credit gate's 402 says whether the refusal
 * happened in a campaign project (H25), also for a run that is deliberately
 * not evaluated against the campaign (plan mode). It must never decide what a
 * run costs or whether it may start.
 */
export async function isKostnadsfriCampaignProject(
  projectId: string,
  userId: string,
): Promise<boolean> {
  assertDbConfigured();
  const rows = await db
    .select({ id: kostnadsfriCampaignEntitlements.id })
    .from(kostnadsfriCampaignEntitlements)
    .innerJoin(appProjects, eq(appProjects.id, kostnadsfriCampaignEntitlements.project_id))
    .where(
      and(
        eq(kostnadsfriCampaignEntitlements.project_id, projectId),
        eq(appProjects.user_id, userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
