/**
 * The marker contract for the BUILT site, so the sketch's parts and effects
 * can be found and switched later without a rebuild:
 *
 * - every part's root element carries `data-sajtmaskin-part="<id>"` (and
 *   `data-sajtmaskin-item="@registry/name"` when it came from the library);
 * - every effect is gated by `effectEnabled(part, effect)` from
 *   `lib/site-effects.ts`, and its element carries `data-sajtmaskin-effect`;
 * - `lib/site-effects.ts` is generated here, one effect per line, so a later
 *   quick edit ("switch parallax off") is an exact line edit, never a model call.
 *
 * Client-safe.
 */

import { SKETCH_MOTION_LEVELS, type LibrarySketch, type SketchMotionLevel } from "./model";
import { clampEffectLevel, sortEffects } from "./sequence";

export const SITE_EFFECTS_PATH = "lib/site-effects.ts";
export const PART_ATTRIBUTE = "data-sajtmaskin-part";
export const ITEM_ATTRIBUTE = "data-sajtmaskin-item";
export const EFFECT_ATTRIBUTE = "data-sajtmaskin-effect";

const HEADER = [
  "/**",
  " * Effects on this site, written by Sajtmaskin from the sketch.",
  " *",
  " * Each line under `effects` is one effect on one part of the page: the element",
  ` * with ${PART_ATTRIBUTE}="<part>". Set \`enabled: false\` on a line to switch that`,
  ' * effect off, or `motion: "off"` to stop every effect on the site.',
  " * Keep one entry per line: Sajtmaskin edits this file line by line.",
  " */",
  "",
  'export type SiteMotionLevel = "off" | "minimal" | "moderate" | "lively";',
  "",
  "export interface SiteEffectEntry {",
  "  readonly part: string;",
  "  readonly effect: string;",
  "  readonly enabled: boolean;",
  "  readonly level: number | null;",
  "}",
  "",
];

const FOOTER = [
  "",
  "const motion = siteEffects.motion as SiteMotionLevel;",
  "const entries = siteEffects.effects as readonly SiteEffectEntry[];",
  "",
  "/** False when the site's motion is off, or the effect is switched off or missing on the part. */",
  "export function effectEnabled(part: string, effect: string): boolean {",
  '  if (motion === "off") return false;',
  "  return entries.some((entry) => entry.part === part && entry.effect === effect && entry.enabled);",
  "}",
  "",
  "/** The effect's strength (0–1) on the part, or `fallback` when none is set. */",
  "export function effectLevel(part: string, effect: string, fallback: number): number {",
  "  const entry = entries.find((item) => item.part === part && item.effect === effect);",
  "  return entry && entry.level !== null ? entry.level : fallback;",
  "}",
  "",
];

const OPEN_LINE = /^export const siteEffects = \{\s*$/;
const MOTION_LINE = /^(\s*)motion: "([a-z]+)",\s*$/;
const EFFECTS_OPEN = /^\s*effects: \[\s*$/;
const EFFECTS_CLOSE = /^\s*\],\s*$/;
const CLOSE_LINE = /^\} as const;\s*$/;
const ENTRY_LINE = /^(\s*)\{ part: "([\w*-]+)", effect: "([a-z0-9-]+)", enabled: (true|false), level: (null|\d+(?:\.\d+)?) \},\s*$/;

function entryLine(part: string, effect: string, enabled: boolean, level: number | null): string {
  // Two decimals at most, so the number is always in the plain form `ENTRY_LINE` reads back.
  const strength = clampEffectLevel(level);
  return `    { part: ${JSON.stringify(part)}, effect: ${JSON.stringify(effect)}, enabled: ${enabled}, level: ${strength === null ? "null" : String(strength)} },`;
}

/** Deterministic `lib/site-effects.ts` for the sketch: every effect on every part, in sketch order. */
export function renderSiteEffectsModule(sketch: LibrarySketch): string {
  const entries = sketch.parts.flatMap((part) =>
    sortEffects(part.effects).map((effect) => entryLine(part.id, effect.id, effect.enabled, effect.level)));
  return [
    ...HEADER,
    "export const siteEffects = {",
    `  motion: ${JSON.stringify(sketch.tokens.motion)},`,
    "  effects: [",
    ...entries,
    "  ],",
    "} as const;",
    ...FOOTER,
  ].join("\n");
}

export interface SiteEffectsModuleShape {
  motion: SketchMotionLevel;
  entries: { line: number; part: string; effect: string; enabled: boolean; level: number | null }[];
  motionLine: number;
  lines: string[];
  eol: string;
}

/** Reads the module without running it; null when it is not in the shape `renderSiteEffectsModule` writes. */
export function parseSiteEffectsModule(content: string): SiteEffectsModuleShape | null {
  if (typeof content !== "string") return null;
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.split(/\r?\n/);
  const open = lines.findIndex((line) => OPEN_LINE.test(line));
  if (open < 0 || lines.slice(open + 1).some((line) => OPEN_LINE.test(line))) return null;
  const motionMatch = MOTION_LINE.exec(lines[open + 1] ?? "");
  if (!motionMatch || !(SKETCH_MOTION_LEVELS as readonly string[]).includes(motionMatch[2])) return null;
  if (!EFFECTS_OPEN.test(lines[open + 2] ?? "")) return null;
  const entries: SiteEffectsModuleShape["entries"] = [];
  let index = open + 3;
  for (; index < lines.length && !EFFECTS_CLOSE.test(lines[index]); index++) {
    if (!lines[index].trim()) continue;
    const match = ENTRY_LINE.exec(lines[index]);
    if (!match) return null;
    entries.push({
      line: index,
      part: match[2],
      effect: match[3],
      enabled: match[4] === "true",
      level: match[5] === "null" ? null : Number(match[5]),
    });
  }
  if (index >= lines.length || !CLOSE_LINE.test(lines[index + 1] ?? "")) return null;
  return { motion: motionMatch[2] as SketchMotionLevel, entries, motionLine: open + 1, lines, eol };
}

/**
 * Switches one effect on one part (or on every part when `part` is null) by
 * exact line edits. `changed` counts the lines that changed. Null when the
 * module is not in the expected shape.
 */
export function setSiteEffectInModule(
  content: string,
  part: string | null,
  effect: string,
  enabled: boolean,
): { content: string; changed: number } | null {
  const shape = parseSiteEffectsModule(content);
  if (!shape) return null;
  const lines = [...shape.lines];
  let changed = 0;
  for (const entry of shape.entries) {
    if (entry.effect !== effect || (part !== null && entry.part !== part) || entry.enabled === enabled) continue;
    lines[entry.line] = lines[entry.line].replace(/enabled: (?:true|false)/, `enabled: ${enabled}`);
    changed += 1;
  }
  return { content: changed ? lines.join(shape.eol) : content, changed };
}

/** Sets the site's motion level by an exact line edit; null when the module is not in the expected shape. */
export function setSiteMotionInModule(content: string, motion: SketchMotionLevel): string | null {
  if (!(SKETCH_MOTION_LEVELS as readonly string[]).includes(motion)) return null;
  const shape = parseSiteEffectsModule(content);
  if (!shape) return null;
  if (shape.motion === motion) return content;
  const lines = [...shape.lines];
  lines[shape.motionLine] = lines[shape.motionLine].replace(/motion: "[a-z]+"/, `motion: ${JSON.stringify(motion)}`);
  return lines.join(shape.eol);
}

/** Instructions for the code model: how parts and effects are marked and gated in the built site. */
export function markerInstructions(): string {
  return [
    "PART AND EFFECT MARKERS (required, so parts and effects can be found and switched later without a rebuild):",
    `- Give the root element of every sketch part ${PART_ATTRIBUTE}="<part id>" (for example ${PART_ATTRIBUTE}="p3"). When the part was built from a library item, also give it ${ITEM_ATTRIBUTE}="@registry/name".`,
    `- ${SITE_EFFECTS_PATH} is provided as given. Never delete, rename or rewrite it, and never hard-code an effect's on or off state anywhere else.`,
    '- Gate every effect implementation with effectEnabled("<part id>", "<effect id>") imported from "@/lib/site-effects"; read its strength with effectLevel("<part id>", "<effect id>", <default 0-1>).',
    "- When effectEnabled returns false, or the visitor prefers reduced motion (prefers-reduced-motion, useReducedMotion), render the static version: the same content and layout, without movement.",
    `- Put ${EFFECT_ATTRIBUTE}="<effect ids separated by spaces>" on the element that carries the effects.`,
    "- An effect listed as off is still built, behind effectEnabled, so it can be switched on later without a rebuild.",
  ].join("\n");
}
