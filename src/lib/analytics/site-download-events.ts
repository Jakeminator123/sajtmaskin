/**
 * Nedladdningar som händelser i `page_views` (H17, ägarbeslut S1 2026-12-06).
 *
 * Samma mönster som kostnadsfri-flödets syntetiska sökvägar
 * (`src/lib/kostnadsfri/analytics-paths.ts`): servern skriver en rad med en
 * reserverad sökväg, så att `/admin` kan räkna nedladdningar utan en ny tabell.
 * Webbläsarens sidvisningsbeacon (`POST /api/analytics`) får aldrig skriva dem,
 * annars kan vem som helst blåsa upp talen.
 *
 * Inga Node- eller serverberoenden: säker att importera överallt.
 */

export type SiteDownloadKind = "zip" | "github";

export const SITE_DOWNLOAD_PATH_PREFIX = "/nedladdning";

export const SITE_DOWNLOAD_EVENT_PATHS: Readonly<Record<SiteDownloadKind, string>> = {
  zip: `${SITE_DOWNLOAD_PATH_PREFIX}/zip`,
  github: `${SITE_DOWNLOAD_PATH_PREFIX}/github`,
};

/**
 * Snabbdemons HTML-nedladdning i kostnadsfri-flödet loggas redan som
 * `/kostnadsfri/<slug>/nedladdning` (server-only enligt
 * `isServerOnlyKostnadsfriPath`). Postgres-regex med exakt ett slugsegment,
 * samma form som `parseKostnadsfriAnalyticsPath` godtar som händelse; djupare
 * sökvägar kan skrivas av webbläsaren och räknas därför inte.
 */
export const QUICK_DEMO_DOWNLOAD_PATH_PATTERN = "^/kostnadsfri/[^/]+/nedladdning$";

/** Reserverad för servern: hela `/nedladdning`-trädet, inte bara de två räknade sökvägarna. */
export function isReservedSiteDownloadPath(path: string): boolean {
  return path === SITE_DOWNLOAD_PATH_PREFIX || path.startsWith(`${SITE_DOWNLOAD_PATH_PREFIX}/`);
}
