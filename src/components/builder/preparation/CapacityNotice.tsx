"use client";

/**
 * Kapacitetsbeskedet före bekräftelsen (L5b PR M, kontrakt §3.2 «Bekräfta»).
 * Servern säger vad som inte ryms i ett bygge (`deferred`, `reduced`,
 * `rejected`) med en färdig kundtext. Uppskjutet och nedskuret går att
 * godkänna med ett kryss; det kunden godkänner är exakt den här rapporten
 * (`digest`). Ett avslag godkänns inte: kunden väljer bort först.
 */
import { useId } from "react";
import { AlertTriangle } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import type { CapacityReport } from "@/lib/builder/preparation/types";

export interface CapacityNoticeProps {
  capacity: CapacityReport;
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
  disabled?: boolean;
}

/** Only `rejected` blocks a confirmation; the rest can be acknowledged. */
export function capacityNeedsChanges(capacity: CapacityReport): boolean {
  return capacity.items.some((item) => item.outcome === "rejected");
}

export function CapacityNotice({ capacity, acknowledged, onAcknowledgedChange, disabled = false }: CapacityNoticeProps) {
  const checkboxId = useId();
  const items = capacity.items.filter((item) => item.outcome !== "fits");
  if (items.length === 0) return null;
  const blocked = capacityNeedsChanges(capacity);
  return (
    <div role="status" className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-sm">
      <p className="flex items-center gap-1.5 font-medium text-amber-100">
        <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
        Allt ryms inte i det första bygget
      </p>
      <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-amber-100/90">
        {items.map((item) => (
          <li key={item.key} data-capacity-outcome={item.outcome}>
            {item.customerText}
          </li>
        ))}
      </ul>
      {blocked ? (
        <p className="text-xs text-amber-100/90">Välj bort det som inte ryms och bekräfta igen.</p>
      ) : (
        <div className="flex items-center gap-2">
          <Checkbox
            id={checkboxId}
            checked={acknowledged}
            disabled={disabled}
            onCheckedChange={(checked) => onAcknowledgedChange(checked === true)}
          />
          <label htmlFor={checkboxId} className="text-xs text-amber-100">
            Jag har sett detta. Bygg det som ryms nu.
          </label>
        </div>
      )}
    </div>
  );
}
