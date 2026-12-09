import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kostnadsfriPages } from "@/lib/db/schema";
import { quickEnabled, readQuickDemo, readQuickDemoForReentry, sameQuickCompany } from "@/lib/kostnadsfri/quick-access";
import { prepareQuickMailTokens, quickMailPageId, quickMailTraceForToken, type QuickMailTrace } from "@/lib/kostnadsfri/quick-mail-link";
import { withQuickDemo } from "./kostnadsfri-quick";

export async function registerQuickMailLink(
  slug: string,
  company: { name: string; orgNumber?: string; email?: string },
  trace: QuickMailTrace,
) {
  return withQuickDemo(slug, (page, draft) => {
    if (!sameQuickCompany(page, company.name, company.orgNumber, company.email)) return { result: null };
    const { view, image, next } = prepareQuickMailTokens(page, draft, trace);
    return { next, result: { page, draft, view, image } };
  });
}

async function resolveQuickMailToken(token: string, scope: "view" | "image") {
  const id = quickMailPageId(token);
  if (!id || !quickEnabled()) return null;
  const [page] = await db.select().from(kostnadsfriPages).where(eq(kostnadsfriPages.id, id)).limit(1);
  // The mail link keeps leading back to a builder it opened (återinträde 2026-12-07); the image does not.
  const draft = page && (scope === "view" ? readQuickDemoForReentry(page) : readQuickDemo(page));
  const trace = draft ? quickMailTraceForToken(token, page, draft, scope) : null;
  // `trace` is the mail the token was issued for (server-verified), used for the click row.
  return draft && trace ? { page, draft, trace } : null;
}

export const resolveQuickReadToken = (token: string) => resolveQuickMailToken(token, "view");
export const resolveQuickImageToken = (token: string) => resolveQuickMailToken(token, "image");
