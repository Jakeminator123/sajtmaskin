import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminPurchaseStats } from "@/lib/db/services/admin-purchases";
import { PurchasesCard, formatApproxSek } from "./purchases-card";

afterEach(cleanup);

const none = { purchases: 0, credits: 0, buyers: 0, approxSek: 0, unknownSekPurchases: 0 };

function stats(overrides: Partial<AdminPurchaseStats> = {}): AdminPurchaseStats {
  return {
    generatedAt: "2026-12-07T12:00:00.000Z",
    total: { purchases: 3, credits: 208, buyers: 2, approxSek: 198, unknownSekPurchases: 1 },
    periods: {
      day: none,
      week: { purchases: 2, credits: 198, buyers: 1, approxSek: 198, unknownSekPurchases: 0 },
      month: { purchases: 2, credits: 198, buyers: 1, approxSek: 198, unknownSekPurchases: 0 },
    },
    packages: [
      { packageId: "popular", packageName: "Mellanpaket", creditsPerPurchase: 99, purchases: 2, credits: 198, approxSek: 198 },
      { packageId: "10_credits", packageName: null, creditsPerPurchase: 10, purchases: 1, credits: 10, approxSek: null },
    ],
    recent: [
      {
        id: "tx_2", createdAt: "2026-12-07T11:00:00.000Z", userId: "usr_admin", name: null,
        email: "admin@example.test", packageId: "starter", packageName: "Startpaket",
        credits: 49, approxSek: 49, testAccount: true,
      },
      {
        id: "tx_1", createdAt: "2026-12-07T10:00:00.000Z", userId: "usr_1", name: "Kund AB",
        email: "kund@example.test", packageId: "popular", packageName: "Mellanpaket",
        credits: 99, approxSek: 99, testAccount: false,
      },
    ],
    excluded: { purchases: 1, credits: 49 },
    ...overrides,
  };
}

function cells(row: HTMLElement): string[] {
  return within(row).getAllByRole("cell").map((cell) => cell.textContent ?? "");
}

describe("H26: PurchasesCard", () => {
  it("shows purchases, credits, buyers and approximate kronor per period", () => {
    render(<PurchasesCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    expect(cells(screen.getByText("Köp", { selector: "td" }).closest("tr")!)).toEqual([
      "Köp", "3", "0", "2", "2",
    ]);
    expect(cells(screen.getByText("Köpande konton").closest("tr")!)).toEqual([
      "Köpande konton", "2", "0", "1", "1",
    ]);
    expect(cells(screen.getByText("Kronor, ungefär", { selector: "td" }).closest("tr")!)).toEqual([
      "Kronor, ungefär", "ca 198 kr + 1 okända", "0 kr", "ca 198 kr", "ca 198 kr",
    ]);
  });

  it("lists the latest purchases with the account as /admin/anvandare shows it and marks admin purchases", () => {
    render(<PurchasesCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    const customer = document.querySelector('[data-purchase="tx_1"]') as HTMLElement;
    expect(within(customer).getByText("Kund AB")).toBeTruthy();
    expect(within(customer).getByText("kund@example.test")).toBeTruthy();
    expect(within(customer).getByText("Mellanpaket")).toBeTruthy();
    expect(within(customer).getByText("ca 99 kr")).toBeTruthy();
    expect(within(customer).queryByText("Admin/test")).toBeNull();

    const admin = document.querySelector('[data-purchase="tx_2"]') as HTMLElement;
    expect(within(admin).getByText("Admin/test")).toBeTruthy();
    expect(screen.getByText(/Summorna utesluter admin- och testkonton \(1 köp, 49 credits\)/)).toBeTruthy();
  });

  it("shows an older package with unknown price by its id instead of guessing kronor", () => {
    render(<PurchasesCard stats={stats()} loading={false} error={null} onRetry={vi.fn()} />);

    const legacy = screen.getByText(/10_credits · 10/).closest("tr")!;
    expect(cells(legacy).slice(1)).toEqual(["1", "10", "okänt"]);
    expect(formatApproxSek(null)).toBe("okänt");
  });

  it("says plainly when no purchase has been booked", () => {
    render(
      <PurchasesCard
        stats={stats({ total: none, periods: { day: none, week: none, month: none }, packages: [], recent: [], excluded: { purchases: 0, credits: 0 } })}
        loading={false}
        error={null}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("Inga creditköp registrerade ännu")).toBeTruthy();
    expect(screen.queryByText("Senaste köpen")).toBeNull();
  });
});
