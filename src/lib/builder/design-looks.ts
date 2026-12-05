/**
 * Looks — färdiga utseenden i Byggvals "Sidans utseende".
 *
 * Ett look är en shadcn-preset i Sajtmaskins tappning: en av de åtta shadcn-
 * stilarna (Vega, Nova, Maia, Lyra, Mira, Luma, Sera, Rhea) + en basfärg för
 * neutralerna + ett typsnittspar + varumärkesfärger. Färgklustren i
 * `theme-presets.ts` äger fortfarande "bara färg"; ett look äger hela uttrycket
 * (färg, radie, typsnitt och stilens täthet/kanter/skuggor).
 *
 * Tre avgränsningar som är medvetna:
 *
 * - Stilen översätts till **tokens och promptdirektiv**. Komponentkällan byts
 *   inte: `components.json` ligger kvar på `radix-vega`, så ett look kan aldrig
 *   ge komponenter som saknas i gästimagen.
 * - Typsnitten måste finnas i `GOOGLE_FONT_REGISTRY` (next/font/google). Inga nya
 *   nätverksberoenden; `design-looks.test.ts` låser det.
 * - Värdena är Sajtmaskins översättning av shadcns egna stilbeskrivningar till
 *   tokens. Luma ("rounded geometry, soft elevation, breathable layouts"), Sera
 *   ("square corners, uppercase tracking, underlined controls, serif headings")
 *   och Rhea ("a more compact Luma") följer changeloggen 2026-03/04/05; Vega,
 *   Nova, Maia, Lyra och Mira följer stilväljarens korta beskrivningar. Exakta
 *   radie- och färgvärden är INTE avkodade med `shadcn preset decode`, som
 *   kräver nät. Paletterna byggs med samma formel som färgklustren och
 *   kontrastlåses av testet.
 *
 * Ett look-id färdas i samma fält som färgvalet (`designTheme` /
 * `designThemePreset`), så brief, chattmetadata och prompt redan bär det.
 */

import {
  buildThemePalette,
  type ThemeColors,
  type ThemePalette,
  type ThemePaletteSeed,
} from "./theme-palette";

export type ShadcnStyleId =
  | "vega"
  | "nova"
  | "maia"
  | "lyra"
  | "mira"
  | "luma"
  | "sera"
  | "rhea";

export interface ShadcnStyle {
  /** shadcn's own style name, as shown on ui.shadcn.com/create. */
  label: string;
  /** Short Swedish description for the card caption. */
  summary: string;
  /** `--radius` for the generated `app/globals.css`. */
  radius: string;
  /** English prompt directives; the model reads these, the user never does. */
  density: string;
  surfaces: string;
  typeScale: string;
}

export const SHADCN_STYLES: Record<ShadcnStyleId, ShadcnStyle> = {
  vega: {
    label: "Vega",
    summary: "Klassisk shadcn",
    radius: "0.625rem",
    density: "Balanced default spacing: sections `py-16 md:py-24`, cards `p-6`, controls `h-9`/`h-10`.",
    surfaces: "1px `border-border` on cards and inputs, `shadow-sm` at most.",
    typeScale: "Sans headings in `font-semibold tracking-tight`, body `text-base`.",
  },
  nova: {
    label: "Nova",
    summary: "Kompakt",
    radius: "0.5rem",
    density: "Compact: sections `py-12 md:py-16`, cards `p-4`, controls `h-8`/`h-9`, gaps one step tighter than the default.",
    surfaces: "1px borders, no shadow on resting cards.",
    typeScale: "Sans headings in `font-semibold tracking-tight`, body `text-sm md:text-base`.",
  },
  maia: {
    label: "Maia",
    summary: "Mjuk och rundad",
    radius: "1rem",
    density: "Generous: sections `py-20 md:py-28`, cards `p-6 md:p-8`, controls `h-10`/`h-11` with `rounded-full` buttons.",
    surfaces: "Soft: barely visible borders (`border-border/60`), tinted `bg-muted` panels instead of hard outlines, `shadow-sm` on raised cards.",
    typeScale: "Friendly headings in `font-semibold`, body `text-base leading-relaxed`.",
  },
  lyra: {
    label: "Lyra",
    summary: "Kantig och skarp",
    radius: "0rem",
    density: "Balanced and grid-aligned: sections `py-16 md:py-24`, cards `p-5`, a visible column grid.",
    surfaces: "Boxy and sharp: square corners everywhere (`rounded-none`), solid 1px `border-border` rules, no shadows, no blur.",
    typeScale: "Monospace headings and `uppercase tracking-wide text-xs` labels, sans body `text-base`.",
  },
  mira: {
    label: "Mira",
    summary: "Tät, för mycket innehåll",
    radius: "0.375rem",
    density: "Dense: sections `py-10 md:py-14`, cards `p-3 md:p-4`, controls `h-8`, lists and tables with tight rows.",
    surfaces: "Hairline 1px borders separate everything; no shadows.",
    typeScale: "Sans headings in `font-medium`, body `text-sm`, figures in `tabular-nums`.",
  },
  luma: {
    label: "Luma",
    summary: "Luftig med mjuka skuggor",
    radius: "1.25rem",
    density: "Airy: sections `py-20 md:py-32`, cards `p-6 md:p-8`, generous gaps (`gap-8` and up).",
    surfaces: "Luminous layered surfaces: cards lifted by soft, wide shadows (`shadow-lg shadow-black/5`), minimal borders (`border-border/50`).",
    typeScale: "Large headings in `font-medium tracking-tight`, body `text-base md:text-lg leading-relaxed`.",
  },
  sera: {
    label: "Sera",
    summary: "Redaktionell och typografisk",
    radius: "0rem",
    density: "Editorial whitespace: sections `py-20 md:py-28`, long-form measure `max-w-prose`, asymmetric columns rather than card grids.",
    surfaces: "Print-like and square: `rounded-none` everywhere, hairline rules (`border-t border-border`) between sections, flat cards, no shadows. Inputs and text links are underlined (`border-b`) rather than boxed.",
    typeScale: "Serif headings at large sizes (`text-4xl md:text-6xl leading-[1.05]`), small headings and eyebrows in `uppercase tracking-widest text-xs`, sans body `text-base md:text-lg leading-relaxed`.",
  },
  rhea: {
    label: "Rhea",
    summary: "Mjuk men kompakt",
    radius: "0.875rem",
    density: "Compact but soft: sections `py-12 md:py-20`, cards `p-4 md:p-5`, controls `h-9`.",
    surfaces: "Soft layered cards with `shadow-md shadow-black/5` and minimal borders — Luma's softness at tighter spacing.",
    typeScale: "Sans headings in `font-semibold tracking-tight`, body `text-sm md:text-base`.",
  },
};

/** shadcn's nine base colors: which hue the neutrals lean toward, and how much. */
export type LookBaseColor =
  | "neutral"
  | "stone"
  | "zinc"
  | "slate"
  | "gray"
  | "mauve"
  | "olive"
  | "mist"
  | "taupe";

export const LOOK_BASE_COLORS: Record<LookBaseColor, { hue: number; neutralChroma: number }> = {
  neutral: { hue: 0, neutralChroma: 0 },
  stone: { hue: 60, neutralChroma: 0.8 },
  zinc: { hue: 286, neutralChroma: 0.5 },
  slate: { hue: 257, neutralChroma: 1.4 },
  gray: { hue: 265, neutralChroma: 0.8 },
  mauve: { hue: 320, neutralChroma: 1.2 },
  olive: { hue: 110, neutralChroma: 1.2 },
  mist: { hue: 215, neutralChroma: 1.2 },
  taupe: { hue: 45, neutralChroma: 1.2 },
};

export interface LookFontPair {
  /** Display names from `GOOGLE_FONT_REGISTRY`. */
  heading: string;
  body: string;
}

interface DesignLookDefinition {
  /** Swedish mood name — the card title. */
  label: string;
  style: ShadcnStyleId;
  baseColor: LookBaseColor;
  fonts: LookFontPair;
  /**
   * Mode-agnostic brand colors, like the color clusters: follow-ups lock these
   * three without knowing the color mode, so they must work on both surfaces.
   */
  colors: ThemeColors;
  onPrimary: "light" | "dark";
  onAccent: "light" | "dark";
}

/**
 * The first eight are one canonical look per shadcn style; the last four are
 * combinations aimed at the small businesses Sajtmaskin builds for.
 */
const LOOK_DEFINITIONS = {
  "look-vega": {
    label: "Klassisk & pålitlig",
    style: "vega",
    baseColor: "slate",
    fonts: { heading: "Inter", body: "Inter" },
    colors: {
      primary: "oklch(0.46 0.16 262)",
      secondary: "oklch(0.70 0.08 250)",
      accent: "oklch(0.78 0.10 230)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-nova": {
    label: "Kompakt & modern",
    style: "nova",
    baseColor: "zinc",
    fonts: { heading: "Geist", body: "Geist" },
    colors: {
      primary: "oklch(0.50 0.20 290)",
      secondary: "oklch(0.70 0.11 300)",
      accent: "oklch(0.78 0.11 320)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-maia": {
    label: "Mjuk & rundad",
    style: "maia",
    baseColor: "taupe",
    fonts: { heading: "Plus Jakarta Sans", body: "Nunito Sans" },
    colors: {
      primary: "oklch(0.50 0.16 20)",
      secondary: "oklch(0.72 0.10 40)",
      accent: "oklch(0.80 0.10 70)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-lyra": {
    label: "Kantig & grafisk",
    style: "lyra",
    baseColor: "neutral",
    fonts: { heading: "JetBrains Mono", body: "Inter" },
    colors: {
      primary: "oklch(0.45 0.015 260)",
      secondary: "oklch(0.70 0.01 260)",
      accent: "oklch(0.80 0.14 85)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-mira": {
    label: "Tät & saklig",
    style: "mira",
    baseColor: "gray",
    fonts: { heading: "IBM Plex Sans", body: "IBM Plex Sans" },
    colors: {
      primary: "oklch(0.48 0.09 195)",
      secondary: "oklch(0.70 0.07 200)",
      accent: "oklch(0.78 0.10 170)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-luma": {
    label: "Luftig & ljus",
    style: "luma",
    baseColor: "mist",
    fonts: { heading: "Outfit", body: "DM Sans" },
    colors: {
      primary: "oklch(0.50 0.13 240)",
      secondary: "oklch(0.74 0.08 215)",
      accent: "oklch(0.82 0.09 190)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-sera": {
    label: "Redaktionell & elegant",
    style: "sera",
    baseColor: "stone",
    fonts: { heading: "Playfair Display", body: "Inter" },
    colors: {
      primary: "oklch(0.48 0.13 40)",
      secondary: "oklch(0.72 0.06 60)",
      accent: "oklch(0.80 0.09 85)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-rhea": {
    label: "Mjuk & kompakt",
    style: "rhea",
    baseColor: "olive",
    fonts: { heading: "Manrope", body: "Inter" },
    colors: {
      primary: "oklch(0.46 0.10 140)",
      secondary: "oklch(0.72 0.08 125)",
      accent: "oklch(0.82 0.11 100)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-sera-bistro": {
    label: "Krog & bistro",
    style: "sera",
    baseColor: "olive",
    fonts: { heading: "Lora", body: "DM Sans" },
    colors: {
      primary: "oklch(0.40 0.08 150)",
      secondary: "oklch(0.72 0.07 110)",
      accent: "oklch(0.78 0.12 70)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-maia-bageri": {
    label: "Bageri & kafé",
    style: "maia",
    baseColor: "taupe",
    fonts: { heading: "DM Serif Display", body: "DM Sans" },
    colors: {
      primary: "oklch(0.70 0.14 65)",
      secondary: "oklch(0.74 0.08 50)",
      accent: "oklch(0.84 0.09 90)",
    },
    onPrimary: "dark",
    onAccent: "dark",
  },
  "look-luma-salong": {
    label: "Salong & skönhet",
    style: "luma",
    baseColor: "mauve",
    fonts: { heading: "Cormorant Garamond", body: "Outfit" },
    colors: {
      primary: "oklch(0.46 0.13 340)",
      secondary: "oklch(0.74 0.07 330)",
      accent: "oklch(0.84 0.06 20)",
    },
    onPrimary: "light",
    onAccent: "dark",
  },
  "look-nova-neon": {
    label: "Teknisk & neon",
    style: "nova",
    baseColor: "slate",
    fonts: { heading: "Space Grotesk", body: "Inter" },
    colors: {
      primary: "oklch(0.74 0.14 215)",
      secondary: "oklch(0.70 0.12 285)",
      accent: "oklch(0.82 0.13 180)",
    },
    onPrimary: "dark",
    onAccent: "dark",
  },
} satisfies Record<`look-${string}`, DesignLookDefinition>;

export type DesignLookId = keyof typeof LOOK_DEFINITIONS;

/** Card order in the panel: the eight styles first, then the trade combinations. */
export const DESIGN_LOOK_IDS = Object.keys(LOOK_DEFINITIONS) as DesignLookId[];

export interface DesignLook extends DesignLookDefinition {
  id: DesignLookId;
  radius: string;
  light: ThemePalette;
  dark: ThemePalette;
}

function buildLook(id: DesignLookId): DesignLook {
  const definition: DesignLookDefinition = LOOK_DEFINITIONS[id];
  const base = LOOK_BASE_COLORS[definition.baseColor];
  const seed: ThemePaletteSeed = {
    hue: base.hue,
    neutralChroma: base.neutralChroma,
    colors: definition.colors,
    onPrimary: definition.onPrimary,
    onAccent: definition.onAccent,
  };
  return {
    ...definition,
    id,
    radius: SHADCN_STYLES[definition.style].radius,
    light: buildThemePalette(seed, "light"),
    dark: buildThemePalette(seed, "dark"),
  };
}

export const DESIGN_LOOKS: Record<DesignLookId, DesignLook> = Object.fromEntries(
  DESIGN_LOOK_IDS.map((id) => [id, buildLook(id)]),
) as Record<DesignLookId, DesignLook>;

export function isDesignLookId(value: unknown): value is DesignLookId {
  return typeof value === "string" && Object.hasOwn(LOOK_DEFINITIONS, value);
}

/** The look behind a `designTheme` value, or `null` for a color cluster, Auto or junk. */
export function getDesignLook(value: string | null | undefined): DesignLook | null {
  const id = String(value ?? "").trim().toLowerCase();
  return isDesignLookId(id) ? DESIGN_LOOKS[id] : null;
}

/** "Sera · stone · Playfair Display + Inter" — the card's second line and the brief line. */
export function describeDesignLook(look: DesignLook): string {
  const fonts =
    look.fonts.heading === look.fonts.body
      ? look.fonts.heading
      : `${look.fonts.heading} + ${look.fonts.body}`;
  return `${SHADCN_STYLES[look.style].label} · ${look.baseColor} · ${fonts}`;
}
