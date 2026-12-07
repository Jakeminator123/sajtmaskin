"use client";

import { ArrowRight, Coins, Globe, Sparkles, Wand2, Zap } from "lucide-react";
import {
  GENERATION_OVERDRAFT_CREDITS,
  TYPICAL_GENERATION_CREDITS,
  getCreditStartRequirement,
  type CreditActionPrices,
  type CreditCostBreakdown,
  type ModelTier,
} from "@/lib/credits/pricing";
import { usePublicPricing } from "@/lib/credits/use-public-pricing";
import { MODEL_LABELS } from "@/lib/models/catalog";

/** Nivåerna kunden kan välja i buildern. */
const PUBLIC_TIERS = ["pro", "max", "premium", "ultra"] as const satisfies readonly ModelTier[];

export type GenerationPriceRow = {
  label: string;
  kind: "create" | "refine";
  /** Minsta saldo för att få börja (startkravet). */
  start: number;
  typical: { low: number; high: number };
};

/**
 * Generering och förfining debiteras efter uppmätt förbrukning vid
 * avräkningen (H03). Sidan visar därför startkravet och en typisk kostnad,
 * inte ett fast slutpris.
 */
export function generationPriceRows(credits: CreditActionPrices): GenerationPriceRow[] {
  const rows: GenerationPriceRow[] = [];
  for (const kind of ["create", "refine"] as const) {
    for (const tier of PUBLIC_TIERS) {
      const action = kind === "create" ? "prompt.create" : "prompt.refine";
      const group = kind === "create" ? "promptCreate" : "promptRefine";
      rows.push({
        label: `${kind === "create" ? "Generering" : "Förfining"} (${MODEL_LABELS[tier]})`,
        kind,
        start: getCreditStartRequirement(action, { modelId: tier }, credits),
        typical: TYPICAL_GENERATION_CREDITS[group][tier],
      });
    }
  }
  return rows;
}

/** Lägsta fasta pris för planläge och motfrågor som inte bygger någon version. */
export function lowestFixedPromptPrice(credits: CreditActionPrices): number {
  return Math.min(
    ...PUBLIC_TIERS.flatMap((tier) => [credits.promptCreate[tier], credits.promptRefine[tier]]),
  );
}

type FixedRow = {
  label: string;
  cost: number;
  icon: typeof Wand2;
  color: string;
};

function fixedRows(breakdown: CreditCostBreakdown): FixedRow[] {
  return [
    { label: "Frågeguiden", cost: breakdown.wizard, icon: Sparkles, color: "text-brand-blue" },
    { label: "Analys (bas)", cost: breakdown.auditBasic, icon: Globe, color: "text-brand-warm" },
    { label: "Analys (utökad)", cost: breakdown.auditAdvanced, icon: Globe, color: "text-brand-warm" },
    { label: "Publicering", cost: breakdown.deploy, icon: ArrowRight, color: "text-muted-foreground" },
  ];
}

export function CreditCostTable({ className = "" }: { className?: string }) {
  const { pricing, breakdown } = usePublicPricing();
  const generationRows = generationPriceRows(pricing.credits);
  const lowestFixed = lowestFixedPromptPrice(pricing.credits);

  return (
    <div className={className}>
      <h2 className="text-foreground mb-3 text-center text-xl font-semibold">Vad kostar det?</h2>
      <p className="text-muted-foreground mx-auto mb-8 max-w-2xl text-center text-sm">
        Ett bygge dras efter vad det faktiskt kostade, 1 kr = 1 credit. Startkravet är det saldo
        som krävs för att börja.
      </p>
      <div className="mx-auto grid max-w-2xl gap-3 sm:grid-cols-2">
        {generationRows.map((row) => {
          const Icon = row.kind === "create" ? Wand2 : Zap;
          return (
            <div
              key={row.label}
              className="border-border bg-card/50 flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5"
            >
              <span className="text-muted-foreground flex items-center gap-2 text-sm">
                <Icon
                  className={`h-4 w-4 shrink-0 ${row.kind === "create" ? "text-brand-teal" : "text-brand-amber"}`}
                  aria-hidden="true"
                />
                {row.label}
              </span>
              <span className="text-right text-xs leading-tight">
                <span className="text-foreground block text-sm font-semibold">
                  {`Minst ${row.start} i saldo`}
                </span>
                <span className="text-muted-foreground block">
                  {`typiskt ${row.typical.low}–${row.typical.high} credits`}
                </span>
              </span>
            </div>
          );
        })}
        {fixedRows(breakdown).map((item) => (
          <div
            key={item.label}
            className="border-border bg-card/50 flex items-center justify-between rounded-lg border px-4 py-2.5"
          >
            <span className="text-muted-foreground flex items-center gap-2 text-sm">
              <item.icon className={`h-4 w-4 shrink-0 ${item.color}`} aria-hidden="true" />
              {item.label}
            </span>
            <span className="text-foreground flex items-center gap-1 text-sm font-semibold">
              <Coins className="text-brand-amber h-3.5 w-3.5" aria-hidden="true" />
              {item.cost}
            </span>
          </div>
        ))}
      </div>
      <ul className="text-muted-foreground mx-auto mt-4 max-w-2xl space-y-1 text-center text-sm">
        <li>
          {`Ett bygge som har börjat får gå klart även om det kostar upp till ${GENERATION_OVERDRAFT_CREDITS} credits mer än saldot. Då fyller du på innan nästa bygge. Nedladdning fungerar alltid.`}
        </li>
        <li>
          {`Planläge och motfrågor som inte bygger något kostar nivåns fasta pris, från ${lowestFixed} credits.`}
        </li>
        <li>{`De tre första färdiga versionerna på ${MODEL_LABELS.pro}, ${MODEL_LABELS.max} eller ${MODEL_LABELS.premium} är kostnadsfria för ett nytt konto, till exempel ett bygge och två ändringar.`}</li>
      </ul>
      <p className="text-muted-foreground mt-2 text-center text-xs">
        Engångsköp – credits gäller för alltid, ingen prenumeration.
      </p>
    </div>
  );
}
