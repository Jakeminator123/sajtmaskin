import ts from "typescript";
import type { InitHeroChoice } from "@/lib/builder/init-build-choices";
import type { CodeFile } from "@/lib/gen/parser";
import { countParseErrors, createTsxSourceFile } from "./import-binding-ast";

type Element = ts.JsxElement | ts.JsxSelfClosingElement;

// Allow an ordinary image (including Next Image with fill) to size its own frame.
// Only photo frames may change height. Never collapse a heading or a full hero section.
const heroImage = 'img:is([data-sajtmaskin-hero-media], [data-stock-photo-role="hero"], [data-stock-photo-crop^="hero:"])';
const frame = ':is(figure, picture, [data-stock-photo-frame], [data-sajtmaskin-hero-media]):not(:has(h1, h2, video))';
const mobilePhotoStyle = `/* sajtmaskin:mobile-hero-photo */
@media (max-width: 767px) {
  ${frame}:has(${heroImage}),
  ${frame}[data-sajtmaskin-hero-media]:has(img),
  [data-sajtmaskin-hero-media] :is(div, span, picture):has(img):not(:has(h1, h2, video)) {
    aspect-ratio: auto !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: none !important;
  }
  ${heroImage}, [data-sajtmaskin-hero-media] img {
    display: block;
    position: relative !important;
    inset: auto !important;
    width: 100% !important;
    height: auto !important;
    min-height: 0 !important;
    max-height: 75svh !important;
    aspect-ratio: auto !important;
    object-fit: contain !important;
  }
}`;

/** Covers marked customer and materialized opening photos, including those in a separate hero component. */
export function fitMobileHeroPhotos(files: CodeFile[]): CodeFile[] {
  const css = files.find((file) => /^(?:src\/)?app\/globals\.css$/.test(file.path.replace(/\\/g, "/")));
  if (!css || css.content.includes("/* sajtmaskin:mobile-hero-photo */")) return files;
  // The marker may be on a wrapper or an aliased component. Match the rendered img in CSS.
  const hasHero = files.some((file) => {
    if (!/\.[jt]sx?$/.test(file.path)) return false;
    if (/data-stock-photo-(?:role=["']hero["']|crop=["']hero:)/u.test(file.content)) return true;
    if (!file.content.includes("data-sajtmaskin-hero-media")) return false;
    return elementsIn(createTsxSourceFile(file.path, file.content)).some((el) =>
      tag(el) !== "video" && hasMarker(el, "data-sajtmaskin-hero-media"));
  });
  if (!hasHero) return files;
  return files.map((file) => file === css ? { ...css, content: `${css.content}\n${mobilePhotoStyle}\n` } : file);
}
const isElement = (node: ts.Node): node is Element =>
  ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node);
const opening = (el: Element) => (ts.isJsxElement(el) ? el.openingElement : el);
const tag = (el: Element) => opening(el).tagName.getText();

function attribute(el: Element, name: string) {
  return opening(el).attributes.properties.find(
    (attr): attr is ts.JsxAttribute => ts.isJsxAttribute(attr) && attr.name.getText() === name,
  );
}

function hasMarker(el: Element, name: string) {
  const attr = attribute(el, name);
  return (
    !!attr &&
    (!attr.initializer ||
      ts.isStringLiteral(attr.initializer) ||
      (ts.isJsxExpression(attr.initializer) &&
        attr.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword))
  );
}

function elementsIn(root: ts.Node): Element[] {
  const result: Element[] = [];
  function visit(node: ts.Node) {
    if (isElement(node)) result.push(node);
    ts.forEachChild(node, visit);
  }
  visit(root);
  return result;
}

/** Only ordinary, unconditional JSX containers can establish the same DOM ancestry. */
function pathToHero(el: Element, hero: Element) {
  const chain: Element[] = [el];
  while (el !== hero) {
    if (!ts.isJsxElement(el.parent) || !/^[a-z][a-z0-9-]*$/.test(tag(el.parent))) return [];
    el = el.parent;
    chain.unshift(el);
  }
  return chain;
}

function literalClass(el: Element): ts.StringLiteral | undefined {
  const value = attribute(el, "className")?.initializer;
  return value && ts.isStringLiteral(value) ? value : undefined;
}

const breakpoint = /^(?:(?:max-)?(?:sm|md|lg|xl|2xl):)*/;
// A declared track count or an explicit list of independent tracks is provably
// multi-column. Preserve capped single tracks, template areas and CSS variables.
const multiColumn =
  /^grid-cols-(?:[2-9]|[1-9]\d+|\[(?:[\d.]+(?:fr|%|px|rem)|auto)(?:_(?:[\d.]+(?:fr|%|px|rem)|auto))+\])$/;

function stackClasses(classes: string): string | null {
  const tokens = classes.split(/\s+/);
  const utilities = tokens.map((token) => token.replace(breakpoint, ""));
  if (!utilities.some((utility) => /^(?:inline-)?(?:grid|flex)$/.test(utility))) return null;
  if (
    utilities.some(
      (utility) =>
        utility.startsWith("grid-cols-") && utility !== "grid-cols-1" && !multiColumn.test(utility),
    )
  )
    return null;
  // Named areas, row tracks, conditional layout variants and custom placement may
  // govern other children. Leave those designs for the browser check.
  if (
    utilities.some((utility) =>
      /(?:grid-flow-|grid-rows-|grid-template|grid-auto|grid-area|[:!]grid-cols-|[:!]flex-(?:row|col)|flex-wrap|!$)/.test(
        utility,
      ),
    )
  )
    return null;
  const changed = classes.replace(/\S+/g, (token) => {
    const prefix = token.match(breakpoint)![0];
    const utility = token.slice(prefix.length);
    if (multiColumn.test(utility)) return prefix + "grid-cols-1";
    if (/^flex-(?:row|row-reverse|col-reverse)$/.test(utility)) return prefix + "flex-col";
    return token;
  });
  // Bare flex defaults to row, even when display:flex starts at a breakpoint.
  if (
    utilities.some((utility) => /^(?:inline-)?flex$/.test(utility)) &&
    !changed.split(/\s+/).includes("flex-col")
  )
    return changed + " flex-col";
  return changed;
}

function rewritablePath(path: Element[]): boolean {
  return path.every((el) => {
    if (opening(el).attributes.properties.some(ts.isJsxSpreadAttribute) || attribute(el, "style"))
      return false;
    const classes = literalClass(el);
    if (attribute(el, "className") && !classes) return false;
    return !classes?.text
      .split(/\s+/)
      .some((token) =>
        /(?:^|:)!?(?:(?:absolute|fixed|sticky)$|-?(?:translate|rotate|scale|top|bottom|inset|order|col|row)-|-(?:mt|mb|my)-|(?:mt|mb|my)-\[-)/.test(
          token,
        ),
      );
  });
}

function isSelectedMedia(el: Element, kind: "image" | "video", file: ts.SourceFile): boolean {
  if (kind === "video") return tag(el) === "video";
  if (tag(el) === "img") return true;
  return file.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === "next/image" &&
      statement.importClause?.name?.text === tag(el) &&
      !attribute(el, "fill"),
  );
}

function repairPage(
  file: CodeFile,
  choice: Exclude<InitHeroChoice, { kind: "none" }>,
): string | null {
  if (!file.content.includes("data-sajtmaskin-hero-media")) return null;
  const source = createTsxSourceFile(file.path, file.content);
  const roots = elementsIn(source).filter((el) => hasMarker(el, "data-sajtmaskin-hero"));
  if (roots.length !== 1 || !["section", "header", "div"].includes(tag(roots[0]))) return null;
  const children = elementsIn(roots[0]);
  const headings = children.filter((el) => tag(el) === "h1");
  const marked = children.filter((el) => hasMarker(el, "data-sajtmaskin-hero-media"));
  if (
    headings.length !== 1 ||
    marked.length !== 1 ||
    !isSelectedMedia(marked[0], choice.kind, source)
  )
    return null;

  const titlePath = pathToHero(headings[0], roots[0]);
  const mediaPath = pathToHero(marked[0], roots[0]);
  const split = titlePath.findIndex((el, index) => el !== mediaPath[index]);
  if (split < 1 || !mediaPath[split]) return null;
  const layout = titlePath[split - 1];
  if (
    !ts.isJsxElement(layout) ||
    !rewritablePath([...titlePath.slice(split - 1), ...mediaPath.slice(split)])
  )
    return null;
  const blocks = layout.children.filter(
    (node) =>
      !(ts.isJsxText(node) && !node.text.trim()) && !(ts.isJsxExpression(node) && !node.expression),
  );
  if (
    blocks.length !== 2 ||
    !blocks.includes(titlePath[split]) ||
    !blocks.includes(mediaPath[split])
  )
    return null;

  const classes = literalClass(layout);
  if (!classes) return null;
  const stacked = stackClasses(classes.text);
  if (stacked === null) return null;
  const swap = (blocks[0] === mediaPath[split]) !== (choice.placement === "before-title");
  if (!swap && stacked === classes.text) return null;
  if (countParseErrors(file.content, file.path)) return null;

  let code = file.content;
  if (swap) {
    const [first, second] = blocks;
    const a = first.getStart(source),
      b = second.getStart(source);
    code =
      code.slice(0, a) +
      code.slice(b, second.end) +
      code.slice(first.end, b) +
      code.slice(a, first.end) +
      code.slice(second.end);
  }
  // The layout attribute precedes both children, so its original offsets remain valid.
  code = code.slice(0, classes.getStart(source) + 1) + stacked + code.slice(classes.end - 1);
  return countParseErrors(code, file.path) === 0 ? code : null;
}

/** Apply only an explicit homepage choice. Ambiguous/component-owned layouts stay intact. */
export function repairSelectedHeroPlacement(files: CodeFile[], choice?: InitHeroChoice) {
  if (!choice || choice.kind === "none") return files;
  const pages = files.filter((file) =>
    /^(?:src\/)?app\/(?:\([^/]+\)\/)*page\.(?:tsx|jsx|js)$/.test(file.path.replace(/\\/g, "/")),
  );
  if (pages.length !== 1) return files;
  const page = pages[0];
  const content = repairPage(page, choice);
  return content === null
    ? files
    : files.map((file) => (file === page ? { ...page, content } : file));
}
