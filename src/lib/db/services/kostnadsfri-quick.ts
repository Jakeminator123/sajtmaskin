import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kostnadsfriCampaignEntitlements, kostnadsfriPages, users } from "@/lib/db/schema";
import { isPageAccessible } from "@/lib/kostnadsfri";
import { newQuickDemo, quickEnabled, readQuickDemo, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { hasQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import { isQuickSite, type QuickSite } from "@/lib/kostnadsfri/quick-site";
import { unsubscribedAtFromExtra } from "@/lib/kostnadsfri/unsubscribe";
import { isUnclaimedCampaignAccount } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import { kostnadsfriEventPath, type KostnadsfriAnalyticsEvent } from "@/lib/kostnadsfri/analytics-paths";
import { recordPageView } from "./analytics";
import { assertDbConfigured, type KostnadsfriPage } from "./shared";

/** Patch this key under a row lock. Opt-outs and unrelated profile updates survive. */
export async function withQuickDemo<T>(
  slug: string,
  change: (page: KostnadsfriPage, draft: QuickDemo) => {
    result: T; next?: QuickDemo; event?: { kind: Exclude<KostnadsfriAnalyticsEvent, "besok">;
      sessionId: string; userId?: string; userAgent?: string; correlation?: string };
  },
  ownerId?: string,
  settlingLease?: string,
): Promise<T | null> {
  assertDbConfigured();
  return db.transaction(async tx => {
    const [page] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.slug, slug)).for("update");
    const draft = page && readQuickDemo(page);
    if (!draft) return null;
    // The transfer path takes FOR UPDATE on this same user. A model response
    // returning after ownership transfer must never overwrite the saved draft.
    const [owner] = ownerId ? await tx.select({ provider: users.provider }).from(users)
      .where(and(eq(users.id, ownerId), eq(users.email, kostnadsfriCampaignEmail(slug)))).for("share") : [];
    const unavailable = Boolean(ownerId) && !isUnclaimedCampaignAccount(owner);
    const { result, next, event } = unavailable
      ? { result: null, next: settlingLease && draft.pending?.lease === settlingLease && draft.demoUserId === ownerId
        ? { ...draft, pending: null } : undefined, event: undefined }
      : change(page, draft);
    if (next) {
      await tx.update(kostnadsfriPages).set({
        extra_data: sql`jsonb_set(coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb), '{quickDemo}', ${JSON.stringify(next)}::jsonb)`,
        updated_at: new Date(),
      }).where(eq(kostnadsfriPages.id, page.id));
    }
    if (event) {
      await recordPageView(kostnadsfriEventPath(slug, event.kind), event.sessionId, event.userId,
        undefined, event.userAgent, event.correlation, tx);
    }
    return result;
  });
}

/**
 * Ger en inbjudan som saknar snabbförslag ett, under radlås. Ett befintligt
 * utkast returneras orört, och ett utgånget eller ogiltigt skrivs aldrig över:
 * då gäller den vanliga inbjudan. Avregistrerade och utgångna sidor får inget.
 * En inbjudan som redan är bunden till ett bygge som inte startade från
 * förslaget får inget heller, oavsett vems bygget är: byggaren skulle svara 409.
 */
export async function ensureQuickDemo(
  slug: string,
  prepare: (page: KostnadsfriPage) => QuickSite | null,
): Promise<{ page: KostnadsfriPage; draft: QuickDemo } | null> {
  assertDbConfigured();
  if (!quickEnabled()) return null;
  return db.transaction(async tx => {
    const [page] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.slug, slug)).for("update");
    if (!page) return null;
    const extra = page.extra_data as Record<string, unknown> | null;
    const [binding] = await tx.select({ id: kostnadsfriCampaignEntitlements.id })
      .from(kostnadsfriCampaignEntitlements).where(eq(kostnadsfriCampaignEntitlements.invitation_slug, slug)).limit(1);
    if (binding && !hasQuickBuilderCampaignMarker(extra)) return null;
    const existing = readQuickDemo(page);
    if (existing) return { page, draft: existing };
    if ((extra && Object.hasOwn(extra, "quickDemo")) || hasQuickBuilderCampaignMarker(extra) ||
        !isPageAccessible(page).accessible || unsubscribedAtFromExtra(extra)) return null;
    const site = prepare(page);
    if (!site || !isQuickSite(site)) return null;
    const draft = newQuickDemo(site, page.expires_at ? new Date(page.expires_at) : undefined);
    await tx.update(kostnadsfriPages).set({
      extra_data: sql`jsonb_set(coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb), '{quickDemo}', ${JSON.stringify(draft)}::jsonb)`,
      updated_at: new Date(),
    }).where(eq(kostnadsfriPages.id, page.id));
    return { page, draft };
  });
}
