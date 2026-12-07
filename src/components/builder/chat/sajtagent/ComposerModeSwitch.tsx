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
  // Tabbstoppet ligger på det valda läget. Är det spärrat (Bygg under ett
  // bygge) kan det inte få fokus, och då tar första valbara läget stoppet,
  // annars gick gruppen inte att nå med tangentbordet just när man behöver byta.
  const tabStop = isDisabled(value) ? COMPOSER_MODES.find((mode) => !isDisabled(mode)) : value;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
    if (!step) return;
    // Närmaste valbara läge i pilens riktning, räknat från det valda läget även
    // när det självt är spärrat (Bygg under ett bygge → höger ger Auto).
    let index = COMPOSER_MODES.indexOf(value);
    let next: ComposerMode | undefined;
    for (let moved = 0; moved < COMPOSER_MODES.length && !next; moved += 1) {
      index = (index + step + COMPOSER_MODES.length) % COMPOSER_MODES.length;
      if (!isDisabled(COMPOSER_MODES[index])) next = COMPOSER_MODES[index];
    }
    if (!next || next === value) return;
    event.preventDefault();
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
      className="border-border/70 bg-background/70 inline-flex h-8 shrink-0 items-center rounded-full border p-0.5 max-sm:h-11"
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
            tabIndex={mode === tabStop ? 0 : -1}
            disabled={isDisabled(mode)}
            title={COMPOSER_MODE_META[mode].title}
            onClick={() => {
              if (!active) onChange(mode);
            }}
            className={cn(
              "focus-visible:ring-ring inline-flex h-full items-center justify-center rounded-full px-2.5 text-[11.5px] font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 max-sm:min-w-11",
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
