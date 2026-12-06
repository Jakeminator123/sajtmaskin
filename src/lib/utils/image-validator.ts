import ts from "typescript";
import { createTsxSourceFile, isGuardablePath } from "@/lib/gen/autofix/rules/import-binding-ast";
import { hasImageFormatHint } from "@/lib/images/image-assets";
import { parseCodeProject, replaceCodeProjectFileContent, type CodeFile } from "@/lib/gen/parser";
import { applyStockPhotoFallback, priorityPhotoUrls } from "@/lib/gen/post-process/stock-photo-sources";
import { collectDanglingStaticAssetRefs } from "@/lib/gen/validation/project-sanity";
import {
  buildUnsplashSearchCandidates,
  inferUnsplashOrientationFromUrl,
} from "@/lib/images/unsplash-query-fallback";
import { safeFetch } from "@/lib/ssrf-guard";
import { debugLog } from "@/lib/utils/debug";
import { collectJsxImageSources } from "./image-jsx-sources";
import { urlForLog } from "@/lib/utils/url-for-log";

/**
 * Image URL Validator
 * ═══════════════════════════════════════════════════════════════
 *
 * Validates image URLs in generated files and finds replacements
 * for broken/hallucinated URLs (e.g., non-existent Unsplash photos).
 *
 * Used by:
 * - POST /api/engine/chats/[chatId]/validate-images (auto-fix)
 * - runPostGenerationChecks (reporting)
 */

// ═══════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════

export interface TextFile {
  name: string;
  content: string;
}

export interface ImageRef {
  url: string;
  alt: string;
  file: string;
}

export interface BrokenImage {
  url: string;
  alt: string;
  file: string;
  status: number | "error";
  replacementUrl: string | null;
}

export interface ImageValidationResult {
  total: number;
  broken: BrokenImage[];
  replacedCount: number;
  files: TextFile[];
  warnings: string[];
}

export const KNOWN_IMAGE_REPLACEMENTS_SNAPSHOT_KEY = "knownBrokenImageReplacements";

/**
 * Growth cap for the per-chat dead-URL → replacement map (Bugbot MEDIUM,
 * PR #376). The map lives in `engine_chats.orchestration_snapshot` and is
 * appended to on every validation pass, so without a ceiling a long-lived
 * chat could grow it unboundedly. 50 entries is far above what a single
 * site realistically accumulates. On overflow the FIRST entries in object
 * order are dropped (simple FIFO). Note: Postgres jsonb normalizes key
 * order, so after a round-trip the eviction order is approximate — the
 * guarantee that matters is the hard bound, enforced at this coerce
 * boundary which every read AND write input passes through.
 */
export const KNOWN_IMAGE_REPLACEMENTS_MAX_ENTRIES = 50;

/**
 * SQL-side hard ceiling for the persisted map (Codex P2, PR #376 round 2).
 * The append path unions the incoming (already capped) batch into the jsonb
 * column, so without a DB-side bound the COLUMN could still creep past the
 * read cap (51, 52, …) even though reads coerce back to 50. Heuristic: when
 * the merged map would exceed 2× the read cap, the key is RESET to just the
 * incoming batch in the same UPDATE. JSONB does not preserve insertion
 * order, so exact FIFO in the DB is not the goal — a bounded column is.
 */
export const KNOWN_IMAGE_REPLACEMENTS_DB_HARD_CEILING =
  KNOWN_IMAGE_REPLACEMENTS_MAX_ENTRIES * 2;

export type KnownImageReplacementMap = Record<string, string>;

function isPersistableImageReplacementUrl(url: string): boolean {
  if (!url || url.length > 2_000) return false;
  if (url.startsWith("/api/placeholder")) return true;
  return isExternalImageUrl(url);
}

export function coerceKnownImageReplacementMap(input: unknown): KnownImageReplacementMap {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const out: KnownImageReplacementMap = {};
  for (const [deadUrl, replacementUrl] of Object.entries(input)) {
    if (!isExternalImageUrl(deadUrl) || typeof replacementUrl !== "string") continue;
    if (!isPersistableImageReplacementUrl(replacementUrl)) continue;
    out[deadUrl] = replacementUrl;
  }
  const keys = Object.keys(out);
  if (keys.length <= KNOWN_IMAGE_REPLACEMENTS_MAX_ENTRIES) return out;
  // FIFO eviction: drop the oldest (first-inserted) entries beyond the cap.
  const capped: KnownImageReplacementMap = {};
  for (const key of keys.slice(keys.length - KNOWN_IMAGE_REPLACEMENTS_MAX_ENTRIES)) {
    capped[key] = out[key];
  }
  return capped;
}

/**
 * Statuses that prove the URL itself is permanently gone (Codex/VADE P2,
 * PR #376 round 2): 404 Not Found and 410 Gone. Transient failures —
 * network `"error"` (timeout/DNS), 5xx, 429 — may still be REPLACED within
 * the current pass, but must never be cached as a permanent dead→replacement
 * mapping: the heal path applies the map without any network recheck, so a
 * one-off CDN blip would otherwise durably swap a valid image forever.
 */
export function isDefinitivelyDeadImageStatus(status: number | "error"): boolean {
  return status === 404 || status === 410;
}

export function buildKnownImageReplacementMap(
  broken: BrokenImage[],
): KnownImageReplacementMap {
  const out: KnownImageReplacementMap = {};
  for (const entry of broken) {
    if (!isDefinitivelyDeadImageStatus(entry.status)) continue;
    // Placeholder fallback (Codex P2 #4): when Unsplash search missed,
    // autoFix replaced the dead URL with the deterministic placeholder from
    // `buildPlaceholderReplacementUrl(alt)` while leaving `replacementUrl`
    // null. Persist that same mapping so the heal path stays consistent
    // with what was actually written to the files.
    const replacementUrl =
      entry.replacementUrl ?? buildPlaceholderReplacementUrl(entry.alt);
    if (replacementUrl === entry.url) continue;
    if (!isExternalImageUrl(entry.url)) continue;
    if (!isPersistableImageReplacementUrl(replacementUrl)) continue;
    out[entry.url] = replacementUrl;
  }
  return out;
}

const TOPIC_SPECIFIC_IMAGE_KEYWORDS = [
  "jul",
  "christmas",
  "holiday",
  "festive",
  "vinter",
  "winter",
  "gran",
  "granar",
  "tree",
  "trees",
  "julmarknad",
  "market",
  "tyskland",
  "germany",
  "forest",
  "skog",
  "snow",
  "dekor",
  "ornament",
] as const;

function hasTopicSpecificAltText(alt: string): boolean {
  const lower = alt.toLowerCase();
  return TOPIC_SPECIFIC_IMAGE_KEYWORDS.some((keyword) => lower.includes(keyword));
}

function findSemanticImageWarnings(refs: ImageRef[]): string[] {
  const warnings: string[] = [];
  for (const ref of refs) {
    if (!isUnsplashUrl(ref.url)) continue;
    if (!ref.alt || !hasTopicSpecificAltText(ref.alt)) continue;
    warnings.push(
      `[semantic-image] Kontrollera att bilden verkligen matchar motivet i ${ref.file}: "${ref.alt}" använder extern Unsplash-bild som kan vara semantiskt fel trots giltig URL.`,
    );
  }

  const altCounts = new Map<string, number>();
  for (const ref of refs) {
    const norm = ref.alt.toLowerCase().trim();
    if (norm.length < 10) continue;
    altCounts.set(norm, (altCounts.get(norm) ?? 0) + 1);
  }
  for (const [alt, count] of altCounts) {
    if (count > 1) {
      warnings.push(
        `[duplicate_alt] Alt-text "${alt}" repeats ${count} times — gallery items should be unique`,
      );
    }
  }

  return warnings;
}

// ═══════════════════════════════════════════════════════════════
// URL EXTRACTION
// ═══════════════════════════════════════════════════════════════

const IMG_SRC_RE =
  /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["'][^>]*?\balt\s*=\s*["']([^"']*)["']|<img\b[^>]*?\balt\s*=\s*["']([^"']*)["'][^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;

const NEXT_IMAGE_RE =
  /<Image\b[^>]*?\bsrc\s*=\s*["'{]+"?([^"'}]+)["'}]+[^>]*?\balt\s*=\s*["']([^"']*)["']|<Image\b[^>]*?\balt\s*=\s*["']([^"']*)["'][^>]*?\bsrc\s*=\s*["'{]+"?([^"'}]+)["'}]+/gi;

// Intentionally case-sensitive: CSS uses `url(...)`, while generated TS/JS metadata
// often contains `new URL("https://...")`, which should not be treated as an image ref.
const BG_IMAGE_RE = /url\(\s*["']?(https?:\/\/[^"')]+)["']?\s*\)/g;

function textFilesToCodeFiles(files: TextFile[]): CodeFile[] {
  return files.map((file) => ({
    path: file.name,
    content: file.content,
    language: file.name.split(".").pop() || "tsx",
  }));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Alt text from the owning file for this exact quoted literal.
 * Falls back to empty so `buildPlaceholderReplacementUrl` uses "Missing image".
 */
function findAltForLocalAssetInFile(file: TextFile | undefined, literal: string): string {
  if (!file) return "";
  for (const re of [IMG_SRC_RE, NEXT_IMAGE_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(file.content)) !== null) {
      const url = match[1] || match[4] || "";
      const alt = match[2] || match[3] || "";
      if (url === literal) return alt;
    }
  }
  return "";
}

/**
 * SM-063: reuse the sanity detector. Root-relative invented assets never
 * get a HEAD check (`isExternalImageUrl` correctly skips `/…`). Each ref
 * keeps its own file, literal (path + query/hash) and alt.
 */
function danglingLocalImagesAsBroken(files: TextFile[]): BrokenImage[] {
  const fileByName = new Map(files.map((file) => [file.name, file]));
  return collectDanglingStaticAssetRefs(textFilesToCodeFiles(files)).map((ref) => ({
    url: ref.literal,
    alt: findAltForLocalAssetInFile(fileByName.get(ref.file), ref.literal),
    file: ref.file,
    status: 404,
    replacementUrl: null,
  }));
}

function isLocalAssetUrl(url: string): boolean {
  return url.startsWith("/");
}

/**
 * Replace only complete quoted root-relative literals in the owning file.
 * Raw `split(url)` would also hit `/images/a.jpg` inside
 * `https://cdn.example.com/images/a.jpg` or eat CSS after an unquoted `url()`.
 */
function applyQuotedLocalAssetReplacements(
  files: TextFile[],
  broken: BrokenImage[],
): { files: TextFile[]; replacedCount: number; placeholderCount: number } {
  const byFile = new Map<string, BrokenImage[]>();
  for (const entry of broken) {
    const list = byFile.get(entry.file) ?? [];
    list.push(entry);
    byFile.set(entry.file, list);
  }

  let replacedCount = 0;
  let placeholderCount = 0;
  const emittedPlaceholderTelemetry = new Set<string>();
  const updatedFiles = files.map((file) => {
    const entries = byFile.get(file.name);
    if (!entries || entries.length === 0) return file;
    const sorted = [...entries].sort((a, b) => b.url.length - a.url.length);
    let content = file.content;
    for (const entry of sorted) {
      const replacement = entry.replacementUrl ?? buildPlaceholderReplacementUrl(entry.alt);
      const isPlaceholder = !entry.replacementUrl;
      const re = new RegExp(`(["'\`])${escapeRegExp(entry.url)}(["'\`])`, "g");
      content = content.replace(re, (_full, openQuote: string, closeQuote: string) => {
        replacedCount += 1;
        if (isPlaceholder) {
          placeholderCount += 1;
          const telemetryKey = `${file.name}|${entry.url}`;
          if (!emittedPlaceholderTelemetry.has(telemetryKey)) {
            debugLog("images", "image_replaced_with_placeholder", {
              originalUrl: entry.url,
              alt: entry.alt,
            });
            emittedPlaceholderTelemetry.add(telemetryKey);
          }
        }
        return `${openQuote}${replacement}${closeQuote}`;
      });
    }
    return content === file.content ? file : { ...file, content };
  });

  return { files: updatedFiles, replacedCount, placeholderCount };
}

function isExternalImageUrl(url: string): boolean {
  if (!url || url.startsWith("data:") || url.startsWith("/") || url.startsWith(".")) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") return false;
    if (host.includes(".blob.vercel-storage.com")) return false;
    return true;
  } catch {
    return false;
  }
}

/** Static image descriptors used by galleries such as <Image src={item.src} />. */
type GallerySource = ImageRef & { start: number; end: number; isImage: boolean };

function gallerySources(file: TextFile): GallerySource[] {
  if (!/\b(?:src|image|imageUrl)["']?\s*:/.test(file.content)) return [];

  const isJson = file.name.toLowerCase().endsWith(".json");
  if (!isJson && !isGuardablePath(file.name)) return [];
  const source = isJson
    ? ts.parseJsonText(file.name, file.content)
    : createTsxSourceFile(file.name, file.content);
  const refs: GallerySource[] = [];

  function visit(node: ts.Node): void {
    if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) {
        if (!ts.isObjectLiteralExpression(item)) continue;
        const sources: ts.StringLiteralLike[] = [];
        let alt: ts.Expression | undefined;
        let declaredNonImage = false;
        let declaredImage = false;
        for (const property of item.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const name = property.name;
          if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) continue;
          const value = property.initializer;
          if ((name.text === "src" || name.text === "image" || name.text === "imageUrl") &&
              ts.isStringLiteralLike(value) && isExternalImageUrl(value.text)) sources.push(value);
          if (name.text === "alt") alt = value;
          if (["kind", "type", "mediaType", "mimeType"].includes(name.text) && ts.isStringLiteralLike(value)) {
            declaredNonImage ||= /^(?:video|audio)(?:\/|$)/i.test(value.text);
            declaredImage ||= /^image(?:\/|$)/i.test(value.text);
          }
        }
        const label = alt && ts.isArrayLiteralExpression(alt) ? alt.elements.find(ts.isStringLiteralLike) : alt;
        for (const src of sources) {
          const isImage = !declaredNonImage && (declaredImage || isUnsplashUrl(src.text) ||
            isDeadUnsplashSourceUrl(src.text) || hasImageFormatHint(new URL(src.text)));
          refs.push({
            url: src.text,
            alt: label && ts.isStringLiteralLike(label) ? label.text : "",
            file: file.name,
            start: src.getStart(source),
            end: src.end,
            isImage,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return refs;
}

/**
 * Extract all external image URLs with their alt text context from files.
 */
export function extractImageRefs(files: TextFile[]): ImageRef[] {
  const refs: ImageRef[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const { name, content } = file;

    if (isGuardablePath(name)) {
      for (const { url, alt, legacyScalar } of collectJsxImageSources(file)) {
        if (legacyScalar || !isExternalImageUrl(url) || seen.has(url)) continue;
        seen.add(url);
        refs.push({ url, alt, file: name });
      }
    } else {
      for (const re of [IMG_SRC_RE, NEXT_IMAGE_RE]) {
        re.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = re.exec(content)) !== null) {
          const url = match[1] || match[4] || "";
          const alt = match[2] || match[3] || "";
          if (!isExternalImageUrl(url) || seen.has(url)) continue;
          seen.add(url);
          refs.push({ url, alt, file: name });
        }
      }
    }

    for (const ref of gallerySources(file)) {
      if (ref.isImage && !seen.has(ref.url)) {
        seen.add(ref.url);
        refs.push({ url: ref.url, alt: ref.alt, file: ref.file });
      }
    }

    // CSS url() — no alt text available, derive from context
    BG_IMAGE_RE.lastIndex = 0;
    let bgMatch: RegExpExecArray | null;
    while ((bgMatch = BG_IMAGE_RE.exec(content)) !== null) {
      const url = bgMatch[1];
      if (isExternalImageUrl(url) && !seen.has(url)) {
        seen.add(url);
        refs.push({ url, alt: "", file: name });
      }
    }
  }

  return refs;
}

// ═══════════════════════════════════════════════════════════════
// URL VALIDATION (server-side HEAD check)
// ═══════════════════════════════════════════════════════════════

const HEAD_TIMEOUT_MS = 3_000;
const GET_FALLBACK_TIMEOUT_MS = 5_000;
const HEAD_RETRY_COUNT = 1;
const MAX_CONCURRENT_CHECKS = 6;

async function fetchStatusOnce(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<number | "error"> {
  try {
    const res = await safeFetch(url, {
      ...init,
      timeoutMs,
      // Some image hosts ignore Range. We only need status, never image bytes.
      headersOnly: true,
    });
    return res.status;
  } catch {
    return "error";
  }
}

async function headCheckOnce(url: string): Promise<number | "error"> {
  const headStatus = await fetchStatusOnce(
    url,
    {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": "sajtmaskin/1.0 image-check" },
    },
    HEAD_TIMEOUT_MS,
  );

  if (headStatus === 405 || headStatus === 501) {
    return fetchStatusOnce(
      url,
      {
        method: "GET",
        redirect: "follow",
        headers: {
          "User-Agent": "sajtmaskin/1.0 image-check",
          Range: "bytes=0-1023",
        },
      },
      GET_FALLBACK_TIMEOUT_MS,
    );
  }

  return headStatus;
}

function buildPlaceholderReplacementUrl(alt: string): string {
  const label = alt.trim() || "Missing image";
  return `/api/placeholder?w=1200&h=800&label=${encodeURIComponent(label)}`;
}

async function headCheck(url: string): Promise<number | "error"> {
  let result = await headCheckOnce(url);
  if (result === "error" || (typeof result === "number" && result >= 500)) {
    for (let attempt = 0; attempt < HEAD_RETRY_COUNT; attempt++) {
      await new Promise((r) => setTimeout(r, 800));
      result = await headCheckOnce(url);
      if (typeof result === "number" && result >= 200 && result < 400) break;
    }
  }
  if (result === "error" || (typeof result === "number" && result >= 400)) {
    console.warn(`[image-validator] Broken image: ${urlForLog(url)} (status: ${result})`);
  }
  return result;
}

/**
 * Check which image URLs are broken (non-2xx status).
 * Runs checks in parallel with a concurrency limit.
 * @param skipUrls URLs known to be valid (e.g. freshly materialized from Unsplash)
 */
async function findBrokenImages(
  refs: ImageRef[],
  skipUrls?: Set<string>,
): Promise<BrokenImage[]> {
  const refsToCheck = skipUrls?.size
    ? refs.filter((ref) => !skipUrls.has(ref.url))
    : refs;

  const broken: BrokenImage[] = [];

  // Fast-path: source.unsplash.com is permanently dead (shut down mid-2024).
  // No HEAD round-trip — mark as 410 Gone and let findReplacements rewrite
  // them via the Unsplash search API.
  const headRefs: ImageRef[] = [];
  for (const ref of refsToCheck) {
    if (isDeadUnsplashSourceUrl(ref.url)) {
      broken.push({
        url: ref.url,
        alt: ref.alt,
        file: ref.file,
        status: 410,
        replacementUrl: null,
      });
    } else {
      headRefs.push(ref);
    }
  }

  const batches: ImageRef[][] = [];

  for (let i = 0; i < headRefs.length; i += MAX_CONCURRENT_CHECKS) {
    batches.push(headRefs.slice(i, i + MAX_CONCURRENT_CHECKS));
  }

  for (const batch of batches) {
    const results = await Promise.all(
      batch.map(async (ref) => {
        const status = await headCheck(ref.url);
        return { ref, status };
      }),
    );
    for (const { ref, status } of results) {
      const ok = typeof status === "number" && status >= 200 && status < 400;
      if (!ok) {
        broken.push({
          url: ref.url,
          alt: ref.alt,
          file: ref.file,
          status,
          replacementUrl: null,
        });
      }
    }
  }

  return broken;
}

// ═══════════════════════════════════════════════════════════════
// UNSPLASH REPLACEMENT
// ═══════════════════════════════════════════════════════════════

function isUnsplashUrl(url: string): boolean {
  try {
    return new URL(url).hostname === "images.unsplash.com";
  } catch {
    return false;
  }
}

/**
 * source.unsplash.com was Unsplash's "random photo" CDN — fully shut down
 * mid-2024. URLs return 502/connection-error and never recover. We detect
 * them up-front so they get the Unsplash-replacement codepath even when
 * a HEAD check would have already failed (HEAD is slow and the 410 is
 * a known-dead signal).
 *
 * See SAJ-18 / handoff A3.
 */
function isDeadUnsplashSourceUrl(url: string): boolean {
  try {
    return new URL(url).hostname === "source.unsplash.com";
  } catch {
    return false;
  }
}

function preserveUnsplashParams(originalUrl: string, newPhotoPath: string): string {
  try {
    const orig = new URL(originalUrl);
    const params = new URLSearchParams();
    for (const key of ["w", "h", "fit", "crop", "q"]) {
      const val = orig.searchParams.get(key);
      if (val) params.set(key, val);
    }
    const qs = params.toString();
    return `https://images.unsplash.com/${newPhotoPath}${qs ? `?${qs}` : ""}`;
  } catch {
    return `https://images.unsplash.com/${newPhotoPath}?w=400&h=300&fit=crop`;
  }
}

interface UnsplashSearchResult {
  id: string;
  urls: { raw: string };
  alt_description: string | null;
}

/**
 * Search Unsplash API for replacement images based on alt text.
 * Returns photo path segments (e.g. "photo-xxx") so the caller can
 * HEAD-verify each candidate before writing it into the site.
 */
async function searchUnsplashReplacementCandidates(
  query: string,
  accessKey: string,
  orientation: "landscape" | "portrait" | "squarish" = "landscape",
  limit = 3,
): Promise<string[]> {
  if (!query.trim() || !accessKey) return [];
  try {
    const res = await fetch(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=${limit}&orientation=${orientation}`,
      {
        headers: {
          Authorization: `Client-ID ${accessKey}`,
          "Accept-Version": "v1",
        },
        signal: AbortSignal.timeout(6_000),
      },
    );
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: UnsplashSearchResult[] };
    const paths: string[] = [];
    for (const photo of data.results ?? []) {
      if (!photo?.urls?.raw) continue;
      try {
        paths.push(new URL(photo.urls.raw).pathname.replace(/^\//, ""));
      } catch {
        // skip malformed raw URLs
      }
    }
    return paths;
  } catch {
    return [];
  }
}

async function isLiveReplacementUrl(url: string): Promise<boolean> {
  const status = await headCheck(url);
  return typeof status === "number" && status >= 200 && status < 400;
}

/**
 * Attempt to find Unsplash replacements for broken images.
 * Only replaces broken Unsplash URLs (not other hosts).
 */
async function findReplacements(
  broken: BrokenImage[],
  unsplashAccessKey: string | null,
): Promise<BrokenImage[]> {
  if (!unsplashAccessKey) return broken;

  const updated = [...broken];
  for (const entry of updated) {
    // Replace both live-but-broken images.unsplash.com and the dead
    // source.unsplash.com domain (SAJ-18 / A3).
    if (!isUnsplashUrl(entry.url) && !isDeadUnsplashSourceUrl(entry.url)) continue;
    const orientation = inferUnsplashOrientationFromUrl(entry.url);
    const candidates = buildUnsplashSearchCandidates(entry.alt || "nature landscape");
    let resolved = false;
    for (const query of candidates) {
      const photoPaths = await searchUnsplashReplacementCandidates(
        query,
        unsplashAccessKey,
        orientation,
      );
      for (const photoPath of photoPaths) {
        const candidateUrl = preserveUnsplashParams(entry.url, photoPath);
        if (!(await isLiveReplacementUrl(candidateUrl))) continue;
        entry.replacementUrl = candidateUrl;
        resolved = true;
        break;
      }
      if (resolved) break;
    }
  }
  return updated;
}

// ═══════════════════════════════════════════════════════════════
// APPLY REPLACEMENTS
// ═══════════════════════════════════════════════════════════════

/**
 * Replace broken image URLs in file contents with their replacements.
 * Returns updated files and count of replacements made.
 */
// Replace complete URLs. Data literals use their AST span so escaped URLs can
// be repaired and non-image media in the same gallery keep their exact source.
function rewriteImageUrls(file: TextFile, replacements: Map<string, string>) {
  const counts = new Map<string, number>();
  const missing = new Set([...replacements].flatMap(([url, replacement]) =>
    replacement.startsWith("/api/placeholder") ? [url] : []));
  const graphic = applyStockPhotoFallback(file.content, missing, (url) =>
    counts.set(url, (counts.get(url) ?? 0) + 1));
  if (graphic !== file.content) file = { ...file, content: graphic };
  function replacementFor(url: string): string | undefined {
    const replacement = replacements.get(url);
    if (!replacement || replacement === url) return undefined;
    counts.set(url, (counts.get(url) ?? 0) + 1);
    return replacement;
  }
  const isScript = isGuardablePath(file.name);
  function rewritePlain(fragment: string): string {
    const markup = isScript ? fragment : fragment.replace(/<(?:img|Image)\b[^>]*>/gi, (tag) =>
      tag.replace(/(\s+src\s*=\s*\{?\s*)(["'])([^"']+)\2/g, (attr, prefix, quote, url) => {
        const replacement = replacementFor(url);
        return replacement ? prefix + quote + replacement + quote : attr;
      }),
    );
    return markup.replace(BG_IMAGE_RE, (css, url: string) => {
      const replacement = replacementFor(url);
      return replacement ? css.replace(url, () => replacement) : css;
    });
  }

  const spans = [
    ...gallerySources(file),
    ...(isScript ? collectJsxImageSources(file).map((ref) => ({ ...ref, isImage: true })) : []),
  ].sort((left, right) => left.start - right.start);
  const parts: string[] = [];
  let cursor = 0;
  for (const ref of spans) {
    parts.push(rewritePlain(file.content.slice(cursor, ref.start)));
    const replacement = ref.isImage ? replacementFor(ref.url) : undefined;
    const quote = "attributeQuote" in ref ? ref.attributeQuote : undefined;
    if (!replacement) parts.push(file.content.slice(ref.start, ref.end));
    else if (!quote) parts.push(JSON.stringify(replacement));
    else if (replacement.includes(quote) || /[\r\n]/.test(replacement)) parts.push(`{${JSON.stringify(replacement)}}`);
    else parts.push(quote + replacement + quote);
    cursor = ref.end;
  }
  parts.push(rewritePlain(file.content.slice(cursor)));
  return { content: parts.join(""), counts };
}

function applyReplacements(
  files: TextFile[],
  broken: BrokenImage[],
): { files: TextFile[]; replacedCount: number; placeholderCount: number } {
  const replacements = broken
    .map((entry) => {
      const isPlaceholder = !entry.replacementUrl;
      return {
        ...entry,
        replacementUrl: entry.replacementUrl ?? buildPlaceholderReplacementUrl(entry.alt),
        isPlaceholder,
      };
    })
    .filter((entry): entry is BrokenImage & { replacementUrl: string; isPlaceholder: boolean } =>
      Boolean(entry.replacementUrl),
    );
  if (replacements.length === 0) return { files, replacedCount: 0, placeholderCount: 0 };

  const replacementByUrl = new Map(replacements.map((entry) => [entry.url, entry.replacementUrl]));
  let replacedCount = 0;
  let placeholderCount = 0;
  const emittedPlaceholderTelemetry = new Set<string>();
  const updatedFiles = files.map((file) => {
    const result = rewriteImageUrls(file, replacementByUrl);
    for (const entry of replacements) {
      const occurrences = result.counts.get(entry.url) ?? 0;
      replacedCount += occurrences;
      if (!entry.isPlaceholder || !occurrences) continue;
      placeholderCount += occurrences;
      if (!emittedPlaceholderTelemetry.has(entry.url)) {
        debugLog("images", "image_replaced_with_placeholder", { originalUrl: entry.url, alt: entry.alt });
        emittedPlaceholderTelemetry.add(entry.url);
      }
    }
    return result.content === file.content ? file : { ...file, content: result.content };
  });

  return { files: updatedFiles, replacedCount, placeholderCount };
}

function knownReplacementsMap(replacements: KnownImageReplacementMap): Map<string, string> {
  return new Map(Object.entries(coerceKnownImageReplacementMap(replacements)));
}

function countRewrites(counts: Map<string, number>): number {
  let total = 0;
  for (const occurrences of counts.values()) total += occurrences;
  return total;
}

export function applyKnownImageReplacementsToContent(
  content: string,
  replacements: KnownImageReplacementMap,
): { content: string; replacedCount: number } {
  const byUrl = knownReplacementsMap(replacements);
  if (!byUrl.size || !content) return { content, replacedCount: 0 };
  const files = parseCodeProject(content).files;
  if (!files.length) {
    let name = "source.tsx";
    if (/^\s*[\[{]/.test(content)) {
      try {
        JSON.parse(content);
        name = "gallery.json";
      } catch {
        // Raw TSX can also start with a block or an array.
      }
    }
    const result = rewriteImageUrls({ name, content }, byUrl);
    return { content: result.content, replacedCount: countRewrites(result.counts) };
  }
  let updated = content;
  let replacedCount = 0;
  for (const file of files) {
    const result = rewriteImageUrls({ name: file.path, content: file.content }, byUrl);
    if (result.content === file.content) continue;
    updated = replaceCodeProjectFileContent(updated, file, result.content);
    replacedCount += countRewrites(result.counts);
  }
  return { content: updated, replacedCount };
}

export function applyKnownImageReplacementsToFiles<T extends { content: string; name?: string; path?: string }>(
  files: T[],
  replacements: KnownImageReplacementMap,
): { files: T[]; replacedCount: number } {
  const byUrl = knownReplacementsMap(replacements);
  if (!byUrl.size || !files.length) return { files, replacedCount: 0 };
  let replacedCount = 0;
  const updatedFiles = files.map((file) => {
    const result = rewriteImageUrls({ name: file.name ?? file.path ?? "source.tsx", content: file.content }, byUrl);
    replacedCount += countRewrites(result.counts);
    return result.content === file.content ? file : { ...file, content: result.content };
  });
  return { files: updatedFiles, replacedCount };
}

// ═══════════════════════════════════════════════════════════════
// FULL VALIDATION PIPELINE
// ═══════════════════════════════════════════════════════════════

/**
 * `next/image` rewrites the rendered src to `/_next/image?url=<encoded>&w=…&q=…`.
 * The product postcheck reports that browser-resolved value while the source
 * files still hold the raw remote URL, so an exact-match scope would never hit
 * on the scaffolds that use `next/image` (ecommerce, portfolio). Unwrap the
 * `url` parameter so both spellings resolve to the same key.
 */
const NEXT_IMAGE_PATH = "/_next/image";

function isNextImagePathBoundary(value: string, markerIndex: number): boolean {
  const after = value.charAt(markerIndex + NEXT_IMAGE_PATH.length);
  return after === "" || after === "?" || after === "#" || after === "/";
}

export function unwrapNextImageUrl(value: string): string | null {
  try {
    if (typeof value !== "string") return null;
    const markerIndex = value.indexOf(NEXT_IMAGE_PATH);
    if (markerIndex === -1 || !isNextImagePathBoundary(value, markerIndex)) {
      return null;
    }
    const queryIndex = value.indexOf("?", markerIndex);
    if (queryIndex === -1) return null;
    const inner = new URLSearchParams(value.slice(queryIndex + 1)).get("url");
    return inner?.trim() || null;
  } catch {
    return null;
  }
}

function buildScopedUrlSet(urls: Iterable<string>): Set<string> {
  const scoped = new Set<string>();
  for (const raw of urls) {
    const value = typeof raw === "string" ? raw.trim() : "";
    if (!value) continue;
    scoped.add(value);
    const unwrapped = unwrapNextImageUrl(value);
    if (unwrapped) scoped.add(unwrapped);
  }
  return scoped;
}

/**
 * Full image validation: extract → check → replace → apply.
 */
export async function validateImages(params: {
  files: TextFile[];
  autoFix: boolean;
  unsplashAccessKey: string | null;
  /** URLs known to be valid (freshly resolved by materializer). Skipped in HEAD checks. */
  skipUrls?: Set<string>;
  /**
   * When set, only these URLs are checked and (optionally) replaced. Values may
   * be browser-resolved (`/_next/image?url=…`); both forms are matched.
   */
  onlyUrls?: Iterable<string>;
}): Promise<ImageValidationResult> {
  const { files, autoFix, unsplashAccessKey, skipUrls, onlyUrls } = params;
  const warnings: string[] = [];
  const scopedUrls = onlyUrls ? buildScopedUrlSet(onlyUrls) : null;

  const refs = scopedUrls
    ? extractImageRefs(files).filter((ref) => scopedUrls.has(ref.url))
    : extractImageRefs(files);
  const danglingBroken = scopedUrls
    ? danglingLocalImagesAsBroken(files).filter((entry) => scopedUrls.has(entry.url))
    : danglingLocalImagesAsBroken(files);
  if (refs.length === 0 && danglingBroken.length === 0) {
    return { total: 0, broken: [], replacedCount: 0, files, warnings };
  }

  warnings.push(...findSemanticImageWarnings(refs));

  let broken: BrokenImage[] = [];
  if (refs.length > 0) {
    broken = await findBrokenImages(refs, skipUrls);
    if (broken.length > 0) {
      // A chosen priority subject gets the graphic treatment when it fails.
      // Ordinary images can still use the existing loose replacement search.
      const priorityUrls = new Set(files.flatMap(priorityPhotoUrls));
      await findReplacements(broken.filter(({ url }) => !priorityUrls.has(url)), unsplashAccessKey);
    }
  }
  broken = [...broken, ...danglingBroken];
  if (broken.length === 0) {
    return {
      total: refs.length + danglingBroken.length,
      broken: [],
      replacedCount: 0,
      files,
      warnings,
    };
  }

  const unreplaceable = broken.filter((b) => !b.replacementUrl);
  for (const entry of unreplaceable) {
    warnings.push(
      `Trasig bild i ${entry.file}: ${entry.alt || entry.url} (${entry.status})`,
    );
  }

  const total = refs.length + danglingBroken.length;

  if (!autoFix) {
    return { total, broken, replacedCount: 0, files, warnings };
  }

  const remoteBroken = broken.filter((entry) => !isLocalAssetUrl(entry.url));
  const localBroken = broken.filter((entry) => isLocalAssetUrl(entry.url));
  const remoteApplied = applyReplacements(files, remoteBroken);
  const localApplied = applyQuotedLocalAssetReplacements(remoteApplied.files, localBroken);
  const updatedFiles = localApplied.files;
  const replacedCount = remoteApplied.replacedCount + localApplied.replacedCount;
  const placeholderCount = remoteApplied.placeholderCount + localApplied.placeholderCount;

  // Placeholders are counted separately because they are NOT a fix. Replacement
  // search only covers Unsplash hosts, so anything else (prod 2026-08-08: a
  // dead static-map URL the model wrote for "lägg in en karta") falls back to
  // the grey `/api/placeholder` SVG. The old wording called that "tillgängliga
  // ersättningar", which read as a solved problem in the logs while the page
  // still had no map on it.
  const realReplacementCount = replacedCount - placeholderCount;
  if (realReplacementCount > 0) {
    warnings.push(
      `Ersatte ${realReplacementCount} trasig(a) bild-URL:er med tillgängliga ersättningar.`,
    );
  }
  if (placeholderCount > 0) {
    warnings.push(
      `Ersatte ${placeholderCount} trasig(a) bild-URL:er med platshållare — ingen ersättningsbild hittades.`,
    );
  }

  return {
    total,
    broken,
    replacedCount,
    files: updatedFiles,
    warnings,
  };
}
