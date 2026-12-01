import ts from "typescript";

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
type Bindings = ReadonlyMap<string, Binding>;
interface Binding {
  node: ts.Node;
  scope: Bindings;
}
type Exit = "never" | "possible" | "always";

function isConstInitializer(node: ts.Node): boolean {
  const declaration = node.parent;
  return ts.isVariableDeclaration(declaration) && declaration.initializer === node &&
    ts.isVariableDeclarationList(declaration.parent) && Boolean(declaration.parent.flags & ts.NodeFlags.Const);
}

function literalValue(node: ts.Expression, bindings: Bindings, seen = new Set<ts.Node>()): boolean | number | string | null | undefined {
  if (seen.has(node)) return undefined;
  seen.add(node);
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node)) {
    return literalValue(node.expression, bindings, seen);
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isIdentifier(node)) {
    const initializer = bindings.get(node.text);
    return initializer && isConstInitializer(initializer.node)
      ? literalValue(initializer.node as ts.Expression, initializer.scope, seen)
      : undefined;
  }
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = literalValue(node.operand, bindings, seen);
    return operand === undefined ? undefined : !operand;
  }
  return undefined;
}

function readLocalBindings(statements: readonly ts.Statement[], bindings: Map<string, Binding>) {
  for (const statement of statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) bindings.set(statement.name.text, { node: statement, scope: bindings });
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        bindings.set(declaration.name.text, { node: declaration.initializer, scope: bindings });
      } else {
        deleteShadowedBindings(declaration.name, bindings);
      }
    }
  }
}

function deleteShadowedBindings(name: ts.BindingName, bindings: Map<string, Binding>) {
  if (ts.isIdentifier(name)) bindings.delete(name.text);
  else for (const child of name.elements) {
    if (ts.isBindingElement(child)) deleteShadowedBindings(child.name, bindings);
  }
}

/** Maps each opening tag to the exports that can render it, with true for an unconditional render edge. */
export function renderedJsxExports(
  source: ts.SourceFile,
  isVisible: (opening: Opening) => boolean,
): Map<Opening, Map<string, boolean>> {
  const declarations = new Map<string, Binding>();
  readLocalBindings(source.statements, declarations);
  const entries = new Map<string, ts.Node>();
  const result = new Map<Opening, Map<string, boolean>>();
  for (const statement of source.statements) {
    const flags = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) ?? [] : [];
    const exported = flags.some((flag) => flag.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = flags.some((flag) => flag.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(statement)) {
      if (exported && (isDefault || statement.name)) entries.set(isDefault ? "default" : statement.name!.text, statement);
    } else if (ts.isVariableStatement(statement) && exported) {
      for (const binding of statement.declarationList.declarations) {
        if (binding.initializer && ts.isIdentifier(binding.name)) entries.set(binding.name.text, binding.initializer);
      }
    } else if (ts.isExportAssignment(statement)) {
      entries.set("default", statement.expression);
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier &&
        statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const spec of statement.exportClause.elements) entries.set(spec.name.text, spec.propertyName ?? spec.name);
    }
  }

  for (const [name, entry] of entries) {
    const seen = new Map<ts.Node, boolean>();

    function visitStatement(statement: ts.Statement, bindings: Bindings, certain: boolean): Exit {
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
        if (ts.isReturnStatement(statement)) visit(statement.expression, bindings, certain);
        return "always";
      }
      if (ts.isBlock(statement)) {
        const locals = new Map(bindings);
        readLocalBindings(statement.statements, locals);
        let exits: Exit = "never";
        for (const next of statement.statements) {
          const outcome = visitStatement(next, locals, certain && exits === "never");
          if (outcome === "always") return outcome;
          if (outcome === "possible") exits = outcome;
        }
        return exits;
      }
      if (ts.isIfStatement(statement)) {
        const test = literalValue(statement.expression, bindings);
        const otherwise = (confirmed: boolean): Exit =>
          statement.elseStatement ? visitStatement(statement.elseStatement, bindings, confirmed) : "never";
        if (test !== undefined) {
          return test ? visitStatement(statement.thenStatement, bindings, certain) : otherwise(certain);
        }
        const thenExit = visitStatement(statement.thenStatement, bindings, false);
        const elseExit = otherwise(false);
        return thenExit === elseExit ? thenExit : "possible";
      }
      // A complex statement may return, but its control flow does not provide a
      // confirmed render edge. Skip callbacks and other declarations here.
      if (ts.isFunctionLike(statement) || ts.isVariableStatement(statement) ||
          ts.isExpressionStatement(statement)) return "never";
      let exits: Exit = "never";
      ts.forEachChild(statement, function nested(node) {
        if (ts.isFunctionLike(node)) return;
        if (ts.isReturnStatement(node)) {
          visit(node.expression, bindings, false);
          exits = "possible";
        } else if (ts.isThrowStatement(node)) {
          exits = "possible";
        } else {
          ts.forEachChild(node, nested);
        }
      });
      return exits;
    }

    function visitBinding(binding: Binding | undefined, certain: boolean) {
      if (binding) visit(binding.node, binding.scope, certain);
    }

    function visit(node: ts.Node | undefined, bindings: Bindings, certain: boolean) {
      if (!node || seen.get(node) === true || (!certain && seen.has(node))) return;
      seen.set(node, certain);
      if (ts.isIdentifier(node)) {
        visitBinding(bindings.get(node.text), certain);
      } else if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
        const locals = new Map(bindings);
        for (const parameter of node.parameters) deleteShadowedBindings(parameter.name, locals);
        visit(node.body, locals, certain);
      } else if (ts.isBlock(node)) {
        visitStatement(node, bindings, certain);
      } else if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        if (!isVisible(opening)) return;
        const names = result.get(opening) ?? new Map<string, boolean>();
        names.set(name, certain || names.get(name) === true);
        result.set(opening, names);
        const tag = opening.tagName;
        if (ts.isIdentifier(tag)) visitBinding(bindings.get(tag.text), certain);
        // Children passed to a component may be ignored by that component.
        const ordinaryTag = ts.isIdentifier(tag) && /^[a-z]/.test(tag.text);
        if (ts.isJsxElement(node)) for (const child of node.children) visit(child, bindings, certain && ordinaryTag);
      } else if (ts.isConditionalExpression(node)) {
        const test = literalValue(node.condition, bindings);
        if (test === undefined) {
          visit(node.whenTrue, bindings, false);
          visit(node.whenFalse, bindings, false);
        } else {
          visit(test ? node.whenTrue : node.whenFalse, bindings, certain);
        }
      } else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
        const operator = node.operatorToken.kind;
        const left = literalValue(node.left, bindings);
        if (left === undefined) {
          if (operator !== ts.SyntaxKind.AmpersandAmpersandToken) visit(node.left, bindings, false);
          visit(node.right, bindings, false);
        } else if (operator === ts.SyntaxKind.AmpersandAmpersandToken ? Boolean(left) :
          operator === ts.SyntaxKind.BarBarToken ? !left : left === null) {
          visit(node.right, bindings, certain);
        }
      } else if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression)) visitBinding(bindings.get(node.expression.text), certain);
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source);
        if (callee === "memo" || callee === "forwardRef") visit(node.arguments[0], bindings, certain);
        if (callee === "map" || callee === "flatMap") visit(node.arguments[0], bindings, false);
      } else {
        const transparent = ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
          ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) ||
          ts.isJsxFragment(node) || ts.isJsxExpression(node) || ts.isArrayLiteralExpression(node);
        ts.forEachChild(node, (child) => visit(child, bindings, certain && transparent));
      }
    }
    visit(entry, declarations, true);
  }
  // Fragment-only files also occur in the parser's pre-finalize inventory.
  if (!ts.isExternalModule(source)) {
    for (const statement of source.statements) {
      if (!ts.isExpressionStatement(statement)) continue;
      function fragment(node: ts.Node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) result.set(node, new Map([["default", true]]));
        ts.forEachChild(node, fragment);
      }
      fragment(statement.expression);
    }
  }
  return result;
}
