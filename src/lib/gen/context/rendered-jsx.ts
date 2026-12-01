import ts from "typescript";

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

/** Index JSX reached from each export's returned expression, including local components. */
export function renderedJsxExports(source: ts.SourceFile, isVisible: (opening: Opening) => boolean): Map<Opening, Set<string>> {
  const declarations = new Map<string, ts.Node>();
  const entries = new Map<string, ts.Node>();
  const result = new Map<Opening, Set<string>>();
  for (const statement of source.statements) {
    const flags = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) ?? [] : [];
    const exported = flags.some((flag) => flag.kind === ts.SyntaxKind.ExportKeyword);
    const isDefault = flags.some((flag) => flag.kind === ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(statement)) {
      if (statement.name) declarations.set(statement.name.text, statement);
      if (exported && (isDefault || statement.name)) entries.set(isDefault ? "default" : statement.name!.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const binding of statement.declarationList.declarations) {
        if (!binding.initializer || !ts.isIdentifier(binding.name)) continue;
        declarations.set(binding.name.text, binding.initializer);
        if (exported) entries.set(binding.name.text, binding.initializer);
      }
    } else if (ts.isExportAssignment(statement)) {
      entries.set("default", statement.expression);
    } else if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier &&
        statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const spec of statement.exportClause.elements) entries.set(spec.name.text, spec.propertyName ?? spec.name);
    }
  }

  for (const [name, entry] of entries) {
    const seen = new Set<ts.Node>();
    function visit(node: ts.Node | undefined, bindings: ReadonlyMap<string, ts.Node>) {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (ts.isIdentifier(node)) {
        visit(bindings.get(node.text), bindings);
      } else if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
        visit(node.body, bindings);
      } else if (ts.isBlock(node)) {
        const locals = new Map(bindings);
        for (const statement of node.statements) {
          if (ts.isFunctionDeclaration(statement) && statement.name) locals.set(statement.name.text, statement);
          if (ts.isVariableStatement(statement)) {
            for (const binding of statement.declarationList.declarations) {
              if (ts.isIdentifier(binding.name) && binding.initializer) locals.set(binding.name.text, binding.initializer);
            }
          }
        }
        // Only values that flow into a return can mount JSX. Skip unused
        // declarations, handlers and effects in the same component body.
        function returns(child: ts.Node) {
          if (ts.isReturnStatement(child)) visit(child.expression, locals);
          else if (ts.isIfStatement(child)) {
            if (child.expression.kind !== ts.SyntaxKind.FalseKeyword) returns(child.thenStatement);
            if (child.elseStatement && child.expression.kind !== ts.SyntaxKind.TrueKeyword) returns(child.elseStatement);
          } else if (ts.isBlock(child)) visit(child, locals);
          else if (!ts.isFunctionLike(child) && !ts.isVariableStatement(child) &&
              !ts.isExpressionStatement(child)) ts.forEachChild(child, returns);
        }
        for (const statement of node.statements) {
          returns(statement);
          if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
        }
      } else if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        if (!isVisible(opening)) return;
        const names = result.get(opening) ?? new Set<string>();
        names.add(name);
        result.set(opening, names);
        if (ts.isIdentifier(opening.tagName)) visit(bindings.get(opening.tagName.text), bindings);
        if (ts.isJsxElement(node)) for (const child of node.children) visit(child, bindings);
      } else if (ts.isConditionalExpression(node)) {
        if (node.condition.kind !== ts.SyntaxKind.FalseKeyword) visit(node.whenTrue, bindings);
        if (node.condition.kind !== ts.SyntaxKind.TrueKeyword) visit(node.whenFalse, bindings);
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (node.left.kind !== ts.SyntaxKind.FalseKeyword) visit(node.right, bindings);
      } else if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression)) visit(bindings.get(node.expression.text), bindings);
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText(source);
        if (["map", "flatMap", "memo", "forwardRef"].includes(callee)) {
          for (const arg of node.arguments) visit(arg, bindings);
        }
      } else {
        ts.forEachChild(node, (child) => visit(child, bindings));
      }
    }
    visit(entry, declarations);
  }
  // Fragment-only files also occur in the parser's pre-finalize inventory.
  if (!ts.isExternalModule(source)) {
    for (const statement of source.statements) {
      if (!ts.isExpressionStatement(statement)) continue;
      function fragment(node: ts.Node) {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) result.set(node, new Set(["default"]));
        ts.forEachChild(node, fragment);
      }
      fragment(statement.expression);
    }
  }
  return result;
}
