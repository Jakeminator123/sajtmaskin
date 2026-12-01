import ts from "typescript";
import type { CodeFile } from "../parser";
import { createTsxSourceFile, isGuardablePath } from "../autofix/rules/import-binding-ast";
import { resolveLocalImportPath, routeFromPageFile } from "../preview/utils";
import { extractAppRoutePathsFromFilePaths } from "../route-plan/path-utils";

export interface StructuralElement {
  kind: string;
  label: string;
}

const TAGS: Readonly<Partial<Record<string, StructuralElement>>> = {
  video: { kind: "video", label: "<video> element" },
  iframe: { kind: "iframe", label: "<iframe> embed" },
  canvas: { kind: "canvas", label: "<canvas> element" },
  audio: { kind: "audio", label: "<audio> element" },
  map: { kind: "map", label: "<map> element" },
  object: { kind: "object", label: "<object> embed" },
  embed: { kind: "embed", label: "<embed> element" },
  form: { kind: "form", label: "form" },
  Canvas: { kind: "r3f-canvas", label: "React Three Fiber <Canvas>" },
  Physics: { kind: "rapier-physics", label: "Rapier <Physics>" },
};

const VIDEO_COMPONENTS = new Set([
  "VideoPlayer", "VideoSection", "VideoEmbed", "VideoPlaceholder",
  "MediaPlayer", "HeroVideo", "VideoHero", "PlayerOverlay", "PlayButton",
]);
const VIDEO_COMPONENT: StructuralElement = { kind: "video-component", label: "video/media component" };
const SVG_BLOCK: StructuralElement = { kind: "svg-block", label: "inline SVG illustration" };
const NAMED_ATTRIBUTES = ["id", "className", "aria-label", "title", "name", "data-testid"];
const IDENTITY_ATTRIBUTES = ["id", "src", "name", "action", "poster", "aria-label", "data-testid"];

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

interface MarkupNode {
  tag: string;
  element: StructuralElement | undefined;
  anchors: string[];
  scopes: string[];
  section: string[];
  fingerprint: string;
  start: number;
  end: number;
  visible: boolean;
  text: string;
  importSource?: string;
}

export function isAutofixStubContent(content: string): boolean {
  return /autofix-stub:|data-autofix-stub/.test(content);
}

export function normalizeStructuralReference(value: string): string {
  return value.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function staticAttribute(opening: Opening, key: string): string | undefined {
  const prop = opening.attributes.properties.find((entry): entry is ts.JsxAttribute =>
    ts.isJsxAttribute(entry) && ts.isIdentifier(entry.name) && entry.name.text === key);
  const init = prop?.initializer;
  if (init && ts.isStringLiteral(init)) return init.text;
  const expression = init && ts.isJsxExpression(init) ? init.expression : undefined;
  return expression && ts.isStringLiteralLike(expression) ? expression.text : undefined;
}

function hidden(opening: Opening): boolean {
  const flag = opening.attributes.properties.find((entry): entry is ts.JsxAttribute =>
    ts.isJsxAttribute(entry) && ts.isIdentifier(entry.name) && entry.name.text === "hidden");
  return staticAttribute(opening, "aria-hidden") === "true" || Boolean(flag &&
    (!flag.initializer || !ts.isJsxExpression(flag.initializer) ||
      flag.initializer.expression?.kind !== ts.SyntaxKind.FalseKeyword));
}

function visible(opening: Opening): boolean {
  if (hidden(opening)) return false;
  for (let ancestor: ts.Node | undefined = opening.parent; ancestor; ancestor = ancestor.parent) {
    if (ts.isJsxElement(ancestor) && hidden(ancestor.openingElement)) return false;
  }
  return true;
}

function jsxText(node: ts.Node): string {
  const parts: string[] = [];
  function visit(child: ts.Node) {
    if (ts.isJsxElement(child) && hidden(child.openingElement)) return;
    if (ts.isJsxText(child)) parts.push(child.text.trim());
    if (ts.isJsxExpression(child) && child.expression && ts.isStringLiteralLike(child.expression)) {
      parts.push(child.expression.text);
    }
    if (!ts.isJsxAttribute(child)) ts.forEachChild(child, visit);
  }
  visit(node);
  return parts.filter(Boolean).join(" ");
}

function jsxNames(node: Opening): string[] {
  return NAMED_ATTRIBUTES.flatMap((name) => staticAttribute(node, name) ?? []);
}

function ancestorScopes(opening: Opening): string[][] {
  const scopes: string[][] = [];
  let node: ts.Node | undefined = opening.parent;
  while (node) {
    if (ts.isJsxElement(node) && node.openingElement !== opening &&
        ts.isIdentifier(node.openingElement.tagName)) {
      const parent = node.openingElement;
      const tag = node.openingElement.tagName.text;
      if (["section", "article", "aside", "header", "footer", "div"].includes(tag)) {
        const heading = node.children.find((child) =>
          ts.isJsxElement(child) && ts.isIdentifier(child.openingElement.tagName) &&
          /^h[1-6]$/.test(child.openingElement.tagName.text));
        const names = [...jsxNames(parent), ...(heading ? [jsxText(heading)] : [])].filter(Boolean);
        if (names.length) scopes.push(names);
      }
    }
    node = node.parent;
  }
  return scopes;
}

function importedBindings(source: ts.SourceFile): Map<string, string> {
  const bindings = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    if (clause.name) bindings.set(clause.name.text, specifier);
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const binding of clause.namedBindings.elements) {
        if (!binding.isTypeOnly) bindings.set(binding.name.text, specifier);
      }
    }
  }
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name) || !initializer || !ts.isCallExpression(initializer) ||
          !ts.isIdentifier(initializer.expression) || bindings.get(initializer.expression.text) !== "next/dynamic") continue;
      const callback = initializer.arguments[0];
      if (!callback || !ts.isArrowFunction(callback) || !ts.isCallExpression(callback.body)) continue;
      const module = callback.body;
      if (module.expression.kind === ts.SyntaxKind.ImportKeyword && module.arguments[0] &&
          ts.isStringLiteral(module.arguments[0])) {
        bindings.set(name.text, module.arguments[0].text);
      }
    }
  }
  return bindings;
}

export function extractMarkup(filePath: string, content: string): MarkupNode[] {
  if (!content.includes("<") || !isGuardablePath(filePath) || isAutofixStubContent(content)) return [];
  const source = createTsxSourceFile(/\.js$/i.test(filePath) ? filePath + "x" : filePath, content);
  const bindings = importedBindings(source);
  const markup: MarkupNode[] = [];
  function visit(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
      const tag = node.tagName.text;
      const whole = ts.isJsxOpeningElement(node) && ts.isJsxElement(node.parent) ? node.parent : node;
      const element = (Object.hasOwn(TAGS, tag) ? TAGS[tag] : undefined) ?? (VIDEO_COMPONENTS.has(tag) ? VIDEO_COMPONENT :
        tag === "svg" && ts.isJsxElement(whole) && whole.closingElement.getStart(source) - node.tagName.end > 200
          ? SVG_BLOCK : undefined);
      const identity = IDENTITY_ATTRIBUTES.flatMap((key) => {
        const value = staticAttribute(node, key);
        return value ? [key + "=" + value] : [];
      });
      if (element?.kind === "form") {
        function inputNames(child: ts.Node) {
          if ((ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) &&
              ts.isIdentifier(child.tagName) && /^(input|select|textarea)$/.test(child.tagName.text)) {
            const name = staticAttribute(child, "name");
            if (name) identity.push("field=" + name);
          }
          ts.forEachChild(child, inputNames);
        }
        inputNames(whole);
      }
      const anchors = [...jsxNames(node), ...identity.map((value) => value.slice(value.indexOf("=") + 1)), tag];
      const fingerprint = identity.length
        ? tag + ":" + identity.sort().join("|")
        : element ? whole.getText(source).replace(/\s+/g, " ").replace(/>\s+</g, "><") : "";
      let text: string | undefined;
      let scopes: string[][] | undefined;
      markup.push({
        tag, element, anchors, fingerprint, start: whole.pos, end: whole.end,
        get visible() { return visible(node); },
        get text() { return text ??= jsxText(whole); },
        get scopes() { return (scopes ??= ancestorScopes(node)).flat(); },
        get section() { return (scopes ??= ancestorScopes(node))[0] ?? []; },
        importSource: bindings.get(tag),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return markup;
}

export interface StructuralOccurrence extends StructuralElement {
  context: RenderContext;
  route: string | null;
  markup: MarkupNode;
}

interface RenderContext {
  path: string;
  chain: string[];
  anchors: string[];
  scopes: string[];
  section: string[];
  invocationKeys: string[];
}

export interface StructuralSnapshot {
  occurrences: StructuralOccurrence[];
  markupByPath: Map<string, MarkupNode[]>;
  contextsByRoute: Map<string, RenderContext[]>;
}

/** Follows imported components actually used as JSX, including Next layouts. */
export function buildStructuralSnapshot(
  files: readonly Pick<CodeFile, "path" | "content">[],
  cache: Map<string, { content: string; markup: MarkupNode[] }> = new Map(),
): StructuralSnapshot {
  const markupByPath = new Map(files.map(({ path, content }) => {
    const cached = cache.get(path);
    if (cached?.content === content) return [path, cached.markup] as const;
    const markup = extractMarkup(path, content);
    cache.set(path, { content, markup });
    return [path, markup] as const;
  }));
  const edges = new Map(Array.from(markupByPath, ([path, nodes]) => [path, nodes.flatMap((markup) => {
    const target = markup.importSource && resolveLocalImportPath(markupByPath, path, markup.importSource);
    return target ? [{ target, markup }] : [];
  })]));
  const contextsByRoute = new Map<string, RenderContext[]>();
  const reachablePaths = new Set<string>();
  const occurrences: StructuralOccurrence[] = [];
  const rootContext = (path: string): RenderContext => ({
    path, chain: [path], anchors: [], scopes: [], section: [], invocationKeys: [],
  });
  function collect(context: RenderContext, route: string | null) {
    const { path, chain, scopes, anchors, section } = context;
    for (const markup of markupByPath.get(path) ?? []) {
      if (!markup.element) continue;
      const child = edges.get(path)?.find((edge) => edge.markup === markup);
      // The named video wrapper and its imported player are one instance.
      if (markup.element.kind === "video-component" && child &&
          markupByPath.get(child.target)?.some((node) => node.element?.kind === "video" ||
            node.element?.kind === "iframe" || node.element?.kind === "video-component")) continue;
      occurrences.push({ ...markup.element, markup, context, route });
    }
    if (route === null) return;
    reachablePaths.add(path);
    contextsByRoute.get(route)!.push(context);
    for (const { target, markup } of edges.get(path) ?? []) {
      if (chain.includes(target)) continue;
      collect({
        path: target,
        chain: [...chain, target],
        anchors: [...anchors, ...markup.anchors],
        scopes: [...markup.scopes, ...scopes],
        section: markup.section.length ? markup.section : section,
        invocationKeys: [...context.invocationKeys, markup.fingerprint].filter(Boolean),
      }, route);
    }
  }
  const layouts = Array.from(markupByPath.keys()).filter((path) => /(?:^|\/)app\/(?:.*\/)?layout\.[jt]sx?$/.test(path));
  for (const path of markupByPath.keys()) {
    const route = extractAppRoutePathsFromFilePaths([path])[0] ?? routeFromPageFile(path);
    if (!route || /^\/(?:api(?:\/|$)|_)/.test(route)) continue;
    if (!contextsByRoute.has(route)) contextsByRoute.set(route, []);
    const roots = [path, ...layouts.filter((layout) => path.startsWith(layout.slice(0, layout.lastIndexOf("/") + 1)))];
    for (const root of roots) {
      if (contextsByRoute.get(route)!.some(({ chain }) => chain.length === 1 && chain[0] === root)) continue;
      collect(rootContext(root), route);
    }
  }
  for (const path of markupByPath.keys()) {
    if (!reachablePaths.has(path)) collect(rootContext(path), null);
  }
  return { occurrences, markupByPath, contextsByRoute };
}
