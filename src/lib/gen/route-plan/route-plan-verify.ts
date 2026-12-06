import { findMissingRequiredRoutes } from "./route-matchers";
import { isExplicitOnePagePlan, type PlannedRoute, type RoutePlan } from "./route-plan-types";

export function findMissingPlannedRoutes(
  routePlan: RoutePlan | null | undefined,
  actualRoutes: string[],
): PlannedRoute[] {
  if (!routePlan || routePlan.routes.length === 0) return [];
  return findMissingRequiredRoutes(routePlan.routes, actualRoutes);
}

export function findRetainedOnePageRoutes(routePlan: RoutePlan | null | undefined, actualRoutes: readonly string[]): string[] {
  return isExplicitOnePagePlan(routePlan) ? actualRoutes.filter((path) => path !== "/") : [];
}

export function describeRetainedOnePageRoute(path: string): string {
  return `Sidan ${path} finns kvar eftersom dess innehåll eller länkar inte kunde samlas säkert på startsidan.`;
}
