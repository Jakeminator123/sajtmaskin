/**
 * Where a look (`src/lib/builder/design-looks.ts`) meets a scaffold variant.
 *
 * Two directions:
 *
 * - **Variant inherits a look** (`lookId` in the variant JSON). The look fills
 *   the theme tokens the variant does not define, so a variant can be authored
 *   as "this look plus a few overrides" and never ships half a palette. The
 *   variant's own tokens always win.
 * - **User picks a look** over a variant. The variant's prose may name its own
 *   typefaces ("DM Serif Display headlines…"); those lines are dropped so the
 *   prompt never argues for two font pairs.
 */

import type { DesignLook } from "@/lib/builder/design-looks";
import { contrastRatio, parseCssColor } from "@/lib/gen/autofix/rules/color-contrast";
import type { FontPairing, ScaffoldVariant, ScaffoldVariantThemeTokens } from "./types";

/** Surface token → the text token that must stay readable on it. */
const SURFACE_TEXT_PAIRS = [
  ["background", "foreground"],
  ["card", "cardForeground"],
  ["primary", "primaryForeground"],
  ["secondary", "secondaryForeground"],
  ["accent", "accentForeground"],
] as const satisfies ReadonlyArray<
  readonly [keyof ScaffoldVariantThemeTokens, keyof ScaffoldVariantThemeTokens]
>;

function readableInk(surface: string, look: DesignLook): string | null {
  const parsed = parseCssColor(surface);
  if (!parsed) return null;
  // The look's two inks: dark text from the light palette, light text from the dark one.
  const candidates = [look.light.foreground, look.dark.foreground];
  let best: { ink: string; ratio: number } | null = null;
  for (const ink of candidates) {
    const inkColor = parseCssColor(ink);
    if (!inkColor) continue;
    const ratio = contrastRatio(inkColor, parsed);
    if (!best || ratio > best.ratio) best = { ink, ratio };
  }
  return best?.ink ?? null;
}

/**
 * Complete a variant's theme tokens from its look.
 *
 * A text token is only inherited as-is when the variant also inherits the
 * surface under it. If the variant overrides the surface (its own `primary`,
 * say) without naming the text color, the look's text color was tuned for a
 * different surface — so the more readable of the look's two inks is chosen
 * against the variant's actual surface instead.
 */
export function inheritLookThemeTokens(
  own: ScaffoldVariantThemeTokens | undefined,
  look: DesignLook,
  colorMode: ScaffoldVariant["colorMode"],
): ScaffoldVariantThemeTokens {
  const palette = colorMode === "dark" ? look.dark : look.light;
  const merged: ScaffoldVariantThemeTokens = { ...palette, radius: look.radius, ...own };
  for (const [surface, text] of SURFACE_TEXT_PAIRS) {
    const ownSurface = own?.[surface];
    if (!ownSurface || own?.[text]) continue;
    const ink = readableInk(ownSurface, look);
    if (ink) merged[text] = ink;
  }
  if (own?.primary && !own.ring) merged.ring = own.primary;
  return merged;
}

/**
 * True when a line of variant prose names a typeface the picked look replaces.
 * Typeface names are ASCII product names in curated English prose, so plain
 * `\b` boundaries are correct here.
 */
export function namesReplacedTypeface(
  line: string,
  variantPairings: ReadonlyArray<FontPairing>,
  lookFonts: FontPairing,
): boolean {
  const kept = new Set([lookFonts.heading, lookFonts.body]);
  return variantPairings
    .flatMap((pair) => [pair.heading, pair.body])
    .filter((name) => !kept.has(name))
    .some((name) => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(line));
}
