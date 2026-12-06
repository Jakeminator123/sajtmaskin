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

/**
 * Konton och nedladdningar för `/admin` (H17, ägarbeslut S1 2026-12-06).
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

export type AdminGrowthStats = {
  generatedAt: string;
  accounts: { total: AccountCounts; periods: Record<GrowthPeriod, AccountCounts> };
  downloads: {
    periods: Record<GrowthPeriod, DownloadCounts>;
    /** Första ZIP- eller GitHub-händelsen; `null` tills någon har laddat ner. */
    trackedSince: string | null;
  };
};

const PERIOD_KEYS = Object.keys(GROWTH_PERIODS) as GrowthPeriod[];

function periodStart(now: Date, period: GrowthPeriod): Date {
  return new Date(now.getTime() - GROWTH_PERIODS[period] * 24 * 60 * 60 * 1000);
}

function emptyAccountCounts(): AccountCounts {
  return { all: 0, voluntary: 0, campaignUnclaimed: 0, campaignClaimed: 0 };
}

/** `count(*)` och `::int` kan ändå komma som sträng beroende på drivrutin. */
function toCount(value: unknown): number {
  const numeric = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(numeric) ? numeric : 0;
}

function countWhere(condition: SQL | undefined): SQL<number> {
  return sql<number>`(count(*) filter (where ${condition}))::int`;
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
  const [accounts, downloads] = await Promise.all([getAccountCounts(now), getDownloadCounts(now)]);
  return { generatedAt: now.toISOString(), accounts, downloads };
}
