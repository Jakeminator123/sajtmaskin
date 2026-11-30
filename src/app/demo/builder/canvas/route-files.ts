import {
  extractAppRoutePathsFromFilePaths,
  normalizeRoutePath,
} from "@/lib/gen/route-plan/path-utils";
import { routePatternToRegex } from "@/lib/gen/route-plan/route-matchers";
import { routePathToPageFilePath } from "@/lib/gen/stream/finalize-preflight/shell-pages";

type RouteFile =
  { source: "scaffold" | "suggested"; path: string } | { source: "ambiguous"; paths: string[] };

function publicAppPageRoute(path: string): string | undefined {
  const appPagePattern = /^(?:\/+)?(?:src\/)?app\/(?:[^/]+\/)*page\.(?:tsx?|jsx?)$/;
  if (!appPagePattern.test(path)) return undefined;
  // Private folders, slots and interceptors don't own a canonical page URL.
  if (path.split("/").some((part) => /^(_|@|\(\.{1,3}\))/.test(part))) return undefined;
  return extractAppRoutePathsFromFilePaths([path])[0];
}

export function projectRouteFiles(
  routes: readonly { path: string }[],
  scaffoldFiles: readonly { path: string }[],
): Record<string, RouteFile> {
  const pages = scaffoldFiles.flatMap(({ path }) => {
    const route = publicAppPageRoute(path);
    return route ? [{ path, route, matcher: routePatternToRegex(route) }] : [];
  });

  return Object.fromEntries(
    routes.map(({ path }) => {
      const normalized = normalizeRoutePath(path);
      const exact = pages.filter(({ route }) => route === normalized);
      const dynamic = normalized.includes("[");
      const shape = routePatternToRegex(normalized).source;
      const matches = exact.length
        ? exact
        : pages.filter(({ matcher }) =>
            dynamic ? matcher.source === shape : matcher.test(normalized),
          );
      const file: RouteFile =
        matches.length > 1
          ? { source: "ambiguous", paths: matches.map((match) => match.path) }
          : matches[0]
            ? { source: "scaffold", path: matches[0].path }
            : { source: "suggested", path: routePathToPageFilePath(normalized) };
      return [path, file];
    }),
  );
}
