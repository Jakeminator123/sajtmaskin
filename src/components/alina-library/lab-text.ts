/**
 * Swedish copy and small formatting helpers for the library lab
 * (`/admin/alina-bibliotek`). Visible text lives here so the components stay
 * about layout, and so the tone stays the same everywhere.
 */

import type {
  LibraryCompatibility,
  LibraryDirectiveAction,
  LibraryLane,
} from "@/lib/alina-library/contract";
import type {
  LibrarySketch,
  SketchDensity,
  SketchMotionLevel,
  SketchRadius,
} from "@/lib/alina-library/sketch/model";
import { SKETCH_SITE_ROUTE } from "@/lib/alina-library/sketch/model";

export const LANE_LABEL: Record<LibraryLane, string> = {
  fast: "Snabb",
  balanced: "Mellan",
  strong: "Stark",
};

export const LANE_HINT: Record<LibraryLane, string> = {
  fast: "Svarar fortast och letar kortare.",
  balanced: "Standard: letar ordentligt utan att dröja.",
  strong: "Letar grundligast. Tar längre tid och kostar mer.",
};

export const COMPATIBILITY_LABEL: Record<LibraryCompatibility, string> = {
  candidate: "Passar direkt",
  "needs-adaptation": "Behöver anpassas",
  incompatible: "Passar inte",
  unknown: "Okänt",
};

const REGISTRY_TYPE_LABEL: Record<string, string> = {
  "registry:block": "Färdig sektion",
  "registry:component": "Komponent",
  "registry:ui": "Grundkomponent",
  "registry:example": "Exempel",
  "registry:hook": "Hjälpfunktion",
  "registry:lib": "Hjälpkod",
  "registry:page": "Hel sida",
  "registry:theme": "Tema",
  "registry:style": "Stil",
};

/** Plain Swedish for a registry item type; unknown types pass through. */
export function registryTypeLabel(type: string | null): string {
  if (!type) return "Okänd";
  return REGISTRY_TYPE_LABEL[type] ?? type;
}

export const DIRECTIVE_ACTION_LABEL: Record<LibraryDirectiveAction, string> = {
  add: "Lägg till",
  replace: "Byt ut",
  restyle: "Ändra utseendet",
  effect: "Lägg på effekt",
  capability: "Lägg till funktion",
};

export const RADIUS_LABEL: Record<SketchRadius, string> = {
  none: "Raka",
  sm: "Små",
  md: "Mellan",
  lg: "Stora",
  xl: "Runda",
};

/** Corner radius in px for the little radius glyphs. */
export const RADIUS_PX: Record<SketchRadius, number> = { none: 0, sm: 3, md: 6, lg: 9, xl: 14 };

export const DENSITY_LABEL: Record<SketchDensity, string> = {
  compact: "Tät",
  regular: "Normal",
  airy: "Luftig",
};

export const MOTION_LABEL: Record<SketchMotionLevel, string> = {
  off: "Av",
  minimal: "Lugn",
  moderate: "Lagom",
  lively: "Livlig",
};

export const STARTER_PROMPTS = [
  "Föreslå en hero med rörelse för en frisör",
  "Hitta ett diagram som jämför tre priser",
  "Lägg en bokningsdialog i kontaktsektionen",
  "Vilka effekter passar en lugn konsultsajt?",
] as const;

/**
 * Typefaces offered in the style panel. Display names from the builder's font
 * registry (`GOOGLE_FONT_REGISTRY`), the pairs the design looks already use.
 */
export const HEADING_FONTS = [
  "Inter",
  "Geist",
  "Space Grotesk",
  "Manrope",
  "Outfit",
  "Plus Jakarta Sans",
  "IBM Plex Sans",
  "Playfair Display",
  "Lora",
  "DM Serif Display",
  "Cormorant Garamond",
] as const;

export const BODY_FONTS = ["Inter", "Geist", "DM Sans", "Nunito Sans", "IBM Plex Sans", "Outfit"] as const;

/** A few calm colours for quick picks in the style panel and the overlay. */
export const COLOR_SWATCHES = ["#2563eb", "#0f766e", "#b45309", "#be123c", "#7c3aed", "#18181b", "#f5f1e8"] as const;

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "–";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toLocaleString("sv-SE", { maximumFractionDigits: kb < 10 ? 1 : 0 })} kB`;
  return `${(kb / 1024).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} MB`;
}

export function formatCount(n: number): string {
  return n.toLocaleString("sv-SE");
}

/** "1 fil" / "3 filer" style plurals. */
export function plural(n: number, one: string, many: string): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** The page's title as the customer named it, or the path. */
export function routeLabel(sketch: LibrarySketch, route: string): string {
  if (route === SKETCH_SITE_ROUTE) return "Hela sajten";
  return sketch.routes.find((r) => r.path === route)?.title ?? route;
}

/** Shown while Alina answers: the sketch is hers until she is done. */
export const SKETCH_LOCKED_TEXT = "Alina arbetar med skissen. Du kan ändra igen när hon är klar.";

/** Text that goes into the composer when you ask Alina about one part. */
export function askAboutPartPrefix(title: string, id: string): string {
  return `Om delen «${title}» (${id}): `;
}
