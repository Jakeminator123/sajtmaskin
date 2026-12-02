import { createHash } from "node:crypto";
import ts from "typescript";
import { z } from "zod";
import type { AcceptedRegistryBlock } from "@/lib/openclaw/registry-choice.server";
import { renderedJsxExports } from "@/lib/gen/context/rendered-jsx";
import { readVersionRegistrySourceParts } from "@/lib/gen/context/version-registry-source";
import { acceptedRegistryChoiceSchema, type RegistryChoiceId } from "@/lib/openclaw/registry-choice";
import { readRegistryInstallation } from "./installation";

const text = z.string().trim().min(1);
const optionalText = text.optional();
const link = z.strictObject({ label: text, href: text });
const metric = z.strictObject({ label: text, value: text });
const basic = { id: optionalText, title: text };
const introduction = { ...basic, description: optionalText, eyebrow: optionalText };
const menuGroup = z.strictObject({ id: text, title: text, dishes: z.array(z.strictObject({
  id: text, name: text, description: optionalText, price: text,
})).min(1) });
const menuList = z.strictObject({ ...basic, groups: z.array(menuGroup).min(1) });
const menuTabs = z.strictObject({ ...basic, categories: z.array(menuGroup).min(1) });
const hero = z.strictObject({ ...introduction, primaryAction: link.optional(), secondaryAction: link.optional(),
  highlights: z.array(metric).optional(), preview: z.strictObject({ title: text, description: optionalText,
    badge: optionalText, stats: z.array(metric).optional(), features: z.array(text).optional() }).optional() });
const pricing = z.strictObject({ ...introduction, tiers: z.array(z.strictObject({ name: text, price: text,
  description: optionalText, features: z.array(text).optional(), badge: optionalText, featured: z.boolean().optional(),
  action: link.optional() })).min(1) });
const faq = z.strictObject({ ...introduction, items: z.array(z.strictObject({ question: text, answer: text })).min(1) });

type Field = string | undefined;
const linkFields = (value: z.infer<typeof link> | undefined): Field[] => value ? [value.label, "href=" + value.href] : [];
const metricFields = (values: Array<z.infer<typeof metric>> | undefined): Field[] => values?.flatMap(({ label, value }) => [label, value]) ?? [];
const groupFields = (groups: Array<z.infer<typeof menuGroup>>): Field[] =>
  groups.flatMap(({ title, dishes }) => [title, ...dishes.flatMap(({ name, description, price }) => [name, description, price])]);

export const normalizeRegistryContent = (value: string) => value.normalize("NFC").replace(/\s+/gu, " ").trim();
export const digestRegistryContent = (value: string) => createHash("sha256").update(normalizeRegistryContent(value)).digest("hex");
export type PreparedRegistrySection = { content: string; visible: string[] };
type RegistrySectionBase = {
  files: ReadonlyArray<{ path: string; content: string }>;
  uiParts: unknown;
};

const fileDigest = (content: string) => createHash("sha256").update(content).digest("hex");

export function registryLinkContent(label: string, href: string): string {
  return JSON.stringify(["href", normalizeRegistryContent(label), fileDigest(href)]);
}

// Use the same JSX entity table and decoding rules as TypeScript. The
// synthesized input is restricted to entity tokens and is never executed.
function decodeJsxEntities(value: string): string {
  return value.replace(/&(?:#(?:[0-9]+|x[\da-fA-F]+)|[A-Za-z][A-Za-z0-9]*);/g, (entity) => {
    const { outputText } = ts.transpileModule(`const entity = <i value="${entity}" />;`, {
      compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ESNext },
    });
    const [statement] = ts.createSourceFile("entity.js", outputText, ts.ScriptTarget.Latest).statements;
    if (!statement || !ts.isVariableStatement(statement)) return entity;
    const initializer = statement.declarationList.declarations[0]?.initializer;
    const props = initializer && ts.isCallExpression(initializer) ? initializer.arguments[1] : undefined;
    const property = props && ts.isObjectLiteralExpression(props) ? props.properties[0] : undefined;
    return property && ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)
      ? property.initializer.text : entity;
  });
}

function parseCustomerData(item: AcceptedRegistryBlock["choice"]["itemId"], raw: unknown) {
  const schemas = {
    "@sajtmaskin/pricing-section": pricing.transform((props) => ({ props,
      fields: [props.eyebrow, props.title, props.description, ...props.tiers.flatMap((tier) =>
        [tier.name, tier.badge, tier.price, tier.description, ...tier.features ?? [], ...linkFields(tier.action)])],
      visible: props.tiers.flatMap(({ price, action }) => [
        price, ...(action ? [registryLinkContent(action.label, action.href)] : []),
      ]) })),
    "@sajtmaskin/faq-accordion": faq.transform((props) => ({ props,
      fields: [props.eyebrow, props.title, props.description, ...props.items.flatMap(({ question, answer }) => [question, answer])],
      visible: props.items.map(({ question }) => question) })),
    "@sajtmaskin/saas-hero": hero.transform((props) => ({ props,
      fields: [props.eyebrow, props.title, props.description, ...linkFields(props.primaryAction), ...linkFields(props.secondaryAction),
        ...metricFields(props.highlights), props.preview?.badge, props.preview?.title, props.preview?.description,
        ...metricFields(props.preview?.stats), ...props.preview?.features ?? []], visible: [props.title] })),
    "@sajtmaskin/restaurant-menu-list": menuList.transform((props) => ({ props,
      fields: [props.title, ...groupFields(props.groups)], visible: props.groups.flatMap(({ dishes }) => dishes.map(({ name }) => name)) })),
    "@sajtmaskin/restaurant-menu-tabs": menuTabs.transform((props) => ({ props,
      fields: [props.title, ...groupFields(props.categories)], visible: props.categories[0]!.dishes.map(({ name }) => name) })),
  };
  const result = schemas[item].safeParse(raw);
  if (!result.success) return null;
  return { ...result.data, fields: result.data.fields.filter((value): value is string => value !== undefined).map(normalizeRegistryContent) };
}

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function parsePage(path: string, content: string): ts.SourceFile {
  return ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true,
    path.endsWith(".jsx") ? ts.ScriptKind.JSX : ts.ScriptKind.TSX);
}

function readStaticValue(node: ts.Expression | undefined, names: ReadonlyMap<string, ts.Expression>, depth = 0): unknown {
  if (!node || depth > 16) return undefined;
  const read = (expression: ts.Expression | undefined) => readStaticValue(expression, names, depth + 1);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return node.kind === ts.SyntaxKind.TrueKeyword;
  if (ts.isIdentifier(node)) return read(names.get(node.text));
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return read(node.expression);
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(read);
  if (ts.isObjectLiteralExpression(node)) {
    const values: Record<string, unknown> = Object.create(null);
    for (const prop of node.properties) {
      if ((!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) ||
          (!ts.isIdentifier(prop.name) && !ts.isStringLiteralLike(prop.name)) || Object.hasOwn(values, prop.name.text)) return undefined;
      const value = read(ts.isPropertyAssignment(prop) ? prop.initializer : prop.name);
      if (value === undefined) return undefined;
      values[prop.name.text] = value;
    }
    return values;
  }
}

function readAttribute(attr: ts.JsxAttribute, names: ReadonlyMap<string, ts.Expression>): unknown {
  const value = attr.initializer;
  if (!value) return true;
  if (ts.isStringLiteral(value)) return decodeJsxEntities(value.text);
  return readStaticValue(ts.isJsxExpression(value) ? value.expression : value, names);
}

function propsFrom(node: Opening, names: ReadonlyMap<string, ts.Expression>) {
  const values: Record<string, unknown> = Object.create(null);
  for (const attr of node.attributes.properties) {
    if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name) || Object.hasOwn(values, attr.name.text)) return null;
    const value = readAttribute(attr, names);
    if (value === undefined) return null;
    values[attr.name.text] = value;
  }
  return values;
}

function defaultMarkup(page: ts.SourceFile): Opening[] {
  return [...renderedJsxExports(page, () => "visible", () => "")].flatMap(([node, exports]) =>
    exports.get("default")?.confirmed ? [node] : []);
}

function registryMount(page: ts.SourceFile, entryImport: string, entryExport: string) {
  const imports = new Map<string, ts.ImportDeclaration>();
  for (const statement of page.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== entryImport || statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const entry of bindings.elements) {
      if (!entry.isTypeOnly && (entry.propertyName ?? entry.name).text === entryExport) imports.set(entry.name.text, statement);
    }
  }
  const mounts = defaultMarkup(page).filter((node) => ts.isIdentifier(node.tagName) && imports.has(node.tagName.text));
  const [mount] = mounts;
  if (mounts.length !== 1 || !mount || !ts.isJsxSelfClosingElement(mount) || !ts.isIdentifier(mount.tagName)) return null;
  const alias = mount.tagName.text;
  return { mount, alias, declaration: imports.get(alias)! };
}

function moduleConstants(page: ts.SourceFile, singleUse = false) {
  const names = new Map<string, ts.Expression>();
  for (const statement of page.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    if (singleUse && statement.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer && (!singleUse || identifierUses(page, name.text).length === 2)) {
        names.set(name.text, initializer);
      }
    }
  }
  return names;
}

function proposedData(page: ts.SourceFile, block: AcceptedRegistryBlock) {
  const source = registryMount(page, block.entryImport, block.entryExport);
  return source ? parseCustomerData(block.choice.itemId, propsFrom(source.mount, moduleConstants(page))) : null;
}

// SHA-256 fingerprints of the complete shipped menu file sets at e31b625,
// before the blocks accepted an id. Legacy receipts do not store file digests.
const legacyMenuDigests = new Map<string, Record<string, string>>([
  ["components/blocks/restaurant-menu-list.tsx", {
    "components/blocks/restaurant-menu-list.tsx": "c9e533525139af2d3c8f8859740e8da696c3bdbc202cb79841b0a20d197399d2",
  }],
  ["components/blocks/restaurant-menu-tabs.tsx", {
    "components/blocks/restaurant-menu-tabs.tsx": "3ece5f16cdc999ee7335fc32514580dd9a71aa039c394c8e824871a7fd660280",
    "components/blocks/restaurant-menu-dish.tsx": "27516e32287cd12810b31f7b4a20ccb52b94785e0c7c0d132e035f989bfd8f3f",
    "components/blocks/restaurant-menu-tabs.module.css": "6589700431529ca37066ed5c5de5b060aac20f0ad8e93ae0c9c3f6bb1f7cae4b",
  }],
]);

function installationFileDigest(content: string) {
  return fileDigest(content.replace(/\r\n/g, "\n").trim());
}

function matchesLegacyMenuFiles(
  installed: readonly string[], expected: Readonly<Record<string, string>>, files: ReadonlyMap<string, string>,
) {
  const known = Object.entries(expected);
  if (installed.length !== known.length || !known.every(([path, digest]) => {
    const content = files.get(path);
    return installed.includes(path) && content !== undefined && installationFileDigest(content) === digest;
  })) return false;

  // An extra file resolving to the same module can shadow the known source.
  const moduleKey = (path: string) => path.toLowerCase().replace(/^src\//, "").replace(/\.[tj]sx?$/, "");
  const modules = new Set(known.map(([path]) => moduleKey(path)));
  return [...files.keys()].every((path) => Object.hasOwn(expected, path) || !modules.has(moduleKey(path)));
}

function matchingFileDigests(
  part: Record<string, unknown>, installation: NonNullable<ReturnType<typeof readRegistryInstallation>>,
  files: ReadonlyMap<string, string>, menu: boolean,
): boolean {
  const installed = part.installedFiles;
  if (!Array.isArray(installed) || !installed.length || !installed.includes(installation.entryPath)) return false;
  const digests = part.installedFileDigests;
  if (digests && typeof digests === "object" && !Array.isArray(digests)) {
    const byPath = Object.entries(digests);
    return new Set(installed).size === byPath.length && installed.length === byPath.length &&
      byPath.every(([path, digest]) => {
        const content = files.get(path);
        return installed.includes(path) && content !== undefined && fileDigest(content) === digest;
      });
  }
  if (!menu || digests !== undefined) return false;
  const current = Object.fromEntries(installation.files.map(({ path, content }) => [path, installationFileDigest(content)]));
  const historical = legacyMenuDigests.get(installation.entryPath);
  return matchesLegacyMenuFiles(installed, current, files) ||
    Boolean(historical && matchesLegacyMenuFiles(installed, historical, files));
}

function verifiedRegistryTarget(page: ts.SourceFile, block: AcceptedRegistryBlock, base: RegistrySectionBase | undefined) {
  if (!base) return null;
  const { choice } = block;
  const parts = readVersionRegistrySourceParts(base.uiParts, choice.versionId);
  if (parts.length !== 1) return null;
  const [part] = parts;
  if (part.origin !== "sajtmaskin" || part.kind !== "ui-recipe" || part.authority !== "krav" ||
      part.route !== choice.route || part.section !== choice.section || part.resultFile !== block.pagePath ||
      part.filesRevision !== choice.filesRevision || (part.resultPlanRevision ?? part.planRevision) !== choice.planRevision) return null;
  const priorChoice = acceptedRegistryChoiceSchema.safeParse({
    itemId: part.id, versionId: part.baseVersionId, filesRevision: part.baseFilesRevision,
    planRevision: part.planRevision, route: part.route, section: part.section, sourceRevision: part.sourceRevision,
  });
  if (!priorChoice.success) return null;
  const { itemId, section } = priorChoice.data;
  const installation = itemId === choice.itemId ? block : readRegistryInstallation(itemId);
  if (!installation || part.blockFile !== installation.entryPath ||
      (part.entryExport !== undefined && part.entryExport !== installation.entryExport)) return null;
  const files = new Map(base.files.map(({ path, content }) => [path, content]));
  if (files.size !== base.files.length || files.get(block.pagePath) !== page.text ||
      (part.resultFileDigest === undefined && section !== "Meny") ||
      (part.resultFileDigest !== undefined && part.resultFileDigest !== fileDigest(page.text)) ||
      !matchingFileDigests(part, installation, files, section === "Meny")) return null;

  // Switching between distinct approved entries is currently available only for menus.
  const entryImport = itemId === choice.itemId ? block.entryImport : `@/${installation.entryPath.slice(0, -4)}`;
  const source = registryMount(page, entryImport, installation.entryExport);
  // Earlier menu builds could refer to a page-level constant. Follow only
  // unexported bindings with no other references that could mutate the data.
  const names = part.installedFileDigests === undefined ? moduleConstants(page, true) : new Map<string, ts.Expression>();
  const props = source && propsFrom(source.mount, names);
  const data = props && parseCustomerData(itemId, props);
  if (!source || !data || !props || identifierUses(page, source.alias).length !== 2) return null;
  return { ...source, itemId, data, props };
}

function identifierUses(page: ts.SourceFile, name: string) {
  const references: ts.Identifier[] = [];
  function collect(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === name) references.push(node);
    ts.forEachChild(node, collect);
  }
  collect(page);
  return references;
}

function safeNativePlacement(page: ts.SourceFile, opening: ts.JsxOpeningElement): boolean {
  let owner: ts.Node | undefined = opening.parent;
  while (owner && !ts.isFunctionLike(owner)) owner = owner.parent;
  if (!owner || (ts.isFunctionDeclaration(owner) && owner.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.DefaultKeyword)) ||
      ts.isExportAssignment(owner.parent)) return true;

  if (!ts.isFunctionDeclaration(owner) && !ts.isArrowFunction(owner) && !ts.isFunctionExpression(owner)) return false;
  const declaration = owner.parent;
  const name = ts.isFunctionDeclaration(owner) ? owner.name
    : ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name) ? declaration.name : undefined;
  if (!name) return false;
  const references = identifierUses(page, name.text).filter((node) => node !== name);
  if (references.length !== 1) return false;
  const [reference] = references;
  if (ts.isExportAssignment(reference.parent) && !reference.parent.isExportEquals ||
      ts.isExportSpecifier(reference.parent) && reference.parent.name.text === "default" &&
      reference.parent.propertyName === reference) return true;
  if (!ts.isJsxSelfClosingElement(reference.parent) || reference.parent.tagName !== reference ||
      reference.parent.attributes.properties.length > 0) return false;

  // Only a private static helper with a single call site may be changed in place.
  const statement = ts.isFunctionDeclaration(owner) ? owner : declaration.parent.parent;
  if (statement.parent !== page || !ts.canHaveModifiers(statement) ||
      ts.getModifiers(statement)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword || kind === ts.SyntaxKind.AsyncKeyword)) return false;
  if (!ts.isFunctionDeclaration(owner) && !(declaration.parent.flags & ts.NodeFlags.Const)) return false;
  if (owner.parameters.length || !owner.body ||
      (!ts.isArrowFunction(owner) && owner.asteriskToken) ||
      owner.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AsyncKeyword)) return false;
  const body = owner.body;
  let element = ts.isBlock(body) ? body.statements.length === 1 && ts.isReturnStatement(body.statements[0])
    ? body.statements[0].expression : undefined : body;
  while (element && ts.isParenthesizedExpression(element)) element = element.expression;
  return element === opening.parent;
}

const plainTags = /^(?:section|div|h[1-6]|p|span|a|small|em|i|b|strong|ul|ol|li|dl|dd|dt|article|details|summary)$/;
const sectionNames = {
  Hero: /^(?:hero|huvudsektion)$/i,
  Meny: /^(?:matmeny|meny|menu|vår meny|menyer)$/i,
  FAQ: /^(?:faq|vanliga[ -]frågor|questions)$/i,
  Priser: /^(?:pris|priser|prislista|prissättning|pricing|price|packages|paket|abonnemang)$/i,
} satisfies Record<AcceptedRegistryBlock["choice"]["section"], RegExp>;

function readNativeSection(opening: ts.JsxOpeningElement) {
  const fields: string[] = [];
  const headings: Array<{ name: string; tag: string }> = [];
  let id: string | undefined;
  function read(node: ts.JsxChild | ts.JsxElement): boolean {
    if (ts.isJsxText(node)) {
      const segment = normalizeRegistryContent(decodeJsxEntities(node.text));
      if (segment) fields.push(segment);
      return true;
    }
    if (ts.isJsxExpression(node)) {
      if (!node.expression) return true;
      if (!ts.isStringLiteralLike(node.expression)) return false;
      const segment = normalizeRegistryContent(node.expression.text);
      if (segment) fields.push(segment);
      return true;
    }
    if (!ts.isJsxElement(node) || !ts.isIdentifier(node.openingElement.tagName)) return false;
    const tag = node.openingElement.tagName.text;
    if (!plainTags.test(tag)) return false;
    const attrs: Record<string, unknown> = Object.create(null);
    for (const attr of node.openingElement.attributes.properties) {
      if (!ts.isJsxAttribute(attr) || !ts.isIdentifier(attr.name)) return false;
      const name = attr.name.text;
      // The authorized layout can change. IDs, actions and hidden content are semantic.
      if (/^(?:className|style)$/.test(name)) continue;
      if (!/^(?:id|href)$/.test(name) || Object.hasOwn(attrs, name)) return false;
      attrs[name] = readAttribute(attr, new Map());
      if (typeof attrs[name] !== "string") return false;
    }
    if (attrs.id) {
      if (node.openingElement !== opening) return false;
      id = attrs.id as string;
    }
    const count = fields.length;
    if (!node.children.every(read)) return false;
    if (/^h[12]$/.test(tag)) headings.push({ name: fields.slice(count).join(" "), tag });
    if (attrs.href) {
      if (tag !== "a" || count === fields.length) return false;
      fields.push("href=" + attrs.href);
    } else if (tag === "a") return false;
    return true;
  }
  const element = opening.parent;
  if (!ts.isJsxElement(element) || !read(element)) return null;
  return { element, fields, headings, id };
}

function uniqueAlias(base: string, page: ts.SourceFile): string {
  const identifiers = new Set<string>();
  function collect(node: ts.Node) {
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    ts.forEachChild(node, collect);
  }
  collect(page);
  let suffix = 0;
  while (identifiers.has(base + (suffix || ""))) suffix += 1;
  return base + (suffix || "");
}

function applySectionMount(
  block: AcceptedRegistryBlock, page: ts.SourceFile, node: ts.Node, props: Record<string, unknown>,
  previous?: ReturnType<typeof verifiedRegistryTarget>,
) {
  const clause = previous?.declaration.importClause;
  const bindings = clause?.namedBindings;
  const replaced = previous && !clause?.name && bindings &&
    ts.isNamedImports(bindings) && bindings.elements.length === 1 ? previous : null;
  const alias = replaced?.alias ?? uniqueAlias("CustomerRegistryBlock", page);
  const sourceImport = `import { ${block.entryExport} as ${alias} } from ${JSON.stringify(block.entryImport)};`;
  const attributes = Object.entries(props).flatMap(([key, value]) => value === undefined ? [] : [`${key}={${JSON.stringify(value)}}`]);
  const component = `<${alias} ${attributes.join(" ")} />`;
  const firstModuleStatement = page.statements.find((statement) =>
    !ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression));
  const importAt = firstModuleStatement?.getStart(page) ?? 0;
  const importEdit = replaced
    ? { start: replaced.declaration.getStart(page), end: replaced.declaration.getEnd(), text: sourceImport }
    : { start: importAt, end: importAt, text: sourceImport + "\n" };
  const mountEdit = { start: node.getStart(page), end: node.getEnd(), text: component };
  return [mountEdit, importEdit].sort((a, b) => b.start - a.start).reduce(
    (source, edit) => source.slice(0, edit.start) + edit.text + source.slice(edit.end),
    page.text,
  );
}

function priorPropsFor(itemId: RegistryChoiceId, previous: NonNullable<ReturnType<typeof verifiedRegistryTarget>>) {
  if (itemId === previous.itemId) return previous.props;
  if (itemId === "@sajtmaskin/restaurant-menu-tabs") {
    const { groups, ...rest } = previous.props;
    return { ...rest, categories: groups };
  }
  if (itemId === "@sajtmaskin/restaurant-menu-list") {
    const { categories, ...rest } = previous.props;
    return { ...rest, groups: categories };
  }
  return null;
}

function matchesFields(expected: readonly string[], received: readonly string[]) {
  return expected.length === received.length && expected.every((value, index) => value === received[index]);
}

/** Prepare only the approved section. Everything outside its JSX node comes from the pinned base page. */
export function prepareRegistrySection(
  block: AcceptedRegistryBlock, original: string, proposed: string, previousBase?: RegistrySectionBase,
): PreparedRegistrySection | null {
  const base = parsePage(block.pagePath, original);
  const data = proposedData(parsePage(block.pagePath, proposed), block);
  if (!data) return null;
  const sectionName = sectionNames[block.choice.section];
  const targets = defaultMarkup(base).flatMap((node) => {
    if (!ts.isJsxOpeningElement(node) || !ts.isIdentifier(node.tagName) || node.tagName.text !== "section") return [];
    const target = readNativeSection(node);
    if (!target) return [];
    return (block.choice.section === "Hero" && target.headings.some(({ tag }) => tag === "h1") ||
      sectionName.test(target.id ?? "") || target.headings.some(({ name }) => sectionName.test(name))) ? [target] : [];
  });
  const previous = verifiedRegistryTarget(base, block, previousBase);
  if (previous) {
    if (targets.length || !matchesFields(previous.data.fields, data.fields)) return null;
    const props = priorPropsFor(block.choice.itemId, previous);
    const preserved = props && parseCustomerData(block.choice.itemId, props);
    if (!preserved) return null;
    const content = previous.itemId === block.choice.itemId ? original
      : applySectionMount(block, base, previous.mount, preserved.props, previous);
    return { content, visible: preserved.visible.map(normalizeRegistryContent) };
  }

  const [target] = targets;
  if (targets.length !== 1 || !target || !safeNativePlacement(base, target.element.openingElement) ||
      !matchesFields(target.fields, data.fields)) return null;
  const { id: _proposedId, ...props } = data.props;
  return {
    content: applySectionMount(block, base, target.element, { id: target.id, ...props }),
    visible: data.visible.map(normalizeRegistryContent),
  };
}

export function registrySectionMatchesPreparedPage(block: AcceptedRegistryBlock, prepared: string, final: string) {
  const printer = ts.createPrinter({ removeComments: true });
  return printer.printFile(parsePage(block.pagePath, prepared)) === printer.printFile(parsePage(block.pagePath, final));
}
