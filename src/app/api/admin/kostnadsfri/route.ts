import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { requireAdminAccess } from "@/lib/auth/admin";
import { getMailboxFeedback } from "@/lib/db/services/kostnadsfri-mail-feedback";
import { getKostnadsfriQuickBuilderBySlug } from "@/lib/db/services/kostnadsfri-quick-builder-stats";
import { getKostnadsfriStepFunnel } from "@/lib/db/services/kostnadsfri-step-stats";
import { hashPassword, verifyPassword } from "@/lib/auth/auth";
import {
  createKostnadsfriPage,
  getKostnadsfriGenerationBySlug,
  getKostnadsfriMailEventStats,
  getKostnadsfriPageBySlug,
  getKostnadsfriVisitStats,
  listKostnadsfriPages,
} from "@/lib/db/services/kostnadsfri";
import { hasKostnadsfriPasswordSecret, isPageAccessible } from "@/lib/kostnadsfri";
import { buildKostnadsfriInvite, KostnadsfriInviteError } from "@/lib/kostnadsfri/invite";
import {
  mailTypeFromSource,
  UNKNOWN_KOSTNADSFRI_GENERATION,
} from "@/lib/kostnadsfri/mail-register-contract";

/**
 * Admin view of the kostnadsfri mail-link flow.
 *
 * GET  — pre-created pages + visit statistics per slug (from `page_views`).
 * POST — generate slug, password and link for a company name; optionally save
 *        a DB record so the page gets stored company data and an expiry.
 *
 * The public `POST /api/kostnadsfri` (x-api-key) stays the machine entry; this
 * route is the human one behind the admin session. Both build the invite via
 * `buildKostnadsfriInvite`, so the password shown here is exactly the one the
 * verify route will accept for a slug without a DB record.
 */

const generateSchema = z.object({
  companyName: z.string().trim().min(1, "Företagsnamn krävs").max(120),
  saveRecord: z.boolean().optional(),
  industry: z.string().trim().max(60).optional(),
  website: z.string().trim().max(300).optional(),
  contactEmail: z.email().optional().or(z.literal("")),
  contactName: z.string().trim().max(120).optional(),
  expiresInDays: z.number().int().positive().max(3650).optional(),
});

/**
 * Human-readable truth about a saved row: does the link the admin is about to
 * mail actually open, and with which password? Mirrors the order the verify
 * route uses (accessibility first, then the stored hash).
 */
type InviteWarning = { level: "error" | "info"; message: string };

function describeExistingPage(
  page: NonNullable<Awaited<ReturnType<typeof getKostnadsfriPageBySlug>>>,
  derivedPassword: string,
): InviteWarning {
  const access = isPageAccessible(page);
  if (!access.accessible) {
    return {
      level: "error",
      message: `Sluggen har en sparad sida som inte längre är öppen — besökaren möts av «${access.reason ?? "Denna länk är inte aktiv."}». Ändra eller ta bort raden innan du skickar.`,
    };
  }
  if (!verifyPassword(derivedPassword, page.password_hash)) {
    return {
      level: "error",
      message: `Sluggen har en sparad sida med ett eget lösenord ("${page.company_name}"). Lösenordet som visas här fungerar inte — använd det som sattes när sidan skapades.`,
    };
  }
  return {
    level: "info",
    message: `Sluggen har redan en sparad sida ("${page.company_name}"); länken och lösenordet ovan gäller.`,
  };
}

export async function GET(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  const rawDays = parseInt(req.nextUrl.searchParams.get("days") || "90", 10);
  const days = Number.isFinite(rawDays) && rawDays >= 1 && rawDays <= 3650 ? rawDays : 90;

  try {
    const checkedAt = new Date().toISOString();
    const [rows, visits, generations, mailStats, mailboxFeedback] = await Promise.all([
      listKostnadsfriPages(),
      getKostnadsfriVisitStats(days).catch(() => null),
      getKostnadsfriGenerationBySlug().catch(() => null),
      getKostnadsfriMailEventStats().catch(() => null),
      getMailboxFeedback().catch(() => null),
    ]);

    const quickBuilders = await getKostnadsfriQuickBuilderBySlug(rows);
    // Never throws: a failed read comes back as available=false.
    const stepFunnel = await getKostnadsfriStepFunnel({ days, pages: rows, quickBuilders, checkedAt });
    const pages = rows.map((page) => {
      const access = isPageAccessible(page);
      return {
        slug: page.slug,
        companyName: page.company_name,
        industry: page.industry,
        website: page.website,
        contactEmail: page.contact_email,
        contactName: page.contact_name,
        status: access.accessible ? (page.status ?? "active") : "expired",
        createdAt: page.created_at,
        expiresAt: page.expires_at,
        consumedAt: page.consumed_at,
        sentAt: page.sent_at,
        source: page.source,
        mailType: mailTypeFromSource(page.source),
        quickBuilder: quickBuilders.get(page.slug) ?? null,
        generation:
          generations?.get(page.slug) ??
          (generations
            ? { state: "not-started" as const, completedAt: null, siteId: null }
            : { ...UNKNOWN_KOSTNADSFRI_GENERATION }),
      };
    });

    return NextResponse.json({
      success: true,
      days,
      configured: hasKostnadsfriPasswordSecret(),
      pages,
      stats: visits?.perSlug ?? [],
      recent: visits?.recent ?? [],
      truncated: visits?.truncated ?? false,
      registry: { available: true, complete: true, checkedAt, returned: pages.length },
      analytics: {
        available: visits !== null,
        complete: visits !== null && !visits.truncated,
        windowDays: days,
        checkedAt,
      },
      generationStatus: { available: generations !== null, checkedAt },
      mailboxFeedback,
      mailStats: mailStats
        ? { available: true, ...mailStats }
        : { available: false, total: null, accepted: null, delivered: null, replied: null, byVariant: [] },
      stepFunnel,
    });
  } catch (error) {
    console.error("[API/admin/kostnadsfri] Failed to load:", error);
    return NextResponse.json(
      { success: false, error: "Kunde inte läsa kostnadsfri-data." },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  const admin = await requireAdminAccess(req);
  if (!admin.ok) return admin.response;

  const body = await req.json().catch(() => ({}));
  const parsed = generateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: parsed.error.issues[0]?.message || "Ogiltig begäran." },
      { status: 400 },
    );
  }

  const { companyName, saveRecord, industry, website, contactEmail, contactName, expiresInDays } =
    parsed.data;

  let invite;
  try {
    invite = buildKostnadsfriInvite(companyName);
  } catch (error) {
    if (error instanceof KostnadsfriInviteError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    throw error;
  }

  // The landing page and the verify route prefer a DB row when one exists, so
  // a saved page (expired, or created via the API key with its own password)
  // decides whether the derived password shown here actually works. Always
  // look the slug up — also on the plain "just give me the link" path.
  let existing: Awaited<ReturnType<typeof getKostnadsfriPageBySlug>> = null;
  let lookupFailed = false;
  try {
    existing = await getKostnadsfriPageBySlug(invite.slug);
  } catch (error) {
    console.error("[API/admin/kostnadsfri] Failed to check existing page:", error);
    lookupFailed = true;
  }
  const warning: InviteWarning | undefined = existing
    ? describeExistingPage(existing, invite.password)
    : lookupFailed
      ? {
          level: "error",
          message:
            "Kunde inte kontrollera mot databasen — om en sparad sida finns för sluggen gäller dess lösenord och giltighetstid, inte det som visas här.",
        }
      : undefined;

  if (!saveRecord) {
    return NextResponse.json({ success: true, invite, saved: false, warning });
  }

  if (lookupFailed) {
    return NextResponse.json(
      { success: false, error: "Länken skapades men databasen svarade inte.", invite, warning },
      { status: 500 },
    );
  }
  if (existing) {
    return NextResponse.json(
      {
        success: false,
        error: `Det finns redan en sparad sida för "${invite.slug}".`,
        invite,
        warning,
      },
      { status: 409 },
    );
  }

  try {
    await createKostnadsfriPage({
      slug: invite.slug,
      passwordHash: hashPassword(invite.password),
      companyName: invite.companyName,
      industry: industry || undefined,
      website: website || undefined,
      contactEmail: contactEmail || undefined,
      contactName: contactName || undefined,
      expiresAt: expiresInDays
        ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
        : undefined,
    });

    return NextResponse.json({ success: true, invite, saved: true });
  } catch (error) {
    console.error("[API/admin/kostnadsfri] Failed to save page:", error);
    return NextResponse.json(
      { success: false, error: "Länken skapades men kunde inte sparas i databasen.", invite },
      { status: 500 },
    );
  }
}
