/**
 * Sidor ur tolkningen (plan docs/plans/active/
 * 2026-12-08-tolkning-i-stallet-for-ord §4 rad 26, PR-8). Point: `routePlan`
 * in `config/ai_models/manifest.json` `matching`.
 *
 * - `keyword` (default): `buildRoutePlan` as today, including the page-word
 *   banks (`route-patterns.ts`) and named-page phrases in the order.
 * - `shadow`: today's plan decides; the plan without page words is computed
 *   next to it and the path difference is logged as `[interpretation] diff`.
 * - `interpretation`: the first build plans pages from the brief, Byggval and
 *   literal `/paths` only (`promptPages: false`).
 *
 * Follow-ups stay on today's path: adding and removing pages there belongs to
 * the turn interpretation (`turn.pages`, PR-6).
 */
import { getInterpretationMode, type InterpretationMode } from "@/lib/ai-models/load-manifest";
import { logInterpretationShadowDiff, type InterpretationDiff } from "../orchestrate/interpretation-shadow";
import { buildRoutesFromBrief } from "./planning-helpers";
import { normalizeRoutePath } from "./path-utils";
import { buildRoutePlan } from "./route-plan-builder";
import type { RoutePlan } from "./route-plan-types";

type RoutePlanParams = Parameters<typeof buildRoutePlan>[0];

type RouteInterpretationDeps = {
  mode?: (point: "routePlan") => InterpretationMode;
  log?: (message: string, payload: InterpretationDiff) => void;
};

function routeIds(plan: RoutePlan): string[] {
  return plan.routes.map((route) => `route:${normalizeRoutePath(route.path)}`);
}

/** Route plan for one generation under `matching.routePlan`. */
export function planRoutes(params: RoutePlanParams, deps: RouteInterpretationDeps = {}): RoutePlan {
  return planRoutesWithShadow(params, deps).plan;
}

/**
 * Like `planRoutes`, and in `shadow` also returns the plan `interpretation`
 * would have chosen, so the build budget's shadow (`deriveBuildSpec`) is
 * computed on the same pages instead of today's.
 */
export function planRoutesWithShadow(
  params: RoutePlanParams,
  deps: RouteInterpretationDeps = {},
): { plan: RoutePlan; shadowPlan: RoutePlan | null } {
  const mode = params.generationMode === "init" ? (deps.mode ?? getInterpretationMode)("routePlan") : "keyword";
  if (mode === "interpretation") return { plan: buildRoutePlan({ ...params, promptPages: false }), shadowPlan: null };
  const plan = buildRoutePlan(params);
  if (mode !== "shadow") return { plan, shadowPlan: null };
  try {
    const interpreted = buildRoutePlan({ ...params, promptPages: false });
    logInterpretationShadowDiff({
      point: "routePlan",
      source: buildRoutesFromBrief(params.brief).length > 0 ? "brief" : "fallback",
      keyword: routeIds(plan),
      interpretation: routeIds(interpreted),
    }, { mode: () => "shadow", log: deps.log });
    return { plan, shadowPlan: interpreted };
  } catch (error) {
    console.warn("[interpretation] route shadow skipped:", error instanceof Error ? error.name : "unknown");
    return { plan, shadowPlan: null };
  }
}
