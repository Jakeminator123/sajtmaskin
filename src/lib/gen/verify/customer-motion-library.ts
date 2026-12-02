import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import { renderedJsxExports } from "@/lib/gen/context/rendered-jsx";
import { buildStructuralSnapshot } from "@/lib/gen/context/structural-markup";
import { parseStoredCodeFilesJson } from "@/lib/gen/stored-code-files";
import type { CustomerMotionPlan } from "./customer-motion-contract";

type MotionLibraryRequirement = "required" | "if_installed";
export type CustomerMotionLibraryEvidence = "not_required" | "passed" | "mismatch" | "unverified";

const PACKAGE = "framer-motion";
const TECHNIQUE = /(?:framer[- ]motion)/i;
const COMMAND = /(?:^|(?<=[:;,])\s*|(?:och|and)\s+)(?:använd|use|krav:|required:)\s+[`"“']?framer[- ]motion\b/i;
const IF_INSTALLED = /\bom\s+(?:(?:paketet|det)\s+)?(?:redan\s+)?(?:finns|är installerat)\b|\bif\s+(?:(?:the package|it)\s+)?(?:is\s+)?(?:already\s+)?(?:installed|available|present)\b/i;
const TOOL_CHOICE = /\b(?:eller|or)\s+css\b|\b(?:om|if|unless|alternativt|optionally|gärna|preferably)\b/i;

/** A named tool becomes a requirement only when the customer gives an instruction. */
export function readRequestedMotionLibrary(prompt: string): MotionLibraryRequirement | undefined {
  for (const raw of prompt.split(/[\n!?]+|[.]\s+(?=\p{L})/u)) {
    const clause = raw.trim();
    if (!COMMAND.test(clause)) continue;
    const name = TECHNIQUE.exec(clause);
    const condition = name ? clause.slice(name.index + name[0].length) : "";
    if (IF_INSTALLED.test(condition)) return "if_installed";
    if (!TOOL_CHOICE.test(condition)) return "required";
  }
}

function manifestHasPackage(files: NonNullable<ReturnType<typeof parseStoredCodeFilesJson>>): boolean | null {
  const manifest = files.find(({ path }) => path.replace(/^\.\//, "") === "package.json");
  if (!manifest) return null;
  try {
    const contents: unknown = JSON.parse(manifest.content);
    if (!contents || typeof contents !== "object" || Array.isArray(contents)) return null;
    const record = contents as Record<string, unknown>;
    return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some((field) => {
      const dependencies = record[field];
      return dependencies && typeof dependencies === "object" && Object.hasOwn(dependencies, PACKAGE);
    });
  } catch {
    return null;
  }
}

type JsxOpening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function jsxValue(opening: JsxOpening, name: string) {
  const attributes = opening.attributes.properties.filter((entry): entry is ts.JsxAttribute =>
    ts.isJsxAttribute(entry) && ts.isIdentifier(entry.name) && entry.name.text === name);
  if (attributes.length !== 1) return;
  const value = attributes[0].initializer;
  return value && ts.isJsxExpression(value) ? value.expression : value;
}

function objectValue(object: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (!object || !ts.isObjectLiteralExpression(object)) return;
  const matches: ts.PropertyAssignment[] = [];
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property) ||
        (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name))) return;
    if (property.name.text === name) matches.push(property);
  }
  if (matches.length === 1) return matches[0].initializer;
}

function translation(expression: ts.Expression | undefined) {
  if (!expression) return;
  const value = ts.isStringLiteralLike(expression) ? expression.text : expression.getText();
  const match = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(%|px)?$/.exec(value);
  if (match) return { offset: Number(match[1]), unit: match[2] ?? "px" };
}

function causesSweep(variants: ts.Expression | undefined, resting: string, hover: string): boolean {
  const from = translation(objectValue(objectValue(variants, resting), "x"));
  const active = objectValue(variants, hover);
  const destination = objectValue(active, "x");
  if (!from || !destination || !ts.isArrayLiteralExpression(destination) || destination.elements.length < 2) return false;
  const transition = objectValue(active, "transition");
  if (transition) {
    const duration = objectValue(transition, "duration");
    if (!duration || !ts.isNumericLiteral(duration) || Number(duration.text) <= 0 || !ts.isObjectLiteralExpression(transition) ||
        transition.properties.some((property) => !ts.isPropertyAssignment(property) ||
          !["duration", "ease", "repeat"].includes(property.name.getText()))) return false;
  }
  const frames = destination.elements.map(translation);
  return frames.every((frame) => frame?.unit === from.unit) && frames[0]?.offset === from.offset &&
    frames.some((frame) => frame?.offset !== from.offset);
}

/** Prove a hover variant drives the gradient layer itself. The browser independently checks visible motion. */
function renderExportHasFramerPriceHover(path: string, content: string, exportName: string): boolean {
  const source = createTsxSourceFile(path.replace(/\.js$/i, ".jsx"), content);
  const motionImports = new Set(source.statements.flatMap((statement) => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== PACKAGE || statement.importClause?.isTypeOnly) return [];
    const names = statement.importClause?.namedBindings;
    return names && ts.isNamedImports(names) ? names.elements.flatMap((entry) =>
      !entry.isTypeOnly && (entry.propertyName ?? entry.name).text === "motion" ? [entry.name.text] : []) : [];
  }));
  if (!motionImports.size) return false;
  const constants = new Map<string, ts.VariableDeclaration>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) constants.set(declaration.name.text, declaration);
    }
  }
  // Shadowed bindings cannot attribute the JSX or the animation to these declarations.
  const references = new Map<string, number>();
  function collectBindings(node: ts.Node) {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name && ts.isIdentifier(node.name)) {
      motionImports.delete(node.name.text);
      if (constants.get(node.name.text) !== node) constants.delete(node.name.text);
    }
    if (ts.isIdentifier(node) && !(ts.isJsxAttribute(node.parent) && node.parent.name === node)) {
      references.set(node.text, (references.get(node.text) ?? 0) + 1);
    }
    ts.forEachChild(node, collectBindings);
  }
  collectBindings(source);

  function staticClass(value: ts.Expression | undefined): string | undefined {
    if (!value) return;
    if (ts.isStringLiteralLike(value)) return value.text;
    if (ts.isIdentifier(value)) {
      const literal = constants.get(value.text)?.initializer;
      return literal && ts.isStringLiteralLike(literal) ? literal.text : undefined;
    }
    if (ts.isTemplateExpression(value)) {
      const substitutions = value.templateSpans.map(({ expression }) =>
        ts.isIdentifier(expression) ? staticClass(expression) : undefined);
      if (substitutions.every((part) => part !== undefined)) {
        return value.head.text + value.templateSpans.map(({ literal }, index) => substitutions[index] + literal.text).join("");
      }
    }
  }

  function gradientLayer(node: ts.JsxElement | ts.JsxSelfClosingElement, motionName: string, resting: string, hover: string): boolean {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const { tagName } = opening;
    const className = staticClass(jsxValue(opening, "className"));
    if (opening.attributes.properties.some((entry) => ts.isJsxSpreadAttribute(entry) ||
        /^(hidden|inert|style)$/.test(entry.name.getText(source))) ||
        /(?:^|\s)(?:hidden|invisible|opacity-0)(?=\s|$)/.test(className ?? "")) return false;
    if (ts.isPropertyAccessExpression(tagName) && tagName.name.text === "span" &&
        ts.isIdentifier(tagName.expression) && tagName.expression.text === motionName) {
      if (!/\bbg-\[(?:linear|radial|conic)-gradient\(/.test(className ?? "") ||
          opening.attributes.properties.some((entry) => ts.isJsxAttribute(entry) &&
            /^(inherit|custom|initial|animate|transition|while\w+)$/.test(entry.name.getText(source)))) return false;
      const variant = jsxValue(opening, "variants");
      // A shared object might be mutated outside this use. Accept one declaration and one use.
      const variants = variant && ts.isIdentifier(variant) && references.get(variant.text) === 2
        ? constants.get(variant.text)?.initializer : variant;
      return causesSweep(variants, resting, hover);
    }
    return ts.isJsxElement(node) && ts.isIdentifier(tagName) && tagName.text === "span" && node.children.some((child) =>
      (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) && gradientLayer(child, motionName, resting, hover));
  }

  // Unknown wrapper or conditional render paths cannot establish that this link is mounted.
  const rendered = renderedJsxExports(source, () => "visible", () => "");
  return [...rendered].some(([opening, exports]) => {
    const tag = opening.tagName;
    if (!exports.get(exportName)?.confirmed || !ts.isPropertyAccessExpression(tag) || tag.name.text !== "a" ||
        !ts.isIdentifier(tag.expression) || !motionImports.has(tag.expression.text) || !ts.isJsxOpeningElement(opening)) return false;
    if (opening.attributes.properties.some(ts.isJsxSpreadAttribute)) return false;
    const hover = jsxValue(opening, "whileHover");
    const resting = jsxValue(opening, "animate");
    const initial = jsxValue(opening, "initial");
    if (!hover || !resting || !initial || !ts.isStringLiteralLike(hover) || !ts.isStringLiteralLike(resting) ||
        !ts.isStringLiteralLike(initial) || initial.text !== resting.text || hover.text === resting.text) return false;
    const { parent } = opening;
    const motionName = tag.expression.text;
    return ts.isJsxElement(parent) &&
      />\s*(?:(?:se|visa)(?: våra)? priser|(?:view|see) prices)\s*</i.test(parent.getText(source)) &&
      parent.children.some((child) => (ts.isJsxElement(child) || ts.isJsxSelfClosingElement(child)) &&
        gradientLayer(child, motionName, resting.text, hover.text));
  });
}

/** A manifest alone cannot verify use. Unknown source patterns stay unverified. */
export function assessMotionLibrarySource(input: {
  requirement: MotionLibraryRequirement;
  motion: CustomerMotionPlan;
  filesJson: string;
  baselineFilesJson?: string;
}): CustomerMotionLibraryEvidence {
  if (input.requirement === "if_installed") {
    const baseline = input.baselineFilesJson && parseStoredCodeFilesJson(input.baselineFilesJson);
    const installed = baseline ? manifestHasPackage(baseline) : null;
    if (installed === null) return "unverified";
    if (!installed) return "not_required";
  }
  const files = parseStoredCodeFilesJson(input.filesJson);
  if (!files?.length) return "unverified";
  const references = files.filter(({ path, content }) =>
    /\.[cm]?[jt]sx?$|\.mdx$/i.test(path) &&
    ts.preProcessFile(content, true, true).importedFiles.some(({ fileName }) =>
      fileName === PACKAGE || fileName.startsWith(PACKAGE + "/")));
  if (!references.length) return "mismatch";
  if (input.motion.target !== "price_anchor" || manifestHasPackage(files) !== true) return "unverified";
  const presentByPath = new Map(references.map((file) => [file.path, file.content]));
  const { contextsByRoute } = buildStructuralSnapshot(files);
  const candidate = contextsByRoute.get(input.motion.route)?.some(({ path, exportName, certain }) => {
    const content = presentByPath.get(path);
    return certain && content && renderExportHasFramerPriceHover(path, content, exportName);
  });
  return candidate ? "passed" : "unverified";
}
