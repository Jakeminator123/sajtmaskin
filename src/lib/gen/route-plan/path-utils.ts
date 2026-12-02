export function normalizeRoutePath(value: string): string {
  if (!value) return "/";
  const trimmed = value.trim();
  if (trimmed === "/") return "/";
  const withLeadingSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const normalizedSegments = withLeadingSlash
    .replace(/\/{2,}/g, "/")
    .split("/")
    .map((segment) => {
      if (!segment.startsWith(":")) return segment;
      const paramName = segment.slice(1).trim();
      return paramName ? `[${paramName}]` : segment;
    })
    .join("/");
  return normalizedSegments.replace(/\/$/, "") || "/";
}

export function resolveAppRouterRoot(files: readonly { path: string }[]): "app" | "src/app" {
  const paths = files.map(({ path }) => path.replace(/\\/g, "/"));
  // Next prefers the root app directory when both directories exist.
  if (paths.some((path) => path.startsWith("app/"))) return "app";
  return paths.some((path) => path.startsWith("src/app/")) ? "src/app" : "app";
}

function appRouteFromSegments(parts: string[]): string {
  const segments = parts.filter(Boolean).filter((part) => !(part.startsWith("(") && part.endsWith(")")));
  return `/${segments.join("/")}`;
}

function findAppRouterEntries<File extends { path: string }>(
  files: readonly File[],
  appRoot: string,
  basename: "page" | "layout",
  route: string,
): File[] {
  const prefix = appRoot + "/";
  return files.filter(({ path }) => {
    const normalized = path.replace(/\\/g, "/");
    if (!normalized.startsWith(prefix)) return false;
    const parts = normalized.slice(prefix.length).split("/");
    const filename = parts.pop() ?? "";
    if (filename.replace(/\.(tsx?|jsx?)$/, "") !== basename || filename === basename) return false;
    // Parallel and intercepted entries don't define the ordinary URL.
    if (parts.some((part) => part.startsWith("@") || /^\(\.{1,3}\)/.test(part))) return false;
    return appRouteFromSegments(parts) === route;
  });
}

export function findAppRouterPageFiles<File extends { path: string }>(
  files: readonly File[],
  route: string,
): File[] {
  return findAppRouterEntries(files, resolveAppRouterRoot(files), "page", route);
}

export function findAppRouterRootFiles<File extends { path: string }>(
  files: readonly File[],
  basename: "page" | "layout",
): File[] {
  const root = resolveAppRouterRoot(files);
  const entries = findAppRouterEntries(files, root, basename, "/");
  if (basename === "page") return entries;
  const direct = entries.filter(({ path }) => path.replace(/\\/g, "/").startsWith(root + "/layout."));
  if (direct.length > 0) return direct;

  const homePaths = findAppRouterEntries(files, root, "page", "/").map(({ path }) => path.replace(/\\/g, "/"));
  if (homePaths.length === 0) return entries.length === 1 ? entries : [];
  return entries.filter(({ path }) => {
    const normalized = path.replace(/\\/g, "/");
    const directory = normalized.slice(0, normalized.lastIndexOf("/") + 1);
    return homePaths.some((home) => home.startsWith(directory));
  });
}

export function usesJavaScriptAppRouter(files: readonly { path: string }[]): boolean {
  const paths = files.map(({ path }) => path.replace(/\\/g, "/"));
  const prefix = resolveAppRouterRoot(files) + "/";
  const appFiles = paths.filter((path) => path.startsWith(prefix));
  // Next's TypeScript bootstrapping ignores .d.ts and the inactive App Router.
  return !paths.includes("tsconfig.json") &&
    !appFiles.some((path) => /\.tsx?$/.test(path) && !path.endsWith(".d.ts")) &&
    appFiles.some((path) => /\.jsx?$/.test(path));
}

export function extractAppRoutePathsFromFilePaths(filePaths: string[]): string[] {
  const routes = new Set<string>();
  for (const rawFilePath of filePaths) {
    const rawName = rawFilePath.replace(/^\/+/, "");
    if (/^page\.(t|j)sx?$/.test(rawName)) {
      routes.add("/");
      continue;
    }
    let rest: string | null = null;
    if (rawName.startsWith("src/app/")) rest = rawName.slice("src/app/".length);
    if (rawName.startsWith("app/")) rest = rawName.slice("app/".length);
    if (!rest) continue;
    if (!/page\.(t|j)sx?$/.test(rest)) continue;
    const parts = rest.split("/");
    parts.pop();
    const route = appRouteFromSegments(parts.filter((segment) => !segment.startsWith("@")));
    routes.add(route === "/" ? "/" : route.replace(/\/+$/, ""));
  }
  return Array.from(routes);
}

/**
 * Route-plan depth (ägarbeslut 2026-08-14). Only level 1 and 2 count
 * against the per-round page ceiling; level 3 is owned by the scaffold
 * `routeContract` (dynamic templates), not by the cap.
 *
 * - Level 1: `/`
 * - Level 2: one static segment (`/om-oss`, `/kontakt`, `/projekt`)
 * - Level 3: deeper or dynamic (`/blog/[slug]`, `/product/[id]`)
 */
export function getRoutePlanDepth(path: string): 1 | 2 | 3 {
  const normalized = normalizeRoutePath(path);
  if (normalized === "/") return 1;
  const segments = normalized.split("/").filter(Boolean);
  const dynamic = segments.some(
    (segment) => segment.startsWith("[") && segment.endsWith("]"),
  );
  if (segments.length >= 2 || dynamic) return 3;
  return 2;
}

export function countsTowardPageCeiling(path: string): boolean {
  return getRoutePlanDepth(path) <= 2;
}
