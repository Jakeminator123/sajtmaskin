export const ROUTE_PLAN_SITE_TYPES = [
  "one-page",
  "brochure",
  "content-heavy",
  "app-shell",
] as const;
export type RoutePlanSiteType = (typeof ROUTE_PLAN_SITE_TYPES)[number];

export function isRoutePlanSiteType(value: unknown): value is RoutePlanSiteType {
  return (
    typeof value === "string" &&
    (ROUTE_PLAN_SITE_TYPES as readonly string[]).includes(value)
  );
}

export type RoutePlanSource = "brief" | "prompt" | "scaffold";

/** Ordered route-plan contributors (e.g. prompt patterns then scaffold defaults). */
export interface RoutePlanProvenance {
  /** Drives planning UX and BuildSpec: brief wins, else scaffold if it changed IA, else prompt. */
  primarySource: RoutePlanSource;
  /** All sources that contributed routes or structure (stable order). */
  sources: RoutePlanSource[];
}

export interface PlannedRoute {
  path: string;
  name: string;
  intent: string;
  required: boolean;
}

/**
 * A planned page the first build did not make (ägarbeslut 2026-12-10). Its
 * topic is a short section on the home page; a follow-up build can make it a
 * page of its own. Customer-facing text, Swedish.
 */
export interface SuggestedPage {
  path: string;
  name: string;
  /** Two or three sentences: what the page holds and how it is built. */
  summary: string;
  /** In-page anchor of the home page section that carries the topic today. */
  anchor: string;
}

export interface RoutePlan {
  provenance: RoutePlanProvenance;
  siteType: RoutePlanSiteType;
  reason: string;
  routes: PlannedRoute[];
  /**
   * Set when the user stated a page count ("3 sidor", Byggval), or when a
   * website's first build fell back to `DEFAULT_FIRST_BUILD_PAGE_COUNT`
   * (`pageCountSource` "default").
   */
  explicitPageCount?: number;
  /** "default" when `explicitPageCount` is the first build's default, not the customer's choice. */
  pageCountSource?: "customer" | "default";
  /** First build only: planned pages left out of this round, as suggestions. */
  suggestedPages?: SuggestedPage[];
  /**
   * "customer-parts" when the suggestions are the parts the customer chose on
   * the mail link (`pageTopics`): those parts are already full sections of the
   * start page through the campaign context, so no short teaser section or
   * teaser instruction is added for them. "campaign" for the campaign's first
   * build without chosen parts: its left-out pages are sections built like the
   * start page's others, the draft's own section on the topic when it has one,
   * never short teasers (SKISSGOLV2). Omitted for the plan's own left-out pages
   * on every other build.
   */
  suggestedPagesSource?: "customer-parts" | "campaign";
  /**
   * With suggestions only: brief page paths the plan renamed to the scaffold's
   * route (`/produkter` → `/products`), so the brief scoping keeps their pages.
   */
  briefPathAliases?: Record<string, string>;
}

export function isExplicitOnePagePlan(plan: RoutePlan | null | undefined): boolean {
  return plan?.explicitPageCount === 1 && plan.siteType === "one-page" &&
    plan.routes.length === 1 && plan.routes[0]?.path === "/";
}

export function isRoutePlanSource(value: unknown): value is RoutePlanSource {
  return value === "brief" || value === "prompt" || value === "scaffold";
}
