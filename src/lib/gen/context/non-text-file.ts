import type { CodeFile } from "../parser";

/*
 * Binary detection without dependencies, so client code (Alina's quick-edit
 * filter) can use it without the TypeScript compiler that the rest of
 * `file-context-builder` pulls in. `file-context-builder` re-exports both.
 */

const BINARY_PATH_RE =
  /(?:^|\/)(?:favicon\.ico|.+\.(?:ico|png|jpe?g|gif|webp|bmp|woff2?|ttf|eot|mp4|webm|pdf|zip|gz))$/i;

/**
 * Files that must never consume a Current File Contents slot (binary /
 * base64 blobs / favicon). They may still appear in the file table summary.
 */
export function isNonTextContentFile(file: Pick<CodeFile, "path" | "content" | "language">): boolean {
  if (file.language === "binary") return true;
  const content = file.content ?? "";
  if (content.startsWith("base64:")) return true;
  if (BINARY_PATH_RE.test(file.path.replace(/\\/g, "/"))) return true;
  return false;
}

const NON_TEXT_VIEW_START = "[binary file ";

/**
 * A non-text file as a model sees it (FOTO F1): its path, type and size on one
 * line, never its bytes, in any turn and any kind of build. Whoever shows a
 * model this line keeps the original file and drops an echo of the line.
 */
export function nonTextFileView(file: Pick<CodeFile, "path" | "content">): string {
  const content = file.content ?? "";
  if (content.startsWith(NON_TEXT_VIEW_START)) return content;
  const base64 = content.startsWith("base64:") ? content.slice(7).replace(/=+$/, "") : null;
  const bytes = base64 === null ? content.length : Math.floor((base64.length * 3) / 4);
  const type = /\.([a-z0-9]+)$/i.exec(file.path)?.[1]?.toLowerCase() ?? "unknown";
  return `${NON_TEXT_VIEW_START}${file.path}: ${type}, ${bytes} bytes; left out here and kept as it is]`;
}
