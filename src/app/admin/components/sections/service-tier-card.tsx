"use client";

import { Gauge } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type {
  ServiceTierOverview,
  ServiceTierOverviewRow,
} from "@/lib/ai-models/service-tier-overview";
import { useAdminResource } from "../../lib/use-admin-resource";
import { DataState, SectionCard, StatusBadge } from "../ui-bits";

const TIER_LABELS: Record<ServiceTierOverviewRow["tier"], string> = {
  default: "Standard",
  priority: "Fast",
  flex: "Flex",
  auto: "OpenAI-projektets val",
};

const SOURCE_LABELS: Record<ServiceTierOverviewRow["source"], string> = {
  env: "OPENAI_SERVICE_TIER",
  manifest: "manifestet",
  standard: "standard",
};

export function formatPriceFactor(row: Pick<ServiceTierOverviewRow, "tier" | "priceFactor">): string {
  if (row.tier === "auto") return "okänt";
  if (row.priceFactor === null) return "pris saknas";
  return `${String(row.priceFactor).replace(".", ",")}×`;
}

/**
 * Read-only: which OpenAI tier each AI workload runs on and what it costs
 * against standard. Edited in the backoffice (`config/ai_models`) or overridden
 * for every call with `OPENAI_SERVICE_TIER`.
 */
export function ServiceTierCard() {
  const tiers = useAdminResource<ServiceTierOverview, { overview: ServiceTierOverview }>(
    "/api/admin/ai-service-tiers",
    {
      select: (json) => json.overview,
      errorMessage: "Kunde inte hämta OpenAI-nivåerna",
    },
  );
  const overview = tiers.data;
  const fastCount = overview?.rows.filter((row) => row.tier !== "default").length ?? 0;

  return (
    <SectionCard
      title="OpenAI-nivå per AI-arbete"
      description={
        overview?.envTier
          ? `OPENAI_SERVICE_TIER=${overview.envTier} styr alla anrop. Ta bort variabeln för att låta varje rad följa manifestet.`
          : "Standard om inget annat är valt. Fast ger snabbare svar till ungefär dubbelt pris. Ändras i backoffice under AI-modeller → Nivå."
      }
      icon={Gauge}
      tone={tiers.error ? "error" : fastCount > 0 ? "warn" : "ok"}
    >
      <DataState
        loading={tiers.loading && !overview}
        error={tiers.error}
        isEmpty={!overview || overview.rows.length === 0}
        onRetry={() => void tiers.reload()}
        emptyTitle="Inga AI-arbeten i manifestet"
      >
        {overview && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>AI-arbete</TableHead>
                <TableHead>Modell</TableHead>
                <TableHead>Nivå</TableHead>
                <TableHead>Pris mot standard</TableHead>
                <TableHead>Styrs av</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <div className="font-medium">{row.title}</div>
                    <div className="text-muted-foreground font-mono text-xs">{row.id}</div>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{row.model ?? "byggprofil"}</TableCell>
                  <TableCell>
                    <StatusBadge tone={row.tier === "default" ? "ok" : "warn"}>
                      {TIER_LABELS[row.tier]}
                    </StatusBadge>
                  </TableCell>
                  <TableCell>{formatPriceFactor(row)}</TableCell>
                  <TableCell className="text-muted-foreground text-xs">
                    {SOURCE_LABELS[row.source]}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DataState>
    </SectionCard>
  );
}
