import { buildUnsplashSearchCandidates, chooseUnsplashOrientation } from "@/lib/images/unsplash-query-fallback";
import {
  buildUnsplashUrl,
  isUsableUnsplashPhoto,
  lookupUnsplashPhoto,
  searchUnsplash,
  type UnsplashPhoto,
} from "./unsplash-stock-photos";

export type StockPhotoRole = "hero" | "gallery-lead";
export function readStockPhotoRole(value: string | undefined): StockPhotoRole | undefined {
  return value === "hero" || value === "gallery-lead" ? value : undefined;
}

// Transparent and self-contained so the authored typography, backdrop and CTA
// still work if there is no suitable photo, including from exported projects.
export const STOCK_PHOTO_FALLBACK =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

type PriorityStockPhoto = {
  subject: string;
  avoid: string;
  mood: string;
  role: StockPhotoRole;
  width: number;
  height: number;
  mobileWidth: number;
  mobileHeight: number;
  preferred?: string;
  explicitId?: string;
  directUrl?: string;
};

const STOP_WORDS = new Set(["the", "and", "with", "for", "from", "photo", "image", "picture", "showing"]);

function words(value: string): string[] {
  return [...new Set(
    (value.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word))
      .map((word) => word.replace(/ies$/, "y").replace(/(?<=.{3})s$/, "")),
  )];
}

function cropRetention(photo: UnsplashPhoto, width: number, height: number) {
  const ratio = photo.width / photo.height;
  const targetRatio = width / height;
  return Math.min(ratio / targetRatio, targetRatio / ratio);
}

function rankPhoto(photo: UnsplashPhoto, intent: PriorityStockPhoto): number {
  const subject = words(intent.subject);
  const metadata = new Set(words(photo.description));
  const excluded = words(intent.avoid);
  if (subject.includes("rehearsal") && subject.includes("room") && !subject.includes("stage")) {
    excluded.push("concert", "audience", "stage", "performance", "performing", "recital");
  }
  if (!photo.credit || !subject.length || excluded.some((term) => metadata.has(term))) return 0;
  const coverage = subject.filter((term) => metadata.has(term)).length / subject.length;
  if (coverage < 0.6 || photo.width < 375 || photo.height < 375) return 0;
  const retained = Math.min(
    cropRetention(photo, intent.width, intent.height),
    cropRetention(photo, intent.mobileWidth, intent.mobileHeight),
  );
  if (retained < 0.33) return 0;
  const moodMatches = words(intent.mood).filter((term) => metadata.has(term)).length;
  const matchedDirect = intent.directUrl &&
    new URL(intent.directUrl).pathname === new URL(photo.rawUrl).pathname;
  return coverage * 10 + retained + Math.min(moodMatches, 2) * 0.25 + (matchedDirect ? 0.1 : 0);
}

/** Rank the provider's metadata and crop feasibility. The rendered live review owns pixel evidence. */
export async function resolvePriorityStockPhoto(intent: PriorityStockPhoto, accessKey: string) {
  if (intent.explicitId) {
    const photo = await lookupUnsplashPhoto(intent.explicitId, accessKey);
    if (!photo?.credit) return null;
    const url = buildUnsplashUrl(photo.rawUrl, Math.max(intent.width, intent.mobileWidth));
    return await isUsableUnsplashPhoto(url) ? { photo, url, query: intent.explicitId } : null;
  }
  const query = buildUnsplashSearchCandidates(intent.subject)[0];
  if (!query || !accessKey) return null;
  const [preferred, search] = await Promise.all([
    lookupUnsplashPhoto(intent.preferred, accessKey),
    searchUnsplash(query, accessKey, chooseUnsplashOrientation(intent.width, intent.height), 3),
  ]);
  const photos = new Map<string, UnsplashPhoto>();
  for (const photo of [...(preferred ? [preferred] : []), ...search.photos]) {
    const key = new URL(photo.rawUrl).pathname;
    if (!photos.has(key)) photos.set(key, photo);
  }
  const ranked = [...photos.values()]
    .map((photo) => ({ photo, score: rankPhoto(photo, intent) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const viable = await Promise.all(ranked.map(async ({ photo }) => {
    // Keep the source uncropped so responsive object-fit can use the full composition.
    const url = buildUnsplashUrl(photo.rawUrl, Math.max(intent.width, intent.mobileWidth));
    return await isUsableUnsplashPhoto(url) ? { photo, url, query } : null;
  }));
  return viable.find((photo) => photo !== null) ?? null;
}
