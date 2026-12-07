"use client";

import { Box, ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import type { PointerEventHandler } from "react";
import { BUILD_CONTINUES_WHEN_LEFT } from "@/lib/builder/chat-collapse-status";
import { cn } from "@/lib/utils";

interface ChatOutputCollapseBarProps {
  isCollapsed: boolean;
  onToggle: () => void;
  /** Antal meddelanden i chatten — visas som "N meddelanden" i nedfällt läge. */
  messageCount: number;
  isStreaming: boolean;
  /**
   * Kort status som måste synas även nedfällt (t.ex. en blockerare). Ligger i
   * raden, aldrig inne i det nedfällda — annars gömmer läget fel som
   * användaren behöver se.
   */
  statusText?: string | null;
  /** Desktop float: baren (utanför toggle) är drag-handtag. */
  dragEnabled?: boolean;
  onDragHandlePointerDown?: PointerEventHandler<HTMLDivElement>;
  onDragHandlePointerMove?: PointerEventHandler<HTMLDivElement>;
  onDragHandlePointerUp?: PointerEventHandler<HTMLDivElement>;
  onDragHandlePointerCancel?: PointerEventHandler<HTMLDivElement>;
  /** Byter chattpanelen mot byggkubens vyer, med flikar på mobil. */
  onOpenCube?: () => void;
}

function formatMessageCount(count: number): string {
  return count === 1 ? "1 meddelande" : `${count} meddelanden`;
}

/**
 * Tunn rad mellan chattens utdata och inputen (Ö9). Fäller ned utdata till
 * inputens överkant och tillbaka igen, och bär den status som måste synas
 * även när utdata är dolt.
 */
export function ChatOutputCollapseBar({
  isCollapsed,
  onToggle,
  messageCount,
  isStreaming,
  statusText = null,
  dragEnabled = false,
  onDragHandlePointerDown,
  onDragHandlePointerMove,
  onDragHandlePointerUp,
  onDragHandlePointerCancel,
  onOpenCube,
}: ChatOutputCollapseBarProps) {
  const Chevron = isCollapsed ? ChevronUp : ChevronDown;
  const countLabel = formatMessageCount(messageCount);
  // aria-label + title bär hela åtgärden; synlig text bär enheten så
  // räknaren inte kan tas för versions- eller promptantal.
  const label = isCollapsed
    ? `Visa chatten (${countLabel})`
    : "Fäll ned chatten";

  return (
    <div
      className={cn(
        "border-border text-muted-foreground flex items-center gap-2 border-t px-3 py-1 text-xs",
        isCollapsed && "bg-muted/30",
        dragEnabled && "cursor-grab touch-none active:cursor-grabbing",
        // Floating card already has an outer border — drop the top rule there.
        dragEnabled && "rounded-t-lg border-t-0",
      )}
      data-testid="chat-output-collapse-bar"
      title={dragEnabled ? "Dra för att flytta" : undefined}
      onPointerDown={dragEnabled ? onDragHandlePointerDown : undefined}
      onPointerMove={dragEnabled ? onDragHandlePointerMove : undefined}
      onPointerUp={dragEnabled ? onDragHandlePointerUp : undefined}
      onPointerCancel={dragEnabled ? onDragHandlePointerCancel : undefined}
    >
      {messageCount > 0 ? (
        <button
          type="button"
          onClick={onToggle}
          onPointerDown={(event) => {
            // Keep toggle clicks from starting a drag on the parent handle.
            event.stopPropagation();
          }}
          aria-expanded={!isCollapsed}
          aria-controls="builder-chat-output"
          aria-label={label}
          title={label}
          className="border-border hover:text-foreground hover:bg-muted/50 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors"
        >
          <Chevron className="h-3.5 w-3.5" />
          <span className="font-medium tabular-nums">{countLabel}</span>
        </button>
      ) : null}
      {/* Statusen får aldrig gömmas i nedfällt läge (komponentens hela poäng):
          "Bygger …" och versions-/F3-status ligger kvar i fliken-raden. */}
      {isStreaming ? (
        <span className="ml-auto flex min-w-0 flex-col items-end text-right">
          <span className="text-foreground/80 inline-flex items-center gap-1.5">
            <Loader2 className="h-3 w-3 animate-spin" />
            Bygger …
          </span>
          <span className="text-[11px] leading-4" data-testid="build-continues-note">
            {BUILD_CONTINUES_WHEN_LEFT}
          </span>
        </span>
      ) : statusText ? (
        <span className="ml-auto truncate">{statusText}</span>
      ) : null}
      {onOpenCube ? (
        <button
          type="button"
          onClick={onOpenCube}
          onPointerDown={(event) => event.stopPropagation()}
          aria-label="Öppna byggkuben"
          title="Byggkuben: chatt, svar, bygglogg, verktyg, avatar och sajtkarta"
          className={cn(
            "hover:text-foreground hover:bg-muted/50 focus-visible:ring-ring text-foreground inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2 font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
            !isStreaming && !statusText && "ml-auto",
          )}
        >
          <Box className="size-3.5 text-primary" aria-hidden="true" />
          Byggkub
        </button>
      ) : null}
    </div>
  );
}
