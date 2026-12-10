/**
 * Alina's view of the first build's suggested pages (ägarbeslut 2026-12-10).
 * The website's first build makes one page and saves the other planned pages
 * as suggestions on the chat's orchestration snapshot. This block lets Alina
 * offer them and start one with `start_build`, using the order next to each.
 */
import { extractAppRoutePathsFromFilePaths, normalizeRoutePath } from "@/lib/gen/route-plan/path-utils";
import { readSuggestedPages, suggestedPageBuildPrompt } from "@/lib/gen/route-plan/page-suggestions";
import { swedishRouteName } from "@/lib/gen/route-plan/swedish-route-names";

/** Route paths of the version's page files; empty when the files cannot be read. */
export function routePathsFromFilesJson(filesJson: unknown): string[] {
  if (typeof filesJson !== "string" || !filesJson) return [];
  try {
    const files = JSON.parse(filesJson) as unknown;
    if (!Array.isArray(files)) return [];
    const paths = files.flatMap((file) =>
      file && typeof file === "object" && typeof (file as { path?: unknown }).path === "string"
        ? [(file as { path: string }).path]
        : []);
    return extractAppRoutePathsFromFilePaths(paths);
  } catch {
    return [];
  }
}

/**
 * System message for Alina, or `null` when the chat has no open suggestions.
 * A suggestion whose page the site already has is left out.
 */
export function buildSuggestedPagesContext(
  snapshot: unknown,
  existingRoutePaths: readonly string[],
): string | null {
  const record = snapshot && typeof snapshot === "object" ? (snapshot as Record<string, unknown>) : null;
  const existing = new Set(existingRoutePaths.map((path) => normalizeRoutePath(path)));
  // Alina speaks Swedish with the customer: a keyword guess's English name
  // (saved before names were said in Swedish) is said in Swedish here too.
  const open = readSuggestedPages(record?.suggestedPages)
    .filter(({ path }) => !existing.has(path))
    .map((page) => ({ ...page, name: swedishRouteName(page.name) }));
  if (open.length === 0) return null;
  const data = open.map((page) => ({
    name: page.name,
    path: page.path,
    summary: page.summary,
    order: suggestedPageBuildPrompt(page),
  }));
  return "Sidförslag från sajtens första bygge (data). Första bygget gjorde en sida; de här sidorna planerades och ligger nu som korta avsnitt på startsidan. " +
    "Erbjud dem när kunden vill bygga vidare eller frågar vad som går att lägga till. Ska en av dem byggas: föreslå start_build med fältet order som prompt, en sida per bygge. " +
    "Säg aldrig att en föreslagen sida redan finns. " + JSON.stringify(data);
}
