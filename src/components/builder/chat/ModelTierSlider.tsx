"use client";

import { Slider } from "@/components/ui/slider";
import {
  MODEL_LABELS,
  MODEL_TIER_DESCRIPTIONS,
  MODEL_TIER_LEVELS,
  MODEL_TIER_VARIANT_LABELS,
  isSelectableModelId,
  type CanonicalModelId,
  type ModelTierLevel,
  type SelectableModelId,
} from "@/lib/models/catalog";
import {
  CLAUDE_TIERS_UNAVAILABLE_REASON,
  fallbackForUnavailableTier,
} from "@/lib/models/tier-availability";
import { cn } from "@/lib/utils";
import type { ModelTier } from "@/lib/validations/chat-schemas";
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { useUnavailableModelTiers } from "./ModelTierAvailability";

/** Hidden persisted `codex`/`anthropic` sit on Mellan until the user moves the slider. */
const HIDDEN_TIER_DISPLAY: SelectableModelId = "max";

/** Tier whose step the thumb shows: hidden tiers on Mellan, unavailable ones on their fallback. */
function displayTierFor(value: ModelTier, unavailable: readonly CanonicalModelId[]): SelectableModelId {
  const runnable = unavailable.includes(value) ? fallbackForUnavailableTier(value) : value;
  return isSelectableModelId(runnable) ? runnable : HIDDEN_TIER_DISPLAY;
}

function stepTierFor(level: ModelTierLevel, available: (tier: CanonicalModelId) => boolean) {
  if (available(level.defaultTier)) return level.defaultTier;
  return level.tiers.find(available) ?? level.defaultTier;
}

/**
 * Modellnivå som en rad: etikett, reglage, valt värde. Rälsen har en punkt
 * per nivå (Låg, Mellan, Hög, Extra hög, Super). Extra hög har två val på
 * samma punkt, Opus 5.5 och Astra, som en liten växel bredvid värdet: Opus
 * till vänster (lite lägre) och Astra till höger (lite högre). Saknas
 * Claude-nyckeln i miljön döljs Super och Opus-valet gråas ut med förklaring.
 */
export function ModelTierSlider({
  value,
  onChange,
  disabled,
  className,
}: {
  value: ModelTier;
  onChange: (value: ModelTier) => void;
  disabled?: boolean;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const unavailable = useUnavailableModelTiers();
  const available = (tier: CanonicalModelId) => !unavailable.includes(tier);
  const levels = MODEL_TIER_LEVELS.filter((level) => level.tiers.some(available));
  const displayTier = displayTierFor(value, unavailable);
  const displayIndex = Math.max(
    0,
    levels.findIndex((level) => (level.tiers as readonly string[]).includes(displayTier)),
  );
  const level = levels[displayIndex] ?? levels[0];
  const variantLabel = MODEL_TIER_VARIANT_LABELS[displayTier];
  const label = value === "anthropic" ? MODEL_LABELS.anthropic : level.label;
  const valueText =
    value === "anthropic" || !variantLabel ? label : `${level.label}, ${variantLabel}`;
  const unavailableNote = unavailable.length > 0 ? ` ${CLAUDE_TIERS_UNAVAILABLE_REASON}` : "";
  const description =
    (value === "anthropic" ? MODEL_TIER_DESCRIPTIONS.anthropic : MODEL_TIER_DESCRIPTIONS[displayTier]) +
    unavailableNote;

  useLayoutEffect(() => {
    const thumb = rootRef.current?.querySelector<HTMLElement>('[role="slider"]');
    thumb?.setAttribute("aria-valuetext", valueText);
  }, [valueText]);

  const selectVariant = (tier: SelectableModelId) => {
    if (disabled || !available(tier) || tier === value) return;
    onChange(tier);
  };

  const onVariantKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const choices = level.tiers.filter(available);
    const current = choices.indexOf(displayTier);
    const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
    const next = choices[(current + step + choices.length) % choices.length];
    if (!next) return;
    selectVariant(next);
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-testid="model-tier-variant-${next}"]`)
      ?.focus();
  };

  return (
    <div
      ref={rootRef}
      className={cn(
        // min-w-48: etikett + reglage (min 56 px) + värde (56 px) + luft ryms.
        // Extra hög-växeln behöver cirka 80 px till. Är raden smalare än cirka
        // 270 px bryts växeln till en egen rad i rutan i stället för att sticka
        // ut (composer-raden på mobil, kubens verktygskort).
        "border-border/70 bg-background/80 flex min-h-8 min-w-48 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border px-2.5 py-1",
        className,
      )}
      title={description}
      data-testid="model-tier-slider"
    >
      <span className="text-muted-foreground shrink-0 text-[11px] font-medium" aria-hidden="true">
        Modell
      </span>
      <Slider
        aria-label="Modellväg"
        aria-valuetext={valueText}
        min={0}
        max={levels.length - 1}
        step={1}
        value={[displayIndex]}
        disabled={disabled}
        onValueChange={(values) => {
          const nextIndex = values[0];
          if (nextIndex == null || nextIndex === displayIndex) return;
          const nextLevel = levels[nextIndex];
          if (nextLevel) onChange(stepTierFor(nextLevel, available));
        }}
        // Tummens höjd, så den ryms i raden i stället för att sticka ut.
        className="h-4 min-w-14 flex-1"
      />
      {/* Fast bredd för den längsta nivån («Extra hög»), så raden inte hoppar. */}
      <span
        className="text-foreground w-14 shrink-0 text-right text-[11px] leading-none font-medium"
        aria-hidden="true"
        data-testid="model-tier-value"
      >
        {label}
      </span>
      {value !== "anthropic" && level.tiers.length > 1 ? (
        <div
          role="radiogroup"
          aria-label={`Modell för ${level.label}`}
          className="border-border/70 ml-auto flex h-5 shrink-0 items-stretch overflow-hidden rounded-md border"
          data-testid="model-tier-variant"
        >
          {level.tiers.map((tier) => {
            const checked = tier === displayTier;
            const tierAvailable = available(tier);
            const tierLabel = MODEL_TIER_VARIANT_LABELS[tier] ?? MODEL_LABELS[tier];
            return (
              <button
                key={tier}
                type="button"
                role="radio"
                aria-checked={checked}
                aria-disabled={disabled || !tierAvailable ? true : undefined}
                aria-label={tierAvailable ? tierLabel : `${tierLabel}, inte tillgänglig`}
                tabIndex={checked ? 0 : -1}
                title={
                  tierAvailable
                    ? MODEL_TIER_DESCRIPTIONS[tier]
                    : `${tierLabel}: ${CLAUDE_TIERS_UNAVAILABLE_REASON}`
                }
                onClick={() => selectVariant(tier)}
                onKeyDown={onVariantKeyDown}
                className={cn(
                  "px-1.5 text-[10px] leading-none font-medium transition-colors",
                  checked
                    ? "bg-foreground text-background"
                    : "text-muted-foreground hover:text-foreground",
                  (disabled || !tierAvailable) && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
                )}
                data-testid={`model-tier-variant-${tier}`}
              >
                {tierLabel}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
