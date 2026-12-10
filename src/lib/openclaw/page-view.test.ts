import { afterEach, describe, expect, it, vi } from "vitest";

const { launchCaptureBrowser, applyCaptureRequestGate, getSession, getReview, assertPreviewUrlAllowed, hostResolvesToPrivate, getOwnedVersion } = vi.hoisted(() => ({
  launchCaptureBrowser: vi.fn(), applyCaptureRequestGate: vi.fn(), getSession: vi.fn(), getReview: vi.fn(),
  assertPreviewUrlAllowed: vi.fn(), hostResolvesToPrivate: vi.fn(), getOwnedVersion: vi.fn(),
}));
vi.mock("@/lib/tenant", () => ({ getEngineVersionForChatByIdForRequest: getOwnedVersion }));
vi.mock("@/lib/capture/browser", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/capture/browser")>()), launchCaptureBrowser, applyCaptureRequestGate,
}));
vi.mock("@/lib/capture/preview-allowlist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/capture/preview-allowlist")>()),
  assertPreviewUrlAllowed,
  isAllowedCaptureUrl: (url: URL) => url.hostname === "chat-own.preview.example",
}));
vi.mock("@/lib/ssrf-guard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ssrf-guard")>()), hostResolvesToPrivate,
}));
vi.mock("@/lib/gen/preview/session-store", () => ({ getActivePreviewSessionAsync: getSession }));
vi.mock("@/lib/db/services/live-review-runs", () => ({ getLiveReviewRunForVersion: getReview }));

import { parseOpenClawMessage } from "./text-field-actions";
import {
  buildPageViewContextLine,
  buildPageViewTurn,
  PAGE_VIEW_MAX_IMAGES,
  PAGE_VIEW_PART_MAX_HEIGHT,
  PAGE_VIEW_TURN_PREFIX,
  pageViewRoutesFromFilesJson,
  planPageViewParts,
} from "./page-view";
import { resolveOpenClawPageView, respondWithPageView } from "./page-view.server";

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

function liveSession(changes: Record<string, unknown> = {}) {
  getSession.mockResolvedValue({
    previewSessionId: "ps-1", lifecycleToken: "lt-1", versionId: "version-own", filesRevision: "rev-current",
    previewUrl: "https://chat-own.preview.example/", ...changes,
  });
  assertPreviewUrlAllowed.mockReturnValue({ ok: true });
  hostResolvesToPrivate.mockResolvedValue(false);
}

/** A fake Chromium page whose document is `height` CSS pixels tall. */
function fakeBrowser(height: number, finalUrl?: (url: string) => string) {
  let current = "";
  const page = {
    goto: vi.fn(async (url: string) => { current = finalUrl ? finalUrl(url) : url; return { ok: () => true }; }),
    waitForLoadState: vi.fn(async () => undefined),
    waitForTimeout: vi.fn(async () => undefined),
    evaluate: vi.fn(async (_fn: unknown, arg?: unknown) => arg === undefined ? height : undefined),
    screenshot: vi.fn(async (_options: unknown) => Buffer.from("jpeg-bytes")),
    url: () => current,
  };
  const browser = { newPage: vi.fn(async () => page), close: vi.fn(async () => undefined) };
  launchCaptureBrowser.mockResolvedValue(browser);
  return { page, browser };
}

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

  it("never photographs a preview address outside the allowlist", async () => {
    liveSession({ previewUrl: "https://169.254.169.254/" });
    assertPreviewUrlAllowed.mockReturnValue({ ok: false, status: 403, error: "nej" });
    getReview.mockResolvedValue(null);
    fakeBrowser(1_000);
    const view = await resolveOpenClawPageView({ chatId: "chat-own", version: VERSION, request: { route: "/", viewport: "desktop" } });
    expect(view.images).toEqual([]);
    expect(launchCaptureBrowser).not.toHaveBeenCalled();
  });
});
