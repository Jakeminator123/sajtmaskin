import { and, eq, gt, inArray, isNotNull, min, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { pageViews, users } from "@/lib/db/schema";
import {
  KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER,
  KOSTNADSFRI_CAMPAIGN_PROVIDER,
} from "@/lib/kostnadsfri/campaign-account";
import {
  QUICK_DEMO_DOWNLOAD_PATH_PATTERN,
  SITE_DOWNLOAD_EVENT_PATHS,
} from "@/lib/analytics/site-download-events";
import { assertDbConfigured } from "./shared";
import { privilegedAccountEmails } from "./users";

/**
 * Konton och nedladdningar för `/admin` (H17, ägarbeslut S1 2026-12-06), och
 * tratten från konto till köp (H26).
 *
 * Bara antal, aldrig e-post eller andra uppgifter per konto. Perioderna är
 * glidande fönster bakåt från `now`: senaste dygnet, 7 och 30 dagarna.
 */

export const GROWTH_PERIODS = { day: 1, week: 7, month: 30 } as const;
export type GrowthPeriod = keyof typeof GROWTH_PERIODS;

/**
 * Kontots ursprung enligt `users.provider` (ägarbeslut 2026-10-17):
 * `kostnadsfri` = kampanjkonto som inte sparats, `kostnadsfri_claimed` =
 * sparat kampanjkonto (projekten har flyttats till kundens eget konto, som
 * räknas som frivilligt registrerat). Allt annat (e-post, Google, admin-skapat)
 * är frivilligt registrerat.
 */
export type AccountOrigin = "voluntary" | "campaignUnclaimed" | "campaignClaimed";

export function accountOriginForProvider(provider: string | null | undefined): AccountOrigin {
  if (provider === KOSTNADSFRI_CAMPAIGN_PROVIDER) return "campaignUnclaimed";
  if (provider === KOSTNADSFRI_CAMPAIGN_CLAIMED_PROVIDER) return "campaignClaimed";
  return "voluntary";
}

export type AccountCounts = Record<AccountOrigin | "all", number>;

export type DownloadCounts = {
  /** Alla registrerade nedladdningar i perioden, även gäster utan konto. */
  total: number;
  zip: number;
  github: number;
  /** Snabbdemons HTML-nedladdning i kostnadsfri-flödet (mätt sedan tidigare). */
  quickDemo: number;
  /** Unika konton bland nedladdningarna; gäster utan konto räknas inte. */
  accounts: number;
};

/** Tratten håller isär frivilliga konton och Kostnadsfri-kampanjkonton (sparade och osparade). */
export type FunnelSegment = "voluntary" | "campaign";

/**
 * Konton skapade i perioden (kohort) och hur många av dem som någon gång har
 * nått varje steg. Ett bygge är en färdig version (`generation_billings`).
 */
export type FunnelCounts = {
  accounts: number;
  /** Minst en färdig version. */
  built: number;
  /** Minst två färdiga versioner: en ändring eller ett andra bygge. */
  builtTwice: number;
  /** Fått minst en version gratis: en av kontots gratisversioner (H25) eller kampanjens. */
  usedFreeBuild: number;
  /** Minst ett creditköp (`transactions.type = 'purchase'`). */
  purchased: number;
};

export type FunnelBySegment = Record<FunnelSegment, FunnelCounts>;

export type AdminGrowthStats = {
  generatedAt: string;
  accounts: { total: AccountCounts; periods: Record<GrowthPeriod, AccountCounts> };
  downloads: {
    periods: Record<GrowthPeriod, DownloadCounts>;
    /** Första ZIP- eller GitHub-händelsen; `null` tills någon har laddat ner. */
    trackedSince: string | null;
  };
  funnel: {
    total: FunnelBySegment;
    periods: Record<GrowthPeriod, FunnelBySegment>;
    /** Admin- och testkonton som tratten utesluter, oavsett när de skapades. */
    excludedAccounts: number;
  };
};

export const PERIOD_KEYS = Object.keys(GROWTH_PERIODS) as GrowthPeriod[];

export function periodStart(now: Date, period: GrowthPeriod): Date {
  return new Date(now.getTime() - GROWTH_PERIODS[period] * 24 * 60 * 60 * 1000);
}

function emptyAccountCounts(): AccountCounts {
  return { all: 0, voluntary: 0, campaignUnclaimed: 0, campaignClaimed: 0 };
}

/** `count(*)` och `::int` kan ändå komma som sträng beroende på drivrutin. */
export function toCount(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function countWhere(condition: SQL | undefined): SQL<number> {
  return sql<number>`(count(*) filter (where ${condition}))::int`;
}

/**
 * Sant för admin- och testkonton: samma adresser som `isAdminEmail` och
 * avräkningens `isTestUser` känner igen (`ADMIN_EMAILS`, `SUPERADMIN_EMAIL`,
 * `TEST_USER_EMAIL`). Adresserna går som parametrar och lämnar aldrig servern.
 */
export function privilegedAccountSql(email: SQL): SQL<boolean> {
  const emails = privilegedAccountEmails();
  return emails.length > 0
    ? sql<boolean>`(lower(btrim(${email})) in ${emails})`
    : sql<boolean>`false`;
}

/** Postgres-booleaner kommer som `true`, men tål `'t'` från en annan drivrutin. */
export function toFlag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function emptyFunnelCounts(): FunnelCounts {
  return { accounts: 0, built: 0, builtTwice: 0, usedFreeBuild: 0, purchased: 0 };
}

function emptyFunnelBySegment(): FunnelBySegment {
  return { voluntary: emptyFunnelCounts(), campaign: emptyFunnelCounts() };
}

function funnelSegmentForProvider(provider: string | null | undefined): FunnelSegment {
  return accountOriginForProvider(provider) === "voluntary" ? "voluntary" : "campaign";
}

/**
 * Tratten per kohort (H26). Frågan grupperar konton på ursprung och hur långt
 * de kommit, så svaret är några få rader oavsett antal konton. Byggen räknas
 * på kontot som byggde; ett sparat kampanjkontos byggen stannar där.
 */
async function getFunnelCounts(now: Date): Promise<AdminGrowthStats["funnel"]> {
  const result = await db.execute(sql`
    WITH builds AS (
      SELECT
        user_id,
        count(*) AS versions,
        bool_or(free_generation_applied OR campaign_free_applied) AS used_free
      FROM generation_billings
      WHERE user_id IS NOT NULL
      GROUP BY user_id
    ),
    buyers AS (
      SELECT DISTINCT user_id FROM transactions WHERE type = 'purchase'
    )
    SELECT
      u.provider AS provider,
      ${privilegedAccountSql(sql`u.email`)} AS privileged,
      LEAST(COALESCE(b.versions, 0), 2)::int AS versions,
      COALESCE(b.used_free, false) AS "usedFree",
      (p.user_id IS NOT NULL) AS purchased,
      count(*)::int AS total,
      (count(*) FILTER (WHERE u.created_at > ${periodStart(now, "day")}))::int AS day,
      (count(*) FILTER (WHERE u.created_at > ${periodStart(now, "week")}))::int AS week,
      (count(*) FILTER (WHERE u.created_at > ${periodStart(now, "month")}))::int AS month
    FROM users u
    LEFT JOIN builds b ON b.user_id = u.id
    LEFT JOIN buyers p ON p.user_id = u.id
    GROUP BY 1, 2, 3, 4, 5
  `);
  const rows = ((result as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? []);

  const total = emptyFunnelBySegment();
  const periods = Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, emptyFunnelBySegment()]),
  ) as Record<GrowthPeriod, FunnelBySegment>;
  let excludedAccounts = 0;

  for (const row of rows) {
    if (toFlag(row.privileged)) {
      excludedAccounts += toCount(row.total);
      continue;
    }
    const segment = funnelSegmentForProvider(row.provider as string | null);
    const versions = toCount(row.versions);
    const usedFree = toFlag(row.usedFree);
    const purchased = toFlag(row.purchased);
    const targets: Array<[FunnelCounts, number]> = [
      [total[segment], toCount(row.total)],
      ...PERIOD_KEYS.map((period) => [periods[period][segment], toCount(row[period])] as [FunnelCounts, number]),
    ];
    for (const [counts, accounts] of targets) {
      counts.accounts += accounts;
      if (versions >= 1) counts.built += accounts;
      if (versions >= 2) counts.builtTwice += accounts;
      if (usedFree) counts.usedFreeBuild += accounts;
      if (purchased) counts.purchased += accounts;
    }
  }
  return { total, periods, excludedAccounts };
}

async function getAccountCounts(now: Date): Promise<AdminGrowthStats["accounts"]> {
  const rows = await db
    .select({
      provider: users.provider,
      total: sql<number>`count(*)::int`,
      day: countWhere(gt(users.created_at, periodStart(now, "day"))),
      week: countWhere(gt(users.created_at, periodStart(now, "week"))),
      month: countWhere(gt(users.created_at, periodStart(now, "month"))),
    })
    .from(users)
    .groupBy(users.provider);

  const total = emptyAccountCounts();
  const periods = Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, emptyAccountCounts()]),
  ) as Record<GrowthPeriod, AccountCounts>;

  for (const row of rows) {
    const origin = accountOriginForProvider(row.provider);
    const rowTotal = toCount(row.total);
    total[origin] += rowTotal;
    total.all += rowTotal;
    for (const period of PERIOD_KEYS) {
      const count = toCount(row[period]);
      periods[period][origin] += count;
      periods[period].all += count;
    }
  }
  return { total, periods };
}

async function getDownloadCounts(now: Date): Promise<AdminGrowthStats["downloads"]> {
  const zip = eq(pageViews.path, SITE_DOWNLOAD_EVENT_PATHS.zip);
  const github = eq(pageViews.path, SITE_DOWNLOAD_EVENT_PATHS.github);
  const quickDemo = sql`${pageViews.path} ~ ${QUICK_DEMO_DOWNLOAD_PATH_PATTERN}`;

  const columns: Record<string, SQL> = {};
  for (const period of PERIOD_KEYS) {
    const inPeriod = gt(pageViews.created_at, periodStart(now, period));
    columns[`${period}Zip`] = countWhere(and(inPeriod, zip));
    columns[`${period}Github`] = countWhere(and(inPeriod, github));
    columns[`${period}QuickDemo`] = countWhere(and(inPeriod, quickDemo));
    columns[`${period}Accounts`] =
      sql<number>`(count(distinct ${pageViews.user_id}) filter (where ${and(inPeriod, isNotNull(pageViews.user_id))}))::int`;
  }

  const [[row], [first]] = await Promise.all([
    // Den längsta perioden avgränsar raderna, så frågan går på `created_at`-
    // indexet i stället för att läsa hela `page_views`.
    db
      .select(columns)
      .from(pageViews)
      .where(
        and(gt(pageViews.created_at, periodStart(now, "month")), or(zip, github, quickDemo)),
      ),
    // Exakta sökvägar går på `path`-indexet.
    db
      .select({ at: min(pageViews.created_at) })
      .from(pageViews)
      .where(inArray(pageViews.path, [SITE_DOWNLOAD_EVENT_PATHS.zip, SITE_DOWNLOAD_EVENT_PATHS.github])),
  ]);

  const values = (row ?? {}) as Record<string, unknown>;
  const periods = Object.fromEntries(
    PERIOD_KEYS.map((period) => {
      const zipCount = toCount(values[`${period}Zip`]);
      const githubCount = toCount(values[`${period}Github`]);
      const quickDemoCount = toCount(values[`${period}QuickDemo`]);
      return [
        period,
        {
          total: zipCount + githubCount + quickDemoCount,
          zip: zipCount,
          github: githubCount,
          quickDemo: quickDemoCount,
          accounts: toCount(values[`${period}Accounts`]),
        },
      ];
    }),
  ) as Record<GrowthPeriod, DownloadCounts>;

  const since = first?.at;
  const trackedSince = since instanceof Date && !Number.isNaN(since.getTime()) ? since.toISOString() : null;
  return { periods, trackedSince };
}

export async function getAdminGrowthStats(now: Date = new Date()): Promise<AdminGrowthStats> {
  assertDbConfigured();
  const [accounts, downloads, funnel] = await Promise.all([
    getAccountCounts(now),
    getDownloadCounts(now),
    getFunnelCounts(now),
  ]);
  return { generatedAt: now.toISOString(), accounts, downloads, funnel };
}
