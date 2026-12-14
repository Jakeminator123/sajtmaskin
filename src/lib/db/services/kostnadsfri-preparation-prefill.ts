import { and, eq } from "drizzle-orm";
import { db, dbConfigured } from "@/lib/db/client";
import { kostnadsfriCampaignEntitlements, kostnadsfriPages } from "@/lib/db/schema";
import type { QuickStartPrefillInput } from "@/lib/builder/preparation/prefill-quick-start";
import { alinaCompanyFacts } from "@/lib/kostnadsfri/alina-start-prompt";
import { extractKostnadsfriCompanyProfile, registerAddressForAnalysis } from "@/lib/kostnadsfri/company-profile";
import { readQuickDemoForReentry } from "@/lib/kostnadsfri/quick-access";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import { readQuickStartRecord } from "@/lib/kostnadsfri/quick-start";
import type { PreparationOwner } from "./build-preparation";
import type { KostnadsfriPage } from "./shared";

/**
 * The campaign's side of the mail customer's prefill (leverans 5, PR O): what
 * the company answered and chose on the proposal page, for the project the
 * invitation's builder opened. Reads only; it decides nothing about cost,
 * quota or the start.
 */

/**
 * The prefill's input from the invitation page, or `null` when it does not
 * apply. The same conditions as the first build's own reads
 * (`readCampaignFirstBuildInput`, `readCampaignRegisterAddress`): the page is
 * the invitation's own, its builder marker points at this project, the start
 * was stored for the marker's chat, and the draft may still be read (the flag
 * on, the company not opted out, the invitation not closed by hand).
 */
export function quickStartPrefillFromPage(
  page: KostnadsfriPage,
  invitationSlug: string,
  projectId: string,
): QuickStartPrefillInput | null {
  if (page.slug !== invitationSlug) return null;
  const marker = readQuickBuilderCampaignMarker(page.extra_data);
  if (!marker || marker.projectId !== projectId) return null;
  const record = readQuickStartRecord(page.extra_data);
  if (!record || record.projectId !== projectId || record.chatId !== marker.chatId) return null;
  const draft = readQuickDemoForReentry(page);
  if (!draft) return null;
  return {
    record,
    site: draft.site,
    company: alinaCompanyFacts(page, draft.site),
    registerAddress: registerAddressForAnalysis(
      extractKostnadsfriCompanyProfile(page.extra_data as Record<string, unknown> | null),
    ),
  };
}

/**
 * One read: the project's invitation, bound to this account, joined to its
 * page. The binding (`user_id`) is the owner check, as in
 * `readCampaignRegisterAddress`: the campaign account until the company saves
 * it, and the company's own account after the takeover. Any other account, or
 * a project without an invitation (every ordinary project), gets `null`.
 */
export async function readQuickStartPrefill(owner: PreparationOwner): Promise<QuickStartPrefillInput | null> {
  if (!dbConfigured) throw new Error("Database not configured.");
  const [row] = await db
    .select({ page: kostnadsfriPages, invitationSlug: kostnadsfriCampaignEntitlements.invitation_slug })
    .from(kostnadsfriCampaignEntitlements)
    .innerJoin(kostnadsfriPages, eq(kostnadsfriPages.id, kostnadsfriCampaignEntitlements.kostnadsfri_page_id))
    .where(and(
      eq(kostnadsfriCampaignEntitlements.project_id, owner.projectId),
      eq(kostnadsfriCampaignEntitlements.user_id, owner.userId),
    ))
    .limit(1);
  return row ? quickStartPrefillFromPage(row.page, row.invitationSlug, owner.projectId) : null;
}
