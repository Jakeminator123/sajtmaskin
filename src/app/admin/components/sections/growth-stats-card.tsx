"use client";

import { Users } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  AccountCounts,
  AccountOrigin,
  AdminGrowthStats,
  DownloadCounts,
  GrowthPeriod,
} from "@/lib/db/services/admin-growth-stats";
import { DataState, SectionCard, formatCount } from "../ui-bits";

const PERIODS: { key: GrowthPeriod; label: string }[] = [
  { key: "day", label: "Senaste dygnet" },
  { key: "week", label: "7 dagar" },
  { key: "month", label: "30 dagar" },
];

const ORIGINS: { key: AccountOrigin; label: string }[] = [
  { key: "voluntary", label: "Frivilligt registrerade" },
  { key: "campaignUnclaimed", label: "Kostnadsfri, osparade kampanjkonton" },
  { key: "campaignClaimed", label: "Kostnadsfri, sparade kampanjkonton" },
];

const DOWNLOAD_ROWS: { key: keyof DownloadCounts; label: string; strong?: boolean }[] = [
  { key: "zip", label: "ZIP" },
  { key: "github", label: "GitHub-export" },
  { key: "quickDemo", label: "Snabbdemo (Kostnadsfri)" },
  { key: "total", label: "Alla nedladdningar", strong: true },
  { key: "accounts", label: "Unika konton som laddat ner", strong: true },
];

function formatDay(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("sv-SE");
}

function AccountRow({
  label,
  pick,
  stats,
  strong,
}: {
  label: string;
  pick: (counts: AccountCounts) => number;
  stats: AdminGrowthStats;
  strong?: boolean;
}) {
  return (
    <TableRow className={strong ? "font-medium" : undefined}>
      <TableCell>{label}</TableCell>
      <TableCell className="text-right tabular-nums">{formatCount(pick(stats.accounts.total))}</TableCell>
      {PERIODS.map((period) => (
        <TableCell key={period.key} className="text-right tabular-nums">
          {formatCount(pick(stats.accounts.periods[period.key]))}
        </TableCell>
      ))}
    </TableRow>
  );
}

/**
 * Konton och nedladdningar på `/admin` (H17, ägarbeslut S1 2026-12-06).
 * Bara antal från `/api/admin/growth-stats`; inga e-postadresser eller listor.
 */
export function GrowthStatsCard({
  stats,
  loading,
  error,
  onRetry,
}: {
  stats: AdminGrowthStats | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  return (
    <SectionCard
      title="Konton och nedladdningar"
      description="Underlag för om gratisytorna leder till betalande kunder. Bara antal, inga uppgifter per konto."
      icon={Users}
    >
      <DataState
        loading={loading && !stats}
        error={error}
        isEmpty={!stats}
        onRetry={onRetry}
        emptyTitle="Inga tal ännu"
        skeletonRows={4}
      >
        {stats && (
          <div className="space-y-6">
            <div className="space-y-2">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Konton</TableHead>
                    <TableHead className="text-right">Alla</TableHead>
                    {PERIODS.map((period) => (
                      <TableHead key={period.key} className="text-right">
                        Nya, {period.label.toLowerCase()}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ORIGINS.map((origin) => (
                    <AccountRow
                      key={origin.key}
                      label={origin.label}
                      pick={(counts) => counts[origin.key]}
                      stats={stats}
                    />
                  ))}
                  <AccountRow label="Alla konton" pick={(counts) => counts.all} stats={stats} strong />
                </TableBody>
              </Table>
              <p className="text-muted-foreground text-xs">
                Ett sparat kampanjkonto står kvar här; kundens eget konto, dit projekten flyttats,
                räknas som frivilligt registrerat. Det gör även testkonton som skapats i admin.
              </p>
            </div>

            <div className="space-y-2">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nedladdningar</TableHead>
                    {PERIODS.map((period) => (
                      <TableHead key={period.key} className="text-right">
                        {period.label}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {DOWNLOAD_ROWS.map((row) => (
                    <TableRow key={row.key} className={row.strong ? "font-medium" : undefined}>
                      <TableCell>{row.label}</TableCell>
                      {PERIODS.map((period) => (
                        <TableCell key={period.key} className="text-right tabular-nums">
                          {formatCount(stats.downloads.periods[period.key][row.key])}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <p className="text-muted-foreground text-xs">
                {stats.downloads.trackedSince
                  ? `ZIP och GitHub-export mäts sedan ${formatDay(stats.downloads.trackedSince)}; perioder före det visar för lågt.`
                  : "ZIP och GitHub-export mäts från och med nu; ingen nedladdning är registrerad ännu."}{" "}
                Gäster utan konto räknas bland nedladdningarna men inte bland unika konton.
              </p>
            </div>
          </div>
        )}
      </DataState>
    </SectionCard>
  );
}
