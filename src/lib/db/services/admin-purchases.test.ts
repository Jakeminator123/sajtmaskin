import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const groupRows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));
const buyerRow = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const recentRows = vi.hoisted(() => ({ value: [] as Array<Record<string, unknown>> }));
const queries = vi.hoisted(() => ({ value: [] as SQL[] }));
const privilegedEmails = vi.hoisted(() => ({ value: [] as string[] }));

vi.mock("./shared", () => ({ assertDbConfigured: vi.fn() }));
vi.mock("./users", () => ({ privilegedAccountEmails: () => privilegedEmails.value }));
vi.mock("@/lib/db/client", () => ({
  db: {
    execute: async (query: SQL) => {
      queries.value.push(query);
      const text = new PgDialect().sqlToQuery(query).sql;
      if (text.includes("ORDER BY t.created_at DESC")) return { rows: recentRows.value };
      if (text.includes("count(DISTINCT t.user_id)")) return { rows: [buyerRow.value] };
      return { rows: groupRows.value };
    },
  },
}));

const { getAdminPurchaseStats, resolvePurchasePackage } = await import("./admin-purchases");

const NOW = new Date("2026-12-07T12:00:00Z");
const zeroTotals = { purchases: 0, credits: 0, buyers: 0, approxSek: 0, unknownSekPurchases: 0 };

function compiled() {
  const dialect = new PgDialect();
  return queries.value.map((query) => dialect.sqlToQuery(query));
}

describe("H26: getAdminPurchaseStats", () => {
  beforeEach(() => {
    groupRows.value = [];
    buyerRow.value = {};
    recentRows.value = [];
    queries.value = [];
    privilegedEmails.value = [];
  });

  it("reports no purchases, no packages and an empty list before anyone has bought", async () => {
    const stats = await getAdminPurchaseStats(NOW);

    expect(stats.total).toEqual(zeroTotals);
    expect(stats.periods).toEqual({ day: zeroTotals, week: zeroTotals, month: zeroTotals });
    expect(stats.packages).toEqual([]);
    expect(stats.recent).toEqual([]);
    expect(stats.excluded).toEqual({ purchases: 0, credits: 0 });
  });

  it("counts purchases, credits and buyers per period, with kronor only where the package is certain", async () => {
    groupRows.value = [
      { description: "Köp: popular", credits: 99, privileged: false, total: 3, day: 1, week: 2, month: 3 },
      { description: "Köp: 25_credits", credits: 99, privileged: false, total: 1, day: 0, week: 0, month: 1 },
      // Äldre köp: id:t finns kvar men gav 10 credits, så priset är okänt.
      { description: "Köp: 10_credits", credits: "10", privileged: false, total: 2, day: 0, week: 0, month: 0 },
    ];
    buyerRow.value = { total: 4, day: 1, week: 2, month: 3 };

    const stats = await getAdminPurchaseStats(NOW);

    expect(stats.total).toEqual({
      purchases: 6, credits: 3 * 99 + 99 + 2 * 10, buyers: 4, approxSek: 4 * 99, unknownSekPurchases: 2,
    });
    expect(stats.periods.day).toEqual({
      purchases: 1, credits: 99, buyers: 1, approxSek: 99, unknownSekPurchases: 0,
    });
    expect(stats.periods.month).toEqual({
      purchases: 4, credits: 4 * 99, buyers: 3, approxSek: 4 * 99, unknownSekPurchases: 0,
    });
    expect(stats.packages).toEqual([
      { packageId: "popular", packageName: "Mellanpaket", creditsPerPurchase: 99, purchases: 3, credits: 297, approxSek: 297 },
      { packageId: "10_credits", packageName: null, creditsPerPurchase: 10, purchases: 2, credits: 20, approxSek: null },
      { packageId: "25_credits", packageName: "Mellanpaket", creditsPerPurchase: 99, purchases: 1, credits: 99, approxSek: 99 },
    ]);
  });

  it("sums old and new package sizes at the price each purchase paid", async () => {
    groupRows.value = [
      { description: "Köp: popular", credits: 400, privileged: false, total: 2, day: 1, week: 2, month: 2 },
      { description: "Köp: popular", credits: 99, privileged: false, total: 3, day: 0, week: 0, month: 1 },
    ];
    buyerRow.value = { total: 4, day: 1, week: 2, month: 3 };

    const stats = await getAdminPurchaseStats(NOW);

    expect(stats.total).toEqual({
      purchases: 5, credits: 2 * 400 + 3 * 99, buyers: 4, approxSek: 2 * 360 + 3 * 99, unknownSekPurchases: 0,
    });
    expect(stats.packages).toEqual([
      { packageId: "popular", packageName: "Mellanpaket", creditsPerPurchase: 99, purchases: 3, credits: 297, approxSek: 297 },
      { packageId: "popular", packageName: "Mellanpaket", creditsPerPurchase: 400, purchases: 2, credits: 800, approxSek: 720 },
    ]);
  });

  it("leaves admin and test purchases out of the sums but keeps them visible and marked in the list", async () => {
    privilegedEmails.value = ["admin@example.test"];
    groupRows.value = [
      { description: "Köp: starter", credits: 49, privileged: true, total: 2, day: 2, week: 2, month: 2 },
      { description: "Köp: pro", credits: 179, privileged: false, total: 1, day: 1, week: 1, month: 1 },
    ];
    buyerRow.value = { total: 1, day: 1, week: 1, month: 1 };
    recentRows.value = [
      {
        id: "tx_2", createdAt: new Date("2026-12-07T11:00:00Z"), credits: 49, description: "Köp: starter",
        userId: "usr_admin", name: null, email: "admin@example.test", privileged: true,
      },
      {
        id: "tx_1", createdAt: new Date("2026-12-07T10:00:00Z"), credits: 179, description: "Köp: pro",
        userId: "usr_1", name: "Kund AB", email: "kund@example.test", privileged: false,
      },
    ];

    const stats = await getAdminPurchaseStats(NOW);

    expect(stats.excluded).toEqual({ purchases: 2, credits: 98 });
    expect(stats.total).toEqual({
      purchases: 1, credits: 179, buyers: 1, approxSek: 179, unknownSekPurchases: 0,
    });
    expect(stats.packages.map((row) => row.packageId)).toEqual(["pro"]);
    expect(stats.recent).toEqual([
      {
        id: "tx_2", createdAt: "2026-12-07T11:00:00.000Z", userId: "usr_admin", name: null,
        email: "admin@example.test", packageId: "starter", packageName: "Startpaket",
        credits: 49, approxSek: 49, testAccount: true,
      },
      {
        id: "tx_1", createdAt: "2026-12-07T10:00:00.000Z", userId: "usr_1", name: "Kund AB",
        email: "kund@example.test", packageId: "pro", packageName: "Storpaket",
        credits: 179, approxSek: 179, testAccount: false,
      },
    ]);

    const [groups, buyers, recent] = compiled();
    for (const query of [groups!, buyers!, recent!]) {
      expect(query.sql).toContain("t.type = 'purchase'");
      expect(query.sql).toContain("lower(btrim(u.email)) in ($");
      expect(query.params).toContain("admin@example.test");
    }
    expect(buyers!.sql).toContain("AND NOT (lower(btrim(u.email)) in (");
    expect(recent!.sql).toMatch(/LIMIT \$\d+$/m);
    expect(recent!.params.at(-1)).toBe(20);
  });

  it("only reads: every query is a SELECT", async () => {
    await getAdminPurchaseStats(NOW);

    expect(queries.value).toHaveLength(3);
    for (const query of compiled()) {
      expect(query.sql.trim().toUpperCase().startsWith("SELECT")).toBe(true);
      expect(query.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    }
  });
});

describe("H26: resolvePurchasePackage", () => {
  it("derives kronor only when the id, also an older one, and the credits match a package today", () => {
    expect(resolvePurchasePackage("starter", 180)).toEqual({ name: "Startpaket", approxSek: 180 });
    expect(resolvePurchasePackage("popular", 400)).toEqual({ name: "Mellanpaket", approxSek: 360 });
    expect(resolvePurchasePackage("pro", 850)).toEqual({ name: "Storpaket", approxSek: 720 });
    expect(resolvePurchasePackage("50_credits", 50)).toBeNull();
    expect(resolvePurchasePackage("okänt", 180)).toBeNull();
    expect(resolvePurchasePackage(null, 180)).toBeNull();
  });

  // Köp före prisändringen 2026-12-07 kostade lika många kronor som de gav
  // credits. De behåller sitt namn och sitt belopp, även bakom ett äldre id.
  it("keeps the amount and name of purchases made at the earlier sizes", () => {
    expect(resolvePurchasePackage("starter", 49)).toEqual({ name: "Startpaket", approxSek: 49 });
    expect(resolvePurchasePackage("popular", 99)).toEqual({ name: "Mellanpaket", approxSek: 99 });
    expect(resolvePurchasePackage("pro", 179)).toEqual({ name: "Storpaket", approxSek: 179 });
    expect(resolvePurchasePackage("10_credits", 49)).toEqual({ name: "Startpaket", approxSek: 49 });
    expect(resolvePurchasePackage("25_credits", 99)).toEqual({ name: "Mellanpaket", approxSek: 99 });
    expect(resolvePurchasePackage("50_credits", 179)).toEqual({ name: "Storpaket", approxSek: 179 });
    // Ett äldre id med de allra första storlekarna har fortfarande inget pris.
    expect(resolvePurchasePackage("10_credits", 10)).toBeNull();
    // Ett pakets tidigare storlek ger inte ett annat pakets pris.
    expect(resolvePurchasePackage("pro", 99)).toBeNull();
  });
});
