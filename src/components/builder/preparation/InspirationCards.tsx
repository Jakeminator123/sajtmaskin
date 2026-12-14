"use client";

/**
 * The chosen variant's inspiration cards (L5b PR M). Only that variant's
 * cards are offered, so a pick is always one the server would accept; the
 * pick goes into the store with `editInitBuildChoices`, and a new variant
 * drops it there. The still comes from the manifest (`still`), never from
 * `/api/template-image/[id]` (contract §7).
 */
import { Check } from "lucide-react";
import type { CustomerInitCatalogCard } from "@/lib/builder/preparation/customer-init-catalog";
import { cn } from "@/lib/utils";

export interface InspirationCardsProps {
  cards: readonly CustomerInitCatalogCard[];
  selectedId: string | undefined;
  /** `undefined`: no card, the server picks inspiration as before. */
  onSelect: (templateId: string | undefined) => void;
  disabled?: boolean;
}

export function InspirationCards({ cards, selectedId, onSelect, disabled = false }: InspirationCardsProps) {
  if (cards.length === 0) {
    return <p className="text-muted-foreground text-xs">Uttrycket har inga inspirationskort.</p>;
  }
  return (
    <ul role="list" aria-label="Inspirationskort" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {cards.map((card) => {
        const selected = card.templateId === selectedId;
        return (
          <li key={card.templateId}>
            <button
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onSelect(selected ? undefined : card.templateId)}
              className={cn(
                "border-border/70 bg-background/40 hover:bg-secondary/60 relative block w-full overflow-hidden rounded-lg border text-left transition-colors",
                "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60",
                selected && "border-primary ring-primary/40 ring-1",
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- manifest stills from the Blob store, no optimizer route for them */}
              <img src={card.still} alt="" loading="lazy" className="bg-muted aspect-[4/3] w-full object-cover" />
              <span className="text-foreground block truncate px-2 py-1.5 text-xs font-medium">{card.title}</span>
              {selected ? (
                <span className="bg-primary text-primary-foreground absolute top-1.5 right-1.5 rounded-full p-0.5">
                  <Check className="size-3.5" aria-hidden="true" />
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
