import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kostnadsfriPages } from "@/lib/db/schema";
import { readQuickDemo, type QuickDemo } from "@/lib/kostnadsfri/quick-access";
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
): Promise<T | null> {
  assertDbConfigured();
  return db.transaction(async tx => {
    const [page] = await tx.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.slug, slug)).for("update");
    const draft = page && readQuickDemo(page);
    if (!draft) return null;
    const { result, next, event } = change(page, draft);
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
