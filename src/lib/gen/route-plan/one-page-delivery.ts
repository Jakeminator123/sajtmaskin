import ts from "typescript";
import type { CodeFile } from "@/lib/gen/parser";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import { buildStructuralSnapshot, isConfirmedMarkup } from "@/lib/gen/context/structural-markup";
import { normalizeFilePath, resolveLocalImportPath } from "@/lib/gen/preview/utils";
import { localeAlternatePath } from "./locale-dedupe";
import { extractAppRoutePathsFromFilePaths, findAppRouterPageFiles, normalizeRoutePath } from "./path-utils";
import { isExplicitOnePagePlan, type RoutePlan } from "./route-plan-types";

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function hrefValue(node: ts.Node, source: ts.SourceFile): ts.Expression | undefined {
  if (ts.isJsxAttribute(node) && node.name.getText(source) === "href") {
    const value = node.initializer;
    return value && (ts.isJsxExpression(value) ? value.expression : ts.isStringLiteral(value) ? value : undefined);
  }
  if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === "href") {
    return node.initializer;
  }
}

function hrefRoute(href: string): string | undefined {
  if (!href.startsWith("/") || href.startsWith("//")) return;
  return normalizeRoutePath(href.split(/[?#]/, 1)[0]!);
}

function collectLiteralHrefs(source: ts.SourceFile): Set<ts.StringLiteralLike> | null {
  const literals = new Set<ts.StringLiteralLike>();
  let unresolvedHref = false;
  walk(source, (node) => {
    const value = hrefValue(node, source);
    if (!value) return;
    if (ts.isStringLiteralLike(value)) {
      literals.add(value);
    } else if (ts.isConditionalExpression(value) && ts.isStringLiteralLike(value.whenTrue) && ts.isStringLiteralLike(value.whenFalse)) {
      literals.add(value.whenTrue);
      literals.add(value.whenFalse);
    } else {
      unresolvedHref = true;
    }
  });
  return unresolvedHref ? null : literals;
}

const STATIC_TAG = /^(?:main|section|article|header|footer|aside|nav|div|span|p|h[1-6]|ul|ol|li|dl|dt|dd|strong|em|small|br|hr)$/;
const STATIC_ATTRIBUTE = /^(?:id|className|lang|title|aria-label|data-[a-z][a-z0-9-]*)$/;

function literalAnchor(node: ts.JsxElement | ts.JsxSelfClosingElement, source: ts.SourceFile): string | undefined {
  const opening = ts.isJsxElement(node) ? node.openingElement : node;
  const id = opening.attributes.properties.find((entry): entry is ts.JsxAttribute =>
    ts.isJsxAttribute(entry) && entry.name.getText(source) === "id");
  const anchor = id?.initializer && ts.isStringLiteral(id.initializer) && id.initializer.text;
  return anchor && /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(anchor) ? "#" + anchor : undefined;
}

/** Page byte-copy proof is limited to inert markup. Imports, code and props can change behaviour. */
function staticMarkup(node: ts.JsxElement | ts.JsxSelfClosingElement, source: ts.SourceFile): boolean {
  const opening = ts.isJsxElement(node) ? node.openingElement : node;
  return STATIC_TAG.test(opening.tagName.getText(source)) &&
    opening.attributes.properties.every((entry) => ts.isJsxAttribute(entry) &&
      STATIC_ATTRIBUTE.test(entry.name.getText(source)) && entry.initializer && ts.isStringLiteral(entry.initializer)) &&
    (!ts.isJsxElement(node) || node.children.every((child) =>
      ts.isJsxText(child) || ((ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && staticMarkup(child, source))));
}

function staticPageCopy(source: ts.SourceFile): { snippet: string; anchor: string } | undefined {
  if (source.statements.length !== 1) return;
  const statement = source.statements[0]!;
  if (!ts.isFunctionDeclaration(statement) || statement.parameters.length > 0 ||
      !statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword) ||
      statement.modifiers.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword) || statement.asteriskToken ||
      statement.body?.statements.length !== 1) return;
  const returned = statement.body.statements[0]!;
  if (!ts.isReturnStatement(returned) || !returned.expression) return;
  const value = ts.isParenthesizedExpression(returned.expression) ? returned.expression.expression : returned.expression;
  if ((!ts.isJsxElement(value) && !ts.isJsxSelfClosingElement(value)) || !staticMarkup(value, source)) return;
  const anchor = literalAnchor(value, source);
  return anchor ? { snippet: value.getText(source), anchor } : undefined;
}

function hasDedicatedLayout(files: readonly CodeFile[], page: CodeFile, home: readonly CodeFile[]): boolean {
  const normalized = (path: string) => path.replace(/\\/g, "/");
  return files.some(({ path }) => {
    const layout = normalized(path);
    if (!/\/layout\.[jt]sx?$/.test(layout)) return false;
    const directory = layout.slice(0, layout.lastIndexOf("/") + 1);
    return normalized(page.path).startsWith(directory) &&
      !home.some((entry) => normalized(entry.path).startsWith(directory));
  });
}

/**
 * First build with suggested pages (ägarbeslut 2026-12-10): a literal link to a
 * suggested page that this round did not build points at its home page section
 * instead (`/tjanster` → `/#tjanster`), so no menu or footer link is dead.
 * The locale twin counts as the same page (`/contact` for `/kontakt`), since
 * the model may write either. A page file the model made anyway keeps its links.
 */
export function linkSuggestedPagesToAnchors(files: CodeFile[], plan: RoutePlan | null | undefined): CodeFile[] {
  const anchors = new Map<string, string>();
  for (const { path, anchor } of plan?.suggestedPages ?? []) {
    const twin = localeAlternatePath(path);
    const variants = [normalizeRoutePath(path), ...(twin ? [normalizeRoutePath(twin)] : [])];
    if (variants.some((variant) => findAppRouterPageFiles(files, variant).length > 0)) continue;
    for (const variant of variants) if (!anchors.has(variant)) anchors.set(variant, anchor);
  }
  if (anchors.size === 0) return files;
  return files.map((file) => {
    if (!/\.[jt]sx?$/.test(file.path) || !file.content.includes("href")) return file;
    const source = createTsxSourceFile(file.path, file.content);
    const targets: ts.StringLiteralLike[] = [];
    walk(source, (node) => {
      const value = hrefValue(node, source);
      if (!value) return;
      const literals = ts.isStringLiteralLike(value)
        ? [value]
        : ts.isConditionalExpression(value)
          ? [value.whenTrue, value.whenFalse].filter(ts.isStringLiteralLike)
          : [];
      for (const literal of literals) {
        const route = hrefRoute(literal.text);
        if (route && anchors.has(route) && !/[?#]/.test(literal.text)) targets.push(literal);
      }
    });
    if (targets.length === 0) return file;
    let content = file.content;
    for (const literal of targets.sort((a, b) => b.pos - a.pos)) {
      const anchor = anchors.get(hrefRoute(literal.text)!)!;
      content = content.slice(0, literal.getStart(source) + 1) + "/#" + anchor + content.slice(literal.end - 1);
    }
    return { ...file, content };
  });
}

/** Only retire a route when its entire static content is already rendered at a unique homepage anchor. */
export function scopeOnePageDelivery(files: CodeFile[], plan: RoutePlan | null | undefined): CodeFile[] {
  files = linkSuggestedPagesToAnchors(files, plan);
  if (!isExplicitOnePagePlan(plan)) return files;
  const home = findAppRouterPageFiles(files, "/");
  if (home.length !== 1) return files;
  const candidates = extractAppRoutePathsFromFilePaths(files.map(({ path }) => path))
    .filter((route) => route !== "/" && !/[\[\]]/.test(route))
    .flatMap((route) => {
      const pages = findAppRouterPageFiles(files, route);
      const page = pages[0];
      if (!page || pages.length !== 1 || hasDedicatedLayout(files, page, home)) return [];
      const copy = staticPageCopy(createTsxSourceFile(page.path, page.content));
      return copy ? [{ route, page, ...copy }] : [];
    });
  if (!candidates.length) return files;
  const sources = new Map(files.filter(({ path }) => /\.[jt]sx?$/.test(path))
    .map((file) => [file, createTsxSourceFile(file.path, file.content)]));
  const rootContexts = buildStructuralSnapshot(files).contextsByRoute.get("/") ?? [];
  const contentByPath = new Map(files.map((file) => [file.path, file]));
  const mountedRoot = new Map<CodeFile, Map<number, number>>();
  for (const context of rootContexts) {
    const file = contentByPath.get(context.path);
    if (!file) continue;
    const positions = mountedRoot.get(file) ?? new Map<number, number>();
    for (const markup of context.markup) {
      if (isConfirmedMarkup(context, markup)) positions.set(markup.start, (positions.get(markup.start) ?? 0) + 1);
    }
    mountedRoot.set(file, positions);
  }
  const copiesOnHome = new Map<string, number>();
  const anchorsOnHome = new Map<string, number>();
  const hrefs = new Map<CodeFile, Set<ts.StringLiteralLike>>();
  const otherRouteReferences = new Set<string>();
  const filePaths = new Map(files.map((file) => [normalizeFilePath(file.path), file]));
  const importedPaths = new Set<string>();
  for (const [file, source] of sources) {
    for (const { fileName } of ts.preProcessFile(file.content, true, true).importedFiles) {
      const resolved = resolveLocalImportPath(filePaths, file.path, fileName);
      if (resolved) importedPaths.add(resolved);
    }
    const literals = collectLiteralHrefs(source);
    if (!literals) return files;
    hrefs.set(file, literals);
    for (const literal of literals) {
      // Relative links depend on their route of origin. Keep a possible target.
      if (/^(?:\.\.?\/)?[\p{L}\p{N}][^:]*$/u.test(literal.text)) {
        const path = normalizeRoutePath("/" + literal.text.replace(/^\.\/?/, "").split(/[?#]/, 1)[0]!);
        otherRouteReferences.add(path);
      }
    }
    walk(source, (node) => {
      if (ts.isStringLiteralLike(node)) {
        const route = hrefRoute(node.text);
        if (route && (!literals.has(node) || /[?#]/.test(node.text))) otherRouteReferences.add(route);
      }
      if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return;
      const mounted = mountedRoot.get(file)?.get(node.pos);
      if (!mounted) return;
      const snippet = node.getText(source);
      copiesOnHome.set(snippet, (copiesOnHome.get(snippet) ?? 0) + mounted);
      const anchor = literalAnchor(node, source);
      if (anchor) anchorsOnHome.set(anchor, (anchorsOnHome.get(anchor) ?? 0) + mounted);
    });
  }
  const removable = candidates.filter(({ route, page, snippet, anchor }) =>
    copiesOnHome.get(snippet) === 1 && anchorsOnHome.get(anchor) === 1 &&
    !otherRouteReferences.has(route) && !importedPaths.has(normalizeFilePath(page.path)));
  if (removable.length === 0) return files;
  const removed = new Set(removable.map(({ page }) => page));
  const anchors = new Map(removable.map(({ route, anchor }) => [route, anchor]));
  return files.filter((file) => !removed.has(file)).map((file) => {
    const source = sources.get(file);
    const literals = hrefs.get(file);
    if (!source || !literals) return file;
    let content = file.content;
    for (const literal of [...literals].sort((a, b) => b.pos - a.pos)) {
      const route = hrefRoute(literal.text);
      const anchor = route && anchors.get(route);
      if (anchor) content = content.slice(0, literal.getStart(source) + 1) + "/" + anchor + content.slice(literal.end - 1);
    }
    return content === file.content ? file : { ...file, content };
  });
}
