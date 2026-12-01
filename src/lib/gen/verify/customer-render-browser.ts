import type { Browser, Page } from "playwright-core";

import { emailLiterals } from "@/lib/builder/customer-contact-order";
import { applyCaptureRequestGate } from "@/lib/capture/browser";
import { observeCustomerRender, type CustomerRenderObservation, type CustomerRenderPlan } from "./customer-render-evidence";

export function customerSiteRoute(previewUrl: string, pageUrl: string): string | null {
  const base = new URL(previewUrl);
  const target = new URL(pageUrl);
  if (base.origin !== target.origin) return null;
  const prefix = base.pathname.replace(/\/$/, "");
  const path = target.pathname.replace(/\/$/, "");
  if (prefix && path !== prefix && !path.startsWith(prefix + "/")) return null;
  return decodeURI(path.slice(prefix.length)) || "/";
}

export function customerRouteUrl(previewUrl: string, path: string): string | null {
  if (!/^\/(?:[\p{L}\d][\p{L}\d/_-]*)?$/u.test(path) || path.includes("//")) return null;
  const target = new URL(previewUrl);
  if (path !== "/") target.pathname = target.pathname.replace(/\/$/, "") + path;
  target.search = "";
  target.hash = "";
  return target.href;
}

export async function collectCustomerRenderObservation(input: {
  page: Page;
  previewUrl: string;
  expectedRoute: string;
  viewport: CustomerRenderObservation["viewport"];
  plan: CustomerRenderPlan;
  hasErrorOverlay: () => boolean;
}): Promise<CustomerRenderObservation | null> {
  const { page, previewUrl, expectedRoute, viewport, plan } = input;
  try {
    if (customerSiteRoute(previewUrl, page.url()) !== expectedRoute ||
        await page.evaluate(input.hasErrorOverlay)) return null;
    const visible = await page.evaluate(() => {
      const geometry = new WeakMap<HTMLElement, { style: CSSStyleDeclaration; bounds: DOMRect }>();
      const metrics = (element: HTMLElement) => {
        const cached = geometry.get(element);
        if (cached) return cached;
        const entry = { style: getComputedStyle(element), bounds: element.getBoundingClientRect() };
        geometry.set(element, entry);
        return entry;
      };
      const clippedToZero = (style: CSSStyleDeclaration, bounds: DOMRect): boolean => {
        const rectangle = style.clip.match(/^rect\(([^)]+)\)$/)?.[1]?.split(/[,\s]+/).map(parseFloat);
        if ((style.position === "absolute" || style.position === "fixed") && rectangle?.length === 4 &&
            (rectangle[1] <= rectangle[3] || rectangle[2] <= rectangle[0])) return true;
        const inset = style.clipPath.match(/^inset\(([^)]+)\)$/)?.[1]?.split(/\s+round\s+/)[0].split(/\s+/);
        if (!inset?.length || inset.length > 4) return /^circle\(0(?:%|px)(?:[ )])/.test(style.clipPath);
        const [top, right = top, bottom = top, left = right] = inset;
        const length = (value: string, dimension: number) => value.endsWith("%")
          ? parseFloat(value) * dimension / 100 : /^(?:-?\d+(?:\.\d+)?px|0)$/.test(value) ? parseFloat(value) : NaN;
        return length(left, bounds.width) + length(right, bounds.width) >= bounds.width ||
          length(top, bounds.height) + length(bottom, bounds.height) >= bounds.height;
      };
      const shown = (element: HTMLElement, rects: DOMRect[] = Array.from(element.getClientRects())): boolean => {
        const clips: Array<{ bounds: DOMRect; horizontal: boolean; vertical: boolean }> = [];
        for (let node: HTMLElement | null = element; node; node = node.parentElement) {
          const { style, bounds } = metrics(node);
          if (style.display === "none" || style.visibility !== "visible" ||
              style.opacity === "0" || node.hidden || node.inert || node.getAttribute("aria-hidden") === "true" ||
              clippedToZero(style, bounds)) return false;
          const horizontal = /hidden|clip/.test(style.overflowX);
          const vertical = /hidden|clip/.test(style.overflowY);
          // The scrollable document includes its whole page; nested clipping
          // regions can make a text or anchor fully invisible.
          if ((horizontal || vertical) && node !== document.body && node !== document.documentElement) {
            clips.push({ bounds, horizontal, vertical });
          }
        }
        return rects.some((rect) => rect.width > 0 && rect.height > 0 &&
          clips.every(({ bounds, horizontal, vertical }) =>
            (!horizontal || (rect.left < bounds.right && rect.right > bounds.left)) &&
            (!vertical || (rect.top < bounds.bottom && rect.bottom > bounds.top))));
      };
      const segments: string[] = [];
      const mailLinkSelector = "a[href^='mailto:' i]";
      const textByMailLink = new Map<HTMLAnchorElement, string[]>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node && segments.length < 2_500; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (!element || !text || element.closest("script,style,noscript,template,svg")) continue;
        range.selectNodeContents(node);
        if (!shown(element, Array.from(range.getClientRects()))) continue;
        segments.push(text);
        const link = element.closest<HTMLAnchorElement>(mailLinkSelector);
        if (!link) continue;
        const parts = textByMailLink.get(link);
        if (parts) parts.push(text);
        else textByMailLink.set(link, [text]);
      }
      const links = Array.from(document.querySelectorAll<HTMLAnchorElement>(mailLinkSelector))
        .filter((link) => shown(link)).slice(0, 40);
      const destination = (link: HTMLAnchorElement) => {
        const raw = link.getAttribute("href")?.slice(7).split("?")[0] ?? "";
        try {
          return decodeURIComponent(raw);
        } catch {
          return raw;
        }
      };
      const actionableLinks = links.flatMap((link) => {
        if (link.getAttribute("aria-disabled") === "true" || getComputedStyle(link).pointerEvents === "none") return [];
        const address = destination(link);
        const label = (textByMailLink.get(link) ?? []).join(" ");
        return address && label ? [{ address, label }] : [];
      });
      return { text: segments.join(" "), mailLinks: links.map(destination), actionableLinks };
    });
    if (!visible.text.trim()) return null;
    const visiblyLinkedAddresses = visible.actionableLinks
      .filter(({ address, label }) => emailLiterals(label).includes(address.toLowerCase()))
      .map(({ address }) => address);
    return observeCustomerRender(plan, { route: expectedRoute, viewport }, { ...visible, visiblyLinkedAddresses });
  } catch {
    return null;
  }
}

export type CustomerControlEvidence = {
  label: string;
  route: string;
  pointer: "changed" | "no_change" | "unobserved";
  keyboardReducedMotion: "changed" | "no_change" | "unobserved";
};

export function provesCustomerControl(
  evidence: CustomerControlEvidence | null, label: string | null | undefined, route: string,
): boolean {
  return Boolean(evidence && label && evidence.route === route &&
    evidence.label.toLowerCase() === label.trim().replace(/\s+/g, " ").toLowerCase() &&
    (evidence.pointer === "changed" || evidence.keyboardReducedMotion === "changed"));
}

/** Same-origin GET/HEAD is needed to render. Inputs run with both network channels closed. */
export async function openCustomerProbePage(input: {
  browser: Browser;
  previewUrl: string;
  route: string;
  deadlineAt: number;
  reducedMotion: "reduce" | "no-preference";
  viewport?: { width: number; height: number };
}): Promise<{ page: Page; sealNetwork: () => void } | null> {
  const targetUrl = customerRouteUrl(input.previewUrl, input.route);
  if (!targetUrl || input.deadlineAt <= Date.now()) return null;
  let page: Page | undefined;
  let loaded = false;
  let inputStarted = false;
  const timeout = () => Math.min(2_500, Math.max(1, input.deadlineAt - Date.now()));
  try {
    page = await input.browser.newPage({
      viewport: input.viewport ?? { width: 1440, height: 900 },
      serviceWorkers: "block",
      acceptDownloads: false,
      reducedMotion: input.reducedMotion,
    });
    await applyCaptureRequestGate(page);
    const origin = new URL(input.previewUrl).origin;
    await page.context().routeWebSocket("**/*", (socket) => socket.close());
    await page.context().route("**/*", (route) => {
      const request = route.request();
      return inputStarted || !["GET", "HEAD"].includes(request.method()) ||
        new URL(request.url()).origin !== origin ||
        customerSiteRoute(input.previewUrl, request.url()) === null
        ? route.abort("blockedbyclient")
        : route.fallback();
    });
    const response = await page.goto(targetUrl, { waitUntil: "load", timeout: timeout() });
    if (!response?.ok() || customerSiteRoute(input.previewUrl, page.url()) !== input.route) return null;
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeout(), 750) }).catch(() => undefined);
    loaded = true;
    return { page, sealNetwork: () => { inputStarted = true; } };
  } catch {
    return null;
  } finally {
    if (!loaded) await page?.close().catch(() => undefined);
  }
}

// Scope intentionally limited to tabs and labelled filter/state controls. The
// active browser cannot request anything over HTTP or WebSockets during input.
export async function probeCustomerControl(input: {
  browser: Browser;
  previewUrl: string;
  route: string;
  deadlineAt: number;
}): Promise<CustomerControlEvidence | null> {
  if (input.deadlineAt - Date.now() < 1_000) return null;
  const timeout = () => Math.min(2_500, Math.max(1, input.deadlineAt - Date.now()));
  const selector =
    "button[role=tab],button[aria-pressed],button[data-filter]," +
    "[aria-label*='filter' i] button,[aria-label*='kategori' i] button,[data-filter-group] button";
  type Outcome = CustomerControlEvidence["pointer"];

  async function activate(
    modality: "pointer" | "keyboard",
    labelFromPointer?: string,
  ): Promise<{ label: string; outcome: Outcome } | null> {
    if (Date.now() >= input.deadlineAt) return null;
    // Each input modality uses a new context. A click can schedule delayed work.
    const opened = await openCustomerProbePage({ ...input, reducedMotion: modality === "keyboard" ? "reduce" : "no-preference" });
    if (!opened) return null;
    const { page, sealNetwork } = opened;
    try {
      const candidates = page.locator(selector);
      const candidate = await candidates.evaluateAll((elements, labelFromPointer) => {
        const risky = /betala|payment|köp|purchase|checkout|boka|book|skicka|send|submit|order|radera|delete|logga|sign.in|sign.up/i;
        const labelled = elements.map((element, index) => {
          const button = element as HTMLButtonElement;
          const label = (button.innerText || button.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
          const isSelected = button.getAttribute("aria-pressed") === "true" || button.getAttribute("aria-selected") === "true";
          if (!label || label.length > 80 || risky.test(label) || button.disabled || isSelected ||
              button.getAttribute("aria-disabled") === "true" || button.tabIndex < 0 ||
              button.closest("a,form,[inert],[hidden],[aria-hidden='true'],[data-demo-only]") ||
              !button.getClientRects().length || getComputedStyle(button).visibility !== "visible") return null;
          return { label, index };
        });
        const visibleControls = Array.from(document.querySelectorAll<HTMLElement>("a,button"))
          .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible")
          .map((element) => (element.innerText || element.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ").toLowerCase());
        return labelled.find((row) => row && (!labelFromPointer || labelFromPointer === row.label) &&
          visibleControls.filter((label) => label === row.label.toLowerCase()).length === 1) ?? null;
      }, labelFromPointer);
      if (!candidate || Date.now() >= input.deadlineAt) return null;
      const control = candidates.nth(candidate.index);
      const effect = (current: Page) => current.evaluate(() => {
        const root = document.querySelector<HTMLElement>("main") ?? document.body;
        const states = Array.from(root.querySelectorAll<HTMLElement>("[aria-selected],[aria-pressed],details[open]"))
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => [element.innerText.slice(0, 100), element.getAttribute("aria-selected"), element.getAttribute("aria-pressed"), element.hasAttribute("open")]);
        return JSON.stringify([root.innerText.slice(0, 14_000), states]);
      });
      const label = candidate.label;
      const before = await effect(page);
      sealNetwork();
      if (modality === "pointer") {
        await control.click({ timeout: timeout() });
      } else {
        const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
        if (!reduced) return { label, outcome: "unobserved" };
        await control.focus({ timeout: timeout() });
        if (!await control.evaluate((element) => document.activeElement === element)) return { label, outcome: "unobserved" };
        await page.keyboard.press("Enter");
      }
      // React and other delegated handlers may update on a later frame.
      for (let attempt = 0; attempt < 4 && Date.now() < input.deadlineAt; attempt += 1) {
        if (customerSiteRoute(input.previewUrl, page.url()) !== input.route) return { label, outcome: "unobserved" };
        if (await effect(page) !== before) return { label, outcome: "changed" };
        await page.waitForTimeout(100);
      }
      return { label, outcome: Date.now() < input.deadlineAt ? "no_change" : "unobserved" };
    } catch {
      return null;
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  const pointer = await activate("pointer");
  const keyboard = await activate("keyboard", pointer?.label);
  const label = pointer?.label ?? keyboard?.label;
  return label ? { label, route: input.route, pointer: pointer?.outcome ?? "unobserved",
    keyboardReducedMotion: keyboard?.outcome ?? "unobserved" } : null;
}
