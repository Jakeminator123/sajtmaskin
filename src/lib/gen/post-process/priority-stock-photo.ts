import { buildUnsplashSearchCandidates, chooseUnsplashOrientation } from "@/lib/images/unsplash-query-fallback";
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
  return stockPhotoOrderClauses(order).flatMap((clause) => {
    const ids = readExplicitUnsplashPhotoIds(clause);
    const roles = requestedStockPhotoRoles(clause);
    const role = ids.length === 1 && roles.length === 1 ? roles[0] : undefined;
    return ids.map((id) => ({ id, role }));
  });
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

type PhotoSelection = {
  url: string;
  query: string;
  credit: StockPhotoCredit;
  downloadLocation?: string;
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

async function availableUnsplashPhoto(
  photo: UnsplashPhoto | null,
  intent: PriorityStockPhoto,
  query: string,
): Promise<PhotoSelection | null> {
  if (!photo?.credit) return null;
  // Keep the source uncropped so responsive object-fit can use the full composition.
  const url = buildUnsplashUrl(photo.rawUrl, Math.max(intent.width, intent.mobileWidth));
  if (!await isUsableUnsplashPhoto(url)) return null;
  return { url, query, credit: photo.credit, downloadLocation: photo.downloadLocation };
}

async function findUnsplashPhoto(intent: PriorityStockPhoto, accessKey: string) {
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
  const viable = await Promise.all(ranked.map(({ photo }) => availableUnsplashPhoto(photo, intent, query)));
  return viable.find((photo) => photo !== null) ?? null;
}

/** Match provider metadata, then consider a manually verified open photo. */
export async function resolvePriorityStockPhoto(
  intent: PriorityStockPhoto,
  accessKey: string,
  order: string,
): Promise<PhotoSelection | null> {
  if (intent.explicitId) {
    const photo = await lookupUnsplashPhoto(intent.explicitId, accessKey);
    return availableUnsplashPhoto(photo, intent, intent.explicitId);
  }
  const selected = await findUnsplashPhoto(intent, accessKey);
  if (selected) return selected;
  if (intent.role !== "hero") return null;
  const verified = matchingVerifiedStockPhoto(intent.subject, intent.avoid, order, [
    { width: intent.width, height: intent.height },
    { width: intent.mobileWidth, height: intent.mobileHeight },
  ]);
  if (!verified || !await hasStockPhotoBytes(new URL(verified.url))) return null;
  return { url: verified.url, query: verified.subject, credit: verified.credit };
}
