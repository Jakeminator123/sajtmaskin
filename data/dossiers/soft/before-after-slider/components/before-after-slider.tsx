"use client";

import { ReactCompareSlider, ReactCompareSliderImage } from "react-compare-slider";

export interface ComparisonImage {
  src: string;
  /** Describe what the image shows. Required: it is the only text alternative. */
  alt: string;
}

interface BeforeAfterSliderProps {
  before: ComparisonImage;
  after: ComparisonImage;
  beforeLabel?: string;
  afterLabel?: string;
  /** Start position of the divider, 0-100. */
  initialPosition?: number;
  /** CSS aspect-ratio of the frame, e.g. "4 / 3". Reserves space before images load. */
  aspectRatio?: string;
  caption?: string;
  className?: string;
}

const labelClass =
  "pointer-events-none absolute top-3 rounded-md bg-background/85 px-2 py-1 text-xs font-medium text-foreground shadow-sm";

export function BeforeAfterSlider({
  before,
  after,
  beforeLabel = "Före",
  afterLabel = "Efter",
  initialPosition = 50,
  aspectRatio = "4 / 3",
  caption,
  className,
}: BeforeAfterSliderProps) {
  return (
    <figure className={className}>
      <div
        className="relative overflow-hidden rounded-xl border border-border"
        style={{ aspectRatio }}
      >
        <ReactCompareSlider
          position={initialPosition}
          itemOne={<ReactCompareSliderImage src={before.src} alt={before.alt} />}
          itemTwo={<ReactCompareSliderImage src={after.src} alt={after.alt} />}
          style={{ width: "100%", height: "100%" }}
        />
        <span className={`${labelClass} left-3`}>{beforeLabel}</span>
        <span className={`${labelClass} right-3`}>{afterLabel}</span>
      </div>
      {caption ? (
        <figcaption className="mt-2 text-sm text-muted-foreground">{caption}</figcaption>
      ) : null}
    </figure>
  );
}
