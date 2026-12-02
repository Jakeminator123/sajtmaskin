import ts from "typescript";
import type { FixEntry } from "../types";
import { createTsxSourceFile } from "./import-binding-ast";

const svgTags = new Set(["svg", "g", "path", "circle", "ellipse", "rect", "line", "polygon", "polyline", "defs", "mask", "pattern", "clipPath"]);
const svgGeometry = new Set(["d", "cx", "cy", "r", "rx", "ry", "x", "y", "x1", "x2", "y1", "y2",
  "width", "height", "points", "transform", "opacity", "fillOpacity", "strokeOpacity", "strokeWidth"]);

function isMathCall(node: ts.Expression, method: string): node is ts.CallExpression {
  return ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 1 &&
    ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken &&
    ts.isIdentifier(node.expression.expression) && node.expression.expression.text === "Math" &&
    node.expression.name.text === method;
}

function isSeedArithmetic(node: ts.Expression, param: string): boolean {
  if (ts.isNumericLiteral(node)) return Number.isFinite(Number(node.text));
  if (ts.isIdentifier(node)) return node.text === param;
  if (ts.isParenthesizedExpression(node)) return isSeedArithmetic(node.expression, param);
  return ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.PlusToken ||
      node.operatorToken.kind === ts.SyntaxKind.MinusToken ||
      node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) &&
    isSeedArithmetic(node.left, param) && isSeedArithmetic(node.right, param);
}

/** Match only a private, pure helper that returns a scaled sine's fractional part. */
function readFractionalSine(node: ts.Statement) {
  if (!ts.isFunctionDeclaration(node) || !node.name || node.asteriskToken || node.modifiers?.length ||
      node.parameters.length !== 1 || node.body?.statements.length !== 2) return null;
  const [param] = node.parameters;
  const [local, result] = node.body.statements;
  if (!ts.isIdentifier(param.name) || param.dotDotDotToken || param.initializer ||
      !ts.isVariableStatement(local) || !(local.declarationList.flags & ts.NodeFlags.Const) ||
      local.declarationList.declarations.length !== 1 || !ts.isReturnStatement(result) ||
      !result.expression || !ts.isBinaryExpression(result.expression)) return null;
  const [{ name, initializer }] = local.declarationList.declarations;
  if (!ts.isIdentifier(name) || name.text === param.name.text || !initializer ||
      !ts.isBinaryExpression(initializer) || initializer.operatorToken.kind !== ts.SyntaxKind.AsteriskToken ||
      !ts.isNumericLiteral(initializer.right) || !Number.isFinite(Number(initializer.right.text)) ||
      !isMathCall(initializer.left, "sin") ||
      !isSeedArithmetic(initializer.left.arguments[0], param.name.text)) return null;
  const { left, operatorToken, right } = result.expression;
  if (operatorToken.kind !== ts.SyntaxKind.MinusToken || !ts.isIdentifier(left) ||
      left.text !== name.text || !isMathCall(right, "floor") ||
      !ts.isIdentifier(right.arguments[0]) || right.arguments[0].text !== name.text) return null;
  return { name: node.name, fraction: result.expression };
}

const coordinateOperators = new Set([
  ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken,
]);

function constFeedsGeometry(declaration: ts.VariableDeclaration, checking: Set<ts.VariableDeclaration>): boolean {
  const { name, parent: list } = declaration;
  const block = list.parent.parent;
  if (!ts.isIdentifier(name) || !(list.flags & ts.NodeFlags.Const) ||
      !ts.isBlock(block) || checking.has(declaration)) return false;
  const identifierText = name.text;
  checking.add(declaration);
  let used = false;
  let safe = true;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === identifierText && node !== name) {
      used = true;
      safe = safe && feedsSvgGeometry(node, checking);
    }
    if (safe) ts.forEachChild(node, visit);
  }
  ts.forEachChild(block, visit);
  checking.delete(declaration);
  return used && safe;
}

function feedsSvgGeometry(node: ts.Node, checking: Set<ts.VariableDeclaration>): boolean {
  for (let parent = node.parent; parent; node = parent, parent = node.parent) {
    if (ts.isVariableDeclaration(parent)) {
      return parent.initializer === node && constFeedsGeometry(parent, checking);
    }
    if (ts.isJsxExpression(parent)) {
      const attribute = parent.parent;
      if (!ts.isJsxAttribute(attribute) || !ts.isIdentifier(attribute.name) ||
          !svgGeometry.has(attribute.name.text)) return false;
      const tag = attribute.parent.parent.tagName;
      return ts.isIdentifier(tag) && svgTags.has(tag.text);
    }
    if (ts.isParenthesizedExpression(parent) || ts.isTemplateSpan(parent) || ts.isTemplateExpression(parent) ||
        (ts.isPrefixUnaryExpression(parent) && coordinateOperators.has(parent.operator)) ||
        (ts.isBinaryExpression(parent) && coordinateOperators.has(parent.operatorToken.kind)) ||
        (ts.isConditionalExpression(parent) && parent.condition !== node)) continue;
    return false;
  }
  return false;
}

function hasOnlySvgCalls(source: ts.SourceFile, declaration: ts.Identifier): boolean {
  let valid = true;
  let used = false;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === declaration.text && node !== declaration) {
      // Refuse aliases, shadowing declarations, and any use that may affect control flow.
      if (!ts.isCallExpression(node.parent) || node.parent.expression !== node ||
          !feedsSvgGeometry(node.parent, new Set())) valid = false;
      else used = true;
    }
    if (valid) ts.forEachChild(node, visit);
  }
  visit(source);
  return valid && used;
}

export function fixSvgSeededNoise(code: string, filePath: string): {
  code: string;
  fixes: FixEntry[];
} {
  if (!/\.[jt]sx$/i.test(filePath) || !code.includes("Math.sin") || !code.includes("<svg")) {
    return { code, fixes: [] };
  }
  const source = createTsxSourceFile(filePath, code);
  let mathCanBeLocal = false;
  function checkMath(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === "Math" &&
        (!ts.isPropertyAccessExpression(node.parent) || node.parent.expression !== node)) mathCanBeLocal = true;
    if (!mathCanBeLocal) ts.forEachChild(node, checkMath);
  }
  checkMath(source);
  if (mathCanBeLocal) return { code, fixes: [] };
  const fractions = source.statements.flatMap((statement) => {
    const helper = readFractionalSine(statement);
    return helper && hasOnlySvgCalls(source, helper.name) ? [helper.fraction] : [];
  });
  if (!fractions.length) return { code, fixes: [] };
  for (const fraction of fractions.reverse()) {
    const start = fraction.getStart(source);
    // Flooring preserves the original [0, 1) range. One millionth of the
    // normalized sample is subpixel at the scale of typical SVG artwork.
    code = code.slice(0, start) + `Math.floor((${fraction.getText(source)}) * 1e6) / 1e6` + code.slice(fraction.end);
  }
  return {
    code,
    fixes: [{
      fixer: "svg-seeded-noise-fixer",
      category: "mechanical",
      file: filePath,
      description: "Stabilized fractional sine noise used by inline SVG",
    }],
  };
}
