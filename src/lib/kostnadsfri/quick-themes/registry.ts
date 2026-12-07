import bygg from "./themes/bygg";
import fastighet from "./themes/fastighet";
import handel from "./themes/handel";
import industri from "./themes/industri";
import it from "./themes/it";
import kreativ from "./themes/kreativ";
import mat from "./themes/mat";
import natur from "./themes/natur";
import original from "./themes/original";
import radgivning from "./themes/radgivning";
import service from "./themes/service";
import transport from "./themes/transport";
import utbildning from "./themes/utbildning";
import vard from "./themes/vard";
import type { QuickThemeDefinition } from "./types";

/**
 * Den enda listan över teman. Ordningen är branschreglernas prioritet:
 * «IT – Infrastruktur/Säkerhet» är IT före bevakning, «Fastighetsservice/Städ»
 * är service före fastigheter och «VVS/Energi» är bygg före energi.
 * `original` saknar regel och är reserven. Ta aldrig bort eller döp om ett id:
 * sparade förslag använder dem.
 */
export const QUICK_THEME_REGISTRY = [
  it, radgivning, service, fastighet, natur, bygg, handel, transport, mat, vard, utbildning, kreativ, industri, original,
] as const;

export type QuickThemeId = (typeof QUICK_THEME_REGISTRY)[number]["id"];
export type QuickTheme = QuickThemeDefinition<QuickThemeId>;

export const QUICK_THEME_IDS: readonly QuickThemeId[] = QUICK_THEME_REGISTRY.map((theme) => theme.id).sort();

export const QUICK_THEMES = Object.fromEntries(
  QUICK_THEME_REGISTRY.map((theme) => [theme.id, theme]),
) as Readonly<Record<QuickThemeId, QuickTheme>>;

export function isQuickThemeId(value: unknown): value is QuickThemeId {
  return typeof value === "string" && Object.hasOwn(QUICK_THEMES, value);
}
