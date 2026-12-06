import { parse as parseCss } from "postcss";
import ts from "typescript";
import type { CodeFile } from "../parser";
import { countParseErrors, isGuardablePath } from "./rules/import-binding-ast";

const TAIL_PLACEHOLDER_RE =
  /^\s*(?:\{\s*)?(?:\/\/\s*(?:\.{3}\s*(?:unchanged\s*)?$|(?:\.{3}\s*)?(?:rest|remaining)\b[^\n]*\b(?:unchanged|omitted|here)\b)|\/\*\s*(?:\.{3}\s*\*\/|(?:\.{3}\s*)?(?:rest|remaining)\b[^*]*\b(?:unchanged|omitted|here)\b[^*]*\*\/))/im;

export type TruncationSign = "ellipsis_or_rest_unchanged_tail" | "invalid_syntax";

/** Check syntax and omission markers. File length cannot distinguish a cut from a deletion. */
export function detectTruncationSign({
  path,
  content,
}: Pick<CodeFile, "path" | "content">): TruncationSign | null {
  const script = isGuardablePath(path);
  const css = /\.css$/i.test(path);
  const json = /\.jsonc?$/i.test(path);
  if (!script && !css && !json) return null;

  const tail = content.trimEnd().slice(-200);
  if (TAIL_PLACEHOLDER_RE.test(tail) || /^\.\.\.\s*$/m.test(tail)) {
    return "ellipsis_or_rest_unchanged_tail";
  }
  if (script) {
    // Next.js also accepts JSX in .js source files.
    const scriptPath = /\.js$/i.test(path) ? `${path}x` : path;
    return countParseErrors(content, scriptPath) > 0 ? "invalid_syntax" : null;
  }

  try {
    if (css) {
      parseCss(content, { from: path });
    } else if (path === "package.json") {
      JSON.parse(content);
    } else {
      // TypeScript configs and .jsonc files can legitimately have comments and trailing commas.
      const source = ts.parseJsonText(path, content) as ts.JsonSourceFile & {
        parseDiagnostics: readonly ts.Diagnostic[];
      };
      if (source.parseDiagnostics.length > 0) return "invalid_syntax";
    }
    return null;
  } catch {
    return "invalid_syntax";
  }
}
