"use client";

import { useState } from "react";
import { CheckCircle2, CircleDashed, PlugZap, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import type {
  DomainPurchaseReadiness,
  ReadinessCheck,
  ReadinessStage,
} from "@/lib/domains/purchase-readiness";
import { useAdminResource } from "../../lib/use-admin-resource";
import { DataState, SectionCard, StatusBadge } from "../ui-bits";

const READINESS_URL = "/api/admin/domains/readiness";

const STAGES: ReadonlyArray<{ id: ReadinessStage; title: string; open: string; closed: string }> = [
  { id: "search", title: "1. Söka", open: "Kunden ser om en .se-domän är ledig.", closed: "Sökningen gissar via DNS." },
  { id: "purchase", title: "2. Köpa", open: "Kunden kan betala och registrera.", closed: "Kunden hänvisas till Loopia." },
  {
    id: "connect",
    title: "3. Koppla",
    open: "Kunden kan koppla en domän till sajten. En köpt domän kopplas automatiskt.",
    closed: "Ingen domän kan kopplas i appen, varken köpt eller egen.",
  },
];

// On a phone the header is one column: title, description, then the probe
// button on its own row, so the button neither squeezes the text nor runs past
// the card. Desktop keeps the button beside the title.
const ACTION_BELOW_ON_MOBILE =
  "max-sm:[&_[data-slot=card-header]>*]:[grid-column:1/-1] max-sm:[&_[data-slot=card-action]]:[grid-row:3] max-sm:[&_[data-slot=card-action]]:justify-self-start";

function CheckRow({ check }: { check: ReadinessCheck }) {
  const Icon = check.state === "ok" ? CheckCircle2 : check.state === "missing" ? XCircle : CircleDashed;
  const tone =
    check.state === "ok" ? "text-emerald-400" : check.state === "missing" ? "text-destructive" : "text-muted-foreground";
  return (
    <li className="flex items-start gap-2 text-sm">
      <Icon className={"mt-0.5 h-4 w-4 shrink-0 " + tone} aria-hidden />
      {/* Env names like SAJTMASKIN_CUSTOMER_DOMAIN_WRITES break rather than widen the card. */}
      <span className="min-w-0 break-words">
        <span className="font-medium">{check.label}</span>
        <span className="sr-only">
          {check.state === "ok" ? " (klart)" : check.state === "missing" ? " (saknas)" : " (inte provat)"}
        </span>
        <span className="text-muted-foreground block text-xs">{check.detail}</span>
      </span>
    </li>
  );
}

/**
 * The answer to "why can customers not buy a domain yet?" for this environment.
 * It reads settings and can ask Loopia about one registered name. It never
 * orders anything and never shows a secret.
 */
export function DomainReadinessCard() {
  const [probe, setProbe] = useState(false);
  const readiness = useAdminResource<DomainPurchaseReadiness>(
    probe ? READINESS_URL + "?probe=1" : READINESS_URL,
    { errorMessage: "Kunde inte läsa läget för domänköp." },
  );
  const checks = readiness.data?.checks ?? [];
  const stages = readiness.data?.stages;
  const methods = readiness.data?.loopiaMethods;

  return (
    <SectionCard
      title="Domänköp: vad saknas?"
      description="Läget i den här miljön för .se-domäner via Loopia. Sidan läser bara inställningar och köper aldrig något."
      icon={PlugZap}
      className={ACTION_BELOW_ON_MOBILE}
      action={
        <Button
          variant="outline"
          size="sm"
          className="max-sm:h-11"
          disabled={readiness.loading}
          onClick={() => (probe ? void readiness.reload() : setProbe(true))}
        >
          {readiness.loading ? "Provar…" : "Prova inloggningen hos Loopia"}
        </Button>
      }
    >
      <DataState
        loading={readiness.loading && !readiness.data}
        error={readiness.error}
        onRetry={() => void readiness.reload()}
      >
        {stages && (
          <div className="space-y-4">
            <div className="grid gap-3 md:grid-cols-3">
              {STAGES.map((stage) => {
                const open = stages[stage.id];
                return (
                  <div key={stage.id} className="border-border min-w-0 space-y-3 rounded-md border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold">{stage.title}</p>
                      <StatusBadge tone={open ? "ok" : "warn"}>{open ? "Öppet" : "Stängt"}</StatusBadge>
                    </div>
                    <p className="text-muted-foreground text-xs">{open ? stage.open : stage.closed}</p>
                    <ul className="space-y-2">
                      {checks
                        .filter((check) => check.stage === stage.id)
                        .map((check) => (
                          <CheckRow key={check.id} check={check} />
                        ))}
                    </ul>
                    {methods && (
                      <p className="text-muted-foreground text-xs break-words">
                        Kryssa i hos Loopia:{" "}
                        <span className="font-mono">{methods[stage.id].join(", ")}</span>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <p className="text-muted-foreground text-xs">
              Kryssrutorna för API-metoder ligger i Loopias kundzon under API-användaren och går inte att läsa
              härifrån. Hela rutinen står i driftguiden docs/runbooks/domanpilot.md.
            </p>
          </div>
        )}
      </DataState>
    </SectionCard>
  );
}
