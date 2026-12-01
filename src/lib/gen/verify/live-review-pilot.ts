import type { Page } from "playwright-core";
import type { DesignPlan } from "@/lib/builder/design-plan";
import type { CustomerRenderPlan } from "./customer-render-evidence";
import { customerSiteRoute } from "./customer-render-browser";
import type { PilotTypography } from "./live-review-types";

/** Select one observable site-relative route for both pilot viewports. */
export function pilotReviewRoute(plan?: CustomerRenderPlan, design?: DesignPlan | null): string {
  const designRoute = design?.sectionDecisions.find((decision) =>
    decision.action === "change" && decision.route && !decision.route.includes("["))?.route;
  return plan?.controlRoute ?? plan?.motion?.route ?? designRoute ??
    plan?.checks.find((check) => check.routes.length === 1)?.routes[0] ?? "/";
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
  const remaining = () => Math.min(7_500, input.deadlineAt - Date.now());
  if (remaining() <= 0) return false;
  try {
    await page.waitForLoadState("load", { timeout: remaining() });
    if (remaining() <= 0 || customerSiteRoute(input.previewUrl, page.url()) !== input.route) return false;
    await page.waitForFunction(() => {
      if (document.readyState !== "complete" || document.fonts.status !== "loaded") return false;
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
    return Date.now() < input.deadlineAt && customerSiteRoute(input.previewUrl, page.url()) === input.route;
  } catch {
    return false;
  }
}

export async function collectPilotTypography(page: Page): Promise<NonNullable<PilotTypography["desktop"]>> {
  return page.evaluate(() => {
    const text = (value: string | null | undefined) => value?.trim().replace(/\s+/g, " ").slice(0, 100) ?? "";
    const samples: Array<{ section: string; label: string; family: string }> = [];
    for (const element of document.querySelectorAll<HTMLElement>("header a, h1, h2, h3, main strong, main span")) {
      if (samples.length >= 30) break;
      const style = getComputedStyle(element);
      if (!element.getClientRects().length || style.visibility !== "visible" || style.opacity === "0") continue;
      const label = text(element.innerText);
      if (!label || ((element.tagName === "STRONG" || element.tagName === "SPAN") &&
        !/^(?:från\s+)?\d[\d\s.,]*\s*(?:kr|sek)\b/i.test(label))) continue;
      const group = element.closest("header,footer,section");
      const section = text(group?.getAttribute("aria-label") || group?.querySelector("h1,h2,h3")?.textContent ||
        group?.id || group?.tagName || "main");
      const family = text(style.fontFamily);
      if (!family || samples.some((sample) => sample.section === section && sample.label === label)) continue;
      samples.push({ section, label, family });
    }
    return samples;
  }).catch(() => []);
}

export function findProtectedFontChange(input: {
  designPlan?: DesignPlan | null;
  pilot: { route: string; typography?: PilotTypography };
  previous?: PilotTypography;
}): { viewport: "desktop" | "mobile"; evidence: string } | null {
  const normal = (value: string) => value.normalize("NFC").trim().toLowerCase();
  const primaryFamily = (value: string) => normal((value.split(",")[0] ?? "").replace(/["']/g, ""));
  const decisions = input.designPlan?.sectionDecisions ?? [];
  for (const decision of decisions) {
    if (decision.action !== "preserve" || decision.aspect !== "typography" ||
      !decision.section || (decision.route && decision.route !== input.pilot.route)) continue;
    const section = normal(decision.section);
    if (decisions.some((candidate) => candidate.action === "change" && candidate.aspect === "typography" &&
      (!candidate.route || candidate.route === input.pilot.route) &&
      (!candidate.section || normal(candidate.section) === section))) continue;
    for (const viewport of ["desktop", "mobile"] as const) {
      for (const prior of input.previous?.[viewport] ?? []) {
        if (normal(prior.section) !== section) continue;
        const current = input.pilot.typography?.[viewport]?.find((sample) =>
          normal(sample.section) === section && normal(sample.label) === normal(prior.label));
        if (current && primaryFamily(current.family) !== primaryFamily(prior.family)) {
          return {
            viewport,
            evidence: `Beräknat typsnitt för ${current.label} i ${current.section}: ${prior.family} → ${current.family}.`.slice(0, 400),
          };
        }
      }
    }
  }
  return null;
}
