/**
 * Palette math shared by the color clusters (`theme-presets.ts`) and the looks
 * (`design-looks.ts`). A leaf module on purpose: both owners build their
 * light/dark surfaces from the same formula, and neither may import the other's
 * values without creating a cycle.
 */

export interface ThemeColors {
  primary: string;
  secondary: string;
  accent: string;
}

/** Full surface palette for one cluster or look in one color mode. */
export interface ThemePalette {
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  border: string;
  ring: string;
}

export type ThemeColorMode = "light" | "dark";

/**
 * Brand colors plus the hue used to tint the neutrals.
 *
 * `onPrimary` / `onAccent` are explicit rather than derived: a near-white
 * foreground works on a primary at lightness 0.45 but fails WCAG at 0.70, and
 * getting that wrong ships unreadable buttons.
 *
 * `neutralChroma` scales how much of the hue the neutrals carry. `1` is the
 * cluster default; `0` gives the pure grey of shadcn's `neutral` base color.
 */
export interface ThemePaletteSeed {
  hue: number;
  colors: ThemeColors;
  onPrimary: "light" | "dark";
  onAccent: "light" | "dark";
  neutralChroma?: number;
}

/** Trim float noise so `0.02 * 1.4` prints as `0.028`, not `0.027999…`. */
function chroma(value: number, scale: number): number {
  return Number((value * scale).toFixed(4));
}

export function buildThemePalette(seed: ThemePaletteSeed, mode: ThemeColorMode): ThemePalette {
  const { hue, colors } = seed;
  const scale = seed.neutralChroma ?? 1;
  // Lightness stays a string so the 13 original clusters keep their exact
  // persisted literals (`0.20`, not `0.2`).
  const tint = (lightness: string, baseChroma: number) =>
    `oklch(${lightness} ${chroma(baseChroma, scale)} ${hue})`;
  const ink = mode === "light" ? tint("0.22", 0.02) : tint("0.96", 0.01);
  const paper = mode === "light" ? tint("0.99", 0.004) : tint("0.17", 0.02);
  const lightInk = tint("0.99", 0.005);
  const darkInk = tint("0.20", 0.03);

  return {
    background: paper,
    foreground: ink,
    card: mode === "light" ? `oklch(1 0 0)` : tint("0.21", 0.02),
    cardForeground: ink,
    primary: colors.primary,
    primaryForeground: seed.onPrimary === "light" ? lightInk : darkInk,
    secondary: colors.secondary,
    secondaryForeground: mode === "light" ? tint("0.22", 0.02) : darkInk,
    muted: mode === "light" ? tint("0.96", 0.008) : tint("0.25", 0.02),
    mutedForeground: mode === "light" ? tint("0.52", 0.02) : tint("0.72", 0.02),
    accent: colors.accent,
    accentForeground: seed.onAccent === "light" ? lightInk : darkInk,
    border: mode === "light" ? tint("0.91", 0.01) : tint("0.30", 0.02),
    ring: colors.primary,
  };
}
