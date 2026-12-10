import { NextResponse } from "next/server";
import type { Page } from "playwright-core";
import { applyCaptureRequestGate, assertFinalUrlAllowed, launchCaptureBrowser } from "@/lib/capture/browser";
import { assertPreviewUrlAllowed, isAllowedCaptureUrl } from "@/lib/capture/preview-allowlist";
import { getLiveReviewRunForVersion } from "@/lib/db/services/live-review-runs";
import { getActivePreviewSessionAsync } from "@/lib/gen/preview/session-store";
import { hostResolvesToPrivate, isDisallowedHost } from "@/lib/ssrf-guard";
import { getEngineVersionForChatByIdForRequest } from "@/lib/tenant";
import {
  normalizePageViewRoute,
  PAGE_VIEW_IMAGE_MAX_CHARS,
  PAGE_VIEW_MAX_IMAGES,
  PAGE_VIEW_NOT_RUNNING_NOTE,
  PAGE_VIEW_VIEWPORTS,
  pageViewportLabel,
  pageViewRouteOf,
  pageViewRoutesFromFilesJson,
  pageViewUrl,
  parsePageViewport,
  planPageViewParts,
  type PageViewImage,
  type PageViewRequest,
} from "./page-view";
import { hostedMediaUrl } from "./source-page";

/**
 * ALINABILD: bilderna av en sida, för `/api/inspector-capture` i läget `page`.
 * Bara den rutten startar Chromium; chattens funktion importerar aldrig den här filen.
 */

const NAVIGATION_TIMEOUT_MS = 12_000;
const NETWORK_IDLE_TIMEOUT_MS = 4_000;
const SCREENSHOT_TIMEOUT_MS = 10_000;
const SCROLL_SETTLE_MS = 120;
/** Rullningen som väcker innehåll som tonas in först när det syns. */
const SCROLL_STEPS_MAX = 12;
const JPEG_QUALITIES = [70, 50] as const;

export interface PageViewOutcome {
  images: PageViewImage[];
  note: string;
}

interface PageViewVersion {
  id: string;
  files_json?: string | null;
  files_revision?: string | null;
}

/** Efterkontrollens sparade bild av första skärmen, om den är färsk och gäller samma version, revision och sida. */
async function postcheckFirstScreen(chatId: string, version: PageViewVersion, request: PageViewRequest): Promise<string | null> {
  const row = await getLiveReviewRunForVersion(version.id).catch(() => null);
  if (!row || row.chatId !== chatId || row.versionId !== version.id) return null;
  if (!version.files_revision || row.filesRevision !== version.files_revision) return null;
  if (!(row.expiresAt instanceof Date) || row.expiresAt.getTime() <= Date.now()) return null;
  const route = (row.result as { pilot?: { route?: unknown } } | null)?.pilot?.route ?? "/";
  if (route !== request.route) return null;
  return hostedMediaUrl(request.viewport === "mobile" ? row.mobileUrl : row.desktopUrl);
}

async function screenshotPart(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<string | null> {
  for (const quality of JPEG_QUALITIES) {
    const buffer = await page.screenshot({
      type: "jpeg", quality, fullPage: true, clip, timeout: SCREENSHOT_TIMEOUT_MS, caret: "initial",
    });
    const url = `data:image/jpeg;base64,${buffer.toString("base64")}`;
    if (url.length <= PAGE_VIEW_IMAGE_MAX_CHARS) return url;
  }
  return null;
}

async function capturePage(input: {
  previewUrl: string;
  url: string;
  request: PageViewRequest;
  startY: number;
  maxParts: number;
}): Promise<{ images: PageViewImage[]; pageHeight: number; covered: number } | null> {
  const viewport = PAGE_VIEW_VIEWPORTS[input.request.viewport];
  const browser = await launchCaptureBrowser();
  try {
    const page = await browser.newPage({
      viewport, deviceScaleFactor: 1, reducedMotion: "reduce", serviceWorkers: "block",
      ...(input.request.viewport === "mobile" ? { isMobile: true, hasTouch: true } : {}),
    });
    await applyCaptureRequestGate(page);
    await page.goto(input.url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS });
    await page.waitForLoadState("networkidle", { timeout: NETWORK_IDLE_TIMEOUT_MS }).catch(() => undefined);
    // Slutadressen ska vara samma sida i samma förhandsvisning, aldrig en annan värd eller sida.
    assertFinalUrlAllowed(page.url(), (finalUrl) => isAllowedCaptureUrl(finalUrl, "Sidbild"), "Sidbild");
    if (pageViewRouteOf(input.previewUrl, page.url()) !== input.request.route) return null;

    const measure = () => page.evaluate(() => Math.max(
      document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0,
    ));
    let pageHeight = await measure();
    for (let step = 1; step <= SCROLL_STEPS_MAX && step * viewport.height < pageHeight; step += 1) {
      await page.evaluate((y) => window.scrollTo(0, y), step * viewport.height).catch(() => undefined);
      await page.waitForTimeout(SCROLL_SETTLE_MS).catch(() => undefined);
    }
    await page.evaluate((y) => window.scrollTo(0, y), 0).catch(() => undefined);
    pageHeight = Math.max(pageHeight, await measure().catch(() => pageHeight));

    const plan = planPageViewParts(pageHeight, input.startY, input.maxParts);
    const images: PageViewImage[] = [];
    for (const [index, part] of plan.parts.entries()) {
      const url = await screenshotPart(page, { x: 0, y: part.y, width: viewport.width, height: part.height });
      if (!url) break;
      images.push({
        label: `Del ${index + 1} av ${plan.parts.length}: ${part.y}–${part.y + part.height} px från sidans topp (${pageViewportLabel(input.request.viewport)}).`,
        url,
      });
    }
    // Byttes sidan under bildtagningen hör bilderna inte till den begärda sidan.
    if (pageViewRouteOf(input.previewUrl, page.url()) !== input.request.route) return null;
    return { images, pageHeight, covered: images.length ? plan.parts[images.length - 1].y + plan.parts[images.length - 1].height : input.startY };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/**
 * Bilderna av en sida i den ägarverifierade versionen. Anroparen har redan
 * kontrollerat ägarskapet; här krävs att sidan finns i versionens filer och att
 * förhandsvisningen kör just den versionen. Allt som inte går blir ett besked.
 */
export async function resolveOpenClawPageView(input: {
  chatId: string;
  version: PageViewVersion;
  request: PageViewRequest;
}): Promise<PageViewOutcome> {
  const { chatId, version, request } = input;
  const routes = pageViewRoutesFromFilesJson(version.files_json);
  if (!routes.includes(request.route)) {
    return {
      images: [],
      note: `Ingen bild: sidan ${request.route} finns inte i den här versionen. Sidor som finns: ${routes.join(", ") || "inga"}.`,
    };
  }

  const viewport = PAGE_VIEW_VIEWPORTS[request.viewport];
  const images: PageViewImage[] = [];
  const firstScreen = await postcheckFirstScreen(chatId, version, request);
  if (firstScreen) {
    images.push({
      label: `Första skärmen (0–${viewport.height} px, ${pageViewportLabel(request.viewport)}), sparad av efterkontrollen för samma version.`,
      url: firstScreen,
    });
  }
  const withoutPreview = (reason: string): PageViewOutcome => ({
    images,
    note: images.length ? `${reason.replace(/^Ingen bild:/, "Ingen ny bild:")} Bara efterkontrollens bild av första skärmen finns.` : reason,
  });

  const session = await getActivePreviewSessionAsync(chatId).catch(() => null);
  if (!session || session.versionId !== version.id ||
      (session.filesRevision && version.files_revision && session.filesRevision !== version.files_revision)) {
    return withoutPreview(PAGE_VIEW_NOT_RUNNING_NOTE);
  }
  const url = pageViewUrl(session.previewUrl, request.route);
  const target = url ? URL.parse(url) : null;
  if (!target || !assertPreviewUrlAllowed(target, "Sidbild").ok ||
      isDisallowedHost(target.hostname) || (await hostResolvesToPrivate(target.hostname))) {
    return withoutPreview("Ingen bild: förhandsvisningens adress är inte tillåten för bildtagning.");
  }

  let captured: Awaited<ReturnType<typeof capturePage>>;
  try {
    captured = await capturePage({
      previewUrl: session.previewUrl, url: target.href, request,
      startY: firstScreen ? viewport.height : 0, maxParts: PAGE_VIEW_MAX_IMAGES - images.length,
    });
  } catch (error) {
    console.warn("[page-view] capture failed:", error instanceof Error ? error.message.slice(0, 200) : error);
    return withoutPreview("Ingen bild: förhandsvisningen svarade inte (den kan sova). Säg det till kunden.");
  }
  if (!captured) return withoutPreview("Ingen bild: förhandsvisningen visade en annan sida än den begärda.");

  images.push(...captured.images);
  const whole = captured.covered >= captured.pageHeight;
  return {
    images,
    note: whole
      ? `Bilderna visar hela sidan ${request.route} (${captured.pageHeight} px hög), uppifrån och ner.`
      : `Bilderna visar ${captured.covered} av ${captured.pageHeight} px av sidan ${request.route}, uppifrån. Resten nedanför syns inte.`,
  };
}

/** `/api/inspector-capture` med `mode: "page"`: inloggningen är redan kontrollerad av rutten. */
export async function respondWithPageView(request: Request, body: Record<string, unknown>): Promise<Response> {
  const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
  const versionId = typeof body.versionId === "string" ? body.versionId.trim() : "";
  const route = normalizePageViewRoute(body.route);
  const viewport = parsePageViewport(body.viewport);
  if (!chatId || !versionId || !route || !viewport) {
    return NextResponse.json({ success: false, error: "Ogiltig sidbild: kräver chatId, versionId, route och viewport." }, { status: 400 });
  }
  const owned = await getEngineVersionForChatByIdForRequest(request, chatId, versionId).catch(() => null);
  if (!owned) return NextResponse.json({ success: false, error: "Versionen finns inte." }, { status: 404 });
  const outcome = await resolveOpenClawPageView({ chatId, version: owned.version, request: { route, viewport } });
  return NextResponse.json({ success: true, route, viewport, ...outcome });
}
