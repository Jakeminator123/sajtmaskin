import ts from "typescript";
import type { CodeFile } from "../parser";
import { createTsxSourceFile, isGuardablePath } from "../autofix/rules/import-binding-ast";
import { resolveLocalImportPath, routeFromPageFile } from "../preview/utils";
import { extractAppRoutePathsFromFilePaths } from "../route-plan/path-utils";
import { renderedJsxExports, type JsxPresentation, type JsxRenderEvidence, type ReadJsxLiteral } from "./rendered-jsx";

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
  domId?: string;
  ancestorIds: string[];
  svgSource?: string;
  scopes: string[];
  regions: string[];
  section: string[];
  fingerprint: string;
  href?: string;
  searchForm: boolean;
  start: number;
  end: number;
  importBinding?: { source: string; name: string };
  renderedBy: ReadonlyMap<string, JsxRenderEvidence>;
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

function jsxAttributeValue(entry: ts.JsxAttribute, literal: ReadJsxLiteral) {
  const init = entry.initializer;
  if (!init) return true;
  if (ts.isStringLiteral(init)) return init.text;
  return ts.isJsxExpression(init) && init.expression ? literal(init.expression) : undefined;
}

function usableImageUrl(source: string): boolean {
  if (!source || /^[#?]|^\.{1,2}\/?$|^\/+$/u.test(source)) return false;
  if (/^data:/iu.test(source)) return /^data:image\/[\w.+-]+(?:;[^,]+)*,\S/iu.test(source);
  try {
    const url = new URL(source, "https://preview.invalid/");
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function usableImageSourceSet(value: string): boolean {
  let rest = value;
  while (rest) {
    const token = rest.match(/^[\s,]*(\S+)/u);
    if (!token) return false;
    rest = rest.slice(token[0].length);
    const source = token[1].replace(/,+$/u, "");
    // A comma on the URL ends a descriptor-free candidate. Preserve embedded
    // commas inside URLs, including the separator in a data URL.
    if (source !== token[1]) {
      if (usableImageUrl(source)) return true;
      continue;
    }
    const comma = rest.indexOf(",");
    const descriptor = (comma === -1 ? rest : rest.slice(0, comma)).trim();
    if ((!descriptor || /^(?:(?:\d*\.)?\d+x|[1-9]\d*w(?:\s+[1-9]\d*h)?)$/u.test(descriptor)) &&
        usableImageUrl(source)) return true;
    rest = comma === -1 ? "" : rest.slice(comma + 1);
  }
  return false;
}

function readImageSource(opening: Opening, literal: ReadJsxLiteral, nextImage: boolean): string {
  if (!ts.isIdentifier(opening.tagName)) return "";
  const nativeImage = opening.tagName.text === "img";
  if (!nativeImage && !nextImage) return "";
  for (const prop of opening.attributes.properties) {
    if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name)) continue;
    if (prop.name.text !== "src" && !(nativeImage && prop.name.text === "srcSet")) continue;
    const value = jsxAttributeValue(prop, literal);
    if (typeof value !== "string") continue;
    const source = value.trim();
    if (prop.name.text === "src" ? usableImageUrl(source) : usableImageSourceSet(source)) return source;
  }
  return "";
}

const HIDDEN_UTILITIES = new Set(["hidden", "invisible", "collapse", "sr-only", "opacity-0"]);
const PRESENTATION_STYLE = new Set(["display", "visibility", "contentVisibility", "opacity"]);

function inspectPresentation(opening: Opening, literal: ReadJsxLiteral): JsxPresentation {
  if (ts.isIdentifier(opening.tagName) && /^(?:template|script|style)$/.test(opening.tagName.text)) return "hidden";
  let uncertain = false;
  for (const prop of opening.attributes.properties) {
    if (ts.isJsxSpreadAttribute(prop)) {
      uncertain = true;
      continue;
    }
    if (!ts.isIdentifier(prop.name)) continue;
    switch (prop.name.text) {
      case "hidden": {
        const value = jsxAttributeValue(prop, literal);
        if (value) return "hidden";
        if (value === undefined) uncertain = true;
        break;
      }
      case "className": {
        const value = jsxAttributeValue(prop, literal);
        if (typeof value !== "string") {
          if (value !== null) uncertain = true;
          break;
        }
        for (const name of value.split(/\s+/)) {
          const utility = name.split(":").at(-1)?.replace(/^!|!$/g, "");
          if (!utility || !HIDDEN_UTILITIES.has(utility)) continue;
          if (!name.includes(":")) return "hidden";
          uncertain = true;
        }
        break;
      }
      case "style": {
        const init = prop.initializer;
        const expression = init && ts.isJsxExpression(init) ? init.expression : undefined;
        if (expression && literal(expression) === null) break;
        if (!expression || !ts.isObjectLiteralExpression(expression)) {
          uncertain = true;
          break;
        }
        for (const property of expression.properties) {
          if (!ts.isPropertyAssignment(property) ||
              (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name))) {
            uncertain = true;
            continue;
          }
          if (!PRESENTATION_STYLE.has(property.name.text)) continue;
          const value = literal(property.initializer);
          if (value === undefined) uncertain = true;
          if ((property.name.text === "display" && value === "none") ||
              (property.name.text === "visibility" && (value === "hidden" || value === "collapse")) ||
              (property.name.text === "contentVisibility" && value === "hidden") ||
              (property.name.text === "opacity" && (value === 0 || value === "0"))) {
            return "hidden";
          }
        }
        break;
      }
    }
  }
  // aria-hidden changes the accessibility tree. It does not hide pixels.
  return uncertain ? "unknown" : "visible";
}

function jsxText(node: ts.Node): string {
  const parts: string[] = [];
  function visit(child: ts.Node) {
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

function ancestorScopes(opening: Opening) {
  const scopes: string[] = [];
  const regions: string[] = [];
  const ids: string[] = [];
  let node: ts.Node | undefined = opening.parent;
  while (node) {
    if (ts.isJsxElement(node) && node.openingElement !== opening &&
        ts.isIdentifier(node.openingElement.tagName)) {
      const parent = node.openingElement;
      const tag = node.openingElement.tagName.text;
      const id = staticAttribute(parent, "id");
      if (id) ids.push(id);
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
  return { scopes, regions, ids };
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

export function extractMarkup(filePath: string, content: string, forwardingImports: ReadonlySet<string> = new Set()): MarkupNode[] {
  if (!content.includes("<") || !isGuardablePath(filePath) || isAutofixStubContent(content)) return [];
  const source = createTsxSourceFile(/\.js$/i.test(filePath) ? filePath + "x" : filePath, content);
  const bindings = importedBindings(source);
  const liveForwarders = new Set(forwardingImports);
  function removeShadowedForwarders(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      liveForwarders.delete(node.name.text);
    }
    ts.forEachChild(node, removeShadowedForwarders);
  }
  if (liveForwarders.size) removeShadowedForwarders(source);
  const renderedBy = renderedJsxExports(source, inspectPresentation, (opening, literal) => {
    const binding = ts.isIdentifier(opening.tagName) ? bindings.get(opening.tagName.text) : undefined;
    return readImageSource(opening, literal, binding?.source === "next/image" && binding.name === "default");
  }, (opening) => ts.isIdentifier(opening.tagName) && liveForwarders.has(opening.tagName.text));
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
      let searchForm = false;
      if (element?.kind === "form") {
        searchForm = staticAttribute(node, "role")?.toLowerCase().split(/\s+/u).includes("search") ?? false;
        function inputNames(child: ts.Node) {
          if ((ts.isJsxOpeningElement(child) || ts.isJsxSelfClosingElement(child)) &&
              ts.isIdentifier(child.tagName) && /^(input|select|textarea)$/.test(child.tagName.text)) {
            const name = staticAttribute(child, "name");
            if (name) identity.push("field=" + name);
            searchForm ||= child.tagName.text === "input" && staticAttribute(child, "type")?.toLowerCase() === "search";
          }
          ts.forEachChild(child, inputNames);
        }
        inputNames(whole);
      }
      const anchors = [...jsxNames(node), ...identity.map((value) => value.slice(value.indexOf("=") + 1)), tag];
      const fingerprint = identity.length
        ? tag + ":" + identity.sort().join("|")
        : element ? whole.getText(source).replace(/\s+/g, " ").replace(/>\s+</g, "><") : "";
      let location: ReturnType<typeof ancestorScopes> | undefined;
      const getLocation = () => location ??= ancestorScopes(node);
      markup.push({
        tag, element, anchors, fingerprint, searchForm, start: whole.pos, end: whole.end,
        domId: staticAttribute(node, "id"),
        get ancestorIds() { return getLocation().ids; },
        get svgSource() { return tag === "svg" ? whole.getText(source) : undefined; },
        href: tag === "a" && node.attributes.properties.every((attribute) =>
          ts.isJsxAttribute(attribute) && attribute.name.getText(source).toLowerCase() !== "onclick")
          ? staticAttribute(node, "href")
          : undefined,
        get scopes() { return getLocation().scopes; },
        get regions() { return getLocation().regions; },
        get section() { return getLocation().regions.slice(0, 1); },
        importBinding: bindings.get(tag),
        renderedBy: renderedBy.get(node) ?? new Map<string, JsxRenderEvidence>(),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return markup;
}

/** A wrapper can authorize its JSX children only when it forwards the prop once through known visible native markup. */
function readForwardingExports(file: Pick<CodeFile, "path" | "content">) {
  const exports = new Set<string>();
  if (!file.content.includes("children") || !isGuardablePath(file.path)) return exports;
  const source = createTsxSourceFile(/\.js$/i.test(file.path) ? file.path + "x" : file.path, file.content);
  const isLiteral: ReadJsxLiteral = (node) => ts.isStringLiteralLike(node) ? node.text
    : node.kind === ts.SyntaxKind.TrueKeyword ? true : node.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
  function forwards(fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression) {
    const prop = fn.parameters[0]?.name;
    if (!prop || !ts.isObjectBindingPattern(prop) || !fn.body) return false;
    const binding = prop.elements.find(({ propertyName, name, dotDotDotToken }) =>
      !dotDotDotToken && ts.isIdentifier(name) && (propertyName ?? name).getText(source) === "children")?.name;
    if (!binding || !ts.isIdentifier(binding)) return false;
    const childName = binding.text;
    let childReferences = 0;
    function findReferences(node: ts.Node) {
      if (ts.isIdentifier(node) && node.text === childName) childReferences += 1;
      ts.forEachChild(node, findReferences);
    }
    findReferences(fn.body);
    if (childReferences !== 1) return false;
    let markup: ts.Expression | undefined = ts.isBlock(fn.body) ? undefined : fn.body;
    if (ts.isBlock(fn.body)) {
      const returns: ts.ReturnStatement[] = [];
      function collect(node: ts.Node) {
        if (ts.isFunctionLike(node)) return;
        if (ts.isReturnStatement(node)) returns.push(node);
        else ts.forEachChild(node, collect);
      }
      collect(fn.body);
      if (returns.length !== 1 || returns[0].parent !== fn.body) return false;
      markup = returns[0].expression;
    }
    if (markup && ts.isParenthesizedExpression(markup)) markup = markup.expression;
    function countSlots(node: ts.Node | undefined): number {
      if (!node) return 0;
      if (ts.isJsxExpression(node) && node.expression && ts.isIdentifier(node.expression)) {
        return node.expression.text === childName ? 1 : 0;
      }
      if (ts.isJsxFragment(node)) return node.children.reduce((sum, child) => sum + countSlots(child), 0);
      if (!ts.isJsxElement(node) || !ts.isIdentifier(node.openingElement.tagName) ||
          !/^[a-z]/.test(node.openingElement.tagName.text) || inspectPresentation(node.openingElement, isLiteral) !== "visible") return 0;
      return node.children.reduce((sum, child) => sum + countSlots(child), 0);
    }
    return countSlots(markup) === 1;
  }
  for (const statement of source.statements) {
    if (ts.isExportAssignment(statement) && (ts.isArrowFunction(statement.expression) || ts.isFunctionExpression(statement.expression))) {
      if (forwards(statement.expression)) exports.add("default");
    } else if (ts.isFunctionDeclaration(statement) && statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) && forwards(statement)) {
      exports.add(statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword) ? "default" : statement.name?.text ?? "");
    } else if (ts.isVariableStatement(statement) && statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) && forwards(initializer)) {
          exports.add(name.text);
        }
      }
    }
  }
  return exports;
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
  incoming?: { context: RenderContext; markup: MarkupNode };
  anchors: string[];
  ancestorIds: string[];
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
  return context.certain && markup.renderedBy.get(context.exportName)?.confirmed === true;
}

export function readConfirmedMarkupText(context: RenderContext, markup: MarkupNode): string {
  return isConfirmedMarkup(context, markup) ? markup.renderedBy.get(context.exportName)?.text ?? "" : "";
}

export function readConfirmedMarkupImageSource(context: RenderContext, markup: MarkupNode): string {
  return isConfirmedMarkup(context, markup) ? markup.renderedBy.get(context.exportName)?.imageSource ?? "" : "";
}

/** Follows imported components actually used as JSX, including Next layouts. */
export function buildStructuralSnapshot(
  files: readonly Pick<CodeFile, "path" | "content">[],
  cache: Map<string, { content: string; markup: MarkupNode[]; forwardingImports?: string }> = new Map(),
): StructuralSnapshot {
  const fileMap = new Map(files.map((file) => [file.path, file]));
  const wrappers = new Map(files.flatMap((file) => {
    const exports = readForwardingExports(file);
    return exports.size > 0 ? [[file.path, exports] as const] : [];
  }));
  const markupByPath = new Map(files.map(({ path, content }) => {
    const forwarding = new Set<string>();
    if (wrappers.size && content.includes("<") && isGuardablePath(path)) {
      const source = createTsxSourceFile(/\.js$/i.test(path) ? path + "x" : path, content);
      for (const [local, { source: specifier, name }] of importedBindings(source)) {
        const target = resolveLocalImportPath(fileMap, path, specifier);
        if (target && wrappers.get(target)?.has(name)) forwarding.add(local);
      }
    }
    const forwardingImports = [...forwarding].join("\0");
    const cached = cache.get(path);
    if (cached?.content === content && cached.forwardingImports === forwardingImports) return [path, cached.markup] as const;
    const markup = extractMarkup(path, content, forwarding);
    cache.set(path, { content, markup, forwardingImports });
    return [path, markup] as const;
  }));
  const contextsByRoute = new Map<string, RenderContext[]>();
  const reachablePaths = new Set<string>();
  const occurrences: StructuralOccurrence[] = [];
  const rootContext = (path: string, routed = true): RenderContext => ({
    path, exportName: "default", certain: routed,
    markup: (markupByPath.get(path) ?? []).filter((item) => !routed || item.renderedBy.has("default")),
    chain: [path], anchors: [], ancestorIds: [], scopes: [], regions: [], section: [], invocationKeys: [],
  });
  function collect(context: RenderContext, route: string | null) {
    const { path, chain, scopes, anchors, section } = context;
    const edges = context.markup.flatMap((markup) => {
      const binding = markup.importBinding;
      if (!binding) return [];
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
        incoming: { context, markup },
        anchors: [...anchors, ...markup.anchors],
        ancestorIds: [...context.ancestorIds, ...markup.ancestorIds, ...(markup.domId ? [markup.domId] : [])],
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
