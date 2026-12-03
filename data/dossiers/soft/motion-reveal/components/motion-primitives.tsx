"use client";

import type { ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

type Direction = "up" | "down" | "left" | "right" | "none";

const OFFSET = 24;

function offsetFor(direction: Direction): { x: number; y: number } {
  switch (direction) {
    case "up":
      return { x: 0, y: OFFSET };
    case "down":
      return { x: 0, y: -OFFSET };
    case "left":
      return { x: OFFSET, y: 0 };
    case "right":
      return { x: -OFFSET, y: 0 };
    default:
      return { x: 0, y: 0 };
  }
}

interface RevealProps {
  children: ReactNode;
  /** Where the content comes from. Defaults to rising up from below. */
  direction?: Direction;
  /** Seconds before the animation starts. */
  delay?: number;
  className?: string;
}

/** Fades content in once when it scrolls into view. Static under prefers-reduced-motion. */
export function Reveal({ children, direction = "up", delay = 0, className }: RevealProps) {
  const reduce = useReducedMotion();
  if (reduce) return <div className={className}>{children}</div>;

  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, ...offsetFor(direction) }}
      whileInView={{ opacity: 1, x: 0, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      transition={{ duration: 0.5, delay, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}

interface StaggerProps {
  children: ReactNode;
  /** Seconds between each child. */
  gap?: number;
  className?: string;
  as?: "div" | "ul" | "ol";
}

const containerVariants = (gap: number) => ({
  hidden: {},
  visible: { transition: { staggerChildren: gap } },
});

const itemVariants = {
  hidden: { opacity: 0, y: OFFSET },
  visible: { opacity: 1, y: 0, transition: { duration: 0.45, ease: "easeOut" as const } },
};

/** Wrap a list or grid. Its StaggerItem children appear one after another. */
export function Stagger({ children, gap = 0.08, className, as = "div" }: StaggerProps) {
  const reduce = useReducedMotion();
  const Static = as;
  if (reduce) return <Static className={className}>{children}</Static>;

  const Animated = motion[as];
  return (
    <Animated
      className={className}
      variants={containerVariants(gap)}
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
    >
      {children}
    </Animated>
  );
}

interface StaggerItemProps {
  children: ReactNode;
  className?: string;
  as?: "div" | "li";
}

/** One child of `Stagger`. Use `as="li"` inside `<Stagger as="ul">`. */
export function StaggerItem({ children, className, as = "div" }: StaggerItemProps) {
  const reduce = useReducedMotion();
  const Static = as;
  if (reduce) return <Static className={className}>{children}</Static>;

  const Animated = motion[as];
  return (
    <Animated className={className} variants={itemVariants}>
      {children}
    </Animated>
  );
}

interface HoverLiftProps {
  children: ReactNode;
  className?: string;
}

/** Subtle lift for cards and buttons on hover and keyboard focus. */
export function HoverLift({ children, className }: HoverLiftProps) {
  const reduce = useReducedMotion();
  if (reduce) return <div className={className}>{children}</div>;

  return (
    <motion.div
      className={className}
      whileHover={{ y: -4 }}
      whileFocus={{ y: -4 }}
      transition={{ type: "spring", stiffness: 300, damping: 22 }}
    >
      {children}
    </motion.div>
  );
}
