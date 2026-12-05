"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { DotLottieReact, type DotLottie } from "@lottiefiles/dotlottie-react";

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

interface AnimatedLogoLottieProps {
  /** Path to the animation in `public/`, a `.lottie` or Lottie `.json` file, e.g. "/logo.lottie". */
  src: string;
  /** The same logo as a still image. Shown for reduced motion and when the animation cannot load. */
  staticSrc: string;
  /** Company name. Becomes the accessible name of the logo. */
  label: string;
  /** Rendered size in CSS pixels. Fixed so the header never shifts while the player loads. */
  width: number;
  height: number;
  /** A logo plays once by default. Set true only for a deliberately looping mark. */
  loop?: boolean;
  className?: string;
}

/**
 * Plays the customer's Lottie logo once. Falls back to the still logo for
 * visitors with reduced motion and whenever the file or the player fails.
 */
export function AnimatedLogoLottie({
  src,
  staticSrc,
  label,
  width,
  height,
  loop = false,
  className,
}: AnimatedLogoLottieProps) {
  const reduce = usePrefersReducedMotion();
  const [player, setPlayer] = useState<DotLottie | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!player) return;
    const onError = () => setFailed(true);
    player.addEventListener("loadError", onError);
    return () => player.removeEventListener("loadError", onError);
  }, [player]);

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
        <DotLottieReact
          src={src}
          autoplay
          loop={loop}
          dotLottieRefCallback={setPlayer}
          style={{ width: "100%", height: "100%" }}
        />
      )}
    </span>
  );
}
