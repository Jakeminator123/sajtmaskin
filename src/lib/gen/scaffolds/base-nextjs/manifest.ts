import type { ScaffoldManifest } from "../types";
import { loadScaffoldFiles } from "../load-scaffold-files";

export const baseNextjsManifest: ScaffoldManifest = {
  id: "base-nextjs",
  label: "Base Next.js",
  description: "Minimal Next.js starter with Tailwind, App Router, and dark theme.",
  complexity: "simple",
  structureProfile: "starter-nextjs",
  contentProfile: "generic",
  features: ["routing-basics", "seo-metadata", "component-ready"],
  optionalDossierIds: ["content-comparison"],
  allowedBuildIntents: ["website", "template", "app"],
  tags: ["starter", "minimal", "nextjs", "tailwind", "shadcn", "clean", "boilerplate", "grundmall"],
  promptHints: [
    "Keep it simple. This is a minimal base — add sections as needed.",
    "Preserve the starter shape: App Router, globals.css tokens, and a clean baseline that can be extended safely.",
  ],
  qualityChecklist: [
    "Keep the starter minimal and easy to extend without unnecessary sections.",
    "Preserve App Router basics: layout, page, and globals.css should stay intact.",
    "Do not remove @theme inline tokens, path aliases, or the dark baseline without a clear replacement.",
  ],
  research: {
    upgradeTargets: [
      "Add a tiny reusable section system (hero + feature cards) while keeping starter simplicity.",
      "Introduce metadata and OG defaults tied to brand/site context from the prompt.",
      "Add one optional secondary route as a pattern for safe multi-page expansion.",
    ],
  },
  // Pure move of the former getScaffoldDefaultRoutes switch (route-plan
  // planning-helpers): this scaffold contributed no default routes.
  routeContract: {
    requiredRoutes: [],
    optionalRoutes: [],
    declaredRoutePaths: [],
    dynamicRoutePatterns: [],
  },
  files: loadScaffoldFiles("base-nextjs"),
};
