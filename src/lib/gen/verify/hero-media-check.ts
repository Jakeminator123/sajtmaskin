import type { InitHeroChoice } from "@/lib/builder/init-build-choices";

type Placement = "before-title" | "after-title";
type Media = {
  kind: "image" | "video";
  url: string | null;
  documentOrder: Placement;
  visualOrder: Placement | null;
  width: number;
  height: number;
  duration: number | null;
  ready: boolean;
  failed: boolean;
  /** Video observations only. Older receipts have neither field. */
  controls?: boolean;
  playbackAdvanced?: boolean;
};

export const HERO_VIEWPORT_WIDTHS = { desktop: 1280, mobile: 375 } as const;

type Observation = {
  viewportWidth?: number;
  hero: "marked" | "semantic" | null;
  media: Media[];
  otherMedia: boolean;
  pageUrl: string;
};

type HeroViewportCheck = {
  status: "verified" | "mismatch" | "unverified";
  source: "desktop-browser" | "unavailable";
  reason: string;
  requested: { kind: InitHeroChoice["kind"]; url?: string; placement?: Placement };
  observed: Omit<Observation, "pageUrl"> | null;
};

type ViewportResult = Pick<HeroViewportCheck, "status" | "reason">;
export type HeroViewportStatuses = {
  desktop: HeroViewportCheck["status"];
  mobile: HeroViewportCheck["status"];
};

export type HeroMediaCheck = Omit<HeroViewportCheck, "source"> & {
  source: HeroViewportCheck["source"] | "responsive-browser";
  /** Desktop observation stays at observed for older consumers. */
  viewports?: {
    desktop: ViewportResult;
    mobile: ViewportResult & Pick<HeroViewportCheck, "observed">;
  };
};

/** Runs inside either customer viewport via Playwright. */
export async function observeHomepageHero(
  probe: boolean | { video: boolean; timeoutMs: number } = false,
): Promise<Observation> {
  const probeVideoPlayback = typeof probe === "boolean" ? probe : probe.video;
  const waitBudget =
    typeof probe === "boolean" ? 1800 : Math.min(1800, Math.max(0, probe.timeoutMs));
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")
        return false;
    }
    return true;
  };
  const main = document.querySelector("main, [role=main]") ?? document.body;
  const heading = [...main.querySelectorAll("h1")].find(
    (el) => visible(el) && el.textContent?.trim(),
  );
  const marker = heading?.closest("[data-sajtmaskin-hero]");
  const semantic = heading?.closest("section, header, #hero, .hero");
  const hero = marker && semantic && marker.contains(semantic) ? semantic : (marker ?? semantic);
  const result: Observation = {
    viewportWidth: window.innerWidth,
    hero: null,
    media: [],
    otherMedia: false,
    pageUrl: location.href,
  };
  if (!heading || !hero || !main.contains(hero)) return result;
  // A marker around the whole page is insufficient. A later content section
  // with its own heading could carry a gallery or another video.
  const enclosesAnotherSection = [...hero.querySelectorAll("section, article, aside, footer")].some(
    (el) => !el.contains(heading) && !!el.querySelector("h1, h2, h3"),
  );
  if (
    enclosesAnotherSection ||
    hero === document.body ||
    (hero === main && hero.querySelector("h2"))
  )
    return result;
  result.hero = marker ? "marked" : "semantic";
  const visibleMedia = [...hero.querySelectorAll("img, video")].filter(visible);
  const marked = visibleMedia.filter((el) => {
    const owner = el.closest("[data-sajtmaskin-hero-media]");
    return owner && hero.contains(owner);
  });
  const candidates = marked.length ? marked : visibleMedia;
  const video = candidates.find((el): el is HTMLVideoElement => el instanceof HTMLVideoElement);
  let playedSource: string | null = null;
  if (probeVideoPlayback && candidates.length === 1 && video?.controls && !video.error) {
    const wasPaused = video.paused;
    const originalTime = video.currentTime;
    const originalSrc = video.currentSrc;
    // A resolved play() alone is insufficient. Observe advancement on the same
    // selected resource while the player is actually playing or finishing.
    playedSource = await new Promise<string | null>((resolve) => {
      let baselineTime = originalTime;
      let baselineSrc = originalSrc;
      const finish = (src: string | null) => {
        clearTimeout(deadline);
        clearInterval(poll);
        resolve(src);
      };
      const sample = () => {
        const time = video.currentTime;
        const src = video.currentSrc;
        if (video.error) return finish(null);
        if (src !== baselineSrc || video.seeking || time < baselineTime) {
          baselineSrc = src;
          baselineTime = time;
          return;
        }
        const minimumAdvance =
          Number.isFinite(video.duration) && video.duration > 0
            ? Math.min(0.05, video.duration / 2)
            : 0.05;
        if (
          src &&
          time - baselineTime >= minimumAdvance &&
          (!video.paused || video.ended) &&
          video.played.length > 0
        )
          return finish(src);
      };
      const poll = setInterval(sample, 75);
      const deadline = setTimeout(() => finish(null), waitBudget);
      if (wasPaused) {
        try {
          void video.play().then(sample, () => finish(null));
        } catch {
          finish(null);
        }
      }
    });
    if (wasPaused) {
      video.pause();
      if (video.seekable.length && video.currentSrc === originalSrc)
        video.currentTime = originalTime;
    }
  } else if (video && video.readyState < 1 && !video.error) {
    // Observe an in-flight load without starting or replacing customer playback.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        video.removeEventListener("loadedmetadata", done);
        video.removeEventListener("error", done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(1000, waitBudget));
      video.addEventListener("loadedmetadata", done, { once: true });
      video.addEventListener("error", done, { once: true });
    });
  }
  const headingRect = heading.getBoundingClientRect();
  result.media = candidates.slice(0, 2).map((el) => {
    const rect = el.getBoundingClientRect();
    const documentOrder =
      el.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING
        ? "before-title"
        : "after-title";
    const visualOrder =
      rect.bottom <= headingRect.top + 1
        ? "before-title"
        : rect.top >= headingRect.bottom - 1
          ? "after-title"
          : null;
    if (el instanceof HTMLVideoElement) {
      return {
        kind: "video",
        url: el.currentSrc || null,
        documentOrder,
        visualOrder,
        width: el.videoWidth,
        height: el.videoHeight,
        duration: Number.isFinite(el.duration) ? el.duration : null,
        ready:
          el.readyState >= 1 &&
          el.videoWidth > 0 &&
          el.videoHeight > 0 &&
          Number.isFinite(el.duration) &&
          el.duration > 0,
        failed: !!el.error,
        controls: el.controls,
        playbackAdvanced: playedSource !== null && playedSource === el.currentSrc,
      };
    }
    const img = el as HTMLImageElement;
    return {
      kind: "image",
      url: img.currentSrc || null,
      documentOrder,
      visualOrder,
      width: img.naturalWidth,
      height: img.naturalHeight,
      duration: null,
      ready: img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
      failed: img.complete && !img.naturalWidth && !!img.currentSrc,
    };
  });
  result.otherMedia =
    visibleMedia.length > candidates.length ||
    [hero, ...hero.querySelectorAll("*")].some(
      (el) =>
        visible(el) &&
        (el.matches("iframe, canvas, object, embed, svg image, svg[role=img]") ||
          (el.matches("svg") &&
            el.getBoundingClientRect().width >= 64 &&
            el.getBoundingClientRect().height >= 64) ||
          [null, "::before", "::after"].some((pseudo) => {
            const style = getComputedStyle(el, pseudo);
            return (
              (!pseudo || (style.content !== "none" && style.content !== "normal")) &&
              /url\(/i.test(style.backgroundImage)
            );
          })),
    );
  return result;
}

function assetUrl(raw: string | null, preview: URL, chatId: string): URL | null {
  if (!raw) return null;
  try {
    let url = new URL(raw, preview);
    const prefix = "/" + encodeURIComponent(chatId);
    if (url.origin === preview.origin && url.pathname.startsWith(prefix + "/")) {
      url.pathname = url.pathname.slice(prefix.length);
    }
    if (url.origin === preview.origin && url.pathname === "/_next/image") {
      const asset = url.searchParams.get("url");
      if (!asset) return null;
      url = new URL(asset, preview);
      if (url.origin === preview.origin && url.pathname.startsWith(prefix + "/"))
        url.pathname = url.pathname.slice(prefix.length);
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** Source URLs are compared in full; persisted paths omit query values and fragments. */
export function evaluateHeroMedia(
  choice: InitHeroChoice,
  observation: Observation | null,
  previewUrl: string,
  chatId: string,
): HeroViewportCheck {
  const preview = new URL(URL.canParse(previewUrl) ? previewUrl : "https://preview.invalid");
  const expected = choice.kind === "none" ? null : assetUrl(choice.url, preview, chatId);
  const display = (url: URL | null) =>
    url ? (url.origin === preview.origin ? "" : url.origin) + url.pathname : null;
  const requested =
    choice.kind === "none"
      ? { kind: choice.kind }
      : { kind: choice.kind, placement: choice.placement, url: display(expected) ?? "" };
  const result: HeroViewportCheck = {
    status: "unverified",
    source: "unavailable",
    reason: "browser_not_run",
    requested,
    observed: null,
  };
  if (!observation) return result;
  result.source = "desktop-browser";
  const page = new URL(observation.pageUrl);
  const home = page.pathname.replace(/\/$/, "");
  if (
    page.origin !== preview.origin ||
    (home !== "" && home !== "/" + encodeURIComponent(chatId))
  ) {
    return { ...result, reason: "not_homepage" };
  }
  const { hero, otherMedia, media } = observation;
  result.observed = {
    viewportWidth: observation.viewportWidth,
    hero,
    otherMedia,
    media: media.map((el) => ({ ...el, url: display(assetUrl(el.url, preview, chatId)) })),
  };
  if (!hero) return { ...result, reason: "hero_not_identified" };
  if (choice.kind === "none") {
    return media.length || otherMedia
      ? { ...result, status: "mismatch", reason: "unexpected_media" }
      : { ...result, status: "verified", reason: "text_only" };
  }
  if (!media.length || media.length > 1) {
    return {
      ...result,
      status: "mismatch",
      reason: media.length ? "multiple_media" : "missing_media",
    };
  }
  const item = media[0];
  if (item.kind !== choice.kind) return { ...result, status: "mismatch", reason: "wrong_kind" };
  if (item.kind === "video" && item.controls === false) {
    return { ...result, status: "mismatch", reason: "controls_missing" };
  }
  if (item.failed)
    return item.kind === "video"
      ? { ...result, reason: "playback_unverified" }
      : { ...result, status: "mismatch", reason: "media_failed" };
  if (!item.ready || !item.url || !expected) return { ...result, reason: "metadata_unavailable" };
  if (assetUrl(item.url, preview, chatId)?.href !== expected.href)
    return { ...result, status: "mismatch", reason: "wrong_url" };
  if (item.documentOrder !== choice.placement || item.visualOrder !== choice.placement) {
    return { ...result, status: "mismatch", reason: "wrong_placement" };
  }
  if (item.kind === "video" && (item.controls !== true || item.playbackAdvanced !== true)) {
    return { ...result, reason: "playback_unverified" };
  }
  return { ...result, status: "verified", reason: "matched" };
}

/** Preserve a confirmed deviation even if the other viewport could not be read. */
export function combineHeroViewports(
  desktop: HeroViewportCheck,
  mobile: HeroViewportCheck,
): HeroMediaCheck {
  const atWidth = (view: HeroViewportCheck, width: number): HeroViewportCheck =>
    view.observed && view.observed.viewportWidth !== width
      ? { ...view, status: "unverified", reason: "viewport_unconfirmed" }
      : view;
  desktop = atWidth(desktop, HERO_VIEWPORT_WIDTHS.desktop);
  mobile = atWidth(mobile, HERO_VIEWPORT_WIDTHS.mobile);
  const decisive =
    [desktop, mobile].find((view) => view.status === "mismatch") ??
    [desktop, mobile].find((view) => view.status === "unverified") ??
    desktop;
  return {
    ...desktop,
    source: desktop.observed || mobile.observed ? "responsive-browser" : "unavailable",
    status: decisive.status,
    reason: decisive.reason,
    viewports: {
      desktop: { status: desktop.status, reason: desktop.reason },
      mobile: { status: mobile.status, reason: mobile.reason, observed: mobile.observed },
    },
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readViewport(
  status: unknown,
  observation: unknown,
  kind: unknown,
  expectedWidth?: number,
): HeroViewportCheck["status"] {
  const view = record(observation);
  if (!view || (view.hero !== "marked" && view.hero !== "semantic")) return "unverified";
  if (expectedWidth !== undefined && view.viewportWidth !== expectedWidth) return "unverified";
  if (status === "mismatch") return "mismatch";
  if (status !== "verified" || !Array.isArray(view.media)) return "unverified";
  if (kind === "none")
    return !view.media.length && view.otherMedia === false ? "verified" : "unverified";
  const media = view.media.length === 1 ? record(view.media[0]) : null;
  if (!media || media.kind !== kind) return "unverified";
  if (kind === "image") return "verified";
  return kind === "video" && media.controls === true && media.playbackAdvanced === true
    ? "verified"
    : "unverified";
}

type HeroLogRow =
  { category?: string | null; meta?: Record<string, unknown> | null } | null | undefined;

/** A legacy desktop observation can still explain a deviation, but has no mobile evidence. */
export function readHeroMediaViewports(
  row: HeroLogRow,
  revision: string | null,
): HeroViewportStatuses | undefined {
  if (!revision || row?.meta?.attestedFilesRevision !== revision) return undefined;
  const check = record(row.meta.heroMediaCheck);
  if (!check) return undefined;
  const kind = record(check.requested)?.kind;
  if (check.source === "desktop-browser" && row.category === "product_postcheck.summary") {
    return { desktop: readViewport(check.status, check.observed, kind), mobile: "unverified" };
  }
  if (
    check.source !== "responsive-browser" ||
    (row.category !== "product_postcheck.summary" && row.category !== "product_postcheck.skipped")
  )
    return undefined;
  const views = record(check.viewports);
  const mobile = record(views?.mobile);
  return {
    desktop: readViewport(
      record(views?.desktop)?.status,
      check.observed,
      kind,
      HERO_VIEWPORT_WIDTHS.desktop,
    ),
    mobile: readViewport(mobile?.status, mobile?.observed, kind, HERO_VIEWPORT_WIDTHS.mobile),
  };
}

export function readHeroMediaStatus(
  row: HeroLogRow,
  revision: string | null,
): HeroMediaCheck["status"] {
  const views = readHeroMediaViewports(row, revision);
  if (views?.desktop === "mismatch" || views?.mobile === "mismatch") return "mismatch";
  return row?.category === "product_postcheck.summary" &&
    record(row.meta?.heroMediaCheck)?.status === "verified" &&
    views?.desktop === "verified" &&
    views.mobile === "verified"
    ? "verified"
    : "unverified";
}
