import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import { isConfirmedMarkup, type StructuralSnapshot } from "@/lib/gen/context/structural-markup";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";

/** Marks the opening frame that the image phase added itself. Without a photo it is removed, never drawn as a graphic. */
export const INSERTED_OPENING_ATTRIBUTE = "data-stock-photo-inserted";

type JsxNode = ts.JsxElement | ts.JsxSelfClosingElement;
type RenderContext = NonNullable<ReturnType<StructuralSnapshot["contextsByRoute"]["get"]>>[number];
type Span = { start: number; end: number };

const LOGO_OR_ICON = uWordRegex("logo(?:s|typ(?:en|er)?)?|emblem|ordmärke(?:t)?|wordmark|favicon|ikon(?:en|er)?|icons?|avatar(?:er|s)?");
const LOGO_OR_ICON_COMPONENT = /(?:^|[a-z\d])(?:Logo|Logotype|Icon|Emblem|Wordmark|Brandmark|BrandMark|Avatar|Favicon)(?=[A-Z\d]|$)/;
const MEDIA_TAGS = new Set(["video", "canvas", "Canvas", "iframe", "object", "embed", "picture", "img", "Image"]);

function openingOf(node: JsxNode) {
  return ts.isJsxElement(node) ? node.openingElement : node;
}

function isJsxNode(node: ts.Node): node is JsxNode {
  return ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
}

export function jsxTag(node: JsxNode, source: ts.SourceFile) {
  return openingOf(node).tagName.getText(source);
}

/** Static attribute value: `true` for a bare attribute, "" for a dynamic value, undefined when absent or false. */
export function jsxAttributeValue(node: JsxNode, name: string): string | true | undefined {
  const attribute = openingOf(node).attributes.properties.find((property): property is ts.JsxAttribute =>
    ts.isJsxAttribute(property) && ts.isIdentifier(property.name) && property.name.text === name);
  if (!attribute) return undefined;
  const initializer = attribute.initializer;
  if (!initializer) return true;
  if (ts.isStringLiteral(initializer)) return initializer.text;
  const expression = ts.isJsxExpression(initializer) ? initializer.expression : undefined;
  if (expression && (ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression))) return expression.text;
  if (expression?.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expression?.kind === ts.SyntaxKind.FalseKeyword) return undefined;
  return "";
}

function styleValues(node: JsxNode): Map<string, string> {
  const values = new Map<string, string>();
  const attribute = openingOf(node).attributes.properties.find((property): property is ts.JsxAttribute =>
    ts.isJsxAttribute(property) && ts.isIdentifier(property.name) && property.name.text === "style");
  const expression = attribute?.initializer && ts.isJsxExpression(attribute.initializer) ? attribute.initializer.expression : undefined;
  if (!expression || !ts.isObjectLiteralExpression(expression)) return values;
  for (const property of expression.properties) {
    if (!ts.isPropertyAssignment(property) || (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name))) continue;
    const value = property.initializer;
    if (ts.isStringLiteralLike(value) || ts.isNumericLiteral(value)) values.set(property.name.text, value.text);
  }
  return values;
}

/** Utility without its variants. A colon inside brackets belongs to the
 * value, such as the scheme of a full background URL. */
function utilityOf(token: string) {
  let depth = 0;
  let cut = 0;
  for (let index = 0; index < token.length; index++) {
    if (token[index] === "[") depth++;
    else if (token[index] === "]") depth = Math.max(0, depth - 1);
    else if (token[index] === ":" && depth === 0) cut = index + 1;
  }
  return token.slice(cut).replace(/^!|!$/g, "");
}

function classTokens(node: JsxNode) {
  const value = jsxAttributeValue(node, "className");
  return typeof value === "string" ? value.split(/\s+/).filter(Boolean).map(utilityOf) : [];
}

function cssLength(value: string) {
  const bracket = /^\[(\d*\.?\d+)(px|rem)\]$/.exec(value);
  if (bracket) return bracket[2] === "px" ? Number(bracket[1]) : Number(bracket[1]) * 16;
  return /^\d*\.?\d+$/.test(value) ? Number(value) * 4 : undefined;
}

/** Icon or avatar size from attributes or utilities, with no larger size alongside. */
function isSmall(node: JsxNode) {
  const dimensions = ["width", "height"].map((name) => jsxAttributeValue(node, name))
    .flatMap((value) => typeof value === "string" && /^\d+$/.test(value) ? [Number(value)] : []);
  if (dimensions.length && dimensions.every((value) => value <= 64)) return true;
  // `h-10 w-auto` is logo-sized: auto takes its size from the other side, and
  // an aspect ratio on an icon-sized box stays icon-sized.
  const sizes = classTokens(node).flatMap((token) => {
    const match = /^(?:size|h|w|min-h|min-w)-(.+)$/.exec(token);
    if (!match) return [];
    if (/^(?:full|screen|svh|dvh|lvh)$/.test(match[1])) return [Infinity];
    const length = cssLength(match[1]);
    return length === undefined ? [] : [length];
  });
  return sizes.length > 0 && Math.max(...sizes) <= 48;
}

function opacity(node: JsxNode) {
  const fromStyle = styleValues(node).get("opacity");
  if (fromStyle && Number.isFinite(Number(fromStyle))) return Number(fromStyle);
  for (const token of classTokens(node)) {
    const match = /^opacity-(?:(\d+)|\[(\d*\.?\d+)(%?)\])$/.exec(token);
    if (match) return match[1] ? Number(match[1]) / 100 : Number(match[2]) / (match[3] ? 100 : 1);
  }
  return 1;
}

/** A faint texture or glow. Opacity 0 is the start of an entrance animation, not a texture. */
function isFaint(node: ts.Node): boolean {
  for (let current: ts.Node = node; isJsxNode(current); current = current.parent) {
    const value = opacity(current);
    if (value > 0 && value <= 0.2) return true;
  }
  return false;
}

/** Hidden layer behind the content: a pattern, texture or glow. */
function isDecorLayer(node: JsxNode) {
  const hidden = jsxAttributeValue(node, "aria-hidden");
  return (hidden === true || hidden === "true") && jsxAttributeValue(node, "role") !== "img" &&
    (opacity(node) <= 0.4 || classTokens(node).some((token) => token === "pointer-events-none" || token.startsWith("-z-")));
}

function labelText(node: JsxNode) {
  return ["alt", "aria-label", "title", "src", "className", "id"]
    .map((name) => jsxAttributeValue(node, name)).filter((value): value is string => typeof value === "string").join(" ");
}

/** An image, illustration, video or background picture that carries the first view.
 * Logos, icons, avatars, faint textures and hidden patterns do not count. */
export function isOwnOpeningVisual(node: JsxNode, source: ts.SourceFile): boolean {
  if (jsxAttributeValue(node, "data-stock-photo-fallback") !== undefined ||
      jsxAttributeValue(node, "data-sajtmaskin-hero-media") !== undefined) return true;
  const tag = jsxTag(node, source);
  if (LOGO_OR_ICON.test(labelText(node)) || LOGO_OR_ICON_COMPONENT.test(tag) || isSmall(node) || isFaint(node)) return false;
  if (MEDIA_TAGS.has(tag)) return true;
  const background = [styleValues(node).get("backgroundImage") ?? "", ...classTokens(node).filter((token) => token.startsWith("bg-["))]
    .find((value) => /url\(/.test(value));
  // A photo behind the content counts; a hidden drawn pattern behind it does not.
  if (background) return !(isDecorLayer(node) && /\.svg\b|data:image\/svg/i.test(background));
  if (isDecorLayer(node)) return false;
  if (jsxAttributeValue(node, "role") === "img") return !isShortText(node);
  if (tag !== "svg") return false;
  const titled = ts.isJsxElement(node) && node.children.some((child) => ts.isJsxElement(child) && jsxTag(child, source) === "title");
  const body = ts.isJsxElement(node) ? node.closingElement.getStart(source) - node.openingElement.end : 0;
  return titled || jsxAttributeValue(node, "aria-label") !== undefined ||
    jsxAttributeValue(node, "aria-labelledby") !== undefined || body > 200;
}

function visibleChildren(parent: ts.JsxElement | ts.JsxFragment) {
  return parent.children.filter((child) =>
    !(ts.isJsxText(child) && !child.text.trim()) && !(ts.isJsxExpression(child) && !child.expression));
}

/** An emoji or symbol marked as an image: only a few characters of text inside. */
function isShortText(node: JsxNode) {
  if (!ts.isJsxElement(node)) return false;
  const children = visibleChildren(node);
  return children.length > 0 && children.every((child) => ts.isJsxText(child)) &&
    children.map((child) => (child as ts.JsxText).text.trim()).join("").length <= 4;
}

/** Another main heading (h1/h2) than the page heading and its subtitle. */
function containsOtherHeading(node: ts.Node, own: ReadonlySet<ts.Node>, source: ts.SourceFile): boolean {
  if (!own.has(node) && ts.isJsxElement(node) && /^h[12]$/.test(jsxTag(node, source))) return true;
  return ts.forEachChild(node, (child) => containsOtherHeading(child, own, source) || undefined) ?? false;
}

const spanOf = (node: ts.Node, source: ts.SourceFile): Span => ({ start: node.getStart(source), end: node.end });

/** The heading's first view: its section, header or article. Without one, the
 * largest wrapper that holds no other main heading, and inside the first wrapper
 * that does, the heading's stretch of children up to the neighbouring main
 * headings. An h2 right after the h1 is its subtitle and never a boundary. */
export function openingHeadingContainer(heading: ts.JsxElement, source: ts.SourceFile): Span {
  for (let node: ts.Node = heading.parent; node && !ts.isSourceFile(node); node = node.parent) {
    if (ts.isJsxElement(node) && (/^(?:section|header|article)$/.test(jsxTag(node, source)) ||
        jsxAttributeValue(node, "data-sajtmaskin-hero") !== undefined)) return spanOf(node, source);
  }
  const own = new Set<ts.Node>([heading]);
  if (ts.isJsxElement(heading.parent) || ts.isJsxFragment(heading.parent)) {
    const siblings = visibleChildren(heading.parent);
    const next = siblings[siblings.indexOf(heading) + 1];
    if (next && ts.isJsxElement(next) && jsxTag(next, source) === "h2") own.add(next);
  }
  let container: ts.Node = heading;
  for (let node: ts.Node = heading.parent; node && !ts.isSourceFile(node); node = node.parent) {
    if (ts.isParenthesizedExpression(node)) continue;
    if (!ts.isJsxElement(node) && !ts.isJsxFragment(node)) break;
    if (containsOtherHeading(node, own, source)) {
      const children = visibleChildren(node);
      let first = children.indexOf(container as ts.JsxChild);
      if (first < 0) break;
      let last = first;
      while (first > 0 && !containsOtherHeading(children[first - 1], own, source)) first--;
      while (last < children.length - 1 && !containsOtherHeading(children[last + 1], own, source)) last++;
      return { start: children[first].getStart(source), end: children[last].end };
    }
    container = node;
  }
  return spanOf(container, source);
}

export function findJsxNode(source: ts.SourceFile, { start, end }: Span): JsxNode | undefined {
  let found: JsxNode | undefined;
  function visit(node: ts.Node) {
    if (found || node.end < end || node.pos > start) return;
    if (isJsxNode(node) && node.getStart(source) === start && node.end === end) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

function isFallbackGraphic(node: ts.Node) {
  return isJsxNode(node) && jsxAttributeValue(node, "data-stock-photo-fallback") !== undefined;
}

/** What earlier image passes left under the heading: fallback graphics and inserted frames. */
function isOpeningResidue(node: ts.Node) {
  return isFallbackGraphic(node) || (isJsxNode(node) && jsxAttributeValue(node, INSERTED_OPENING_ATTRIBUTE) !== undefined);
}

function isTag(node: ts.Node | undefined, source: ts.SourceFile, tag: string): node is JsxNode {
  return node !== undefined && isJsxNode(node) && jsxTag(node, source) === tag;
}

/** The intro: a paragraph, or a block that starts with one. */
function isIntro(node: ts.Node | undefined, source: ts.SourceFile) {
  return isTag(node, source, "p") || (node !== undefined && ts.isJsxElement(node) && isTag(visibleChildren(node)[0], source, "p"));
}

/** Media between the heading and the intro: the node, or the wrapper that
 * holds nothing else, when an h1 comes right before and the intro right after.
 * Earlier fallback graphics and inserted frames in between are skipped. */
export function headingIntroGap(node: JsxNode, source: ts.SourceFile): JsxNode | undefined {
  let target: JsxNode = node;
  while (ts.isJsxElement(target.parent) && visibleChildren(target.parent).length === 1 &&
      /^(?:div|span|figure|picture)$/.test(jsxTag(target.parent, source)) &&
      jsxAttributeValue(target.parent, "id") === undefined) {
    target = target.parent;
  }
  // A saved graphic keeps the frame's captions beside it in a fragment.
  let anchor: ts.Node = target;
  while (ts.isJsxFragment(anchor.parent) && visibleChildren(anchor.parent)[0] === anchor) anchor = anchor.parent;
  const parent = anchor.parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return undefined;
  const siblings = visibleChildren(parent).filter((sibling) => sibling === anchor || !isOpeningResidue(sibling));
  const index = siblings.indexOf(anchor as ts.JsxChild);
  return isTag(siblings[index - 1], source, "h1") && isIntro(siblings[index + 1], source) ? target : undefined;
}

/** The earlier image phase inserted its opening exactly at the end of `</h1>`.
 * A saved graphic with only other graphics between it and the heading is that one. */
export function abutsHeading(node: JsxNode, source: ts.SourceFile) {
  const parent = node.parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return false;
  const children = [...parent.children];
  for (let index = children.indexOf(node as ts.JsxChild) - 1; index >= 0; index--) {
    if (isOpeningResidue(children[index])) continue;
    return isTag(children[index], source, "h1");
  }
  return false;
}

/** No content of its own: self-closing or only whitespace inside. */
export function isChildless(node: JsxNode) {
  return ts.isJsxSelfClosingElement(node) || visibleChildren(node).length === 0;
}

/** The first element of a text block: nothing before it and a paragraph right after. */
export function opensTextBlock(node: JsxNode, source: ts.SourceFile) {
  const parent = node.parent;
  if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return false;
  const siblings = visibleChildren(parent);
  const next = siblings[1];
  return siblings[0] === node && next !== undefined && isJsxNode(next) && jsxTag(next, source) === "p";
}

/** The frame this phase inserted, when the node is that frame or sits inside it.
 * Only a figure that holds nothing but the photo, its credit and crop style. */
export function insertedOpeningFrame(node: JsxNode, source: ts.SourceFile): JsxNode | undefined {
  for (let current: ts.Node = node; isJsxNode(current); current = current.parent) {
    if (jsxAttributeValue(current, INSERTED_OPENING_ATTRIBUTE) === undefined) continue;
    const photoOnly = ts.isJsxSelfClosingElement(current) || visibleChildren(current).every((child) =>
      isJsxNode(child) && /^(?:img|Image|picture|figcaption|style)$/.test(jsxTag(child, source)));
    return jsxTag(current, source) === "figure" && photoOnly ? current : undefined;
  }
  return undefined;
}

/** Does the mounted homepage already show its own visual in the heading's first view? */
export function firstViewHasOwnVisual(params: {
  home: readonly RenderContext[];
  homepageFiles: ReadonlySet<string>;
  files: ReadonlyMap<string, { content: string }>;
  headingPath: string;
  heading: Span;
  container: Span;
}): boolean {
  const { home, homepageFiles, files, headingPath, heading, container } = params;
  const inside = ({ end }: { end: number }, span: Span) => end > span.start && end <= span.end;
  const indexes = new Map<string, Map<number, JsxNode[]>>();
  function nodesAt(path: string, end: number, tag: string) {
    let index = indexes.get(path);
    if (!index) {
      const nodes = new Map<number, JsxNode[]>();
      const visit = (node: ts.Node) => {
        if (isJsxNode(node)) nodes.set(node.end, [...nodes.get(node.end) ?? [], node]);
        ts.forEachChild(node, visit);
      };
      visit(createTsxSourceFile(path, files.get(path)?.content ?? ""));
      indexes.set(path, index = nodes);
    }
    return (index.get(end) ?? []).filter((node) => jsxTag(node, node.getSourceFile()) === tag);
  }
  function scopeOf(context: RenderContext): "self" | "child" | undefined {
    if (context.path === headingPath) return "self";
    for (let current = context; current.incoming; current = current.incoming.context) {
      const { context: parent, markup } = current.incoming;
      if (LOGO_OR_ICON_COMPONENT.test(markup.tag) ||
          nodesAt(parent.path, markup.end, markup.tag).some((node) => isFaint(node))) return undefined;
      if (parent.path === headingPath) return inside(markup, container) && !inside(markup, heading) ? "child" : undefined;
    }
    return undefined;
  }
  for (const context of home) {
    if (!homepageFiles.has(context.chain[0])) continue;
    const scope = scopeOf(context);
    if (!scope) continue;
    for (const markup of context.markup) {
      if (!isConfirmedMarkup(context, markup)) continue;
      if (scope === "self" && (!inside(markup, container) || inside(markup, heading))) continue;
      if (nodesAt(context.path, markup.end, markup.tag).some((node) => isOwnOpeningVisual(node, node.getSourceFile()))) return true;
    }
  }
  return false;
}
