"use client";

import type { ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

interface AnimatedLogoDrawProps {
  /** SVG path data (`d`) for each stroke of the logo, drawn in order. */
  paths: string[];
  /** The logo's own viewBox, e.g. "0 0 120 40". */
  viewBox: string;
  /** Company name. Becomes the accessible name of the logo. */
  label: string;
  /** Seconds to draw one path. */
  duration?: number;
  /** Fill the shapes with the current text colour once the lines are drawn. */
  fill?: boolean;
  strokeWidth?: number;
  className?: string;
}

/**
 * Draws a line logo stroke by stroke, once, then optionally fills it.
 * Static and complete under prefers-reduced-motion.
 */
export function AnimatedLogoDraw({
  paths,
  viewBox,
  label,
  duration = 0.9,
  fill = true,
  strokeWidth = 2,
  className,
}: AnimatedLogoDrawProps) {
  const reduce = useReducedMotion();
  const step = duration * 0.35;
  const fillDelay = duration + step * Math.max(paths.length - 1, 0);

  return (
    <svg
      viewBox={viewBox}
      role="img"
      aria-label={label}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {paths.map((d, index) =>
        reduce ? (
          <path key={index} d={d} fill={fill ? "currentColor" : "none"} />
        ) : (
          <motion.path
            key={index}
            d={d}
            fill="currentColor"
            initial={{ pathLength: 0, fillOpacity: 0 }}
            animate={{ pathLength: 1, fillOpacity: fill ? 1 : 0 }}
            transition={{
              pathLength: { duration, delay: index * step, ease: "easeInOut" },
              fillOpacity: { duration: 0.4, delay: fillDelay, ease: "easeOut" },
            }}
          />
        ),
      )}
    </svg>
  );
}

interface AnimatedLogoRevealProps {
  /** The logo itself: an `<img>`, `next/image` or inline SVG. It must carry its own alt text. */
  children: ReactNode;
  /** Seconds before the logo appears. */
  delay?: number;
  className?: string;
}

/**
 * Lets an existing logo (image or SVG) fade and settle into place once.
 * Use it when the logo is a file and has no path data to draw.
 */
export function AnimatedLogoReveal({ children, delay = 0, className }: AnimatedLogoRevealProps) {
  const reduce = useReducedMotion();
  if (reduce) return <span className={["inline-flex", className].filter(Boolean).join(" ")}>{children}</span>;

  return (
    <motion.span
      className={["inline-flex", className].filter(Boolean).join(" ")}
      initial={{ opacity: 0, scale: 0.92, y: 6 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.6, delay, ease: "easeOut" }}
    >
      {children}
    </motion.span>
  );
}
