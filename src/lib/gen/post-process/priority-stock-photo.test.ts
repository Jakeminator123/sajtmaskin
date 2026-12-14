// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LEGACY_STOCK_PHOTO_FALLBACK, STOCK_PHOTO_FALLBACK, withCurrentStockPhotoFallback } from "./priority-stock-photo";

const svgOf = (dataUrl: string) => decodeURIComponent(dataUrl.slice("data:image/svg+xml,".length));

// Omtag of pilot 2 (G1, 2026-12-14): the open lightbox showed the fallback at 80×50 px.
describe("STOCK_PHOTO_FALLBACK", () => {
  it("has a size of its own in the viewBox's 16:10, so a `w-auto` image is not the browser's small default", () => {
    const root = /^<svg [^>]*>/.exec(svgOf(STOCK_PHOTO_FALLBACK))![0];
    expect(root).toContain('width="1200"');
    expect(root).toContain('height="750"');
    expect(root).toContain('viewBox="0 0 640 400"');
    expect(1200 / 750).toBe(640 / 400);
    // Still a crop in a CSS background or an object-cover frame.
    expect(root).toContain('preserveAspectRatio="xMidYMid slice"');
  });

  it("stays a data URL a CSS `url(\"…\")` and a JSX string can carry as it is", () => {
    expect(STOCK_PHOTO_FALLBACK).toMatch(/^data:image\/svg\+xml,[^"'\\\s()]+$/);
  });

  it("is the same picture as before, only with the size", () => {
    expect(svgOf(STOCK_PHOTO_FALLBACK).replace(' width="1200" height="750"', "")).toBe(svgOf(LEGACY_STOCK_PHOTO_FALLBACK));
  });
});

describe("withCurrentStockPhotoFallback", () => {
  it("turns every saved old fallback into the current one, and is idempotent", () => {
    const saved = `const items = [{ src: "${LEGACY_STOCK_PHOTO_FALLBACK}" }];\nconst bg = { backgroundImage: 'url("${LEGACY_STOCK_PHOTO_FALLBACK}")' };`;
    const current = withCurrentStockPhotoFallback(saved);
    expect(current).not.toContain(LEGACY_STOCK_PHOTO_FALLBACK);
    expect(current.split(STOCK_PHOTO_FALLBACK)).toHaveLength(3);
    expect(withCurrentStockPhotoFallback(current)).toBe(current);
    expect(withCurrentStockPhotoFallback("no fallback here")).toBe("no fallback here");
  });
});
