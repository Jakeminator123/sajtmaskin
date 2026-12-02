import type { CodeFile } from "@/lib/gen/parser";
import { normalizeRoutePath, type RoutePlan } from "@/lib/gen/route-plan";
import { findAppRouterPageFiles } from "@/lib/gen/route-plan/path-utils";
import type { BuildSpec } from "@/lib/gen/build-spec";
import { inferCodeFenceLanguage, looksLikeEmptyPage } from "./file-heuristics";
import { resolveMissingHomeRoutePath } from "./home-route-analysis";
import { buildPortableShellPageContent, buildShellPageContent, routePathToPageFilePath } from "./shell-pages";

export function ensureDeferredRouteShells(params: {
  files: CodeFile[];
  routePlan: RoutePlan | null | undefined;
  buildSpec: BuildSpec | null | undefined;
}): { files: CodeFile[]; addedPaths: string[]; preservedRealPaths: string[] } {
  const { files, routePlan, buildSpec } = params;
  if (!routePlan || !buildSpec) return { files, addedPaths: [], preservedRealPaths: [] };
  const realization = buildSpec.routeRealization ?? {
    mode: "full" as const,
    primaryRoutePath: routePlan.routes.find((route) => route.required)?.path ?? routePlan.routes[0]?.path ?? "/",
    fullRoutePaths: routePlan.routes.map((route) => route.path),
    shellRoutePaths: [],
  };

  // Post-derive view of effective-init: shell routes only get materialized
  // by build-spec when the original derive call was effective-init. Different
  // invariant than `isEffectiveInit({ generationMode, isFirstCodeGeneration })`
  // — do NOT swap for that helper here.
  const effectiveInit =
    buildSpec.generationMode === "init" ||
    realization.shellRoutePaths.length > 0;

  if (
    !effectiveInit ||
    realization.mode !== "primary-full-with-shells" ||
    realization.shellRoutePaths.length === 0
  ) {
    return { files, addedPaths: [], preservedRealPaths: [] };
  }

  const nextFiles = [...files];
  const defaultEntry = resolveMissingHomeRoutePath(files);
  const appDirectory = defaultEntry.slice(0, defaultEntry.lastIndexOf("/"));
  const extension = defaultEntry.endsWith(".jsx") ? ".jsx" : ".tsx";
  const addedPaths: string[] = [];
  const preservedRealPaths: string[] = [];

  for (const shellPath of realization.shellRoutePaths) {
    const route = routePlan.routes.find((candidate) => normalizeRoutePath(candidate.path) === shellPath);
    if (!route) continue;
    const scaffoldPath = routePathToPageFilePath(shellPath);
    const physicalRoute = scaffoldPath.slice("app".length).replace(/\/page\.tsx$/, "") || "/";
    const authored = findAppRouterPageFiles(nextFiles, shellPath);
    const existing = authored.length > 0 || physicalRoute === shellPath
      ? authored
      : findAppRouterPageFiles(nextFiles, physicalRoute);
    const [page] = existing;
    // Replace only a single rendered-empty placeholder. Real pages and
    // ambiguous entries keep their bytes.
    if (page && (existing.length > 1 || !looksLikeEmptyPage(page.content))) {
      preservedRealPaths.push(shellPath);
      continue;
    }
    const path = page?.path ?? scaffoldPath
      .replace(/^app\//, `${appDirectory}/`)
      .replace(/\.tsx$/, extension);
    const replacement = {
      ...page,
      path,
      content: path.endsWith(".tsx") ? buildShellPageContent(route) : buildPortableShellPageContent(route),
      language: inferCodeFenceLanguage(path),
    };
    if (page) {
      nextFiles[nextFiles.indexOf(page)] = replacement;
    } else {
      nextFiles.push(replacement);
    }
    addedPaths.push(shellPath);
  }

  if (addedPaths.length === 0) {
    return { files, addedPaths: [], preservedRealPaths };
  }
  return { files: nextFiles, addedPaths, preservedRealPaths };
}
