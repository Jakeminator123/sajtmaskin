/**
 * Signs that a generated file was cut off or abbreviated.
 *
 * Shared by the LLM fixer (before it merges a repair) and the version merge
 * (before it accepts a file that came back much smaller). Pure on purpose:
 * the merge must stay free of model and database imports.
 */

const TAIL_PLACEHOLDER_RE =
  /(\/\/\s*\.{3}|\/\*\s*(rest|remaining|unchanged|truncated)[^*]*\*\/|\.{3}\s*$|\/\/\s*rest\s+(of\s+)?(the\s+)?(code|file)\s+(unchanged|here)|\/\/\s*\(.*?unchanged.*?\))/i;

export type TruncationSign = "ellipsis_or_rest_unchanged_tail" | "unbalanced_delimiters";

/**
 * `null` when the file looks complete. The delimiter check is naive (false
 * positives are possible inside regex literals) but catches the common
 * "missing }" truncation.
 */
export function detectTruncationSign(content: string): TruncationSign | null {
  const tail = content.trimEnd().slice(-160);
  if (TAIL_PLACEHOLDER_RE.test(tail)) return "ellipsis_or_rest_unchanged_tail";
  if (!hasBalancedDelimiters(content)) return "unbalanced_delimiters";
  return null;
}

export function hasBalancedDelimiters(src: string): boolean {
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (c === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (c === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === '"') inDouble = false;
      continue;
    }
    if (inBacktick) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "`") inBacktick = false;
      continue;
    }
    if (c === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (c === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      continue;
    }
    if (c === '"') {
      inDouble = true;
      continue;
    }
    if (c === "`") {
      inBacktick = true;
      continue;
    }
    if (c === "{") brace++;
    else if (c === "}") brace--;
    else if (c === "(") paren++;
    else if (c === ")") paren--;
    else if (c === "[") bracket++;
    else if (c === "]") bracket--;
    if (brace < 0 || paren < 0 || bracket < 0) return false;
  }
  return brace === 0 && paren === 0 && bracket === 0;
}
