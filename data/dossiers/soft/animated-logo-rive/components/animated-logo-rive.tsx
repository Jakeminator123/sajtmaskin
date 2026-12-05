"use client";

import { useState, useSyncExternalStore } from "react";
import { useRive } from "@rive-app/react-canvas";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(listener: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION_QUERY).matches,
    () => false,
  );
}

interface RivePlayerProps {
  src: string;
  artboard?: string;
  stateMachine?: string;
  onFailed: () => void;
}

function RivePlayer({ src, artboard, stateMachine, onFailed }: RivePlayerProps) {
  const { RiveComponent } = useRive({
    src,
    artboard,
    stateMachines: stateMachine,
    autoplay: true,
    onLoadError: onFailed,
  });
  return <RiveComponent style={{ width: "100%", height: "100%" }} />;
}

interface AnimatedLogoRiveProps {
  /** Path to the `.riv` file in `public/`, e.g. "/logo.riv". */
  src: string;
  /** The same logo as a still image. Shown for reduced motion and when the file cannot load. */
  staticSrc: string;
  /** Company name. Becomes the accessible name of the logo. */
  label: string;
  /** Rendered size in CSS pixels. Fixed so the header never shifts while the runtime loads. */
  width: number;
  height: number;
  /** Artboard name from the Rive file. Omit to use the default artboard. */
  artboard?: string;
  /** State machine name from the Rive file, when the logo reacts to hover or click. */
  stateMachine?: string;
  className?: string;
}

/**
 * Plays the customer's Rive logo. Falls back to the still logo for visitors
 * with reduced motion and whenever the file or the runtime fails.
 */
export function AnimatedLogoRive({
  src,
  staticSrc,
  label,
  width,
  height,
  artboard,
  stateMachine,
  className,
}: AnimatedLogoRiveProps) {
  const reduce = usePrefersReducedMotion();
  const [failed, setFailed] = useState(false);

  return (
    <span
      role="img"
      aria-label={label}
      className={["inline-block", className].filter(Boolean).join(" ")}
      style={{ width, height }}
    >
      {reduce || failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- fixed-size brand asset from public/
        <img src={staticSrc} alt="" width={width} height={height} className="size-full object-contain" />
      ) : (
        <RivePlayer src={src} artboard={artboard} stateMachine={stateMachine} onFailed={() => setFailed(true)} />
      )}
    </span>
  );
}
