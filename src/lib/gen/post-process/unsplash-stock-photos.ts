import { chooseUnsplashOrientation } from "@/lib/images/unsplash-query-fallback";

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
    width: photo.width ?? 0,
    height: photo.height ?? 0,
    downloadLocation: photo.links?.download_location,
    credit: name && profile ? { name, profile: profile.href } : undefined,
  };
}

export function readExplicitUnsplashPhotoId(prompt: string): string | undefined {
  const canonical = prompt.match(/https:\/\/(?:www\.)?unsplash\.com\/photos\/([\w-]+)/i)?.[1];
  if (canonical) return canonical.length > 11 ? canonical.slice(-11) : canonical;
  return prompt.match(/\bunsplash(?:[ -]+(?:photo|foto|bild))?[ -]+id\s*[:=]?\s*[`"']?([\w-]{6,32})(?![\w-])/i)?.[1];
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
      if (res.status === 401 || res.status === 403)
        return { photos: [], failReason: "invalid_key_or_unauthorized" };
      if (res.status === 429) return { photos: [], failReason: "rate_limited" };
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

export async function isUsableUnsplashPhoto(url: string): Promise<boolean> {
  if (!trustedUnsplashUrl(url, "images.unsplash.com")) return false;
  try {
    const response = await fetch(url, {
      headers: { Range: "bytes=0-63" },
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok || !response.body || !/^image\//i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return false;
    }
    const stream = response.body.getReader();
    const signature = new Uint8Array(12);
    try {
      let offset = 0;
      while (offset < signature.length) {
        const { done, value } = await stream.read();
        if (done) return false;
        const bytes = value.subarray(0, signature.length - offset);
        signature.set(bytes, offset);
        offset += bytes.length;
      }
    } finally {
      await stream.cancel();
    }
    const bytes = Buffer.from(signature);
    return bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("ascii")) ||
      (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") ||
      bytes.subarray(4, 12).toString("ascii") === "ftypavif";
  } catch {
    return false;
  }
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
