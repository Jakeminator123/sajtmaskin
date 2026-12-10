import { createRequire } from "node:module";
// jsdom is already a runtime dependency; this repo does not ship @types/jsdom.
// @ts-expect-error -- no declaration file for "jsdom"
import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

const {
  launchCaptureBrowser, applyCaptureRequestGate, getSession, getReview, assertPreviewUrlAllowed, isAllowedCaptureUrl,
  hostResolvesToPrivate, getOwnedVersion, getVerdict,
} = vi.hoisted(() => ({
  launchCaptureBrowser: vi.fn(), applyCaptureRequestGate: vi.fn(), getSession: vi.fn(), getReview: vi.fn(),
  assertPreviewUrlAllowed: vi.fn(), isAllowedCaptureUrl: vi.fn(), hostResolvesToPrivate: vi.fn(), getOwnedVersion: vi.fn(),
  getVerdict: vi.fn(),
}));
vi.mock("@/lib/tenant", () => ({ getEngineVersionForChatByIdForRequest: getOwnedVersion }));
vi.mock("@/lib/capture/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/capture/browser")>()), launchCaptureBrowser, applyCaptureRequestGate,
}));
vi.mock("@/lib/capture/preview-allowlist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/capture/preview-allowlist")>()),
  assertPreviewUrlAllowed,
  isAllowedCaptureUrl,
}));
vi.mock("@/lib/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ssrf-guard")>()), hostResolvesToPrivate,
}));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync: getSession }));
vi.mock("@/lib/gen/preview/preview-host-client", () => ({ fetchPreviewHostReadinessVerdict: getVerdict }));
vi.mock("@/lib/db/services/live-review-runs", () => ({ getLiveReviewRunForVersion: getReview }));

import { collectPreviewHostBootPageProbe } from "@/lib/capture/preview-boot-page";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { parseOpenClawMessage } from "./text-field-actions";
import {
  buildPageViewContextLine,
  buildPageViewTurn,
  PAGE_VIEW_IMAGE_MAX_CHARS,
  PAGE_VIEW_MAX_IMAGES,
  PAGE_VIEW_PART_MAX_HEIGHT,
  PAGE_VIEW_ROUTES_LISTED_MAX,
  PAGE_VIEW_TURN_PREFIX,
  pageViewImageUrl,
  pageViewRouteOf,
  pageViewRoutesFromFilesJson,
  pageViewRoutesFromPaths,
  parsePageViewTask,
  planPageViewParts,
} from "./page-view";
import { resolveOpenClawPageView, respondWithPageView } from "./page-view.server";

/** The preview host's own placeholder HTML, the exact bytes it answers with. */
const hostPlaceholder = createRequire(import.meta.url)("../../../preview-host/src/runtime/preview-placeholder-page.js") as {
  renderPreviewPlaceholderPage: (variant: "starting" | "recovering" | "error") => string;
};
const LIVE_PAGE = "<!doctype html><html lang=\"sv\"><head><title>Om oss</title></head><body><h1>Om oss</h1><p>Vi bakar bröd.</p></body></html>";

afterEach(() => vi.resetAllMocks());

const FILES = JSON.stringify([
  { path: "app/page.tsx", content: "" },
  { path: "app/om-oss/page.tsx", content: "" },
  { path: "app/(marknad)/kontakt/page.tsx", content: "" },
  { path: "app/blogg/[slug]/page.tsx", content: "" },
  { path: "components/hero.tsx", content: "" },
]);
const VERSION = { id: "version-own", files_json: FILES, files_revision: "rev-current" };
const POSTCHECK_DESKTOP = "https://files.public.blob.vercel-storage.com/review/desktop.jpg";

function liveSession(changes: Record<string, unknown> = {}, verdict: Record<string, unknown> | null = {}) {
  getSession.mockResolvedValue({
    previewSessionId: "ps-1", lifecycleToken: "lt-1", mutationRevision: 4, versionId: "version-own", filesRevision: "rev-current",
    previewUrl: "https://chat-own.preview.example/", ...changes,
  });
  getVerdict.mockResolvedValue(verdict === null ? null : {
    running: true, readinessState: "ready", httpReady: true, versionId: "version-own", hostStatus: "warm_project",
    previewUrl: null, ...verdict,
  });
  assertPreviewUrlAllowed.mockReturnValue({ ok: true });
  isAllowedCaptureUrl.mockImplementation((url: URL) => url.hostname === "chat-own.preview.example");
  hostResolvesToPrivate.mockResolvedValue(false);
}

/** Runs the app's own probe (serialized into Chromium in production) against real HTML. */
function probeDocument(html: string) {
  const dom = new JSDOM(html);
  const scope = globalThis as { document?: unknown };
  const previous = scope.document;
  scope.document = dom.window.document;
  try {
    return collectPreviewHostBootPageProbe();
  } finally {
    scope.document = previous;
    dom.window.close();
  }
}

/**
 * A fake Chromium page whose document is `height` CSS pixels tall. `finalUrl`
 * is where navigation ends; `html` is what the page shows at that address.
 */
function fakeBrowser(height: number, finalUrl?: (url: string) => string, html: (url: string) => string = () => LIVE_PAGE) {
  let current = "";
  const page = {
    goto: vi.fn(async (url: string, _options?: unknown) => { current = finalUrl ? finalUrl(url) : url; return { ok: () => true }; }),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    evaluate: vi.fn(async (fn: unknown, arg?: unknown) => {
      if (fn === collectPreviewHostBootPageProbe) return probeDocument(html(current));
      return arg === undefined ? height : undefined;
    }),
    screenshot: vi.fn(async (_options: unknown) => Buffer.from("jpeg-bytes")),
    url: () => current,
    setUrl: (url: string) => { current = url; },
  };
  const browser = { newPage: vi.fn(async () => page), close: vi.fn(async () => undefined) };
  launchCaptureBrowser.mockResolvedValue(browser);
  return { page, browser };
}

const ask = (route = "/om-oss", viewport: "desktop" | "mobile" = "desktop") =>
  resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route, viewport } });

describe("view_page action", () => {
  it("parses a page and a viewport, defaults to desktop and rejects addresses outside the site", () => {
    const block = (payload: object) => `Jag tittar.\n<openclaw-action>\n${JSON.stringify(payload)}\n</openclaw-action>`;
    expect(parseOpenClawMessage(block({ type: "view_page", route: "/om-oss/", viewport: "mobile" })).action)
      .toEqual({ type: "view_page", route: "/om-oss", viewport: "mobile" });
    expect(parseOpenClawMessage(block({ type: "view_page", route: "/" })).action)
      .toEqual({ type: "view_page", route: "/", viewport: "desktop" });
    for (const route of ["https://evil.example/", "//evil.example", "/../admin", "om-oss", "/a?x=1", "/a#b"]) {
      const parsed = parseOpenClawMessage(block({ type: "view_page", route }));
      expect(parsed.action, route).toBeNull();
      expect(parsed.actionError, route).toContain("sida");
    }
  });

  it("lists only the version's concrete pages, start page first, and says how to ask", () => {
    const routes = pageViewRoutesFromFilesJson(FILES);
    expect(routes).toEqual(["/", "/kontakt", "/om-oss"]);
    const line = buildPageViewContextLine(routes)!;
    expect(line).toContain("/, /kontakt, /om-oss");
    expect(line).toContain('"type":"view_page"');
    expect(line).toContain("mobile");
    expect(buildPageViewContextLine([])).toBeNull();
    expect(pageViewRoutesFromFilesJson("not json")).toEqual([]);
  });

  it("leaves private folders and files that only end in page out of the list (F7)", () => {
    expect(pageViewRoutesFromPaths([
      "app/page.tsx",
      "app/_privat/page.tsx",
      "app/om-oss/_utkast/page.tsx",
      "app/komponenter/homepage.tsx",
      "src/app/tjanster/frontpage.jsx",
      "app/kontakt/page.jsx",
    ])).toEqual(["/", "/kontakt"]);
  });

  it("names at most twelve pages in the context, while every page can still be asked for", async () => {
    const paths = ["app/page.tsx", ...Array.from({ length: 19 }, (_, index) => `app/sida-${String(index + 1).padStart(2, "0")}/page.tsx`)];
    const routes = pageViewRoutesFromPaths(paths);
    expect(routes).toHaveLength(20);
    const line = buildPageViewContextLine(routes)!;
    expect(PAGE_VIEW_ROUTES_LISTED_MAX).toBe(12);
    expect(line).toContain("/sida-11 + 8 till.");
    expect(line).not.toContain("/sida-12");
    expect(line.length).toBeLessThan(700);

    liveSession();
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const many = { ...VERSION, files_json: JSON.stringify(paths.map((path) => ({ path, content: "" }))) };
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: many, request: { route: "/sida-19", viewport: "desktop" } });
    expect(view.images).toHaveLength(1);
  });

  it("names the page and viewport in the internal turn", () => {
    const turn = buildPageViewTurn({ route: "/om-oss", viewport: "mobile" });
    expect(turn.startsWith(PAGE_VIEW_TURN_PREFIX)).toBe(true);
    expect(turn).toContain("/om-oss");
    expect(turn).toContain("mobil");
  });
});

describe("respondWithPageView (inspektörens rutt, läget page)", () => {
  const request = new Request("https://app.example/api/inspector-capture", { method: "POST" });
  const body = { mode: "page", chatId: "chat-own", versionId: "version-own", route: "/om-oss", viewport: "desktop" };

  it("refuses another customer's chat on the server before any preview lookup or browser", async () => {
    getOwnedVersion.mockResolvedValue(null);
    fakeBrowser(1_000);
    const response = await respondWithPageView(request, { ...body, chatId: "chat-other" });
    expect(response.status).toBe(404);
    expect(getOwnedVersion).toHaveBeenCalledWith(request, "chat-other", "version-own");
    expect(getSession).not.toHaveBeenCalled();
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("rejects a free address or an unknown viewport before the ownership check", async () => {
    for (const bad of [{ route: "https://evil.example/" }, { route: "//evil.example/x" }, { viewport: "tablet" }, { versionId: "" }]) {
      const response = await respondWithPageView(request, { ...body, ...bad });
      expect(response.status, JSON.stringify(bad)).toBe(400);
    }
    expect(getOwnedVersion).not.toHaveBeenCalled();
  });

  it("answers with the owned version's pictures", async () => {
    getOwnedVersion.mockResolvedValue({ version: VERSION });
    liveSession();
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const response = await respondWithPageView(request, body);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ success: true, route: "/om-oss", viewport: "desktop" });
    expect(data.images).toHaveLength(1);
    expect(data.note).toContain("hela sidan /om-oss");
  });
});

describe("chattens funktion bär ingen webbläsare", () => {
  it("låter bara inspektörens rutt nå bildtagningen", async () => {
    const { readFileSync } = await import("node:fs");
    const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, "utf8");
    for (const path of ["src/app/api/openclaw/chat/route.ts", "src/lib/openclaw/read-task.ts", "src/lib/openclaw/page-view.ts"]) {
      expect(read(path), path).not.toMatch(/["'][^"'\n]*(?:page-view\.server|@\/lib\/capture\/browser|playwright)[^"'\n]*["']/);
    }
    expect(read("src/app/api/inspector-capture/route.ts")).toContain("@/lib/openclaw/page-view.server");
    expect(read("next.config.ts")).not.toMatch(/"\/api\/openclaw\/chat": \[[^\]]*chromium/);
  });
});

describe("planPageViewParts", () => {
  it("covers a short page in one part and a long page in at most the capped number of parts", () => {
    expect(planPageViewParts(1_500, 0, 3)).toEqual({ parts: [{ y: 0, height: 1_500 }], covered: 1_500 });
    const long = planPageViewParts(50_000, 0, 3);
    expect(long.parts).toHaveLength(3);
    expect(long.parts.every((part) => part.height <= PAGE_VIEW_PART_MAX_HEIGHT)).toBe(true);
    expect(long.covered).toBe(3 * PAGE_VIEW_PART_MAX_HEIGHT);
    expect(planPageViewParts(900, 900, 2)).toEqual({ parts: [], covered: 900 });
    const rest = planPageViewParts(3_000, 900, 2);
    expect(rest.parts[0].y).toBe(900);
    expect(rest.covered).toBe(3_000);
  });
});

describe("resolveOpenClawPageView", () => {
  it("photographs the whole requested page of the chat's own running preview, desktop size", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page, browser } = fakeBrowser(4_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/om-oss", viewport: "desktop" } });
    expect(page.goto).toHaveBeenCalledWith("https://chat-own.preview.example/om-oss", expect.any(Object));
    expect(browser.newPage).toHaveBeenCalledWith(expect.objectContaining({ viewport: { width: 1280, height: 900 } }));
    expect(applyCaptureRequestGate).toHaveBeenCalledWith(page);
    expect(view.images).toHaveLength(2);
    expect(view.images.every((image) => image.url.startsWith("data:image/jpeg;base64,"))).toBe(true);
    const clips = page.screenshot.mock.calls.map(([options]) => (options as { clip: object; fullPage: boolean }));
    expect(clips.every((options) => options.fullPage)).toBe(true);
    expect(clips.map((options) => options.clip)).toEqual([
      { x: 0, y: 0, width: 1280, height: 2_000 }, { x: 0, y: 2_000, width: 1280, height: 2_000 },
    ]);
    expect(view.note).toContain("hela sidan");
    expect(browser.close).toHaveBeenCalled();
  });

  it("uses the mobile size only when asked", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { browser } = fakeBrowser(1_000);
    await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "mobile" } });
    expect(browser.newPage).toHaveBeenCalledWith(expect.objectContaining({ viewport: { width: 375, height: 667 } }));
  });

  it("refuses a page that is not in the version without starting a browser", async () => {
    liveSession();
    fakeBrowser(1_000);
    for (const route of ["/finns-inte", "/blogg/[slug]"]) {
      const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route, viewport: "desktop" } });
      expect(view.images).toEqual([]);
      expect(view.note).toContain("finns inte i den här versionen");
      expect(view.note).toContain("/om-oss");
    }
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("uses a fresh post-check picture of the same version first and photographs only the rest", async () => {
    liveSession();
    getReview.mockResolvedValue({
      chatId: "chat-own", versionId: "version-own", filesRevision: "rev-current",
      expiresAt: new Date(Date.now() + 60_000), desktopUrl: POSTCHECK_DESKTOP, mobileUrl: null, result: { status: "completed" },
    });
    const { page } = fakeBrowser(3_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(getReview).toHaveBeenCalledWith("version-own");
    expect(view.images[0]).toMatchObject({ url: POSTCHECK_DESKTOP });
    expect(view.images[0].label).toContain("efterkontrollen");
    expect(page.screenshot.mock.calls.map(([options]) => (options as { clip: { y: number } }).clip.y)).toEqual([900]);
    expect(view.images).toHaveLength(2);
  });

  it.each([
    ["an older revision", { filesRevision: "rev-old" }],
    ["another chat", { chatId: "chat-other" }],
    ["an expired picture", { expiresAt: new Date(0) }],
    ["another page", { result: { status: "completed", pilot: { route: "/om-oss" } } }],
    ["a foreign address", { desktopUrl: "https://untrusted.example.org/desktop.jpg" }],
  ])("does not use a post-check picture from %s", async (_case, changes) => {
    liveSession();
    getReview.mockResolvedValue({
      chatId: "chat-own", versionId: "version-own", filesRevision: "rev-current",
      expiresAt: new Date(Date.now() + 60_000), desktopUrl: POSTCHECK_DESKTOP, mobileUrl: null, result: { status: "completed" },
      ...changes,
    });
    const { page } = fakeBrowser(1_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(view.images.map((image) => image.url)).not.toContain(POSTCHECK_DESKTOP);
    expect(view.images.map((image) => image.url)).not.toContain("https://untrusted.example.org/desktop.jpg");
    expect((page.screenshot.mock.calls[0][0] as { clip: { y: number } }).clip.y).toBe(0);
  });

  it("caps the number of pictures and says how much of a long page is shown", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(40_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(view.images).toHaveLength(PAGE_VIEW_MAX_IMAGES);
    for (const [options] of page.screenshot.mock.calls) {
      const { clip } = options as { clip: { width: number; height: number } };
      expect(clip.width).toBe(1280);
      expect(clip.height).toBeLessThanOrEqual(PAGE_VIEW_PART_MAX_HEIGHT);
    }
    expect(view.note).toContain(`${3 * PAGE_VIEW_PART_MAX_HEIGHT} av 40000`);
  });

  it.each([
    ["no preview session", null],
    ["a preview of another version", { versionId: "version-other" }],
    ["a preview of another revision", { filesRevision: "rev-old" }],
  ])("tells her the preview is not running for %s, without a browser or an error", async (_case, session) => {
    if (session === null) getSession.mockResolvedValue(null);
    else liveSession(session);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(view.images).toEqual([]);
    expect(view.note).toContain("Ingen bild: förhandsvisningen är inte igång");
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("turns a preview that does not answer into the same message", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page, browser } = fakeBrowser(1_000);
    page.goto.mockRejectedValue(new Error("Timeout 12000ms exceeded"));
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(view.images).toEqual([]);
    expect(view.note).toContain("Ingen bild");
    expect(browser.close).toHaveBeenCalled();
  });

  it("discards the pictures when the preview ends somewhere else than the requested page", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000, () => "https://chat-own.preview.example/kontakt");
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/om-oss", viewport: "desktop" } });
    expect(view.images).toEqual([]);
    expect(page.screenshot).not.toHaveBeenCalled();
  });

});

/**
 * F1: each security check has a test that only that check can fail. The input
 * passes every other check, so removing the one under test turns it red.
 */
describe("resolveOpenClawPageView: one test per security check", () => {
  it("the preview-address allowlist alone stops a public host outside the list", async () => {
    // Public name, resolves publicly, not a blocked host: only the allowlist says no.
    liveSession({ previewUrl: "https://other-preview.example.net/" });
    assertPreviewUrlAllowed.mockReturnValue({ ok: false, status: 403, error: "nej" });
    isAllowedCaptureUrl.mockReturnValue(true);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(assertPreviewUrlAllowed).toHaveBeenCalledWith(new URL("https://other-preview.example.net/om-oss"), "Sidbild");
    expect(view.images).toEqual([]);
    expect(view.note).toContain("inte tillåten");
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("isDisallowedHost alone stops a loopback address the allowlist would accept", async () => {
    liveSession({ previewUrl: "https://127.0.0.1/" });
    isAllowedCaptureUrl.mockReturnValue(true);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(view.images).toEqual([]);
    expect(view.note).toContain("inte tillåten");
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("hostResolvesToPrivate alone stops a public name that resolves to a private address", async () => {
    liveSession({ previewUrl: "https://rebind.example.net/" });
    isAllowedCaptureUrl.mockReturnValue(true);
    hostResolvesToPrivate.mockResolvedValue(true);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(hostResolvesToPrivate).toHaveBeenCalledWith("rebind.example.net");
    expect(view.images).toEqual([]);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it("the final-address allowlist alone stops a page that ends outside the list", async () => {
    // Same origin and page, so the route checks pass; only the final allowlist says no.
    liveSession();
    isAllowedCaptureUrl.mockReturnValue(false);
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000);
    const view = await ask();
    expect(isAllowedCaptureUrl).toHaveBeenCalledWith(new URL("https://chat-own.preview.example/om-oss"), "Sidbild");
    expect(view.images).toEqual([]);
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it("follows no HTTP redirect to another host", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000, () => "https://evil.example/om-oss");
    const view = await ask();
    expect(view.images).toEqual([]);
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it("the origin comparison alone tells another host's page from the preview's", () => {
    expect(pageViewRouteOf("https://chat-own.preview.example/", "https://chat-own.preview.example/om-oss")).toBe("/om-oss");
    expect(pageViewRouteOf("https://chat-own.preview.example/", "https://evil.example/om-oss")).toBeNull();
    expect(pageViewRouteOf("https://chat-own.preview.example/", "http://chat-own.preview.example/om-oss")).toBeNull();
  });

  it("the chat prefix alone keeps another chat on a shared host apart (equally long real ids)", () => {
    // Shared host mode: `<origin>/<chatId>`, and real chat ids are 36-character UUIDs.
    const own = "3f2b9c1e-8a4d-4f6b-9c2e-1d7a5b3c9e01";
    const other = "7c1d4e2f-5b6a-4c8d-8e9f-0a1b2c3d4e5f";
    expect(own).toHaveLength(36);
    expect(other).toHaveLength(own.length);
    const base = `https://preview-host.example/${own}/`;
    expect(pageViewRouteOf(base, `https://preview-host.example/${own}/om-oss`)).toBe("/om-oss");
    expect(pageViewRouteOf(base, `https://preview-host.example/${own}`)).toBe("/");
    expect(pageViewRouteOf(base, `https://preview-host.example/${other}/om-oss`)).toBeNull();
    expect(pageViewRouteOf(base, `https://preview-host.example/${other}`)).toBeNull();
  });

  it("sends no picture when the page ends on another chat's path on the same shared host", async () => {
    const own = "3f2b9c1e-8a4d-4f6b-9c2e-1d7a5b3c9e01";
    const other = "7c1d4e2f-5b6a-4c8d-8e9f-0a1b2c3d4e5f";
    liveSession({ previewUrl: `https://chat-own.preview.example/${own}/` });
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000, () => `https://chat-own.preview.example/${other}/om-oss`);
    const view = await ask();
    expect(page.goto).toHaveBeenCalledWith(`https://chat-own.preview.example/${own}/om-oss`, expect.any(Object));
    expect(view.images).toEqual([]);
    expect(page.screenshot).not.toHaveBeenCalled();
  });

  it("compares the page exactly, never by prefix (G3)", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const ended = fakeBrowser(1_000, () => "https://chat-own.preview.example/om-oss").page;
    const asked = await ask("/");
    expect(ended.screenshot).not.toHaveBeenCalled();
    expect(asked.images).toEqual([]);
    expect(asked.note).toContain("annan sida");

    const during = fakeBrowser(4_000).page;
    during.screenshot.mockImplementationOnce(async () => {
      during.setUrl("https://chat-own.preview.example/om-oss");
      return Buffer.from("jpeg-bytes");
    });
    const view = await ask("/");
    expect(during.screenshot).toHaveBeenCalled();
    expect(view.images).toEqual([]);

    // A page whose name is the start of another page's name: /om is not /om-oss.
    const shared = { ...VERSION, files_json: JSON.stringify([{ path: "app/om/page.tsx" }, { path: "app/om-oss/page.tsx" }]) };
    const prefixed = fakeBrowser(1_000, () => "https://chat-own.preview.example/om-oss").page;
    const om = await resolveOpenClawPageView({ chatId: "chat-own", version: shared, request: { route: "/om", viewport: "desktop" } });
    expect(prefixed.screenshot).not.toHaveBeenCalled();
    expect(om.images).toEqual([]);
  });

  it("checks the address that is actually opened when the host names another URL than the session (G2)", async () => {
    // The host's own answer gives the URL; the stored session still has the old form.
    liveSession({ previewUrl: "https://chat-own.preview.example/" }, { previewUrl: "https://elsewhere.example.net/" });
    assertPreviewUrlAllowed.mockImplementation((url: URL) =>
      url.hostname === "chat-own.preview.example" ? { ok: true } : { ok: false, status: 403, error: "nej" });
    isAllowedCaptureUrl.mockReturnValue(true);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(assertPreviewUrlAllowed).toHaveBeenCalledWith(new URL("https://elsewhere.example.net/om-oss"), "Sidbild");
    expect(view.images).toEqual([]);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();

    // And the host's URL is the one that is opened when it is allowed.
    liveSession({ previewUrl: "https://chat-own.preview.example/" }, { previewUrl: "https://chat-own.preview.example/v2/" });
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000);
    await ask();
    expect(page.goto).toHaveBeenCalledWith("https://chat-own.preview.example/v2/om-oss", expect.any(Object));
  });

  it("the second route check alone discards pictures when the page navigates during the capture", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(4_000);
    page.screenshot.mockImplementationOnce(async () => {
      page.setUrl("https://chat-own.preview.example/kontakt");
      return Buffer.from("jpeg-bytes");
    });
    const view = await ask();
    expect(page.screenshot).toHaveBeenCalled();
    expect(view.images).toEqual([]);
    expect(view.note).toContain("annan sida");
  });

  it("discards pictures when the page navigates to another host during the capture", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(4_000);
    page.screenshot.mockImplementationOnce(async () => {
      page.setUrl("https://evil.example/om-oss");
      return Buffer.from("jpeg-bytes");
    });
    const view = await ask();
    expect(view.images).toEqual([]);
  });

  it("gives navigation at most 12 seconds", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000);
    await ask();
    expect(page.goto).toHaveBeenCalledWith("https://chat-own.preview.example/om-oss", expect.objectContaining({ timeout: 12_000 }));
  });

  it("sends no picture over the size cap, and keeps the smaller second quality", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    const tooBig = Buffer.alloc(Math.ceil(PAGE_VIEW_IMAGE_MAX_CHARS * 0.8));
    const { page } = fakeBrowser(1_000);
    page.screenshot.mockResolvedValue(tooBig);
    const view = await ask();
    expect(page.screenshot).toHaveBeenCalledTimes(2);
    expect(view.images).toEqual([]);
    expect(view.note).toContain("för tung");

    const second = fakeBrowser(1_000).page;
    second.screenshot.mockResolvedValueOnce(tooBig).mockResolvedValueOnce(Buffer.from("small"));
    const smaller = await ask();
    expect(smaller.images).toHaveLength(1);
    expect(smaller.images[0].url.length).toBeLessThanOrEqual(PAGE_VIEW_IMAGE_MAX_CHARS);
    expect((second.screenshot.mock.calls[1][0] as { quality: number }).quality).toBe(50);
  });
});

/** F2: the host's placeholder never becomes a picture, and a sleeping preview is a message. */
describe("resolveOpenClawPageView: a preview that is not ready", () => {
  it.each([
    ["the host cannot be asked", null],
    ["the runtime is stopped (idle or hidden tab)", { running: false, readinessState: null, httpReady: null, hostStatus: "hibernated" }],
    ["the runtime is still starting after a build", { running: true, readinessState: "starting", httpReady: false }],
    ["the boot failed", { running: false, readinessState: "failed", httpReady: false }],
  ])("asks the host first and photographs nothing when %s", async (_case, verdict) => {
    liveSession({}, verdict);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(getVerdict).toHaveBeenCalledWith("ps-1", { expectedVersionId: "version-own", expectedLifecycleToken: "lt-1" });
    expect(view.images).toEqual([]);
    expect(view.note).toContain("Ingen bild: förhandsvisningen är inte igång");
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it.each([
    ["the process is not running", { running: false, readinessState: "ready", httpReady: true }],
    ["readiness is not ready", { running: true, readinessState: "starting", httpReady: true }],
    ["the page does not answer over HTTP", { running: true, readinessState: "ready", httpReady: false }],
  ])("each readiness condition alone stops the capture: %s (G4)", async (_case, verdict) => {
    liveSession({}, verdict);
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(view.images).toEqual([]);
    expect(view.note).toContain("Ingen bild: förhandsvisningen är inte igång");
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });

  it.each(["starting", "recovering", "error"] as const)(
    "never photographs the host's real %s placeholder, even when the status said ready",
    async (variant) => {
      liveSession();
      getReview.mockResolvedValue(null);
      const { page, browser } = fakeBrowser(1_000, undefined, () => hostPlaceholder.renderPreviewPlaceholderPage(variant));
      const view = await ask();
      expect(view.images).toEqual([]);
      expect(view.note).toContain("Ingen bild: förhandsvisningen är inte igång");
      expect(page.screenshot).not.toHaveBeenCalled();
      expect(browser.close).toHaveBeenCalled();
    },
  );

  it("discards the pictures when the page turns into the placeholder during the capture", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    let placeholder = false;
    const { page } = fakeBrowser(1_000, undefined, () => placeholder ? hostPlaceholder.renderPreviewPlaceholderPage("recovering") : LIVE_PAGE);
    page.screenshot.mockImplementationOnce(async () => { placeholder = true; return Buffer.from("jpeg-bytes"); });
    const view = await ask();
    expect(page.screenshot).toHaveBeenCalled();
    expect(view.images).toEqual([]);
    expect(view.note).toContain("inte igång");
  });

  it("photographs a live page of the same session", async () => {
    liveSession();
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await ask();
    expect(view.images).toHaveLength(1);
  });
});

/** F4: the version is checked again after the capture, like the inspector's old path. */
describe("resolveOpenClawPageView: the preview changes version during the capture", () => {
  it.each([
    ["another version", { versionId: "version-new" }],
    ["another revision", { filesRevision: "rev-new" }],
    ["another session", { previewSessionId: "ps-2" }],
    ["a new lifecycle", { lifecycleToken: "lt-2" }],
    ["a patched file set", { mutationRevision: 5 }],
    ["no session", null],
  ])("sends no picture when the preview moved to %s", async (_case, after) => {
    liveSession();
    const before = await getSession();
    getSession.mockReset();
    getSession.mockResolvedValueOnce(before).mockResolvedValueOnce(after === null ? null : { ...before, ...after });
    getReview.mockResolvedValue(null);
    const { page } = fakeBrowser(1_000);
    const view = await ask();
    expect(page.screenshot).toHaveBeenCalled();
    expect(getSession).toHaveBeenCalledTimes(2);
    expect(view.images).toEqual([]);
    expect(view.note).toContain("bytte version");
  });
});

/** G5: the server checks the size of the client's pictures again before the model sees them. */
describe("serverns bytetak för klientens bilder", () => {
  it("refuses a data URL over the cap and accepts one at the cap", () => {
    const prefix = "data:image/jpeg;base64,";
    const atCap = prefix + "A".repeat(PAGE_VIEW_IMAGE_MAX_CHARS - prefix.length);
    const overCap = prefix + "A".repeat(PAGE_VIEW_IMAGE_MAX_CHARS - prefix.length + 4);
    expect(atCap).toHaveLength(PAGE_VIEW_IMAGE_MAX_CHARS);
    expect(pageViewImageUrl(atCap)).toBe(atCap);
    expect(pageViewImageUrl(overCap)).toBeNull();
    expect(parsePageViewTask({ route: "/", viewport: "desktop", images: [{ label: "Del 1", url: overCap }], note: "" })).toBeNull();
    expect(parsePageViewTask({ route: "/", viewport: "desktop", images: [{ label: "Del 1", url: atCap }], note: "" })?.images)
      .toHaveLength(1);
  });
});

/** F6: Alina's own page pictures have their own hourly bucket. */
describe("sidbildens hastighetstak", () => {
  it("is separate from the customer's read-task bucket, which is unchanged", () => {
    expect(RATE_LIMITS["openclaw:page-view"]).toEqual({ maxRequests: 20, windowMs: 60 * 60 * 1000 });
    expect(RATE_LIMITS["openclaw:read-task"]).toEqual({ maxRequests: 6, windowMs: 60 * 60 * 1000 });
  });
});
