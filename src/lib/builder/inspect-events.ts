import type { InspectSvgTarget } from "./inspect-svg-target";

export const INSPECT_CAPTURE_EVENT = "sajtmaskin:inspect-capture";
const PLACEMENT_SELECT_EVENT = "sajtmaskin:placement-select";

/**
 * Elementet ritas flera gånger från samma ställe i koden: i en lista
 * (`list`), i en komponent som används på flera ställen (`component`) eller i
 * en sidmall under en dynamisk adress (`page`). `count` och `index` (från 1)
 * kommer från sidan och finns bara när sidan såg fler än ett.
 */
export type InspectCapturedRepetition = {
  kind: "list" | "component" | "page";
  count: number | null;
  index: number | null;
};

export type InspectCapturedElement = {
  tag: string;
  id: string | null;
  className: string | null;
  text: string | null;
  ariaLabel: string | null;
  role: string | null;
  href: string | null;
  selector: string | null;
  nearestHeading: string | null;
  /**
   * Resolved source component path when the inspect bridge / registry /
   * `data-sajtmaskin-source` annotation can identify it. Used to pin the
   * real file into follow-up model context.
   */
  sourcePath?: string | null;
  sourceLine?: number | null;
  /**
   * Rätt fil, osäker rad: elementet är en av de här raderna i `sourcePath`
   * (lika poäng i registret, alla i samma fil). Bara när `sourceLine` saknas.
   */
  sourceLineCandidates?: number[] | null;
  svgTarget?: InspectSvgTarget;
  /** Elementet är ett av flera som ritas från samma ställe i koden. */
  repetition?: InspectCapturedRepetition | null;
};

export type InspectCaptureEventDetail = {
  id: string;
  demoUrl: string;
  xPercent: number;
  yPercent: number;
  viewportWidth: number;
  viewportHeight: number;
  capturedUrl?: string;
  previewDataUrl?: string;
  pointSummary?: string;
  element?: InspectCapturedElement;
  clip?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  source?: "worker" | "local";
  error?: string;
};

export type PlacementAnchorSection = {
  id: string;
  label: string;
  type: string;
  top: number;
  bottom: number;
};

export type PlacementSelectEventDetail = {
  id: string;
  demoUrl: string;
  xPercent: number;
  yPercent: number;
  lineYPercent: number;
  viewportWidth: number;
  viewportHeight: number;
  placement: string;
  placementLabel: string;
  anchorSection?: PlacementAnchorSection;
};

export function dispatchInspectCaptureEvent(detail: InspectCaptureEventDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<InspectCaptureEventDetail>(INSPECT_CAPTURE_EVENT, { detail }));
}

export function dispatchPlacementSelectEvent(detail: PlacementSelectEventDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<PlacementSelectEventDetail>(PLACEMENT_SELECT_EVENT, { detail }));
}

