import type { Browser, Page } from "playwright-core";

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
      const shown = (element: HTMLElement) => {
        for (let node: HTMLElement | null = element; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility !== "visible" ||
              style.opacity === "0" || node.hidden || node.inert || node.getAttribute("aria-hidden") === "true") return false;
        }
        return element.getClientRects().length > 0;
      };
      const segments: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node && segments.length < 2_500; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (!element || !text || element.closest("script,style,noscript,template,svg") || !shown(element)) continue;
        segments.push(text);
      }
      return {
        text: segments.join(" "),
        mailLinks: Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href^='mailto:' i]"))
          .filter(shown).slice(0, 40).map((link) => link.getAttribute("href")?.slice(7).split("?")[0] ?? ""),
      };
    });
    if (!visible.text.trim()) return null;
    return observeCustomerRender(plan, { route: expectedRoute, viewport }, visible);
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
  const targetUrl = customerRouteUrl(input.previewUrl, input.route);
  if (!targetUrl) return null;
  const origin = new URL(input.previewUrl).origin;
  const selector =
    "button[role=tab],button[aria-pressed],button[data-filter]," +
    "[aria-label*='filter' i] button,[aria-label*='kategori' i] button,[data-filter-group] button";
  type Outcome = CustomerControlEvidence["pointer"];

  async function activate(
    modality: "pointer" | "keyboard",
    labelFromPointer?: string,
  ): Promise<{ label: string; outcome: Outcome } | null> {
    if (Date.now() >= input.deadlineAt) return null;
    let page: Page | undefined;
    let inputStarted = false;
    try {
      page = await input.browser.newPage({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: "block",
        acceptDownloads: false,
        reducedMotion: modality === "keyboard" ? "reduce" : "no-preference",
      });
      // Reset by closing the entire isolated context before the next input
      // modality. A click can schedule work past the observation window.
      await applyCaptureRequestGate(page);
      await page.context().routeWebSocket("**/*", (socket) => socket.close());
      await page.context().route("**/*", (route) => {
        const request = route.request();
        return inputStarted || !["GET", "HEAD"].includes(request.method()) ||
          new URL(request.url()).origin !== origin ||
          customerSiteRoute(input.previewUrl, request.url()) === null
          ? route.abort("blockedbyclient")
          : route.fallback();
      });
      const response = await page.goto(targetUrl!, { waitUntil: "load", timeout: timeout() });
      if (!response?.ok() || customerSiteRoute(input.previewUrl, page.url()) !== input.route) return null;
      await page.waitForLoadState("networkidle", { timeout: Math.min(timeout(), 750) }).catch(() => undefined);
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
      inputStarted = true;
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
