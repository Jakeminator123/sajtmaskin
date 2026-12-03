"use client";

import type { DragEvent, DragEventHandler, MouseEventHandler } from "react";
import { cn } from "@/lib/utils";
import {
  nearestInsertionPoint,
  type InsertionPoint,
  type SectionZone,
} from "@/lib/builder/section-analyzer";
import type { PlacementAnchorSection } from "@/lib/builder/inspect-events";

type HoveredPlacement = InsertionPoint;

export function PreviewPanelComposerOverlay(props: {
  show: boolean;
  iframeLoading: boolean;
  externalLoading: boolean;
  isDraggingBlock: boolean;
  hoveredPlacement: HoveredPlacement | null;
  lastActionLabel?: string | null;
  onDragOver: DragEventHandler<HTMLDivElement>;
  onDragLeave: () => void;
  onDrop: DragEventHandler<HTMLDivElement>;
  onMouseMove: MouseEventHandler<HTMLDivElement>;
}) {
  const {
    show,
    iframeLoading,
    externalLoading,
    isDraggingBlock,
    hoveredPlacement,
    lastActionLabel,
    onDragOver,
    onDragLeave,
    onDrop,
    onMouseMove,
  } = props;

  if (!show) return null;

  return (
    <>
      <div
        data-testid="composer-drop-overlay"
        className={cn(
          "absolute inset-0 z-20 bg-violet-950/5",
          isDraggingBlock ? "cursor-copy" : "pointer-events-none",
          (iframeLoading || externalLoading) && "pointer-events-none",
        )}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        onMouseMove={onMouseMove}
      />
      {isDraggingBlock && hoveredPlacement ? (
        <div
          className="pointer-events-none absolute inset-x-0 z-30 border-t-2 border-dashed border-violet-400"
          style={{ top: `${hoveredPlacement.lineYPercent}%` }}
        >
          <div className="absolute -top-6 left-3 rounded bg-violet-950/90 px-2 py-1 text-[11px] text-violet-100 shadow-lg">
            {hoveredPlacement.label}
          </div>
        </div>
      ) : null}
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 z-30 max-w-md rounded border border-violet-800/60 bg-violet-950/90 px-3 py-2 text-[11px] text-violet-100 shadow-lg backdrop-blur-sm">
        <span className="font-semibold text-violet-300">Släpp i previewn</span>
        <p className="mt-1 text-violet-200/85">
          Dra ett block eller kort från vänster och släpp där det ska sitta. Linjen visar
          placering (t.ex. Efter Hero) — nära överkant/underkant ger längst upp/ner.
        </p>
        {lastActionLabel ? (
          <p className="mt-1.5 text-violet-200/95">
            Senaste handling: <span className="font-medium text-violet-100">{lastActionLabel}</span>
          </p>
        ) : null}
      </div>
    </>
  );
}

type ComposerDropDetail = {
  placement: string;
  placementLabel: string;
  lineYPercent: number;
  xPercent: number;
  yPercent: number;
  viewportWidth: number;
  viewportHeight: number;
  anchorSection?: PlacementAnchorSection;
};

export function buildComposerDropDetail(
  event: DragEvent<HTMLDivElement>,
  sectionZones: SectionZone[],
): ComposerDropDetail {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
  const y = Math.min(Math.max(event.clientY - rect.top, 0), rect.height);
  const xPercent = Number(((x / rect.width) * 100).toFixed(2));
  const yPercent = Number(((y / rect.height) * 100).toFixed(2));
  const insertion = nearestInsertionPoint(yPercent, sectionZones);
  return {
    placement: insertion.placement,
    placementLabel: insertion.label,
    lineYPercent: insertion.lineYPercent,
    xPercent,
    yPercent,
    viewportWidth: Math.round(rect.width),
    viewportHeight: Math.round(rect.height),
    anchorSection: insertion.anchorSection,
  };
}
