/**
 * Soft design tokens on the sketch: the preview theme, the effect switches the
 * preview honours and the Swedish lines a directive carries.
 *
 * Client-safe: no imports beyond the model.
 */

import {
  SKETCH_EFFECTS,
  type LibrarySketch,
  type SketchPart,
  type SketchPartTokens,
  type SketchRadius,
  type SketchTokens,
} from "./model";

/** The tokens of a new sketch: nothing decided, light mode, moderate motion. */
export const DEFAULT_SKETCH_TOKENS: Readonly<SketchTokens> = Object.freeze({
  mode: "light",
  primary: null,
  accent: null,
  background: null,
  radius: null,
  fontHeading: null,
  fontBody: null,
  density: null,
  motion: "moderate",
});

const TOKEN_KEYS = [
  "mode",
  "primary",
  "accent",
  "background",
  "radius",
  "fontHeading",
  "fontBody",
  "density",
  "motion",
] as const satisfies ReadonlyArray<keyof SketchTokens>;

/** Keys whose value differs from a new sketch's, in a fixed order. */
export function decidedTokenKeys(tokens: SketchTokens): (keyof SketchTokens)[] {
  return TOKEN_KEYS.filter((key) => tokens[key] !== DEFAULT_SKETCH_TOKENS[key]);
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const COLOUR_FUNCTION = /^(?:oklch|oklab|rgba?|hsla?|lab|lch|hwb|color)\(\s*[-+0-9a-z.%\s,/]*\)$/i;
const NAMED_COLOUR = /^[a-z]{3,30}$/i;
const FONT_NAME = /^[\p{L}\p{N}][\p{L}\p{N} +-]{0,59}$/u;

/** A CSS colour the sketch accepts: hex, a colour function or a named colour; nothing that can break out of a declaration. */
export function isSketchColour(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 64
    && (HEX.test(trimmed) || COLOUR_FUNCTION.test(trimmed) || NAMED_COLOUR.test(trimmed));
}

/** A font display name as the builder's font registry writes them (`Inter`, `Playfair Display`). */
export function isSketchFont(value: string): boolean {
  return FONT_NAME.test(value.trim());
}

export const SKETCH_RADIUS_CSS: Record<SketchRadius, string> = {
  // `0rem`, not `0`: shadcn derives `calc(var(--radius) - 4px)`, and a unitless 0 is invalid there.
  none: "0rem",
  sm: "0.375rem",
  md: "0.625rem",
  lg: "1rem",
  xl: "1.5rem",
};

/** Near-white and near-black ink of shadcn's neutral theme. */
const LIGHT_INK = "oklch(0.985 0 0)";
const DARK_INK = "oklch(0.205 0 0)";
const LIGHT_INK_Y = 0.985 ** 3;
const DARK_INK_Y = 0.205 ** 3;

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function luminanceOfLinear(r: number, g: number, b: number): number {
  return 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(b);
}

function hexLuminance(hex: string): number | null {
  const body = hex.slice(1);
  if (body.length !== 3 && body.length !== 6) return null;
  const full = body.length === 3 ? [...body].map((char) => char + char).join("") : body;
  const channels = [0, 2, 4].map((at) => srgbToLinear(parseInt(full.slice(at, at + 2), 16) / 255));
  return luminanceOfLinear(channels[0], channels[1], channels[2]);
}

function oklchNumber(token: string, percentScale: number): number | null {
  if (token === "none") return 0;
  const match = /^([-+]?\d*\.?\d+)(%|deg)?$/.exec(token);
  if (!match) return null;
  const value = Number(match[1]);
  return match[2] === "%" ? (value / 100) * percentScale : value;
}

function oklchLuminance(value: string): number | null {
  const match = /^oklch\(\s*([^)]*)\)$/i.exec(value);
  if (!match) return null;
  const [channels] = match[1].split("/");
  const parts = channels.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length !== 3) return null;
  const lightness = oklchNumber(parts[0], 1);
  const chroma = oklchNumber(parts[1], 0.4);
  const hue = oklchNumber(parts[2], 360);
  if (lightness === null || chroma === null || hue === null) return null;
  const radians = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(radians);
  const b = chroma * Math.sin(radians);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return luminanceOfLinear(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  );
}

/** Relative luminance (WCAG) of a `#rgb`, `#rrggbb` or `oklch(L C H)` colour; null for anything else. */
export function colourLuminance(value: string): number | null {
  const trimmed = value.trim();
  if (/^#[0-9a-f]+$/i.test(trimmed)) return hexLuminance(trimmed);
  if (/^oklch\(/i.test(trimmed)) return oklchLuminance(trimmed);
  return null;
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** The ink with the higher WCAG contrast on the colour; `fallback` when the colour cannot be read. */
export function readableInk(colour: string, fallback: "light" | "dark"): string {
  const luminance = colourLuminance(colour);
  if (luminance === null) return fallback === "light" ? LIGHT_INK : DARK_INK;
  return contrast(luminance, LIGHT_INK_Y) >= contrast(luminance, DARK_INK_Y) ? LIGHT_INK : DARK_INK;
}

function fontStack(name: string): string {
  return `"${name.trim()}", ui-sans-serif, system-ui, sans-serif`;
}

/**
 * CSS custom properties for a shadcn / Tailwind 4 theme. Unset tokens give no
 * entry, so the preview keeps its own theme for them. A colour that cannot be
 * read is passed through with the neutral theme's ink for its role.
 */
export function sketchPreviewTokens(
  tokens: SketchTokens,
  partTokens?: SketchPartTokens,
): { tokens: Record<string, string>; dark: boolean } {
  const dark = tokens.mode === "dark";
  const pick = <K extends keyof SketchPartTokens>(key: K): SketchTokens[K] => {
    const own = partTokens?.[key];
    return (own ?? tokens[key]) as SketchTokens[K];
  };
  const out: Record<string, string> = {};
  const primary = pick("primary");
  if (primary) {
    out["--primary"] = primary.trim();
    // shadcn pairs a dark primary with light ink in light mode and the other way round in dark mode.
    out["--primary-foreground"] = readableInk(primary, dark ? "dark" : "light");
  }
  const accent = pick("accent");
  if (accent) {
    out["--accent"] = accent.trim();
    out["--accent-foreground"] = readableInk(accent, dark ? "light" : "dark");
  }
  const background = pick("background");
  if (background) {
    const ink = readableInk(background, dark ? "light" : "dark");
    out["--background"] = background.trim();
    out["--foreground"] = ink;
    out["--card"] = background.trim();
    out["--card-foreground"] = ink;
    out["--popover"] = background.trim();
    out["--popover-foreground"] = ink;
  }
  const radius = pick("radius");
  if (radius) out["--radius"] = SKETCH_RADIUS_CSS[radius];
  if (tokens.fontBody) out["--font-sans"] = fontStack(tokens.fontBody);
  if (tokens.fontHeading) out["--font-heading"] = fontStack(tokens.fontHeading);
  return { tokens: out, dark };
}

const PARALLAX_EFFECTS = new Set(["scroll-parallax", "pointer-parallax"]);

/**
 * Which moving things the preview may show: nothing moves when the site's
 * motion is off, and parallax stops on a part whose parallax is switched off.
 */
export function sketchPreviewEffects(
  sketch: LibrarySketch,
  part: SketchPart | null,
): { motion: boolean; parallax: boolean } {
  const motion = sketch.tokens.motion !== "off";
  const parallaxOff = Boolean(part?.effects.some((effect) => PARALLAX_EFFECTS.has(effect.id) && !effect.enabled));
  return { motion, parallax: motion && !parallaxOff };
}

const RADIUS_WORDS: Record<SketchRadius, string> = {
  none: "inga",
  sm: "små",
  md: "mellanstora",
  lg: "stora",
  xl: "mycket stora",
};

const DENSITY_WORDS: Record<NonNullable<SketchTokens["density"]>, string> = {
  compact: "tätt",
  regular: "normalt",
  airy: "luftigt",
};

const MOTION_WORDS: Record<SketchTokens["motion"], string> = {
  off: "av, inget rör sig",
  minimal: "lite",
  moderate: "måttlig",
  lively: "mycket",
};

/** Swedish lines for the directive, one per decided token. */
export function describeSketchTokens(tokens: SketchTokens): string[] {
  const lines: string[] = [];
  if (tokens.mode === "dark") lines.push("Mörkt utseende");
  if (tokens.primary) lines.push(`Huvudfärg: ${tokens.primary}`);
  if (tokens.accent) lines.push(`Accentfärg: ${tokens.accent}`);
  if (tokens.background) lines.push(`Bakgrundsfärg: ${tokens.background}`);
  if (tokens.radius) lines.push(`Rundade hörn: ${RADIUS_WORDS[tokens.radius]}`);
  if (tokens.fontHeading) lines.push(`Typsnitt för rubriker: ${tokens.fontHeading}`);
  if (tokens.fontBody) lines.push(`Typsnitt för brödtext: ${tokens.fontBody}`);
  if (tokens.density) lines.push(`Luft mellan delarna: ${DENSITY_WORDS[tokens.density]}`);
  if (tokens.motion !== DEFAULT_SKETCH_TOKENS.motion) lines.push(`Rörelse: ${MOTION_WORDS[tokens.motion]}`);
  return lines;
}

/** Swedish name of an effect, for sentences. */
export function effectLabel(id: keyof typeof SKETCH_EFFECTS): string {
  return SKETCH_EFFECTS[id].label;
}
