import type { BuildIntent } from "@/lib/builder/build-intent";
import { outsidePageSubject } from "@/lib/builder/page-subject";
import { stripFocusPointAppendix } from "@/lib/builder/focus-point-prompt";
import type { ScaffoldContractRoute, ScaffoldManifest } from "../scaffolds/types";
import { dedupePlannedRoutesInPlaceByLocale, localeAlternatePath } from "./locale-dedupe";
import { DEFAULT_FIRST_BUILD_PAGE_COUNT, MAX_ROUTES_PER_GENERATION } from "./page-ceiling";
import { customerAskedForPages } from "./first-build-page-scope";
import { describeSuggestedPages } from "./page-suggestions";
import { countsTowardPageCeiling, normalizeRoutePath } from "./path-utils";
import {
  applyPromptPatterns,
  applyScaffoldDefaults,
  buildRoutesFromBrief,
  collectExplicitRouteRemovals,
  collectScaffoldRequiredPaths,
  detectExplicitPageCount,
  extractExplicitNamedPages,
  extractExplicitPathPages,
  getEffectiveFeatureRouteExclusions,
  hasExplicitAddRouteIntent,
  hasExplicitOnePageWebsite,
  hasOnePageWording,
  neutralizeExplicitPageNameLiterals,
  scopeOnePageBrief,
  type ExplicitNamedPage,
  upsertRoute,
} from "./planning-helpers";
import { APP_ROUTE_PATTERNS, WEBSITE_ROUTE_PATTERNS } from "./route-patterns";
import type { PlannedRoute, RoutePlan, RoutePlanSiteType, RoutePlanSource, SuggestedPage } from "./route-plan-types";

/** The per-round page ceiling; it lives in `page-ceiling.ts` so client code can read it. */
export { MAX_ROUTES_PER_GENERATION };

/**
 * Absolute brake on routes per init round, even with named/required exemptions.
 * A prompt that lists 14 page names must still be cut so one generation does
 * not try to build a whole sitemap.
 */
export const ABSOLUTE_MAX_ROUTES_PER_GENERATION = 8;

type CeilingTrimClass = "keep" | "named" | "required" | "brief" | "guessed";

function canonicalizeSoleInitEquivalentPaths(
  briefRoutes: PlannedRoute[],
  explicitNamedPages: ExplicitNamedPage[],
  resolvedScaffold: ScaffoldManifest | null,
  generationMode: "init" | "followUp" | undefined,
): { briefRoutes: PlannedRoute[]; explicitNamedPages: ExplicitNamedPage[] } {
  if (
    generationMode === "followUp" ||
    (briefRoutes.length === 0 && explicitNamedPages.length === 0) ||
    !resolvedScaffold?.routeContract
  ) {
    return { briefRoutes, explicitNamedPages };
  }

  const contractRoutes: ScaffoldContractRoute[] = [
    ...resolvedScaffold.routeContract.requiredRoutes,
    ...resolvedScaffold.routeContract.optionalRoutes,
  ];
  const pathSources = [
    ...briefRoutes.map((route, index) => ({
      source: "brief" as const,
      index,
      path: normalizeRoutePath(route.path),
    })),
    ...explicitNamedPages.map((page, index) => ({
      source: "prompt" as const,
      index,
      path: normalizeRoutePath(page.path),
    })),
  ];
  let canonicalizedBriefRoutes: PlannedRoute[] | null = null;
  let canonicalizedNamedPages: ExplicitNamedPage[] | null = null;

  for (const contractRoute of contractRoutes) {
    if (!contractRoute.initEquivalentPaths?.length) continue;
    const canonicalPath = normalizeRoutePath(contractRoute.path);
    const equivalentFamily = new Set([
      canonicalPath,
      ...contractRoute.initEquivalentPaths.map((path) => normalizeRoutePath(path)),
    ]);
    const matchesByPath = new Map<string, typeof pathSources>();
    for (const pathSource of pathSources) {
      if (!equivalentFamily.has(pathSource.path)) continue;
      const matches = matchesByPath.get(pathSource.path) ?? [];
      matches.push(pathSource);
      matchesByPath.set(pathSource.path, matches);
    }

    // Decide across both authoritative init sources. Repeated declarations of
    // one normalized alias are duplicates; canonical + alias (or two distinct
    // aliases), even when split between prompt and brief, remain separate.
    if (matchesByPath.size !== 1) continue;
    const soleMatch = matchesByPath.entries().next().value;
    if (!soleMatch) continue;
    const [requestedPath, matches] = soleMatch;
    if (requestedPath === canonicalPath) continue;
    for (const match of matches) {
      if (match.source === "brief") {
        canonicalizedBriefRoutes ??= briefRoutes.map((route) => ({ ...route }));
        canonicalizedBriefRoutes[match.index] = {
          ...canonicalizedBriefRoutes[match.index]!,
          path: canonicalPath,
        };
      } else {
        canonicalizedNamedPages ??= explicitNamedPages.map((page) => ({ ...page }));
        canonicalizedNamedPages[match.index] = {
          ...canonicalizedNamedPages[match.index]!,
          path: canonicalPath,
        };
      }
    }
  }

  return {
    briefRoutes: canonicalizedBriefRoutes ?? briefRoutes,
    explicitNamedPages: canonicalizedNamedPages ?? explicitNamedPages,
  };
}

/** Absolute brake: required is most protected (trimmed last). */
const ABSOLUTE_CEILING_TRIM_ORDER = ["guessed", "brief", "named", "required"] as const;
/**
 * Explicit page count (ägarbeslut 2026-12-10): required scaffold routes sit on
 * top of the count and are never trimmed here, so named is trimmed last.
 */
const EXPLICIT_COUNT_TRIM_ORDER = ["guessed", "brief", "named"] as const;

/** Appended to the intent of a required scaffold route kept above an explicit page count. */
const FUNCTION_PAGE_INTENT =
  "The customer chose a page count; this page comes on top because the site's function requires it. Keep it focused on that function.";

/**
 * Ägarbeslut 2026-12-10: an explicit page count counts the customer's own
 * pages. A route the scaffold's function requires (auth-pages `/login`,
 * ecommerce `/products`) comes on top of it. Feature exclusions still win.
 * The route's locale alternate counts as the same page, because the locale
 * dedupe keeps the brief's `/blogg` in place of the blog scaffold's `/blog`.
 */
function collectCountExemptPaths(
  buildIntent: BuildIntent,
  resolvedScaffold: ScaffoldManifest | null,
  excludedPaths: ReadonlySet<string> | undefined,
): Set<string> {
  const exempt = new Set<string>();
  for (const path of collectScaffoldRequiredPaths(buildIntent, resolvedScaffold)) {
    if (path === "/" || excludedPaths?.has(path)) continue;
    exempt.add(path);
    const alternate = localeAlternatePath(path);
    if (alternate && !excludedPaths?.has(alternate)) exempt.add(alternate);
  }
  return exempt;
}

function markFunctionPages(routes: PlannedRoute[], exemptPaths: ReadonlySet<string>): number {
  let marked = 0;
  for (let i = 0; i < routes.length; i += 1) {
    const route = routes[i]!;
    if (!exemptPaths.has(normalizeRoutePath(route.path)) || !countsTowardPageCeiling(route.path)) continue;
    routes[i] = { ...route, intent: `${route.intent} ${FUNCTION_PAGE_INTENT}` };
    marked += 1;
  }
  return marked;
}

function classifyCeilingTrim(
  route: PlannedRoute,
  frozenRoutePaths: Set<string>,
  namedPaths: Set<string>,
  namedNames: Set<string>,
  scaffoldRequiredPaths: Set<string>,
  briefRoutePaths: Set<string>,
): CeilingTrimClass {
  const path = normalizeRoutePath(route.path);
  if (path === "/" || frozenRoutePaths.has(path)) return "keep";

  const matches: CeilingTrimClass[] = [];
  if (namedPaths.has(path) || namedNames.has(route.name.trim().toLowerCase())) {
    matches.push("named");
  }
  if (scaffoldRequiredPaths.has(path)) matches.push("required");
  if (briefRoutePaths.has(path)) matches.push("brief");
  if (matches.length === 0) return "guessed";

  // Among matching classes, pick the most protected one. Named+required is
  // therefore required: kept at the absolute brake and on top of an explicit
  // page count.
  let best: CeilingTrimClass = matches[0]!;
  let bestIdx = -1;
  for (const cls of matches) {
    const idx = (ABSOLUTE_CEILING_TRIM_ORDER as readonly CeilingTrimClass[]).indexOf(cls);
    if (idx > bestIdx) {
      bestIdx = idx;
      best = cls;
    }
  }
  return best;
}

function trimRoutesOverCeiling(
  routes: PlannedRoute[],
  limit: number,
  classesToTrim: ReadonlySet<CeilingTrimClass>,
  classify: (route: PlannedRoute) => CeilingTrimClass,
  score: (routes: PlannedRoute[]) => number,
): number {
  let trimmed = 0;
  for (let i = routes.length - 1; i >= 0 && score(routes) > limit; i -= 1) {
    const cls = classify(routes[i]!);
    if (cls === "keep" || !classesToTrim.has(cls)) continue;
    routes.splice(i, 1);
    trimmed += 1;
  }
  return trimmed;
}

function countCeilingRoutes(
  routes: PlannedRoute[],
  predicate: (route: PlannedRoute) => boolean = () => true,
): number {
  return routes.reduce((count, route) => {
    if (!countsTowardPageCeiling(route.path) || !predicate(route)) return count;
    return count + 1;
  }, 0);
}

function inferSiteType(buildIntent: BuildIntent, routeCount: number, productWorkspace: boolean): RoutePlanSiteType {
  if (buildIntent === "app" && (productWorkspace || routeCount > 1)) return "app-shell";
  if (routeCount <= 1) return "one-page";
  if (routeCount <= 5) return "brochure";
  return "content-heavy";
}

export function buildRoutePlan(params: {
  prompt: string;
  /** Raw customer order when the planning prompt was expanded by Briefing. */
  originalCustomerPrompt?: string;
  buildIntent: BuildIntent;
  brief?: Record<string, unknown> | null;
  resolvedScaffold: ScaffoldManifest | null;
  generationMode?: "init" | "followUp";
  existingRoutePaths?: string[];
  excludedFeatureRoutePaths?: ReadonlySet<string>;
  /**
   * Project locale used to dedupe locale-alternate route pairs (e.g. /blogg vs
   * /blog, /kontakt vs /contact). Defaults to "sv" because Sajtmaskin's
   * generated sites render `<html lang="sv">` unless explicitly overridden.
   * Pass "en" (or any non-sv locale) to keep English route variants instead.
   */
  locale?: string;
  /**
   * Byggval (init controls): structured page-count hint. Takes precedence
   * over `detectExplicitPageCount(prompt)` when both are present. Same
   * 1–20 range as the prompt-text path; out-of-range values are ignored.
   */
  pageCountHint?: number | null;
  /**
   * `false` (plan 2026-12-08 PR-8, `matching.routePlan` = `interpretation`,
   * first build): page-word banks are not read and named-page phrases in the
   * order add no routes. Pages come from the brief, Byggval and literal
   * `/paths`; a brief page the order names keeps the ceiling exemption for
   * named pages. Without brief pages the plan is the home page plus scaffold
   * defaults.
   */
  promptPages?: boolean;
  /**
   * A website's first-build page count when the customer chose none
   * (`DEFAULT_FIRST_BUILD_PAGE_COUNT` when omitted). `null` turns the default
   * off, so the per-round ceiling alone applies as before 2026-12-10.
   */
  firstBuildPageCount?: number | null;
  /**
   * The parts the customer chose for the site (the mail link's plan), as
   * suggestions. On a first website build with a page count they replace the
   * suggestions from the left-out routes, so every chosen part that is not a
   * kept page is saved.
   */
  pageTopics?: readonly SuggestedPage[] | null;
  /**
   * The campaign's first build (SKISSGOLV). Without chosen parts its left-out
   * pages are still saved, but never as short teaser sections: the start page
   * follows the draft's sections, each built out as the campaign context says
   * (`suggestedPagesSource: "campaign"`).
   */
  campaignFirstBuild?: boolean;
}): RoutePlan {
  const { prompt: rawPrompt, buildIntent, brief, resolvedScaffold, generationMode, existingRoutePaths = [], locale = "sv", pageCountHint = null } = params;
  // Focus-point appendix identifies *which element* was marked (e.g. link text
  // PORTFOLIO) — never feed that into keyword route inference.
  const original = params.originalCustomerPrompt;
  const hasOriginalPageScope = generationMode !== "followUp" && buildIntent === "website" && original && hasOnePageWording(original);
  const prompt = stripFocusPointAppendix(hasOriginalPageScope ? original : rawPrompt);
  if (hasExplicitOnePageWebsite(params.originalCustomerPrompt ?? prompt, buildIntent, generationMode)) {
    const home = buildRoutesFromBrief(scopeOnePageBrief(brief ?? null))[0];
    const sources: RoutePlanSource[] = home ? ["prompt", "brief"] : ["prompt"];
    return {
      provenance: { primarySource: "prompt", sources },
      siteType: "one-page",
      explicitPageCount: 1,
      reason: "The customer explicitly ordered one page. Deliver all requested content on / as sections and use in-page anchor navigation.",
      routes: [{
        path: "/",
        name: home?.name ?? "Home",
        intent: "Implement all requested sections on this page. Link navigation to the sections by ID.",
        required: true,
      }],
    };
  }
  const readsPromptPages = params.promptPages !== false;
  const explicitPathPages = extractExplicitPathPages(stripFocusPointAppendix(params.originalCustomerPrompt ?? prompt));
  const routes: PlannedRoute[] = [];
  const rawBriefRoutes = buildRoutesFromBrief(brief);
  const promptNamedPages = extractExplicitNamedPages(prompt, {
    includeSubjects: generationMode === "followUp" && hasExplicitAddRouteIntent(prompt),
    buildIntent,
  });
  // Without prompt pages a named page never adds a route, but a brief page the
  // customer named keeps its "named" class, so the soft ceiling's exemption for
  // explicitly ordered pages still holds.
  const briefPathKeys = new Set(rawBriefRoutes.map((route) => normalizeRoutePath(route.path)));
  const briefNameKeys = new Set(rawBriefRoutes.map((route) => route.name.trim().toLowerCase()));
  const namedPages = readsPromptPages
    ? promptNamedPages
    : promptNamedPages.filter((page) =>
        briefPathKeys.has(normalizeRoutePath(page.path)) || briefNameKeys.has(page.name.trim().toLowerCase()));
  const { briefRoutes, explicitNamedPages } = canonicalizeSoleInitEquivalentPaths(
    rawBriefRoutes,
    [
      ...namedPages,
      ...explicitPathPages,
    ],
    resolvedScaffold,
    generationMode,
  );
  const hasBriefRoutes = briefRoutes.length > 0;
  const normalizedExistingPaths = Array.from(
    new Set(
      existingRoutePaths
        .map((path) => normalizeRoutePath(path))
        .filter((path) => typeof path === "string" && path.length > 0),
    ),
  );
  const useFollowUpFreeze = generationMode === "followUp" && normalizedExistingPaths.length > 0;
  const excludedFeatureRoutePaths = getEffectiveFeatureRouteExclusions(brief, params.excludedFeatureRoutePaths);
  const explicitRouteRemovals = useFollowUpFreeze
    ? collectExplicitRouteRemovals(prompt, buildIntent, normalizedExistingPaths)
    : new Set<string>();
  const explicitAddRouteIntent =
    hasExplicitAddRouteIntent(prompt) || explicitNamedPages.length > 0;
  let promptAddedRoutes = false;

  const productWorkspace = buildIntent === "app" && resolvedScaffold?.id !== "base-nextjs";
  const rootName = productWorkspace ? "Dashboard" : "Home";
  const appRootIntent = productWorkspace
    ? "Use the root route as the main product workspace or dashboard."
    : "Use the root route for the primary app experience described in the request.";

  const routeNameFromPath = (path: string): string => {
    if (path === "/") {
      return rootName;
    }
    const label = path
      .replace(/^\/+/, "")
      .split("/")
      .filter(Boolean)
      .map((segment) => segment.replace(/[-_]/g, " "))
      .join(" ")
      .trim();
    return label ? label.charAt(0).toUpperCase() + label.slice(1) : "Route";
  };

  if (useFollowUpFreeze) {
    for (const existingPath of normalizedExistingPaths) {
      if (explicitRouteRemovals.has(existingPath)) {
        continue;
      }
      const isRoot = existingPath === "/";
      upsertRoute(routes, {
        path: existingPath,
        name: routeNameFromPath(existingPath),
        intent: isRoot
          ? "Keep the root route as the primary entry point while applying follow-up changes."
          : `Preserve the existing ${routeNameFromPath(existingPath)} route unless the user explicitly asks to remove it.`,
        required: isRoot,
      });
    }
  }

  // Track brief-origin routes separately so cap-enforced trim can drop
  // prompt-pattern / scaffold-default routes (which also use required:true)
  // without ever dropping the user's brief-defined pages.
  const briefRoutePaths = new Set<string>();
  if (hasBriefRoutes) {
    if (useFollowUpFreeze && !explicitAddRouteIntent) {
      const existingSet = new Set(routes.map((route) => normalizeRoutePath(route.path)));
      for (const briefRoute of briefRoutes) {
        const normalizedBriefPath = normalizeRoutePath(briefRoute.path);
        if (!existingSet.has(normalizedBriefPath)) continue;
        upsertRoute(routes, briefRoute);
        briefRoutePaths.add(normalizedBriefPath);
      }
    } else {
      for (const briefRoute of briefRoutes) {
        upsertRoute(routes, briefRoute);
        briefRoutePaths.add(normalizeRoutePath(briefRoute.path));
      }
    }
  }

  if (buildIntent === "app") {
    if (!useFollowUpFreeze && !hasBriefRoutes) {
      upsertRoute(routes, {
        path: "/",
        name: rootName,
        intent: appRootIntent,
        required: true,
      });
      promptAddedRoutes = true;
    }
    if (!useFollowUpFreeze || explicitAddRouteIntent) {
      for (const named of explicitNamedPages) {
        upsertRoute(routes, {
          path: named.path,
          name: named.name,
          intent: `Implement the explicitly requested ${named.name} page.`,
          required: true,
        });
        promptAddedRoutes = true;
      }
      const patternPrompt = neutralizeExplicitPageNameLiterals(
        outsidePageSubject(prompt) ?? prompt,
        explicitNamedPages.map((page) => page.name),
      );
      promptAddedRoutes =
        (readsPromptPages && applyPromptPatterns(patternPrompt, APP_ROUTE_PATTERNS, routes)) || promptAddedRoutes;
    }
  } else {
    if (!useFollowUpFreeze && !hasBriefRoutes) {
      upsertRoute(routes, {
        path: "/",
        name: "Home",
        intent: "Use the root route for the primary landing page or homepage.",
        required: true,
      });
      promptAddedRoutes = true;
    }
    if (!useFollowUpFreeze || explicitAddRouteIntent) {
      for (const named of explicitNamedPages) {
        upsertRoute(routes, {
          path: named.path,
          name: named.name,
          intent: `Implement the explicitly requested ${named.name} page.`,
          required: true,
        });
        promptAddedRoutes = true;
      }
      const patternPrompt = neutralizeExplicitPageNameLiterals(
        outsidePageSubject(prompt) ?? prompt,
        explicitNamedPages.map((page) => page.name),
      );
      promptAddedRoutes =
        (readsPromptPages && applyPromptPatterns(patternPrompt, WEBSITE_ROUTE_PATTERNS, routes)) || promptAddedRoutes;
    }
  }

  // Ensure a root route exists even when brief pages didn't map to `/`.
  // A multi-page site without `/` leads to broken IA and missing homepage.
  if (!useFollowUpFreeze && !routes.some((r) => normalizeRoutePath(r.path) === "/")) {
    upsertRoute(routes, {
      path: "/",
      name: rootName,
      intent: buildIntent === "app"
        ? appRootIntent
        : "Use the root route for the primary landing page or homepage.",
      required: true,
    });
  }

  if (explicitRouteRemovals.size || excludedFeatureRoutePaths?.size) {
    for (let i = routes.length - 1; i >= 0; i -= 1) {
      const normalizedPath = normalizeRoutePath(routes[i]!.path);
      if (normalizedPath !== "/" && (explicitRouteRemovals.has(normalizedPath) || excludedFeatureRoutePaths?.has(normalizedPath))) {
        routes.splice(i, 1);
      }
    }
  }

  // Compute explicit page-count cap upfront so scaffold defaults respect it
  // (e.g. "snickerifirma 2 sidor" should not trigger ecommerce auto-adding
  // /products + /cart on top of the brief's 2 pages). The structured Byggval
  // hint wins over prompt-text detection when both are present.
  const structuredPageCount =
    typeof pageCountHint === "number" &&
    Number.isInteger(pageCountHint) &&
    pageCountHint >= 1 &&
    pageCountHint <= 20
      ? pageCountHint
      : null;
  const pageCount = structuredPageCount ?? detectExplicitPageCount(prompt);
  const customerPageCount = pageCount === 1 && explicitPathPages.length > 0 ? null : pageCount;
  // Ägarbeslut 2026-12-10: a website's first build without a chosen count makes
  // DEFAULT_FIRST_BUILD_PAGE_COUNT pages. It then runs the same trim as a chosen
  // count, so pages the site's function requires come on top, and the planned
  // pages it leaves out become `suggestedPages`. Apps and follow-ups keep the ceiling.
  // A choice in the customer's own words is never dropped: pages they named
  // ("Sidor: Start, Historik, …", "/legal"), asked for ("en sida för priser",
  // "flera sidor", "kontaktsidan"; `customerAskedForPages`) or counted ("3
  // sidor", read exactly as before the default) turn the default off, and the
  // order is planned as before.
  // `customerAskedForPages` reads page words (plan §4 rad 26), so it follows
  // `promptPages`: under `matching.routePlan: interpretation` only the brief,
  // Byggval's count, the text's count, literal `/paths` and brief pages the
  // order names decide.
  const firstBuildPageCount = params.firstBuildPageCount === undefined
    ? DEFAULT_FIRST_BUILD_PAGE_COUNT
    : params.firstBuildPageCount;
  const customerWords = stripFocusPointAppendix(params.originalCustomerPrompt ?? prompt);
  const customerChoseCount = customerPageCount !== null;
  const customerNamedPages =
    explicitNamedPages.some(({ path }) => normalizeRoutePath(path) !== "/") ||
    (readsPromptPages && customerAskedForPages(customerWords));
  const firstBuildDefault =
    typeof firstBuildPageCount === "number" &&
    Number.isInteger(firstBuildPageCount) &&
    firstBuildPageCount >= 1 &&
    !customerChoseCount &&
    !customerNamedPages &&
    // "one-page site plus a separate contact page": the customer scoped the pages.
    !hasOriginalPageScope &&
    buildIntent === "website" &&
    generationMode === "init" &&
    normalizedExistingPaths.length === 0;
  const requestedExplicitPageCount = firstBuildDefault ? firstBuildPageCount : customerPageCount;
  // Clamp to the per-round ceiling before anything reads the value, so neither
  // `reason` nor `siteType` can promise more pages than the cap below allows.
  // Follow-ups keep the raw number: their ceiling counts new routes only, and
  // the frozen set is not known to be under it.
  const earlyExplicitPageCount =
    requestedExplicitPageCount !== null && !useFollowUpFreeze
      ? Math.min(requestedExplicitPageCount, MAX_ROUTES_PER_GENERATION)
      : requestedExplicitPageCount;
  // Required scaffold routes come on top of an explicit init page count and
  // never count toward it (ägarbeslut 2026-12-10).
  const countExemptPaths =
    !useFollowUpFreeze && earlyExplicitPageCount !== null
      ? collectCountExemptPaths(buildIntent, resolvedScaffold, excludedFeatureRoutePaths)
      : new Set<string>();
  const countsTowardExplicitCount = (route: PlannedRoute): boolean =>
    !countExemptPaths.has(normalizeRoutePath(route.path));
  const pathsBeforeScaffoldDefaults = new Set(
    routes.map((route) => normalizeRoutePath(route.path)),
  );
  const skipScaffoldDefaults =
    earlyExplicitPageCount !== null &&
    countCeilingRoutes(routes, countsTowardExplicitCount) >= earlyExplicitPageCount;
  if (!useFollowUpFreeze && !skipScaffoldDefaults) {
    // A home-only brief describes the main screen. Once the brief or customer
    // specifies other destinations, keep optional demo routes out of that plan.
    const workspaceHasPagePlan = buildIntent === "app" && (
      briefRoutes.some(({ path }) => normalizeRoutePath(path) !== "/") ||
      explicitNamedPages.length > 0
    );
    applyScaffoldDefaults(buildIntent, resolvedScaffold, routes, excludedFeatureRoutePaths, !workspaceHasPagePlan);
  } else if (!useFollowUpFreeze) {
    // The count is already met: only the routes the scaffold requires join.
    applyScaffoldDefaults(buildIntent, resolvedScaffold, routes, excludedFeatureRoutePaths, false);
  }
  const scaffoldAddedPaths = new Set(
    routes
      .map((route) => normalizeRoutePath(route.path))
      .filter((path) => !pathsBeforeScaffoldDefaults.has(path)),
  );
  const scaffoldAddedRoutes = scaffoldAddedPaths.size > 0;
  const scaffoldRequiredPaths = collectScaffoldRequiredPaths(
    buildIntent,
    resolvedScaffold,
  );

  // Symmetric downward trim: detectExplicitPageCount is also used below to
  // boost route counts upward (Math.max). Without this trim the user's
  // explicit "2 sidor" gets silently overridden when brief + scaffold +
  // patterns produce more. Trim happens in two passes:
  //   pass 1: drop routes flagged required:false (rare — most adders use true,
  //           optional scaffold routes use false)
  //   pass 2: drop routes that are not from the brief and not "/"
  // Pass 1 counts every route, required function pages too, so an optional
  // scaffold route (auth-pages `/signup`) never takes the slot that a function
  // page on top of the count frees (granskningen av #2108, F4). Pass 2 counts
  // the customer's own pages only.
  // Brief-origin routes are exempt here, but no longer survive the run: the
  // per-round ceiling below trims whatever is still over the stricter of the cap
  // and the ceiling, brief or not.
  const routesBeforeTrim = useFollowUpFreeze ? [] : [...routes];
  let trimmedRouteCount = 0;
  const explicitCountScore = (): number => countCeilingRoutes(routes, countsTowardExplicitCount);
  if (
    !useFollowUpFreeze &&
    earlyExplicitPageCount !== null &&
    countCeilingRoutes(routes) > earlyExplicitPageCount
  ) {
    for (
      let i = routes.length - 1;
      i >= 0 && countCeilingRoutes(routes) > earlyExplicitPageCount;
      i -= 1
    ) {
      const candidate = routes[i]!;
      if (!countsTowardPageCeiling(candidate.path)) continue;
      if (candidate.required) continue;
      if (!countsTowardExplicitCount(candidate)) continue;
      if (normalizeRoutePath(candidate.path) === "/") continue;
      routes.splice(i, 1);
      trimmedRouteCount += 1;
    }
    for (
      let i = routes.length - 1;
      i >= 0 && explicitCountScore() > earlyExplicitPageCount;
      i -= 1
    ) {
      const candidate = routes[i]!;
      const normalizedPath = normalizeRoutePath(candidate.path);
      if (!countsTowardPageCeiling(normalizedPath)) continue;
      if (normalizedPath === "/") continue;
      if (briefRoutePaths.has(normalizedPath)) continue;
      if (countExemptPaths.has(normalizedPath)) continue;
      routes.splice(i, 1);
      trimmedRouteCount += 1;
    }
  }

  // Dedupe locale-alternate route pairs (e.g. /blog ↔ /blogg) before the plan
  // is serialized for the LLM. Without this, brief + scaffold can produce both
  // variants and the LLM emits inconsistent links across them.
  dedupePlannedRoutesInPlaceByLocale(routes, locale);

  // Per-round ceiling. Runs last so it sees the final path set: locale dedupe may
  // already have removed a pair.
  //
  // The effective limit is the STRICTER of the ceiling and an explicit page count.
  // The explicit-count trim above deliberately exempts brief routes, so a
  // five-page brief against "2 sidor" reaches this point with five routes; taking
  // only the ceiling would settle on three and quietly ignore the stricter choice.
  //
  // Only level-1 and level-2 routes score against the ceiling. Level 3
  // (deeper or dynamic) is kept and ignored by the score — the scaffold
  // routeContract owns those templates, not the cap.
  //
  // Trimming from the end respects the insertion order used above — brief pages,
  // then explicitly named pages, then keyword patterns, then scaffold defaults —
  // so the least user-driven routes go first. Unnamed brief pages are still
  // trimmed at the soft ceiling. Init rounds keep prompt-named pages and required
  // scaffold companions above 4, then cut at ABSOLUTE_MAX_ROUTES_PER_GENERATION
  // (guessed → brief → named → required). An explicit lower count still wins
  // over guessed, brief and named pages (in that order), but required scaffold
  // routes sit on top of it and are never cut there (ägarbeslut 2026-12-10). A
  // route that matches several classes is classified as its most protected
  // match, so named+required is required in both branches below.
  const effectiveRouteCeiling =
    !useFollowUpFreeze && earlyExplicitPageCount !== null
      ? Math.min(MAX_ROUTES_PER_GENERATION, earlyExplicitPageCount)
      : MAX_ROUTES_PER_GENERATION;
  const frozenRoutePaths = useFollowUpFreeze
    ? new Set(normalizedExistingPaths)
    : new Set<string>();
  const namedPaths = new Set(
    explicitNamedPages.map((page) => normalizeRoutePath(page.path)),
  );
  const namedNames = new Set(
    explicitNamedPages.map((page) => page.name.trim().toLowerCase()),
  );
  const allowCeilingExemptions =
    !useFollowUpFreeze &&
    (earlyExplicitPageCount === null ||
      earlyExplicitPageCount >= MAX_ROUTES_PER_GENERATION);
  const classify = (route: PlannedRoute): CeilingTrimClass => {
    // Level 3 is not a ceiling class — leave classifyCeilingTrim's
    // named/required/brief/guessed semantics untouched.
    if (!countsTowardPageCeiling(route.path)) return "keep";
    return classifyCeilingTrim(
      route,
      frozenRoutePaths,
      namedPaths,
      namedNames,
      scaffoldRequiredPaths,
      briefRoutePaths,
    );
  };
  const totalScore = (current: PlannedRoute[]): number =>
    countCeilingRoutes(
      current,
      (route) => !frozenRoutePaths.has(normalizeRoutePath(route.path)),
    );
  const softScore = (current: PlannedRoute[]): number =>
    countCeilingRoutes(current, (route) => {
      const cls = classify(route);
      return cls === "keep" || cls === "brief" || cls === "guessed";
    });
  let ceilingTrimmedCount = 0;
  let absoluteCeilingApplied = false;
  if (useFollowUpFreeze) {
    let newRouteCount = totalScore(routes);
    for (let i = routes.length - 1; i >= 0 && newRouteCount > effectiveRouteCeiling; i -= 1) {
      const normalizedPath = normalizeRoutePath(routes[i]!.path);
      if (normalizedPath === "/") continue;
      if (frozenRoutePaths.has(normalizedPath)) continue;
      if (!countsTowardPageCeiling(normalizedPath)) continue;
      routes.splice(i, 1);
      newRouteCount -= 1;
      ceilingTrimmedCount += 1;
    }
  } else if (allowCeilingExemptions) {
    // Soft cap counts home + unnamed brief + keyword guesses (level 1/2 only).
    // Named pages and required scaffold companions may sit above 4 until the
    // absolute brake.
    ceilingTrimmedCount += trimRoutesOverCeiling(
      routes,
      effectiveRouteCeiling,
      new Set(["guessed"]),
      classify,
      softScore,
    );
    ceilingTrimmedCount += trimRoutesOverCeiling(
      routes,
      effectiveRouteCeiling,
      new Set(["brief"]),
      classify,
      softScore,
    );
    if (totalScore(routes) > ABSOLUTE_MAX_ROUTES_PER_GENERATION) {
      absoluteCeilingApplied = true;
      // Named yields before required here. A scaffold's own files hardcode links
      // to its required routes (ecommerce links /products from header, footer and
      // hero), so cutting one ships dead links, while a cut named page is visible
      // and can be asked for again in a later round.
      for (const cls of ABSOLUTE_CEILING_TRIM_ORDER) {
        ceilingTrimmedCount += trimRoutesOverCeiling(
          routes,
          ABSOLUTE_MAX_ROUTES_PER_GENERATION,
          new Set([cls]),
          classify,
          totalScore,
        );
      }
    }
  } else {
    // Required scaffold routes, also under their locale alternate (`/blogg`
    // for the blog scaffold's `/blog`), neither count toward the explicit
    // count nor get trimmed by it.
    const classifyStrict = (route: PlannedRoute): CeilingTrimClass => {
      const cls = classify(route);
      return cls !== "keep" && countExemptPaths.has(normalizeRoutePath(route.path)) ? "required" : cls;
    };
    const countedScore = (current: PlannedRoute[]): number =>
      countCeilingRoutes(current, (route) => classifyStrict(route) !== "required");
    for (const cls of EXPLICIT_COUNT_TRIM_ORDER) {
      ceilingTrimmedCount += trimRoutesOverCeiling(
        routes,
        effectiveRouteCeiling,
        new Set([cls]),
        classifyStrict,
        countedScore,
      );
    }
    // The absolute brake holds here too (F2): required pages on top of the
    // count never take the round past ABSOLUTE_MAX_ROUTES_PER_GENERATION.
    // No scaffold requires more than one page today, so this never fires.
    if (totalScore(routes) > ABSOLUTE_MAX_ROUTES_PER_GENERATION) {
      absoluteCeilingApplied = true;
      ceilingTrimmedCount += trimRoutesOverCeiling(
        routes,
        ABSOLUTE_MAX_ROUTES_PER_GENERATION,
        new Set(["required"]),
        classifyStrict,
        totalScore,
      );
    }
  }
  const functionPageCount = allowCeilingExemptions || useFollowUpFreeze
    ? 0
    : markFunctionPages(routes, countExemptPaths);
  const ceilingRouteCount = countCeilingRoutes(routes);
  const retainedAboveSoftCeiling =
    allowCeilingExemptions && ceilingRouteCount > MAX_ROUTES_PER_GENERATION
      ? ceilingRouteCount - MAX_ROUTES_PER_GENERATION
      : 0;

  const sources: RoutePlanSource[] = [];
  if (hasBriefRoutes) sources.push("brief");
  if (promptAddedRoutes || sources.length === 0) sources.push("prompt");
  if (scaffoldAddedRoutes) sources.push("scaffold");
  const primarySource: RoutePlanSource = hasBriefRoutes
    ? "brief"
    : scaffoldAddedRoutes
      ? "scaffold"
      : "prompt";

  const explicitPageCount = earlyExplicitPageCount;
  const explicitPageCountActive =
    explicitPageCount !== null &&
    explicitPageCount > countCeilingRoutes(routes, countsTowardExplicitCount) &&
    !useFollowUpFreeze;
  const explicitPageCountTrimmed = trimmedRouteCount > 0;
  // Planned level-1/2 routes this first round left out (count trim or ceiling),
  // minus the locale twins the dedupe merged into a kept route. With a brief
  // page plan, only its pages and pages the customer named are suggestions;
  // keyword guesses ("boka" → /booking) would repeat them under other paths.
  const keptPaths = new Set(routes.map((route) => normalizeRoutePath(route.path)));
  const leftOutRoutes = routesBeforeTrim.filter((route) => {
    const path = normalizeRoutePath(route.path);
    if (keptPaths.has(path) || !countsTowardPageCeiling(path)) return false;
    const briefOrNamed = briefRoutePaths.has(path) || namedPaths.has(path);
    if (briefRoutePaths.size > 0 && !briefOrNamed) return false;
    // The scaffold's own function routes that no brief page asked for (the
    // shop's /cart, served by its cart drawer) are not content topics. A brief
    // page the scaffold also declares (the shop's /categories) is one.
    if (!briefOrNamed && resolvedScaffold?.routeContract?.declaredRoutePaths?.some((declared) => normalizeRoutePath(declared) === path)) return false;
    const alternate = localeAlternatePath(path);
    return !(alternate && keptPaths.has(normalizeRoutePath(alternate)));
  });
  // Brief paths the plan renamed to the scaffold's own route (the shop's
  // `/produkter` is `/products`), so the brief's page for a planned route is found.
  const briefPathAliases: Record<string, string> = {};
  rawBriefRoutes.forEach((route, index) => {
    const from = normalizeRoutePath(route.path);
    const to = normalizeRoutePath(briefRoutes[index]?.path ?? route.path);
    if (from !== to) briefPathAliases[from] = to;
  });
  // The parts the customer chose (the mail link's plan) are the suggestions
  // when given: each part that is not on a kept page. Otherwise the pages this
  // round left out. Only the default count and a first build's chosen count
  // with parts save suggestions; other counts keep today's behaviour.
  const topicSuggestions = (params.pageTopics ?? [])
    .filter(({ path }) => {
      const normalized = normalizeRoutePath(path);
      return normalized !== "/" && !keptPaths.has(normalized);
    });
  const savesTopics = topicSuggestions.length > 0 &&
    buildIntent === "website" && generationMode === "init" && normalizedExistingPaths.length === 0 &&
    earlyExplicitPageCount !== null;
  const suggestedPages = savesTopics
    ? topicSuggestions.map((page) => ({ ...page, path: normalizeRoutePath(page.path) }))
    : firstBuildDefault ? describeSuggestedPages(leftOutRoutes, brief, briefPathAliases) : [];
  // The campaign's first build never gets the short teaser sections, with or without chosen parts.
  const suggestedPagesSource = suggestedPages.length === 0 ? undefined
    : savesTopics ? "customer-parts" as const
    : params.campaignFirstBuild === true ? "campaign" as const
    : undefined;

  const defaultCountReason = firstBuildDefault
    ? `First build default: ${requestedExplicitPageCount} page(s) unless the customer chose a count. ` +
      (suggestedPagesSource === "customer-parts"
        // The mail link's chosen parts: full sections, as the campaign context describes them.
        ? `The chosen parts (${suggestedPages.map((page) => page.name).join(", ")}) become full sections on / with in-page anchors; they are suggestions for later pages, not pages now.`
        : suggestedPagesSource === "campaign"
        // The campaign's first build without chosen parts: the draft leads the start page.
        ? `Other planned topics (${suggestedPages.map((page) => page.name).join(", ")}) become sections on / with in-page anchors, built like the start page's other sections; they are suggestions for later rounds, not pages now.`
        : suggestedPages.length > 0
        ? `Other planned topics (${suggestedPages.map((page) => page.name).join(", ")}) become short sections on / with in-page anchors; they are suggestions for later rounds, not pages now.`
        : "Build the requested content as sections on / with in-page anchors.")
    : null;
  const baseReason = useFollowUpFreeze
    ? explicitRouteRemovals.size > 0
      ? "Follow-up mode preserves existing App Router routes by default, while explicit route-removal intent can remove selected pages."
      : "Follow-up mode preserves existing App Router routes by default; only explicit user intent should add new pages."
    : defaultCountReason
      ? defaultCountReason
    : explicitPageCountTrimmed
      ? `User explicitly requested ${explicitPageCount} pages — trimmed ${trimmedRouteCount} optional route(s) to honor the cap. Generate real App Router pages for the remaining entries.`
    : hasBriefRoutes && promptAddedRoutes
      ? "Route structure merges brief-defined pages with explicit prompt route requests."
      : hasBriefRoutes && scaffoldAddedRoutes
        ? "Route structure starts from brief pages and adds scaffold defaults when relevant."
    : hasBriefRoutes
    ? "Route structure derived from brief-defined pages; keep real App Router pages for each planned path."
    : scaffoldAddedRoutes
    ? "Scaffold defaults added routes on top of prompt-inferred structure; keep real App Router pages for each planned path."
    : explicitPageCountActive
    ? `User explicitly requested ${explicitPageCount} pages; generate real App Router pages for each. Infer page names from the prompt context.`
    : routes.length > 1
      ? "Prompt analysis suggests a multi-route build; keep real App Router pages instead of collapsing everything into one page."
      : "Prompt analysis suggests a compact default route structure unless the model has strong evidence to add more pages.";

  const functionPageReason = functionPageCount > 0
    ? ` Kept ${functionPageCount} route(s) on top of the ${firstBuildDefault ? "default" : "chosen"} ${explicitPageCount} page(s) because the site's function requires them; build them as focused function pages and put all other requested content on the chosen page(s).`
    : "";
  const reason = (() => {
    if (functionPageReason) {
      return ceilingTrimmedCount > 0
        ? `${baseReason} Page count of ${effectiveRouteCeiling} applied: trimmed ${ceilingTrimmedCount} route(s).${functionPageReason}`
        : `${baseReason}${functionPageReason}`;
    }
    if (absoluteCeilingApplied && ceilingTrimmedCount > 0) {
      return `${baseReason} Per-round page ceiling of ${effectiveRouteCeiling} waived for explicitly named or required routes; absolute ceiling of ${ABSOLUTE_MAX_ROUTES_PER_GENERATION} applied: trimmed ${ceilingTrimmedCount} route(s). Remaining pages can be added in a later round.`;
    }
    if (retainedAboveSoftCeiling > 0 && ceilingTrimmedCount > 0) {
      return `${baseReason} Per-round page ceiling of ${effectiveRouteCeiling} applied: trimmed ${ceilingTrimmedCount} route(s); retained ${retainedAboveSoftCeiling} explicitly named or required route(s) above the ceiling. Remaining pages can be added in a later round.`;
    }
    if (retainedAboveSoftCeiling > 0) {
      return `${baseReason} Per-round page ceiling of ${effectiveRouteCeiling} applied: retained ${retainedAboveSoftCeiling} explicitly named or required route(s) above the ceiling.`;
    }
    if (ceilingTrimmedCount > 0) {
      return `${baseReason} Per-round page ceiling of ${effectiveRouteCeiling} applied: trimmed ${ceilingTrimmedCount} route(s). Remaining pages can be added in a later round.`;
    }
    return baseReason;
  })();

  const effectiveRouteCount = explicitPageCountActive
    ? Math.max(ceilingRouteCount, explicitPageCount)
    : ceilingRouteCount;

  return {
    provenance: { primarySource, sources },
    siteType: inferSiteType(buildIntent, effectiveRouteCount, productWorkspace),
    reason,
    routes,
    ...(explicitPageCount !== null && (firstBuildDefault || explicitPageCountActive || explicitPageCountTrimmed || functionPageCount > 0)
      ? { explicitPageCount, pageCountSource: firstBuildDefault ? "default" as const : "customer" as const }
      : {}),
    ...(suggestedPages.length > 0 ? { suggestedPages } : {}),
    ...(suggestedPagesSource ? { suggestedPagesSource } : {}),
    ...(suggestedPages.length > 0 && Object.keys(briefPathAliases).length > 0 ? { briefPathAliases } : {}),
  };
}
