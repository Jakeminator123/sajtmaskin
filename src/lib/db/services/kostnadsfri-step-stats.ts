import { and, desc, eq, gt, gte, inArray, isNotNull, like, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { kostnadsfriMailEvents as mail, pageViews, users } from "@/lib/db/schema";
import {
  KOSTNADSFRI_PATH_PREFIX,
  KOSTNADSFRI_STEP_EVENTS,
  parseKostnadsfriStepPath,
  type KostnadsfriStepEvent,
} from "@/lib/kostnadsfri/analytics-paths";
import { KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER } from "@/lib/kostnadsfri/campaign-account";
import { kostnadsfriCampaignEmail } from "@/lib/kostnadsfri/campaign-account-ticket";
import type {
  KostnadsfriQuickBuilderStats,
  KostnadsfriRegisterSteps,
} from "@/lib/kostnadsfri/mail-register-contract";
import {
  buildKostnadsfriFunnelDetail,
  type FunnelDetailCohortMail,
  type FunnelDetailMailOutcome,
} from "@/lib/kostnadsfri/funnel-detail";
import { readQuickBuilderCampaignMarker } from "@/lib/kostnadsfri/quick-builder-campaign";
import {
  CAMPAIGN_REGISTER_PATH_PREFIX,
  parseCampaignRegisterEventPath,
} from "@/lib/analytics/campaign-register-events";
import {
  buildKostnadsfriRegistrationFunnel,
  registerOpenedSlugs,
  type CampaignRegisterFact,
} from "@/lib/kostnadsfri/registration-funnel";
import type {
  KostnadsfriFunnelGroup,
  KostnadsfriFunnelStep,
  KostnadsfriFunnelVariant,
  KostnadsfriStepFunnel,
} from "@/lib/kostnadsfri/step-funnel-contract";
import {
  readKostnadsfriBuildLogs,
  readKostnadsfriBuildVersions,
  readKostnadsfriFunnelFacts,
  type KostnadsfriBuildLog,
  type KostnadsfriBuildVersion,
  type KostnadsfriFunnelFact,
} from "./kostnadsfri-funnel-events";
import type { KostnadsfriPage } from "./shared";

/**
 * Read side of the direct-link steps (`/kostnadsfri/<slug>/<step>` rows in
 * `page_views`, written by the server only). Nothing here writes. The unit is
 * the recipient: one verified mail id counts once per step, however many rows
 * it left. Rows are grouped in SQL so a busy period cannot silently cut the
 * counts; the group cap is reported through `complete`.
 */

/** Cap on (path, mail id) groups per read. Above it the numbers are a lower bound. */
export const KOSTNADSFRI_STEP_GROUP_LIMIT = 20_000;
const BATCH_SIZE = 2000;
const MAIL_ID = /^[a-f0-9]{32}$/;

export type KostnadsfriStepFact = {
  slug: string;
  step: KostnadsfriStepEvent;
  /** The accepted mail event for the SAME slug that the row's referrer names. null means no verified mail id. */
  mail: { messageId: string; variant: "text" | "animated"; mailStep: "first" | "follow" } | null;
  firstAt: Date; // min(created_at) for the group
  rows: number; // count(*) for the group (repeated rows collapse into one fact)
};

function windowStart(days: number): Date {
  const start = new Date();
  start.setDate(start.getDate() - days);
  return start;
}

function batches<T>(values: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < values.length; offset += BATCH_SIZE) {
    result.push(values.slice(offset, offset + BATCH_SIZE));
  }
  return result;
}

const stepSegment = sql`split_part(${pageViews.path}, '/', 4)`;
const slugSegment = sql`split_part(${pageViews.path}, '/', 3)`;

function readFactGroups(start: Date, limit: number, slugs: readonly string[] | null) {
  return db
    .select({
      path: pageViews.path,
      messageId: mail.message_id,
      variant: mail.variant,
      mailStep: mail.step,
      firstAt: sql<Date>`min(${pageViews.created_at})`.mapWith(pageViews.created_at),
      rows: sql<number>`count(*)`.mapWith(Number),
    })
    .from(pageViews)
    // Same verified join as getKostnadsfriVisitStats: the referrer names an accepted mail for this slug.
    // A row written before the mail was accepted (the operator testing the /q link) is not the recipient's: unlinked.
    .leftJoin(mail, and(
      eq(mail.message_id, sql`lower(split_part(${pageViews.referrer}, '/', 3))`),
      eq(mail.slug, slugSegment),
      eq(mail.outcome, "accepted"),
      gte(pageViews.created_at, mail.smtp_accepted_at),
    ))
    .where(and(
      like(pageViews.path, `${KOSTNADSFRI_PATH_PREFIX}%`),
      inArray(stepSegment, [...KOSTNADSFRI_STEP_EVENTS]),
      sql`split_part(${pageViews.path}, '/', 5) = ''`,
      gt(pageViews.created_at, start),
      slugs ? inArray(slugSegment, [...slugs]) : undefined,
    ))
    .groupBy(pageViews.path, mail.message_id, mail.variant, mail.step)
    .orderBy(desc(sql`min(${pageViews.created_at})`))
    .limit(limit + 1);
}

function toFact(row: {
  path: string; messageId: string | null; variant: string | null; mailStep: string | null; firstAt: Date; rows: number;
}): KostnadsfriStepFact | null {
  const parsed = parseKostnadsfriStepPath(row.path);
  if (!parsed) return null;
  const verified = row.messageId !== null && MAIL_ID.test(row.messageId) &&
    (row.variant === "text" || row.variant === "animated") &&
    (row.mailStep === "first" || row.mailStep === "follow");
  return {
    slug: parsed.slug,
    step: parsed.event,
    mail: verified
      ? { messageId: row.messageId as string, variant: row.variant as "text" | "animated", mailStep: row.mailStep as "first" | "follow" }
      : null,
    firstAt: new Date(row.firstAt),
    rows: Number(row.rows) || 0,
  };
}

/**
 * Step facts grouped per (path, verified mail id). A trailing slash on a stored
 * path makes a second group for the same step; readers that dedupe per mail id
 * and step are unaffected. Throws on a DB error.
 */
export async function readKostnadsfriStepFacts(input: {
  days: number;
  slugs?: readonly string[];
  limit?: number;
}): Promise<{ facts: KostnadsfriStepFact[]; complete: boolean }> {
  const limit = input.limit ?? KOSTNADSFRI_STEP_GROUP_LIMIT;
  const start = windowStart(input.days);
  const groups = input.slugs ? batches([...new Set(input.slugs)]) : [null];
  const facts: KostnadsfriStepFact[] = [];
  let complete = true;
  for (const slugs of groups) {
    const rows = await readFactGroups(start, limit, slugs);
    if (rows.length > limit) complete = false;
    for (const row of rows.slice(0, limit)) {
      const fact = toFact(row);
      if (fact) facts.push(fact);
    }
  }
  return { facts, complete };
}

function minDate(a: Date | undefined, b: Date): Date {
  return a && a.getTime() <= b.getTime() ? a : b;
}

/** Folds facts into the register's per-invitation shape (pages[].steps). */
export function buildKostnadsfriRegisterSteps(facts: readonly KostnadsfriStepFact[]): Map<string, KostnadsfriRegisterSteps> {
  type MailEntry = { variant: "text" | "animated"; mailStep: "first" | "follow"; firstAt: Map<KostnadsfriStepEvent, Date> };
  const bySlug = new Map<string, { byMail: Map<string, MailEntry>; unlinked: Map<KostnadsfriStepEvent, number> }>();
  for (const fact of facts) {
    let slug = bySlug.get(fact.slug);
    if (!slug) {
      slug = { byMail: new Map(), unlinked: new Map() };
      bySlug.set(fact.slug, slug);
    }
    if (!fact.mail) {
      slug.unlinked.set(fact.step, (slug.unlinked.get(fact.step) ?? 0) + fact.rows);
      continue;
    }
    let entry = slug.byMail.get(fact.mail.messageId);
    if (!entry) {
      entry = { variant: fact.mail.variant, mailStep: fact.mail.mailStep, firstAt: new Map() };
      slug.byMail.set(fact.mail.messageId, entry);
    }
    entry.firstAt.set(fact.step, minDate(entry.firstAt.get(fact.step), fact.firstAt));
  }
  const result = new Map<string, KostnadsfriRegisterSteps>();
  for (const [slug, { byMail, unlinked }] of bySlug) {
    result.set(slug, {
      byMail: [...byMail.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([messageId, entry]) => ({
          messageId,
          variant: entry.variant,
          mailStep: entry.mailStep,
          firstAt: Object.fromEntries(KOSTNADSFRI_STEP_EVENTS.flatMap((step) => {
            const at = entry.firstAt.get(step);
            return at ? [[step, at.toISOString()]] : [];
          })),
        })),
      unlinked: Object.fromEntries(KOSTNADSFRI_STEP_EVENTS.flatMap((step) => {
        const rows = unlinked.get(step) ?? 0;
        return rows > 0 ? [[step, rows]] : [];
      })),
    });
  }
  return result;
}

/** Steps per requested slug for the register API. Throws on a DB error; empty slugs -> no query. */
export async function getKostnadsfriRegisterSteps(input: {
  days: number;
  slugs: readonly string[];
}): Promise<{ bySlug: Map<string, KostnadsfriRegisterSteps>; complete: boolean }> {
  if (input.slugs.length === 0) return { bySlug: new Map(), complete: true };
  const { facts, complete } = await readKostnadsfriStepFacts({ days: input.days, slugs: input.slugs });
  return { bySlug: buildKostnadsfriRegisterSteps(facts), complete };
}

/**
 * Whether each invitation's campaign account was saved to the customer's own
 * account (`users.provider = 'kostnadsfri_claimed'`, see kostnadsfri-account.ts).
 * Every requested slug gets a value. Throws on a DB error.
 */
export async function getKostnadsfriAccountSavedBySlug(slugs: readonly string[]): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  const slugByEmail = new Map<string, string[]>();
  for (const slug of slugs) {
    result.set(slug, false);
    const email = kostnadsfriCampaignEmail(slug);
    slugByEmail.set(email, [...(slugByEmail.get(email) ?? []), slug]);
  }
  for (const emails of batches([...slugByEmail.keys()])) {
    const rows = await db
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.provider, KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER), inArray(users.email, emails)));
    for (const row of rows) {
      for (const slug of slugByEmail.get(row.email) ?? []) result.set(slug, true);
    }
  }
  return result;
}

/**
 * Registreringens steg (`/registrering-kampanj/*` i `page_views`) grupperade per
 * sökväg och konto. Kontot knyts till inbjudan genom kampanjkontots e-post
 * (`slugByEmail`, byggd ur `kostnadsfriCampaignEmail`); andra konton ger
 * `slug: null`. Kastar vid DB-fel.
 */
export async function readCampaignRegisterFacts(input: {
  days: number;
  slugByEmail: ReadonlyMap<string, string>;
  limit?: number;
}): Promise<{ facts: CampaignRegisterFact[]; complete: boolean }> {
  const limit = input.limit ?? KOSTNADSFRI_STEP_GROUP_LIMIT;
  const rows = await db
    .select({
      path: pageViews.path,
      email: users.email,
      rows: sql<number>`count(*)`.mapWith(Number),
    })
    .from(pageViews)
    .leftJoin(users, eq(users.id, pageViews.user_id))
    .where(and(
      like(pageViews.path, `${CAMPAIGN_REGISTER_PATH_PREFIX}/%`),
      gt(pageViews.created_at, windowStart(input.days)),
    ))
    .groupBy(pageViews.path, pageViews.user_id, users.email)
    .orderBy(desc(sql`min(${pageViews.created_at})`))
    .limit(limit + 1);
  const facts: CampaignRegisterFact[] = [];
  for (const row of rows.slice(0, limit)) {
    const parsed = parseCampaignRegisterEventPath(row.path);
    if (!parsed) continue;
    facts.push({
      ...parsed,
      slug: (row.email && input.slugByEmail.get(row.email)) ?? null,
      rows: Number(row.rows) || 0,
    });
  }
  return { facts, complete: rows.length <= limit };
}

/**
 * Mail ids that got a prepared `/q` link for this invitation
 * (`extra.quickDemo.mailTraces`, see quick-mail-link.ts). Reads the raw stored
 * value on purpose: readQuickDemo returns null for an expired, unsubscribed or
 * disabled page, but the mail still carried the link when it was sent.
 */
export function readDirectLinkMailIds(extra: unknown): Set<string> {
  const ids = new Set<string>();
  if (!extra || typeof extra !== "object") return ids;
  const quickDemo = (extra as { quickDemo?: unknown }).quickDemo;
  if (!quickDemo || typeof quickDemo !== "object") return ids;
  const traces = (quickDemo as { mailTraces?: unknown }).mailTraces;
  if (!traces || typeof traces !== "object" || Array.isArray(traces)) return ids;
  for (const trace of Object.values(traces as Record<string, unknown>)) {
    if (!trace || typeof trace !== "object") continue;
    const { mailId, variant } = trace as { mailId?: unknown; variant?: unknown };
    if (typeof mailId === "string" && MAIL_ID.test(mailId) && (variant === "rent" || variant === "animated")) {
      ids.add(mailId);
    }
  }
  return ids;
}

type KostnadsfriCohortMail = { messageId: string; slug: string; variant: "text" | "animated"; source: AcceptedFirstMail };

const acceptedFirstMailFields = {
  messageId: mail.message_id, slug: mail.slug, variant: mail.variant, flowId: mail.flow_id, acceptedAt: mail.smtp_accepted_at,
};

function acceptedFirstMailsWhere(start: Date) {
  return and(
    eq(mail.outcome, "accepted"),
    eq(mail.step, "first"),
    isNotNull(mail.smtp_accepted_at),
    gt(mail.smtp_accepted_at, start),
  );
}

/**
 * Bransch, tema och kampanj (add-kostnadsfri-funnel-events.sql) läses med en
 * reserv: innan migrationen är applicerad faller läsningen tillbaka till de
 * gamla kolumnerna, så stegtratten fungerar som förut och detaljdelen härleder
 * bransch ur förslaget och kampanj ur flödet.
 */
async function readAcceptedFirstMails(start: Date): Promise<AcceptedFirstMail[]> {
  try {
    return await db
      .select({ ...acceptedFirstMailFields, campaign: mail.campaign, industry: mail.industry, industryTheme: mail.industry_theme })
      .from(mail)
      .where(acceptedFirstMailsWhere(start));
  } catch {
    return db.select(acceptedFirstMailFields).from(mail).where(acceptedFirstMailsWhere(start));
  }
}

const VARIANTS: readonly KostnadsfriFunnelVariant[] = ["all", "text", "animated"];

function emptyStepRecord(): Record<KostnadsfriStepEvent, number> {
  return Object.fromEntries(KOSTNADSFRI_STEP_EVENTS.map((step) => [step, 0])) as Record<KostnadsfriStepEvent, number>;
}

type FunnelPage = Pick<KostnadsfriPage, "slug" | "extra_data"> & { industry?: string | null };
type AcceptedFirstMail = {
  messageId: string;
  slug: string;
  variant: string;
  flowId?: string;
  acceptedAt?: Date | null;
  campaign?: string | null;
  industry?: string | null;
  industryTheme?: string | null;
};

/** Accepted first mails whose message id got a prepared `/q` link for the same invitation. */
function selectDirectLinkCohort(
  acceptedFirstMails: readonly AcceptedFirstMail[],
  pagesBySlug: ReadonlyMap<string, FunnelPage>,
): Map<string, KostnadsfriCohortMail> {
  const cohort = new Map<string, KostnadsfriCohortMail>();
  for (const row of acceptedFirstMails) {
    if (!MAIL_ID.test(row.messageId) || (row.variant !== "text" && row.variant !== "animated")) continue;
    const page = pagesBySlug.get(row.slug);
    if (!page || !readDirectLinkMailIds(page.extra_data).has(row.messageId)) continue;
    cohort.set(row.messageId, { messageId: row.messageId, slug: row.slug, variant: row.variant, source: row });
  }
  return cohort;
}

/** The mail the invitation's builder project is attributed to: the SMTP-matched binding, else the activation link's id. */
function attributedMailId(
  qb: KostnadsfriQuickBuilderStats | null | undefined,
  page: FunnelPage | undefined,
): string | null {
  return qb?.mailMessageId ?? readQuickBuilderCampaignMarker(page?.extra_data)?.activationMailId ?? null;
}

/**
 * Trattloggen till detaljdelen: `null` när läsningen misslyckades (t.ex. innan
 * migrationen är applicerad). Utelämnad = ingen detaljdel alls.
 */
export type KostnadsfriFunnelDetailInput = {
  facts: { facts: readonly KostnadsfriFunnelFact[]; complete: boolean } | null;
  /** Genereringsloggen per byggarchatt; null när den inte kunde läsas. */
  buildLogs: ReadonlyMap<string, readonly KostnadsfriBuildLog[]> | null;
  /** Byggarchattens versioner (sparad version och användbar sida); null eller utelämnad när de inte kunde läsas. */
  buildVersions?: ReadonlyMap<string, readonly KostnadsfriBuildVersion[]> | null;
};

/**
 * Pure aggregation behind getKostnadsfriStepFunnel. `claimedBySlug` is null
 * when the users read failed; then accountSaved is null in every group.
 */
export function buildKostnadsfriStepFunnel(input: {
  days: number;
  checkedAt: string;
  facts: readonly KostnadsfriStepFact[];
  complete: boolean;
  acceptedFirstMails: readonly AcceptedFirstMail[];
  pages: readonly FunnelPage[];
  quickBuilders: ReadonlyMap<string, KostnadsfriQuickBuilderStats | null>;
  claimedBySlug: ReadonlyMap<string, boolean> | null;
  detail?: KostnadsfriFunnelDetailInput;
  /** Registreringens steg; null när de inte kunde läsas. Utelämnad = ingen registreringsdel alls. */
  registration?: { facts: readonly CampaignRegisterFact[]; complete: boolean } | null;
}): KostnadsfriStepFunnel {
  const pagesBySlug = new Map(input.pages.map((page) => [page.slug, page]));
  const cohort = selectDirectLinkCohort(input.acceptedFirstMails, pagesBySlug);
  // Inbjudningar vars byggprojekt hör till ett kohortmejl: samma regel som kontot.
  const attributedSlugs = new Set([...cohort.values()].flatMap((m) =>
    attributedMailId(input.quickBuilders.get(m.slug), pagesBySlug.get(m.slug)) === m.messageId ? [m.slug] : []));
  const openedSlugs = registerOpenedSlugs(input.registration?.facts ?? []);

  // Distinct mail ids per step, inside and outside the cohort; distinct slugs for rows without a mail id.
  const reached = new Map<KostnadsfriStepEvent, Set<string>>();
  const outside = new Map<KostnadsfriStepEvent, Set<string>>();
  const unlinked = new Map<KostnadsfriStepEvent, Set<string>>();
  const firstAt = new Map<string, Map<KostnadsfriStepEvent, Date>>();
  const add = (map: Map<KostnadsfriStepEvent, Set<string>>, step: KostnadsfriStepEvent, key: string) => {
    let set = map.get(step);
    if (!set) map.set(step, (set = new Set()));
    set.add(key);
  };
  for (const fact of input.facts) {
    if (!fact.mail) add(unlinked, fact.step, fact.slug);
    else if (cohort.get(fact.mail.messageId)?.slug === fact.slug) {
      add(reached, fact.step, fact.mail.messageId);
      const steps = firstAt.get(fact.mail.messageId) ?? new Map<KostnadsfriStepEvent, Date>();
      steps.set(fact.step, minDate(steps.get(fact.step), fact.firstAt));
      firstAt.set(fact.mail.messageId, steps);
    } else add(outside, fact.step, fact.mail.messageId);
  }
  const has = (step: KostnadsfriStepEvent, id: string) => reached.get(step)?.has(id) === true;

  const groups: KostnadsfriFunnelGroup[] = VARIANTS.map((variant) => {
    const mails = [...cohort.values()].filter((m) => variant === "all" || m.variant === variant);
    const count = (predicate: (m: KostnadsfriCohortMail) => boolean) => mails.filter(predicate).length;
    let buildFactsUnknown = 0;
    let firstBuildDone = 0;
    let changedAgain = 0;
    let accountSaved = 0;
    let builtWithoutSteps = 0;
    for (const m of mails) {
      const qb = input.quickBuilders.get(m.slug);
      if (qb === null || qb === undefined) buildFactsUnknown += 1;
      if (attributedMailId(qb, pagesBySlug.get(m.slug)) !== m.messageId) continue;
      // The chain stays monotonic: the build steps need this mail's byggstart row. Builds through
      // the older flow, before the step rows existed, are reported on their own.
      if (!has("byggstart", m.messageId)) {
        if (qb?.activated && qb.completedEdits >= 1) builtWithoutSteps += 1;
        continue;
      }
      if (qb?.activated && qb.completedEdits >= 1) firstBuildDone += 1;
      if (qb?.activated && qb.completedEdits >= 2) changedAgain += 1;
      if (input.claimedBySlug?.get(m.slug) === true) accountSaved += 1;
    }
    const counts: Record<KostnadsfriFunnelStep, number | null> = {
      accepted: mails.length,
      opened: count((m) => has("alina", m.messageId)),
      answered: count((m) => has("fraga1-besvarad", m.messageId) || has("fraga2-besvarad", m.messageId) ||
        has("fraga3-besvarad", m.messageId)),
      pressedBuild: count((m) => has("bygge", m.messageId)),
      buildStarted: count((m) => has("byggstart", m.messageId)),
      firstBuildDone,
      changedAgain,
      accountSaved: input.claimedBySlug ? accountSaved : null,
    };
    const question = (position: 1 | 2 | 3) => ({
      position,
      answered: count((m) => has(`fraga${position}-besvarad`, m.messageId)),
      skipped: count((m) => has(`fraga${position}-hoppad`, m.messageId)),
    });
    return { variant, counts, buildFactsUnknown, builtWithoutSteps, questions: [question(1), question(2), question(3)] };
  });

  const toRecord = (map: Map<KostnadsfriStepEvent, Set<string>>) => {
    const record = emptyStepRecord();
    for (const [step, set] of map) record[step] = set.size;
    return record;
  };
  return {
    available: true,
    complete: input.complete,
    windowDays: input.days,
    checkedAt: input.checkedAt,
    groups,
    outsideCohort: toRecord(outside),
    unlinked: toRecord(unlinked),
    ...(input.detail ? {
      detail: buildKostnadsfriFunnelDetail({
        cohort: [...cohort.values()].map(toDetailMail),
        stepFirstAt: (messageId, step) => firstAt.get(messageId)?.get(step),
        facts: input.detail.facts?.facts ?? [],
        available: input.detail.facts !== null,
        complete: input.complete && (input.detail.facts?.complete ?? false),
        outcomes: new Map([...cohort.values()].map((m) => {
          const qb = input.quickBuilders.get(m.slug);
          const page = pagesBySlug.get(m.slug);
          const startedAttributed = attributedMailId(qb, page) === m.messageId && has("byggstart", m.messageId);
          const outcome: FunnelDetailMailOutcome = {
            startedAttributed,
            firstBuildDone: startedAttributed && qb?.activated === true && qb.completedEdits >= 1,
            registerOpened: startedAttributed && openedSlugs.has(m.slug),
            accountSaved: startedAttributed && input.claimedBySlug?.get(m.slug) === true,
            chatId: readQuickBuilderCampaignMarker(page?.extra_data)?.chatId ?? null,
          };
          return [m.messageId, outcome];
        })),
        buildLogs: input.detail.buildLogs,
        buildVersions: input.detail.buildVersions ?? null,
        pages: pagesBySlug,
      }),
    } : {}),
    ...(input.registration !== undefined ? {
      registration: buildKostnadsfriRegistrationFunnel({
        facts: input.registration?.facts ?? null,
        complete: input.registration?.complete ?? false,
        cohortSlugs: attributedSlugs,
      }),
    } : {}),
  };
}

function toDetailMail(m: KostnadsfriCohortMail): FunnelDetailCohortMail {
  return {
    messageId: m.messageId,
    slug: m.slug,
    flowId: m.source.flowId ?? "",
    campaign: m.source.campaign ?? null,
    industry: m.source.industry ?? null,
    industryTheme: m.source.industryTheme ?? null,
    acceptedAt: m.source.acceptedAt ?? null,
  };
}

/**
 * The admin funnel for the direct-link cohort: accepted first mails in the
 * period whose message id got a prepared `/q` link. Never throws: a failed
 * step or cohort read gives available=false; a failed users read gives
 * accountSaved=null.
 */
export async function getKostnadsfriStepFunnel(input: {
  days: number;
  pages: readonly FunnelPage[];
  quickBuilders: ReadonlyMap<string, KostnadsfriQuickBuilderStats | null>;
  checkedAt: string;
}): Promise<KostnadsfriStepFunnel> {
  let facts: KostnadsfriStepFact[];
  let complete: boolean;
  let acceptedFirstMails: AcceptedFirstMail[];
  try {
    [{ facts, complete }, acceptedFirstMails] = await Promise.all([
      readKostnadsfriStepFacts({ days: input.days }),
      readAcceptedFirstMails(windowStart(input.days)),
    ]);
  } catch {
    return {
      available: false, complete: false, windowDays: input.days, checkedAt: input.checkedAt,
      groups: [], outsideCohort: null, unlinked: null,
    };
  }

  // Only invitations with an attributed cohort mail can add to accountSaved, so only they are read.
  const pagesBySlug = new Map(input.pages.map((page) => [page.slug, page]));
  const attributed = [...selectDirectLinkCohort(acceptedFirstMails, pagesBySlug).values()]
    .filter((m) => attributedMailId(input.quickBuilders.get(m.slug), pagesBySlug.get(m.slug)) === m.messageId);
  const attributedSlugs = [...new Set(attributed.map((m) => m.slug))];
  const chatIds = attributed.flatMap((m) => readQuickBuilderCampaignMarker(pagesBySlug.get(m.slug)?.extra_data)?.chatId ?? []);
  const slugByEmail = new Map(input.pages.map((page) => [kostnadsfriCampaignEmail(page.slug), page.slug]));
  // Trattloggen, genereringsloggen och registreringen är tillägg: ett fel där fäller aldrig stegtratten.
  const [claimedBySlug, funnelFacts, buildLogs, buildVersions, registration] = await Promise.all([
    attributedSlugs.length > 0
      ? getKostnadsfriAccountSavedBySlug(attributedSlugs).catch(() => null)
      : Promise.resolve(new Map<string, boolean>()),
    readKostnadsfriFunnelFacts({ days: input.days }).catch(() => null),
    chatIds.length > 0 ? readKostnadsfriBuildLogs(chatIds).catch(() => null) : Promise.resolve(new Map()),
    chatIds.length > 0 ? readKostnadsfriBuildVersions(chatIds).catch(() => null) : Promise.resolve(new Map()),
    input.pages.length > 0
      ? readCampaignRegisterFacts({ days: input.days, slugByEmail }).catch(() => null)
      : Promise.resolve({ facts: [], complete: true }),
  ]);
  return buildKostnadsfriStepFunnel({
    days: input.days, checkedAt: input.checkedAt, facts, complete, acceptedFirstMails,
    pages: input.pages, quickBuilders: input.quickBuilders, claimedBySlug,
    detail: { facts: funnelFacts, buildLogs, buildVersions },
    registration,
  });
}
