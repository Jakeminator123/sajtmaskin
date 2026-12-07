"use client";

/**
 * Förhandsvisningens placeringsläge, för ytor utanför panelen (förslagsytan i
 * Alinas chattkort och plusknappens Föreslå).
 *
 * `PreviewPanel` äger overlayn där kunden klickar ut var ett block ska hamna.
 * Panelen publicerar pickern här när läget går att visa, så förslagsytan kan
 * be kunden peka på sajten i stället för att gissa en plats. Samma mönster som
 * `preview-page-navigator.ts`: en panel åt gången, och en avpublicering rör
 * bara den egna.
 *
 * Att peka ändrar ingenting i projektet. Resultatet är bara en placering som
 * förslagsytan visar och skickar med ordern om kunden sedan väljer ett block.
 */

import { useSyncExternalStore } from "react";
import type { ShadcnPlacementPickResult } from "@/lib/builder/shadcn-insert";
import type { ComponentPlacement } from "@/lib/openclaw/component-proposal";

/** Öppnar placeringsläget för blocket med den här titeln. */
export type PreviewPlacementPicker = (item: { title: string }) => Promise<ShadcnPlacementPickResult>;

let current: PreviewPlacementPicker | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Publicerar panelens picker. Returnerar avpubliceringen för effektens cleanup. */
export function publishPreviewPlacementPicker(picker: PreviewPlacementPicker): () => void {
  current = picker;
  emit();
  return () => {
    if (current !== picker) return;
    current = null;
    emit();
  };
}

export function getPreviewPlacementPicker(): PreviewPlacementPicker | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Pickern när förhandsvisningen kan visa placeringsläget, annars `null`. */
export function usePreviewPlacementPicker(): PreviewPlacementPicker | null {
  return useSyncExternalStore(subscribe, getPreviewPlacementPicker, () => null);
}

const ANCHOR_MAX_CHARS = 80;

/**
 * Översätter placeringslägets ankare (`top`, `bottom`, `after-hero` med
 * sektionens etikett) till förslagets placering. `null` när kunden avbröt
 * eller läget inte gick att visa: då behålls den placering som redan stod.
 */
export function componentPlacementFromPick(picked: ShadcnPlacementPickResult): ComponentPlacement | null {
  if (!picked || picked === "aborted") return null;
  if (picked.placement === "top") return { mode: "top" };
  if (picked.placement === "bottom") return { mode: "bottom" };
  const anchor = (picked.anchorSectionLabel ?? picked.placementLabel.replace(/^Efter\s+/iu, ""))
    .replace(/\s+/g, " ").trim().slice(0, ANCHOR_MAX_CHARS).trim();
  return anchor ? { mode: "after", anchor } : { mode: "bottom" };
}
