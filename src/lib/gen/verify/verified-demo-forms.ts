import ts from "typescript";
import { createTsxSourceFile } from "@/lib/gen/autofix/rules/import-binding-ast";
import type { CodeFile } from "@/lib/gen/parser";

function attr(tag: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return tag.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name,
  );
}

function isDemoMarked(tag: ts.JsxOpeningElement): boolean {
  for (let node: ts.Node | undefined = tag.parent; node; node = node.parent) {
    if (!ts.isJsxElement(node)) continue;
    const marker = attr(node.openingElement, "data-demo-only");
    if (!marker) continue;
    const value = marker.initializer;
    if (!value || (ts.isStringLiteral(value) && value.text !== "false")) return true;
    if (ts.isJsxExpression(value) && value.expression?.kind === ts.SyntaxKind.TrueKeyword) return true;
  }
  return false;
}

function hasSubmitControl(form: ts.JsxElement): boolean {
  function visit(node: ts.JsxChild): boolean {
    if (ts.isJsxFragment(node)) return node.children.some(visit);
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return false;
    const tag = ts.isJsxElement(node) ? node.openingElement : node;
    const name = tag.tagName.getText();
    if (name === "button" || name === "input") {
      const type = attr(tag, "type");
      const value = type?.initializer;
      const submits = !type ? name === "button" : value && ts.isStringLiteral(value) && value.text === "submit";
      return Boolean(
        submits && !["disabled", "form", "formAction", "onClick"].some((key) => attr(tag, key)) &&
        !tag.attributes.properties.some(ts.isJsxSpreadAttribute),
      );
    }
    if (name === "form" || (name === "fieldset" && attr(tag, "disabled"))) return false;
    return ts.isJsxElement(node) && /^[a-z][a-z0-9]*$/.test(name) && node.children.some(visit);
  }
  return form.children.some(visit);
}

function resolveSubmitHandler(tag: ts.JsxOpeningElement) {
  const handler = attr(tag, "onSubmit")?.initializer;
  if (!handler || !ts.isJsxExpression(handler) || !handler.expression) return;
  const expression = handler.expression;
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return expression;
  if (!ts.isIdentifier(expression)) return;

  for (let node: ts.Node | undefined = tag.parent; node; node = node.parent) {
    if (!ts.isBlock(node) && !ts.isSourceFile(node)) continue;
    for (const statement of node.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === expression.text) return statement;
      if (!ts.isVariableStatement(statement)) continue;
      const declaration = statement.declarationList.declarations.find(
        (candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === expression.text,
      );
      if (!declaration) continue;
      const fn = declaration.initializer;
      if (statement.declarationList.flags & ts.NodeFlags.Const && fn &&
          (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return fn;
      return;
    }
    // A name outside this lexical block could be shadowed by a parameter.
    return;
  }
}

function ownsLocalConfirmation(tag: ts.JsxOpeningElement): boolean {
  if (attr(tag, "action") || tag.attributes.properties.some(ts.isJsxSpreadAttribute)) return false;
  const handler = resolveSubmitHandler(tag);
  const event = handler?.parameters[0]?.name;
  if (!handler?.body || !ts.isBlock(handler.body) || !event || !ts.isIdentifier(event)) return false;
  const [prevent, confirm] = handler.body.statements;
  if (!prevent || !ts.isExpressionStatement(prevent) || !ts.isCallExpression(prevent.expression) ||
      prevent.expression.expression.getText() !== `${event.text}.preventDefault`) return false;
  if (!confirm || !ts.isExpressionStatement(confirm) || !ts.isCallExpression(confirm.expression) ||
      confirm.expression.expression.getText() !== "toast.success") return false;
  const message = confirm.expression.arguments[0];
  return Boolean(message && ts.isStringLiteralLike(message) && message.text.trim());
}

/** Recognise the contract's native form + local toast pattern without guessing at arbitrary handlers. */
export function findVerifiedDemoFormLocations(files: readonly CodeFile[]): string[] {
  const locations: string[] = [];
  for (const file of files) {
    if (!/\.[jt]sx$/i.test(file.path) || !file.content?.includes("data-demo-only")) continue;
    const source = createTsxSourceFile(file.path, file.content);
    function visit(node: ts.Node): void {
      if (ts.isJsxElement(node)) {
        const tag = node.openingElement;
        if (tag.tagName.getText() === "form" && isDemoMarked(tag) &&
            ownsLocalConfirmation(tag) && hasSubmitControl(node)) {
          const position = source.getLineAndCharacterOfPosition(tag.getStart(source));
          locations.push(`${file.path}:${position.line + 1}:${position.character + 1}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return locations;
}
