import type { CodeFile } from "../parser";
import {
  buildFileStructuralInventory,
  renderStructuralInventoryForPrompt,
} from "./structural-elements";

export interface FileContextOptions {
  files: CodeFile[];
  maxChars?: number;
  includeContents?: boolean;
  maxFilesWithContent?: number;
  /**
   * Files that MUST be included with full content when `includeContents` is true,
   * regardless of `maxFilesWithContent` cap or default priority ranking. Paths
   * that don't exist in `files` are ignored silently. Used by follow-up flows
   * to guarantee design-critical files (e.g. `app/globals.css`, `app/layout.tsx`)
   * survive light-context filtering when the prompt has design intent.
   */
  pinnedFiles?: string[];
  /**
   * When true, appends a structural inventory of notable UI elements
   * (video, canvas, 3D, forms, media components, section landmarks)
   * so the LLM knows what exists even in files it cannot see in full.
   */
  includeStructuralInventory?: boolean;
}

export interface FileContext {
  summary: string;
  fileList: string[];
  totalFiles: number;
  totalLines: number;
}

const EXPORT_RE =
  /export\s+(?:default\s+)?(?:function|const|class|let|var|enum|interface|type)\s+(\w+)/g;
const IMPORT_FROM_RE = /from\s+["']([^"']+)["']/g;

function extractExports(content: string): string[] {
  const names: string[] = [];
  for (const m of content.matchAll(EXPORT_RE)) {
    names.push(m[1]);
  }
  return [...new Set(names)];
}

function extractImports(content: string): string[] {
  const packages: string[] = [];
  for (const m of content.matchAll(IMPORT_FROM_RE)) {
    const from = m[1];
    if (from.startsWith(".") || from.startsWith("@/")) continue;
    const pkg = from.startsWith("@")
      ? from.split("/").slice(0, 2).join("/")
      : from.split("/")[0];
    packages.push(pkg);
  }
  return [...new Set(packages)];
}

function countLines(content: string): number {
  return content.split("\n").length;
}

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

/**
 * Imported repos (v0-templates / ZIP imports) often keep the app under `src/`.
 * Rank and resolve those files as if the prefix weren't there, so the home
 * page / layout / globals of a `src/app/` repo still lead the context.
 */
function withoutSrcPrefix(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized.startsWith("src/") ? normalized.slice("src/".length) : normalized;
}

const LOCAL_IMPORT_RE = /from\s+["'](@\/[^"']+|\.{1,2}\/[^"']+)["']/g;
const IMPORT_RESOLUTION_SUFFIXES = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts"];

/** Project files a file imports directly, in import order. */
function resolveLocalImports(file: CodeFile, knownPaths: ReadonlySet<string>): string[] {
  const fromPath = withoutSrcPrefix(file.path);
  const fromDir = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/")) : "";
  const resolved: string[] = [];
  for (const match of (file.content ?? "").matchAll(LOCAL_IMPORT_RE)) {
    const specifier = match[1];
    let base: string;
    if (specifier.startsWith("@/")) {
      base = specifier.slice(2);
    } else {
      const segments = fromDir ? fromDir.split("/") : [];
      for (const part of specifier.split("/")) {
        if (part === "." || part === "") continue;
        if (part === "..") segments.pop();
        else segments.push(part);
      }
      base = segments.join("/");
    }
    const hit = IMPORT_RESOLUTION_SUFFIXES.map((suffix) => `${base}${suffix}`).find((candidate) =>
      knownPaths.has(candidate),
    );
    if (hit && !resolved.includes(hit)) resolved.push(hit);
  }
  return resolved;
}

/**
 * Order in which files compete for a full-content slot.
 *
 * The model can only edit well what it can read. A follow-up that says "move
 * the button in the header" used to reach the model without the header: slots
 * went to `app/robots.ts`, `app/sitemap.ts` and an API route, because every
 * file under `app/` outranked every component. The model then rewrote the
 * header blind and the site lost its logo (prod chat 92c84c88, 2026-11-28).
 *
 * The order follows what a visitor sees, by structure and not by file name:
 *
 * 0–2  home page, root layout, global stylesheet
 * 3    what the root layout imports — header, footer and providers, on every page
 * 4    what the home page imports
 * 5    other rendered files under `app/` / `pages/`
 * 6    components
 * 7    everything else (lib, hooks, config)
 * 8    `app/` files that render nothing: route handlers, robots, sitemap
 */
export function orderContentCandidates(files: CodeFile[]): CodeFile[] {
  const byPath = new Map(files.map((file) => [withoutSrcPrefix(file.path), file]));
  const knownPaths = new Set(byPath.keys());
  const importRank = new Map<string, { rank: number; index: number }>();
  const rankImportsOf = (path: string, rank: number) => {
    const file = byPath.get(path);
    if (!file) return;
    resolveLocalImports(file, knownPaths).forEach((imported, index) => {
      if (!importRank.has(imported)) importRank.set(imported, { rank, index });
    });
  };
  rankImportsOf("app/layout.tsx", 3);
  rankImportsOf("app/page.tsx", 4);
  rankImportsOf("pages/index.tsx", 4);

  const rankOf = (path: string): { rank: number; index: number } => {
    if (path === "app/page.tsx" || path === "pages/index.tsx") return { rank: 0, index: 0 };
    if (path === "app/layout.tsx") return { rank: 1, index: 0 };
    if (path === "app/globals.css") return { rank: 2, index: 0 };
    const imported = importRank.get(path);
    if (imported) return imported;
    if (path.startsWith("app/") || path.startsWith("pages/")) {
      return { rank: /\.(?:ts|js|mjs|cjs)$/.test(path) ? 8 : 5, index: 0 };
    }
    if (path.startsWith("components/")) return { rank: 6, index: 0 };
    return { rank: 7, index: 0 };
  };

  return [...files].sort((a, b) => {
    const left = rankOf(withoutSrcPrefix(a.path));
    const right = rankOf(withoutSrcPrefix(b.path));
    return left.rank - right.rank || left.index - right.index || a.path.localeCompare(b.path);
  });
}

/**
 * Pinned files first, then candidates in order until `maxFiles` are shown.
 * A file that does not fit the remaining budget is skipped, not a stop sign:
 * one large page must not hide every smaller file behind it.
 */
function buildContentSections(
  pinned: CodeFile[],
  candidates: CodeFile[],
  maxFiles: number,
  maxChars: number,
): string {
  const sections: string[] = ["## Current File Contents", ""];
  let currentLength = sections.join("\n").length;
  let shown = 0;

  const tryAdd = (file: CodeFile) => {
    if (isNonTextContentFile(file)) return;
    const block = [`### ${file.path}`, "", "```", file.content, "```", ""];
    const blockLength = block.join("\n").length + 1;
    if (currentLength + blockLength > maxChars) return;
    sections.push(...block);
    currentLength += blockLength;
    shown += 1;
  };

  for (const file of pinned) tryAdd(file);
  for (const file of candidates) {
    if (shown >= maxFiles) break;
    tryAdd(file);
  }

  return shown > 0 ? sections.join("\n").trim() : "";
}

export function buildFileContext(options: FileContextOptions): FileContext {
  const {
    files,
    maxChars = 60_000,
    includeContents = false,
    maxFilesWithContent = 6,
    pinnedFiles = [],
    includeStructuralInventory = false,
  } = options;

  const fileList = files.map((f) => f.path);
  let totalLines = 0;

  const rows: Array<{
    path: string;
    lines: number;
    exports: string[];
    imports: string[];
  }> = [];

  for (const file of files) {
    const lines = countLines(file.content);
    totalLines += lines;
    rows.push({
      path: file.path,
      lines,
      exports: extractExports(file.content),
      imports: extractImports(file.content),
    });
  }

  const preamble = [
    "## Current Project Files",
    "",
    "Only return files you need to CREATE or MODIFY. Files not included in your response will be kept as-is.",
    "",
  ];

  const fullHeader = [
    ...preamble,
    "| File | Lines | Exports | Key Imports |",
    "|------|-------|---------|-------------|",
  ];
  const fullRows = rows.map((r) => {
    const exports = r.exports.join(", ") || "-";
    const imports = r.imports.join(", ") || "-";
    return `| ${r.path} | ${r.lines} | ${exports} | ${imports} |`;
  });

  let summary = [...fullHeader, ...fullRows].join("\n");

  if (summary.length > maxChars) {
    const compactHeader = [
      ...preamble,
      "| File | Lines | Exports |",
      "|------|-------|---------|",
    ];
    const compactRows = rows.map((r) => {
      const exports = r.exports.join(", ") || "-";
      return `| ${r.path} | ${r.lines} | ${exports} |`;
    });
    summary = [...compactHeader, ...compactRows].join("\n");
  }

  if (summary.length > maxChars) {
    summary = [
      ...preamble,
      ...rows.map((r) => `- ${r.path} (${r.lines} lines)`),
    ].join("\n");
  }

  if (includeContents && summary.length < maxChars) {
    const filesByPath = new Map(files.map((f) => [f.path, f]));
    const pinnedSelection: CodeFile[] = [];
    const seenPaths = new Set<string>();
    for (const path of pinnedFiles) {
      if (seenPaths.has(path)) continue;
      const match = filesByPath.get(path);
      if (!match || isNonTextContentFile(match)) continue;
      pinnedSelection.push(match);
      seenPaths.add(path);
    }
    const remaining = orderContentCandidates(files.filter((file) => !isNonTextContentFile(file)))
      .filter((file) => !seenPaths.has(file.path));
    const contentBudget = maxChars - summary.length - 2;
    if (contentBudget > 300) {
      // Up to maxFilesWithContent text slots; pinned files are shown first and
      // are not held back by the slot count.
      const contentSections = buildContentSections(
        pinnedSelection,
        remaining,
        Math.max(0, maxFilesWithContent),
        contentBudget,
      );
      if (contentSections) {
        summary = `${summary}\n\n${contentSections}`;
      }
    }
  }

  if (includeStructuralInventory && summary.length < maxChars) {
    const inventories = buildFileStructuralInventory(files);
    if (inventories.length > 0) {
      const inventoryText = renderStructuralInventoryForPrompt(inventories);
      if (inventoryText && summary.length + inventoryText.length + 4 < maxChars) {
        summary = `${summary}\n\n${inventoryText}`;
      }
    }
  }

  return { summary, fileList, totalFiles: files.length, totalLines };
}
