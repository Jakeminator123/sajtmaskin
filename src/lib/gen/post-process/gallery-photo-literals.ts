import ts from "typescript";
import { createTsxSourceFile, isGuardablePath } from "@/lib/gen/autofix/rules/import-binding-ast";
import { parseCodeProject, replaceCodeProjectFileContent } from "@/lib/gen/parser";
import { resolveLocalImportPath } from "@/lib/gen/preview/utils";
import { collectJsxImageSources, type DynamicImageSlot } from "@/lib/utils/image-jsx-sources";
import type { StockPhotoCredit } from "./verified-stock-photos";
import { STOCK_PHOTO_FALLBACK } from "./priority-stock-photo";

type StringSpan = { start: number; end: number };
export type GalleryPhotoLiteral = {
  start: number;
  nonImage: boolean;
};

type GalleryDescriptor = { src: ts.StringLiteralLike; array: ts.ArrayLiteralExpression; nonImage: boolean };
function galleryDescriptors(source: ts.SourceFile, matches: (value: string) => boolean): GalleryDescriptor[] {
  const found: GalleryDescriptor[] = [];
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node) && ts.isArrayLiteralExpression(node.parent)) {
      let src: ts.StringLiteralLike | undefined;
      let hasDescription = false;
      let declaredImage = false;
      let declaredNonImage = false;
      for (const prop of node.properties) {
        if (!ts.isPropertyAssignment(prop) || (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name))) continue;
        const key = prop.name.text;
        const value = prop.initializer;
        if (["alt", "caption"].includes(key)) hasDescription = true;
        if (!ts.isStringLiteralLike(value)) continue;
        if (["src", "image", "imageUrl"].includes(key) && matches(value.text)) src = value;
        if (["kind", "type", "mediaType", "mimeType"].includes(key)) {
          declaredImage ||= /^image(?:\/|$)/i.test(value.text);
          declaredNonImage ||= /^(?:audio|video)(?:\/|$)/i.test(value.text);
        }
      }
      if (src && (hasDescription || declaredImage || declaredNonImage)) {
        found.push({ src, array: node.parent, nonImage: declaredNonImage });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

/** Match explicit stock placeholders in image descriptors without touching
 * customer URLs, media descriptors for audio/video, or non-gallery strings. */
export function collectGalleryPhotoLiterals(path: string, content: string): GalleryPhotoLiteral[] {
  const json = path.endsWith(".json");
  if ((!json && !isGuardablePath(path)) || !content.includes("/placeholder.svg?")) return [];
  const source = json ? ts.parseJsonText(path, content) : createTsxSourceFile(path, content);
  return galleryDescriptors(source, (value) => value.startsWith("/placeholder.svg?")).map(({ src, nonImage }) =>
    ({ start: src.getStart(source) + 1, nonImage }));
}

const CREDIT_MARKER = "data-sajtmaskin-gallery-photo-credit";
const FRAGMENT_ALIAS = "SajtmaskinGalleryFragment";
const SOURCE_BINDING = "__sajtmaskinGallerySource";
type CreditEntry = [string, [string, string, string, string]];

function collectionNames(array: ts.ArrayLiteralExpression) {
  const names: string[] = [];
  for (let node: ts.Node = array.parent; !ts.isSourceFile(node); node = node.parent) {
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) names.push(node.name.text);
    if (ts.isVariableDeclaration(node) || ts.isFunctionLike(node)) break;
  }
  return names;
}

function existingGalleryCredit(content: string, span?: StringSpan) {
  if (!span) return undefined;
  const markup = content.slice(span.start, span.end);
  if (!/^\{\s*\(\(\)\s*=>/.test(markup) || !markup.includes(CREDIT_MARKER)) return undefined;
  const source = createTsxSourceFile("gallery-credit.tsx", `<>${markup}</>`);
  const entries: CreditEntry[] = [];
  let boundSource: string | undefined;
  function visit(node: ts.Node) {
    if (!boundSource && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
        (node.name.text === "src" || node.name.text.startsWith(SOURCE_BINDING)) && node.initializer) {
      boundSource = node.initializer.getText(source);
    } else if (!boundSource && ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
               ts.isStringLiteral(node.right) && node.right.text === STOCK_PHOTO_FALLBACK) {
      boundSource = node.left.getText(source);
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Map") {
      const payload = node.arguments?.[0];
      if (payload && ts.isArrayLiteralExpression(payload)) {
        for (const pair of payload.elements) {
          if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2) continue;
          const [url, metadata] = pair.elements;
          if (!ts.isStringLiteral(url) || !ts.isArrayLiteralExpression(metadata) || metadata.elements.length !== 4 ||
              !metadata.elements.every(ts.isStringLiteral)) continue;
          const [name, profile, source, link] = metadata.elements;
          entries.push([url.text, [name.text, profile.text, source.text, link.text]]);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { span, entries, graphic: markup.includes(STOCK_PHOTO_FALLBACK), source: boundSource };
}

function renderGalleryCredit(source: string, entries: CreditEntry[], hasGraphic: boolean) {
  let binding = SOURCE_BINDING;
  while (source.includes(binding)) binding += "_";
  const credit = `${binding}Credit`;
  const graphic = `${binding} === ${JSON.stringify(STOCK_PHOTO_FALLBACK)}`;
  const status = hasGraphic ? `if (${graphic}) return <span ${CREDIT_MARKER} role="status">Illustration</span>;` : "";
  const attribution = entries.length ? `const ${credit} = typeof ${binding} === "string" ? new Map(${JSON.stringify(entries)}).get(${binding}) : undefined; return ${credit} ? <span ${CREDIT_MARKER}>Foto: <a href={${credit}[1]}>{${credit}[0]}</a> · <a href={${credit}[3]}>{${credit}[2]}</a></span> : null;` : "return null;";
  return `{(() => { const ${binding} = ${source}; ${status} ${attribution} })()}`;
}

function decorativeAlt(slot: DynamicImageSlot) {
  const { alt, source } = slot;
  if (!alt) return undefined;
  const description = `${source} === ${JSON.stringify(STOCK_PHOTO_FALLBACK)} ? "" : (${alt.source})`;
  return { ...alt, value: alt.quoted ? `{${description}}` : description };
}

function addFragmentImport(code: string, path: string, alias: string) {
  const source = createTsxSourceFile(path, code);
  let insertion = 0;
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    insertion = statement.end;
  }
  return code.slice(0, insertion) + `${insertion ? "\n" : ""}import { Fragment as ${alias} } from "react";\n` + code.slice(insertion);
}

/** Place the credit beside a dynamic image using its current exact source.
 * The lookup lets the same gallery mix supplied and provider-sourced photos. */
export function addGalleryPhotoCredits(
  content: string,
  credits?: ReadonlyMap<string, StockPhotoCredit>,
  hasGraphic = false,
) {
  if (!credits?.size && !hasGraphic) return content;
  const entries = new Map<string, CreditEntry[1]>([...(credits ?? [])].map(([url, credit]) => [url, "profile" in credit
    ? [credit.name, credit.profile, "Unsplash", "https://unsplash.com/?utm_source=sajtmaskin&utm_medium=referral"]
    : [credit.name, credit.source, credit.license, credit.licenseUrl]]));
  const projectFiles = parseCodeProject(content).files;
  const byPath = new Map(projectFiles.map((file) => [file.path, file]));
  const galleryCollections = new Map<string, Map<string, Set<string>>>();
  const hasMetadata = (url: string) => entries.has(url) || (hasGraphic && url === STOCK_PHOTO_FALLBACK);
  for (const file of projectFiles) {
    if (!isGuardablePath(file.path) || ![...entries.keys(), ...(hasGraphic ? [STOCK_PHOTO_FALLBACK] : [])].some((url) => file.content.includes(url))) continue;
    const source = createTsxSourceFile(file.path, file.content);
    for (const { src, array, nonImage } of galleryDescriptors(source, hasMetadata)) {
      if (nonImage) continue;
      for (const name of collectionNames(array)) {
        const collections = galleryCollections.get(file.path) ?? new Map<string, Set<string>>();
        const urls = collections.get(name) ?? new Set<string>();
        urls.add(src.text);
        collections.set(name, urls);
        galleryCollections.set(file.path, collections);
      }
    }
  }
  if (!galleryCollections.size) return content;
  for (const file of projectFiles) {
    if (!/\.[jt]sx?$/.test(file.path) || !/<(?:img|Image)\b/.test(file.content)) continue;
    const collections = new Map(galleryCollections.get(file.path));
    const source = createTsxSourceFile(file.path, file.content);
    let existingFragmentAlias: string | undefined;
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
      const named = statement.importClause?.namedBindings;
      if (statement.moduleSpecifier.text === "react" && named && ts.isNamedImports(named)) {
        existingFragmentAlias = named.elements.find((specifier) =>
          !specifier.isTypeOnly && specifier.name.text.startsWith(FRAGMENT_ALIAS) &&
          (specifier.propertyName?.text ?? specifier.name.text) === "Fragment")?.name.text ?? existingFragmentAlias;
      }
      const importedPath = resolveLocalImportPath(byPath, file.path, statement.moduleSpecifier.text);
      const importedCollections = importedPath && galleryCollections.get(importedPath);
      if (!importedCollections || !named || !ts.isNamedImports(named)) continue;
      for (const specifier of named.elements) {
        const urls = importedCollections.get(specifier.propertyName?.text ?? specifier.name.text);
        if (urls && !specifier.isTypeOnly) collections.set(specifier.name.text, urls);
      }
    }
    if (!collections.size) continue;
    const dynamicImages: DynamicImageSlot[] = [];
    collectJsxImageSources({ name: file.path, content: file.content }, { dynamicImages });
    const patches: Array<StringSpan & { value: string }> = [];
    let fragmentAlias = existingFragmentAlias;
    const controlGroups = new Map<number, {
      control: NonNullable<DynamicImageSlot["control"]>;
      existing: NonNullable<ReturnType<typeof existingGalleryCredit>>[];
      updated: Set<number>;
      relocated: Map<string, string>;
      removed: Map<number, StringSpan>;
    }>();
    const wrapMedia = (photo: string, credit: string, key?: StringSpan) => {
      if (!key) return `<>${photo}${credit}</>`;
      let alias = FRAGMENT_ALIAS;
      for (let suffix = 2; !fragmentAlias && new RegExp(`\\b${alias}\\b`).test(file.content); suffix++) alias = `${FRAGMENT_ALIAS}${suffix}`;
      fragmentAlias ??= alias;
      return `<${fragmentAlias} ${file.content.slice(key.start, key.end)}>${photo}${credit}</${fragmentAlias}>`;
    };
    for (const slot of dynamicImages) {
      const urls = new Set([...slot.collections].flatMap((name) => [...(collections.get(name) ?? [])]));
      if (!urls.size) continue;
      const current = existingGalleryCredit(file.content, slot.followingExpression);
      const { control } = slot;
      if (control) {
        let group = controlGroups.get(control.span.start);
        if (!group) {
          group = {
            control,
            existing: control.followingExpressions.flatMap((span) => existingGalleryCredit(file.content, span) ?? []),
            updated: new Set(),
            relocated: new Map(),
            removed: new Map(),
          };
          controlGroups.set(control.span.start, group);
        }
        if (current) group.removed.set(current.span.start, current.span);
        if (!control.canMoveCredit) continue;
        const external = group.existing.find((item) => item.source === slot.source);
        const combined = new Map([...(current?.entries ?? []), ...(external?.entries ?? [])]);
        for (const [url, credit] of entries) if (urls.has(url)) combined.set(url, credit);
        const graphic = urls.has(STOCK_PHOTO_FALLBACK) || current?.graphic === true || external?.graphic === true;
        const value = renderGalleryCredit(slot.source, [...combined], graphic);
        if (external) {
          if (!group.updated.has(external.span.start)) patches.push({ ...external.span, value });
          group.updated.add(external.span.start);
        } else {
          group.relocated.set(slot.source, value);
        }
        continue;
      }
      const combined = new Map(current?.entries);
      for (const [url, credit] of entries) {
        if (urls.has(url)) combined.set(url, credit);
      }
      const graphic = urls.has(STOCK_PHOTO_FALLBACK);
      const alt = graphic && !current?.graphic ? decorativeAlt(slot) : undefined;
      const credit = renderGalleryCredit(slot.source, [...combined], graphic || current?.graphic === true);
      const needsKeyedWrapper = !!(current && slot.wrapperFragment && slot.key);
      if (current && !needsKeyedWrapper) {
        patches.push({ ...current.span, value: credit });
        if (alt) patches.push(alt);
        continue;
      }
      const { media, key } = slot;
      let photo = file.content.slice(media.start, media.end);
      const edits = [
        ...(alt ? [alt] : []),
        ...(key ? [{ ...key, value: "" }] : []),
      ].sort((a, b) => b.start - a.start);
      for (const edit of edits) {
        photo = photo.slice(0, edit.start - media.start) + edit.value + photo.slice(edit.end - media.start);
      }
      patches.push({
        ...(needsKeyedWrapper ? slot.wrapperFragment! : media),
        value: wrapMedia(photo, credit, key),
      });
    }
    for (const { control, existing, relocated, removed } of controlGroups.values()) {
      const credit = [...relocated.values()].join("");
      if (!credit || existing.length) {
        for (const span of removed.values()) patches.push({ ...span, value: "" });
        if (credit) patches.push({ start: control.span.end, end: control.span.end, value: credit });
        continue;
      }
      const { start, end } = control.span;
      let photo = file.content.slice(start, end);
      const removals = [...removed.values(), ...(control.key ? [control.key] : [])];
      for (const span of removals.sort((a, b) => b.start - a.start)) {
        photo = photo.slice(0, span.start - start) + photo.slice(span.end - start);
      }
      patches.push({ ...control.span, value: wrapMedia(photo, credit, control.key) });
    }
    let updated = file.content;
    for (const patch of patches.sort((a, b) => b.start - a.start)) {
      updated = updated.slice(0, patch.start) + patch.value + updated.slice(patch.end);
    }
    if (fragmentAlias && !existingFragmentAlias) updated = addFragmentImport(updated, file.path, fragmentAlias);
    if (updated !== file.content) content = replaceCodeProjectFileContent(content, file, updated);
  }
  return content;
}
