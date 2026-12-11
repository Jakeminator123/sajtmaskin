import { SECRETS, FEATURES } from "@/lib/config";
import {
  buildUnsplashSearchCandidates,
  chooseUnsplashOrientation,
} from "@/lib/images/unsplash-query-fallback";
import { debugLog, warnLog } from "@/lib/utils/debug";
import type { OpeningImagePlan } from "@/lib/builder/design-plan";
import { getCodeProjectFileRanges } from "@/lib/gen/parser";
import { homepagePhotoScope } from "./homepage-photo-scope";
import { collectGalleryPhotoLiterals, type GalleryPhotoLiteral } from "./gallery-photo-literals";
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
  type StockPhotoRole,
} from "./priority-stock-photo";
import { stockPhotoOrder } from "./stock-photo-exclusions";
import { openingImagePreference, type OpeningAiImage, type OpeningAiImageRequest } from "./ai-opening-image";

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
  galleryCredits?: Map<string, StockPhotoCredit>;
  galleryFallbacks?: boolean;
  priorityPhotos?: PriorityPhotoBinding[];
}

export interface MaterializeImagesOptions {
  maxReplacements?: number;
  originalPrompt?: string;
  openingImage?: OpeningImagePlan;
  homepageFiles?: ReadonlySet<string>;
  /**
   * Etapp B1, bakom flagga: en AI-bild för öppningens bildplats när sökningen
   * inte gav något foto. Används som ett hittat foto (samma bindning och URL).
   */
  aiOpeningImage?: OpeningAiImage;
  /**
   * FOTO F2: the campaign's first build, where the draft's opening leads. A
   * hero placeholder on the start page keeps the local fallback instead of a
   * stock photo, whatever the code asked for; the company's own photo still
   * goes there. Other placeholders are filled as before.
   */
  draftOpening?: boolean;
}

type SelectedPhoto = {
  url: string;
  query: string;
  source: NonNullable<OpeningImagePlan["selected"]>["source"];
  credit?: StockPhotoCredit;
  downloadLocation?: string;
};

export type PriorityPhotoBinding = NonNullable<OpeningImagePlan["selected"]> & {
  role: StockPhotoRole;
  opening?: boolean;
  file?: string;
};

export const DEFAULT_IMAGE_MATERIALIZATION_LIMIT = 3;
export const IMAGE_MATERIALIZATION_CONCURRENCY = 2;
const MAX_PRIORITY_PHOTO_SEARCHES = 2;

type ImageResolution = {
  url: string;
  queryUsed: string;
  source: "search" | "fallback";
  credit?: StockPhotoCredit;
  binding?: PriorityPhotoBinding;
};

type PlaceholderMatch = {
  start: number;
  end: number;
  text: string;
  width: number;
  height: number;
  priority?: Parameters<typeof resolvePriorityStockPhoto>[0];
  opening?: boolean;
  file?: string;
  gallery?: GalleryPhotoLiteral & {
    avoid: string;
    mood: string;
    mobileWidth: number;
    mobileHeight: number;
  };
};

function resolutionKey(match: PlaceholderMatch): string {
  if (match.opening) return "home-opening";
  const gallery = match.gallery;
  return JSON.stringify([
    match.priority?.role === "hero" ? match.file : undefined,
    match.text, match.width, match.height, match.priority,
    gallery && [gallery.avoid, gallery.mood, gallery.mobileWidth, gallery.mobileHeight],
  ]);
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
  if (!content.includes("/placeholder.svg?")) return unchanged();
  const accessKey = FEATURES.useUnsplash ? SECRETS.unsplashAccessKey ?? "" : "";
  const choices = explicitStockPhotoChoices(options.originalPrompt ?? "");
  const homeFiles = options.homepageFiles ?? homepagePhotoScope(content);
  const ranges = homeFiles ? getCodeProjectFileRanges(content) : [];
  const galleryLiterals = new Map<number, GalleryPhotoLiteral>();
  const readGalleryLiterals = (path: string, start: number, end: number) => {
    for (const literal of collectGalleryPhotoLiterals(path, content.slice(start, end))) {
      galleryLiterals.set(start + literal.start, {
        ...literal,
        start: start + literal.start,
      });
    }
  };
  if (ranges.length) {
    for (const { path, start, end } of ranges) readGalleryLiterals(path, start, end);
  } else {
    readGalleryLiterals("source.tsx", 0, content.length);
  }
  let rangeIndex = 0;
  const matches: PlaceholderMatch[] = [];

  for (const match of content.matchAll(PLACEHOLDER_URL_RE)) {
    const prefix = match[4] ?? "";
    const url = match[2] ?? match[3] ?? match[5];
    const original = prefix + url;
    const start = match.index + match[0].indexOf(original);
    while (rangeIndex < ranges.length && start >= ranges[rangeIndex].end) rangeIndex++;
    const activeRange = ranges[rangeIndex];
    const file = activeRange && start >= activeRange.start ? activeRange.path.replace(/\\/g, "/") : undefined;
    if (homeFiles && !file) continue;
    const isHome = !homeFiles || !!file && homeFiles.has(file);
    const params = parseParams(url.slice("/placeholder.svg?".length));
    const rawText = sanitizeQuery(params.text ?? "").slice(0, 160);
    const declaredRole = readStockPhotoRole(params.role);
    const preferredChoices = choices.filter(({ id }) => params.preferred === id);
    const exact = preferredChoices.find(({ role }) => (!declaredRole || !role || role === declaredRole) &&
      ((declaredRole !== "hero" && role !== "hero") || isHome));
    const role = declaredRole ?? (exact && (exact.role ?? "gallery-lead"));
    const opening = role === "hero" && isHome && !!options.openingImage;
    const requested = opening ? options.openingImage?.requestedSubject : undefined;
    const gallery = galleryLiterals.get(start);
    if (gallery?.nonImage) continue;
    if (prefix && !role) continue;
    const explicitId = exact?.id;
    if (!role && !gallery && (!accessKey || !isViableImageQuery(rawText))) continue;
    const width = parseDimension(params.width, role ? 1440 : 800);
    const height = parseDimension(params.height, role ? 900 : 600);
    const directUrl = params.source && trustedUnsplashUrl(params.source, "images.unsplash.com");
    matches.push({
      start,
      end: start + original.length,
      text: rawText,
      width,
      height,
      opening,
      file,
      gallery: gallery && {
        ...gallery,
        avoid: sanitizeQuery(params.avoid ?? "").slice(0, 100),
        mood: sanitizeQuery(params.mood ?? "").slice(0, 100),
        mobileWidth: parseDimension(params.mobileWidth, width),
        mobileHeight: parseDimension(params.mobileHeight, height),
      },
      priority: role ? {
        role,
        subject: requested || rawText,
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
    const roleMatches = matches.flatMap((match) => match.priority?.role === role &&
      (role !== "hero" || !homeFiles || !!match.file && homeFiles.has(match.file))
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
  const selectedStarts = new Set(selectedMatches.map(({ start }) => start));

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
  const resolutionOrder = [...selectedMatches].sort((a, b) =>
    Number(Boolean(b.priority?.explicitId)) - Number(Boolean(a.priority?.explicitId)));
  for (const match of resolutionOrder) {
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
        const priority = match.priority;
        const approved = match.opening ? options.openingImage?.selected : undefined;
        const customer = !priority.explicitId && (approved?.source === "customer-choice" || approved?.source === "customer-upload")
          ? { url: approved.url, query: match.text, source: approved.source }
          : null;
        const order = priority.role === "hero" && homeFiles && !homeFiles.has(match.file ?? "") ? "" : options.originalPrompt ?? "";
        // FOTO F2: where the draft's opening leads, the start page's hero gets
        // no stock photo and no AI image, only the company's own photo.
        const draftOpening = options.draftOpening === true && priority.role === "hero" &&
          (!homeFiles || (!!match.file && homeFiles.has(match.file)));
        const search = prioritySearchKeys.has(cacheKey) && !draftOpening;
        // B1/BILD 2: only the opening's photo slot, never in place of a
        // customer's photo, a named Unsplash id or a trusted source URL.
        const aiOpeningImage = search && match.opening && !customer && !priority.explicitId && !priority.directUrl
          ? options.aiOpeningImage : undefined;
        const preference = openingImagePreference(priority.subject);
        const askAi = async (reason: OpeningAiImageRequest["reason"]): Promise<SelectedPhoto | null> => {
          const generated = await aiOpeningImage?.({
            subject: priority.subject,
            avoid: [priority.avoid, ...stockPhotoOrder(priority.subject).excluded].filter(Boolean).join(", "),
            mood: priority.mood,
            width: priority.width,
            height: priority.height,
            style: preference.style,
            reason,
          });
          return generated ? { ...generated, source: "ai-generated" } : null;
        };
        // A subject a stock photo cannot give (drawn, illustrated, 3D style, an
        // explicit AI image) asks for the AI image before the search.
        const preferred = aiOpeningImage && preference.preferred ? await askAi("preferred") : null;
        let selected: SelectedPhoto | null = customer ?? preferred ??
          (search ? await resolvePriorityStockPhoto(priority, accessKey, order) : null);
        // The brief's English search for the requested opening subject. It runs
        // only after that subject's own search and verified photos found nothing,
        // and keeps the subject's exclusions. A customer's photo or Unsplash id
        // never reaches it.
        const searchQuery = match.opening && options.openingImage?.requestedSubject && !customer && !priority.explicitId
          ? options.openingImage.searchQuery : undefined;
        if (!selected && search && searchQuery) {
          // The subject's own "no …" strikes word for word; the slot's avoid is read against the query.
          selected = await resolvePriorityStockPhoto({
            ...priority, subject: searchQuery, excluded: stockPhotoOrder(priority.subject).excluded,
          }, accessKey, order);
        }
        // After the search found nothing. A preferred image that already failed
        // is not asked for twice.
        if (!selected && aiOpeningImage && !preference.preferred) selected = await askAi("missing-photo");
        const binding: PriorityPhotoBinding | undefined = selected ? {
          role: priority.role,
          opening: match.opening,
          file: priority.role === "hero" && !match.opening ? match.file : undefined,
          source: selected.source,
          url: selected.url,
          desktop: { width: priority.width, height: priority.height, position: "center" },
          mobile: { width: priority.mobileWidth, height: priority.mobileHeight, position: "center" },
        } : undefined;
        const credit = selected?.credit;
        const downloadLocation = selected?.downloadLocation;
        if (downloadLocation) {
          trackUnsplashDownload(downloadLocation, accessKey);
        }
        seen.set(cacheKey, selected
          ? { url: selected.url, queryUsed: selected.query, source: "search", credit, binding }
          : { url: STOCK_PHOTO_FALLBACK, queryUsed: priority.subject, source: "fallback" });
        return;
      }

      if (match.gallery) {
        const selected = await resolvePriorityStockPhoto({
          role: "gallery-lead", subject: match.text, avoid: match.gallery.avoid,
          mood: match.gallery.mood, width: match.width, height: match.height,
          mobileWidth: match.gallery.mobileWidth, mobileHeight: match.gallery.mobileHeight,
          arrayGallery: true,
        }, accessKey, options.originalPrompt ?? "");
        if (selected?.downloadLocation) trackUnsplashDownload(selected.downloadLocation, accessKey);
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
  const edits: Array<{ start: number; end: number; value: string }> = [];
  const galleryCredits = new Map<string, StockPhotoCredit>();
  let galleryFallbacks = false;
  const appliedKeys = new Set<string>();

  for (const match of matches) {
    const cacheKey = resolutionKey(match);
    const resolution = selectedStarts.has(match.start) ? seen.get(cacheKey)
      : match.gallery ? { url: STOCK_PHOTO_FALLBACK, source: "fallback", queryUsed: match.text } : undefined;
    if (!resolution) continue;

    edits.push({ start: match.start, end: match.end, value: resolution.url });
    if (match.gallery) {
      if ("credit" in resolution && resolution.credit) galleryCredits.set(resolution.url, resolution.credit);
      galleryFallbacks ||= resolution.source === "fallback";
    }
    replaced++;
    if (resolution.source === "search") searchHitCount++;
    queries.push(appliedKeys.has(cacheKey) && !match.opening ? match.text : resolution.queryUsed);
    appliedKeys.add(cacheKey);
  }

  debugLog(
    "images",
    `Materialized ${replaced}/${matches.length} images` +
      (skippedCount > 0 ? ` (skipped ${skippedCount})` : ""),
  );
  let cursor = 0;
  const chunks: string[] = [];
  for (const { start, end, value } of edits.sort((a, b) => a.start - b.start)) {
    chunks.push(content.slice(cursor, start), value);
    cursor = end;
  }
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
    galleryCredits,
    galleryFallbacks,
    priorityPhotos: [...seen.values()].flatMap(({ binding }) => binding ? [binding] : []),
  };
}
