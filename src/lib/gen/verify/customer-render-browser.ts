import type { Browser, Locator, Page, WebSocketRoute } from "playwright-core";

import { emailLiterals } from "@/lib/builder/customer-contact-order";
import { registryLinkContent } from "@/lib/sajtmaskin-registry/customer-section";
import { applyCaptureRequestGate, buildCaptureHostGate } from "@/lib/capture/browser";
import { isTrustedCaptureDnsHost } from "@/lib/capture/preview-allowlist";
import { ITEM_ATTRIBUTE, PART_ATTRIBUTE } from "@/lib/alina-library/sketch/markers";
import { LEGACY_STOCK_PHOTO_FALLBACK, STOCK_PHOTO_FALLBACK } from "../post-process/priority-stock-photo";
import {
  observeCustomerRender, type CustomerControlResult, type CustomerRenderObservation, type CustomerRenderPlan,
  type SketchRenderObservation, type SketchRenderPlan,
} from "./customer-render-evidence";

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
  // Concrete local routes may contain dots. Reject traversal before URL normalization.
  if (!/^\/(?:[\p{L}\p{N}._-]+\/)*[\p{L}\p{N}._-]*$/u.test(path) ||
      path.split("/").some((segment) => segment === "." || segment === "..")) return null;
  const target = new URL(previewUrl);
  if (path !== "/") target.pathname = target.pathname.replace(/\/$/, "") + path;
  target.search = "";
  target.hash = "";
  return target.href;
}

export function customerFocusRoute(previewUrl: string, captureUrl: string): string | null {
  try {
    const route = customerSiteRoute(previewUrl, captureUrl);
    return route && customerRouteUrl(previewUrl, route) ? route : null;
  } catch {
    return null;
  }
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
    const focusTarget = plan.focusedIllustration?.route === expectedRoute ? plan.focusedIllustration.target : undefined;
    const visible = await page.evaluate((focusTarget) => {
      const geometry = new WeakMap<Element, { style: CSSStyleDeclaration; bounds: DOMRect }>();
      const metrics = (element: Element) => {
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
      const shown = (element: Element, rects: DOMRect[] = Array.from(element.getClientRects()), visualOnly = false): boolean => {
        const clips: Array<{ bounds: DOMRect; horizontal: boolean; vertical: boolean }> = [];
        for (let node: Element | null = element; node; node = node.parentElement) {
          const { style, bounds } = metrics(node);
          if (style.display === "none" || style.visibility !== "visible" ||
              style.opacity === "0" || (node instanceof HTMLElement && (node.hidden || (!visualOnly && node.inert))) ||
              (!visualOnly && node.getAttribute("aria-hidden") === "true") ||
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
      const headings = new Map<HTMLHeadingElement, { text: string; last: DOMRect }>();
      const factText = new Map<HTMLElement, string[]>();
      const factSelector = "p,li,tr,dl,article,[data-fact]";
      const mailLinkSelector = "a[href^='mailto:' i]";
      const textByMailLink = new Map<HTMLAnchorElement, string[]>();
      const nonEmptyRegistrySections = new Set<string>();
      const registryContent = new Map<HTMLElement, { id: string; markers: Map<HTMLElement, string[]> }>();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const readIllustration = () => {
        if (!focusTarget) return;
        const { anchor, selector, text, previousText } = focusTarget;
        let anchored: Element | undefined;
        if (anchor) {
          const hits = document.querySelectorAll(`#${CSS.escape(anchor)}`);
          if (hits.length !== 1) return;
          anchored = hits[0];
        }
        const anchoredSvg = anchored?.closest("svg");
        let svg: SVGSVGElement | undefined;
        if (selector) {
          // A position in a shared wrapper can point to a different SVG
          // after a reorder or deletion, even when only one SVG remains.
          if (!anchoredSvg && /:(?:(?:first|last|only)-(?:child|of-type)|nth-(?:last-)?(?:child|of-type)\()/i.test(selector)) return;
          try {
            const hits = document.querySelectorAll(selector);
            if (hits.length > 1 || (anchored && hits.length === 1 && !anchored.contains(hits[0]))) return;
            if (hits.length === 1) {
              const parent = hits[0].closest("svg");
              if (parent instanceof SVGSVGElement && (!anchoredSvg || parent === anchoredSvg)) svg = parent;
              else return;
            }
          } catch { return; }
        }
        if (!svg && anchoredSvg instanceof SVGSVGElement) svg = anchoredSvg;
        if (!svg || !shown(svg, undefined, true)) return;
        const normalize = (value: string) => value.normalize("NFC").replace(/\s+/gu, " ").trim();
        const labels: string[] = [];
        const textNodes = svg.querySelectorAll("text");
        if (textNodes.length > 120) return;
        let visited = 0;
        const transparent = (paint: string) => paint === "none" || paint === "transparent" || /^(?:rgba|hsla)\(.+,\s*0(?:\.0+)?\)$/i.test(paint);
        for (const label of textNodes) {
          if (label.closest("svg") !== svg || label.closest("defs,clipPath,mask,pattern,marker,symbol")) continue;
          const textWalker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
          let visibleText = "";
          for (let node = textWalker.nextNode(); node; node = textWalker.nextNode()) {
            if (++visited > 300) return;
            const parent = node.parentElement;
            if (!parent || !parent.matches("text,tspan,textPath,a")) continue;
            const { style } = metrics(parent);
            if ((transparent(style.fill) || Number(style.fillOpacity) === 0) &&
                (transparent(style.stroke) || Number(style.strokeOpacity) === 0 || parseFloat(style.strokeWidth) === 0)) continue;
            range.selectNodeContents(node);
            if (shown(parent, Array.from(range.getClientRects()), true)) visibleText += node.textContent ?? "";
          }
          const normalized = normalize(visibleText);
          if (normalized) labels.push(normalized);
        }
        // A title can be split across positioned SVG text lines. Require an
        // exact run of visible labels, rather than a substring of unrelated copy.
        const matches = (wanted: string, ignoreCase = false) => {
          const canonical = (value: string) => ignoreCase ? normalize(value).toLowerCase() : normalize(value);
          const expected = canonical(wanted);
          return labels.some((_, start) => {
            let joined = "";
            for (let end = start; end < labels.length; end += 1) {
              joined = joined ? joined + " " + canonical(labels[end]) : canonical(labels[end]);
              if (joined === expected) return true;
              if (!expected.startsWith(joined + " ")) return false;
            }
            return false;
          });
        };
        const previousPresent = Boolean(previousText && matches(previousText, true));
        return { requestedPresent: matches(text), previousPresent };
      };
      let node = walker.nextNode();
      for (; node && segments.length < 2_500; node = walker.nextNode()) {
        const element = node.parentElement;
        const text = node.textContent?.trim();
        if (!element || !text || element.closest("script,style,noscript,template,svg")) continue;
        range.selectNodeContents(node);
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
        if (!shown(element, rects)) continue;
        segments.push(text);
        const marker = element.closest<HTMLElement>(
          "[data-sajtmaskin-registry-content],[data-sajtmaskin-menu-dish-name],a[data-sajtmaskin-registry-link]",
        );
        const section = marker?.closest<HTMLElement>("[data-sajtmaskin-registry-section],[data-sajtmaskin-registry-menu]");
        const registryId = section?.getAttribute("data-sajtmaskin-registry-section") ?? section?.getAttribute("data-sajtmaskin-registry-menu");
        if (registryId && marker && section) {
          nonEmptyRegistrySections.add(registryId);
          const entry = registryContent.get(section) ?? { id: registryId, markers: new Map<HTMLElement, string[]>() };
          registryContent.set(section, entry);
          const parts = entry.markers.get(marker) ?? [];
          parts.push(text);
          entry.markers.set(marker, parts);
        }
        const heading = element.closest<HTMLHeadingElement>("h1");
        if (heading) {
          const previous = headings.get(heading);
          const raw = node.textContent ?? "";
          const first = rects[0];
          const separates = previous && !/\s$/.test(previous.text) && !/^\s/.test(raw) &&
            (first.top >= previous.last.bottom - 1 || first.left - previous.last.right >= 2);
          headings.set(heading, {
            text: (previous?.text ?? "") + (separates ? " " : "") + raw,
            last: rects.at(-1) ?? first,
          });
        }
        let block = element.closest<HTMLElement>(factSelector);
        for (let depth = 0; block && depth < 3; depth += 1) {
          const parts = factText.get(block);
          if (!parts) factText.set(block, [text]);
          else if (parts.length <= 32) parts.push(text);
          block = block.parentElement?.closest<HTMLElement>(factSelector) ?? null;
        }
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
      const visibleH1 = Array.from(headings.entries());
      const mainH1 = visibleH1.filter(([element]) => element.closest("main,[role=main]"));
      const headingCharacters = (value: string) => value.normalize("NFC").toLowerCase().replace(/\s+/g, "");
      const primaryHeadings = (mainH1.length ? mainH1 : visibleH1).map(([element, heading]) => {
        const rendered = element.innerText;
        // The text walk checks visibility. The browser's rendered whitespace
        // keeps line breaks in tightly spaced headings with overlapping rects.
        return typeof rendered === "string" && headingCharacters(rendered) === headingCharacters(heading.text)
          ? rendered : heading.text;
      });
      const factBlocks = Array.from(factText.values()).filter((parts) => parts.length <= 32)
        .map((parts) => parts.join(" ")).filter((block) => block.length <= 420);
      return {
        text: segments.join(" "), textComplete: node === null,
        illustration: readIllustration(),
        mailLinks: links.map(destination), actionableLinks, primaryHeadings, factBlocks,
        nonEmptyRegistrySections: [...nonEmptyRegistrySections],
        registryContent: [...registryContent.values()].map(({ id, markers }) => ({
          id,
          values: [...markers].flatMap(([marker, parts]): Array<{ text: string; href?: string }> => {
            const text = parts.join(" ");
            if (!marker.hasAttribute("data-sajtmaskin-registry-link")) return [{ text }];
            const href = marker.getAttribute("href");
            return href && marker.getAttribute("aria-disabled") !== "true" && getComputedStyle(marker).pointerEvents !== "none"
              ? [{ text, href }] : [];
          }),
        })),
      };
    }, focusTarget);
    if (!visible.text.trim() && !visible.illustration) return null;
    const visiblyLinkedAddresses = visible.actionableLinks
      .filter(({ address, label }) => emailLiterals(label).includes(address.toLowerCase()))
      .map(({ address }) => address);
    const registryContent = visible.registryContent.map(({ id, values }) => ({
      id, values: values.map(({ text, href }) => href === undefined ? text : registryLinkContent(text, href)),
    }));
    const observation = observeCustomerRender(plan, { route: expectedRoute, viewport }, { ...visible, visiblyLinkedAddresses, registryContent });
    return { ...observation, ...(visible.illustration && { illustration: visible.illustration }) };
  } catch {
    return null;
  }
}

/**
 * The sketch parts (`data-sajtmaskin-part`) on one rendered page, Leverans 4
 * §5 B. A part is `shown` when an element with its marker is laid out: not
 * `display: none` up its ancestors, not `visibility: hidden`, and with a
 * non-empty box (a `display: contents` wrapper answers through its children).
 * Opacity is not read: a scroll reveal starts transparent below the fold.
 * An element that is there but not laid out (a closed dialog, a copy for the
 * other viewport) is `hidden`. The item marker stands in only for parts whose
 * code lost the part marker, and never on a tag that carries another part's
 * marker. On the start page the page's own links are read for reachability.
 * A shown part with a `content` need and none of it inside is listed in `empty`.
 * Null when the page is not the expected route, shows the error overlay, or
 * the read fails: the route then stays unread, never "missing".
 */
export async function collectSketchRenderObservation(input: {
  page: Page;
  previewUrl: string;
  expectedRoute: string;
  viewport: SketchRenderObservation["viewport"];
  plan: SketchRenderPlan;
  hasErrorOverlay: () => boolean;
}): Promise<SketchRenderObservation | null> {
  const { page, previewUrl, expectedRoute, viewport, plan } = input;
  const targets = plan.parts.filter(({ route }) => route === expectedRoute);
  // The start page is read for its links even without a part of its own.
  if (!targets.length && expectedRoute !== "/") return null;
  try {
    if (customerSiteRoute(previewUrl, page.url()) !== expectedRoute ||
        await page.evaluate(input.hasErrorOverlay)) return null;
    const seen = await page.evaluate(({ partAttribute, itemAttribute, targets, readLinks, fallbacks }) => {
      const laidOut = (element: Element, depth = 0): boolean => {
        const style = getComputedStyle(element);
        if (style.display === "contents") {
          return depth < 3 && Array.from(element.children).some((child) => laidOut(child, depth + 1));
        }
        if (style.visibility === "hidden" || style.visibility === "collapse") return false;
        for (let node: Element | null = element; node; node = node.parentElement) {
          if (getComputedStyle(node).display === "none") return false;
        }
        return Array.from(element.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0);
      };
      const read = (elements: Element[]): "shown" | "hidden" | null =>
        !elements.length ? null : elements.some((element) => laidOut(element)) ? "shown" : "hidden";
      // A quoted attribute value: only the quote and the backslash need escaping.
      const quoted = (value: string) => `"${value.replace(/["\\]/g, "\\$&")}"`;
      // `images`: an image inside a laid-out button or link, the thumbnail a visitor opens
      const placeholders = new Set<string>();
      const hasContent = (element: Element, content: string, id: string) => {
        if (content === "contact") {
          // A link back to the old home page isn't a contact method. No clicks or submissions here.
          const candidates = [element, ...Array.from(element.querySelectorAll("a[href],form")).slice(0, 100)];
          return candidates.some((node) => {
            if (!laidOut(node)) return false;
            if (node.matches("form")) {
              // An email-only newsletter signup is not a way to ask a question.
              const visible = (selector: string) => Array.from(node.querySelectorAll(selector))
                .some((field) => laidOut(field));
              return visible("textarea:enabled:not([readonly]),input[type=tel]:enabled:not([readonly])")
                && visible("button:not([type]):enabled,button[type=submit]:enabled,input[type=submit]:enabled");
            }
            const href = node.getAttribute("href")?.trim() ?? "";
            return /^(?:mailto:[^?\s@]+@[^?\s@]+|tel:\+?\d|https?:\/\/(?:wa\.me|calendly\.com|cal\.com)\/[^/?#])/i.test(href);
          });
        }
        // A JSX photo slot can become a decorative panel instead of an img.
        const panel = '[data-stock-photo-fallback="graphic"]';
        if (element.matches(panel) || Array.from(element.querySelectorAll(panel)).slice(0, 200).some((node) => laidOut(node))) {
          placeholders.add(id);
        }
        const photos = Array.from(element.querySelectorAll<HTMLImageElement>("img[src],img[srcset]")).slice(0, 200)
          .filter((image) => laidOut(image) && (image.getAttribute("src") || image.getAttribute("srcset"))?.trim());
        const thumbnails = content === "gallery" ? photos : photos.filter((image) => {
          const opener = image.closest("button,a[href],[role=button]");
          return opener && element.contains(opener) && !opener.matches(':disabled,[aria-disabled="true"]') && laidOut(opener);
        });
        // An intentional SVG is a picture. Only the engine's two exact fallback URLs need replacing.
        if (photos.some((image) => fallbacks.includes(image.currentSrc || image.getAttribute("src") || ""))) {
          placeholders.add(id);
        }
        return thumbnails.length >= (content === "gallery" ? 2 : 1);
      };
      const parts: Record<string, "shown" | "hidden"> = {};
      const items: Record<string, "shown" | "hidden"> = {};
      const empty: string[] = [];
      const inspect = (nodes: Element[], content: string, id: string) => {
        // Do not stop at the first valid block. Another visible block with
        // the same marker may still contain a placeholder.
        let found = false;
        for (const node of nodes) {
          if (laidOut(node) && hasContent(node, content, id)) found = true;
        }
        if (!found && !placeholders.has(id)) empty.push(id);
      };
      for (const target of targets) {
        const marked = Array.from(document.querySelectorAll(`[${partAttribute}=${quoted(target.id)}]`)).slice(0, 20);
        const own = read(marked);
        if (own) parts[target.id] = own;
        const content = target.content;
        if (content && own === "shown") inspect(marked, content, target.id);
        if (!target.item || own || items[target.item]) continue;
        // A tag with the part's own marker was read above; one with another part's marker is that part's.
        const fallback = Array.from(document.querySelectorAll(`[${itemAttribute}=${quoted(target.item)}]`))
          .filter((element) => !element.hasAttribute(partAttribute)).slice(0, 20);
        const stand = read(fallback);
        if (content && stand === "shown") inspect(fallback, content, target.id);
        if (stand) items[target.item] = stand;
      }
      const links = readLinks
        ? Array.from(document.querySelectorAll<HTMLAnchorElement>("a[href]")).slice(0, 400).map((anchor) => anchor.href)
        : [];
      return { parts, items, links, empty, placeholders: [...placeholders] };
    }, {
      partAttribute: PART_ATTRIBUTE, itemAttribute: ITEM_ATTRIBUTE, targets, readLinks: expectedRoute === "/",
      fallbacks: [STOCK_PHOTO_FALLBACK, LEGACY_STOCK_PHOTO_FALLBACK],
    });
    const links = Array.from(new Set(seen.links.flatMap((href) => {
      try {
        const route = customerSiteRoute(previewUrl, href);
        return route ? [route] : [];
      } catch {
        return [];
      }
    })));
    return { route: expectedRoute, viewport, parts: seen.parts, items: seen.items, links, empty: seen.empty,
      ...(seen.placeholders.length && { placeholders: seen.placeholders }) };
  } catch {
    return null;
  }
}

export type CustomerControlEvidence = {
  label: string;
  route: string;
  pointer: "changed" | "no_change" | "unobserved";
  keyboardReducedMotion: "changed" | "no_change" | "unobserved";
  handlerLabels?: string[];
};

export function provesCustomerControl(
  evidence: CustomerControlEvidence | null, label: string | null | undefined, route: string,
): boolean {
  if (!evidence || !label || evidence.route !== route) return false;
  const wanted = label.trim().replace(/\s+/g, " ").toLowerCase();
  return Boolean(evidence.handlerLabels?.some((name) => name.toLowerCase() === wanted) ||
    (evidence.label.toLowerCase() === wanted &&
      (evidence.pointer === "changed" || evidence.keyboardReducedMotion === "changed")));
}

// These routes and minted IDs mirror preview-host/src/runtime/preview-proxy.js.
const PREVIEW_HMR_ROUTES = ["/_next/hmr", "/_next/webpack-hmr", "/_next/turbopack-hmr"];
const PREVIEW_HMR_UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const PREVIEW_HMR_DOCUMENT = new RegExp("^smd_" + PREVIEW_HMR_UUID + "$", "i");
const PREVIEW_HMR_VIEWER = new RegExp("^smv_" + PREVIEW_HMR_UUID + "$", "i");

function isPreviewHmrQuery(params: URLSearchParams): boolean {
  const ids = params.getAll("id");
  const viewers = params.getAll("__sm_viewer");
  if (ids.length > 1 || viewers.length > 1 || params.size !== ids.length + viewers.length) return false;
  const [id] = ids;
  const [viewer] = viewers;
  if (viewer !== undefined) {
    return id !== undefined && PREVIEW_HMR_DOCUMENT.test(id) && PREVIEW_HMR_VIEWER.test(viewer);
  }
  return id === undefined || /^[a-z0-9._-]{1,128}$/i.test(id);
}

/** Same-origin GET/HEAD and receive-only preview HMR can prepare the DOM. */
export async function openCustomerProbePage(input: {
  browser: Browser;
  previewUrl: string;
  route: string;
  deadlineAt: number;
  reducedMotion: "reduce" | "no-preference";
  viewport?: { width: number; height: number };
  touch?: boolean;
}): Promise<{ page: Page; sealNetwork: () => Promise<void> } | null> {
  const targetUrl = customerRouteUrl(input.previewUrl, input.route);
  if (!targetUrl || input.deadlineAt <= Date.now()) return null;
  let page: Page | undefined;
  let loaded = false;
  let inputStarted = false;
  const sockets: WebSocketRoute[] = [];
  const timeout = () => Math.min(3_500, Math.max(1, input.deadlineAt - Date.now()));
  try {
    page = await input.browser.newPage({
      viewport: input.viewport ?? { width: 1440, height: 900 },
      serviceWorkers: "block",
      acceptDownloads: false,
      reducedMotion: input.reducedMotion,
      ...(input.touch ? { hasTouch: true } : {}),
    });
    await applyCaptureRequestGate(page);
    const preview = new URL(input.previewUrl);
    const origin = preview.origin;
    const chatPath = preview.pathname.replace(/\/$/, "");
    const hmrPaths = new Set(PREVIEW_HMR_ROUTES.map((path) => chatPath + path));
    const hostAllowed = buildCaptureHostGate();
    await page.context().routeWebSocket("**/*", async (socket) => {
      const url = new URL(socket.url());
      if (url.protocol !== "wss:" || socket.protocols().length || inputStarted ||
          !isTrustedCaptureDnsHost(url.hostname)) return socket.close();
      if (!isPreviewHmrQuery(url.searchParams)) return socket.close();
      url.protocol = "https:";
      if (url.origin !== origin || !hmrPaths.has(url.pathname) ||
          !(await hostAllowed(url.hostname)) || inputStarted || sockets.length >= 4) return socket.close();
      // The preview needs server HMR frames to attach Next client handlers.
      // Application messages never travel upstream, even before activation.
      socket.onMessage(() => {});
      const upstream = socket.connectToServer();
      upstream.onMessage((message) => { if (!inputStarted) socket.send(message); });
      sockets.push(socket, upstream);
    });
    await page.context().route("**/*", (route) => {
      const request = route.request();
      return inputStarted || !["GET", "HEAD"].includes(request.method()) ||
        new URL(request.url()).origin !== origin ||
        customerSiteRoute(input.previewUrl, request.url()) === null
        ? route.abort("blockedbyclient")
        : route.fallback();
    });
    const response = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: timeout() });
    if (!response?.ok() || customerSiteRoute(input.previewUrl, page.url()) !== input.route) return null;
    await page.waitForLoadState("networkidle", { timeout: Math.min(timeout(), 750) }).catch(() => undefined);
    loaded = true;
    return { page, async sealNetwork() {
      inputStarted = true;
      // No action runs until every established socket has been closed.
      await Promise.all(sockets.map((socket) => socket.close()));
    } };
  } catch {
    return null;
  } finally {
    if (!loaded) await page?.close().catch(() => undefined);
  }
}

const TARGET_READY_BUDGET_MS = 6_000;

/** Re-resolve the exact target while Next replaces its server-rendered DOM. */
export async function waitForCustomerProbeTarget<T extends { target: Locator }>(
  page: Page,
  locate: () => Promise<T | null>,
  deadlineAt: number,
): Promise<T | null> {
  const until = Math.min(deadlineAt, Date.now() + TARGET_READY_BUDGET_MS);
  while (Date.now() < until) {
    const candidate = await locate().catch(() => null);
    if (candidate && await candidate.target.evaluate((element) => {
      if (!element.ownerDocument.querySelector("script[src*='/_next/']")) return true;
      return Object.getOwnPropertyNames(element).some((key) => key.startsWith("__reactProps$"));
    }, undefined, { timeout: Math.max(1, Math.min(300, until - Date.now())) }).catch(() => false)) {
      return candidate;
    }
    if (Date.now() < until) await page.waitForTimeout(Math.max(1, Math.min(100, until - Date.now())));
  }
  return null;
}

type ControlOutput = { text: string; curve: string; status: string };

// Serialized by Playwright. Keep the selectors and the DOM reads local.
function readControlOutput(control: Element, options: { label: string; result?: CustomerControlResult }): ControlOutput | null {
  const controlLabel = ((control as HTMLElement).innerText || control.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
  if (controlLabel !== options.label) return null;
  const document = control.ownerDocument;
  const controlled = control.getAttribute("aria-controls")?.trim();
  const targets = controlled ? Array.from(document.querySelectorAll("[id]")).filter((node) => node.id === controlled) : null;
  const panel = targets
    ? targets.length === 1 ? targets[0] : null
    : control.closest("figure,[role=region],[role=tabpanel],section,article");
  if (!panel || panel.matches("main,body") || panel.closest("[data-demo-only]")) return null;

  const nonOutput = "button,a,input,select,textarea,[role=tab],[role=button],[role=tooltip],script,style,[hidden],[inert]";
  const visible = new Set([panel, ...Array.from(panel.querySelectorAll("*"))].filter((node) =>
    !node.closest(nonOutput) && node.getClientRects().length > 0 &&
    (node.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ??
      (getComputedStyle(node).visibility === "visible" && getComputedStyle(node).opacity !== "0")),
  ));
  if (options.result) {
    const curves = Array.from(panel.querySelectorAll<SVGGeometryElement>("path[d],polyline[points]")).flatMap((node) => {
      const svg = node.closest("svg");
      const style = getComputedStyle(node);
      if (!svg || !visible.has(svg) || node.closest(nonOutput) || style.visibility !== "visible" ||
          style.display === "none" || style.opacity === "0" || (style.stroke === "none" && style.fill === "none")) return [];
      // An SVG group can hide its descendants without changing their computed
      // opacity or display. A painted line need not have its own CSS box.
      for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        if (ancestorStyle.display === "none" || ancestorStyle.opacity === "0") return [];
      }
      if (typeof node.getTotalLength === "function" && typeof node.getPointAtLength === "function") {
        const length = node.getTotalLength();
        if (!(length > 0)) return [];
        return [JSON.stringify(Array.from({ length: 17 }, (_, i) => {
          const point = node.getPointAtLength(length * i / 16);
          return [Math.round(point.x * 100), Math.round(point.y * 100)];
        }))];
      }
      const geometry = node.getAttribute("d") ?? node.getAttribute("points");
      return geometry ? [geometry.match(/[a-z]|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi)?.join(" ") ?? ""] : [];
    });
    const status = [...visible].flatMap((node) => {
      if (!(node instanceof HTMLElement) || !node.matches("[role=status],[aria-live=polite],[aria-live=assertive],output")) return [];
      const rect = node.getBoundingClientRect();
      const text = node.innerText?.trim().replace(/\s+/g, " ");
      return text && rect.width > 1 && rect.height > 1 ? [text] : [];
    }).join("\n");
    const curve = curves.filter(Boolean).join("\n");
    if ((options.result !== "readable_status" && !curve) || (options.result !== "svg_curve" && !status)) return null;
    return { text: "", curve, status };
  }

  const text = [];
  const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && text.length < 400; node = walker.nextNode()) {
    const parent = node.parentElement;
    const line = node.textContent?.trim().replace(/\s+/g, " ");
    if (parent && line && visible.has(parent) && !parent.closest("svg")) text.push(line);
  }
  return { text: text.join(" ").slice(0, 14_000), curve: "", status: "" };
}

// Scope intentionally limited to tabs and labelled filter/state controls. The
// active browser cannot request anything over HTTP or WebSockets during input.
export async function probeCustomerControl(input: {
  browser: Browser;
  previewUrl: string;
  route: string;
  labels?: readonly string[];
  result?: CustomerControlResult;
  deadlineAt: number;
  viewport?: { width: number; height: number };
  touch?: boolean;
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
  ): Promise<{ label: string; outcome: Outcome; handlerLabels?: string[] } | null> {
    if (Date.now() >= input.deadlineAt) return null;
    // Each input modality uses a new context. A click can schedule delayed work.
    const opened = await openCustomerProbePage({ ...input, reducedMotion: modality === "keyboard" ? "reduce" : "no-preference" });
    if (!opened) return null;
    const { page, sealNetwork } = opened;
    try {
      const candidates = page.locator(selector);
      const ready = await waitForCustomerProbeTarget(page, async () => {
        const candidate = await candidates.evaluateAll((elements, options) => {
          const risky = /betala|payment|köp|purchase|checkout|boka|book|skicka|send|submit|order|radera|delete|logga|sign.in|sign.up/i;
          const labelKey = (label: string) => label.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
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
            .map((element) => labelKey(element.innerText || element.getAttribute("aria-label") || ""));
          return labelled.find((row) => row && (!options.labelFromPointer || labelKey(options.labelFromPointer) === labelKey(row.label)) &&
            (!options.labels?.length || options.labels.some((label) => labelKey(label) === labelKey(row.label))) &&
            visibleControls.filter((label) => label === labelKey(row.label)).length === 1) ?? null;
        }, { labelFromPointer, labels: input.labels });
        return candidate ? { label: candidate.label, target: candidates.nth(candidate.index) } : null;
      }, input.deadlineAt);
      if (!ready || customerSiteRoute(input.previewUrl, page.url()) !== input.route || Date.now() >= input.deadlineAt) return null;
      const { label, target: control } = ready;
      await sealNetwork();
      if (modality === "keyboard") {
        const reduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
        if (!reduced) return { label, outcome: "unobserved" };
        await control.focus({ timeout: timeout() });
        if (!await control.evaluate((element) => document.activeElement === element, undefined, { timeout: timeout() })) {
          return { label, outcome: "unobserved" };
        }
      }
      const readOutput = () => control.evaluate(readControlOutput, { label, result: input.result }, { timeout: timeout() });
      const before = await readOutput();
      if (!before) return { label, outcome: "unobserved" };
      if (modality === "keyboard") await page.keyboard.press("Enter");
      else if (input.touch) await control.tap({ timeout: timeout() });
      else await control.click({ timeout: timeout() });

      let changedSample: string | null = null;
      let observedAfter = false;
      for (let attempt = 0; attempt < 7 && Date.now() < input.deadlineAt; attempt += 1) {
        if (customerSiteRoute(input.previewUrl, page.url()) !== input.route) return { label, outcome: "unobserved" };
        const after = await readOutput();
        observedAfter ||= Boolean(after);
        const changed = after && (input.result
          ? (input.result === "readable_status" || after.curve !== before.curve) &&
            (input.result === "svg_curve" || after.status !== before.status)
          : after.text !== before.text);
        const sample = changed ? JSON.stringify(after) : null;
        if (sample && sample === changedSample && await control.evaluate((element) =>
          element.getAttribute("aria-pressed") !== "false" && element.getAttribute("aria-selected") !== "false",
        undefined, { timeout: timeout() })) {
          // A successful probe can also disprove an earlier "no handler" warning
          // on another explicitly ordered state control without clicking it.
          const handlerLabels = input.labels?.length ? await candidates.evaluateAll((elements, labels) => {
            const visible = Array.from(document.querySelectorAll<HTMLElement>("a,button"))
              .filter((element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible")
              .map((element) => ({ element, label: (element.innerText || element.getAttribute("aria-label") || "")
                .trim().replace(/\s+/g, " ").toLowerCase() }));
            return labels.flatMap((label) => {
              const matches = visible.filter((entry) => entry.label === label.toLowerCase());
              if (matches.length !== 1 || !elements.includes(matches[0]!.element)) return [];
              const element = matches[0]!.element as unknown as Record<string, { onClick?: unknown }>;
              const key = Object.getOwnPropertyNames(element).find((name) => name.startsWith("__reactProps$"));
              return key && typeof element[key]?.onClick === "function" ? [label] : [];
            });
          }, input.labels).catch(() => []) : undefined;
          return { label, outcome: "changed", handlerLabels };
        }
        changedSample = sample;
        await page.waitForTimeout(100);
      }
      return { label, outcome: observedAfter && Date.now() < input.deadlineAt ? "no_change" : "unobserved" };
    } catch {
      return null;
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  const pointer = await activate("pointer");
  const keyboard = await activate("keyboard", pointer?.label);
  const label = pointer?.label ?? keyboard?.label;
  const handlerLabels = [...new Set([...(pointer?.handlerLabels ?? []), ...(keyboard?.handlerLabels ?? [])])];
  return label ? { label, route: input.route, pointer: pointer?.outcome ?? "unobserved",
    keyboardReducedMotion: keyboard?.outcome ?? "unobserved", ...(handlerLabels.length && { handlerLabels }) } : null;
}
