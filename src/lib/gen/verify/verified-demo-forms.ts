import ts from "typescript";
import {
  createIsolatedSourceChecker,
  createTsxSourceFile,
  findUseClientDirective,
} from "@/lib/gen/autofix/rules/import-binding-ast";
import type { CodeFile } from "@/lib/gen/parser";

function attr(tag: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return tag.attributes.properties.find(
    (property): property is ts.JsxAttribute => ts.isJsxAttribute(property) && property.name.getText() === name,
  );
}

function isDemoMarked(tag: ts.JsxOpeningElement): boolean {
  for (let node: ts.Node | undefined = tag.parent; node; node = node.parent) {
    if (!ts.isJsxElement(node)) continue;
    const tag = node.openingElement;
    if (!/^[a-z][a-z0-9]*$/.test(tag.tagName.getText()) ||
        tag.attributes.properties.some(ts.isJsxSpreadAttribute)) continue;
    const marker = attr(tag, "data-demo-only");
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

function resolveSubmitHandler(tag: ts.JsxOpeningElement, checker: ts.TypeChecker) {
  const handler = attr(tag, "onSubmit")?.initializer;
  if (!handler || !ts.isJsxExpression(handler) || !handler.expression) return;
  const expression = handler.expression;
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return expression;
  if (!ts.isIdentifier(expression)) return;

  const declarations = checker.getSymbolAtLocation(expression)?.declarations;
  if (declarations?.length !== 1) return;
  const [declaration] = declarations;
  if (!ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const) ||
      declaration.end > expression.getStart()) return;
  const fn = declaration.initializer;
  if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return fn;
}

function isSonnerToast(identifier: ts.Identifier, checker: ts.TypeChecker): boolean {
  const declarations = checker.getSymbolAtLocation(identifier)?.declarations;
  if (declarations?.length !== 1) return false;
  const [binding] = declarations;
  if (!ts.isImportSpecifier(binding) || binding.isTypeOnly ||
      (binding.propertyName ?? binding.name).text !== "toast") return false;
  const clause = binding.parent.parent;
  return !clause.isTypeOnly && ts.isImportDeclaration(clause.parent) &&
    ts.isStringLiteral(clause.parent.moduleSpecifier) && clause.parent.moduleSpecifier.text === "sonner";
}

function ownsLocalConfirmation(tag: ts.JsxOpeningElement, checker: ts.TypeChecker): boolean {
  if (attr(tag, "action") || attr(tag, "onSubmitCapture") ||
      tag.attributes.properties.some(ts.isJsxSpreadAttribute)) return false;
  const handler = resolveSubmitHandler(tag, checker);
  if (!handler || handler.parameters.length !== 1 || !ts.isBlock(handler.body)) return false;
  const [event] = handler.parameters;
  if (!ts.isIdentifier(event.name) || event.initializer || event.dotDotDotToken ||
      handler.body.statements.length !== 2) return false;
  const [prevent, confirm] = handler.body.statements;
  if (!ts.isExpressionStatement(prevent) || !ts.isCallExpression(prevent.expression) ||
      prevent.expression.expression.getText() !== `${event.name.text}.preventDefault` ||
      prevent.expression.arguments.length !== 0) return false;
  if (!ts.isExpressionStatement(confirm) || !ts.isCallExpression(confirm.expression) ||
      confirm.expression.arguments.length !== 1) return false;
  const callee = confirm.expression.expression;
  const [message] = confirm.expression.arguments;
  return ts.isPropertyAccessExpression(callee) && callee.name.text === "success" &&
    ts.isIdentifier(callee.expression) && isSonnerToast(callee.expression, checker) &&
    ts.isStringLiteralLike(message) && Boolean(message.text.trim());
}

/** Recognise the contract's native form + local toast pattern without guessing at arbitrary handlers. */
export function findVerifiedDemoFormLocations(files: readonly CodeFile[]): string[] {
  const locations: string[] = [];
  for (const file of files) {
    if (!/\.[jt]sx$/i.test(file.path) || !file.content?.includes("data-demo-only")) continue;
    const source = createTsxSourceFile(file.path, file.content);
    if (!findUseClientDirective(source)) continue;
    let checker: ts.TypeChecker | undefined;
    function visit(node: ts.Node): void {
      if (ts.isJsxElement(node)) {
        const tag = node.openingElement;
        if (tag.tagName.getText() === "form" && isDemoMarked(tag) &&
            hasSubmitControl(node) && ownsLocalConfirmation(tag, checker ??= createIsolatedSourceChecker(source))) {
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
