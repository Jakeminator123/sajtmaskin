import type { Page } from "playwright-core";
import type { DesignPlan } from "@/lib/builder/design-plan";
import type { CustomerRenderPlan } from "./customer-render-evidence";
import { customerSiteRoute } from "./customer-render-browser";
import type { PilotTypography } from "./live-review-types";

/** Select one observable site-relative route for both pilot viewports. */
export function pilotReviewRoute(plan?: CustomerRenderPlan, design?: DesignPlan | null): string {
  const designRoute = design?.sectionDecisions.find((decision) =>
    decision.action === "change" && decision.route && !decision.route.includes("["))?.route;
  const route = plan?.controlRoute ?? plan?.motion?.route ?? designRoute ??
    plan?.checks.find((check) => check.routes.length === 1)?.routes[0] ?? "/";
  return route.length > 1 && route.endsWith("/") && !route.endsWith("//") ? route.slice(0, -1) : route;
}

/**
 * Capture only after the actual route is visible, styles and fonts have
 * loaded, and the images in this viewport have settled. A timeout or failed
 * image leaves the viewport unobserved (the routine postcheck still runs).
 */
export async function waitForPilotView(page: Page, input: {
  previewUrl: string;
  route: string;
  deadlineAt: number;
}): Promise<boolean> {
  const deadlineAt = Math.min(input.deadlineAt, Date.now() + 7_500);
  const remaining = () => deadlineAt - Date.now();
  if (remaining() <= 0) return false;
  try {
    await page.waitForLoadState("load", { timeout: remaining() });
    if (remaining() <= 0 || customerSiteRoute(input.previewUrl, page.url()) !== input.route) return false;
    await page.waitForFunction(() => {
      if (document.readyState !== "complete") return false;
      const body = document.body;
      if (!body?.innerText.trim() || body.getBoundingClientRect().height <= 0) return false;
      for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
        if (!link.disabled && (!link.media || matchMedia(link.media).matches) && !link.sheet) return false;
      }
      for (const image of document.images) {
        const { top, bottom, left, right, width, height } = image.getBoundingClientRect();
        if (!width || !height || bottom <= 0 || right <= 0 || top >= innerHeight || left >= innerWidth) continue;
        const style = getComputedStyle(image);
        if (style.visibility !== "visible" || style.opacity === "0") continue;
        if (!image.complete || image.naturalWidth === 0) return false;
      }
      return true;
    }, undefined, { timeout: remaining() });
    if (remaining() <= 0) return false;
    const assets = await page.evaluate(() => {
      const textWalker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const fontChecks = new Map<string, { font: string; label: string }>();
      for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
        const label = node.textContent?.trim();
        const element = node.parentElement;
        if (!label || !element || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        range.selectNodeContents(node);
        if (!Array.from(range.getClientRects()).some(({ top, bottom, left, right, width, height }) =>
          width > 0 && height > 0 && top < innerHeight && bottom > 0 && left < innerWidth && right > 0)) continue;
        const style = getComputedStyle(element);
        const family = style.fontFamily.match(/^(?:"[^"]+"|'[^']+'|[^,]+)/)?.[0];
        if (!family) return null;
        const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${family}`;
        if (!document.fonts.check(font, label)) fontChecks.set(font + "\n" + label, { font, label });
      }

      const urls = new Set<string>();
      for (const element of [document.documentElement, document.body, ...document.body.querySelectorAll("*")]) {
        if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const { top, bottom, left, right, width, height } = element.getBoundingClientRect();
        if (width <= 0 || height <= 0 || top >= innerHeight || bottom <= 0 || left >= innerWidth || right <= 0) continue;
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          if (style.display === "none" || style.visibility !== "visible" || style.opacity === "0" ||
            (pseudo && (style.content === "none" || style.content === "normal"))) continue;
          const background = style.backgroundImage;
          const candidates = Array.from(background.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^)]*))\s*\)/gi),
            ([, quoted, singleQuoted, unquoted]) => quoted || singleQuoted || unquoted.trim());
          if (background.includes("image-set(")) {
            // Only the browser-selected source applies at this viewport and DPR.
            const requested = candidates.filter((url) => performance.getEntriesByName(url, "resource").length > 0);
            if (!requested.length) return null;
            requested.forEach((url) => urls.add(url));
          } else {
            candidates.forEach((url) => urls.add(url));
          }
        }
      }
      return { fonts: [...fontChecks.values()], urls: [...urls] };
    });
    const timeout = remaining();
    if (!assets || timeout <= 0) return false;
    if (assets.fonts.length || assets.urls.length) {
      const ready = await page.evaluate(async ({ fonts, urls, timeoutMs }) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeoutResult = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
          const loaded = Promise.all([
            ...fonts.map(async ({ font, label }) => {
              await document.fonts.load(font, label);
              return document.fonts.check(font, label);
            }),
            ...urls.map(async (url) => {
              const image = new Image();
              image.src = url;
              await image.decode();
              return image.naturalWidth > 0;
            }),
          ]).then((verified) => verified.every(Boolean), () => false);
          return await Promise.race([loaded, timeoutResult]);
        } finally {
          clearTimeout(timer);
        }
      }, { ...assets, timeoutMs: timeout });
      if (!ready) return false;
    }
    return remaining() > 0 && customerSiteRoute(input.previewUrl, page.url()) === input.route;
  } catch {
    return false;
  }
}

const TYPOGRAPHY_SELECTOR = "header a, h1, h2, h3, main strong, main span";
type TypographySamples = NonNullable<PilotTypography["desktop"]>;

function readTypographyNodes(page: Page) {
  return page.evaluate((selector) => {
    const samples: Array<{ index: number; section: string; label: string; family: string; font: string }> = [];
    for (const [index, element] of Array.from(document.querySelectorAll<HTMLElement>(selector)).entries()) {
      if (samples.length >= 30) break;
      const style = getComputedStyle(element);
      if (!element.getClientRects().length || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const label = element.innerText.trim().replace(/\s+/g, " ").slice(0, 100);
      if (!label || ((element.tagName === "STRONG" || element.tagName === "SPAN") &&
        !/^(?:från\s+)?\d[\d\s.,]*\s*(?:kr|sek)\b/i.test(label))) continue;
      const group = element.closest("header,footer,section");
      const section = (group?.getAttribute("aria-label") || group?.querySelector("h1,h2,h3")?.textContent ||
        group?.id || group?.tagName || "main").trim().replace(/\s+/g, " ").slice(0, 100);
      const family = style.fontFamily.trim();
      if (!family || samples.some((sample) => sample.section === section && sample.label === label)) continue;
      const primaryFamily = family.match(/^(?:"[^"]+"|'[^']+'|[^,]+)/)?.[0];
      if (!primaryFamily) continue;
      const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${primaryFamily}`;
      if (!document.fonts.check(font, label)) continue;
      samples.push({ index, section, label, family: family.slice(0, 100), font });
    }
    return samples;
  }, TYPOGRAPHY_SELECTOR);
}

async function readRenderedTypography(page: Page): Promise<TypographySamples> {
  const samples = await readTypographyNodes(page);
  if (!samples.length) return [];
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("DOM.enable");
    await session.send("CSS.enable");
    const { root } = await session.send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await session.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: TYPOGRAPHY_SELECTOR });
    const measured = await Promise.all(samples.map(async ({ index, section, label, family }) => {
      const nodeId = nodeIds[index];
      const usage = nodeId ? await session.send("CSS.getPlatformFontsForNode", { nodeId }).catch(() => null) : null;
      const names = usage?.fonts.filter(({ glyphCount }) => glyphCount > 0)
        .map(({ postScriptName, familyName }) => (postScriptName || familyName).trim().slice(0, 100)).filter(Boolean);
      return { section, label, family, ...(names?.length ? { renderedFonts: [...new Set(names)].sort() } : {}) };
    }));
    // Keep an ordinal-to-node measurement only while the same sample set is mounted.
    const after = await readTypographyNodes(page);
    return JSON.stringify(after) === JSON.stringify(samples) ? measured : [];
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** CSS can keep the requested name while Chromium draws the text with a fallback. */
export async function collectPilotTypography(page: Page, deadlineAt = Infinity): Promise<TypographySamples> {
  const timeoutMs = Math.min(3_000, deadlineAt - Date.now());
  if (timeoutMs <= 0) return [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<TypographySamples>((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); });
    return await Promise.race([readRenderedTypography(page).catch(() => []), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function assessProtectedTypography(input: {
  designPlan?: DesignPlan | null;
  pilot: { route: string; typography?: PilotTypography };
  previous?: PilotTypography;
}): { verified: boolean; change?: { viewport: "desktop" | "mobile"; evidence: string } } {
  const normal = (value: string) => value.normalize("NFC").trim().toLowerCase();
  const rendered = (fonts?: readonly string[]) => [...new Set(fonts?.map(normal).filter(Boolean))].sort();
  const decisions = input.designPlan?.sectionDecisions.filter((decision) =>
    decision.aspect === "typography" && (!decision.route || decision.route === input.pilot.route)) ?? [];
  const changes = decisions.filter((decision) => decision.action === "change");
  let verified = true;
  for (const decision of decisions) {
    if (decision.action !== "preserve") continue;
    const section = decision.section ? normal(decision.section) : null;
    if (changes.some((change) => !change.section || normal(change.section) === section)) continue;
    const changedSections = new Set(changes.flatMap((change) => change.section ? [normal(change.section)] : []));
    for (const viewport of ["desktop", "mobile"] as const) {
      const protectedSamples = (input.previous?.[viewport] ?? []).filter((sample) =>
        section ? normal(sample.section) === section : !changedSections.has(normal(sample.section)));
      if (!protectedSamples.length) verified = false;
      for (const prior of protectedSamples) {
        const current = input.pilot.typography?.[viewport]?.find((sample) =>
          normal(sample.section) === normal(prior.section) && normal(sample.label) === normal(prior.label));
        const beforeFonts = rendered(prior.renderedFonts);
        const currentFonts = rendered(current?.renderedFonts);
        if (!current || !beforeFonts.length || !currentFonts.length) {
          verified = false;
          continue;
        }
        if (beforeFonts.join("\n") !== currentFonts.join("\n")) {
          return {
            verified: false,
            change: {
              viewport,
              evidence: `Renderade typsnitt för ${current.label} i ${current.section}: ${prior.renderedFonts?.join(", ")} → ${current.renderedFonts?.join(", ")}.`.slice(0, 400),
            },
          };
        }
      }
    }
  }
  return { verified };
}
