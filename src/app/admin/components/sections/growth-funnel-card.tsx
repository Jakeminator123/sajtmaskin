"use client";

import { Fragment } from "react";
import { Funnel } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  AdminGrowthStats,
  FunnelBySegment,
  FunnelCounts,
  FunnelSegment,
  GrowthPeriod,
} from "@/lib/db/services/admin-growth-stats";
import { DataState, SectionCard, formatCount } from "../ui-bits";

const COHORTS: { key: "total" | GrowthPeriod; label: string }[] = [
  { key: "total", label: "Alla konton" },
  { key: "day", label: "Skapade senaste dygnet" },
  { key: "week", label: "Skapade senaste 7 dagarna" },
  { key: "month", label: "Skapade senaste 30 dagarna" },
];

const SEGMENTS: { key: FunnelSegment; label: string }[] = [
  { key: "voluntary", label: "Frivilligt registrerade" },
  { key: "campaign", label: "Kostnadsfri, kampanjkonton (sparade och osparade)" },
];

const STEPS: { key: keyof FunnelCounts; label: string }[] = [
  { key: "accounts", label: "Konton" },
  { key: "built", label: "Byggt minst en gång" },
  { key: "builtTwice", label: "Minst två versioner (ändring eller nytt bygge)" },
  // H25: en gratisversion kan vara en ändring, inte bara ett bygge.
  { key: "usedFreeBuild", label: "Fått minst en version gratis" },
  { key: "purchased", label: "Köpt credits minst en gång" },
];

/** Antal med andel av kohorten, t.ex. «2 (67 %)». */
export function formatFunnelStep(count: number, cohort: number): string {
  if (cohort <= 0) return formatCount(count);
  return `${formatCount(count)} (${Math.round((count / cohort) * 100)} %)`;
}

function cohortCounts(stats: AdminGrowthStats, key: "total" | GrowthPeriod): FunnelBySegment {
  return key === "total" ? stats.funnel.total : stats.funnel.periods[key];
}

/**
 * Tratten från konto till köp på `/admin` (H26). Samma tal som kortet
 * «Konton och nedladdningar» hämtar; bara antal, inga uppgifter per konto.
 */
export function GrowthFunnelCard({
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
      title="Från konto till köp"
      description="Kohort: varje kolumn räknar konton skapade i perioden och hur många av dem som sedan dess har byggt, ändrat och köpt. Procent av kontona i samma kolumn och grupp."
      icon={Funnel}
    >
      <DataState
        loading={loading && !stats}
        error={error}
        isEmpty={!stats}
        onRetry={onRetry}
        emptyTitle="Inga tal ännu"
        skeletonRows={5}
      >
        {stats && (
          <div className="space-y-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Steg</TableHead>
                  {COHORTS.map((cohort) => (
                    <TableHead key={cohort.key} className="text-right">
                      {cohort.label}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {SEGMENTS.map((segment) => (
                  <Fragment key={segment.key}>
                    <TableRow className="bg-muted/30 hover:bg-muted/30">
                      <TableCell colSpan={COHORTS.length + 1} className="font-medium">
                        {segment.label}
                      </TableCell>
                    </TableRow>
                    {STEPS.map((step) => (
                      <TableRow
                        key={`${segment.key}-${step.key}`}
                        data-segment={segment.key}
                        className={step.key === "accounts" ? "font-medium" : undefined}
                      >
                        <TableCell>{step.label}</TableCell>
                        {COHORTS.map((cohort) => {
                          const counts = cohortCounts(stats, cohort.key)[segment.key];
                          return (
                            <TableCell key={cohort.key} className="text-right tabular-nums">
                              {step.key === "accounts"
                                ? formatCount(counts.accounts)
                                : formatFunnelStep(counts[step.key], counts.accounts)}
                            </TableCell>
                          );
                        })}
                      </TableRow>
                    ))}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
            <p className="text-muted-foreground text-xs">
              Admin- och testkonton räknas inte ({formatCount(stats.funnel.excludedAccounts)} st).
              Konton som skapats i admin räknas som frivilligt registrerade. Ett bygge är en färdig
              version; gratis betyder en av kontots gratisversioner eller kampanjens. Byggen står
              kvar på kontot som byggde, även när ett kampanjkonto sparas. Kampanjkonton kan inte
              köpa credits.
            </p>
          </div>
        )}
      </DataState>
    </SectionCard>
  );
}
