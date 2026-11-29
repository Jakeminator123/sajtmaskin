import { SECRETS, FEATURES } from "@/lib/config";
import {
  buildUnsplashSearchCandidates,
  chooseUnsplashOrientation,
} from "@/lib/images/unsplash-query-fallback";
import { debugLog, warnLog } from "@/lib/utils/debug";

// Match complete quoted URL literals or the argument of an unquoted CSS url().
// Each branch leaves the surrounding code intact, including CSS parentheses.
const PLACEHOLDER_URL_RE =
  /(["'`])(\/placeholder\.svg\?[^"'\s`\\<>{}]+)\1|\b[uU][rR][lL]\(\s*(\/placeholder\.svg\?[^"'\s`()\\<>{}]+)\s*\)/g;

function parseParams(qs: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of qs.split("&")) {
    const [k, v] = pair.split("=");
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

interface UnsplashSearchHit {
  rawUrl: string;
  downloadLocation: string | null;
}

export type UnsplashSearchFailReason =
  | "empty_query"
  | "missing_key"
  | "no_results"
  | "invalid_key_or_unauthorized"
  | "rate_limited"
  | "network_or_provider_error"
  | "timeout";

interface UnsplashSearchResult {
  hit: UnsplashSearchHit | null;
  failReason?: UnsplashSearchFailReason;
}

function trustedUnsplashUrl(value: string, hostname: "api.unsplash.com" | "images.unsplash.com") {
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== hostname ||
      url.port ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

async function searchUnsplash(
  query: string,
  accessKey: string,
  orientation: "landscape" | "portrait" | "squarish" = "landscape",
): Promise<UnsplashSearchResult> {
  if (!query.trim()) return { hit: null, failReason: "empty_query" };
  if (!accessKey) return { hit: null, failReason: "missing_key" };
  try {
    const res = await fetch(
      `https://api.unsplash.com/search/photos?query=${encodeURIComponent(query)}&per_page=1&orientation=${orientation}`,
      {
        headers: {
          Authorization: `Client-ID ${accessKey}`,
          "Accept-Version": "v1",
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) {
      if (res.status === 401 || res.status === 403)
        return { hit: null, failReason: "invalid_key_or_unauthorized" };
      if (res.status === 429)
        return { hit: null, failReason: "rate_limited" };
      return { hit: null, failReason: "network_or_provider_error" };
    }
    const data = (await res.json()) as {
      results?: Array<{
        urls: { raw: string };
        alt_description: string | null;
        links?: { download_location?: string };
      }>;
    };
    const photo = data.results?.[0];
    if (!photo?.urls?.raw) return { hit: null, failReason: "no_results" };
    const rawUrl = trustedUnsplashUrl(photo.urls.raw, "images.unsplash.com");
    if (!rawUrl) return { hit: null, failReason: "network_or_provider_error" };
    return {
      hit: {
        rawUrl,
        downloadLocation: photo.links?.download_location ?? null,
      },
    };
  } catch (err) {
    const isTimeout =
      err instanceof DOMException && err.name === "AbortError";
    return { hit: null, failReason: isTimeout ? "timeout" : "network_or_provider_error" };
  }
}

function trackUnsplashDownload(downloadLocation: string, accessKey: string): void {
  const url = trustedUnsplashUrl(downloadLocation, "api.unsplash.com");
  if (!url) return;
  fetch(url, {
    headers: {
      Authorization: `Client-ID ${accessKey}`,
      "Accept-Version": "v1",
    },
  }).catch(() => {});
}

function buildUnsplashUrl(rawUrl: string, width: number, height: number): string {
  const base = rawUrl.split("?")[0];
  return `${base}?w=${width}&h=${height}&fit=crop&q=80`;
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
}

export interface MaterializeImagesOptions {
  maxReplacements?: number;
}

export const DEFAULT_IMAGE_MATERIALIZATION_LIMIT = 3;
export const IMAGE_MATERIALIZATION_CONCURRENCY = 2;

type ImageResolution = {
  url: string;
  queryUsed: string;
  source: "search" | "fallback";
};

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
 * Scans generated code for `/placeholder.svg?...&text=DESCRIPTION` patterns
 * and replaces them with real Unsplash photos by searching with the description.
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
  });
  const accessKey = SECRETS.unsplashAccessKey;
  if (!accessKey || !FEATURES.useUnsplash) {
    warnLog("images", "Image materialization skipped — UNSPLASH_ACCESS_KEY not configured. Placeholder images will remain.");
    return unchanged();
  }

  const matches: Array<{
    start: number;
    end: number;
    text: string;
    width: number;
    height: number;
  }> = [];

  for (const match of content.matchAll(PLACEHOLDER_URL_RE)) {
    const url = match[2] ?? match[3];
    const start = match.index + match[0].indexOf(url);
    const params = parseParams(url.slice("/placeholder.svg?".length));
    const rawText = sanitizeQuery(params.text ?? "");
    if (!rawText || !isViableImageQuery(rawText)) continue;
    matches.push({
      start,
      end: start + url.length,
      text: rawText,
      width: parseDimension(params.width, 800),
      height: parseDimension(params.height, 600),
    });
  }

  if (matches.length === 0) {
    return unchanged();
  }

  const maxReplacements = Math.max(
    0,
    Math.floor(options.maxReplacements ?? DEFAULT_IMAGE_MATERIALIZATION_LIMIT),
  );
  const selectedMatches = maxReplacements > 0 ? matches.slice(0, maxReplacements) : [];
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
    const cacheKey = `${match.text}|${match.width}|${match.height}`;
    if (uniqueKeys.has(cacheKey)) continue;
    uniqueKeys.add(cacheKey);
    uniqueMatches.push({ cacheKey, match });
  }

  const failReasons = new Map<UnsplashSearchFailReason, number>();

  await mapWithConcurrency(
    uniqueMatches,
    IMAGE_MATERIALIZATION_CONCURRENCY,
    async ({ cacheKey, match }) => {
      let resolution = seen.get(cacheKey);
      if (resolution) return resolution;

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

        if (!result.hit) {
          lastFailReason = result.failReason;
          continue;
        }

        resolution = {
          url: buildUnsplashUrl(result.hit.rawUrl, match.width, match.height),
          queryUsed: candidate,
          source: "search",
        };
        seen.set(cacheKey, resolution);
        if (result.hit.downloadLocation) {
          trackUnsplashDownload(result.hit.downloadLocation, accessKey);
        }
        return resolution;
      }

      if (lastFailReason) {
        failReasons.set(lastFailReason, (failReasons.get(lastFailReason) ?? 0) + 1);
      }

      resolution = {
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
    const cacheKey = `${match.text}|${match.width}|${match.height}`;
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
    resolvedUrls: new Set(Array.from(seen.values(), (resolution) => resolution.url)),
  };
}
