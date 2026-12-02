import { SECRETS, FEATURES } from "@/lib/config";
import {
  buildUnsplashSearchCandidates,
  chooseUnsplashOrientation,
} from "@/lib/images/unsplash-query-fallback";
import { debugLog, warnLog } from "@/lib/utils/debug";
import {
  buildUnsplashUrl,
  searchUnsplash,
  trackUnsplashDownload,
  trustedUnsplashUrl,
  type UnsplashSearchFailReason,
} from "./unsplash-stock-photos";
import type { StockPhotoCredit } from "./verified-stock-photos";
import {
  explicitStockPhotoChoices,
  readStockPhotoRole,
  resolvePriorityStockPhoto,
  STOCK_PHOTO_FALLBACK,
} from "./priority-stock-photo";

// Match quoted URLs, unquoted CSS url(), or a static placeholder appended to
// a single local preview-base variable. Keep the surrounding quotes/parens.
const PLACEHOLDER_URL_RE =
  /(["'`])(\/placeholder\.svg\?[^"'\r\n`\\<>{}]+)\1|\b[uU][rR][lL]\(\s*(\/placeholder\.svg\?[^"'\s`()\\<>{}]+)\s*\)|`(\$\{[a-zA-Z_$][\w$]*\})(\/placeholder\.svg\?[^"'`\r\n\\<>{}]+)`/g;

function parseParams(qs: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of qs.replace(/&amp;/gi, "&").split("&")) {
    const [key, v] = pair.split("=");
    const k = key?.trim();
    if (!k || !v) continue;
    try {
      out[k] = decodeURIComponent(v.replace(/\+/g, " "));
    } catch {
      // Generated placeholder markup can contain malformed percent escapes.
      // Ignore that field instead of aborting the entire post-processing pass.
    }
  }
  return out;
}

function parseDimension(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 4_096 ? parsed : fallback;
}

const FALLBACK_PHOTOS: Record<"landscape" | "portrait" | "squarish", string> = {
  landscape: "https://images.unsplash.com/photo-1506905925346-21bda4d32df4",
  portrait: "https://images.unsplash.com/photo-1469474968028-56623f02e42e",
  squarish: "https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05",
};

function buildFallbackImageUrl(width: number, height: number): string {
  const orientation = chooseOrientation(width, height);
  return `${FALLBACK_PHOTOS[orientation]}?w=${width}&h=${height}&fit=crop&q=80`;
}

function chooseOrientation(
  w: number,
  h: number,
): "landscape" | "portrait" | "squarish" {
  const ratio = w / h;
  if (ratio > 1.3) return "landscape";
  if (ratio < 0.77) return "portrait";
  return "squarish";
}

function sanitizeQuery(raw: string): string {
  return raw
    .replace(/\$\{[^}]*\}/g, "")
    .replace(/`/g, "")
    .replace(/encodeURIComponent/gi, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[{}[\]<>;=]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const MIN_QUERY_WORD_CHARS = 3;

function isViableImageQuery(query: string): boolean {
  const wordChars = query.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, "");
  return wordChars.length >= MIN_QUERY_WORD_CHARS;
}

export interface MaterializeResult {
  content: string;
  replacedCount: number;
  searchHitCount: number;
  fallbackCount: number;
  skippedCount: number;
  queries: string[];
  /** URLs that were freshly resolved from Unsplash -- safe to skip HEAD-check. */
  resolvedUrls: Set<string>;
  credits: Map<string, StockPhotoCredit>;
}

export interface MaterializeImagesOptions {
  maxReplacements?: number;
  originalPrompt?: string;
}

export const DEFAULT_IMAGE_MATERIALIZATION_LIMIT = 3;
export const IMAGE_MATERIALIZATION_CONCURRENCY = 2;
const MAX_PRIORITY_PHOTO_SEARCHES = 2;

type ImageResolution = {
  url: string;
  queryUsed: string;
  source: "search" | "fallback";
  credit?: StockPhotoCredit;
};

type PlaceholderMatch = {
  start: number;
  end: number;
  text: string;
  width: number;
  height: number;
  priority?: Parameters<typeof resolvePriorityStockPhoto>[0];
};

function resolutionKey(match: PlaceholderMatch): string {
  return JSON.stringify([match.text, match.width, match.height, match.priority]);
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= items.length) return;
      results[current] = await worker(items[current]!, current);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => runWorker()),
  );
  return results;
}

/**
 * Resolves generated stock-photo placeholders. Hero and leading gallery roles
 * get the small ranked shortlist first. Missing access, relevance, availability
 * or budget gives those roles a local fallback for the caller to handle.
 * Ordinary placeholders keep the existing search and fallback behavior.
 */
export async function materializeImages(
  content: string,
  options: MaterializeImagesOptions = {},
): Promise<MaterializeResult> {
  const unchanged = () => ({
    content,
    replacedCount: 0,
    searchHitCount: 0,
    fallbackCount: 0,
    skippedCount: 0,
    queries: [],
    resolvedUrls: new Set<string>(),
    credits: new Map(),
  });
  const accessKey = FEATURES.useUnsplash ? SECRETS.unsplashAccessKey ?? "" : "";
  const choices = explicitStockPhotoChoices(options.originalPrompt ?? "");
  const matches: PlaceholderMatch[] = [];

  for (const match of content.matchAll(PLACEHOLDER_URL_RE)) {
    const prefix = match[4] ?? "";
    const url = match[2] ?? match[3] ?? match[5];
    const original = prefix + url;
    const start = match.index + match[0].indexOf(original);
    const params = parseParams(url.slice("/placeholder.svg?".length));
    const rawText = sanitizeQuery(params.text ?? "").slice(0, 160);
    const declaredRole = readStockPhotoRole(params.role);
    const preferredChoices = choices.filter(({ id }) => params.preferred === id);
    const exact = preferredChoices.find(({ role }) => !declaredRole || !role || role === declaredRole);
    const role = declaredRole ?? (exact && (exact.role ?? "gallery-lead"));
    if (prefix && !role) continue;
    const explicitId = exact?.id;
    if (!role && (!accessKey || !isViableImageQuery(rawText))) continue;
    const width = parseDimension(params.width, role ? 1440 : 800);
    const height = parseDimension(params.height, role ? 900 : 600);
    const directUrl = params.source && trustedUnsplashUrl(params.source, "images.unsplash.com");
    matches.push({
      start,
      end: start + original.length,
      text: rawText,
      width,
      height,
      priority: role ? {
        role,
        subject: rawText,
        width,
        height,
        mobileWidth: parseDimension(params.mobileWidth, 375),
        mobileHeight: parseDimension(params.mobileHeight, 500),
        avoid: sanitizeQuery(params.avoid ?? "").slice(0, 100),
        mood: sanitizeQuery(params.mood ?? "").slice(0, 100),
        preferred: preferredChoices.length && !exact ? undefined : params.preferred,
        explicitId,
        directUrl: directUrl ? directUrl.href : undefined,
      } : undefined,
    });
  }

  if (matches.length === 0) {
    return unchanged();
  }

  for (const role of ["hero", "gallery-lead"] as const) {
    const ids = new Set(choices.filter((choice) => choice.role === role).map(({ id }) => id));
    if (ids.size !== 1) continue;
    const roleMatches = matches.flatMap((match) => match.priority?.role === role
      ? [{ match, priority: match.priority }]
      : []);
    const distinct = new Set(roleMatches.map(({ match }) => resolutionKey(match)));
    if (distinct.size === 1) {
      for (const { priority } of roleMatches) priority.explicitId = ids.values().next().value;
    }
  }

  const maxReplacements = Math.max(
    0,
    Math.floor(options.maxReplacements ?? DEFAULT_IMAGE_MATERIALIZATION_LIMIT),
  );
  const priorityMatches = matches.filter((match) => match.priority);
  const ordinaryMatches = matches.filter((match) => !match.priority)
    .slice(0, Math.max(0, maxReplacements - priorityMatches.length));
  const selectedMatches = [...priorityMatches, ...ordinaryMatches].sort((a, b) => a.start - b.start);
  const skippedCount = Math.max(0, matches.length - selectedMatches.length);

  debugLog(
    "images",
    `Materializing ${selectedMatches.length}/${matches.length} placeholder images`,
  );

  const seen = new Map<string, ImageResolution>();
  const uniqueMatches: Array<{
    cacheKey: string;
    match: (typeof selectedMatches)[number];
  }> = [];
  const uniqueKeys = new Set<string>();
  for (const match of selectedMatches) {
    const cacheKey = resolutionKey(match);
    if (uniqueKeys.has(cacheKey)) continue;
    uniqueKeys.add(cacheKey);
    uniqueMatches.push({ cacheKey, match });
  }

  const failReasons = new Map<UnsplashSearchFailReason, number>();
  const prioritySearchKeys = new Set(uniqueMatches.filter(({ match }) => match.priority)
    .sort((a, b) => Number(Boolean(b.match.priority?.explicitId)) - Number(Boolean(a.match.priority?.explicitId)) ||
      Number(b.match.priority?.role === "hero") - Number(a.match.priority?.role === "hero"))
    .slice(0, Math.min(MAX_PRIORITY_PHOTO_SEARCHES, maxReplacements)).map(({ cacheKey }) => cacheKey));

  await mapWithConcurrency(
    uniqueMatches,
    IMAGE_MATERIALIZATION_CONCURRENCY,
    async ({ cacheKey, match }) => {
      if (match.priority) {
        const selected = prioritySearchKeys.has(cacheKey)
          ? await resolvePriorityStockPhoto(match.priority, accessKey, options.originalPrompt ?? "")
          : null;
        if (selected?.downloadLocation) {
          trackUnsplashDownload(selected.downloadLocation, accessKey);
        }
        seen.set(cacheKey, selected
          ? { url: selected.url, queryUsed: selected.query, source: "search", credit: selected.credit }
          : { url: STOCK_PHOTO_FALLBACK, queryUsed: match.text, source: "fallback" });
        return;
      }

      const orientation = chooseUnsplashOrientation(match.width, match.height);
      const candidates = buildUnsplashSearchCandidates(match.text);
      let lastFailReason: UnsplashSearchFailReason | undefined;

      for (const candidate of candidates) {
        const result = await searchUnsplash(candidate, accessKey, orientation);

        if (result.failReason === "invalid_key_or_unauthorized" || result.failReason === "rate_limited") {
          lastFailReason = result.failReason;
          warnLog("images", `Unsplash ${result.failReason} for query "${candidate}" — aborting remaining candidates`);
          break;
        }

        const hit = result.photos[0];
        if (!hit) {
          lastFailReason = result.failReason;
          continue;
        }

        const resolution: ImageResolution = {
          url: buildUnsplashUrl(hit.rawUrl, match.width, match.height),
          queryUsed: candidate,
          source: "search",
        };
        seen.set(cacheKey, resolution);
        if (hit.downloadLocation) {
          trackUnsplashDownload(hit.downloadLocation, accessKey);
        }
        return resolution;
      }

      if (lastFailReason) {
        failReasons.set(lastFailReason, (failReasons.get(lastFailReason) ?? 0) + 1);
      }

      const resolution: ImageResolution = {
        url: buildFallbackImageUrl(match.width, match.height),
        queryUsed: match.text,
        source: "fallback",
      };
      seen.set(cacheKey, resolution);
      warnLog("images", "Unsplash miss, using fallback", {
        originalQuery: match.text,
        reason: lastFailReason ?? "all_candidates_exhausted",
        fallbackUrl: resolution.url,
      });
      return resolution;
    },
  );

  if (failReasons.size > 0) {
    const summary = Array.from(failReasons.entries())
      .map(([reason, count]) => `${reason}=${count}`)
      .join(", ");
    warnLog("images", `Materialization issues: ${summary}`);
  }

  let replaced = 0;
  let searchHitCount = 0;
  const queries: string[] = [];
  let cursor = 0;
  const chunks: string[] = [];
  const appliedKeys = new Set<string>();

  for (const match of selectedMatches) {
    const cacheKey = resolutionKey(match);
    const resolution = seen.get(cacheKey);
    if (!resolution) continue;

    chunks.push(content.slice(cursor, match.start), resolution.url);
    cursor = match.end;
    replaced++;
    if (resolution.source === "search") searchHitCount++;
    queries.push(appliedKeys.has(cacheKey) ? match.text : resolution.queryUsed);
    appliedKeys.add(cacheKey);
  }

  debugLog(
    "images",
    `Materialized ${replaced}/${matches.length} images` +
      (skippedCount > 0 ? ` (skipped ${skippedCount})` : ""),
  );
  return {
    content: chunks.join("") + content.slice(cursor),
    replacedCount: replaced,
    searchHitCount,
    fallbackCount: replaced - searchHitCount,
    skippedCount,
    queries,
    resolvedUrls: new Set([...seen.values()]
      .filter((resolution) => resolution.source === "search").map((resolution) => resolution.url)),
    credits: new Map<string, StockPhotoCredit>([...seen.values()]
      .flatMap(({ url, credit }) => credit ? [[url, credit]] : [])),
  };
}
