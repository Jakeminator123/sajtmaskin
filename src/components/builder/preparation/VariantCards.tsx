"use client";

/**
 * The site type's expressions (variants) before the first build (L5b PR M).
 * One pick or none; the pick goes into the Byggval store through
 * `editInitBuildChoices`, so a new variant drops the old variant's card.
 */
import { Check } from "lucide-react";
import type { CustomerInitCatalogVariant } from "@/lib/builder/preparation/customer-init-catalog";
import { cn } from "@/lib/utils";

const COLOR_MODE_LABEL: Record<CustomerInitCatalogVariant["colorMode"], string> = {
  light: "Ljust",
  dark: "Mörkt",
  either: "Ljust eller mörkt",
};

export interface VariantCardsProps {
  variants: readonly CustomerInitCatalogVariant[];
  selectedId: string | undefined;
  /** `undefined`: the customer took the pick back (AI chooses). */
  onSelect: (variantId: string | undefined) => void;
  disabled?: boolean;
}

export function VariantCards({ variants, selectedId, onSelect, disabled = false }: VariantCardsProps) {
  if (variants.length === 0) return null;
  return (
    <ul role="list" aria-label="Uttryck" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {variants.map((variant) => {
        const selected = variant.id === selectedId;
        return (
          <li key={variant.id}>
            <button
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              onClick={() => onSelect(selected ? undefined : variant.id)}
              className={cn(
                "border-border/70 bg-background/40 hover:bg-secondary/60 flex h-full w-full items-start gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors",
                "focus-visible:ring-ring focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60",
                selected && "border-primary bg-primary/10",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-sm font-medium">{variant.label}</span>
                <span className="text-muted-foreground mt-0.5 block text-xs leading-snug">{variant.motif}</span>
                <span className="text-muted-foreground mt-1 block text-[11px]">{COLOR_MODE_LABEL[variant.colorMode]}</span>
              </span>
              {selected ? <Check className="text-primary mt-0.5 size-4 shrink-0" aria-hidden="true" /> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
