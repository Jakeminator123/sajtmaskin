import { and, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/lib/db/client";
import {
  engineChats, engineVersions, generationBillings as billings,
  kostnadsfriCampaignEntitlements as entitlements, kostnadsfriMailEvents as mail,
} from "@/lib/db/schema";
import type { KostnadsfriQuickBuilderStats } from "@/lib/kostnadsfri/mail-register-contract";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import {
  hasQuickBuilderCampaignMarker, QUICK_BUILDER_CAMPAIGN_PHASES, readQuickBuilderCampaignMarker,
  type QuickBuilderCampaignMarker,
} from "@/lib/kostnadsfri/quick-builder-campaign";
import type { KostnadsfriPage } from "./shared";

const edit = alias(engineVersions, "quick_edit_version");
const BATCH_SIZE = 2000;

function readBuilderFacts(slugs: string[]) {
  const approvedRevision = sql<string>`${billings.price_breakdown} ->> 'quickBuilderVerifiedRevision'`;
  return db.select({
    slug: entitlements.invitation_slug,
    pageId: entitlements.kostnadsfri_page_id,
    projectId: engineChats.projectId,
    chatId: engineChats.id,
    initialVersionId: engineVersions.id,
    mailMessageId: mail.message_id,
    // A later in-place edit can reset verification on this version. The receipt
    // still proves the original approved revision consumed the campaign phase.
    completedEdits: sql<number>`count(distinct case when length(${approvedRevision}) = 32 and (
      ${edit.filesRevision} <> (${approvedRevision})
      or (${edit.releaseState} = 'promoted' and ${edit.verificationState} = 'passed')
    ) then ${billings.campaign_phase} end)`.mapWith(Number),
    missingVersions: sql<number>`count(${billings.id}) - count(${edit.id})`.mapWith(Number),
  }).from(entitlements)
    .innerJoin(engineChats, and(eq(engineChats.id, entitlements.initial_chat_id), eq(engineChats.projectId, entitlements.project_id)))
    .innerJoin(engineVersions, and(eq(engineVersions.id, entitlements.initial_version_id), eq(engineVersions.chatId, engineChats.id)))
    .leftJoin(mail, and(eq(mail.message_id, entitlements.mail_message_id), eq(mail.slug, entitlements.invitation_slug),
      or(isNull(mail.kostnadsfri_page_id), eq(mail.kostnadsfri_page_id, entitlements.kostnadsfri_page_id)),
      eq(mail.outcome, "accepted"), isNotNull(mail.smtp_accepted_at)))
    .leftJoin(billings, and(eq(billings.campaign_entitlement_id, entitlements.id),
      eq(billings.campaign_free_applied, true),
      inArray(billings.campaign_phase, [...QUICK_BUILDER_CAMPAIGN_PHASES])))
    .leftJoin(edit, and(eq(edit.id, billings.version_id), eq(edit.chatId, engineChats.id),
      eq(billings.chat_id, engineChats.id), ne(edit.id, engineVersions.id)))
    .where(inArray(entitlements.invitation_slug, slugs))
    .groupBy(entitlements.invitation_slug, entitlements.kostnadsfri_page_id, engineChats.projectId,
      engineChats.id, engineVersions.id, mail.message_id);
}

type RegisterPage = Pick<KostnadsfriPage, "slug" | "extra_data"> & { id: number | string };

/** A reserved phase counts only once the verified version has been promoted and consumed its free slot. */
export async function getKostnadsfriQuickBuilderBySlug(pages: readonly RegisterPage[]) {
  const result = new Map<string, KostnadsfriQuickBuilderStats | null>();
  const bindings = new Map<string, { pageId: number | string; marker: QuickBuilderCampaignMarker }>();
  for (const page of pages) {
    if (!hasQuickBuilderCampaignMarker(page.extra_data)) {
      result.set(page.slug, { activated: false, completedEdits: 0, mailMessageId: null });
      continue;
    }
    result.set(page.slug, null);
    const marker = readQuickBuilderCampaignMarker(page.extra_data);
    if (marker) bindings.set(page.slug, { pageId: page.id, marker });
  }
  const slugs = [...bindings.keys()];
  for (let offset = 0; offset < slugs.length; offset += BATCH_SIZE) {
    const facts = await readBuilderFacts(slugs.slice(offset, offset + BATCH_SIZE)).catch(() => []);
    for (const row of facts) {
      const binding = bindings.get(row.slug);
      if (!binding || !sameKostnadsfriPageId(binding.pageId, row.pageId) || binding.marker.projectId !== row.projectId ||
          binding.marker.chatId !== row.chatId || binding.marker.initialVersionId !== row.initialVersionId ||
          row.missingVersions > 0) continue;
      result.set(row.slug, {
        activated: true,
        completedEdits: row.completedEdits,
        mailMessageId: row.mailMessageId && /^[a-f0-9]{32}$/.test(row.mailMessageId) ? row.mailMessageId : null,
      });
    }
  }
  return result;
}
