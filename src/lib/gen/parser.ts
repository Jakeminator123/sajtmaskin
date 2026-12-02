import { validateFilePath, sanitizeFilePath } from "./security/path-validator";

export interface CodeFile {
  path: string;
  content: string;
  language: string;
}

export interface CodeProject {
  files: CodeFile[];
}

const FENCE_LINE_RE = /^([ \t]*)(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)/gm;
// Match only the identifying attributes so extra attributes remain supported.
const FILE_FENCE_INFO_RE = /^(\w+)[ \t]+file="([^"]+)"/;

type OpenFileFence = {
  path: string | null;
  language: string;
  marker: string;
  indent: number;
  contentStart: number;
  markdown: boolean;
};

function* scanFileFences(content: string): Iterable<OpenFileFence & { contentEnd?: number }> {
  let open: OpenFileFence | undefined;
  let markdownExample: string | undefined;

  for (const match of content.matchAll(FENCE_LINE_RE)) {
    const [line, indent, marker, info] = match;
    const bare = !info.trim();
    if (markdownExample) {
      if (bare && marker[0] === markdownExample[0] && marker.length >= markdownExample.length) {
        markdownExample = undefined;
      }
      continue;
    }

    const atFileBoundary = !open || (marker[0] === "`" && marker.length >= open.marker.length && indent.length <= open.indent);
    if (open && atFileBoundary && bare) {
      const end = match.index - (content[match.index - 2] === "\r" ? 2 : 1);
      yield { ...open, contentEnd: Math.max(open.contentStart, end) };
      open = undefined;
      continue;
    }

    const header = atFileBoundary && marker[0] === "`" ? FILE_FENCE_INFO_RE.exec(info) : null;
    if (header) {
      // Another file header cannot supply the preceding file's missing closer.
      if (open) yield open;
      const [, language, rawPath] = header;
      open = {
        path: resolveFilePath(rawPath), language, marker, indent: indent.length,
        contentStart: match.index + line.length,
        markdown: /^(?:md|mdx|markdown)$/i.test(language) || /\.(?:md|mdx|markdown)$/i.test(rawPath.trim()),
      };
    } else if (open?.markdown) {
      // A regular code example inside a Markdown file owns its own closer.
      markdownExample = marker;
    }
  }
  if (open) yield open;
}

function resolveFilePath(rawPath: string): string | null {
  const path = rawPath.trim();
  if (!path) return null;
  if (validateFilePath(path).valid) return path;

  const sanitized = sanitizeFilePath(path);
  if (sanitized === "unnamed-file.txt" || !validateFilePath(sanitized).valid) return null;
  return sanitized;
}

/** An interrupted file fence may otherwise disappear from the parsed project. */
export function findUnclosedCodeProjectFile(content: string): string | null {
  for (const { path, contentEnd } of scanFileFences(content)) {
    if (path && contentEnd === undefined) return path;
  }
  return null;
}

export function getCodeProjectFileRanges(content: string): Array<{ path: string; start: number; end: number }> {
  return [...scanFileFences(content)].flatMap(({ path, contentStart, contentEnd }) =>
    path && contentEnd !== undefined ? [{ path, start: contentStart, end: contentEnd }] : []);
}

/** Replace only the parsed file's own fence, treating its contents as literal text. */
export function replaceCodeProjectFileContent(
  content: string,
  file: CodeFile,
  updatedContent: string,
): string {
  for (const { path, contentStart, contentEnd } of scanFileFences(content)) {
    if (path === file.path && contentEnd !== undefined && content.slice(contentStart, contentEnd) === file.content) {
      return content.slice(0, contentStart) + updatedContent + content.slice(contentEnd);
    }
  }
  return content;
}

/**
 * Parses generated content in CodeProject format into individual files.
 *
 * Extracts all ````lang file="path"``` blocks.
 * Skips blocks with empty content and deduplicates by path (first occurrence wins).
 */
export function parseCodeProject(content: string): CodeProject {
  const files: CodeFile[] = [];
  const seen = new Set<string>();

  for (const { path, language, contentStart, contentEnd } of scanFileFences(content)) {
    if (!path || contentEnd === undefined || seen.has(path)) continue;
    const fileContent = content.slice(contentStart, contentEnd);
    if (!fileContent.trim()) continue;
    seen.add(path);

    files.push({ path, content: fileContent, language });
  }

  return { files };
}

function inferFenceLanguage(file: Pick<CodeFile, "path" | "language">): string {
  if (file.language?.trim()) return file.language.trim();
  if (file.path.endsWith(".tsx")) return "tsx";
  if (file.path.endsWith(".ts")) return "ts";
  if (file.path.endsWith(".jsx")) return "jsx";
  if (file.path.endsWith(".js")) return "js";
  if (file.path.endsWith(".css")) return "css";
  if (file.path.endsWith(".json")) return "json";
  return "txt";
}

export function serializeCodeProject(files: CodeFile[]): string {
  return files
    .map((file) => {
      const language = inferFenceLanguage(file);
      return `\`\`\`${language} file="${file.path}"\n${file.content}\n\`\`\``;
    })
    .join("\n\n");
}
