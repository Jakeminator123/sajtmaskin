import type { ScaffoldManifest } from "../types";
import { loadScaffoldFiles } from "../load-scaffold-files";

export const dashboardManifest: ScaffoldManifest = {
  id: "dashboard",
  optionalDossierIds: ["record-csv-export", "dashboard-charts", "data-table"],
  label: "Dashboard",
  description:
    "Demo analytics dashboard with sidebar, sample KPI cards, tables, and chart placeholders. Authentication, live data, and settings persistence require integration.",
  siteKind: "app",
  complexity: "advanced",
  structureProfile: "dashboard-app",
  contentProfile: "operations-analytics",
  features: ["navigation-shell", "tables", "charts"],
  allowedBuildIntents: ["app"],
  tags: [
    "dashboard",
    "analytics",
    "admin",
    "stats",
    "metrics",
    "panel",
    "overview",
    "instrumentpanel",
    "statistik",
  ],
  promptHints: [
    "Use this scaffold for analytics-heavy dashboards, KPI monitoring, admin overviews, and data operations.",
    "Build the opening around the user's next decision. Choose a queue, a visual collection, a comparison view or a measured trend according to the work and supplied content.",
    "Use the scaffold's chart and summary components when there is a relevant quantity to compare. For a workflow centered on individual items, lead with those items and their actions. Label demo data visibly.",
    "Preserve facts provided by the brief or verified sources; never invent live KPI results, customer activity, ratings, or certifications.",
    "Authentication, settings persistence, export, scheduling, and provider actions are not connected. Keep unavailable actions disabled and visibly explain the boundary until a real integration exists.",
  ],
  qualityChecklist: [
    "The layout should remain app-like, dense, and operational rather than turning into a marketing page.",
    "The main item, its current state and its next action should be identifiable and reachable on desktop and mobile.",
    "Static tables, charts, users, and activity must remain visibly labelled as demo, including on secondary routes.",
    "Sample identity is not an authenticated session. Settings fields are previews, not saved preferences, until persistence is implemented.",
  ],
  research: {
    upgradeTargets: [
      "Add a date range selector that drives KPI cards and chart datasets.",
      "Include segmented analytics views (traffic, conversion, retention) with tabs.",
      "Add export actions (CSV/PDF) and report scheduling placeholders.",
    ],
  },
  // Pure move of the former getScaffoldDefaultRoutes switch (route-plan
  // planning-helpers): /analytics and /settings were planned as optional,
  // and only when buildIntent was "app".
  // SM-048 (owner decision 2026-08-14): /users is declared (page file
  // exists, never planned) which also resolved its SM-042 gate drift. The
  // plan filter in finalize-merge drops unplanned route files; nav-sync
  // rewrites the `navSurface` sidebar to match, so no dead links remain.
  routeContract: {
    requiredRoutes: [],
    optionalRoutes: [
      {
        path: "/analytics",
        name: "Analytics",
        planIntent: "Dashboard apps benefit from an analytics or metrics route.",
        planOnlyForBuildIntents: ["app"],
      },
      {
        path: "/settings",
        name: "Settings",
        planIntent: "App shells should usually expose at least one management/settings route.",
        planOnlyForBuildIntents: ["app"],
      },
    ],
    declaredRoutePaths: ["/users"],
    dynamicRoutePatterns: [],
  },
  navSurface: "components/dashboard-sidebar.tsx",
  files: loadScaffoldFiles("dashboard"),
};
