import { sql } from "drizzle-orm";
import {
  creditPackageIdFromPurchaseDescription,
  resolvePurchasedCreditPackage,
} from "@/lib/billing/credit-packages";
import { db } from "@/lib/db/client";
import {
  PERIOD_KEYS,
  periodStart,
  privilegedAccountSql,
  toCount,
  toFlag,
  type GrowthPeriod,
} from "./admin-growth-stats";
import { assertDbConfigured } from "./shared";

/**
 * Creditköp för `/admin` (H26).
 *
 * Ett köp är en rad i `transactions` med `type = 'purchase'`, skriven av
 * Stripe-webhooken (`amount` = credits, `description` = `Köp: <paket-id>`).
 * Beloppet i kronor sparas inte. Credits är sanningen; kronor visas bara som
 * ungefärliga när paketets id och köpets credits stämmer med paketet i dag
 * eller med en tidigare storlek av det (`PREVIOUS_CREDIT_PACKAGE_SIZES`).
 * Bara läsning: ingen migration och inga anrop till Stripe.
 */

export const RECENT_PURCHASE_LIMIT = 20;

export type PurchaseTotals = {
  purchases: number;
  credits: number;
  /** Unika köpande konton. */
  buyers: number;
  /** Summan av de köp vars pris kan härledas ur paketet; ungefärlig. */
  approxSek: number;
  /** Köp där priset inte kan härledas (okänt paket eller okänd storlek). */
  unknownSekPurchases: number;
};

export type PurchasePackageRow = {
  /** Paket-id ur webhookens text, `null` när texten saknar id. */
  packageId: string | null;
  /** Paketets namn när köpets credits stämmer med paketet i dag eller tidigare. */
  packageName: string | null;
  creditsPerPurchase: number;
  purchases: number;
  credits: number;
  approxSek: number | null;
};

export type RecentPurchase = {
  id: string;
  createdAt: string;
  userId: string;
  /** Samma uppgifter som `/admin/anvandare` visar om kontot. */
  name: string | null;
  email: string;
  packageId: string | null;
  packageName: string | null;
  credits: number;
  approxSek: number | null;
  /** Admin- eller testkonto: syns i listan men räknas inte i summorna. */
  testAccount: boolean;
};

export type AdminPurchaseStats = {
  generatedAt: string;
  total: PurchaseTotals;
  periods: Record<GrowthPeriod, PurchaseTotals>;
  /** Alla tider, utan admin- och testkonton, flest köp först. */
  packages: PurchasePackageRow[];
  /** De senaste köpen, även admin- och testkontons. */
  recent: RecentPurchase[];
  /** Admin- och testkontons köp, alla tider; ingår inte i summorna ovan. */
  excluded: { purchases: number; credits: number };
};

type Rows = Array<Record<string, unknown>>;

function rowsOf(result: unknown): Rows {
  return (result as { rows?: Rows }).rows ?? [];
}

function toIso(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

/**
 * Paketet bakom ett köp, när det kan avgöras säkert: id:t (även ett äldre id)
 * pekar på ett paket i dag och köpet gav exakt paketets credits, i dag eller
 * i en tidigare storlek. Priset är det som gällde för den storleken. Ett köp
 * med andra credits får inget paket och inget pris.
 */
export function resolvePurchasePackage(
  packageId: string | null | undefined,
  credits: number,
): { name: string; approxSek: number } | null {
  const purchase = resolvePurchasedCreditPackage(packageId, credits);
  return purchase ? { name: purchase.pkg.name, approxSek: purchase.price } : null;
}

function emptyTotals(): PurchaseTotals {
  return { purchases: 0, credits: 0, buyers: 0, approxSek: 0, unknownSekPurchases: 0 };
}

export async function getAdminPurchaseStats(now: Date = new Date()): Promise<AdminPurchaseStats> {
  assertDbConfigured();
  const privileged = privilegedAccountSql(sql`u.email`);
  const day = periodStart(now, "day");
  const week = periodStart(now, "week");
  const month = periodStart(now, "month");

  const [groupResult, buyerResult, recentResult] = await Promise.all([
    // Köp per paket-text och credits: få rader, summeras per period nedan.
    db.execute(sql`
      SELECT
        t.description AS description,
        t.amount AS credits,
        ${privileged} AS privileged,
        count(*)::int AS total,
        (count(*) FILTER (WHERE t.created_at > ${day}))::int AS day,
        (count(*) FILTER (WHERE t.created_at > ${week}))::int AS week,
        (count(*) FILTER (WHERE t.created_at > ${month}))::int AS month
      FROM transactions t
      JOIN users u ON u.id = t.user_id
      WHERE t.type = 'purchase'
      GROUP BY 1, 2, 3
    `),
    db.execute(sql`
      SELECT
        count(DISTINCT t.user_id)::int AS total,
        (count(DISTINCT t.user_id) FILTER (WHERE t.created_at > ${day}))::int AS day,
        (count(DISTINCT t.user_id) FILTER (WHERE t.created_at > ${week}))::int AS week,
        (count(DISTINCT t.user_id) FILTER (WHERE t.created_at > ${month}))::int AS month
      FROM transactions t
      JOIN users u ON u.id = t.user_id
      WHERE t.type = 'purchase' AND NOT ${privileged}
    `),
    db.execute(sql`
      SELECT
        t.id AS id,
        t.created_at AS "createdAt",
        t.amount AS credits,
        t.description AS description,
        t.user_id AS "userId",
        u.name AS name,
        u.email AS email,
        ${privileged} AS privileged
      FROM transactions t
      JOIN users u ON u.id = t.user_id
      WHERE t.type = 'purchase'
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ${RECENT_PURCHASE_LIMIT}
    `),
  ]);

  const total = emptyTotals();
  const periods = Object.fromEntries(
    PERIOD_KEYS.map((period) => [period, emptyTotals()]),
  ) as Record<GrowthPeriod, PurchaseTotals>;
  const packages: PurchasePackageRow[] = [];
  const excluded = { purchases: 0, credits: 0 };

  for (const row of rowsOf(groupResult)) {
    const creditsPerPurchase = toCount(row.credits);
    const purchases = toCount(row.total);
    if (toFlag(row.privileged)) {
      excluded.purchases += purchases;
      excluded.credits += purchases * creditsPerPurchase;
      continue;
    }
    const packageId = creditPackageIdFromPurchaseDescription(row.description as string | null) ?? null;
    const resolved = resolvePurchasePackage(packageId, creditsPerPurchase);
    packages.push({
      packageId,
      packageName: resolved?.name ?? null,
      creditsPerPurchase,
      purchases,
      credits: purchases * creditsPerPurchase,
      approxSek: resolved ? purchases * resolved.approxSek : null,
    });
    const targets: Array<[PurchaseTotals, number]> = [
      [total, purchases],
      ...PERIOD_KEYS.map((period) => [periods[period], toCount(row[period])] as [PurchaseTotals, number]),
    ];
    for (const [totals, count] of targets) {
      totals.purchases += count;
      totals.credits += count * creditsPerPurchase;
      if (resolved) totals.approxSek += count * resolved.approxSek;
      else totals.unknownSekPurchases += count;
    }
  }

  const buyers = rowsOf(buyerResult)[0] ?? {};
  total.buyers = toCount(buyers.total);
  for (const period of PERIOD_KEYS) periods[period].buyers = toCount(buyers[period]);

  packages.sort((a, b) => b.purchases - a.purchases || b.credits - a.credits);

  const recent = rowsOf(recentResult).map((row): RecentPurchase => {
    const credits = toCount(row.credits);
    const packageId = creditPackageIdFromPurchaseDescription(row.description as string | null) ?? null;
    const resolved = resolvePurchasePackage(packageId, credits);
    return {
      id: String(row.id),
      createdAt: toIso(row.createdAt),
      userId: String(row.userId),
      name: (row.name as string | null) ?? null,
      email: String(row.email ?? ""),
      packageId,
      packageName: resolved?.name ?? null,
      credits,
      approxSek: resolved?.approxSek ?? null,
      testAccount: toFlag(row.privileged),
    };
  });

  return { generatedAt: now.toISOString(), total, periods, packages, recent, excluded };
}
