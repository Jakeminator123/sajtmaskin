import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v4";
import { hashPassword } from "@/lib/auth/auth";
import {
  createKostnadsfriPage,
  createKostnadsfriPageWithMailEvent,
  insertQuickInvitation,
  getKostnadsfriGenerationBySlug,
  getKostnadsfriPageBySlug,
  getKostnadsfriVisitStats,
  listKostnadsfriPagesAfterId,
  listKostnadsfriPages,
  markKostnadsfriPageSent,
  recordKostnadsfriMailEventForSubscribedPage,
} from "@/lib/db/services/kostnadsfri";
import {
  findKostnadsfriSuppressions,
  getKostnadsfriSuppression,
  listKostnadsfriSuppressions,
} from "@/lib/db/services/kostnadsfri-mail-suppressions";
import { kostnadsfriSuppressionKey, unsubscribedAtFromExtra } from "@/lib/kostnadsfri/unsubscribe";
import type { KostnadsfriPage } from "@/lib/db/services/shared";
import { getAppBaseUrl } from "@/lib/app-url";
import { EMPTY_QUICK_STATS, kostnadsfriVisitPath, type KostnadsfriQuickStats } from "@/lib/kostnadsfri/analytics-paths";
import {
  findPersonalIdentityViolations,
  hasInvalidOrgNumber,
  normalizeKostnadsfriCompanyProfile,
  sanitizeProfileViolationFields,
} from "@/lib/kostnadsfri/company-profile";
import { generateSlug } from "@/lib/kostnadsfri/index";
import { newQuickDemo, quickEnabled, quickInviteUrl, readQuickDemo, sameQuickCompany } from "@/lib/kostnadsfri/quick-access";
import { isQuickSite, prepareQuickSite } from "@/lib/kostnadsfri/quick-site";
import { registerQuickMailLink } from "@/lib/db/services/kostnadsfri-quick-mail-link";
import { ensureQuickDemo } from "@/lib/db/services/kostnadsfri-quick";
import { getKostnadsfriQuickBuilderBySlug } from "@/lib/db/services/kostnadsfri-quick-builder-stats";
import {
  getKostnadsfriAccountSavedBySlug,
  getKostnadsfriRegisterSteps,
} from "@/lib/db/services/kostnadsfri-step-stats";
import { prepareQuickEmailImage } from "@/lib/kostnadsfri/quick-email-image";
import { hasQuickPageGif } from "@/lib/kostnadsfri/quick-email-gif-store";
import { hasKostnadsfriApiKey } from "@/lib/kostnadsfri/api-key";
import type { QuickDemo } from "@/lib/kostnadsfri/quick-access";
import { buildKostnadsfriInvite, KostnadsfriInviteError } from "@/lib/kostnadsfri/invite";
import { normalizeKostnadsfriOpenClawConfig } from "@/lib/kostnadsfri/openclaw-config";
import {
  KOSTNADSFRI_MAIL_SOURCE_ANIMATED,
  KOSTNADSFRI_MAIL_SOURCE_TEXT,
  UNKNOWN_KOSTNADSFRI_GENERATION,
  type KostnadsfriGeneration,
  type KostnadsfriQuickBuilderStats,
  type KostnadsfriRegisterSteps,
} from "@/lib/kostnadsfri/mail-register-contract";

/** Window for the register's step read; the same as the visit analytics. */
const REGISTER_WINDOW_DAYS = 90;
const NO_REGISTER_STEPS: KostnadsfriRegisterSteps = { byMail: [], unlinked: {} };

/**
 * Machine entry for the kostnadsfri mail-link flow. Requires
 * KOSTNADSFRI_API_KEY in the x-api-key header.
 *
 * POST — create a password-protected company landing page at
 *        /kostnadsfri/[slug]. Password can be provided explicitly, or omitted
 *        to auto-generate a deterministic password from the slug + secret seed.
 *        With `sentAt` the call is an upsert instead: an existing slug records
 *        the send (200) rather than conflicting (409).
 * GET  — the send register: every stored page without credentials, newest
 *        first. Backs the external mail tool and `/admin/kostnadsfri`.
 */

const createSchema = z.object({
  quickPreview: z.boolean().optional(),
  quickMailTrace: z.object({
    mailId: z.string().length(32).regex(/^[a-f0-9]{32}$/),
    variant: z.enum(["rent", "animated"]),
  }).strict().optional(),
  companyName: z.string().trim().min(1, "Company name is required").max(200),
  industry: z.string().trim().max(200).optional(),
  website: z.string().max(2_048).optional(),
  contactEmail: z.string().max(320).email().optional(),
  contactName: z.string().max(200).optional(),
  password: z
    .string()
    .min(4, "Password must be at least 4 characters")
    .max(256, "Password is too long")
    .optional(),
  expiresInDays: z.number().int().min(1).max(3_650).optional(),
  /**
   * When the invite mail went out. ISO 8601 **with** timezone (`Z` or `±HH:MM`):
   * a timezone-aware Python `datetime.now(timezone.utc).isoformat()` passes,
   * a naive `datetime.now().isoformat()` is rejected with 400 — an ambiguous
   * timestamp is worse than none in a register. Presence turns the call into
   * an upsert; absence keeps the original create-only behaviour.
   */
  sentAt: z.string().datetime({ offset: true }).optional(),
  /** Who registered the send, e.g. `python-utskick`. Defaults to `api`. */
  source: z.string().min(1).max(60).optional(),
  openclaw: z
    .object({
      roleLabel: z.string().trim().min(1).max(80).optional(),
      introTitle: z.string().trim().min(1).max(120).optional(),
      introBody: z.string().trim().min(1).max(320).optional(),
      starterPrompts: z.array(z.string().trim().min(1).max(120)).max(3).optional(),
    })
    .optional(),
  /**
   * Bolagsfakta från utskicksverktyget. Medvetet otypad här och normaliserad av
   * `normalizeKostnadsfriCompanyProfile`: guarden nedan ska se den **råa**
   * nyckeluppsättningen, så ett fält som inte finns i allowlisten kan fälla
   * requesten i stället för att tyst försvinna. Fältlista och motiv:
   * `src/lib/kostnadsfri/company-profile.ts`.
   */
  profile: z
    .record(z.string(), z.unknown())
    .refine((profile) => JSON.stringify(profile).length <= 100_000, "Profile payload is too large")
    .optional(),
  /** Additive one-row-per-message receipt. Old callers may omit it. */
  mailEvent: z
    .object({
      messageId: z.string().regex(/^[a-f0-9]{32}$/),
      flowId: z.string().trim().min(1).max(120),
      step: z.enum(["first", "follow"]),
      variant: z.enum(["text", "animated"]),
      sender: z.email().max(320),
      recipient: z.email().max(320),
      scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
      smtpAcceptedAt: z.string().datetime({ offset: true }).nullable().optional(),
      deliveredAt: z.string().datetime({ offset: true }).nullable().optional(),
      repliedAt: z.string().datetime({ offset: true }).nullable().optional(),
      outcome: z.enum(["scheduled", "accepted", "uncertain", "failed"]),
      /**
       * Optional campaign label for the funnel breakdown (2026-12-08), e.g. the
       * dash campaign's name. Not part of the message's identity: a retry with
       * or without it is the same mail. `null`, an empty or a blank string mean
       * no label (stored as null), so a sender without one never fails the
       * whole registration.
       */
      campaign: z.string().trim().max(80).nullable().optional(),
    })
    .optional(),
});

/** Default `source` when a send is registered without naming its origin. */
const DEFAULT_SEND_SOURCE = "api";

/** Hard cap on the register read so the list can never grow unbounded. */
const LIST_LIMIT = 2000;

/** Cap on the suppression list in a register response; `complete` says when it cut. */
const SUPPRESSION_LIST_LIMIT = 10_000;

/** Konstant 500-text: felutdata får inte variera med det underliggande felet. */
const INTERNAL_ERROR_MESSAGE = "Internt fel. Försök igen senare.";

/**
 * Loggar ett oväntat fel med bara uttryckligt säker metadata — felets typ,
 * aldrig dess meddelande, `cause`, query eller parametrar.
 */
function logKostnadsfriFailure(operation: string, error: unknown) {
  const kind = error instanceof Error ? error.name : typeof error;
  console.error(`[API/kostnadsfri] Failed to ${operation} (${kind})`);
}

const isAuthorized = hasKostnadsfriApiKey;

function unauthorized() {
  return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
}

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Register-safe view of a row: never the password hash, never `extra_data`
 * (which is handed to the browser after a successful password verification).
 */
function serializePage(
  page: KostnadsfriPage,
  visits?: { visits: number; verified: number; started: number; quick: KostnadsfriQuickStats },
  options: {
    analyticsAvailable?: boolean;
    generation?: KostnadsfriGeneration;
    quickBuilder?: KostnadsfriQuickBuilderStats | null;
    steps?: KostnadsfriRegisterSteps | null;
    accountSaved?: boolean | null;
    /** When the row's contact address went onto the suppression list, if it has. */
    addressSuppressedAt?: string | null;
  } = {},
) {
  const analyticsAvailable = options.analyticsAvailable !== false;
  // The register's `unsubscribedAt` means «do not mail this row»: the company's
  // own opt-out or its contact address on the suppression list, whichever came first.
  const ownOptOut = unsubscribedAtFromExtra(page.extra_data);
  const addressOptOut = options.addressSuppressedAt ?? null;
  const unsubscribedAt =
    ownOptOut && addressOptOut ? (ownOptOut <= addressOptOut ? ownOptOut : addressOptOut) : (ownOptOut ?? addressOptOut);
  return {
    slug: page.slug,
    companyName: page.company_name,
    contactEmail: page.contact_email,
    contactName: page.contact_name,
    status: page.status,
    sentAt: toIso(page.sent_at),
    source: page.source,
    createdAt: toIso(page.created_at),
    expiresAt: toIso(page.expires_at),
    unsubscribedAt,
    visits: analyticsAvailable ? (visits?.visits ?? 0) : null,
    verified: analyticsAvailable ? (visits?.verified ?? 0) : null,
    started: analyticsAvailable ? (visits?.started ?? 0) : null,
    ...(options.analyticsAvailable !== undefined && {
      quick: analyticsAvailable ? (visits?.quick ?? EMPTY_QUICK_STATS) : null,
    }),
    generation: options.generation ?? { ...UNKNOWN_KOSTNADSFRI_GENERATION },
    ...(options.quickBuilder !== undefined && { quickBuilder: options.quickBuilder }),
    ...(options.steps !== undefined && { steps: options.steps }),
    ...(options.accountSaved !== undefined && { accountSaved: options.accountSaved }),
  };
}

export async function POST(request: NextRequest) {
  try {
    if (!isAuthorized(request)) return unauthorized();

    const body = await request.json().catch(() => ({}));
    const validation = createSchema.safeParse(body);

    if (!validation.success) {
      return NextResponse.json(
        { success: false, error: "Validation failed", details: validation.error.issues },
        { status: 400 },
      );
    }

    const {
      companyName,
      industry,
      website,
      contactEmail,
      contactName,
      password: explicitPassword,
      expiresInDays,
      sentAt,
      source,
      openclaw,
      profile,
      mailEvent,
      quickMailTrace,
    } = validation.data;

    if (quickMailTrace && (validation.data.quickPreview !== true || sentAt || mailEvent)) {
      return NextResponse.json({ success: false, error: "quickMailTrace requires an unsent quick preview request" }, { status: 400 });
    }

    const expectedMailSource = mailEvent
      ? mailEvent.variant === "text"
        ? KOSTNADSFRI_MAIL_SOURCE_TEXT
        : KOSTNADSFRI_MAIL_SOURCE_ANIMATED
      : null;
    if (mailEvent) {
      if (mailEvent.outcome === "accepted") {
        if (source !== expectedMailSource) {
          return NextResponse.json(
            { success: false, error: `source must be ${expectedMailSource} for this mailEvent` },
            { status: 400 },
          );
        }
        if (!sentAt || !mailEvent.smtpAcceptedAt) {
          return NextResponse.json(
            { success: false, error: "accepted mailEvent requires sentAt and smtpAcceptedAt" },
            { status: 400 },
          );
        }
        if (new Date(sentAt).getTime() !== new Date(mailEvent.smtpAcceptedAt).getTime()) {
          return NextResponse.json(
            { success: false, error: "sentAt must equal mailEvent.smtpAcceptedAt" },
            { status: 400 },
          );
        }
      } else if (sentAt || source || mailEvent.smtpAcceptedAt) {
        return NextResponse.json(
          {
            success: false,
            error: "non-accepted mailEvent must not include sentAt, source or smtpAcceptedAt",
          },
          { status: 400 },
        );
      }
    }

    // Personnummer och ledamöters hemadresser finns i källan men hör inte i en
    // sajt, och `extra_data` går både till browsern och in i wizarden. Fältnamn
    // i svaret, aldrig värdet — ett personnummer ska inte vidare till loggar.
    const identityViolations = sanitizeProfileViolationFields(
      findPersonalIdentityViolations(profile),
    );
    if (identityViolations.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: "Profilen innehåller personnummerformade värden och avvisades.",
          fields: identityViolations,
        },
        { status: 400 },
      );
    }
    if (hasInvalidOrgNumber(profile)) {
      return NextResponse.json(
        { success: false, error: "profile.orgNumber måste vara ett organisationsnummer." },
        { status: 400 },
      );
    }
    const companyProfile = normalizeKostnadsfriCompanyProfile(profile);

    // The slug is pure (no seed involved), so an existing row can be looked
    // up — and a send registered on it — without the password seed at all.
    // Only the create path below needs `buildKostnadsfriInvite`.
    const slug = generateSlug(companyName.trim());
    if (!slug) {
      return NextResponse.json(
        { success: false, error: "Kunde inte skapa en giltig länk av företagsnamnet." },
        { status: 400 },
      );
    }

    const existing = await getKostnadsfriPageBySlug(slug);
    const preparingQuick = validation.data.quickPreview === true && !sentAt && !mailEvent && quickEnabled();
    const quickLinks = async (row: KostnadsfriPage, draft: QuickDemo) => {
      const quickPreviewUrl = quickInviteUrl(row, draft);
      if (!quickMailTrace) return { quickPreviewUrl };
      const linked = await registerQuickMailLink(row.slug, {
        name: companyName, orgNumber: companyProfile?.orgNumber, email: contactEmail,
      }, quickMailTrace);
      if (!linked) return null;
      const fallback = new URL(quickInviteUrl(linked.page, linked.draft));
      // D1 (2026-12-07): the short link alone may open and start; new mail links carry no fragment.
      const mailUrl = new URL(`/q/${linked.view}`, fallback.origin);
      const imageStatus = await prepareQuickEmailImage(linked.image, linked.draft.site).catch(() => "unavailable");
      // The same /q-image key serves the page's uploaded GIF, so it is usable without the screenshot.
      const gifReady = imageStatus !== "ready" && await hasQuickPageGif(linked.page.id).catch(() => false);
      return {
        quickPreviewUrl: fallback.href, quickMailUrl: mailUrl.href,
        ...((imageStatus === "ready" || gifReady) && { quickPreviewImageUrl: new URL(`/q-image/${linked.image}`, fallback.origin).href }),
        ...(imageStatus === "pending" && !gifReady && { quickPreviewImagePending: true }),
      };
    };
    const quickLinkResponse = async (row: KostnadsfriPage, draft: QuickDemo) => {
      const links = await quickLinks(row, draft);
      if (!links) return null;
      return NextResponse.json({ success: true, updated: true, ...links,
        page: { id: row.id, ...serializePage(row), url: getAppBaseUrl() + kostnadsfriVisitPath(slug) } },
        { headers: { "Cache-Control": "private, no-store" } });
    };
    const quickRetry = async (row: KostnadsfriPage) => {
      const draft = readQuickDemo(row);
      if (!draft || !sameQuickCompany(row, companyName, companyProfile?.orgNumber, contactEmail)) return null;
      return quickLinkResponse(row, draft);
    };
    // An invitation row that exists without a proposal gets one through the same
    // call, with the row's own facts first (same mapping as the verify route).
    const quickPrepare = async (row: KostnadsfriPage) => {
      if (readQuickDemo(row) || !sameQuickCompany(row, companyName, companyProfile?.orgNumber, contactEmail)) return null;
      const prepared = await ensureQuickDemo(slug, (locked) => {
        const stored = normalizeKostnadsfriCompanyProfile(
          (locked.extra_data as { profile?: unknown } | null)?.profile,
        ) ?? companyProfile;
        return prepareQuickSite({
          companyName: locked.company_name,
          industry: locked.industry ?? industry,
          businessDescription: stored?.businessDescription,
          registeredOffice: stored?.registeredOffice,
          city: stored?.city,
          orgNumber: stored?.orgNumber,
          registeredAt: stored?.registeredAt,
        });
      });
      if (!prepared || !sameQuickCompany(prepared.page, companyName, companyProfile?.orgNumber, contactEmail)) return null;
      return quickLinkResponse(prepared.page, prepared.draft);
    };
    // The suppression list holds the address itself, whatever company the mail
    // is for: no mail link is prepared and no mail receipt is taken for it. A
    // list that cannot be read (also before its migration has run) stops nothing
    // here; the company row's own opt-out below still applies.
    const mailTarget = mailEvent?.recipient ?? contactEmail ?? existing?.contact_email;
    if ((mailEvent || preparingQuick) && mailTarget) {
      const suppressed = await getKostnadsfriSuppression(mailTarget).catch((error: unknown) => {
        logKostnadsfriFailure("read the suppression list", error);
        return null;
      });
      if (suppressed) {
        return NextResponse.json(
          { success: false, error: "The address unsubscribed before this mail", code: "address_suppressed" },
          { status: 409 },
        );
      }
    }
    if (existing) {
      if (preparingQuick) {
        const retry = (await quickRetry(existing)) ?? (await quickPrepare(existing));
        if (retry) return retry;
      }
      // Without `sentAt` this route stays create-only, so a known slug is a
      // conflict exactly like before.
      if (!sentAt && !mailEvent) {
        return NextResponse.json(
          { success: false, error: `A page with slug "${slug}" already exists` },
          { status: 409 },
        );
      }

      // Unsubscribe stops every new mail receipt for the company, first mail
      // and follow-ups alike. A plain `sentAt` upsert without mailEvent keeps
      // its old behaviour.
      if (mailEvent && unsubscribedAtFromExtra(existing.extra_data)) {
        return NextResponse.json(
          {
            success: false,
            error:
              mailEvent.step === "follow"
                ? "The company unsubscribed before this follow-up"
                : "The company unsubscribed before this mail",
          },
          { status: 409 },
        );
      }

      // Locked re-check: an unsubscribe that commits after the lookup above
      // still stops the receipt. The cohort fields (`sentAt/source`) stay on
      // the first recorded send: only an accepted `step=first` may fill them,
      // under the same row lock and only while `sent_at` is still empty.
      // Industry/contact/profile refresh is separate company metadata: any accepted
      // send (first or follow) may carry it, under the same lock and opt-out
      // check. A conflict or opt-out changes nothing.
      const acceptedSend = mailEvent?.outcome === "accepted" && sentAt;
      const firstSend =
        acceptedSend && mailEvent?.step === "first"
          ? { sentAt: new Date(sentAt), source: source || DEFAULT_SEND_SOURCE }
          : undefined;
      const metadata = acceptedSend
        ? {
            industry,
            contactEmail,
            ...(companyProfile ? { extraDataPatch: { profile: companyProfile } } : {}),
          }
        : undefined;
      const mailReceipt = mailEvent
        ? await recordKostnadsfriMailEventForSubscribedPage(
            {
              messageId: mailEvent.messageId,
              pageId: existing.id,
              slug,
              recipient: mailEvent.recipient,
              sender: mailEvent.sender,
              flowId: mailEvent.flowId,
              step: mailEvent.step,
              variant: mailEvent.variant,
              scheduledAt: mailEvent.scheduledAt ? new Date(mailEvent.scheduledAt) : null,
              smtpAcceptedAt: mailEvent.smtpAcceptedAt ? new Date(mailEvent.smtpAcceptedAt) : null,
              deliveredAt: mailEvent.deliveredAt ? new Date(mailEvent.deliveredAt) : null,
              repliedAt: mailEvent.repliedAt ? new Date(mailEvent.repliedAt) : null,
              outcome: mailEvent.outcome,
              source: source || expectedMailSource || DEFAULT_SEND_SOURCE,
              industry: industry || null,
              campaign: mailEvent.campaign || null,
            },
            { firstSend, metadata },
          )
        : null;
      if (mailReceipt?.status === "missing-page") {
        return NextResponse.json(
          { success: false, error: `A page with slug "${slug}" no longer exists` },
          { status: 409 },
        );
      }
      if (mailReceipt?.status === "unsubscribed") {
        return NextResponse.json(
          { success: false, error: "The company unsubscribed before this mail" },
          { status: 409 },
        );
      }
      if (mailReceipt?.status === "conflict") {
        return NextResponse.json(
          { success: false, error: "messageId is already registered with different facts" },
          { status: 409 },
        );
      }

      // Legacy upsert without mailEvent keeps its old behaviour.
      const updated = mailReceipt
        ? mailReceipt.page
        : sentAt
          ? await markKostnadsfriPageSent(slug, {
              sentAt: new Date(sentAt),
              source: source || DEFAULT_SEND_SOURCE,
              industry,
              contactEmail,
              ...(companyProfile ? { extraDataPatch: { profile: companyProfile } } : {}),
            })
          : existing;
      if (!updated) {
        // Row disappeared between the lookup and the update.
        return NextResponse.json(
          { success: false, error: `A page with slug "${slug}" no longer exists` },
          { status: 409 },
        );
      }

      // No password here: a row created with its own explicit password cannot
      // be recovered from the seed, so the derived one would be a lie.
      const url = `${getAppBaseUrl()}${kostnadsfriVisitPath(slug)}`;
      return NextResponse.json({
        success: true,
        updated: true,
        ...(mailReceipt
          ? { mailEvent: { messageId: mailReceipt.event.message_id, status: mailReceipt.status } }
          : {}),
        page: { id: updated.id, ...serializePage(updated), url },
      });
    }

    if (mailEvent?.step === "follow") {
      return NextResponse.json(
        { success: false, error: "A follow-up cannot create a missing company register row" },
        { status: 409 },
      );
    }

    // Create: slug + password (explicit or deterministic from slug + seed) + link
    let invite;
    try {
      invite = buildKostnadsfriInvite(companyName, { password: explicitPassword });
    } catch (error) {
      if (error instanceof KostnadsfriInviteError) {
        return NextResponse.json(
          { success: false, error: error.message },
          { status: error.status },
        );
      }
      throw error;
    }
    const { password, url } = invite;

    const passwordHash = hashPassword(password);

    const expiresAt = expiresInDays
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : undefined;

    const openclawConfig = normalizeKostnadsfriOpenClawConfig(openclaw);
    const extraData: Record<string, unknown> = {};
    if (openclawConfig) extraData.openclaw = openclawConfig;
    if (companyProfile) extraData.profile = companyProfile;
    const preparedSite = preparingQuick ? prepareQuickSite({
      companyName, industry, businessDescription: companyProfile?.businessDescription,
      registeredOffice: companyProfile?.registeredOffice, city: companyProfile?.city,
      orgNumber: companyProfile?.orgNumber, registeredAt: companyProfile?.registeredAt,
    }) : null;
    // Validate with the stored-site validator before saving: a draft that
    // readQuickDemo would reject later must not be stored at all.
    const quickSite = preparedSite && isQuickSite(preparedSite) ? preparedSite : null;
    const quick = quickSite ? newQuickDemo(quickSite, expiresAt) : null;
    if (quick) extraData.quickDemo = quick;

    const pageInput = {
      slug,
      passwordHash,
      companyName,
      industry,
      website,
      contactEmail,
      contactName,
      extraData: Object.keys(extraData).length > 0 ? extraData : undefined,
      expiresAt,
      sentAt: sentAt ? new Date(sentAt) : undefined,
      source: sentAt ? source || DEFAULT_SEND_SOURCE : undefined,
    };

    let page: KostnadsfriPage;
    let mailReceipt: { status: string; event: { message_id: string } } | null = null;
    if (mailEvent) {
      // Page + receipt in one transaction: a messageId conflict rolls the new
      // page back instead of leaving it behind a 409.
      const created = await createKostnadsfriPageWithMailEvent(pageInput, {
        messageId: mailEvent.messageId,
        recipient: mailEvent.recipient,
        sender: mailEvent.sender,
        flowId: mailEvent.flowId,
        step: mailEvent.step,
        variant: mailEvent.variant,
        scheduledAt: mailEvent.scheduledAt ? new Date(mailEvent.scheduledAt) : null,
        smtpAcceptedAt: mailEvent.smtpAcceptedAt ? new Date(mailEvent.smtpAcceptedAt) : null,
        deliveredAt: mailEvent.deliveredAt ? new Date(mailEvent.deliveredAt) : null,
        repliedAt: mailEvent.repliedAt ? new Date(mailEvent.repliedAt) : null,
        outcome: mailEvent.outcome,
        source: source || expectedMailSource || DEFAULT_SEND_SOURCE,
        industry: industry || null,
        campaign: mailEvent.campaign || null,
      });
      if (created.status === "conflict") {
        return NextResponse.json(
          { success: false, error: "messageId is already registered with different facts" },
          { status: 409 },
        );
      }
      page = created.page;
      mailReceipt = { status: created.status, event: created.event };
    } else if (quick) {
      const inserted = await insertQuickInvitation(pageInput);
      if (!inserted) {
        const winner = await getKostnadsfriPageBySlug(slug);
        return (winner && await quickRetry(winner)) || NextResponse.json({ success: false, error: "Inbjudan finns redan." }, { status: 409 });
      }
      page = inserted;
    } else {
      page = await createKostnadsfriPage(pageInput);
    }

    const links = quick ? await quickLinks(page, quick) : {};
    if (!links) return NextResponse.json({ success: false, error: "Inbjudan är inte tillgänglig." }, { status: 409 });
    return NextResponse.json({
      success: true,
      updated: false,
      ...links,
      ...(mailReceipt
        ? { mailEvent: { messageId: mailReceipt.event.message_id, status: mailReceipt.status } }
        : {}),
      page: {
        id: page.id,
        ...serializePage(page),
        password,
        url,
        openclaw: openclawConfig,
        profile: companyProfile,
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error: unknown) {
    // Aldrig `error.message` ut, och aldrig hela felobjektet i loggen: ett
    // Drizzle-fel bär SQL:ens parametrar, och de innehåller här profil,
    // kontakt-e-post och lösenordshash. Parameteriserad SQL skyddar
    // frågan, inte felutdatan.
    logKostnadsfriFailure("create page", error);
    return NextResponse.json({ success: false, error: INTERNAL_ERROR_MESSAGE }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    if (!isAuthorized(request)) return unauthorized();

    const rawCursor = request.nextUrl.searchParams.get("cursor");
    // Canonical non-negative integer only: parseInt would accept "100garbage"
    // or "100.9" as 100 and silently skip rows.
    const afterId = rawCursor === null || !/^\d+$/.test(rawCursor) ? null : Number(rawCursor);
    if (rawCursor !== null && (afterId === null || !Number.isSafeInteger(afterId))) {
      return NextResponse.json({ success: false, error: "Invalid cursor" }, { status: 400 });
    }
    const rawLimit = request.nextUrl.searchParams.get("limit");
    const parsedLimit = rawLimit === null || !/^[1-9]\d*$/.test(rawLimit) ? null : Number(rawLimit);
    if (rawLimit !== null && (parsedLimit === null || !Number.isSafeInteger(parsedLimit))) {
      return NextResponse.json({ success: false, error: "Invalid limit" }, { status: 400 });
    }
    const pageLimit = parsedLimit !== null
      ? Math.min(parsedLimit, LIST_LIMIT)
      : rawCursor === null
        ? LIST_LIMIT
        : 500;
    const checkedAt = new Date().toISOString();
    const [rowBatch, visitStats] = await Promise.all([
      afterId === null
        ? listKostnadsfriPages(pageLimit + 1)
        : listKostnadsfriPagesAfterId(afterId, pageLimit + 1),
      getKostnadsfriVisitStats(90, 0).catch(() => null),
    ]);
    const hasMore = rowBatch.length > pageLimit;
    const rows = rowBatch.slice(0, pageLimit);
    // Only the entitlements for the rows on this page, not the whole table.
    const slugs = rows.map((row) => row.slug);
    const [generations, quickBuilders, stepsResult, accountSaved, rowSuppressions, suppressionList] = await Promise.all([
      getKostnadsfriGenerationBySlug(slugs).catch(() => null),
      getKostnadsfriQuickBuilderBySlug(rows),
      getKostnadsfriRegisterSteps({ days: REGISTER_WINDOW_DAYS, slugs }).catch(() => null),
      getKostnadsfriAccountSavedBySlug(slugs).catch(() => null),
      // Exact lookup for the rows on this page, so a capped list never hides a row's own block.
      findKostnadsfriSuppressions(rows.map((row) => row.contact_email)).catch(() => null),
      listKostnadsfriSuppressions(SUPPRESSION_LIST_LIMIT).catch(() => null),
    ]);
    const suppressionsAvailable = rowSuppressions !== null && suppressionList !== null;
    const visitsBySlug = new Map((visitStats?.perSlug ?? []).map((stat) => [stat.slug, stat]));
    return NextResponse.json({
      success: true,
      pages: rows.map((row) =>
        serializePage(row, visitsBySlug.get(row.slug), {
          analyticsAvailable: visitStats !== null,
          quickBuilder: quickBuilders.get(row.slug) ?? null,
          generation:
            generations?.get(row.slug) ??
            (generations ? { state: "not-started", completedAt: null, siteId: null } : undefined),
          steps: stepsResult ? (stepsResult.bySlug.get(row.slug) ?? NO_REGISTER_STEPS) : null,
          accountSaved: accountSaved ? (accountSaved.get(row.slug) ?? false) : null,
          addressSuppressedAt:
            rowSuppressions?.get(kostnadsfriSuppressionKey(row.contact_email) ?? "")?.suppressedAt ?? null,
        }),
      ),
      registry: {
        checkedAt,
        returned: rows.length,
        limit: pageLimit,
        complete: !hasMore,
        // Legacy send order cannot be resumed by id, so a capped legacy read
        // points at the start of the complete id-ordered walk instead ("0").
        nextCursor: hasMore ? (afterId === null ? "0" : String(rows.at(-1)?.id ?? "")) : null,
        paginationMode: afterId === null ? "legacy-send-order" : "complete-id-order",
      },
      analytics: {
        available: visitStats !== null,
        windowDays: 90,
        checkedAt,
        complete: visitStats !== null && !visitStats.truncated,
      },
      generation: {
        available: generations !== null,
        checkedAt,
      },
      steps: {
        available: stepsResult !== null,
        windowDays: REGISTER_WINDOW_DAYS,
        checkedAt,
        complete: stepsResult?.complete === true,
      },
      suppressions: {
        available: suppressionsAvailable,
        checkedAt,
        complete: suppressionsAvailable && suppressionList.complete,
        addresses: suppressionsAvailable ? suppressionList.addresses : [],
      },
    });
  } catch (error: unknown) {
    logKostnadsfriFailure("list pages", error);
    return NextResponse.json({ success: false, error: INTERNAL_ERROR_MESSAGE }, { status: 500 });
  }
}
