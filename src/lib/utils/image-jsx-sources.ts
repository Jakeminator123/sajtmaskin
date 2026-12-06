import ts from "typescript";
import { createIsolatedSourceChecker, createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";

export type ImageLiteralSpan = {
  start: number;
  end: number;
  attributeQuote?: string;
};
export type ImageResolvedAttribute = ImageLiteralSpan & {
  value: string | number | boolean | Record<string, string | number>;
};

export type ImageSlotContainer = { key: string; end: number; hasUnresolvedImage?: boolean };
export type StockPhotoCreditSpan = ImageLiteralSpan & {
  source?: string;
  tag: "figcaption" | "span";
  hasUnresolvedImage?: boolean;
};
export type DynamicImageSlot = {
  source: string;
  collections: ReadonlySet<string>;
  media: ImageLiteralSpan;
  alt?: ImageLiteralSpan & { source: string; quoted: boolean };
  key?: ImageLiteralSpan;
  followingExpression?: ImageLiteralSpan;
  wrapperFragment?: ImageLiteralSpan;
  control?: {
    span: ImageLiteralSpan;
    key?: ImageLiteralSpan;
    followingExpressions: ImageLiteralSpan[];
    canMoveCredit: boolean;
  };
};

export type ImageSourceSpan = ImageLiteralSpan & {
  url: string;
  alt: string;
  legacyScalar?: true;
  stockSlot?: {
    role?: string;
    subject?: string;
    avoid?: string;
    width?: number;
    height?: number;
    priority: boolean;
    altSpan?: ImageLiteralSpan;
    fallbackFrame?: ImageLiteralSpan & { captions: ImageLiteralSpan[] };
    frameCrop?: { props: ImageLiteralSpan[]; staticAttrs: ImageResolvedAttribute[]; propsEnd: number; key: string };
    image: ImageLiteralSpan;
    media: ImageLiteralSpan;
    staticMediaAttrs: ImageResolvedAttribute[];
    photo: ImageLiteralSpan;
    containerKey?: string;
    tag: string;
    props: ImageLiteralSpan[];
    propsEnd: number;
    crop?: string;
    heroMedia: boolean;
    fills: boolean;
    mediaIsChild: boolean;
    sourceSets: ImageLiteralSpan[];
    creditAt?: number;
    hasCaption?: boolean;
    credit?: StockPhotoCreditSpan;
    unoptimized?: ImageLiteralSpan;
  };
};

const SAVED_PHOTO_PROPS = new Set([
  "alt", "src", "srcSet", "srcset", "className", "style", "width", "height", "fill", "sizes",
  "data-stock-photo-role", "data-stock-photo-subject", "data-stock-photo-avoid",
]);

const JSX_NAMED_ENTITIES = new Map([
  ["amp", "&"], ["quot", '"'], ["apos", "'"], ["lt", "<"], ["gt", ">"], ["nbsp", "\u00a0"],
]);
const COLLECTION_PRESERVING_METHODS = new Set(["filter", "slice", "sort", "reverse", "toSorted", "toReversed"]);
const INTERACTIVE_TAG = /^(?:a|button|label|summary|select|textarea|option|Link|Button)(?:$|\.)/u;
const INTERACTIVE_ROLE = /^(?:button|link|menuitem(?:checkbox|radio)?|option|tab|checkbox|radio|switch|combobox)$/u;

function decodeJsxAttributeValue(value: string) {
  return value.replace(/&(?:([a-zA-Z]+)|#(?:(\d+)|x([\da-fA-F]+)));/g, (entity, name, decimal, hex) => {
    if (name) return JSX_NAMED_ENTITIES.get(name) ?? entity;
    const codePoint = Number.parseInt(decimal ?? hex, decimal ? 10 : 16);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
    expression = expression.expression;
  }
  return expression;
}

function jsxAttribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return node.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && ts.isIdentifier(property.name) && property.name.text === name,
  );
}

/** Rewrite the image use site while leaving the value available to links and videos. */
export function collectJsxImageSources(
  file: { name: string; content: string },
  { includeStockSlots = false, containers, stockCredits, dynamicImages }: {
    includeStockSlots?: boolean;
    containers?: ImageSlotContainer[];
    stockCredits?: StockPhotoCreditSpan[];
    dynamicImages?: DynamicImageSlot[];
  } = {},
): ImageSourceSpan[] {
  const source = createTsxSourceFile(`/image-source.${file.name.split(".").pop()}`, file.content);
  const refs: ImageSourceSpan[] = [];
  const elements: ts.JsxOpeningLikeElement[] = [];
  const containerElements: ts.JsxElement[] = [];
  const creditElements: Array<ts.JsxElement | ts.JsxSelfClosingElement> = [];
  const identifiers: ts.Identifier[] = [];
  const declarations: ts.VariableDeclaration[] = [];
  const unresolvedCredits = new Set<number>();
  const unresolvedContainers = new Set<number>();

  function visit(node: ts.Node) {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
        ts.isIdentifier(node.tagName) && (node.tagName.text === "img" || node.tagName.text === "Image")) {
      elements.push(node);
    }
    if (ts.isIdentifier(node)) identifiers.push(node);
    if (containers && ts.isJsxElement(node)) containerElements.push(node);
    if (stockCredits && (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))) creditElements.push(node);
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name) &&
        /(?:image|photo|picture|thumbnail|poster|logo)(?:url|src)?$/i.test(node.name.text)) {
      declarations.push(node);
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  let checker: ts.TypeChecker | undefined;
  let usages: Map<ts.Symbol, ts.Identifier[]> | undefined;

  function symbolAt(identifier: ts.Identifier) {
    checker ??= createIsolatedSourceChecker(source);
    // In a shorthand or export specifier, resolve the underlying local value.
    if (ts.isShorthandPropertyAssignment(identifier.parent) && identifier.parent.name === identifier) {
      return checker.getShorthandAssignmentValueSymbol(identifier.parent);
    }
    if (ts.isExportSpecifier(identifier.parent)) return checker.getExportSpecifierLocalTargetSymbol(identifier.parent);
    return checker.getSymbolAtLocation(identifier);
  }

  function referencesFor(symbol: ts.Symbol): ts.Identifier[] {
    if (!usages) {
      usages = new Map();
      for (const id of identifiers) {
        const ref = symbolAt(id);
        if (ref) {
          const existing = usages.get(ref);
          if (existing) existing.push(id);
          else usages.set(ref, [id]);
        }
      }
    }
    return usages.get(symbol) ?? [];
  }

  function constant(identifier: ts.Identifier) {
    const symbol = symbolAt(identifier);
    const declaration = symbol?.valueDeclaration;
    if (!symbol || symbol.declarations?.length !== 1 || !declaration || !ts.isVariableDeclaration(declaration) ||
        !declaration.initializer || !ts.isIdentifier(declaration.name) || declaration.end > identifier.getStart(source) ||
        !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const)) return undefined;
    return { symbol, declaration, value: unwrap(declaration.initializer) };
  }

  // A const object can still be reassigned through an alias, or have mutable
  // fields. Only follow plain records used as property reads in JSX.
  function readonlyObject(binding: NonNullable<ReturnType<typeof constant>>, jsxAttributeName?: string): boolean {
    const statement = binding.declaration.parent.parent;
    if (ts.isVariableStatement(statement) && statement.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)) {
      return false;
    }
    return referencesFor(binding.symbol).every((id) => {
      if (id === binding.declaration.name) return true;
      if (jsxAttributeName && ts.isJsxExpression(id.parent) && ts.isJsxAttribute(id.parent.parent) &&
          id.parent.parent.name.getText(source) === jsxAttributeName) return true;
      let access: ts.Node = id.parent;
      if ((!ts.isPropertyAccessExpression(access) && !ts.isElementAccessExpression(access)) || access.expression !== id) return false;
      while ((ts.isParenthesizedExpression(access.parent) || ts.isAsExpression(access.parent) ||
              ts.isSatisfiesExpression(access.parent)) && access.parent.expression === access) {
        access = access.parent;
      }
      return ts.isJsxExpression(access.parent);
    });
  }

  function staticString(input: ts.Expression, depth = 0): string | undefined {
    if (depth > 4) return undefined;
    const expression = unwrap(input);
    if (ts.isStringLiteralLike(expression)) {
      return ts.isStringLiteral(expression) && ts.isJsxAttribute(expression.parent)
        ? decodeJsxAttributeValue(expression.text) : expression.text;
    }
    if (ts.isIdentifier(expression)) {
      const binding = constant(expression);
      return binding ? staticString(binding.value, depth + 1) : undefined;
    }

    const key = ts.isPropertyAccessExpression(expression) ? expression.name.text :
      ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)
        ? expression.argumentExpression.text : undefined;
    if ((!ts.isPropertyAccessExpression(expression) && !ts.isElementAccessExpression(expression)) ||
        !key || !ts.isIdentifier(expression.expression)) return undefined;

    const binding = constant(expression.expression);
    if (!binding || !ts.isObjectLiteralExpression(binding.value) || !readonlyObject(binding)) return undefined;
    const fields = new Map<string, ts.Expression>();
    for (const property of binding.value.properties) {
      if (ts.isShorthandPropertyAssignment(property)) fields.set(property.name.text, property.name);
      else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name))) {
        fields.set(property.name.text, property.initializer);
      } else return undefined;
    }
    const fieldValue = fields.get(key);
    return fieldValue ? staticString(fieldValue, depth + 1) : undefined;
  }

  function staticScalar(input: ts.Expression, depth = 0): string | number | boolean | undefined {
    if (depth > 4) return undefined;
    const string = staticString(input, depth);
    if (string !== undefined) return string;
    const expression = unwrap(input);
    if (ts.isNumericLiteral(expression)) return Number(expression.text);
    if (expression.kind === ts.SyntaxKind.TrueKeyword || expression.kind === ts.SyntaxKind.FalseKeyword) {
      return expression.kind === ts.SyntaxKind.TrueKeyword;
    }
    if (ts.isIdentifier(expression)) {
      const binding = constant(expression);
      if (binding) return staticScalar(binding.value, depth + 1);
    }
    return undefined;
  }

  function staticStyle(input: ts.Expression): Record<string, string | number> | undefined {
    let expression = unwrap(input);
    if (ts.isIdentifier(expression)) {
      const binding = constant(expression);
      if (!binding || !readonlyObject(binding, "style")) return undefined;
      expression = binding.value;
    }
    if (!ts.isObjectLiteralExpression(expression)) return undefined;
    const entries: Array<[string, string | number]> = [];
    for (const property of expression.properties) {
      if (!ts.isPropertyAssignment(property) ||
          (!ts.isIdentifier(property.name) && !ts.isStringLiteral(property.name))) return undefined;
      const value = staticScalar(property.initializer);
      if (typeof value !== "string" && typeof value !== "number") return undefined;
      entries.push([property.name.text, value]);
    }
    return Object.fromEntries(entries);
  }

  function expressionFor(attribute: ts.JsxAttribute | undefined) {
    const node = attribute?.initializer;
    return node && ts.isJsxExpression(node) ? node.expression : node;
  }

  function spanFor(expression: ts.Expression): ImageLiteralSpan {
    return {
      start: expression.getStart(source),
      end: expression.end,
      attributeQuote: ts.isJsxAttribute(expression.parent) && ts.isStringLiteral(expression)
        ? file.content[expression.getStart(source)]
        : undefined,
    };
  }

  function staticAttributes(opening: ts.JsxOpeningLikeElement, names: readonly string[]): ImageResolvedAttribute[] {
    return names.flatMap((name) => {
      const expression = expressionFor(jsxAttribute(opening, name));
      const resolved = expression && (name === "style" ? staticStyle(expression) : staticScalar(expression));
      return expression && resolved !== undefined ? [{ ...spanFor(expression), value: resolved }] : [];
    });
  }

  function containerKey(element: ts.JsxElement): string {
    const id = expressionFor(jsxAttribute(element.openingElement, "id"));
    const literalId = id && staticString(id);
    if (literalId) return JSON.stringify([element.openingElement.tagName.getText(source), literalId]);
    const opening = element.openingElement.getText(source);
    return ts.isJsxElement(element.parent) ? containerKey(element.parent) + opening : opening;
  }

  function readStockCredit(node: ts.Node): StockPhotoCreditSpan | undefined {
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return undefined;
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const tag = opening.tagName.getText(source);
    if (tag !== "figcaption" && tag !== "span") return undefined;
    const marker = jsxAttribute(opening, "data-stock-photo-credit");
    if (!marker) return undefined;
    const value = expressionFor(marker);
    return {
      start: node.getStart(source),
      end: node.end,
      source: value && staticString(value),
      tag,
    };
  }

  function creditedFragment(image: ts.JsxSelfClosingElement | ts.JsxElement) {
    const parent = image.parent;
    if (!ts.isJsxFragment(parent)) return undefined;
    const children = parent.children.filter((child) => !ts.isJsxText(child) || child.text.trim());
    return children.length === 2 && children.some(readStockCredit) ? parent : undefined;
  }

  function isStockFrame(node: ts.JsxElement) {
    const opening = node.openingElement;
    return opening.tagName.getText(source) === "figure" || jsxAttribute(opening, "data-stock-photo-frame");
  }

  function imageMedia(image: ts.JsxSelfClosingElement | ts.JsxElement) {
    const parent = image.parent;
    return ts.isJsxElement(parent) && parent.openingElement.tagName.getText(source) === "picture"
      ? parent : image;
  }

  function followingExpressions(node: ts.JsxChild): ImageLiteralSpan[] {
    const parent = node.parent;
    if (!ts.isJsxElement(parent) && !ts.isJsxFragment(parent)) return [];
    const expressions: ImageLiteralSpan[] = [];
    for (const child of parent.children.slice(parent.children.indexOf(node) + 1)) {
      if (ts.isJsxText(child) && !child.text.trim()) continue;
      if (!ts.isJsxExpression(child)) break;
      expressions.push({ start: child.getStart(source), end: child.end });
    }
    return expressions;
  }

  function surroundingImageControl(media: ts.JsxElement | ts.JsxSelfClosingElement): DynamicImageSlot["control"] {
    let control: DynamicImageSlot["control"];
    let sameScope = true;
    for (let node: ts.Node = media.parent; !ts.isSourceFile(node); node = node.parent) {
      if (ts.isJsxAttribute(node)) break;
      if (!ts.isJsxElement(node) && !ts.isJsxFragment(node)) sameScope = false;
      if (!ts.isJsxElement(node)) continue;
      const { openingElement: opening } = node;
      const role = expressionFor(jsxAttribute(opening, "role"));
      const tag = opening.tagName;
      const importClause = ts.isIdentifier(tag) ? symbolAt(tag)?.declarations?.[0] : undefined;
      const nextLink = importClause && ts.isImportClause(importClause) &&
        ts.isImportDeclaration(importClause.parent) && ts.isStringLiteral(importClause.parent.moduleSpecifier) &&
        importClause.parent.moduleSpecifier.text === "next/link";
      if (!(INTERACTIVE_TAG.test(tag.getText(source)) || nextLink ||
          ["href", "onClick", "contentEditable"].some((attr) => jsxAttribute(opening, attr)) ||
          (role && INTERACTIVE_ROLE.test(staticString(role) ?? "")))) continue;
      const key = jsxAttribute(opening, "key");
      control = {
        span: { start: node.getStart(source), end: node.end },
        key: key && { start: key.getStart(source), end: key.end },
        followingExpressions: followingExpressions(node),
        canMoveCredit: sameScope,
      };
    }
    return control;
  }

  function containingImageCredits(image: ts.JsxSelfClosingElement | ts.JsxElement): StockPhotoCreditSpan[] {
    for (let node = image.parent; node && node !== source; node = node.parent) {
      if (!ts.isJsxFragment(node) && !(ts.isJsxElement(node) && isStockFrame(node))) continue;
      const credits = node.children.map(readStockCredit).filter((credit): credit is StockPhotoCreditSpan => Boolean(credit));
      if (credits.length) return credits;
    }
    return [];
  }

  function noteUnresolvedImage(element: ts.JsxOpeningLikeElement) {
    if (!containers && !stockCredits?.length) return;
    const image = ts.isJsxSelfClosingElement(element) ? element : element.parent;
    if (stockCredits?.length) {
      for (const credit of containingImageCredits(image)) unresolvedCredits.add(credit.start);
    }
    if (containers) {
      for (let node = imageMedia(image).parent; node && node !== source; node = node.parent) {
        if (ts.isJsxElement(node)) unresolvedContainers.add(node.closingElement.getStart(source));
      }
    }
  }

  function fallbackFrame(element: ts.JsxOpeningLikeElement) {
    const image = ts.isJsxSelfClosingElement(element) ? element : element.parent;
    const media = imageMedia(image);
    function presentational(node: ts.JsxChild): boolean {
      if (node === media) return true;
      if (ts.isJsxText(node)) return !node.text.trim();
      if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return false;
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const name = opening.tagName.getText(source);
      if (readStockCredit(node)) return true;
      if (name === "style" && jsxAttribute(opening, "data-stock-photo-crop-style")) return true;
      if (name === "figcaption") {
        return ts.isJsxElement(node) && !(node.pos <= media.pos && media.end <= node.end);
      }
      if (["a", "button", "input", "select", "textarea", "summary", "iframe", "video", "audio"].includes(name) ||
          ["href", "onClick", "tabIndex", "role"].some((attr) => jsxAttribute(opening, attr))) return false;
      const hidden = expressionFor(jsxAttribute(opening, "aria-hidden"));
      if (jsxAttribute(opening, "aria-hidden") && (!hidden || hidden.kind === ts.SyntaxKind.TrueKeyword || staticString(hidden) === "true"))
        return ts.isJsxSelfClosingElement(node);
      return name === "div" && ts.isJsxElement(node) && node.children.every(presentational);
    }

    // A standalone image or a dynamic render expression has no removable JSX
    // child frame. Keep that author's markup intact and clear the fallback alt.
    let node = media.parent;
    while (ts.isJsxElement(node)) {
      if (node.parent && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
          isStockFrame(node) &&
          node.children.every(presentational)) return node;
      node = node.parent;
    }
    return undefined;
  }

  function fallbackCaptions(frame: ts.JsxElement): ImageLiteralSpan[] {
    const captions: ImageLiteralSpan[] = [];
    function visitCaption(node: ts.Node) {
      if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "figcaption") {
        if (!readStockCredit(node) && !jsxAttribute(node.openingElement, "data-stock-photo-caption")) {
          captions.push({ start: node.getStart(source), end: node.end });
        }
        return;
      }
      ts.forEachChild(node, visitCaption);
    }
    visitCaption(frame);
    return captions;
  }

  function stockSlot(element: ts.JsxOpeningLikeElement, url: string, altExpression?: ts.Expression) {
    const value = (name: string) => {
      const expression = expressionFor(jsxAttribute(element, name));
      return expression && staticString(expression);
    };
    const enabled = (name: string) => {
      const attr = jsxAttribute(element, name);
      return !!attr && (!attr.initializer || expressionFor(attr)?.kind === ts.SyntaxKind.TrueKeyword);
    };
    const dimension = (name: string) => {
      const expression = expressionFor(jsxAttribute(element, name));
      const value = expression && staticScalar(expression);
      return value ? Number(value) : undefined;
    };
    const image = ts.isJsxSelfClosingElement(element) ? element : element.parent;
    const media = imageMedia(image);
    const frame = fallbackFrame(element);
    const credited = creditedFragment(media);
    const photo = frame ?? credited ?? media;
    const parent = photo.parent;
    const props = element.attributes.properties.flatMap((prop) =>
      ts.isJsxAttribute(prop) && SAVED_PHOTO_PROPS.has(prop.name.getText(source))
        ? [{ start: prop.getStart(source), end: prop.end }]
        : []);
    const unoptimized = jsxAttribute(element, "unoptimized");
    const credits = containingImageCredits(image);
    const mediaSources = [element];
    if (media !== image && ts.isJsxElement(media)) {
      mediaSources.push(media.openingElement);
      for (const child of media.children) {
        const opening = ts.isJsxElement(child) ? child.openingElement : child;
        if ((ts.isJsxOpeningElement(opening) || ts.isJsxSelfClosingElement(opening)) &&
            opening.tagName.getText(source) === "source") mediaSources.push(opening);
      }
    }
    const staticMediaAttrs = mediaSources.flatMap((opening) => staticAttributes(opening, [
      "srcSet", "srcset", "sizes", "media", "type", "className", "style", "width", "height", "fill",
    ]));
    let heroMedia = !!jsxAttribute(element, "data-sajtmaskin-hero-media");
    for (let ancestor = image.parent; !heroMedia && ts.isJsxElement(ancestor); ancestor = ancestor.parent) {
      heroMedia = !!jsxAttribute(ancestor.openingElement, "data-sajtmaskin-hero-media");
    }
    return {
      role: value("data-stock-photo-role"),
      subject: value("data-stock-photo-subject"),
      avoid: value("data-stock-photo-avoid"),
      width: dimension("width"),
      height: dimension("height"),
      priority: enabled("priority") || enabled("preload") || value("fetchPriority") === "high",
      altSpan: altExpression && spanFor(altExpression),
      fallbackFrame: frame && { start: frame.getStart(source), end: frame.end, captions: fallbackCaptions(frame) },
      frameCrop: frame && {
        key: containerKey(frame),
        props: frame.openingElement.attributes.properties.flatMap((prop) =>
          ts.isJsxAttribute(prop) && ["className", "style"].includes(prop.name.getText(source))
            ? [{ start: prop.getStart(source), end: prop.end }] : []),
        staticAttrs: staticAttributes(frame.openingElement, ["className", "style"]),
        propsEnd: frame.openingElement.attributes.end,
      },
      image: { start: image.getStart(source), end: image.end },
      media: { start: media.getStart(source), end: media.end },
      staticMediaAttrs,
      photo: { start: photo.getStart(source), end: photo.end },
      containerKey: ts.isJsxElement(parent) ? containerKey(parent) : undefined,
      tag: element.tagName.getText(source),
      props,
      propsEnd: element.attributes.end,
      crop: value("data-stock-photo-crop"),
      heroMedia,
      fills: enabled("fill"),
      mediaIsChild: ts.isJsxElement(media.parent) || ts.isJsxFragment(media.parent),
      sourceSets: mediaSources.flatMap((opening) => ["srcSet", "srcset"].flatMap((name) => {
        const attr = jsxAttribute(opening, name);
        return attr ? [{ start: attr.getStart(source), end: attr.end }] : [];
      })),
      creditAt: frame?.openingElement.end,
      hasCaption: frame?.children.some((child) =>
        ts.isJsxElement(child) && child.openingElement.tagName.getText(source) === "figcaption"),
      credit: credits.find((credit) => credit.source === url) ?? credits.find((credit) => !credit.source),
      unoptimized: unoptimized && { start: unoptimized.getStart(source), end: unoptimized.end },
    };
  }

  for (const element of creditElements) {
    const credit = readStockCredit(element);
    if (credit) stockCredits?.push(credit);
  }
  for (const element of elements) {
    const src = jsxAttribute(element, "src");
    const initializer = src?.initializer;
    // A later spread can override this source at runtime.
    const attributes = element.attributes.properties;
    if (!src || !initializer) {
      if (attributes.some(ts.isJsxSpreadAttribute)) noteUnresolvedImage(element);
      continue;
    }
    if (attributes.slice(attributes.indexOf(src) + 1).some(
      (property) => ts.isJsxSpreadAttribute(property) ||
        (ts.isIdentifier(property.name) && property.name.text === "src"),
    )) {
      noteUnresolvedImage(element);
      continue;
    }

    const altExpression = expressionFor(jsxAttribute(element, "alt"));
    const expression = expressionFor(src);
    if (!expression) continue;
    const url = staticString(expression);
    if (url) {
      refs.push({
        url, alt: altExpression ? (staticString(altExpression) ?? "") : "",
        start: expression.getStart(source), end: expression.end,
        ...(ts.isStringLiteral(initializer) ? { attributeQuote: file.content[initializer.getStart(source)] } : {}),
        ...(includeStockSlots ? { stockSlot: stockSlot(element, url, altExpression) } : {}),
      });
    } else {
      noteUnresolvedImage(element);
      if (dynamicImages && (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression))) {
        const isRead = (node: ts.Expression): boolean =>
          ts.isIdentifier(node) || ts.isLiteralExpression(node) ||
          (ts.isPropertyAccessExpression(node) && isRead(node.expression)) ||
          (ts.isElementAccessExpression(node) && isRead(node.expression) && isRead(node.argumentExpression));
        if (isRead(expression)) {
          const image = ts.isJsxSelfClosingElement(element) ? element : element.parent;
          const media = imageMedia(image);
          const start = media.getStart(source);
          if (!dynamicImages.some((item) => item.media.start === start)) {
            const opening = ts.isJsxElement(media) ? media.openingElement : media;
            const key = jsxAttribute(opening, "key");
            const parent = media.parent;
            const children = ts.isJsxElement(parent) || ts.isJsxFragment(parent) ? parent.children : undefined;
            const visibleChildren = children?.filter((child) => !ts.isJsxText(child) || !!child.text.trim());
            const following = visibleChildren?.[visibleChildren.indexOf(media) + 1];
            const collections = new Set<string>();
            function readCollectionNames(expression: ts.Expression, depth = 0) {
              if (depth > 4) return;
              const input = unwrap(expression);
              if (ts.isIdentifier(input)) {
                collections.add(input.text);
                const binding = constant(input);
                if (binding) readCollectionNames(binding.value, depth + 1);
                const parameter = symbolAt(input)?.valueDeclaration;
                if (parameter && ts.isParameter(parameter) && (ts.isArrowFunction(parameter.parent) || ts.isFunctionExpression(parameter.parent))) {
                  const call = parameter.parent.parent;
                  if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "map") {
                    readCollectionNames(call.expression.expression, depth + 1);
                  }
                }
                if (parameter && ts.isBindingElement(parameter) && ts.isObjectBindingPattern(parameter.parent) &&
                    ts.isParameter(parameter.parent.parent) && ts.isFunctionDeclaration(parameter.parent.parent.parent)) {
                  const name = parameter.parent.parent.parent.name;
                  const prop = parameter.propertyName?.getText(source) ?? parameter.name.getText(source);
                  if (name) {
                    function findUses(node: ts.Node) {
                      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
                          ts.isIdentifier(node.tagName) && node.tagName.text === name!.text) {
                        const supplied = expressionFor(jsxAttribute(node, prop));
                        if (supplied) readCollectionNames(supplied, depth + 1);
                      }
                      ts.forEachChild(node, findUses);
                    }
                    findUses(source);
                  }
                }
              } else if (ts.isPropertyAccessExpression(input)) {
                collections.add(input.name.text);
                readCollectionNames(input.expression, depth + 1);
              } else if (ts.isElementAccessExpression(input)) {
                if (ts.isStringLiteralLike(input.argumentExpression)) collections.add(input.argumentExpression.text);
                readCollectionNames(input.expression, depth + 1);
              } else if (ts.isCallExpression(input) && ts.isPropertyAccessExpression(input.expression) &&
                  COLLECTION_PRESERVING_METHODS.has(input.expression.name.text)) {
                readCollectionNames(input.expression.expression, depth + 1);
              }
            }
            readCollectionNames(expression);
            dynamicImages.push({
              source: expression.getText(source),
              collections,
              media: { start, end: media.end },
              key: key && { start: key.getStart(source), end: key.end },
              followingExpression: following && ts.isJsxExpression(following)
                ? { start: following.getStart(source), end: following.end } : undefined,
              wrapperFragment: ts.isJsxFragment(parent) && visibleChildren?.length === 2 && visibleChildren[0] === media
                ? { start: parent.getStart(source), end: parent.end } : undefined,
              control: surroundingImageControl(media),
              alt: altExpression && {
                ...spanFor(altExpression),
                source: ts.isStringLiteral(altExpression) ? JSON.stringify(staticString(altExpression) ?? "") : altExpression.getText(source),
                quoted: ts.isJsxAttribute(altExpression.parent),
              },
            });
          }
        }
      }
    }
  }

  for (const credit of stockCredits ?? []) {
    if (unresolvedCredits.has(credit.start)) credit.hasUnresolvedImage = true;
  }
  for (const element of containerElements) {
    const end = element.closingElement.getStart(source);
    containers?.push({ key: containerKey(element), end, hasUnresolvedImage: unresolvedContainers.has(end) });
  }

  // Preserve replay for a standalone legacy scalar only when it has no
  // consumers. An actual JSX binding is always handled above at the use site.
  for (const declaration of declarations) {
    if (!declaration.initializer || !ts.isIdentifier(declaration.name) ||
        !ts.isStringLiteralLike(declaration.initializer) ||
        !ts.isVariableDeclarationList(declaration.parent) || !(declaration.parent.flags & ts.NodeFlags.Const)) continue;
    const statement = declaration.parent.parent;
    if (ts.isVariableStatement(statement) && statement.modifiers?.some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const symbol = symbolAt(declaration.name);
    if (!symbol || referencesFor(symbol).some((id) => id !== declaration.name)) continue;
    refs.push({
      url: declaration.initializer.text, alt: "", legacyScalar: true,
      start: declaration.initializer.getStart(source), end: declaration.initializer.end,
    });
  }

  return refs;
}
