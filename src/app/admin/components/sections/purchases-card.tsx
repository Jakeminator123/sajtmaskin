"use client";

import { CreditCard } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { GrowthPeriod } from "@/lib/db/services/admin-growth-stats";
import type { AdminPurchaseStats, PurchaseTotals } from "@/lib/db/services/admin-purchases";
import { DataState, SectionCard, StatusBadge, formatCount } from "../ui-bits";

const COLUMNS: { key: "total" | GrowthPeriod; label: string }[] = [
  { key: "total", label: "Alla tider" },
  { key: "day", label: "Senaste dygnet" },
  { key: "week", label: "7 dagar" },
  { key: "month", label: "30 dagar" },
];

/** Ungefärligt belopp: «ca 99 kr», eller «okänt» när priset inte kan härledas. */
export function formatApproxSek(sek: number | null): string {
  return sek === null ? "okänt" : `ca ${formatCount(sek)} kr`;
}

function approxSekCell(totals: PurchaseTotals): string {
  if (totals.purchases === 0) return "0 kr";
  if (totals.unknownSekPurchases === totals.purchases) return "okänt";
  const sek = formatApproxSek(totals.approxSek);
  return totals.unknownSekPurchases > 0 ? `${sek} + ${totals.unknownSekPurchases} okända` : sek;
}

const SUMMARY_ROWS: { label: string; render: (totals: PurchaseTotals) => string; strong?: boolean }[] = [
  { label: "Köp", render: (totals) => formatCount(totals.purchases), strong: true },
  { label: "Sålda credits", render: (totals) => formatCount(totals.credits) },
  { label: "Köpande konton", render: (totals) => formatCount(totals.buyers) },
  { label: "Kronor, ungefär", render: approxSekCell },
];

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("sv-SE");
}

function totalsFor(stats: AdminPurchaseStats, key: "total" | GrowthPeriod): PurchaseTotals {
  return key === "total" ? stats.total : stats.periods[key];
}

/**
 * Creditköp på `/admin` (H26) från `/api/admin/purchases`. Credits är
 * sanningen; kronor sparas inte per köp och visas bara som ungefärliga.
 */
export function PurchasesCard({
  stats,
  loading,
  error,
  onRetry,
}: {
  stats: AdminPurchaseStats | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <SectionCard
      title="Creditköp"
      description="Varje köp som Stripe-webhooken har bokfört. Perioderna räknar köp gjorda i perioden."
      icon={CreditCard}
    >
      <DataState
        loading={loading && !stats}
        error={error}
        isEmpty={stats?.recent.length === 0}
        onRetry={onRetry}
        emptyTitle="Inga creditköp registrerade ännu"
        emptyDescription="Webhooken har inte bokfört något köp i den här miljön."
        skeletonRows={4}
      >
        {stats && (
          <div className="space-y-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Köp</TableHead>
                  {COLUMNS.map((column) => (
                    <TableHead key={column.key} className="text-right">
                      {column.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {SUMMARY_ROWS.map((row) => (
                  <TableRow key={row.label} className={row.strong ? "font-medium" : undefined}>
                    <TableCell>{row.label}</TableCell>
                    {COLUMNS.map((column) => (
                      <TableCell key={column.key} className="text-right tabular-nums">
                        {row.render(totalsFor(stats, column.key))}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            {stats.packages.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Paket, alla tider</TableHead>
                    <TableHead className="text-right">Köp</TableHead>
                    <TableHead className="text-right">Credits</TableHead>
                    <TableHead className="text-right">Kronor, ungefär</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {stats.packages.map((row) => (
                    <TableRow key={`${row.packageId ?? "okänt"}-${row.creditsPerPurchase}`}>
                      <TableCell>
                        {row.packageName ?? row.packageId ?? "Okänt paket"}
                        <span className="text-muted-foreground block text-xs">
                          {row.packageId ?? "inget paket-id"} · {formatCount(row.creditsPerPurchase)}{" "}
                          credits per köp
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(row.purchases)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCount(row.credits)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatApproxSek(row.approxSek)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}

            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Senaste köpen</TableHead>
                  <TableHead>Konto</TableHead>
                  <TableHead>Paket</TableHead>
                  <TableHead className="text-right">Credits</TableHead>
                  <TableHead className="text-right">Kronor, ungefär</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {stats.recent.map((purchase) => (
                  <TableRow key={purchase.id} data-purchase={purchase.id}>
                    <TableCell className="text-xs whitespace-nowrap">{formatWhen(purchase.createdAt)}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{purchase.name || purchase.email}</span>
                        {purchase.testAccount && <StatusBadge tone="off">Admin/test</StatusBadge>}
                      </div>
                      <span className="text-muted-foreground block text-xs">{purchase.email}</span>
                    </TableCell>
                    <TableCell>{purchase.packageName ?? purchase.packageId ?? "Okänt paket"}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatCount(purchase.credits)}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatApproxSek(purchase.approxSek)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>

            <p className="text-muted-foreground text-xs">
              Summorna utesluter admin- och testkonton ({formatCount(stats.excluded.purchases)} köp,{" "}
              {formatCount(stats.excluded.credits)} credits); deras köp syns i listan märkta Admin/test.
              Kronor sparas inte per köp. «ca» är paketets pris i dag inklusive moms och visas bara när
              köpets credits stämmer med paketet; rabatter, äldre priser och återbetalningar syns inte
              här. Stripe är facit för pengarna.
            </p>
          </div>
        )}
      </DataState>
    </SectionCard>
  );
}
