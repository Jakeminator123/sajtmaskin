"use client";

import { useRef, type KeyboardEvent } from "react";
import {
  COMPOSER_MODES,
  COMPOSER_MODE_META,
  type ComposerMode,
} from "@/lib/builder/composer-route";
import { cn } from "@/lib/utils";

/**
 * Lägesväljaren Auto · Fråga · Bygg intill Skicka. Den tvingar mottagaren för
 * nästa meddelande och sitter där man skriver: etiketten under komposern säger
 * vad Skicka gör, och det här reglaget är sättet att ändra det.
 */
export function ComposerModeSwitch({
  value,
  onChange,
  agentConfigured,
  buildLocked,
}: {
  value: ComposerMode;
  onChange: (mode: ComposerMode) => void;
  /** Utan Sajtagenten finns ingen som kan svara på en fråga. */
  agentConfigured: boolean;
  /** Ett bygge pågår: Bygg kan inte väljas förrän det är klart. */
  buildLocked: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const isDisabled = (mode: ComposerMode) =>
    (mode === "agent" && !agentConfigured) || (mode === "build" && buildLocked);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
    if (!step) return;
    const enabled = COMPOSER_MODES.filter((mode) => !isDisabled(mode));
    if (enabled.length < 2) return;
    event.preventDefault();
    const current = Math.max(0, enabled.indexOf(value));
    const next = enabled[(current + step + enabled.length) % enabled.length];
    onChange(next);
    group.current?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  };

  return (
    <div
      ref={group}
      role="radiogroup"
      aria-label="Mottagare för nästa meddelande"
      data-testid="composer-mode-switch"
      onKeyDown={handleKeyDown}
      className="border-border/70 bg-background/70 inline-flex h-8 shrink-0 items-center rounded-full border p-0.5"
    >
      {COMPOSER_MODES.map((mode) => {
        const active = mode === value;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            data-mode={mode}
            aria-checked={active}
            // Roving tabindex: Tab når gruppen en gång, pilarna byter läge.
            tabIndex={active ? 0 : -1}
            disabled={isDisabled(mode)}
            title={COMPOSER_MODE_META[mode].title}
            onClick={() => {
              if (!active) onChange(mode);
            }}
            className={cn(
              "focus-visible:ring-ring inline-flex h-full items-center rounded-full px-2.5 text-[11.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40",
              active
                ? "bg-primary/15 text-foreground ring-primary/40 ring-1"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {COMPOSER_MODE_META[mode].label}
          </button>
        );
      })}
    </div>
  );
}
