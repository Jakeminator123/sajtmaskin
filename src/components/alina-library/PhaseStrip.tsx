"use client";

import { Check, Lock } from "lucide-react";
import type { SketchPhase, SketchPhaseStatus } from "@/lib/alina-library/sketch/model";
import { cn } from "@/lib/utils";

/**
 * The order of site creation, left to right. A real sequence, so the steps
 * carry numbers. Done steps are teal, open ones blue, locked ones wait. The
 * hint of the first open step reads underneath; every step jumps to its place
 * on the board.
 */
export function PhaseStrip({
  phases,
  onJump,
  className,
}: {
  phases: SketchPhaseStatus[];
  onJump(phase: SketchPhase): void;
  className?: string;
}) {
  const next = phases.find((p) => p.state === "open") ?? null;
  return (
    <nav aria-label="Skissens steg" className={cn("@container space-y-2", className)}>
      <ol className="flex items-start">
        {phases.map((phase, index) => {
          const isNext = next?.phase === phase.phase;
          const last = index === phases.length - 1;
          return (
            <li key={phase.phase} className="relative flex min-w-0 flex-1 flex-col items-center">
              {!last ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute top-[11px] left-[calc(50%+14px)] h-px w-[calc(100%-28px)]",
                    phase.state === "done" ? "bg-brand-teal/50" : "bg-border",
                  )}
                />
              ) : null}
              <button
                type="button"
                onClick={() => onJump(phase.phase)}
                title={phase.hint}
                aria-label={`${index + 1}. ${phase.label}: ${
                  phase.state === "done" ? "klart" : phase.state === "open" ? "öppet" : "låst"
                }. ${phase.hint}`}
                aria-current={isNext ? "step" : undefined}
                className="group focus-visible:ring-ring flex min-w-0 flex-col items-center gap-1 rounded-md px-1 pb-0.5 focus-visible:ring-2 focus-visible:outline-none"
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "relative flex size-[22px] items-center justify-center rounded-full text-[11px] font-semibold tabular-nums transition-colors",
                    phase.state === "done" && "bg-brand-teal text-[hsl(var(--background))]",
                    phase.state === "open" &&
                      (isNext
                        ? "bg-primary/15 text-primary ring-primary ring-[1.5px]"
                        : "text-foreground/80 ring-foreground/30 ring-1"),
                    phase.state === "locked" && "text-muted-foreground/70 bg-muted ring-border ring-1",
                  )}
                >
                  {phase.state === "done" ? (
                    <Check className="size-3" strokeWidth={3} />
                  ) : phase.state === "locked" ? (
                    <Lock className="size-2.5" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span
                  className={cn(
                    // Narrow boards keep only the next step's name; the others
                    // still say theirs through the label and the tooltip.
                    "text-[11.5px] leading-4 transition-colors",
                    isNext ? "whitespace-nowrap" : "hidden max-w-full truncate @xl:block",
                    isNext
                      ? "text-foreground font-medium"
                      : phase.state === "locked"
                        ? "text-muted-foreground/70 group-hover:text-muted-foreground"
                        : "text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  {phase.label}
                  {phase.count > 0 && phase.state !== "locked" ? (
                    <span className="text-muted-foreground/80 ml-1 tabular-nums">{phase.count}</span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {next ? (
        <p className="text-muted-foreground text-center text-xs leading-5">
          <span className="text-foreground/80">Nästa steg:</span> {next.hint}
        </p>
      ) : null}
    </nav>
  );
}
