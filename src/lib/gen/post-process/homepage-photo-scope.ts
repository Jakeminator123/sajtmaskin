import ts from "typescript";
import { createTsxSourceFile, isGuardablePath } from "@/lib/gen/autofix/rules/import-binding-ast";
import { parseCodeProject, type CodeFile } from "@/lib/gen/parser";
import { resolveLocalImportPath } from "@/lib/gen/preview/utils";
import { findAppRouterRootFiles, resolveAppRouterRoot } from "@/lib/gen/route-plan/path-utils";

/** Include components exclusive to the active home entry. Shared layouts and
 * components reachable on another route cannot be assigned a home-only photo. */
export function homepagePhotoScope(
  content: string,
  previousFiles: readonly CodeFile[] = [],
): ReadonlySet<string> | undefined {
  const generated = parseCodeProject(content).files;
  if (!generated.length) return undefined;
  return homepagePhotoFiles([...previousFiles, ...generated]);
}

export function homepagePhotoFiles(
  projectFiles: ReadonlyArray<Pick<CodeFile, "path" | "content">>,
): ReadonlySet<string> {
  const normalize = (path: string) => path.replace(/\\/g, "/");
  const files = new Map(projectFiles.map((file) => [normalize(file.path), file]));
  const home = findAppRouterRootFiles([...files.values()], "page");
  const scoped = new Set<string>();
  if (home.length !== 1) return scoped;

  const imports = new Map<string, string[]>();
  const walk = (path: string, visited: Set<string>) => {
    if (visited.has(path)) return;
    visited.add(path);
    if (!isGuardablePath(path)) return;
    let dependencies = imports.get(path);
    if (!dependencies) {
      dependencies = [];
      const source = createTsxSourceFile(path, files.get(path)?.content ?? "");
      function visit(node: ts.Node) {
        let specifier: ts.Node | undefined;
        if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) specifier = node.moduleSpecifier;
        if (ts.isExportDeclaration(node) && !node.isTypeOnly) specifier = node.moduleSpecifier;
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = node.arguments[0];
        if (specifier && ts.isStringLiteralLike(specifier)) {
          const dependency = resolveLocalImportPath(files, path, specifier.text);
          if (dependency) dependencies!.push(dependency);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
      imports.set(path, dependencies);
    }
    for (const dependency of dependencies) walk(dependency, visited);
  };
  const homePath = normalize(home[0].path);
  walk(homePath, scoped);
  const shared = new Set<string>();
  const root = resolveAppRouterRoot([...files.values()]);
  for (const path of files.keys()) {
    if (path !== homePath && path.startsWith(root + "/") && /\/(?:page|layout|template|default)\.[jt]sx?$/.test(path)) {
      walk(path, shared);
    }
  }
  for (const path of shared) scoped.delete(path);
  return scoped;
}
