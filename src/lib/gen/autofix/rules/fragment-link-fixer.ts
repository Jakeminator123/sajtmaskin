import ts from "typescript";

const routerProps = new Set(["as", "replace", "scroll", "shallow", "prefetch", "locale", "legacyBehavior",
  "passHref", "onNavigate", "transitionTypes", "unstable_dynamicOnHover", "unstable_forceOptimisticNavigation"]);

function plainFragment(attributes: ts.JsxAttributes): boolean {
  let href = false;
  for (const prop of attributes.properties) {
    if (!ts.isJsxAttribute(prop) || !ts.isIdentifier(prop.name) || routerProps.has(prop.name.text)) return false;
    if (prop.name.text !== "href") continue;
    if (href) return false;
    const init = prop.initializer;
    const value = init && ts.isJsxExpression(init) ? init.expression : init;
    if (!value) return false;
    href = ts.isStringLiteralLike(value) ? /^#[^#\s]/u.test(value.text)
      : ts.isTemplateExpression(value) && value.head.text.startsWith("#");
    if (!href) return false;
  }
  return href;
}

/**
 * Next may short-circuit navigation when the requested fragment is already
 * current. Native anchors scroll again, including after a manual scroll back.
 * Change tag names only, leave routes, unknown spreads and router features alone.
 */
export function fixFragmentLinks(code: string): string {
  if (!code.includes("next/link") || !code.includes("#")) return code;
  const file = ts.createSourceFile("fragment.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = file.statements.find((s): s is ts.ImportDeclaration =>
    ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === "next/link"
    && !s.importClause?.isTypeOnly && Boolean(s.importClause?.name));
  const binding = declaration?.importClause?.name;
  if (!binding || !declaration) return code;
  const edits: { start: number; end: number; text: string }[] = [];
  let references = 0;
  let shadowed = false;
  const replace = (node: ts.Node) => edits.push({ start: node.getStart(file), end: node.end, text: "a" });
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && node.text === binding!.text && node !== binding) {
      references++;
      const parent = node.parent;
      if (ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isBindingElement(parent)
        || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent)
        || ts.isClassExpression(parent)) shadowed = true;
    }
    const tag = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (tag && ts.isIdentifier(tag.tagName) && tag.tagName.text === binding!.text && plainFragment(tag.attributes)) {
      if (ts.isJsxSelfClosingElement(node)) replace(tag.tagName);
      if (ts.isJsxElement(node) && node.closingElement.tagName.getText(file) === binding!.text) {
        replace(tag.tagName);
        replace(node.closingElement.tagName);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (shadowed || !edits.length) return code;
  if (references === edits.length && !declaration.importClause?.namedBindings) {
    edits.push({ start: declaration.getStart(file), end: declaration.end, text: "" });
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    code = code.slice(0, start) + text + code.slice(end);
  }
  return code;
}
