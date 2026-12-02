import ts from "typescript";
import type { CodeFile } from "@/lib/gen/parser";
import type { FixEntry } from "../types";
import { createTsxSourceFile } from "./import-binding-ast";

// ---------------------------------------------------------------------------
// Detects missing provider wrapping in root layout and injects it.
//
// Currently handles:
//  1. ThemeProvider (next-themes) — when theme signals are present
//  2. Toaster (sonner) — when toast usage is detected elsewhere
//  3. Hoist raw <script> / next/script <Script> / <Analytics /> out of
//     ThemeProvider. ThemeProvider is a Client Component; a <script> child
//     makes React 19 warn "Encountered a script tag while rendering React
//     component" and trip the Next overlay (prod chats 2026-08-18:
//     a53cf1ee / 3b8fbc58 — JSON-LD + Analytics inside ThemeProvider).
//
// Does NOT touch custom providers (CartProvider, AuthProvider, …) because
// those require app-specific props. The cross-file-import-checker already
// generates functional provider stubs for those.
// ---------------------------------------------------------------------------

const LAYOUT_FILE_RE = /^(?:src\/)?app\/layout\.(tsx|jsx)$/;
const THEME_SIGNAL_RE =
  /className=.*\bdark\b|class=.*\bdark\b|next-themes/;
const THEME_PROVIDER_USAGE_RE = /ThemeProvider|useTheme/;
const TOAST_USAGE_RE = /\btoast\s*\(|\bsonner\b|\bToaster\b/;
const SONNER_BOILERPLATE_RE = /^(?:src\/)?components\/ui\/sonner\.tsx$/;

const THEME_PROVIDER_IMPORT = 'import { ThemeProvider } from "next-themes";';

function isRootLayout(path: string): boolean {
  return LAYOUT_FILE_RE.test(path.replace(/\\/g, "/"));
}

function hasThemeProvider(content: string): boolean {
  return /\bThemeProvider\b/.test(content);
}

export function isSonnerBoilerplate(path: string): boolean {
  return SONNER_BOILERPLATE_RE.test(path.replace(/\\/g, "/"));
}

function projectUsesTheme(files: CodeFile[]): boolean {
  return files.some(
    (f) =>
      !isRootLayout(f.path) &&
      !isSonnerBoilerplate(f.path) &&
      /\.(tsx?|jsx?)$/.test(f.path) &&
      THEME_PROVIDER_USAGE_RE.test(f.content),
  );
}

function projectUsesToasts(files: CodeFile[]): boolean {
  return files.some(
    (f) =>
      !isRootLayout(f.path) &&
      !isSonnerBoilerplate(f.path) &&
      /\.(tsx?|jsx?)$/.test(f.path) &&
      TOAST_USAGE_RE.test(f.content),
  );
}

function depsInclude(files: CodeFile[], pkg: string): boolean {
  const pkgFile = files.find(
    (f) => f.path.replace(/\\/g, "/") === "package.json",
  );
  return pkgFile ? pkgFile.content.includes(`"${pkg}"`) : false;
}

function addImport(content: string, importLine: string): string {
  const lines = content.split("\n");
  let lastImportIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*import\s/.test(lines[i]!)) lastImportIdx = i;
  }
  if (lastImportIdx >= 0) {
    lines.splice(lastImportIdx + 1, 0, importLine);
  } else {
    lines.unshift(importLine);
  }
  return lines.join("\n");
}

/**
 * Wrap the ENTIRE `<body>` content in the provider — never a nested
 * `{children}` token.
 *
 * Prod incident 2026-08-01 (chat e8bd3ba6, "Sniglar på Mars"): the previous
 * implementation wrapped the first `{children}` occurrence, which in scaffold
 * layouts sits inside `<main>`. next-themes' ThemeProvider renders an inline
 * theme-init `<script>`, and with the provider injected mid-tree the preview
 * threw "Encountered a script tag while rendering React component" plus a
 * hydration mismatch that cross-matched sibling elements. Body level is the
 * documented next-themes placement and keeps the script out of the content
 * tree. Returns null when no body section is found (skip injection — a root
 * layout without <body> is broken for other reasons).
 */
function wrapBodyContentWithProvider(
  content: string,
  providerTag: string,
  attrs: string,
): string | null {
  // Line-anchored on purpose (Bugbot on #709): a bare /<body…>/ also matches
  // prose in comments ("// the <body> element…") and would splice the provider
  // into the comment. In a real root layout the JSX tags start their own lines,
  // while comment mentions carry a `//`, `*` or `{/*` prefix and never match.
  const bodyOpenMatch = /^[ \t]*<body\b[^>]*>/m.exec(content);
  if (!bodyOpenMatch) return null;
  const openEnd = bodyOpenMatch.index + bodyOpenMatch[0].length;

  let bodyCloseMatch: RegExpExecArray | null = null;
  for (const match of content.matchAll(/^([ \t]*)<\/body>/gm)) {
    bodyCloseMatch = match;
  }
  if (!bodyCloseMatch) return null;
  const closeIdx = bodyCloseMatch.index + bodyCloseMatch[1]!.length;
  if (closeIdx <= openEnd) return null;

  const opening = attrs ? `<${providerTag} ${attrs}>` : `<${providerTag}>`;
  const closing = `</${providerTag}>`;
  // Indentation of the `</body>` line drives the inserted lines so the
  // result stays readable for follow-up prompts that echo file contents.
  const closeIndent = bodyCloseMatch[1]!;
  const innerIndent = `${closeIndent}  `;
  const inner = content.slice(openEnd, closeIdx).replace(/\s+$/, "");

  return (
    content.slice(0, openEnd) +
    `\n${innerIndent}${opening}` +
    inner +
    `\n${innerIndent}${closing}` +
    `\n${closeIndent}` +
    content.slice(closeIdx)
  );
}

function fixSonnerHost(content: string, filePath: string, needsHost: boolean): string {
  if (!needsHost && !content.includes("@/components/ui/sonner")) return content;
  const file = createTsxSourceFile(filePath, content);
  const hosts: string[] = [];
  let directToaster = false;
  let wrapperImport: ts.ImportDeclaration | undefined;
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        !["sonner", "@/components/ui/sonner"].includes(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause?.namedBindings || clause.isTypeOnly) continue;
    if (ts.isNamespaceImport(clause.namedBindings)) {
      hosts.push(`${clause.namedBindings.name.text}.Toaster`);
    } else {
      for (const binding of clause.namedBindings.elements) {
        if (!binding.isTypeOnly && (binding.propertyName ?? binding.name).text === "Toaster") {
          hosts.push(binding.name.text);
          if (binding.name.text !== "Toaster" || binding.propertyName) continue;
          if (statement.moduleSpecifier.text === "sonner") directToaster = true;
          else if (!clause.name && clause.namedBindings.elements.length === 1) wrapperImport = statement;
        }
      }
    }
  }
  const names = new Set<string>();
  const mounted = new Set<string>();
  let body: ts.JsxElement | undefined;
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node)) names.add(node.text);
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) mounted.add(node.tagName.getText(file));
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === "body") body = node;
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!body) return content;
  // An older fixer appended an empty host after the customer's own Toaster.
  // Only remove the exact extra import and trailing sibling it used to generate.
  if (directToaster && wrapperImport) {
    const children = body.children.filter(child => !ts.isJsxText(child) || child.text.trim());
    const last = children.at(-1);
    const previous = children.at(-2);
    if (last && previous && ts.isJsxSelfClosingElement(last) && last.tagName.getText(file) === "Toaster" &&
        !last.attributes.properties.length && ts.isJsxSelfClosingElement(previous) &&
        previous.tagName.getText(file) === "Toaster" && wrapperImport.end <= last.getStart(file)) {
      return content.slice(0, wrapperImport.getStart(file)) + content.slice(wrapperImport.end, last.getStart(file)) +
        content.slice(last.end);
    }
  }
  if (!needsHost || hosts.some(host => mounted.has(host))) return content;
  const endOfBody = body.closingElement.getStart(file);
  let host = hosts[0] ?? "Toaster";
  if (!hosts.length && names.has(host)) {
    host = "SonnerToaster";
    for (let suffix = 2; names.has(host); suffix++) host = `SonnerToaster${suffix}`;
  }
  const withHost = content.slice(0, endOfBody) + `<${host} />\n` + content.slice(endOfBody);
  if (hosts.length) return withHost;
  // Keep the directive prologue first and never split an existing import.
  const anchor = file.statements.find(s =>
    !(ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression)))?.getStart(file) ?? 0;
  const specifier = host === "Toaster" ? host : `Toaster as ${host}`;
  return withHost.slice(0, anchor) + `\nimport { ${specifier} } from "@/components/ui/sonner";\n` + withHost.slice(anchor);
}

const THEME_PROVIDER_CLOSE = "</ThemeProvider>";
const HOISTABLE_OPEN_RE = /<(script|Script|Analytics)\b/g;

function isInsideCommentOrString(source: string, index: number): boolean {
  let i = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  while (i < index) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      i += 1;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (quote) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i += 2;
      continue;
    }
    if (ch === "{" && next === "/" && source[i + 2] === "*") {
      blockComment = true;
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      i += 1;
      continue;
    }
    i += 1;
  }
  return lineComment || blockComment || quote !== null;
}

function isLikelyJsxTagAt(source: string, index: number): boolean {
  if (isInsideCommentOrString(source, index)) return false;
  if (index === 0) return true;
  const prev = source[index - 1];
  return prev !== undefined && /[\s>({\[]/.test(prev);
}

function findLiveTag(source: string, needle: string, from = 0): number {
  let start = from;
  while (start < source.length) {
    const idx = source.indexOf(needle, start);
    if (idx < 0) return -1;
    if (!isInsideCommentOrString(source, idx) && isLikelyJsxTagAt(source, idx)) return idx;
    start = idx + needle.length;
  }
  return -1;
}

function findMatchingBraceClose(source: string, openIdx: number): number | null {
  let depth = 0;
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let i = openIdx; i < source.length; i++) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "{" && next === "/" && source[i + 2] === "*") {
      blockComment = true;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return null;
}

/**
 * `{` after `=>` / `function` / `if (` is a statement block, not a JSX
 * child expression. Walking back to that brace and hoisting it leaves
 * `{schemas.map(s => )}` / `{(() => )()}`. Fail closed — leave the tag.
 */
function looksLikeStatementBlockOpen(source: string, openIdx: number): boolean {
  const before = source.slice(0, openIdx).replace(/\s+$/, "");
  if (before.endsWith("=>")) return true;
  if (
    /(?:^|[^\p{L}\p{N}_])(?:function|catch|finally|else|do|try)(?:\s+\w+)?\s*(?:\([^)]*\))?\s*$/u.test(
      before,
    )
  ) {
    return true;
  }
  if (/(?:^|[^\p{L}\p{N}_])(?:if|for|while|switch|catch)\s*\([^)]*\)\s*$/u.test(before)) {
    return true;
  }
  const after = source.slice(openIdx + 1).replace(/^\s+/, "");
  return /^(?:return|const|let|var|if|for|while|switch|try|throw|function|class|debugger|break|continue)\b/.test(
    after,
  );
}

/**
 * True only when `name` is the local binding of an import from `moduleRe`
 * in the same declaration. Independent `from "next/script"` + `import Script`
 * checks would hoist a local `<Script>` when next/script is aliased
 * (F-336d29e84d4a).
 */
function importBindsNameFromModule(
  source: string,
  name: string,
  moduleRe: string,
): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Named local binding is `Name` or `Foo as Name`, not `Name as Other`.
  return new RegExp(
    String.raw`import\s+(?!type\s)(?:${n}\b(?:\s*,\s*\{[^}]*\})?|\*\s+as\s+${n}\b|\{(?:[^}]*,)*\s*(?:type\s+)?(?:[\w$]+\s+as\s+)?${n}\s*(?:,[^}]*)?\})\s+from\s+["'](?:${moduleRe})["']`,
  ).test(source);
}

/**
 * next/script `<Script>` and Vercel `<Analytics />` only. A local component
 * with the same name must stay put — the hoist regex matches the tag name,
 * not the import.
 */
function isHoistableTagName(name: string, source: string): boolean {
  if (name === "script") return true;
  if (name === "Script") {
    return importBindsNameFromModule(source, "Script", String.raw`next\/script`);
  }
  if (name === "Analytics") {
    return importBindsNameFromModule(
      source,
      "Analytics",
      String.raw`@vercel\/analytics(?:\/(?:next|react))?`,
    );
  }
  return false;
}

/**
 * If the hoistable tag sits inside a JSX child expression (`{enabled &&
 * <Analytics />}`), expand to the whole `{…}` so we do not leave
 * `{enabled && }` behind. Statement blocks and attribute values return
 * null so the caller skips the node instead of corrupting TSX.
 */
function expandToEnclosingJsxExpression(
  source: string,
  start: number,
  end: number,
): { start: number; end: number } | null {
  let depth = 0;
  for (let j = start - 1; j >= 0; j--) {
    if (isInsideCommentOrString(source, j)) continue;
    const ch = source[j]!;
    if (ch === "}") depth += 1;
    else if (ch === "{") {
      if (depth === 0) {
        const before = source.slice(0, j).replace(/\s+$/, "");
        // Attribute value (`prop={<Analytics />}`) cannot be hoisted
        // without leaving `prop={}`. Leave it in place.
        if (before.endsWith("=")) return null;
        if (looksLikeStatementBlockOpen(source, j)) return null;
        const close = findMatchingBraceClose(source, j);
        if (close !== null && close >= end - 1) return { start: j, end: close + 1 };
        return { start, end };
      }
      depth -= 1;
    }
  }
  return { start, end };
}

function findOpeningTagEnd(source: string, tagStart: number): number | null {
  let quote: string | null = null;
  let brace = 0;
  for (let i = tagStart + 1; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < source.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      brace += 1;
      continue;
    }
    if (ch === "}") {
      if (brace > 0) brace -= 1;
      continue;
    }
    if (brace > 0) continue;
    if (ch === "/" && source[i + 1] === ">") return i + 2;
    if (ch === ">") return i + 1;
  }
  return null;
}

function isSelfClosingOpen(source: string, tagStart: number, openEnd: number): boolean {
  return /\/\s*>$/.test(source.slice(tagStart, openEnd));
}

function findMatchingClose(source: string, innerStart: number, tagName: string): number | null {
  const close = `</${tagName}>`;
  const openNeedle = `<${tagName}`;
  let depth = 1;
  let i = innerStart;
  while (i < source.length) {
    const nextOpen = findLiveTag(source, openNeedle, i);
    const nextClose = findLiveTag(source, close, i);
    if (nextClose < 0) return null;
    const openIsTag =
      nextOpen >= 0 &&
      nextOpen < nextClose &&
      (source[nextOpen + openNeedle.length] === undefined ||
        /[\s/>]/.test(source[nextOpen + openNeedle.length]!));
    if (openIsTag) {
      const openEnd = findOpeningTagEnd(source, nextOpen);
      if (openEnd === null) return null;
      if (!isSelfClosingOpen(source, nextOpen, openEnd)) depth += 1;
      i = openEnd;
      continue;
    }
    depth -= 1;
    if (depth === 0) return nextClose;
    i = nextClose + close.length;
  }
  return null;
}

type HoistableNode = { start: number; end: number; name: string; text: string };

function findHoistableJsx(inner: string, source: string): HoistableNode[] {
  const nodes: HoistableNode[] = [];
  const scan = new RegExp(HOISTABLE_OPEN_RE.source, "g");
  let match: RegExpExecArray | null;
  while ((match = scan.exec(inner)) !== null) {
    if (!isLikelyJsxTagAt(inner, match.index)) continue;
    const name = match[1]!;
    if (!isHoistableTagName(name, source)) continue;
    const openEnd = findOpeningTagEnd(inner, match.index);
    if (openEnd === null) continue;
    let end = openEnd;
    if (!isSelfClosingOpen(inner, match.index, openEnd)) {
      const closeStart = findMatchingClose(inner, openEnd, name);
      if (closeStart === null) continue;
      end = closeStart + `</${name}>`.length;
    }
    const expanded = expandToEnclosingJsxExpression(inner, match.index, end);
    if (expanded === null) continue;
    nodes.push({
      start: expanded.start,
      end: expanded.end,
      name,
      text: inner.slice(expanded.start, expanded.end).trim(),
    });
    scan.lastIndex = expanded.end;
  }
  return nodes;
}

/**
 * Move <script>, next/script <Script>, and <Analytics /> from inside
 * ThemeProvider to siblings after </ThemeProvider>. Safe no-op when those
 * nodes already sit outside the provider (or there is no provider).
 */
function hoistScriptishOutOfThemeProvider(
  content: string,
): { content: string; description: string } | null {
  const openIdx = findLiveTag(content, "<ThemeProvider");
  if (openIdx < 0) return null;
  const openEnd = findOpeningTagEnd(content, openIdx);
  if (openEnd === null || isSelfClosingOpen(content, openIdx, openEnd)) return null;
  const closeStart = findMatchingClose(content, openEnd, "ThemeProvider");
  if (closeStart === null) return null;

  const inner = content.slice(openEnd, closeStart);
  const nodes = findHoistableJsx(inner, content);
  if (nodes.length === 0) return null;

  let nextInner = inner;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    const before = nextInner.slice(0, node.start);
    const after = nextInner.slice(node.end);
    nextInner = before.replace(/[ \t]+$/, "") + after.replace(/^\r?\n/, "\n");
  }
  nextInner = nextInner.replace(/\n[ \t]*\n[ \t]*$/, "\n");

  const lineStart = content.lastIndexOf("\n", closeStart - 1) + 1;
  const indent = /^[ \t]*/.exec(content.slice(lineStart, closeStart))?.[0] ?? "";
  const closeEnd = closeStart + THEME_PROVIDER_CLOSE.length;
  const hoisted = nodes.map((node) => `${indent}${node.text}`).join("\n");
  const kinds = [...new Set(nodes.map((node) => node.name))];

  return {
    content:
      content.slice(0, openEnd) +
      nextInner +
      content.slice(closeStart, closeEnd) +
      "\n" +
      hoisted +
      content.slice(closeEnd),
    description: `Moved ${kinds.join(" + ")} out of ThemeProvider in root layout so React does not render a <script> inside a client component`,
  };
}

/**
 * The exact wrap shape the pre-2026-08-01 fixer injected around a nested
 * `{children}` (attrs are the fixer's own — a hand-written provider with
 * other attrs never matches). Whitespace is matched loosely because
 * follow-up generations may re-indent the block.
 */
const LEGACY_MIDTREE_WRAP_RE =
  /<ThemeProvider attribute="class" defaultTheme="system" enableSystem>\s*\{children\}\s*<\/ThemeProvider>/;

function providerIsDirectChildOfBody(content: string): boolean {
  return /<body\b[^>]*>\s*<ThemeProvider\b/.test(content);
}

/**
 * Heal pass for layouts that already carry the old mid-tree injection
 * (persisted by earlier generations — 36 of 60 prod versions in the 14 days
 * before the fix). Strips the legacy wrap back to `{children}` and re-wraps
 * at body level, so an affected site is repaired on its next generation.
 * When a body-level provider already exists (e.g. a follow-up added one
 * without removing the old inner wrap — Bugbot on #709), stripping the inner
 * wrap IS the whole fix; re-wrapping would double-nest the provider.
 */
function relocateLegacyMidTreeProvider(
  content: string,
): { content: string; description: string } | null {
  const legacyMatch = LEGACY_MIDTREE_WRAP_RE.exec(content);
  if (!legacyMatch) return null;
  // The match is itself the body-level provider (new-style output for a body
  // whose only content is {children}) — correct placement, nothing to heal.
  if (/<body\b[^>]*>\s*$/.test(content.slice(0, legacyMatch.index))) return null;

  const stripped = content.replace(LEGACY_MIDTREE_WRAP_RE, "{children}");
  if (providerIsDirectChildOfBody(stripped)) {
    return {
      content: stripped,
      description:
        "Removed legacy nested ThemeProvider wrap in root layout (a body-level provider already exists)",
    };
  }
  const rewrapped = wrapBodyContentWithProvider(
    stripped,
    "ThemeProvider",
    'attribute="class" defaultTheme="system" enableSystem',
  );
  if (rewrapped === null) return null;
  return {
    content: rewrapped,
    description:
      "Relocated previously injected ThemeProvider from a nested wrapper to the <body> level in root layout",
  };
}

export function fixLayoutProviders(files: CodeFile[]): {
  files: CodeFile[];
  fixes: FixEntry[];
} {
  const layout = files.find((f) => isRootLayout(f.path));
  if (!layout) return { files, fixes: [] };

  let content = layout.content;
  const fixes: FixEntry[] = [];

  // --- ThemeProvider: heal legacy mid-tree injection ---
  const relocated = relocateLegacyMidTreeProvider(content);
  if (relocated !== null) {
    content = relocated.content;
    fixes.push({
      fixer: "layout-provider-fixer",
      category: "mechanical",
      description: relocated.description,
      file: layout.path,
    });
  }

  // --- ThemeProvider ---
  const needsTheme =
    !hasThemeProvider(content) &&
    (THEME_SIGNAL_RE.test(content) || projectUsesTheme(files)) &&
    depsInclude(files, "next-themes");

  if (needsTheme) {
    const wrapped = wrapBodyContentWithProvider(
      content,
      "ThemeProvider",
      'attribute="class" defaultTheme="system" enableSystem',
    );
    if (wrapped !== null) {
      content = addImport(wrapped, THEME_PROVIDER_IMPORT);
      fixes.push({
        fixer: "layout-provider-fixer",
        category: "mechanical",
        description:
          "Injected ThemeProvider from next-themes around the <body> content in root layout",
        file: layout.path,
      });
    }
  }

  // --- Toaster ---
  const withToaster = fixSonnerHost(content, layout.path, projectUsesToasts(files));
  if (withToaster !== content) {
    content = withToaster;
    fixes.push({
      fixer: "layout-provider-fixer",
      category: "mechanical",
      description: "Restored a single usable Sonner notification host in the root layout",
      file: layout.path,
    });
  }

  // --- Script/Analytics inside ThemeProvider (client boundary) ---
  const hoisted = hoistScriptishOutOfThemeProvider(content);
  if (hoisted !== null) {
    content = hoisted.content;
    fixes.push({
      fixer: "layout-provider-fixer",
      category: "mechanical",
      description: hoisted.description,
      file: layout.path,
    });
  }

  if (fixes.length === 0) return { files, fixes: [] };

  const updated = files.map((f) =>
    f.path === layout.path ? { ...f, content } : f,
  );
  return { files: updated, fixes };
}
