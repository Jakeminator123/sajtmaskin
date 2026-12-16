import { getKostnadsfriPageBySlug } from "@/lib/db/services/kostnadsfri";
import { isPageAccessible, isPageClosed } from "@/lib/kostnadsfri";
import { companyNameFromSlug } from "@/lib/kostnadsfri/company-name";
import {
  extractKostnadsfriOpenClawConfig,
  type KostnadsfriOpenClawConfig,
} from "@/lib/kostnadsfri/openclaw-config";
import { KostnadsfriPage } from "@/components/kostnadsfri/kostnadsfri-page";
import { QuickDemoPage } from "@/components/kostnadsfri/quick-demo-page";
import { getKostnadsfriReentryProject } from "@/lib/db/services/kostnadsfri-campaign";
import { acceptsQuickKey, QUICK_EDIT_LIMIT, readQuickDemoForReentry } from "@/lib/kostnadsfri/quick-access";
import { quickSketchPhotos, renderQuickSiteHtml } from "@/lib/kostnadsfri/quick-site";
import { isThemedQuickSite } from "@/lib/kostnadsfri/quick-site-themed";
import { QUICK_THEMES } from "@/lib/kostnadsfri/quick-site-themes";
import { draftLookOptions } from "@/lib/kostnadsfri/draft-look";
import { buildAlinaStart, buildPersonalAlinaStart } from "@/lib/kostnadsfri/alina-questions";
import { draftSectionRefs } from "@/lib/kostnadsfri/draft-floor";
import { alinaAudience } from "@/lib/avatar/alina-audience";

/**
 * /kostnadsfri/[slug] — Server-side rendered page
 *
 * Works in two modes:
 * 1. With DB record: uses stored company data (name, industry, website)
 * 2. Without DB record: derives company name from slug, password verified deterministically
 *
 * This means ANY slug works — no pre-creation needed.
 * Flow: PasswordGate -> MiniWizard -> follow-up wait -> one init-build -> Builder.
 * With `?visa=<nyckel>` the prepared quick proposal is shown instead, and a
 * verified code leads there too when the invitation has one (verify `quickPath`).
 * The mail's short link (`/q/<27 chars>`) also gets Alina's questions before
 * the builder starts.
 */

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ visa?: string | string[]; mail_id?: string | string[]; variant?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps) {
  const { slug } = await params;

  // Try DB first for a richer title, fall back to slug-derived name
  let companyName = companyNameFromSlug(slug);
  try {
    const page = await getKostnadsfriPageBySlug(slug);
    if (page) {
      companyName = page.company_name;
    }
  } catch {
    // DB not available — use slug-derived name
  }

  return {
    title: `${companyName} — Kostnadsfri webbsida`,
    description: "Skapa din kostnadsfria webbsida med Sajtmaskin.",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function KostnadsfriSlugPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const query = await searchParams;

  // Try to load from DB (for pre-created pages with extra data)
  let companyName = companyNameFromSlug(slug);
  let expiredReason: string | null = null;
  let openclawConfig: KostnadsfriOpenClawConfig | null = null;

  try {
    const page = await getKostnadsfriPageBySlug(slug);
    if (page) {
      if (typeof query?.visa === "string") {
        // Återinträde (2026-12-07): a proposal that opened the builder keeps its keys.
        const quick = readQuickDemoForReentry(page);
        if (quick && acceptsQuickKey(page, quick, query.visa, "view")) {
          const mailId = typeof query.mail_id === "string" && /^[a-f0-9]{32}$/.test(query.mail_id) ? query.mail_id : undefined;
          // Bara mejlets korta länk (27 tecken) får Alinas frågor. Den långa
          // nyckeln (klassiska vägens quickPath och reservlänken) visar
          // förslaget som förut. Med `campaign` i ALINA_AVATAR_AUDIENCE hälsar
          // hon kontaktpersonen med förnamn (H30 PR B); namnet når aldrig
          // byggprompten.
          const start = query.visa.length !== 27 ? undefined
            : alinaAudience().campaign ? buildPersonalAlinaStart(quick.site, page) : buildAlinaStart(quick.site);
          // Kuben visar det som byggs (SKISSGOLV2): delarna skissen har en sektion för är förvalda.
          const alina = start && { ...start, planSections: draftSectionRefs(quick.site), planPhotos: quickSketchPhotos(quick.site) };
          // Utkastets sex utseenden, för väljaren på Alinas kub: bara ett branschtemat utkast.
          const draftLooks = alina && isThemedQuickSite(quick.site)
            ? { site: quick.site, options: draftLookOptions(QUICK_THEMES[quick.site.template].palettes) }
            : undefined;
          return <QuickDemoPage slug={slug} companyName={quick.site.companyName} viewKey={query.visa}
            mailId={mailId} variant={query.variant === "rent" || query.variant === "animated" ? query.variant : undefined}
            initialHtml={renderQuickSiteHtml(quick.site)} initialRemaining={QUICK_EDIT_LIMIT - quick.completed.length}
            alina={alina} draftLooks={draftLooks} />;
        }
      }
      // Check if DB page is still accessible (expiry etc.)
      // Past the end date the code still leads back to a site built on the
      // invitation's unsaved campaign account (återinträde 2026-12-07); an
      // invitation the owner closed by hand stays closed.
      const access = isPageAccessible(page);
      if (!access.accessible &&
          (isPageClosed(page) || !(await getKostnadsfriReentryProject(slug).catch(() => null)))) {
        expiredReason = access.reason ?? "Länken är inte längre giltig.";
      } else {
        companyName = page.company_name;
        openclawConfig = extractKostnadsfriOpenClawConfig(
          page.extra_data as Record<string, unknown> | null,
        );
      }
    }
  } catch {
    // DB not available — continue with slug-derived data
  }

  if (expiredReason) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black text-white">
        <div className="text-center">
          <h1 className="mb-4 text-2xl font-bold">Länken har gått ut</h1>
          <p className="text-gray-400">{expiredReason}</p>
        </div>
      </div>
    );
  }

  return (
    <KostnadsfriPage
      slug={slug}
      companyName={companyName}
      openclawConfig={openclawConfig}
    />
  );
}
