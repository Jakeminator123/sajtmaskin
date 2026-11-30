import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  combineHeroViewports,
  evaluateHeroMedia,
  observeHomepageHero,
  readHeroMediaStatus,
  readHeroMediaViewports,
} from "./hero-media-check";

const src = "https://files.example/test.mp4?signature=private";
const videoOrder = { kind: "video", url: src, placement: "after-title" } as const;
const preview = location.origin + "/chat-1";
const markup = (hero: string) =>
  "<main><section data-sajtmaskin-hero>" +
  hero +
  "</section><section><h2>Galleri</h2><video></video></section></main>";

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const top = Number(this.getAttribute("data-top") || 0);
    const left = Number(this.getAttribute("data-left") || 0);
    const width = Number(this.getAttribute("data-width") || 320);
    const height = Number(this.getAttribute("data-height") || 40);
    return { left, right: left + width, top, bottom: top + height, width, height } as DOMRect;
  });
  const original = window.getComputedStyle.bind(window);
  vi.stubGlobal("getComputedStyle", (el: Element, pseudo?: string) =>
    pseudo ? { backgroundImage: "none" } : original(el),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function mediaFacts(el: Element, facts: Record<string, unknown>) {
  for (const [key, value] of Object.entries(facts))
    Object.defineProperty(el, key, { value, configurable: true });
}
function loadedVideo(url = src) {
  const video = document.querySelector("video")!;
  mediaFacts(video, {
    currentSrc: url,
    videoWidth: 640,
    videoHeight: 360,
    duration: 2,
    readyState: 2,
    play: vi.fn(async () => {
      mediaFacts(video, { paused: false, currentTime: 0.1, played: { length: 1 } });
    }),
    pause: vi.fn(() => {
      mediaFacts(video, { paused: true });
    }),
  });
  return video;
}

describe("homepage hero receipt", () => {
  it("reads the video's intrinsic metadata, full source identity and actual placement", async () => {
    document.body.innerHTML = markup('<h1>Start</h1><video controls data-top="80"></video>');
    const video = loadedVideo();
    const observation = await observeHomepageHero(true);
    expect(video.play).toHaveBeenCalledOnce();
    expect(video.pause).toHaveBeenCalledOnce();
    const result = evaluateHeroMedia(videoOrder, observation, preview, "chat-1");
    expect(result).toMatchObject({
      status: "verified",
      source: "desktop-browser",
      observed: {
        hero: "marked",
        media: [
          {
            kind: "video",
            width: 640,
            height: 360,
            duration: 2,
            controls: true,
            playbackAdvanced: true,
            documentOrder: "after-title",
            visualOrder: "after-title",
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain("signature");
    expect(
      evaluateHeroMedia(
        { ...videoOrder, url: src.replace("private", "other") },
        observation,
        preview,
        "chat-1",
      ).reason,
    ).toBe("wrong_url");
    expect(
      evaluateHeroMedia(
        { ...videoOrder, url: src.replace("files.example", "other.example") },
        observation,
        preview,
        "chat-1",
      ).reason,
    ).toBe("wrong_url");
  });
  it("rejects metadata-only video without visitor controls, even if it declares autoplay", async () => {
    for (const attribute of ["", "autoplay"]) {
      document.body.innerHTML = markup(
        "<h1>Start</h1><video " + attribute + ' data-top="80"></video>',
      );
      const video = loadedVideo();
      const result = evaluateHeroMedia(
        videoOrder,
        await observeHomepageHero(true),
        preview,
        "chat-1",
      );
      expect(result).toMatchObject({ status: "mismatch", reason: "controls_missing" });
      expect(video.play).not.toHaveBeenCalled();
    }
  });
  it("keeps denied, stalled and immediately frozen playback unverified", async () => {
    vi.useFakeTimers();
    try {
      for (const play of [
        () => Promise.reject(new DOMException("Not allowed", "NotAllowedError")),
        () => Promise.resolve(),
        async () => {
          mediaFacts(document.querySelector("video")!, {
            paused: false,
            currentTime: 0.001,
            played: { length: 1 },
          });
        },
      ]) {
        document.body.innerHTML = markup('<h1>Start</h1><video controls data-top="80"></video>');
        const video = loadedVideo();
        mediaFacts(video, { play });
        const pending = observeHomepageHero(true);
        await vi.runAllTimersAsync();
        expect(evaluateHeroMedia(videoOrder, await pending, preview, "chat-1")).toMatchObject({
          status: "unverified",
          reason: "playback_unverified",
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it("checks the explicitly designated hero media instead of an incidental thumbnail", async () => {
    document.body.innerHTML = markup(
      '<h1>Start</h1><img alt="Profil"><figure data-sajtmaskin-hero-media><video controls data-top="80"></video></figure>',
    );
    loadedVideo();
    const observed = await observeHomepageHero(true);
    expect(evaluateHeroMedia(videoOrder, observed, preview, "chat-1")).toMatchObject({
      status: "verified",
      observed: { otherMedia: true },
    });
    expect(evaluateHeroMedia({ kind: "none" }, observed, preview, "chat-1").status).toBe(
      "mismatch",
    );
  });
  it("does not borrow a video from another section or infer delivery from the order", async () => {
    document.body.innerHTML = markup("<h1>Start</h1>");
    const observation = await observeHomepageHero();
    expect(evaluateHeroMedia(videoOrder, observation, preview, "chat-1").reason).toBe(
      "missing_media",
    );
    expect(evaluateHeroMedia({ kind: "none" }, observation, preview, "chat-1").status).toBe(
      "verified",
    );
    expect(evaluateHeroMedia(videoOrder, null, preview, "chat-1")).toMatchObject({
      status: "unverified",
      source: "unavailable",
      observed: null,
    });
  });
  it("requires a credible H1 scope on the homepage, and observes CSS imagery for a text-only order", async () => {
    document.body.innerHTML = "<main><h1>Root</h1><section><video></video></section></main>";
    expect(
      evaluateHeroMedia({ kind: "none" }, await observeHomepageHero(), preview, "chat-1").reason,
    ).toBe("hero_not_identified");
    document.body.innerHTML =
      '<main><section style="background-image:url(/bg.jpg)"><h1>Root</h1></section></main>';
    const observed = await observeHomepageHero();
    expect(evaluateHeroMedia({ kind: "none" }, observed, preview, "chat-1").reason).toBe(
      "unexpected_media",
    );
    expect(
      evaluateHeroMedia(
        { kind: "none" },
        { ...observed, pageUrl: preview + "/about" },
        preview,
        "chat-1",
      ).reason,
    ).toBe("not_homepage");
  });
  it("does not accept a page-wide marker around a different section's video", async () => {
    document.body.innerHTML =
      '<main data-sajtmaskin-hero><h1>Start</h1><section><h2>Galleri</h2><video data-top="100"></video></section></main>';
    loadedVideo();
    expect(
      evaluateHeroMedia(videoOrder, await observeHomepageHero(), preview, "chat-1").status,
    ).toBe("unverified");
  });
  it("rejects CSS reversal and waits for real video metadata", async () => {
    document.body.innerHTML = markup('<h1 data-top="90">Start</h1><video controls></video>');
    const video = loadedVideo();
    expect(
      evaluateHeroMedia(videoOrder, await observeHomepageHero(), preview, "chat-1").reason,
    ).toBe("wrong_placement");
    mediaFacts(video, { duration: NaN });
    expect(
      evaluateHeroMedia(videoOrder, await observeHomepageHero(), preview, "chat-1").status,
    ).toBe("unverified");
  });
  it("distinguishes a broken image, a hidden image and a large inline hero illustration", async () => {
    document.body.innerHTML = markup('<h1>Start</h1><img alt="Kund" data-top="80">');
    const img = document.querySelector("img")!;
    mediaFacts(img, {
      complete: true,
      naturalWidth: 0,
      naturalHeight: 0,
      currentSrc: "https://files.example/a.png",
    });
    const order = {
      kind: "image",
      placement: "after-title",
      url: "https://files.example/a.png",
    } as const;
    expect(evaluateHeroMedia(order, await observeHomepageHero(), preview, "chat-1").reason).toBe(
      "media_failed",
    );
    expect(
      evaluateHeroMedia(videoOrder, await observeHomepageHero(), preview, "chat-1").reason,
    ).toBe("wrong_kind");
    img.style.display = "none";
    expect(
      evaluateHeroMedia({ kind: "none" }, await observeHomepageHero(), preview, "chat-1").status,
    ).toBe("verified");
    document.body.innerHTML = markup('<h1>Start</h1><svg role="img"><circle r="50" /></svg>');
    expect(
      evaluateHeroMedia({ kind: "none" }, await observeHomepageHero(), preview, "chat-1").reason,
    ).toBe("unexpected_media");
  });
  it("clips to the viewport and every clipping ancestor but allows document scrolling below the fold", async () => {
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("innerHeight", 667);
    Object.defineProperty(document, "scrollingElement", {
      configurable: true,
      value: document.documentElement,
    });
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 1600,
    });
    try {
      const url = "https://files.example/chosen.png";
      const choice = { kind: "image", placement: "after-title", url } as const;
      const check = async (imageRect: string, parentStyle: string, parentRect: string) => {
        document.body.innerHTML =
          '<main><section data-sajtmaskin-hero><h1>Kaf�</h1><div style="' +
          parentStyle +
          '" ' +
          parentRect +
          "><img data-sajtmaskin-hero-media " +
          imageRect +
          "></div></section></main>";
        mediaFacts(document.querySelector("img")!, {
          currentSrc: url,
          naturalWidth: 320,
          naturalHeight: 40,
          complete: true,
        });
        return evaluateHeroMedia(choice, await observeHomepageHero(), preview, "chat-1");
      };
      expect(
        (
          await check(
            'data-left="608" data-top="80"',
            "overflow:hidden",
            'data-left="8" data-width="359" data-height="150"',
          )
        ).reason,
      ).toBe("missing_media");
      expect((await check('data-left="608" data-top="80"', "", "")).reason).toBe("missing_media");
      expect((await check('data-top="130"', "overflow-y:hidden", 'data-height="100"')).reason).toBe(
        "missing_media",
      );
      expect(
        (
          await check(
            'data-left="210" data-top="80"',
            "overflow-x:hidden",
            'data-left="100" data-width="100"',
          )
        ).reason,
      ).toBe("missing_media");
      expect(
        await check(
          'data-left="180" data-top="900"',
          "overflow:hidden",
          'data-left="100" data-width="100" data-top="900" data-height="100"',
        ),
      ).toMatchObject({
        status: "verified",
        observed: { media: [{ visibleWidth: 20, visibleHeight: 40 }] },
      });
    } finally {
      Reflect.deleteProperty(document, "scrollingElement");
      Reflect.deleteProperty(document.documentElement, "scrollHeight");
    }
  });
  it("recognizes a loaded Next Image URL through the Fly base path", async () => {
    const image = "https://files.example/a.png";
    document.body.innerHTML = markup('<img alt="Kund"><h1 data-top="90">Start</h1>');
    mediaFacts(document.querySelector("img")!, {
      currentSrc: preview + "/_next/image?url=" + encodeURIComponent(image) + "&w=640&q=80",
      naturalWidth: 640,
      naturalHeight: 360,
      complete: true,
    });
    expect(
      evaluateHeroMedia(
        { kind: "image", placement: "before-title", url: image },
        await observeHomepageHero(),
        preview,
        "chat-1",
      ).status,
    ).toBe("verified");
  });
  it("requires native controls and playback evidence when reading a cached video success", () => {
    const row = (video: Record<string, unknown> | null) => ({
      category: "product_postcheck.summary",
      meta: {
        attestedFilesRevision: "rev",
        heroMediaCheck: {
          status: "verified",
          source: "desktop-browser",
          requested: { kind: "video" },
          observed: { hero: "marked", media: video ? [{ kind: "video", ...video }] : [] },
        },
      },
    });
    expect(readHeroMediaStatus(row({ ready: true, duration: 1.36 }), "rev")).toBe("unverified");
    expect(readHeroMediaStatus(row({ controls: true }), "rev")).toBe("unverified");
    expect(readHeroMediaStatus(row(null), "rev")).toBe("unverified");
    const legacy = row({ controls: true, playbackAdvanced: true });
    expect(readHeroMediaStatus(legacy, "rev")).toBe("unverified");
    expect(readHeroMediaViewports(legacy, "rev")).toEqual({
      desktop: "unverified",
      mobile: "unverified",
    });
  });
  it("requires independent responsive playback and retains an observed mismatch against an unavailable viewport", async () => {
    document.body.innerHTML = markup('<h1>Start</h1><video controls data-top="80"></video>');
    loadedVideo();
    const desktop = evaluateHeroMedia(
      videoOrder,
      await observeHomepageHero(true),
      preview,
      "chat-1",
    );
    document.body.innerHTML = markup('<video controls></video><h1 data-top="80">Start</h1>');
    loadedVideo();
    const reversed = evaluateHeroMedia(
      videoOrder,
      await observeHomepageHero(true),
      preview,
      "chat-1",
    );
    const missing = evaluateHeroMedia(videoOrder, null, preview, "chat-1");
    const sized = (view: typeof desktop, viewportWidth: number) => ({
      ...view,
      observed: view.observed && { ...view.observed, viewportWidth },
    });
    expect(combineHeroViewports(sized(desktop, 1280), sized(desktop, 1280)).status).toBe(
      "unverified",
    );
    for (const [left, right, expected] of [
      [desktop, desktop, "verified"],
      [desktop, reversed, "mismatch"],
      [reversed, desktop, "mismatch"],
      [missing, reversed, "mismatch"],
      [reversed, missing, "mismatch"],
      [missing, desktop, "unverified"],
    ] as const) {
      const check = combineHeroViewports(sized(left, 1280), sized(right, 375));
      const row = {
        category: "product_postcheck.summary",
        meta: { attestedFilesRevision: "rev", heroMediaCheck: check },
      };
      expect(check.status).toBe(expected);
      expect(readHeroMediaStatus(row, "rev")).toBe(expected);
      expect(readHeroMediaViewports(row, "rev")).toEqual({
        desktop: left.status,
        mobile: right.status,
      });
      expect(readHeroMediaStatus(row, "stale")).toBe("unverified");
      expect(readHeroMediaStatus({ ...row, category: "product_postcheck.skipped" }, "rev")).toBe(
        expected === "mismatch" ? "mismatch" : "unverified",
      );
    }
    const checked = combineHeroViewports(sized(desktop, 1280), sized(desktop, 375));
    const mobile = checked.viewports!.mobile;
    const olderMobile = {
      ...mobile.observed,
      media: mobile.observed!.media.map(
        ({ visibleWidth: _width, visibleHeight: _height, ...rest }) => rest,
      ),
    };
    const previous = {
      ...checked,
      viewports: { ...checked.viewports, mobile: { ...mobile, observed: olderMobile } },
    };
    expect(
      readHeroMediaStatus(
        {
          category: "product_postcheck.summary",
          meta: { attestedFilesRevision: "rev", heroMediaCheck: previous },
        },
        "rev",
      ),
    ).toBe("unverified");
    const tampered = {
      ...checked,
      viewports: { ...checked.viewports, mobile: { ...mobile, observed: null } },
    };
    expect(
      readHeroMediaStatus(
        {
          category: "product_postcheck.summary",
          meta: { attestedFilesRevision: "rev", heroMediaCheck: tampered },
        },
        "rev",
      ),
    ).toBe("unverified");
  });
  it("only presents an observed verdict for the attested file revision", () => {
    const summary = {
      category: "product_postcheck.summary",
      meta: {
        attestedFilesRevision: "rev-1",
        heroMediaCheck: {
          source: "desktop-browser",
          status: "verified",
          observed: { hero: "marked", media: [] },
        },
      },
    };
    expect(readHeroMediaStatus(summary, "rev-1")).toBe("unverified");
    expect(readHeroMediaStatus(summary, "rev-2")).toBe("unverified");
    expect(
      readHeroMediaStatus({ ...summary, category: "product_postcheck.skipped" }, "rev-1"),
    ).toBe("unverified");
    expect(readHeroMediaStatus(null, "rev-1")).toBe("unverified");
  });
});
