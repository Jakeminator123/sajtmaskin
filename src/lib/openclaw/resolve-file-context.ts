import {
  getVersionFiles,
  getLatestVersionFiles,
} from "@/lib/gen/version-manager";
import { isNonTextContentFile, nonTextFileView } from "@/lib/gen/context/file-context-builder";

type FileEntry = { name: string; content: string; language?: string };

export interface FileContext {
  files: FileEntry[];
  manifest: string;
  /** Hur många av `files` manifestet nämner (med storlek eller som sökväg). */
  manifestListed: number;
  fullText: string | null;
}

const MAX_FULL_TEXT_CHARS = 60_000;
const MAX_MANIFEST_FILES = 50;
/** Övriga sökvägar listas utan storlek inom den här teckenbudgeten. */
const MANIFEST_OTHER_PATHS_MAX_CHARS = 4_000;

const PAGE_FILE = /^(?:src\/)?app\/(?:.+\/)?page\.(?:tsx|jsx|ts|js|mdx)$/;
const ROOT_PAGE_FILE = /^(?:src\/)?app\/page\.(?:tsx|jsx|ts|js|mdx)$/;
const LAYOUT_FILE = /^(?:src\/)?app\/(?:.+\/)?layout\.(?:tsx|jsx|ts|js)$/;
const UI_PRIMITIVE_FILE = /^(?:src\/)?components\/ui\//;
const SITE_SOURCE_FILE = /^(?:src\/)?(?:app|components)\//;
/** Bas- och verktygsfiler som sällan är det kunden vill ändra. */
const BASE_FILE =
  /(?:^|\/)(?:tsconfig[^/]*\.json|package(?:-lock)?\.json|next-env\.d\.ts|(?:next|postcss|tailwind|eslint)\.config\.[cm]?[jt]s|\.eslintrc[^/]*|components\.json|\.gitignore|\.env[^/]*)$/;
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*)["']([^"']+)["']/g;
const SOURCE_EXTENSIONS = ["", ".tsx", ".ts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"];

function joinPosix(dir: string, relative: string): string | null {
  const parts = dir ? dir.split("/") : [];
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  return parts.join("/");
}

/** Filer som sidorna och layouterna importerar (`@/…` eller relativt), ett steg. */
function importedByPages(files: readonly FileEntry[]): Set<string> {
  const names = new Set(files.map((file) => file.name));
  const imported = new Set<string>();
  for (const file of files) {
    if (!PAGE_FILE.test(file.name) && !LAYOUT_FILE.test(file.name)) continue;
    const dir = file.name.split("/").slice(0, -1).join("/");
    for (const match of file.content.matchAll(IMPORT_SPECIFIER)) {
      const specifier = match[1];
      const bases = specifier.startsWith("@/")
        ? [specifier.slice(2), `src/${specifier.slice(2)}`]
        : specifier.startsWith(".")
          ? [joinPosix(dir, specifier)]
          : [];
      for (const base of bases) {
        if (!base) continue;
        const hit = SOURCE_EXTENSIONS.map((extension) => base + extension).find((name) => names.has(name));
        if (hit) imported.add(hit);
      }
    }
  }
  return imported;
}

/**
 * H11: manifestets ordning. Sidor (startsidan först), layouter och
 * komponenter som sidorna importerar kommer först; UI-primitiver och
 * basfiler som tsconfig och eslint sist. Inom en nivå gäller lagrad ordning.
 */
export function orderManifestFiles<T extends FileEntry>(files: readonly T[]): T[] {
  const imported = importedByPages(files);
  const rank = (name: string): number => {
    if (ROOT_PAGE_FILE.test(name)) return 0;
    if (PAGE_FILE.test(name)) return 1;
    if (LAYOUT_FILE.test(name)) return 2;
    if (imported.has(name)) return 3;
    if (BASE_FILE.test(name)) return 7;
    if (UI_PRIMITIVE_FILE.test(name)) return 6;
    if (SITE_SOURCE_FILE.test(name)) return 4;
    return 5;
  };
  // Array#sort är stabil: samma nivå behåller lagrad ordning.
  return files
    .map((file) => ({ file, rank: rank(file.name) }))
    .sort((a, b) => a.rank - b.rank)
    .map((entry) => entry.file);
}

/**
 * H11: prioriterat manifest. De `maxDetailed` viktigaste filerna med typ och
 * storlek. Med `includeOtherPaths` följer övriga sökvägar kompakt utan
 * storlek, så manifestet blir fullständigt; bara om även den listan spränger
 * sin budget utelämnas resten, och raden säger hur många.
 */
export function formatFileManifest(
  files: readonly FileEntry[],
  maxDetailed: number,
  includeOtherPaths = false,
): { manifest: string; listed: number } {
  const ordered = orderManifestFiles(files);
  const detailed = ordered.slice(0, maxDetailed);
  const lines = detailed.map((f) => `  ${f.name} (${f.language ?? inferLang(f.name)}, ${f.content.length}b)`);
  if (!includeOtherPaths) return { manifest: lines.join("\n"), listed: detailed.length };
  const others: string[] = [];
  let othersChars = 0;
  for (const file of ordered.slice(detailed.length)) {
    if (othersChars + file.name.length + 2 > MANIFEST_OTHER_PATHS_MAX_CHARS) break;
    others.push(file.name);
    othersChars += file.name.length + 2;
  }
  if (others.length > 0) lines.push(`  Övriga sökvägar (utan storlek): ${others.join(", ")}`);
  const listed = detailed.length + others.length;
  if (listed < ordered.length) {
    lines.push(`  … och ${ordered.length - listed} filer till som inte listas här.`);
  }
  return { manifest: lines.join("\n"), listed };
}

export interface ResolveFileContextOptions {
  includeFullText?: boolean;
  maxFullTextChars?: number;
  maxManifestFiles?: number;
  /** H11: lista övriga sökvägar utan storlek efter de `maxManifestFiles` första. */
  includeOtherPaths?: boolean;
}

/**
 * Fetches generated files for a chat/version and formats them for agent context.
 * Returns a manifest (always) and full text (when project is small enough).
 */
export async function resolveFileContext(
  chatId: string,
  versionId?: string | null,
  options?: ResolveFileContextOptions,
): Promise<FileContext | null> {
  try {
    const files = await fetchFiles(chatId, versionId ?? null);
    if (!files || files.length === 0) return null;

    const maxManifestFiles = options?.maxManifestFiles ?? MAX_MANIFEST_FILES;
    const { manifest, listed: manifestListed } = formatFileManifest(
      files,
      maxManifestFiles,
      options?.includeOtherPaths === true,
    );

    // FOTO N1: a binary file is one line (path, type, size), never its bytes.
    // FOTO A2: the cap counts that line too, so photos do not cost the code.
    const shown = files.map((f) => {
      const file = { path: f.name, content: f.content, language: f.language ?? "" };
      return { name: f.name, content: isNonTextContentFile(file) ? nonTextFileView(file) : f.content };
    });
    const totalChars = shown.reduce((sum, f) => sum + f.content.length, 0);
    const maxFullTextChars = options?.maxFullTextChars ?? MAX_FULL_TEXT_CHARS;
    const includeFullText = options?.includeFullText !== false;

    let fullText: string | null = null;
    if (includeFullText && totalChars <= maxFullTextChars) {
      fullText = shown.map((f) => `--- ${f.name} ---\n${f.content}`).join("\n\n");
    }

    return { files, manifest, manifestListed, fullText };
  } catch (err) {
    console.error("[resolveFileContext] Failed:", err);
    return null;
  }
}

async function fetchFiles(
  chatId: string,
  versionId: string | null,
): Promise<FileEntry[]> {
  const raw = versionId
    ? await getVersionFiles(versionId)
    : await getLatestVersionFiles(chatId);
  if (!raw) return [];
  return raw.map((f) => ({
    name: f.path,
    content: f.content,
    language: f.language,
  }));
}

function inferLang(name: string): string {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const map: Record<string, string> = {
    tsx: "tsx", ts: "ts", jsx: "jsx", js: "js",
    css: "css", json: "json", md: "md", html: "html",
  };
  return map[ext] ?? "text";
}
