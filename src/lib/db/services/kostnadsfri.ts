import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  engineChats,
  engineGenerationLogs,
  engineMessages,
  engineVersions,
  generationBillings,
  kostnadsfriCampaignEntitlements,
  kostnadsfriMailEvents,
  kostnadsfriPages,
  pageViews,
  users,
} from "@/lib/db/schema";
import {
  EMPTY_QUICK_STATS,
  KOSTNADSFRI_PATH_PREFIX,
  KOSTNADSFRI_STEP_EVENTS,
  QUICK_EVENT_METRIC,
  isQuickEvent,
  parseKostnadsfriAnalyticsPath,
  readQuickMailCorrelation,
  type KostnadsfriAnalyticsEvent,
  type KostnadsfriQuickStats,
  type QuickMailCorrelation,
  type QuickMailStatus,
} from "@/lib/kostnadsfri/analytics-paths";
import { buildKostnadsfriProfileFallback } from "@/lib/kostnadsfri/company-profile";
import { isAiGeneratedVersion } from "@/lib/kostnadsfri/draft-version";
import { quickThemeForIndustry } from "@/lib/kostnadsfri/quick-site-themes";
import { unsubscribedAtFromExtra } from "@/lib/kostnadsfri/unsubscribe";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import { sameKostnadsfriPageId } from "@/lib/kostnadsfri/page-id";
import { assertDbConfigured } from "./shared";
import type { KostnadsfriPage } from "./shared";
import { isAdminEmail } from "./users";
import type { KostnadsfriGeneration } from "@/lib/kostnadsfri/mail-register-contract";
import {
  mailTypeFromSource,
  resolveKostnadsfriGenerationProjection,
} from "@/lib/kostnadsfri/mail-register-contract";

export type CreateKostnadsfriPageInput = {
  slug: string;
  passwordHash: string;
  companyName: string;
  industry?: string;
  website?: string;
  contactEmail?: string;
  contactName?: string;
  extraData?: Record<string, unknown>;
  expiresAt?: Date;
  /** Set when the row is created by a caller that already mailed the invite. */
  sentAt?: Date;
  source?: string;
};

function kostnadsfriPageInsertValues(data: CreateKostnadsfriPageInput) {
  const now = new Date();
  return {
    slug: data.slug,
    password_hash: data.passwordHash,
    company_name: data.companyName,
    industry: data.industry || null,
    website: data.website || null,
    contact_email: data.contactEmail || null,
    contact_name: data.contactName || null,
    extra_data: data.extraData || null,
    status: "active",
    created_at: now,
    updated_at: now,
    expires_at: data.expiresAt || null,
    sent_at: data.sentAt || null,
    source: data.source || null,
  };
}

export async function createKostnadsfriPage(
  data: CreateKostnadsfriPageInput,
): Promise<KostnadsfriPage> {
  assertDbConfigured();
  const rows = await db.insert(kostnadsfriPages).values(kostnadsfriPageInsertValues(data)).returning();
  return rows[0];
}

export async function insertQuickInvitation(data: CreateKostnadsfriPageInput): Promise<KostnadsfriPage | null> {
  assertDbConfigured();
  const [inserted] = await db.insert(kostnadsfriPages).values(kostnadsfriPageInsertValues(data))
    .onConflictDoNothing({ target: kostnadsfriPages.slug }).returning();
  return inserted ?? null;
}

class KostnadsfriMailEventCreateConflict extends Error {}

/**
 * Create path with a mail receipt: the page row and the mail event commit
 * together or not at all. A `messageId` that is already registered can never
 * belong to a page that does not exist yet, so it is always a conflict, and
 * the transaction rolls back so no orphan register row is left behind a 409.
 */
export async function createKostnadsfriPageWithMailEvent(
  data: CreateKostnadsfriPageInput,
  mailEvent: Omit<KostnadsfriMailEventInput, "pageId" | "slug">,
): Promise<
  | { status: "created"; page: KostnadsfriPage; event: KostnadsfriMailEvent }
  | { status: "conflict" }
> {
  assertDbConfigured();
  try {
    return await db.transaction(async (tx) => {
      const pages = await tx
        .insert(kostnadsfriPages)
        .values(kostnadsfriPageInsertValues(data))
        .returning();
      const page = pages[0];
      const events = await tx
        .insert(kostnadsfriMailEvents)
        .values(mailEventInsertValues({
          ...mailEvent,
          pageId: page.id,
          slug: data.slug,
          industry: mailEvent.industry ?? page.industry ?? null,
        }))
        .onConflictDoNothing({ target: kostnadsfriMailEvents.message_id })
        .returning();
      if (!events[0]) throw new KostnadsfriMailEventCreateConflict();
      return { status: "created" as const, page, event: events[0] };
    });
  } catch (error) {
    if (error instanceof KostnadsfriMailEventCreateConflict) return { status: "conflict" };
    throw error;
  }
}

/**
 * Register that the invite mail for `slug` went out — the write half of the
 * send register behind `/admin/kostnadsfri`.
 *
 * `industry` and `contactEmail` are only written when they are non-empty
 * strings: a caller that re-registers a send without repeating the metadata
 * must not blank what is already stored. Returns null when the slug has no row
 * (the caller decides whether to create one).
 *
 * `extraDataPatch` slås ihop med `jsonb ||` i databasen i stället för att läsas
 * och skrivas tillbaka. Den ytliga sammanslagningen är avsiktlig här: patchen
 * ska byta ut hela `profile`-nyckeln men lämna `openclaw` orörd, och en
 * read-modify-write hade kunnat tappa en samtidig skrivning.
 */
export type KostnadsfriPageSentInput = {
  sentAt: Date;
  source: string;
  industry?: string | null;
  contactEmail?: string | null;
  extraDataPatch?: Record<string, unknown> | null;
};

/** Company metadata a registered send may refresh. Never the cohort fields. */
export type KostnadsfriPageMetadataInput = {
  industry?: string | null;
  contactEmail?: string | null;
  extraDataPatch?: Record<string, unknown> | null;
};

function kostnadsfriPageMetadataUpdates(data: KostnadsfriPageMetadataInput) {
  const updates: {
    industry?: string;
    contact_email?: string;
    extra_data?: ReturnType<typeof sql>;
  } = {};
  const industry = data.industry?.trim();
  const contactEmail = data.contactEmail?.trim();
  if (industry) updates.industry = industry;
  if (contactEmail) updates.contact_email = contactEmail;
  if (data.extraDataPatch && Object.keys(data.extraDataPatch).length > 0) {
    updates.extra_data = sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb) || ${JSON.stringify(
      data.extraDataPatch,
    )}::jsonb`;
  }
  return updates;
}

function kostnadsfriPageSentUpdates(data: KostnadsfriPageSentInput) {
  return {
    sent_at: data.sentAt,
    source: data.source,
    updated_at: new Date(),
    ...kostnadsfriPageMetadataUpdates(data),
  };
}

export async function markKostnadsfriPageSent(
  slug: string,
  data: KostnadsfriPageSentInput,
): Promise<KostnadsfriPage | null> {
  assertDbConfigured();
  const rows = await db
    .update(kostnadsfriPages)
    .set(kostnadsfriPageSentUpdates(data))
    .where(eq(kostnadsfriPages.slug, slug))
    .returning();
  return rows[0] ?? null;
}

/**
 * SQL-skydd mot att skriva över en giltig push. Speglar
 * `isKostnadsfriProfileSlotEmpty`: skrivbart när den *normaliserade*
 * profilen saknas. Ogiltig legacy (nonempty men inte allowlistad JSON-sträng)
 * får fallback. En giltig pushad profil vinner alltid.
 */
function storedProfileLacksNormalizedValueSql(extraData: ReturnType<typeof sql>) {
  const profile = sql`${extraData} -> 'profile'`;
  const nonemptyText = (key: "city" | "registeredOffice" | "postalCode" | "streetAddress" | "businessDescription") =>
    sql`(jsonb_typeof(${profile} -> ${key}) = 'string' AND length(btrim(${profile} ->> ${key})) > 0)`;
  return sql`(
    jsonb_typeof(${profile}) IS DISTINCT FROM 'object'
    OR NOT (
      ${nonemptyText("city")}
      OR ${nonemptyText("registeredOffice")}
      OR ${nonemptyText("postalCode")}
      OR ${nonemptyText("streetAddress")}
      OR ${nonemptyText("businessDescription")}
      OR (
        jsonb_typeof(${profile} -> 'orgNumber') = 'string'
        AND btrim(${profile} ->> 'orgNumber') ~ '^\\d{6}-?\\d{4}$'
        AND substring(regexp_replace(btrim(${profile} ->> 'orgNumber'), '-', '', 'g') from 3 for 1) ~ '[2-9]'
      )
      OR (
        jsonb_typeof(${profile} -> 'registeredAt') = 'string'
        AND btrim(${profile} ->> 'registeredAt') ~ '^\\d{4}-\\d{2}-\\d{2}'
      )
    )
  )`;
}

/**
 * Skriver in en profil som profilfallbacken hämtade från utskicksverktyget, så
 * att nästa besök på länken slipper anropet. Samma `jsonb ||`-sammanslagning
 * som `markKostnadsfriPageSent`: `profile` byts ut, `openclaw` lämnas orörd.
 *
 * Skriver när den normaliserade profilen saknas — saknad nyckel, JSON-null,
 * primitiv, array, `{}` eller ogiltig legacy. `-> 'profile' IS NULL` räcker
 * inte: i Postgres är `'{"profile": null}'::jsonb -> 'profile' IS NULL` false.
 * Returnerar true när en rad uppdaterades.
 */
export async function backfillKostnadsfriPageProfile(
  slug: string,
  profile: Record<string, unknown>,
): Promise<boolean> {
  assertDbConfigured();
  if (Object.keys(profile).length === 0) return false;
  const extraData = sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb)`;
  const rows = await db
    .update(kostnadsfriPages)
    .set({
      extra_data: sql`${extraData} || ${JSON.stringify({ profile })}::jsonb`,
      updated_at: new Date(),
    })
    .where(and(eq(kostnadsfriPages.slug, slug), storedProfileLacksNormalizedValueSql(extraData)))
    .returning({ id: kostnadsfriPages.id });
  return rows.length > 0;
}

/**
 * Negativ cache för miss / träff utan publicerbar profil. Rör inte `profile`,
 * så en push som landar samtidigt vinner fortfarande. `unavailable` anropas
 * aldrig här. Sentinel bär `checkedAt` så TTL kan expira.
 */
export async function markKostnadsfriProfileLookupSettled(
  slug: string,
  outcome: "miss" | "empty",
): Promise<boolean> {
  assertDbConfigured();
  const extraData = sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb)`;
  const rows = await db
    .update(kostnadsfriPages)
    .set({
      extra_data: sql`${extraData} || ${JSON.stringify({
        profileFallback: buildKostnadsfriProfileFallback(outcome),
      })}::jsonb`,
      updated_at: new Date(),
    })
    .where(eq(kostnadsfriPages.slug, slug))
    .returning({ id: kostnadsfriPages.id });
  return rows.length > 0;
}

export async function markKostnadsfriPageUnsubscribed(
  slug: string,
  at: Date = new Date(),
): Promise<KostnadsfriPage | null> {
  assertDbConfigured();
  const existing = await getKostnadsfriPageBySlug(slug);
  if (!existing) return null;
  const extra = (existing.extra_data as Record<string, unknown> | null) ?? {};
  if (typeof extra.unsubscribedAt === "string" && extra.unsubscribedAt.trim()) {
    return existing;
  }
  const extraData = sql`coalesce(${kostnadsfriPages.extra_data}, '{}'::jsonb)`;
  const rows = await db
    .update(kostnadsfriPages)
    .set({
      extra_data: sql`${extraData} || ${JSON.stringify({ unsubscribedAt: at.toISOString() })}::jsonb`,
      updated_at: new Date(),
    })
    .where(eq(kostnadsfriPages.slug, slug))
    .returning();
  return rows[0] ?? null;
}

export async function getKostnadsfriPageBySlug(slug: string): Promise<KostnadsfriPage | null> {
  assertDbConfigured();
  const rows = await db
    .select()
    .from(kostnadsfriPages)
    .where(eq(kostnadsfriPages.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Every pre-created page as a send register: rows with a send first, newest
 * send on top, then unsent rows newest-created first. Same order as
 * `/admin/kostnadsfri`, so a capped read never drops a recently re-sent old
 * row. Password hashes are NOT stripped here. `limit` caps the read for
 * callers that serve the list over HTTP.
 */
export async function listKostnadsfriPages(limit?: number): Promise<KostnadsfriPage[]> {
  assertDbConfigured();
  const query = db
    .select()
    .from(kostnadsfriPages)
    .orderBy(sql`${kostnadsfriPages.sent_at} DESC NULLS LAST`, desc(kostnadsfriPages.created_at));
  return limit && limit > 0 ? query.limit(limit) : query;
}

export async function listKostnadsfriPagesAfterId(
  afterId: number,
  limit: number,
): Promise<KostnadsfriPage[]> {
  assertDbConfigured();
  return db
    .select()
    .from(kostnadsfriPages)
    .where(gt(kostnadsfriPages.id, afterId))
    .orderBy(asc(kostnadsfriPages.id))
    .limit(limit);
}

export type KostnadsfriMailEventInput = {
  messageId: string;
  pageId: number | null;
  slug: string;
  recipient: string;
  sender: string;
  flowId: string;
  step: "first" | "follow";
  variant: "text" | "animated";
  scheduledAt: Date | null;
  smtpAcceptedAt: Date | null;
  deliveredAt: Date | null;
  repliedAt: Date | null;
  outcome: "scheduled" | "accepted" | "uncertain" | "failed";
  source: string;
  /**
   * Registrets branschetikett för mejlet (2026-12-08). Utelämnad tar
   * företagsradens etikett. Uppdelning, inte identitet: ingår inte i
   * jämförelsen av ett återanvänt `messageId`.
   */
  industry?: string | null;
  /** Avsändarens valfria kampanjetikett. Uppdelning, inte identitet. */
  campaign?: string | null;
};

export type KostnadsfriMailEvent = typeof kostnadsfriMailEvents.$inferSelect;

/** Bransch, tema och kampanj som sparas med ett nytt mejl. */
export function kostnadsfriMailDimensions(input: { industry?: string | null; campaign?: string | null }) {
  const industry = input.industry?.replace(/\s+/g, " ").trim().slice(0, 200) || null;
  const campaign = input.campaign?.replace(/\s+/g, " ").trim().slice(0, 80) || null;
  return {
    industry,
    // The theme the mail path uses for the label; an unrecognised label gets the neutral theme (D7).
    industry_theme: industry ? (quickThemeForIndustry(industry) ?? "original") : null,
    campaign,
  };
}

function mailEventMatches(row: KostnadsfriMailEvent, input: KostnadsfriMailEventInput): boolean {
  const sameTime = (stored: Date | string | null, expected: Date | null) =>
    stored === null || stored === undefined
      ? expected === null
      : expected !== null && new Date(stored).getTime() === expected.getTime();
  return (
    row.slug === input.slug &&
    row.recipient === input.recipient &&
    row.sender === input.sender &&
    row.flow_id === input.flowId &&
    row.step === input.step &&
    row.variant === input.variant &&
    row.source === input.source &&
    sameTime(row.scheduled_at, input.scheduledAt)
  );
}

function mailEventInsertValues(input: KostnadsfriMailEventInput) {
  return {
    message_id: input.messageId,
    kostnadsfri_page_id: input.pageId,
    slug: input.slug,
    recipient: input.recipient,
    sender: input.sender,
    flow_id: input.flowId,
    step: input.step,
    variant: input.variant,
    scheduled_at: input.scheduledAt,
    smtp_accepted_at: input.smtpAcceptedAt,
    delivered_at: input.deliveredAt,
    replied_at: input.repliedAt,
    outcome: input.outcome,
    source: input.source,
    ...kostnadsfriMailDimensions(input),
  };
}

const MAIL_OUTCOME_RANK: Record<string, number> = {
  scheduled: 0,
  uncertain: 1,
  failed: 1,
  accepted: 2,
};

/**
 * Outcomes only move forward: scheduled → uncertain/failed → accepted, and
 * accepted is final. A delayed or retried payload can never move an outcome
 * back (failed → scheduled) or sideways (uncertain ↔ failed).
 */
export function isAllowedMailOutcomeTransition(current: string, next: string): boolean {
  if (current === next) return true;
  const from = MAIL_OUTCOME_RANK[current];
  const to = MAIL_OUTCOME_RANK[next];
  return from !== undefined && to !== undefined && to > from;
}

/** Idempotent insert. A reused message id with different facts is a conflict. */
type KostnadsfriMailEventRecord = {
  status: "created" | "updated" | "duplicate" | "conflict";
  event: KostnadsfriMailEvent;
};

type DbExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function recordKostnadsfriMailEvent(
  input: KostnadsfriMailEventInput,
): Promise<KostnadsfriMailEventRecord> {
  assertDbConfigured();
  return recordMailEventWith(db, input);
}

/**
 * Registration that is serialized with unsubscribe. The company row is locked
 * (`FOR UPDATE`) and its opt-out re-read inside the same transaction as the
 * event write. `markKostnadsfriPageUnsubscribed` updates that row, so an
 * unsubscribe either commits first (and this returns `unsubscribed` without
 * writing) or waits until the receipt has committed. The route's own
 * pre-check reads an unlocked snapshot and cannot close that window alone.
 */
export async function recordKostnadsfriMailEventForSubscribedPage(
  input: KostnadsfriMailEventInput & { pageId: number },
  options: {
    /**
     * Cohort fields (`sent_at`/`source`) for the company's first accepted
     * send. Written under the same row lock and only `WHERE sent_at IS NULL`,
     * so two overlapping first sends can never overwrite each other's cohort.
     */
    firstSend?: { sentAt: Date; source: string };
    /**
     * Industry/contact/profile refresh carried by an accepted send (first or follow).
     * Applied under the same lock and opt-out check, independently of the
     * protected cohort fields. Conflict or opt-out changes nothing.
     */
    metadata?: KostnadsfriPageMetadataInput;
  } = {},
): Promise<
  | (KostnadsfriMailEventRecord & { page: KostnadsfriPage })
  | { status: "unsubscribed" }
  | { status: "missing-page" }
> {
  assertDbConfigured();
  return db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(kostnadsfriPages)
      .where(eq(kostnadsfriPages.id, input.pageId))
      .for("update");
    const page = locked[0] ?? null;
    // The route's earlier lookup may have raced with deletion. Never reserve
    // the messageId or change metadata for a row the locked re-read cannot find.
    if (!page) return { status: "missing-page" as const };
    if (unsubscribedAtFromExtra(page.extra_data)) {
      return { status: "unsubscribed" as const };
    }
    const record = await recordMailEventWith(tx, {
      ...input,
      industry: input.industry ?? options.metadata?.industry ?? page.industry ?? null,
    });
    if (record.status === "conflict") {
      return { ...record, page };
    }
    // The click may have seeded a real project before Render registered SMTP acceptance.
    // Seed and receipt both lock the invitation. Only its original activation can fill the binding.
    const event = record.event;
    const marker = event.outcome === "accepted" && event.smtp_accepted_at &&
      event.slug === page.slug && sameKostnadsfriPageId(event.kostnadsfri_page_id, page.id)
      ? readQuickBuilderCampaignMarker(page.extra_data) : null;
    if (marker && marker.activationMailId === event.message_id) {
      await tx.update(kostnadsfriCampaignEntitlements)
        .set({ mail_message_id: event.message_id, updated_at: new Date() })
        .where(and(
          eq(kostnadsfriCampaignEntitlements.invitation_slug, page.slug),
          eq(kostnadsfriCampaignEntitlements.kostnadsfri_page_id, page.id),
          eq(kostnadsfriCampaignEntitlements.project_id, marker.projectId),
          eq(kostnadsfriCampaignEntitlements.initial_chat_id, marker.chatId),
          eq(kostnadsfriCampaignEntitlements.initial_version_id, marker.initialVersionId),
          isNull(kostnadsfriCampaignEntitlements.mail_message_id),
        ));
    }
    let current = page;
    if (options.firstSend && !current.sent_at) {
      const filled = await tx
        .update(kostnadsfriPages)
        .set(kostnadsfriPageSentUpdates({ ...options.firstSend, ...options.metadata }))
        .where(and(eq(kostnadsfriPages.id, input.pageId), isNull(kostnadsfriPages.sent_at)))
        .returning();
      if (filled[0]) return { ...record, page: filled[0] };
    }
    const metadata = kostnadsfriPageMetadataUpdates(options.metadata ?? {});
    if (Object.keys(metadata).length > 0) {
      const refreshed = await tx
        .update(kostnadsfriPages)
        .set({ ...metadata, updated_at: new Date() })
        .where(eq(kostnadsfriPages.id, input.pageId))
        .returning();
      current = refreshed[0] ?? current;
    }
    return { ...record, page: current };
  });
}

function dimensionFill(current: KostnadsfriMailEvent, input: KostnadsfriMailEventInput) {
  const next = kostnadsfriMailDimensions(input);
  return {
    ...(current.industry === null && next.industry
      ? {
          industry: sql`coalesce(${kostnadsfriMailEvents.industry}, ${next.industry})`,
          industry_theme: sql`coalesce(${kostnadsfriMailEvents.industry_theme}, ${next.industry_theme})`,
        }
      : {}),
    ...(current.campaign === null && next.campaign
      ? { campaign: sql`coalesce(${kostnadsfriMailEvents.campaign}, ${next.campaign})` }
      : {}),
  };
}

async function recordMailEventWith(
  db: DbExecutor,
  input: KostnadsfriMailEventInput,
): Promise<KostnadsfriMailEventRecord> {
  const inserted = await db
    .insert(kostnadsfriMailEvents)
    .values(mailEventInsertValues(input))
    .onConflictDoNothing({ target: kostnadsfriMailEvents.message_id })
    .returning();
  if (inserted[0]) return { status: "created", event: inserted[0] };
  const existing = await db
    .select()
    .from(kostnadsfriMailEvents)
    .where(eq(kostnadsfriMailEvents.message_id, input.messageId))
    .limit(1);
  if (!existing[0]) throw new Error("Mail event disappeared after conflict");
  const current = existing[0];
  if (!mailEventMatches(current, input)) {
    return { status: "conflict", event: current };
  }
  const sameOptionalTime = (stored: Date | string | null, next: Date | null) =>
    next === null || stored === null || new Date(stored).getTime() === next.getTime();
  if (
    !isAllowedMailOutcomeTransition(current.outcome, input.outcome) ||
    !sameOptionalTime(current.smtp_accepted_at, input.smtpAcceptedAt) ||
    !sameOptionalTime(current.delivered_at, input.deliveredAt) ||
    !sameOptionalTime(current.replied_at, input.repliedAt)
  ) {
    return { status: "conflict", event: current };
  }
  const shouldUpdate =
    current.outcome !== input.outcome ||
    (!current.smtp_accepted_at && input.smtpAcceptedAt) ||
    (!current.delivered_at && input.deliveredAt) ||
    (!current.replied_at && input.repliedAt);
  if (shouldUpdate) {
    const updated = await db
      .update(kostnadsfriMailEvents)
      .set({
        outcome: input.outcome,
        ...(!current.smtp_accepted_at && input.smtpAcceptedAt
          ? {
              smtp_accepted_at: sql`coalesce(${kostnadsfriMailEvents.smtp_accepted_at}, ${input.smtpAcceptedAt})`,
            }
          : {}),
        ...(!current.delivered_at && input.deliveredAt
          ? {
              delivered_at: sql`coalesce(${kostnadsfriMailEvents.delivered_at}, ${input.deliveredAt})`,
            }
          : {}),
        ...(!current.replied_at && input.repliedAt
          ? { replied_at: sql`coalesce(${kostnadsfriMailEvents.replied_at}, ${input.repliedAt})` }
          : {}),
        // A row registered before the dimensions existed gets them from this same mail's
        // later registration; a stored value is never overwritten.
        ...dimensionFill(current, input),
        updated_at: new Date(),
      })
      .where(
        // Re-check the transition and every supplied timestamp on the row as
        // it is now. A conflicting snapshot must not partially write facts.
        and(
          eq(kostnadsfriMailEvents.message_id, input.messageId),
          input.smtpAcceptedAt
            ? or(isNull(kostnadsfriMailEvents.smtp_accepted_at), eq(kostnadsfriMailEvents.smtp_accepted_at, input.smtpAcceptedAt))
            : undefined,
          input.deliveredAt
            ? or(isNull(kostnadsfriMailEvents.delivered_at), eq(kostnadsfriMailEvents.delivered_at, input.deliveredAt))
            : undefined,
          input.repliedAt
            ? or(isNull(kostnadsfriMailEvents.replied_at), eq(kostnadsfriMailEvents.replied_at, input.repliedAt))
            : undefined,
          inArray(
            kostnadsfriMailEvents.outcome,
            Object.keys(MAIL_OUTCOME_RANK).filter((outcome) =>
              isAllowedMailOutcomeTransition(outcome, input.outcome),
            ),
          ),
        ),
      )
      .returning();
    if (!updated[0]) {
      const raced = await db
        .select()
        .from(kostnadsfriMailEvents)
        .where(eq(kostnadsfriMailEvents.message_id, input.messageId))
        .limit(1);
      if (!raced[0]) throw new Error("Mail event disappeared during update");
      return {
        status:
          raced[0].outcome === input.outcome && mailEventMatches(raced[0], input) &&
          sameOptionalTime(raced[0].smtp_accepted_at, input.smtpAcceptedAt) &&
          sameOptionalTime(raced[0].delivered_at, input.deliveredAt) &&
          sameOptionalTime(raced[0].replied_at, input.repliedAt)
            ? "duplicate"
            : "conflict",
        event: raced[0],
      };
    }
    if (
      !sameOptionalTime(updated[0].smtp_accepted_at, input.smtpAcceptedAt) ||
      !sameOptionalTime(updated[0].delivered_at, input.deliveredAt) ||
      !sameOptionalTime(updated[0].replied_at, input.repliedAt)
    ) {
      return { status: "conflict", event: updated[0] };
    }
    return { status: "updated", event: updated[0] };
  }
  return {
    status: "duplicate",
    event: current,
  };
}

export async function getAcceptedKostnadsfriMailEvent(
  messageId: string,
  slug: string,
): Promise<KostnadsfriMailEvent | null> {
  assertDbConfigured();
  const rows = await db
    .select()
    .from(kostnadsfriMailEvents)
    .where(
      and(
        eq(kostnadsfriMailEvents.message_id, messageId),
        eq(kostnadsfriMailEvents.slug, slug),
        eq(kostnadsfriMailEvents.outcome, "accepted"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Full-precision keyset cursor value for a mail event. Postgres stores
 * `created_at` with microseconds while JS `Date` truncates to milliseconds, so
 * the cursor is rendered by Postgres itself as canonical UTC text.
 */
export type KostnadsfriMailEventPageRow = KostnadsfriMailEvent & { cursor_created_at: string };

/**
 * Strict keyset page ordered by (created_at, message_id). The row comparison
 * runs entirely in Postgres at microsecond precision, so the cursor row is
 * never repeated and same-timestamp rows are never skipped.
 */
export async function listKostnadsfriMailEventsAfter(
  afterCreatedAt: string | null,
  afterMessageId: string | null,
  limit: number,
): Promise<KostnadsfriMailEventPageRow[]> {
  assertDbConfigured();
  const cursorCreatedAt = sql<string>`to_char(${kostnadsfriMailEvents.created_at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
  const query = db
    .select({ event: kostnadsfriMailEvents, cursorCreatedAt })
    .from(kostnadsfriMailEvents)
    .orderBy(asc(kostnadsfriMailEvents.created_at), asc(kostnadsfriMailEvents.message_id));
  const rows =
    afterCreatedAt && afterMessageId
      ? await query
          .where(
            sql`(${kostnadsfriMailEvents.created_at}, ${kostnadsfriMailEvents.message_id}) > (${afterCreatedAt}::timestamptz, ${afterMessageId})`,
          )
          .limit(limit)
      : await query.limit(limit);
  return rows.map((row) => ({ ...row.event, cursor_created_at: row.cursorCreatedAt }));
}

export type KostnadsfriMailEventStats = {
  total: number;
  accepted: number;
  delivered: number;
  replied: number;
  byVariant: Array<{
    variant: "text" | "animated";
    total: number;
    accepted: number;
    /**
     * A/B denominator: companies in this cohort with at least one accepted
     * first mail. The cohort is the company row's preserved `source`, the
     * same field the admin numerators use, so each company counts once.
     */
    firstAccepted: number;
    delivered: number;
    replied: number;
  }>;
};

/** Maps company rows (by preserved `source`) to the text/animated cohorts. */
export function countFirstAcceptedCohorts(
  rows: ReadonlyArray<{ source: string | null; companies: number }>,
): Record<"text" | "animated", number> {
  const counts = { text: 0, animated: 0 };
  for (const row of rows) {
    const cohort = mailTypeFromSource(row.source);
    if (cohort === "text" || cohort === "animated") counts[cohort] += Number(row.companies);
  }
  return counts;
}

export async function getKostnadsfriMailEventStats(): Promise<KostnadsfriMailEventStats> {
  assertDbConfigured();
  const rows = await db
    .select({
      variant: kostnadsfriMailEvents.variant,
      total: sql<number>`count(*)::int`,
      accepted: sql<number>`count(*) filter (where ${kostnadsfriMailEvents.outcome} = 'accepted')::int`,
      delivered: sql<number>`count(*) filter (where ${kostnadsfriMailEvents.delivered_at} is not null)::int`,
      replied: sql<number>`count(*) filter (where ${kostnadsfriMailEvents.replied_at} is not null)::int`,
    })
    .from(kostnadsfriMailEvents)
    .groupBy(kostnadsfriMailEvents.variant);
  const cohortRows = await db
    .select({ source: kostnadsfriPages.source, companies: sql<number>`count(*)::int` })
    .from(kostnadsfriPages)
    .where(
      sql`exists (
        select 1 from kostnadsfri_mail_events first_mail
        where first_mail.slug = ${kostnadsfriPages.slug}
          and first_mail.step = 'first'
          and first_mail.outcome = 'accepted'
      )`,
    )
    .groupBy(kostnadsfriPages.source);
  const firstAcceptedByVariant = countFirstAcceptedCohorts(cohortRows);
  // Both cohorts are always reported: a company's cohort comes from its row,
  // so it can have first-accepted companies without events of that variant.
  const byVariant = (["text", "animated"] as const)
    .map((variant) => {
      const row = rows.find((candidate) => candidate.variant === variant);
      return {
        variant,
        total: Number(row?.total ?? 0),
        accepted: Number(row?.accepted ?? 0),
        firstAccepted: firstAcceptedByVariant[variant],
        delivered: Number(row?.delivered ?? 0),
        replied: Number(row?.replied ?? 0),
      };
    })
    .filter((row) => row.total > 0 || row.firstAccepted > 0);
  return {
    total: byVariant.reduce((sum, row) => sum + row.total, 0),
    accepted: byVariant.reduce((sum, row) => sum + row.accepted, 0),
    delivered: byVariant.reduce((sum, row) => sum + row.delivered, 0),
    replied: byVariant.reduce((sum, row) => sum + row.replied, 0),
    byVariant,
  };
}

/**
 * Secure generation projection. Slug/project/chat/version ownership comes
 * solely from the server-created campaign entitlement; URL query values never
 * participate. A failed log is only terminal while no successful version is
 * bound to the invitation. A bound version that is imported HTML (the quick
 * builder's draft or an imported repo) is no successful generation (criterion
 * B3): the chat's first AI version is.
 */
export async function getKostnadsfriGenerationBySlug(
  /**
   * Restrict the projection to these invitation slugs (the page being served).
   * Omit for the full register, e.g. the admin view.
   */
  slugs?: readonly string[],
): Promise<Map<string, KostnadsfriGeneration>> {
  assertDbConfigured();
  if (slugs && slugs.length === 0) return new Map();
  const entitlements = slugs
    ? await db
        .select()
        .from(kostnadsfriCampaignEntitlements)
        .where(inArray(kostnadsfriCampaignEntitlements.invitation_slug, [...new Set(slugs)]))
    : await db.select().from(kostnadsfriCampaignEntitlements);
  const entitlementIds = entitlements.map((row) => row.id);
  const completionMarkers =
    entitlementIds.length > 0
      ? await db
          .select({
            entitlementId: generationBillings.campaign_entitlement_id,
            versionId: generationBillings.version_id,
            createdAt: generationBillings.created_at,
          })
          .from(generationBillings)
          .where(
            and(
              inArray(generationBillings.campaign_entitlement_id, entitlementIds),
              eq(generationBillings.campaign_phase, "initial"),
            ),
          )
      : [];
  const markerByEntitlement = new Map(
    completionMarkers.map((marker) => [marker.entitlementId, marker]),
  );
  const effectiveVersionIds = entitlements
    .map((row) => row.initial_version_id ?? markerByEntitlement.get(row.id)?.versionId ?? null)
    .filter((value): value is string => Boolean(value));
  const versions =
    effectiveVersionIds.length > 0
      ? await db
          .select({ id: engineVersions.id, createdAt: engineVersions.createdAt, editKind: engineVersions.editKind })
          .from(engineVersions)
          .where(inArray(engineVersions.id, effectiveVersionIds))
      : [];
  const versionById = new Map(versions.map((version) => [version.id, version]));

  // Kriterium B3 (2026-12-12): a bound initial version that is imported HTML
  // (the quick builder's draft or an imported repo) is not an AI build. Those
  // chats need their first AI version and whether a customer turn reached them.
  // Imported means a provenance mark (`edit_kind`); a bound unmarked version
  // keeps the earlier projection.
  const importedChatIds = [...new Set(entitlements.flatMap((row) => {
    const version = row.initial_version_id ? versionById.get(row.initial_version_id) : undefined;
    return row.initial_chat_id && version && version.editKind != null ? [row.initial_chat_id] : [];
  }))];
  const importedChatSet = new Set(importedChatIds);
  const [importedChatVersions, importedChatTurns] =
    importedChatIds.length > 0
      ? await Promise.all([
          db
            .select({
              chatId: engineVersions.chatId, createdAt: engineVersions.createdAt,
              editKind: engineVersions.editKind, messageId: engineVersions.messageId,
            })
            .from(engineVersions)
            // The F3 exact-file copy has no edit_kind but no message either: no AI ran.
            .where(and(inArray(engineVersions.chatId, importedChatIds), isNull(engineVersions.editKind),
              isNotNull(engineVersions.messageId))),
          db
            .select({ chatId: engineMessages.chatId, createdAt: engineMessages.createdAt })
            .from(engineMessages)
            .where(and(inArray(engineMessages.chatId, importedChatIds), eq(engineMessages.role, "user"))),
        ])
      : [[], []];
  const firstAiVersionAt = new Map<string, Date>();
  for (const version of importedChatVersions) {
    if (!importedChatSet.has(version.chatId) || !isAiGeneratedVersion(version)) continue;
    const at = new Date(version.createdAt);
    const earlier = firstAiVersionAt.get(version.chatId);
    if (!earlier || at.getTime() < earlier.getTime()) firstAiVersionAt.set(version.chatId, at);
  }
  // Latest customer turn per chat: `in-progress` needs a fresh one (SM-187).
  const lastTurnAt = new Map<string, Date>();
  for (const turn of importedChatTurns) {
    if (!importedChatSet.has(turn.chatId)) continue;
    const at = new Date(turn.createdAt);
    const later = lastTurnAt.get(turn.chatId);
    if (!later || at.getTime() > later.getTime()) lastTurnAt.set(turn.chatId, at);
  }

  // Admin/test builders bypass the campaign credit path, so their entitlement
  // never gets a bound chat or settlement marker. For them, versions and chats
  // the entitlement's project gained after redemption prove whether a site was
  // generated. Real recipients keep the bound-chat projection only.
  const unboundCandidates = entitlements.filter(
    (row) =>
      row.user_id &&
      !row.initial_chat_id &&
      !row.initial_version_id &&
      !markerByEntitlement.has(row.id),
  );
  const ownerRows =
    unboundCandidates.length > 0
      ? await db
          .select({ id: users.id, email: users.email })
          .from(users)
          .where(inArray(users.id, [...new Set(unboundCandidates.map((row) => row.user_id!))]))
      : [];
  const adminOwnerIds = new Set(
    ownerRows.filter((owner) => isAdminEmail(owner.email)).map((owner) => owner.id),
  );
  const unboundSince = new Map(
    unboundCandidates
      .filter((row) => adminOwnerIds.has(row.user_id!))
      .map((row) => [row.project_id, row.created_at] as const),
  );
  const unboundProjectIds = [...unboundSince.keys()];
  const projectChats =
    unboundProjectIds.length > 0
      ? await db
          .select({
            id: engineChats.id,
            projectId: engineChats.projectId,
            createdAt: engineChats.createdAt,
          })
          .from(engineChats)
          .where(inArray(engineChats.projectId, unboundProjectIds))
      : [];
  const projectVersions =
    projectChats.length > 0
      ? await db
          .select({
            id: engineVersions.id,
            chatId: engineVersions.chatId,
            createdAt: engineVersions.createdAt,
          })
          .from(engineVersions)
          .where(
            inArray(
              engineVersions.chatId,
              projectChats.map((chat) => chat.id),
            ),
          )
      : [];
  const unboundByProject = resolveUnboundCampaignGeneration(
    projectChats,
    projectVersions,
    unboundSince,
  );

  const chatIds = entitlements
    .map((row) => row.initial_chat_id ?? unboundByProject.get(row.project_id)?.chatId ?? null)
    .filter((value): value is string => Boolean(value));
  const logs =
    chatIds.length > 0
      ? await db
          .select({
            chatId: engineGenerationLogs.chatId,
            success: engineGenerationLogs.success,
            createdAt: engineGenerationLogs.createdAt,
          })
          .from(engineGenerationLogs)
          .where(inArray(engineGenerationLogs.chatId, chatIds))
          .orderBy(desc(engineGenerationLogs.createdAt))
      : [];
  const latestLog = new Map<string, (typeof logs)[number]>();
  for (const log of logs) if (!latestLog.has(log.chatId)) latestLog.set(log.chatId, log);

  const resolved = entitlements.map((row) => {
    const marker = markerByEntitlement.get(row.id);
    const unbound = row.initial_chat_id ? undefined : unboundByProject.get(row.project_id);
    const chatId = row.initial_chat_id ?? unbound?.chatId ?? null;
    const versionId = row.initial_version_id ?? marker?.versionId ?? unbound?.version?.id ?? null;
    return { row, marker, unbound, chatId, versionId };
  });
  // SM-216: a chat bound before its first version is in progress only while its
  // latest customer turn or log is fresh, like the imported path (SM-187).
  const pendingChatIds = [...new Set(resolved.flatMap(({ chatId, versionId }) =>
    chatId && !versionId ? [chatId] : []))];
  const pendingTurns =
    pendingChatIds.length > 0
      ? await db
          .select({ chatId: engineMessages.chatId, createdAt: engineMessages.createdAt })
          .from(engineMessages)
          .where(and(inArray(engineMessages.chatId, pendingChatIds), eq(engineMessages.role, "user")))
      : [];
  const pendingTurnAt = new Map<string, Date>();
  for (const turn of pendingTurns) {
    const at = new Date(turn.createdAt);
    const later = pendingTurnAt.get(turn.chatId);
    if (!later || at.getTime() > later.getTime()) pendingTurnAt.set(turn.chatId, at);
  }

  const now = new Date();
  const result = new Map<string, KostnadsfriGeneration>();
  for (const { row, marker, unbound, chatId, versionId } of resolved) {
    const completedAt = versionId
      ? (versionById.get(versionId)?.createdAt ??
        unbound?.version?.createdAt ??
        row.initial_claimed_at ??
        marker?.createdAt ??
        null)
      : null;
    const imported = Boolean(row.initial_chat_id && importedChatSet.has(row.initial_chat_id) &&
      row.initial_version_id === versionId);
    result.set(
      row.invitation_slug,
      resolveKostnadsfriGenerationProjection({
        projectId: row.project_id,
        initialChatId: chatId,
        initialVersionId: versionId,
        completedAt,
        latestGenerationSucceeded: chatId ? (latestLog.get(chatId)?.success ?? null) : null,
        ...(imported && chatId ? {
          initialVersionImported: true,
          firstAiVersionAt: firstAiVersionAt.get(chatId) ?? null,
          generationRequested: lastTurnAt.has(chatId),
          lastActivityAt: latestActivity(lastTurnAt.get(chatId), latestLog.get(chatId)?.createdAt),
          now,
        } : {}),
        ...(chatId && !versionId ? {
          lastActivityAt: latestActivity(pendingTurnAt.get(chatId), latestLog.get(chatId)?.createdAt),
          now,
        } : {}),
      }),
    );
  }
  return result;
}

function latestActivity(...values: (Date | string | null | undefined)[]): Date | null {
  let latest: Date | null = null;
  for (const value of values) {
    if (!value) continue;
    const at = new Date(value);
    if (!Number.isNaN(at.getTime()) && (!latest || at.getTime() > latest.getTime())) latest = at;
  }
  return latest;
}

type ProjectChatRow = { id: string; projectId: string | null; createdAt: Date | string };
type ProjectVersionRow = { id: string; chatId: string; createdAt: Date | string };

/**
 * Earliest version per project, else its earliest chat (generation started,
 * no version yet). Only versions and chats created after the project's
 * entitlement count; an older chat still counts through a newer version.
 */
function resolveUnboundCampaignGeneration(
  chats: readonly ProjectChatRow[],
  versions: readonly ProjectVersionRow[],
  sinceByProject: ReadonlyMap<string, Date | string>,
): Map<string, { chatId: string; version: ProjectVersionRow | null }> {
  const time = (value: Date | string) => new Date(value).getTime();
  const projectByChat = new Map<string, string>();
  const result = new Map<string, { chatId: string; version: ProjectVersionRow | null }>();
  const firstChatAt = new Map<string, number>();
  for (const chat of chats) {
    if (!chat.projectId) continue;
    const since = sinceByProject.get(chat.projectId);
    if (since === undefined) continue;
    projectByChat.set(chat.id, chat.projectId);
    if (time(chat.createdAt) < time(since)) continue;
    const at = time(chat.createdAt);
    if (!result.has(chat.projectId) || at < (firstChatAt.get(chat.projectId) ?? Infinity)) {
      result.set(chat.projectId, { chatId: chat.id, version: null });
      firstChatAt.set(chat.projectId, at);
    }
  }
  for (const version of versions) {
    const projectId = projectByChat.get(version.chatId);
    if (!projectId) continue;
    const since = sinceByProject.get(projectId);
    if (since === undefined || time(version.createdAt) < time(since)) continue;
    const current = result.get(projectId);
    if (!current?.version || time(version.createdAt) < time(current.version.createdAt)) {
      result.set(projectId, { chatId: version.chatId, version });
    }
  }
  return result;
}

// ============================================================================
// VISIT STATISTICS (derived from page_views, see lib/kostnadsfri/analytics-paths)
// ============================================================================

export interface KostnadsfriSlugStats {
  slug: string;
  /** Landing-page loads. */
  visits: number;
  /** Distinct session/IP that loaded the landing page. */
  uniqueVisitors: number;
  /** Successful password verifications. */
  verified: number;
  /** Client-reported: wizard done, Sajtagenten step reached. Can be inflated. */
  wizardDone: number;
  /** Client-reported: login/register wall shown. Can be inflated. */
  authShown: number;
  /** Prompt handoff created after login, before the builder. */
  started: number;
  quick: KostnadsfriQuickStats;
  quickByMail: Record<QuickMailStatus, KostnadsfriQuickStats>;
  firstSeen: string;
  lastSeen: string;
}

export interface KostnadsfriVisitRow {
  slug: string;
  event: KostnadsfriAnalyticsEvent;
  mail: QuickMailCorrelation | null;
  at: string;
  /** Email when the visitor was signed in, otherwise null. */
  userEmail: string | null;
  userId: string | null;
  sessionId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Hard cap so a bot hammering the prefix cannot make the admin page unbounded.
 * Counts are aggregated in application code over the newest rows only, so when
 * the cap is hit the result is a lower bound — `truncated` tells the UI.
 */
const VISIT_ROW_LIMIT = 5000;

export async function getKostnadsfriVisitStats(
  days: number,
  recentLimit = 100,
): Promise<{
  perSlug: KostnadsfriSlugStats[];
  recent: KostnadsfriVisitRow[];
  /** True when the period had more rows than the cap — counts are then incomplete. */
  truncated: boolean;
}> {
  assertDbConfigured();
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - days);

  const rows = await db
    .select({
      path: pageViews.path,
      referrer: pageViews.referrer,
      acceptedVariant: kostnadsfriMailEvents.variant,
      session_id: pageViews.session_id,
      user_id: pageViews.user_id,
      ip_address: pageViews.ip_address,
      user_agent: pageViews.user_agent,
      created_at: pageViews.created_at,
      user_email: users.email,
    })
    .from(pageViews)
    .leftJoin(users, eq(pageViews.user_id, users.id))
    // Resolve late SMTP registration on every read. message_id is a primary key.
    .leftJoin(kostnadsfriMailEvents, and(
      eq(kostnadsfriMailEvents.message_id, sql`lower(split_part(${pageViews.referrer}, '/', 3))`),
      eq(kostnadsfriMailEvents.slug, sql`split_part(${pageViews.path}, '/', 3)`),
      eq(kostnadsfriMailEvents.outcome, "accepted"),
    ))
    .where(
      and(
        like(pageViews.path, `${KOSTNADSFRI_PATH_PREFIX}%`),
        gt(pageViews.created_at, startDate),
        // Direct-link step rows are read by kostnadsfri-step-stats; they must not use up this cap.
        notInArray(sql`split_part(${pageViews.path}, '/', 4)`, [...KOSTNADSFRI_STEP_EVENTS]),
      ),
    )
    .orderBy(desc(pageViews.created_at))
    .limit(VISIT_ROW_LIMIT);

  const bySlug = new Map<string, KostnadsfriSlugStats & { visitorKeys: Set<string> }>();
  const recent: KostnadsfriVisitRow[] = [];

  for (const row of rows) {
    const parsed = parseKostnadsfriAnalyticsPath(row.path);
    if (!parsed) continue;
    const at = new Date(row.created_at).toISOString();
    // Client-reported page views and wizard events can carry arbitrary referrers.
    const mail = isQuickEvent(parsed.event) ? readQuickMailCorrelation(row.referrer, row.acceptedVariant) : null;

    let entry = bySlug.get(parsed.slug);
    if (!entry) {
      entry = {
        slug: parsed.slug,
        visits: 0,
        uniqueVisitors: 0,
        verified: 0,
        wizardDone: 0,
        authShown: 0,
        started: 0,
        quick: { ...EMPTY_QUICK_STATS },
        quickByMail: {
          confirmed: { ...EMPTY_QUICK_STATS },
          reported: { ...EMPTY_QUICK_STATS },
          unattributed: { ...EMPTY_QUICK_STATS },
        },
        firstSeen: at,
        lastSeen: at,
        visitorKeys: new Set(),
      };
      bySlug.set(parsed.slug, entry);
    }
    // Rows arrive newest first, so the first row is the last visit.
    if (at < entry.firstSeen) entry.firstSeen = at;
    if (at > entry.lastSeen) entry.lastSeen = at;

    if (parsed.event === "besok") {
      entry.visits += 1;
      entry.visitorKeys.add(row.session_id || row.ip_address || `row:${at}`);
    } else if (parsed.event === "verifierad") {
      entry.verified += 1;
    } else if (parsed.event === "wizard") {
      entry.wizardDone += 1;
    } else if (parsed.event === "konto") {
      entry.authShown += 1;
    } else if (parsed.event === "skapad") {
      entry.started += 1;
    } else {
      const metric = QUICK_EVENT_METRIC[parsed.event];
      entry.quick[metric] += 1;
      entry.quickByMail[mail?.status ?? "unattributed"][metric] += 1;
    }

    if (recent.length < recentLimit) {
      recent.push({
        slug: parsed.slug,
        event: parsed.event,
        mail,
        at,
        userEmail: row.user_email ?? null,
        userId: row.user_id ?? null,
        sessionId: row.session_id ?? null,
        ipAddress: row.ip_address ?? null,
        userAgent: row.user_agent ?? null,
      });
    }
  }

  const perSlug = [...bySlug.values()]
    .map(({ visitorKeys, ...stats }) => ({ ...stats, uniqueVisitors: visitorKeys.size }))
    .sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1));

  return { perSlug, recent, truncated: rows.length >= VISIT_ROW_LIMIT };
}
