"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type Dispatch,
  type MouseEvent,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { toast } from "sonner";
import {
  parseShadcnDragPayload,
  SHADCN_ITEM_DND_TYPE,
} from "@/lib/builder/shadcn-insert";
import type { InsertionPoint, SectionZone } from "@/lib/builder/section-analyzer";
import type { SendMessageOutcome } from "@/lib/hooks/chat/types";
import { buildComposerDropDetail } from "./PreviewPanelComposer";
import type { PreviewPanelProps } from "../preview-panel-types";

/**
 * Status line for a registry-block drop. Exhaustive over `SendMessageOutcome`
 * so a new outcome cannot silently inherit another one's copy — the previous
 * `else` branch claimed the block was sent even when the send failed.
 */
function composerDropStatusLabel(
  outcome: SendMessageOutcome,
  placementLabel: string,
): string {
  const suffix = ` (${placementLabel})`;
  switch (outcome.status) {
    case "started":
      return `Registry-block skickat till AI${suffix}`;
    case "settled":
      // Prompten hanterades men gav inget nytt bygge (F3-ReleaseGate-runda).
      return `Registry-block skickat — se status i chatten${suffix}`;
    case "rejected":
      return `Registry-block skickades inte${suffix}`;
    case "aborted":
      return `Registry-block avbröts${suffix}`;
    case "failed":
      return `Registry-block misslyckades${suffix}`;
  }
}

type UsePreviewPanelComposerActionsParams = {
  chatId: string | null | undefined;
  versionId: string | null | undefined;
  composerMode: boolean;
  sectionZones: SectionZone[];
  iframeLoading: boolean;
  externalLoading: boolean;
  handlePlacementMouseMove: (event: MouseEvent<HTMLDivElement>) => void;
  setHoveredPlacement: Dispatch<SetStateAction<InsertionPoint | null>>;
  onShadcnItemInsert?: PreviewPanelProps["onShadcnItemInsert"];
};

export function usePreviewPanelComposerActions({
  chatId,
  versionId,
  composerMode,
  sectionZones,
  iframeLoading,
  externalLoading,
  handlePlacementMouseMove,
  setHoveredPlacement,
  onShadcnItemInsert,
}: UsePreviewPanelComposerActionsParams) {
  const [isComposerDragging, setIsComposerDragging] = useState(false);
  const [lastComposerActionLabel, setLastComposerActionLabel] = useState<string | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect -- reset composer UI state on chat/version/mode change */
  useEffect(() => {
    setLastComposerActionLabel(null);
  }, [chatId, versionId]);

  useEffect(() => {
    if (!composerMode) {
      setIsComposerDragging(false);
    }
  }, [composerMode]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const handleComposerDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      // Under en HTML5-drag fyrar INTE mousemove — utan detta uppdateras
      // placeringslinjen ("Längst upp"/"Efter Hero"/…) aldrig medan man drar.
      // DragEvent ärver MouseEvent (clientY/currentTarget), så samma handler
      // som hover-läget kan återanvändas rakt av.
      handlePlacementMouseMove(e);
    },
    [handlePlacementMouseMove],
  );

  // FEL-2: chain rapid composer actions off the version each one creates, so a
  // second composer action fired before the parent re-renders builds on the
  // first instead of forking from the stale `versionId` prop (mirrors the code
  // view's baseVersionRef in usePreviewPanelCodeFiles). Re-synced when the
  // selected version prop changes.
  const composerBaseVersionRef = useRef<string | null>(versionId ?? null);
  useEffect(() => {
    composerBaseVersionRef.current = versionId ?? null;
  }, [versionId]);

  const handleComposerDrop = useCallback(
    async (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsComposerDragging(false);
      setHoveredPlacement(null);

      // Registry-kort (Bläddra/Beskriv) → insättnings-lane v1 med placerings-
      // ankare.
      const shadcnRaw = e.dataTransfer.getData(SHADCN_ITEM_DND_TYPE);
      if (shadcnRaw) {
        if (!chatId || iframeLoading || externalLoading) return;
        const selection = parseShadcnDragPayload(shadcnRaw);
        if (!selection) {
          toast.error("Kunde inte läsa det dragna blocket.");
          return;
        }
        if (!onShadcnItemInsert) {
          toast.error("Insättning är inte tillgänglig här ännu.");
          return;
        }
        const detail = buildComposerDropDetail(e, sectionZones);
        try {
          const outcome = await onShadcnItemInsert({
            ...selection,
            placement: detail.placement,
            placementLabel: detail.placementLabel,
            anchorSectionLabel: detail.anchorSection?.label,
          });
          // Utfallskontraktet (BB#shadcn-lane1) ersätter den tidigare neutrala
          // copyn: bara ett startat bygge får en success-toast (avslag och fel
          // har redan sin egen toast från sändvägen), och statusraden namnger
          // varje utfall i stället för att bunta ihop dem — en `switch` så ett
          // framtida utfall inte tyst ärver fel copy (bugbot på #610).
          setLastComposerActionLabel(
            composerDropStatusLabel(outcome, detail.placementLabel),
          );
          if (outcome.status === "started") {
            toast.success(`Bygger in blocket (${detail.placementLabel}).`);
          }
        } catch {
          // Fel-toasten ägs av insert-handlern (busy/chattbyte/etc.).
          setLastComposerActionLabel(
            `Registry-block skickades inte (${detail.placementLabel})`,
          );
        }
        return;
      }
    },
    [
      chatId,
      sectionZones,
      iframeLoading,
      externalLoading,
      onShadcnItemInsert,
      setHoveredPlacement,
    ],
  );

  return {
    isComposerDragging,
    setIsComposerDragging,
    lastComposerActionLabel,
    composerBaseVersionRef: composerBaseVersionRef as MutableRefObject<string | null>,
    handleComposerDragOver,
    handleComposerDrop,
  };
}
