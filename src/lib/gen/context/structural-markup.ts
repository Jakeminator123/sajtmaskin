import ts from "typescript";
import type { CodeFile } from "../parser";
import { createTsxSourceFile, isGuardablePath } from "../autofix/rules/import-binding-ast";
import { resolveLocalImportPath, routeFromPageFile } from "../preview/utils";
import { extractAppRoutePathsFromFilePaths } from "../route-plan/path-utils";
import { renderedJsxExports } from "./rendered-jsx";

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
  regions: string[];
  section: string[];
  fingerprint: string;
  start: number;
  end: number;
  visible: boolean;
  text: string;
  importBinding?: { source: string; name: string };
  renderedBy: ReadonlyMap<string, boolean>;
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

function jsxText(node: ts.Node, direct = false): string {
  const parts: string[] = [];
  function visit(child: ts.Node) {
    if (ts.isJsxElement(child) && hidden(child.openingElement)) return;
    if (ts.isJsxText(child)) parts.push(child.text.trim());
    if (ts.isJsxExpression(child) && child.expression && ts.isStringLiteralLike(child.expression)) {
      parts.push(child.expression.text);
    }
    if (!ts.isJsxAttribute(child) && !(direct && child !== node && ts.isJsxElement(child))) ts.forEachChild(child, visit);
  }
  visit(node);
  return parts.filter(Boolean).join(" ");
}

function jsxNames(node: Opening): string[] {
  return NAMED_ATTRIBUTES.flatMap((name) => staticAttribute(node, name) ?? []);
}

function ancestorScopes(opening: Opening) {
  const scopes: string[] = [];
  const regions: string[] = [];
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
        // A shared CSS class cannot override a section's explicit identity.
        const strong = staticAttribute(parent, "id") ?? staticAttribute(parent, "data-testid") ??
          staticAttribute(parent, "aria-label") ?? (heading && jsxText(heading));
        scopes.push(...jsxNames(parent), ...(heading ? [jsxText(heading)] : []));
        const region = strong || (tag === "div" ? undefined : staticAttribute(parent, "className") || tag);
        if (region) regions.push(region);
      }
    }
    node = node.parent;
  }
  return { scopes, regions };
}

function importedBindings(source: ts.SourceFile) {
  const bindings = new Map<string, { source: string; name: string }>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const specifier = statement.moduleSpecifier.text;
    if (clause.name) bindings.set(clause.name.text, { source: specifier, name: "default" });
    if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const binding of clause.namedBindings.elements) {
        if (!binding.isTypeOnly) bindings.set(binding.name.text, { source: specifier, name: (binding.propertyName ?? binding.name).text });
      }
    }
  }
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (!ts.isIdentifier(name) || !initializer || !ts.isCallExpression(initializer) ||
          !ts.isIdentifier(initializer.expression) || bindings.get(initializer.expression.text)?.source !== "next/dynamic") continue;
      const callback = initializer.arguments[0];
      if (!callback || !ts.isArrowFunction(callback) || !ts.isCallExpression(callback.body)) continue;
      const dynamicImport = callback.body;
      if (dynamicImport.expression.kind === ts.SyntaxKind.ImportKeyword && dynamicImport.arguments[0] &&
          ts.isStringLiteral(dynamicImport.arguments[0])) {
        bindings.set(name.text, { source: dynamicImport.arguments[0].text, name: "default" });
      }
    }
  }
  return bindings;
}

export function extractMarkup(filePath: string, content: string): MarkupNode[] {
  if (!content.includes("<") || !isGuardablePath(filePath) || isAutofixStubContent(content)) return [];
  const source = createTsxSourceFile(/\.js$/i.test(filePath) ? filePath + "x" : filePath, content);
  const bindings = importedBindings(source);
  const renderedBy = renderedJsxExports(source, (opening) => !hidden(opening));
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
      let location: ReturnType<typeof ancestorScopes> | undefined;
      const getLocation = () => location ??= ancestorScopes(node);
      markup.push({
        tag, element, anchors, fingerprint, start: whole.pos, end: whole.end,
        get visible() { return visible(node); },
        get text() { return text ??= jsxText(whole, true); },
        get scopes() { return getLocation().scopes; },
        get regions() { return getLocation().regions; },
        get section() { return getLocation().regions.slice(0, 1); },
        importBinding: bindings.get(tag),
        renderedBy: renderedBy.get(node) ?? new Map<string, boolean>(),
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
  exportName: string;
  certain: boolean;
  markup: MarkupNode[];
  chain: string[];
  anchors: string[];
  scopes: string[];
  regions: string[];
  section: string[];
  invocationKeys: string[];
}

export interface StructuralSnapshot {
  occurrences: StructuralOccurrence[];
  contextsByRoute: Map<string, RenderContext[]>;
}

export function isConfirmedMarkup(context: RenderContext, markup: MarkupNode): boolean {
  return context.certain && markup.visible && markup.renderedBy.get(context.exportName) === true;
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
  const contextsByRoute = new Map<string, RenderContext[]>();
  const reachablePaths = new Set<string>();
  const occurrences: StructuralOccurrence[] = [];
  const rootContext = (path: string, routed = true): RenderContext => ({
    path, exportName: "default", certain: routed,
    markup: (markupByPath.get(path) ?? []).filter((item) => !routed || item.renderedBy.has("default")),
    chain: [path], anchors: [], scopes: [], regions: [], section: [], invocationKeys: [],
  });
  function collect(context: RenderContext, route: string | null) {
    const { path, chain, scopes, anchors, section } = context;
    const edges = context.markup.flatMap((markup) => {
      const binding = markup.importBinding;
      if (!binding || !markup.visible) return [];
      const target = resolveLocalImportPath(markupByPath, path, binding.source);
      return target ? [{ target, markup, exportName: binding.name, child: (markupByPath.get(target) ?? []).filter((node) =>
        node.renderedBy.has(binding.name)) }] : [];
    });
    for (const markup of context.markup) {
      if (!markup.element) continue;
      const edge = edges.find((edge) => edge.markup === markup);
      // The named video wrapper and its imported player are one instance.
      if (markup.element.kind === "video-component" && edge &&
          edge.child.some((node) => node.element?.kind === "video" ||
            node.element?.kind === "iframe" || node.element?.kind === "video-component")) continue;
      occurrences.push({ ...markup.element, markup, context, route });
    }
    if (route === null) return;
    reachablePaths.add(path);
    contextsByRoute.get(route)!.push(context);
    for (const { target, markup, child, exportName } of edges) {
      if (chain.includes(target)) continue;
      collect({
        path: target,
        exportName,
        certain: isConfirmedMarkup(context, markup),
        markup: child,
        chain: [...chain, target],
        anchors: [...anchors, ...markup.anchors],
        scopes: [...markup.scopes, ...scopes],
        regions: [...markup.regions, ...context.regions],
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
    if (!reachablePaths.has(path)) collect(rootContext(path, false), null);
  }
  return { occurrences, contextsByRoute };
}
