import { chooseUnsplashOrientation } from "@/lib/images/unsplash-query-fallback";

import { hasStockPhotoBytes } from "./stock-photo-probe";

type Orientation = ReturnType<typeof chooseUnsplashOrientation>;

export type UnsplashSearchFailReason =
  | "empty_query"
  | "missing_key"
  | "no_results"
  | "invalid_key_or_unauthorized"
  | "rate_limited"
  | "network_or_provider_error"
  | "timeout";

export type UnsplashPhoto = {
  rawUrl: string;
  description: string;
  altDescription?: string;
  width: number;
  height: number;
  downloadLocation?: string;
  credit?: UnsplashCredit;
};

export type UnsplashCredit = { name: string; profile: string };

type PhotoResponse = {
  urls?: { raw?: string };
  description?: string | null;
  alt_description?: string | null;
  width?: number;
  height?: number;
  links?: { download_location?: string };
  user?: { name?: string; links?: { html?: string } };
};

type PhotoResult = { photos: UnsplashPhoto[]; failReason?: UnsplashSearchFailReason };

export function trustedUnsplashUrl(
  value: string,
  hostname: "api.unsplash.com" | "images.unsplash.com" | "unsplash.com",
) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.hostname !== hostname ||
      url.port || url.username || url.password) return null;
  return url;
}

function parsePhoto(photo: PhotoResponse | null): UnsplashPhoto | null {
  const rawUrl = photo?.urls?.raw && trustedUnsplashUrl(photo.urls.raw, "images.unsplash.com");
  if (!photo || !rawUrl) return null;
  const parsedProfile = photo.user?.links?.html && trustedUnsplashUrl(photo.user.links.html, "unsplash.com");
  const profile = parsedProfile && /^\/@[\w-]+\/?$/.test(parsedProfile.pathname) ? parsedProfile : null;
  if (profile) {
    profile.search = "utm_source=sajtmaskin&utm_medium=referral";
    profile.hash = "";
  }
  const name = photo.user?.name?.trim();
  return {
    rawUrl: rawUrl.href,
    description: [photo.description, photo.alt_description].filter(Boolean).join(" "),
    altDescription: photo.alt_description?.trim() || undefined,
    width: photo.width ?? 0,
    height: photo.height ?? 0,
    downloadLocation: photo.links?.download_location,
    credit: name && profile ? { name, profile: profile.href } : undefined,
  };
}

export function readExplicitUnsplashPhotoIds(prompt: string): string[] {
  const mentions = /https:\/\/(?:www\.)?unsplash\.com\/photos\/([\w-]+)|\bunsplash(?:[ -]+(?:photo|foto|bild))?[ -]+id\s*[:=]?\s*[`"']?([\w-]{6,32})(?![\w-])/gi;
  return [...new Set(Array.from(prompt.matchAll(mentions), ([, slug, id]) => slug ? slug.slice(-11) : id))];
}

function apiOptions(accessKey: string, timeoutMs: number): RequestInit {
  return {
    headers: { Authorization: `Client-ID ${accessKey}`, "Accept-Version": "v1" },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  };
}

async function requestPhotos(
  path: string,
  accessKey: string,
  select: (data: unknown) => Array<PhotoResponse | null>,
): Promise<PhotoResult> {
  if (!accessKey) return { photos: [], failReason: "missing_key" };
  try {
    const res = await fetch(`https://api.unsplash.com${path}`, apiOptions(accessKey, 8_000));
    if (!res.ok) {
      if (res.status === 429 || (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0"))
        return { photos: [], failReason: "rate_limited" };
      if (res.status === 401 || res.status === 403)
        return { photos: [], failReason: "invalid_key_or_unauthorized" };
      return { photos: [], failReason: "network_or_provider_error" };
    }
    const photos = select(await res.json()).flatMap((data) => parsePhoto(data) ?? []);
    return photos.length ? { photos } : { photos, failReason: "no_results" };
  } catch (error) {
    const timedOut = error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "TimeoutError");
    return { photos: [], failReason: timedOut ? "timeout" : "network_or_provider_error" };
  }
}

export function searchUnsplash(
  query: string,
  accessKey: string,
  orientation: Orientation,
  limit = 1,
): Promise<PhotoResult> {
  if (!query.trim()) return Promise.resolve({ photos: [], failReason: "empty_query" });
  const filter = limit === 1 ? "" : "&content_filter=high";
  return requestPhotos(
    `/search/photos?query=${encodeURIComponent(query)}&per_page=${limit}&orientation=${orientation}${filter}`,
    accessKey,
    (data) => (data as { results?: PhotoResponse[] } | null)?.results?.slice(0, limit) ?? [],
  );
}

export async function lookupUnsplashPhoto(id: string | undefined, accessKey: string) {
  if (!id || !/^[\w-]{6,32}$/.test(id)) return null;
  const { photos } = await requestPhotos(`/photos/${id}`, accessKey, (data) => [data as PhotoResponse | null]);
  return photos[0] ?? null;
}

export function isUsableUnsplashPhoto(url: string): Promise<boolean> {
  const trusted = trustedUnsplashUrl(url, "images.unsplash.com");
  return trusted ? hasStockPhotoBytes(trusted) : Promise.resolve(false);
}

export function trackUnsplashDownload(downloadLocation: string, accessKey: string): void {
  const url = trustedUnsplashUrl(downloadLocation, "api.unsplash.com");
  if (!url || !/^\/photos\/[\w-]+\/download$/.test(url.pathname)) return;
  fetch(url.href, apiOptions(accessKey, 3_000)).catch(() => {});
}

export function buildUnsplashUrl(rawUrl: string, width: number, height?: number): string {
  const url = new URL(rawUrl);
  url.searchParams.set("w", String(width));
  if (height) url.searchParams.set("h", String(height));
  else url.searchParams.delete("h");
  url.searchParams.set("fit", height ? "crop" : "max");
  url.searchParams.set("q", "80");
  return url.href;
}
