import type { Browser, Locator, Page } from "playwright-core";

import {
  customerRouteUrl, customerSiteRoute, openCustomerProbePage, waitForCustomerProbeTarget,
} from "./customer-render-browser";
import type { CustomerMotionEvidence, CustomerMotionPlan } from "./customer-motion-contract";

type Frame = {
  paint: Record<string, { appearance: string; placement: string }>;
  focus: string;
};

const OBSERVATION_MS = 700;

async function locateMotionTarget(page: Page, plan: CustomerMotionPlan, homePath: string): Promise<Locator | null> {
  const selector = plan.target === "price_anchor"
    ? "a[href]"
    : "header a[href],header [data-logo],header [data-brand],header [aria-label*='logo' i],header [class*='logo' i]," +
      "[role=banner] a[href],[role=banner] [data-logo],[role=banner] [data-brand]";
  const targets = page.locator(selector);
  const index = await targets.evaluateAll((elements, options) => {
    const byElement = new Map<Element, { index: number; score: number }>();
    elements.forEach((element, index) => {
      const style = getComputedStyle(element);
      if (!element.getClientRects().length || style.visibility !== "visible" ||
          style.opacity === "0" || element.closest("[hidden],[aria-hidden=true],[inert]")) return;
      const link = element instanceof HTMLAnchorElement ? element : element.closest<HTMLAnchorElement>("a[href]");
      const label = (element.getAttribute("aria-label") || (element as HTMLElement).innerText || "")
        .trim().replace(/\s+/g, " ");
      let score = 0;
      if (options.target === "price_anchor" && link) {
        const href = new URL(link.href, location.href);
        if (href.origin !== location.origin) return;
        if (/^(?:se|visa)(?: våra)? priser$|^(?:view|see) prices$/i.test(label)) score = 3;
        else if (/pris|price/i.test(label) && /pris|price/i.test(href.hash)) score = 1;
      } else if (options.target === "brand") {
        const brandLabel = /logo|logga|ordmärke|wordmark|varumärke/i.test([
          label, element.classList.value, element.getAttribute("data-logo"), element.getAttribute("data-brand"),
        ].join(" "));
        const hasLogo = element.hasAttribute("data-logo") || element.hasAttribute("data-brand") ||
          element.querySelector("[data-logo],[data-brand],img[alt*='logo' i],img[alt*='logga' i]") !== null;
        if (brandLabel || hasLogo) score = 3;
        else if (link) {
          const href = new URL(link.href, location.href);
          const isHome = href.origin === location.origin && !href.hash &&
            href.pathname.replace(/\/$/, "") === options.homePath.replace(/\/$/, "");
          if (isHome && !/^(?:hem|home|startsida|start|skip to content|hoppa till)/i.test(label)) score = 2;
        }
      }
      if (!score) return;
      const anchorIndex = link ? elements.indexOf(link) : -1;
      const key = anchorIndex >= 0 ? link! : element;
      const prior = byElement.get(key);
      if (!prior || prior.score < score) byElement.set(key, { index: anchorIndex >= 0 ? anchorIndex : index, score });
    });
    const ranked = Array.from(byElement.values()).sort((left, right) => right.score - left.score);
    return ranked[0] && ranked[0].score !== ranked[1]?.score ? ranked[0].index : -1;
  }, { target: plan.target, homePath });
  return index < 0 ? null : targets.nth(index);
}

async function motionFrames(target: Locator, durationMs: number, timeout: number): Promise<Frame[]> {
  return target.evaluate(async (element, duration) => {
    const frames: Frame[] = [];
    const end = performance.now() + duration;
    for (;;) {
      const paint: Frame["paint"] = {};
      const nodes = [element, ...Array.from(element.querySelectorAll("*")).slice(0, 24)];
      nodes.forEach((node, index) => {
        if (!node.getClientRects().length) return;
        const parentStyle = getComputedStyle(node);
        if (parentStyle.opacity === "0" || parentStyle.visibility !== "visible") return;
        for (const pseudo of ["", "::before", "::after"]) {
          const style = pseudo ? getComputedStyle(node, pseudo) : parentStyle;
          if ((pseudo && (style.content === "none" || style.content === "normal")) ||
              style.opacity === "0" || style.display === "none" || style.visibility !== "visible") continue;
          const image = [style.backgroundImage, style.maskImage, style.fill].join(" ");
          const glow = /gradient\(|url\(#|brightness\(|drop-shadow\(/i.test(image + " " + style.filter) ||
            (Boolean(pseudo) && (style.boxShadow !== "none" || style.backgroundColor !== "rgba(0, 0, 0, 0)"));
          if (!glow) continue;
          paint[index + pseudo] = {
            appearance: [image, style.opacity, style.filter, style.boxShadow, style.backgroundColor].join("|"),
            placement: [style.transform, style.translate, style.backgroundPosition, style.maskPosition,
              style.left, style.right, style.top, style.bottom, style.clipPath].join("|"),
          };
        }
      });
      const style = getComputedStyle(element);
      const outline = style.outlineStyle !== "none" && style.outlineWidth !== "0px"
        ? [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset].join("|") : "";
      frames.push({ paint, focus: [outline, style.boxShadow, style.borderColor,
        style.textDecorationLine, style.backgroundColor].join("|") });
      if (performance.now() >= end) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
    }
    return frames;
  }, durationMs, { timeout });
}

function moves(frames: Frame[], sweep: boolean): boolean {
  const observed = new Map<string, string>();
  return frames.some(({ paint }) =>
    Object.entries(paint).some(([slot, style]) => {
      const value = sweep ? style.placement : style.appearance + "|" + style.placement;
      const previous = observed.get(slot);
      observed.set(slot, value);
      return previous !== undefined && value !== previous;
    }),
  );
}

async function movePointerAway(page: Page, target: Locator): Promise<boolean> {
  const size = page.viewportSize();
  const box = await target.boundingBox({ timeout: 500 });
  if (!size || !box) return false;
  const point = [[2, size.height - 2], [size.width - 2, size.height - 2], [size.width - 2, 2]]
    .find(([x, y]) => x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height);
  if (!point) return false;
  await page.mouse.move(point[0], point[1]);
  return !await target.evaluate((element) => element.matches(":hover"), undefined, { timeout: 500 });
}

async function verifyPriceAnchor(
  page: Page, target: Locator, routeCurrent: () => boolean, deadlineAt: number,
): Promise<CustomerMotionEvidence["anchor"]> {
  const snapshot = () => target.evaluate((element) => {
    if (!(element instanceof HTMLAnchorElement)) return { kind: "contradicted" as const };
    const destination = new URL(element.href, location.href);
    if (destination.origin !== location.origin || !destination.hash) return { kind: "contradicted" as const };
    if (destination.pathname.replace(/\/$/, "") !== location.pathname.replace(/\/$/, "")) {
      return { kind: "unobserved" as const };
    }
    const id = decodeURIComponent(destination.hash.slice(1));
    const section = document.getElementById(id);
    if (!section || !(/pris|price/i.test(id) || /pris|price/i.test(section.innerText.slice(0, 600)))) {
      return { kind: "contradicted" as const };
    }
    const bounds = section.getBoundingClientRect();
    const style = getComputedStyle(section);
    return { kind: "target" as const, visible: bounds.width > 0 && bounds.height > 0 &&
      bounds.bottom > 0 && bounds.top < innerHeight && style.visibility === "visible" && style.opacity !== "0",
      currentHash: location.hash, expectedHash: destination.hash, scrollY };
  }, undefined, { timeout: 500 });

  if (Date.now() + 1_200 >= deadlineAt || !routeCurrent()) return "unobserved";
  // Let Playwright's own scrolling settle before measuring the effect of
  // the actual user click. The browser's request gate is already sealed.
  await target.scrollIntoViewIfNeeded({ timeout: 500 });
  const before = await snapshot();
  if (before.kind !== "target") return before.kind;
  await target.click({ timeout: 750 });
  const observeUntil = Date.now() + 1_100;
  while (Date.now() < Math.min(observeUntil, deadlineAt)) {
    if (!routeCurrent()) return "unobserved";
    const after = await snapshot();
    if (after.kind !== "target" || after.expectedHash !== before.expectedHash) return "unobserved";
    const hashChanged = before.currentHash !== after.currentHash && after.currentHash === before.expectedHash;
    const scrolledToTarget = !before.visible && Math.abs(after.scrollY - before.scrollY) > 1;
    if (after.visible && (hashChanged || scrolledToTarget)) return "observed";
    await page.waitForTimeout(80);
  }
  return Date.now() < deadlineAt && before.currentHash !== before.expectedHash ? "contradicted" : "unobserved";
}

export async function probeCustomerMotion(input: {
  browser: Browser;
  previewUrl: string;
  plan: CustomerMotionPlan;
  deadlineAt: number;
}): Promise<CustomerMotionEvidence> {
  const { plan, previewUrl, deadlineAt } = input;
  const evidence: CustomerMotionEvidence = {
    target: plan.target, route: plan.route, hover: "unobserved", repeat: "unobserved",
    focus: "unobserved", reducedMotion: "unobserved", anchor: "unobserved",
  };
  const homeUrl = customerRouteUrl(previewUrl, "/");
  if (!homeUrl) return evidence;
  const homePath = new URL(homeUrl).pathname;
  const enoughTime = () => Date.now() + OBSERVATION_MS + 300 < deadlineAt;

  async function run(reduced: boolean) {
    if (!enoughTime()) return;
    const opened = await openCustomerProbePage({
      ...input, route: plan.route, reducedMotion: reduced ? "reduce" : "no-preference",
      ...(reduced ? { viewport: { width: 390, height: 844 } } : {}),
    });
    if (!opened) return;
    const { page, sealNetwork } = opened;
    const routeCurrent = () => customerSiteRoute(previewUrl, page.url()) === plan.route;
    let anchorTarget: Locator | null = null;
    try {
      const ready = await waitForCustomerProbeTarget(page, async () => {
        const target = await locateMotionTarget(page, plan, homePath);
        return target ? { target } : null;
      }, deadlineAt - OBSERVATION_MS - 300);
      const target = ready?.target;
      if (!target || !routeCurrent()) return;
      await sealNetwork();
      if (!reduced && plan.preserveAnchor) anchorTarget = target;
      async function hover() {
        if (!enoughTime() || !await movePointerAway(page, target!)) return null;
        const baseline = await motionFrames(target!, 100, 500);
        const timeout = Math.min(800, Math.max(1, deadlineAt - Date.now() - OBSERVATION_MS));
        await target!.hover({ timeout });
        if (!enoughTime() || !await target!.evaluate((element) => element.matches(":hover"), undefined, { timeout: 500 })) return null;
        const frames = await motionFrames(target!, OBSERVATION_MS, Math.min(1_200, deadlineAt - Date.now()));
        return routeCurrent() ? { baseline, frames } : null;
      }

      const hovered = await hover();
      if (hovered) {
        const { baseline, frames } = hovered;
        if (reduced) {
          const prefersReduced = await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
          const steadyPaint = Object.keys(frames.at(-1)?.paint ?? {}).length > 0;
          const visualChange = JSON.stringify(baseline.at(-1)?.paint) !== JSON.stringify(frames.at(-1)?.paint);
          if (prefersReduced) evidence.reducedMotion = moves(frames, false) || !steadyPaint ? "contradicted"
            : visualChange ? "observed" : "unobserved";
        } else if (!moves(baseline, plan.sweep)) {
          evidence.hover = moves(frames, plan.sweep) ? "observed" : "contradicted";
        }
      }
      if (reduced || !routeCurrent()) return;

      if (plan.repeat && evidence.hover === "observed") {
        const again = await hover();
        if (again && !moves(again.baseline, plan.sweep)) {
          evidence.repeat = moves(again.frames, plan.sweep) ? "observed" : "contradicted";
        }
      }
      if (!plan.focus || !enoughTime() || !await movePointerAway(page, target)) return;
      if (await target.evaluate((element) => (element as HTMLElement).tabIndex < 0, undefined, { timeout: 500 })) {
        evidence.focus = "contradicted";
        return;
      }
      const baseline = await motionFrames(target, 100, 500);
      for (let index = 0; index < 25 && enoughTime(); index += 1) {
        await page.keyboard.press("Tab");
        const focused = await target.evaluate((element) => element.matches(":focus-visible"), undefined, { timeout: 500 });
        if (!routeCurrent()) return;
        if (!focused) continue;
        const frames = await motionFrames(target, plan.focus === "animated" ? OBSERVATION_MS : 120, 750);
        const visibleFocus = frames.some(({ focus }) => focus !== baseline.at(-1)?.focus);
        if (routeCurrent()) evidence.focus = (plan.focus === "animated" ? moves(frames, plan.sweep) : visibleFocus)
          ? "observed" : "contradicted";
        return;
      }
    } catch {
      // Navigation, ambiguity and an exhausted probe are not evidence of failure.
    } finally {
      if (anchorTarget) {
        evidence.anchor = await verifyPriceAnchor(page, anchorTarget, routeCurrent, deadlineAt)
          .catch(() => "unobserved");
      }
      await page.close().catch(() => undefined);
    }
  }

  await run(false);
  if (plan.reducedMotion) await run(true);
  return evidence;
}
