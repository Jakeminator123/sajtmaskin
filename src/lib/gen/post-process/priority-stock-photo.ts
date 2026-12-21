import { buildUnsplashSearchCandidates, chooseUnsplashOrientation, galleryPhotoSubject } from "@/lib/images/unsplash-query-fallback";
import { uWordRegex } from "@/lib/utils/unicode-word-boundary";
import {
  buildUnsplashUrl,
  isUsableUnsplashPhoto,
  lookupUnsplashPhoto,
  readExplicitUnsplashPhotoIds,
  searchUnsplash,
  type UnsplashPhoto,
} from "./unsplash-stock-photos";
import { hasStockPhotoBytes } from "./stock-photo-probe";
import { matchingVerifiedStockPhoto, type StockPhotoCredit } from "./verified-stock-photos";
import { photoIsDescribedAsEmpty, photoMatchesExclusion, photoTerms, stockPhotoOrder } from "./stock-photo-exclusions";

export type StockPhotoRole = "hero" | "gallery-lead";
export function readStockPhotoRole(value: string | undefined): StockPhotoRole | undefined {
  return value === "hero" || value === "gallery-lead" ? value : undefined;
}

const HERO_REQUEST = uWordRegex("hero(?:n|bild(?:en)?|[ -](?:bild(?:en)?|image|photo))?|huvudbild(?:en|er|erna)?|(?:main|primary)[ -](?:image|photo|picture)");
const GALLERY_REQUEST = uWordRegex("gallery|galleri(?:et)?");
const NEGATED_IMAGE_CHANGE = uWordRegex("ändra inte|byt inte|ersätt inte|uppdatera inte|rör inte|använd inte|välj inte|sök inte|leta inte|hitta inte|utan att (?:ändra|byta|ersätta)|do not|don't|without changing");
const ROLE_PREFIX = /^\s*(?:for|för|till)\s+/iu;
const ROLE_CONTINUATION = /^\s*(?:(?:the|to|till|in|i)\s+)?(?:hero(?:n|[ -]?(?:bild(?:en)?|image|photo))?|huvudbild(?:en|er|erna)?|(?:main|primary)[ -](?:image|photo|picture)|gallery|galleri(?:et)?)\s*$/iu;

export function stockPhotoOrderClauses(order: string): string[] {
  return order.split(/[.!?;](?=\s|$)|\r?\n/u)
    .flatMap((sentence) => {
      const clauses: string[] = [];
      for (const part of sentence.split(/,(?=\s)|\s+(?:och|samt|and|men|but)\s+/iu)) {
        const previous = clauses.at(-1);
        if (previous && requestedStockPhotoRoles(previous).length > 0 &&
            (ROLE_CONTINUATION.test(part) ||
              (ROLE_PREFIX.test(previous) && readExplicitUnsplashPhotoIds(previous).length === 0))) {
          clauses[clauses.length - 1] = previous + ", " + part.trimStart();
        } else {
          clauses.push(part);
        }
      }
      return clauses;
    })
    .map((clause) => clause.split(NEGATED_IMAGE_CHANGE, 1)[0].trim())
    .filter(Boolean);
}

export function requestedStockPhotoRoles(order: string): StockPhotoRole[] {
  const roles: StockPhotoRole[] = [];
  if (HERO_REQUEST.test(order)) roles.push("hero");
  if (GALLERY_REQUEST.test(order)) roles.push("gallery-lead");
  return roles;
}

export function explicitStockPhotoChoices(order: string) {
  return stockPhotoOrderClauses(order).flatMap((wording) => {
    const clause = stockPhotoOrder(wording).positive;
    const ids = readExplicitUnsplashPhotoIds(clause);
    const roles = requestedStockPhotoRoles(clause);
    const role = ids.length === 1 && roles.length === 1 ? roles[0] : undefined;
    return ids.map((id) => ({ id, role }));
  });
}

const FALLBACK_GRAPHIC = '<rect width="640" height="400" fill="#192724"/><path d="M-50 330L410 -40M-50 415L530 -40M90 440L650 0M230 440L680 80M380 440L680 210" fill="none" stroke="#799589" stroke-width="1"/><circle cx="380" cy="210" r="118" fill="none" stroke="#aec4b7"/><circle cx="380" cy="210" r="78" fill="none" stroke="#799589"/></svg>';

// The data URL also renders in a CSS background. JSX slots are converted to a
// decorative responsive graphic with empty accessibility semantics.
// Its own width and height (pilot 2 omtag, G1): an `<img>` sized `w-auto` (the
// gallery's open lightbox) otherwise falls back to the browser's small default
// box, 80×50 px. 1200×750 keeps the 16:10 viewBox, so `cover` and `slice` crop
// as before, and `max-w`/`max-h` shrink it like a photo.
export const STOCK_PHOTO_FALLBACK = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="750" viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice">' + FALLBACK_GRAPHIC,
);

/** The fallback as saved in versions before it had a size of its own; a later finalize reads it as the fallback. */
export const LEGACY_STOCK_PHOTO_FALLBACK = "data:image/svg+xml," + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" preserveAspectRatio="xMidYMid slice">' + FALLBACK_GRAPHIC,
);

/**
 * Saved files with the old fallback get the current one, so every check that
 * compares a source with `STOCK_PHOTO_FALLBACK` (credits, the graphic swap,
 * the opening settle) still knows it, and the open lightbox gets its size.
 * The two are the same picture; only the size attributes differ.
 */
export function withCurrentStockPhotoFallback(content: string): string {
  return content.includes(LEGACY_STOCK_PHOTO_FALLBACK)
    ? content.split(LEGACY_STOCK_PHOTO_FALLBACK).join(STOCK_PHOTO_FALLBACK)
    : content;
}

type PriorityStockPhoto = {
  subject: string;
  /** The model's avoid for the slot: words the subject also names fall away. */
  avoid: string;
  /** Strike word for word, like the customer's order: the opening subject's own "no …" when the search runs on another text. */
  excluded?: readonly string[];
  mood: string;
  role: StockPhotoRole;
  width: number;
  height: number;
  mobileWidth: number;
  mobileHeight: number;
  preferred?: string;
  explicitId?: string;
  directUrl?: string;
  arrayGallery?: boolean;
};

type PhotoSelection = {
  url: string;
  query: string;
  source: "customer-choice" | "unsplash" | "open-photo";
  credit: StockPhotoCredit;
  downloadLocation?: string;
};

function cropRetention(photo: UnsplashPhoto, width: number, height: number) {
  const ratio = photo.width / photo.height;
  const targetRatio = width / height;
  return Math.min(ratio / targetRatio, targetRatio / ratio);
}

function visualStem(word: string) {
  const base = word.replace(/ied$/, "y").replace(/(?<=.{3})(?:ing|ed)$/, "");
  return base.replace(/([^aeiou])\1$/, "$1");
}

function rankPhoto(photo: UnsplashPhoto, intent: PriorityStockPhoto, exclusions: readonly string[]): number {
  const subject = photoTerms(intent.subject);
  const metadata = new Set(photoTerms(intent.arrayGallery ? photo.altDescription ?? photo.description : photo.description));
  const excluded = [...exclusions];
  if (subject.includes("rehearsal") && subject.includes("room") && !subject.includes("stage")) {
    excluded.push("concert audience stage performance performing recital");
  }
  if (!photo.credit || !subject.length ||
      photoMatchesExclusion(photo.description, excluded, photoIsDescribedAsEmpty(photo.description),
        { avoid: intent.avoid, subject: intent.subject })) return 0;
  const matched = subject.filter((term) => metadata.has(term) || intent.arrayGallery && [...metadata].some((word) => {
    const a = visualStem(term);
    const b = visualStem(word);
    return a === b || (Math.min(a.length, b.length) >= 5 &&
      (a.endsWith(b) || b.endsWith(a) || a.startsWith(b) || b.startsWith(a)));
  })).length;
  const coverage = matched / subject.length;
  if ((coverage < 0.6 && !(intent.arrayGallery && matched >= 3)) || photo.width < 375 || photo.height < 375) return 0;
  const retained = Math.min(
    cropRetention(photo, intent.width, intent.height),
    cropRetention(photo, intent.mobileWidth, intent.mobileHeight),
  );
  if (retained < 0.33) return 0;
  const moodMatches = photoTerms(intent.mood).filter((term) => metadata.has(term)).length;
  const matchedDirect = intent.directUrl &&
    new URL(intent.directUrl).pathname === new URL(photo.rawUrl).pathname;
  return coverage * 10 + retained + Math.min(moodMatches, 2) * 0.25 + (matchedDirect ? 0.1 : 0);
}

async function availableUnsplashPhoto(
  photo: UnsplashPhoto | null,
  intent: PriorityStockPhoto,
  query: string,
  source: PhotoSelection["source"] = "unsplash",
): Promise<PhotoSelection | null> {
  if (!photo?.credit) return null;
  // Keep the source uncropped so responsive object-fit can use the full composition.
  const url = buildUnsplashUrl(photo.rawUrl, Math.max(intent.width, intent.mobileWidth));
  if (!await isUsableUnsplashPhoto(url)) return null;
  return { url, query, source, credit: photo.credit, downloadLocation: photo.downloadLocation };
}

async function findUnsplashPhoto(intent: PriorityStockPhoto, accessKey: string, exclusions: readonly string[]) {
  const query = intent.arrayGallery ? galleryPhotoSubject(intent.subject) : buildUnsplashSearchCandidates(intent.subject)[0];
  if (!query || !accessKey) return null;
  const pageSize = intent.arrayGallery ? 10 : 3;
  const orientation = chooseUnsplashOrientation(intent.width, intent.height);
  const rankingIntent = intent.arrayGallery ? { ...intent, subject: query } : intent;
  const [preferred, search] = await Promise.all([
    lookupUnsplashPhoto(intent.preferred, accessKey),
    searchUnsplash(query, accessKey, orientation, pageSize),
  ]);
  const photos = new Map<string, UnsplashPhoto>();
  for (const photo of [...(preferred ? [preferred] : []), ...search.photos]) {
    const key = new URL(photo.rawUrl).pathname;
    if (!photos.has(key)) photos.set(key, photo);
  }
  const ranked = [...photos.values()]
    .map((photo) => ({ photo, score: rankPhoto(photo, rankingIntent, exclusions) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const viable = await Promise.all(ranked.map(({ photo }) => availableUnsplashPhoto(photo, intent, query)));
  const selected = viable.find((photo) => photo !== null);
  if (selected || !intent.arrayGallery || (search.failReason && search.failReason !== "no_results")) return selected ?? null;
  const shorterQuery = galleryPhotoSubject(intent.subject, 4);
  if (shorterQuery === query) return null;
  const shorter = await searchUnsplash(shorterQuery, accessKey, orientation, pageSize);
  const retry = shorter.photos.map((photo) => ({ photo, score: rankPhoto(photo, rankingIntent, exclusions) }))
    .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score).slice(0, 1);
  return availableUnsplashPhoto(retry[0]?.photo ?? null, intent, shorterQuery);
}

/** Match provider metadata, then consider a manually verified open photo. */
export async function resolvePriorityStockPhoto(
  intent: PriorityStockPhoto,
  accessKey: string,
  order: string,
): Promise<PhotoSelection | null> {
  const subject = stockPhotoOrder(intent.subject);
  // Word for word; the slot's avoid goes separately (`photoMatchesExclusion`).
  const exclusions = [...stockPhotoOrder(order).excluded, ...subject.excluded, ...(intent.excluded ?? [])];
  if (intent.explicitId) {
    const photo = await lookupUnsplashPhoto(intent.explicitId, accessKey);
    if (photo && photoMatchesExclusion(photo.description, exclusions, photoIsDescribedAsEmpty(photo.description),
      { avoid: intent.avoid, subject: subject.positive })) return null;
    return availableUnsplashPhoto(photo, intent, intent.explicitId, "customer-choice");
  }
  const selected = await findUnsplashPhoto({ ...intent, subject: subject.positive }, accessKey, exclusions);
  if (selected) return selected;
  if (intent.role !== "hero") return null;
  const verified = matchingVerifiedStockPhoto(intent.subject, intent.avoid, order, [
    { width: intent.width, height: intent.height },
    { width: intent.mobileWidth, height: intent.mobileHeight },
  ], intent.excluded);
  if (!verified || !await hasStockPhotoBytes(new URL(verified.url))) return null;
  return { url: verified.url, query: verified.subject, source: "open-photo", credit: verified.credit };
}
