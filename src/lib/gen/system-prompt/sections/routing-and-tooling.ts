import { isExplicitOnePagePlan } from "@/lib/gen/route-plan/route-plan-types";
/**
 * Consolidated sections:
 * - route-plan.ts
 * - required-imports-checklist.ts
 *
 * Grouped during OMTAG-03 style refactor — no behavior change.
 */

import { FEATURES } from "@/lib/config";
import { SHADCN_COMPONENTS } from "@/lib/gen/data/shadcn-components";
import { renderErrorLogRagBlockLines } from "@/lib/gen/rag/error-log-retriever";
import type { RoutePlan } from "../../route-plan";
import { extractAppRoutePathsFromFilePaths } from "../../route-plan";
import type { ScaffoldManifest } from "../../scaffolds/types";
import type { BuildSpec } from "../../build-spec";
import { renderRecurringFailuresBlockLines } from "../recurring-failures";

/**
 * F14 (dokument 05): ordered pages must be reachable, so on the first build
 * the model links every planned page one level below `/` from the main menu
 * or the footer. The menu form is the one the deterministic nav-sync can
 * extend (`sync-nav-from-route-plan.ts`); that sync stays a safety net and
 * also accepts a footer link. The technical page groups named here are the
 * groups of the sync's technical list (`TECHNICAL_COMPOUND_PARTS`,
 * `TECHNICAL_WHOLE_WORDS`); error and unsubscribe pages are never planned
 * menu pages, so the prompt leaves them out. First build only: a redesign
 * follow-up carries every existing page in its route plan and must not write
 * back a link the user removed (the same freeze as the sync).
 */
export const PLANNED_PAGE_MENU_LINK_RULE =
  "- Every planned page one level below `/` (no `[param]`) that gets a page file must be reachable from the main menu or the footer, the most important ones from the main menu. Write the menu as one array of items whose `label` and `href` are plain strings: no `as const` with derived types, no lookup table keyed by fixed paths. An anchor (`#id`) links a section, never stands in for a built page. Thank-you, legal, login/account, cart/checkout, search and admin pages stay out of the main menu. The user's explicit wishes about the menu win.";

/** F14 follow-up: a page added later is reachable the same way. */
export const NEW_PAGE_MENU_LINK_RULE =
  "- Give a new page a link in the site's main menu or footer, unless the user asked otherwise.";

/**
 * Follow-up only: render the routes that ALREADY exist in the previous
 * version (every `app/**` / `src/app/**` `page.tsx|jsx`, normalized to route
 * paths) together with an explicit no-duplicate / no-unrequested-pages
 * contract.
 *
 * Motivation (prod 2026-08-01, imported v0-template): a follow-up that asked
 * for the NEW pages `/priser` and `/om-oss` also produced `app/pricing/page.tsx`
 * (an English duplicate of the requested Swedish pricing page) and an
 * unrequested `app/support/page.tsx`. The Route Plan block lists the planned
 * canonical paths, but nothing tied "existing pages + explicitly requested
 * pages" together as a page-creation constraint — and the language-duplicate
 * rule only rendered in the non-compact branch, which most follow-ups skip.
 */
export function renderExistingRoutePagesBlock(params: {
  isFollowUp: boolean;
  previousFilePaths?: string[] | null;
}): string[] {
  if (!params.isFollowUp) return [];
  const filePaths = params.previousFilePaths ?? [];
  if (filePaths.length === 0) return [];
  const routePaths = extractAppRoutePathsFromFilePaths(filePaths).sort();
  if (routePaths.length === 0) return [];

  return [
    "## Existing Route Pages (do not duplicate)",
    "",
    "These route pages already exist in the current project (derived from the previous version's `app/**/page.tsx` files):",
    "",
    ...routePaths.map((path) => `- \`${path}\``),
    "",
    "Page-creation rules for this follow-up:",
    "- Only create NEW pages the user explicitly asked for in this request.",
    NEW_PAGE_MENU_LINK_RULE,
    "- Never create a route that semantically duplicates an existing or requested page in another language (e.g. do NOT add `/pricing` when `/priser` exists or was requested).",
    "- Do not remove or rename existing routes unless the user explicitly asked for it.",
    "",
  ];
}

/**
 * First build only (ägarbeslut 2026-12-10): pages the plan left for later are
 * short home page sections with fixed ids, and the menu links to those ids.
 * The mail link's chosen parts (`suggestedPagesSource: "customer-parts"`) are
 * full sections of the start page, described by the campaign context: they get
 * the ids and the link rule, never the short-section rule. Nor does the
 * campaign's first build without chosen parts (`"campaign"`, SKISSGOLV2).
 */
function renderSuggestedPagesLines(routePlan: RoutePlan): string[] {
  const pages = routePlan.suggestedPages ?? [];
  if (pages.length === 0) return [];
  if (routePlan.suggestedPagesSource === "customer-parts") {
    return [
      "",
      "### The chosen parts are sections on `/` now (pages later)",
      "",
      ...pages.map((page) => `- ${page.name}: the section on \`/\` for this part, with \`id="${page.anchor}"\`; menu and footer link to \`#${page.anchor}\` (\`/#${page.anchor}\` from other pages). Never link to \`${page.path}\` and do not create that page.`),
    ];
  }
  if (routePlan.suggestedPagesSource === "campaign") {
    return [
      "",
      "### Topics left for later pages (sections on `/` now)",
      "",
      ...pages.map((page) => `- ${page.name}: a section on \`/\` with \`id="${page.anchor}"\`, the draft's own section on this topic when it has one; menu and footer link to \`#${page.anchor}\` (\`/#${page.anchor}\` from other pages). Never link to \`${page.path}\` and do not create that page.`),
    ];
  }
  return [
    "",
    "### Topics left for later pages (sections on `/` now)",
    "",
    ...pages.map((page) => `- ${page.name}: a short section on \`/\` with \`id="${page.anchor}"\`; menu and footer link to \`#${page.anchor}\` (\`/#${page.anchor}\` from other pages). Never link to \`${page.path}\` and do not create that page.`),
    "- Keep each of these sections short: a heading, two or three sentences and at most one call to action that points to an in-page target.",
  ];
}

export function renderRoutePlanBlock(params: {
  routePlan: RoutePlan | null | undefined;
  buildSpec: BuildSpec | null | undefined;
  isFollowUp: boolean;
  compactMode?: boolean;
  chatId: string | null | undefined;
  userPrompt: string | undefined;
  resolvedScaffold: ScaffoldManifest | null | undefined;
  ragContext?: {
    faultType?: string | null;
    routePath?: string | null;
    variantId?: string | null;
    capabilityIds?: string[];
    generationMode?: "init" | "followup" | "auto_repair" | null;
  };
}): string[] {
  const {
    routePlan,
    buildSpec,
    isFollowUp,
    compactMode,
    chatId,
    userPrompt,
    resolvedScaffold,
    ragContext,
  } = params;
  if (!routePlan || routePlan.routes.length === 0) return [];

  const parts: string[] = [];
  const routeRealization = buildSpec?.routeRealization ?? null;
  const routeMode = routeRealization?.mode ?? "full";
  const shellRoutes = routeRealization?.shellRoutePaths ?? [];
  const fullRoutes = routeRealization?.fullRoutePaths ?? routePlan.routes.map((route) => route.path);
  if (compactMode) {
    const primaryPath = routeRealization?.primaryRoutePath ?? routePlan.routes[0]?.path ?? "/";
    parts.push(
      "## Route Plan",
      "",
      `- **Primary route:** \`${primaryPath}\``,
      `- **Routes in scope:** ${routePlan.routes
        .slice(0, 8)
        .map((route) => `\`${route.path}\``)
        .join(", ")}`,
      `- **Route mode:** ${routeMode}`,
    );
    if (routeMode === "primary-full-with-shells") {
      parts.push(
        `- **Shell routes:** ${shellRoutes.map((path) => `\`${path}\``).join(", ") || "none"}`,
        "- Follow-up shell rule: keep existing shell routes as-is unless the user explicitly asks to expand that route.",
      );
    }
    parts.push(
      "",
      "### Canonical route paths (use these EXACTLY)",
      "",
      ...routePlan.routes.map((route) => `- \`${route.path}\``),
      "",
      "- Never invent paths outside this list.",
      "- Sub-routes must render their own content; do not redirect sub-routes to `/` on mount.",
      ...(isFollowUp ? [] : renderSuggestedPagesLines(routePlan)),
      "",
    );
  } else {
  parts.push(
    "## Route Plan",
    "",
    `- **Site type:** ${routePlan.siteType}`,
    `- **Planning source:** ${routePlan.provenance.primarySource}`,
    `- **Route contributors:** ${routePlan.provenance.sources.join(" → ")}`,
    `- **Why:** ${routePlan.reason}`,
    "",
  );
  if (routeRealization) {
    parts.push(`- **Primary route:** \`${routeRealization.primaryRoutePath}\``);
    if (routeMode === "primary-full-with-shells") {
      parts.push(
        `- **Init realization policy:** Fully realize only \`${routeRealization.primaryRoutePath}\` in this generation. Planned extras should start as intentional shell pages.`,
      );
      parts.push(
        `- **Full routes now:** ${fullRoutes.map((path) => `\`${path}\``).join(", ")}`,
      );
      parts.push(
        `- **Shell routes now:** ${shellRoutes.map((path) => `\`${path}\``).join(", ")}`,
      );
    } else {
      parts.push(
        `- **Init realization policy:** Fully realize all planned routes in this generation when they are in scope.`,
      );
    }
    parts.push("");
  }
  for (const route of routePlan.routes.slice(0, 10)) {
    const routeModeLabel =
      routeMode === "primary-full-with-shells"
        ? route.path === routeRealization?.primaryRoutePath
          ? " [full now]"
          : shellRoutes.includes(route.path)
            ? " [shell now]"
            : ""
        : "";
    parts.push(
      `- \`${route.path}\` — ${route.name}${routeModeLabel}: ${route.intent}${route.required ? " (must exist)" : ""}`,
    );
  }
  if (routeMode === "primary-full-with-shells") {
    parts.push(
      "",
      "- For shell routes, create valid App Router pages that look intentional: include page title, route purpose, a short explanation of what the page will become, and a clear primary CTA such as 'Skapa sida'.",
      "- Shell routes should feel like deliberate builder-owned placeholder states, not broken pages. It is fine if they use a bold branded theme treatment to signal 'this route exists and is ready to be expanded next'.",
      "- Keep shell code lightweight, coherent, and safe to preview. They should preserve navigation, metadata surface, and internal linking without pretending to be fully implemented.",
      "- Keep most design and implementation budget on the primary route. Extra planned routes should preserve IA, navigation, metadata, and internal linking without demanding full implementation yet.",
    );
    if (isFollowUp) {
      parts.push(
        "- **Shell preservation rule (follow-up):** These shell routes already exist as intentional placeholders. Do NOT replace, expand, redesign, or regenerate them unless the user explicitly asks to build out that specific page. If your change does not target a shell route, omit it from your response entirely so it is kept as-is.",
      );
    }
  } else if (routePlan.explicitPageCount === 1 && routePlan.routes.length > 1 && !isFollowUp) {
    // Ägarbeslut 2026-12-10: one chosen page plus the pages the site's function requires.
    parts.push(
      "",
      "- **One page plus function pages:** Build every requested section at `/` and give each navigable section a stable ID. Link menus, buttons and footer links for those sections to their IDs.",
      "- The other planned routes exist only because the site's function requires them (for example login or the product list). Create real App Router page files for them, focused on that function, and do not add other pages.",
    );
  } else if (routePlan.routes.length > 1) {
    parts.push(
      "",
      "- Do not collapse this into a single long landing page. Create real App Router page files for the required routes unless the user explicitly asks to simplify.",
    );
  } else if (isExplicitOnePagePlan(routePlan) && !isFollowUp) {
    parts.push(
      "",
      "- **One-page order:** Build every requested section at `/` and give each navigable section a stable ID.",
      "- Link all menus, buttons and footer links for those sections to their IDs (for example `#contact`). Do not emit separate page files, extra internal menu destinations or sitemap entries. Required API handlers are allowed.",
    );
  } else {
    parts.push("", "- Keep the route structure compact unless the prompt clearly requires extra pages.");
  }
  if (!isFollowUp) parts.push(...renderSuggestedPagesLines(routePlan));
  parts.push(
    "- Generate routes in the project's primary language only. Do not emit both '/contact' and '/kontakt' — pick one based on the brief locale.",
  );

  // Hard contract: list the canonical paths the LLM is allowed to use in
  // navigation expressions. This catches the /blog vs /blogg failure mode
  // where the LLM emits href="/blog/${slug}" against actual route /blogg.
  // Mirror of the deterministic preflight check in
  // src/lib/gen/verify/href-route-cross-check.ts.
  const canonicalPaths = routePlan.routes.map((route) => route.path);
  parts.push(
    "",
    "### Canonical route paths (use these EXACTLY in href/Link/router.push/redirect)",
    "",
    ...canonicalPaths.map((path) => `- \`${path}\``),
    "",
    "Hard rules for navigation expressions:",
    "- Never invent paths that are not in the list above.",
    ...(isFollowUp ? [] : [PLANNED_PAGE_MENU_LINK_RULE]),
    "- For slug-based detail pages, reuse the listing route's path as prefix (e.g. if `/blogg` is listed, use `\\`/blogg/${slug}\\`` — never `\\`/blog/${slug}\\``).",
    "- The finalize preflight runs a deterministic href ↔ route cross-check; mismatches surface as warnings in the version error log and may block future builds.",
    "- Sub-routes (anything other than `/`) MUST NOT auto-redirect back to `/`. Even when the scaffold is one-page-marketing, sub-routes are intentional and must render their own content. NEVER emit `router.push('/')`, `redirect('/')`, or `window.location.href = '/'` inside a sub-route page, layout, or client component on mount. The only legitimate redirect-on-mount target from a sub-route is to a sibling sub-route after a real user action (e.g. successful form submit) — never the root.",
  );
  parts.push("");
  }

  // Phase 2D — recurring failures block. Only on follow-ups (init has no
  // historical patterns), only when the FEATURES.recurringPatternsInMainPrompt
  // toggle is on, and only when there is real signal. Inserted right after
  // the canonical-route-paths block so the model sees both "where to go"
  // and "what not to repeat" together. See renderRecurringFailuresBlockLines.
  if (isFollowUp && FEATURES.recurringPatternsInMainPrompt) {
    const recurringLines = renderRecurringFailuresBlockLines(chatId);
    if (recurringLines.length > 0) {
      parts.push(...recurringLines);
    }
  }

  // Phase 3.4 — Error-log RAG (TF-IDF) block. When enabled, retrieves
  // top-K similar past failures — cosine similarity on term frequencies,
  // not vector embeddings — from the deterministic TF-IDF index built
  // by `scripts/observability/index-error-log-rag.mjs` and renders
  // them as `### Lessons from similar past builds`. Auto-rebuilt at
  // npm run dev|build|start (see scripts/dev/next-runner.mjs hook).
  // Capped tightly; falls silently when index is empty/missing.
  if (FEATURES.useErrorLogRag) {
    const ragLines = renderErrorLogRagBlockLines({
      prompt: userPrompt ?? "",
      faultType: ragContext?.faultType ?? null,
      routePath:
        ragContext?.routePath ??
        buildSpec?.routeRealization?.primaryRoutePath ??
        routePlan.routes[0]?.path ??
        null,
      scaffoldId: resolvedScaffold?.id ?? buildSpec?.scaffoldId ?? null,
      variantId: ragContext?.variantId ?? null,
      capabilityIds: ragContext?.capabilityIds ?? buildSpec?.capabilityFlags?.signals ?? [],
      generationMode:
        ragContext?.generationMode ??
        (buildSpec?.generationMode === "followUp"
          ? "followup"
          : buildSpec?.generationMode === "init"
            ? "init"
            : null),
      // lineageHash is not surfaced into DynamicContextOptions today; the
      // retriever happily works without it. P26 follow-up could thread it
      // through orchestration-snapshot.
    });
    if (ragLines.length > 0) {
      parts.push(...ragLines);
    }
  }

  return parts;
}

export interface RequiredImportsChecklistParams {
  routePlan?: RoutePlan | null;
  capabilityHints?: string | null;
  compactMode?: boolean;
}

/**
 * Public group key. Ordered so the rendered table keeps a predictable
 * top-to-bottom flow: layout → content → forms → feedback → overlays.
 * Values are the keys we emit into the inferred set; mapping to actual
 * component names happens in `GROUP_COMPONENTS`.
 */
type ChecklistGroup =
  | "button"
  | "card"
  | "badge"
  | "separator"
  | "input"
  | "label"
  | "textarea"
  | "form"
  | "tabs"
  | "table"
  | "carousel"
  | "dialog"
  | "sheet"
  | "drawer"
  | "popover"
  | "calendar"
  | "command"
  | "skeleton"
  | "progress"
  | "sidebar";

/**
 * Canonical component list per group. Kept tight — only the specifiers the
 * LLM actually forgets most often (Card forgets CardHeader; Form forgets
 * FormField/FormMessage). Anything beyond these the LLM can derive from the
 * shadcn toolkit summary elsewhere in the prompt.
 */
const GROUP_COMPONENTS: Record<ChecklistGroup, readonly string[]> = {
  button: ["Button"],
  card: ["Card", "CardContent", "CardDescription", "CardFooter", "CardHeader", "CardTitle"],
  badge: ["Badge"],
  separator: ["Separator"],
  input: ["Input"],
  label: ["Label"],
  textarea: ["Textarea"],
  form: ["Form", "FormControl", "FormDescription", "FormField", "FormItem", "FormLabel", "FormMessage"],
  tabs: ["Tabs", "TabsContent", "TabsList", "TabsTrigger"],
  table: ["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"],
  carousel: ["Carousel", "CarouselContent", "CarouselItem", "CarouselNext", "CarouselPrevious"],
  dialog: ["Dialog", "DialogContent", "DialogDescription", "DialogFooter", "DialogHeader", "DialogTitle", "DialogTrigger"],
  sheet: ["Sheet", "SheetContent", "SheetDescription", "SheetFooter", "SheetHeader", "SheetTitle", "SheetTrigger"],
  drawer: ["Drawer", "DrawerContent", "DrawerDescription", "DrawerFooter", "DrawerHeader", "DrawerTitle", "DrawerTrigger"],
  popover: ["Popover", "PopoverContent", "PopoverTrigger"],
  calendar: ["Calendar"],
  command: ["Command", "CommandEmpty", "CommandGroup", "CommandInput", "CommandItem", "CommandList"],
  skeleton: ["Skeleton"],
  progress: ["Progress"],
  sidebar: [
    "Sidebar",
    "SidebarContent",
    "SidebarFooter",
    "SidebarGroup",
    "SidebarHeader",
    "SidebarMenu",
    "SidebarMenuButton",
    "SidebarMenuItem",
    "SidebarProvider",
    "SidebarTrigger",
  ],
};

/** Baseline groups — always included. These are the components that turn up
 *  in almost every landing/portfolio/brochure generation. */
const BASELINE_GROUPS: readonly ChecklistGroup[] = ["button", "card", "badge"];
const COMPACT_CONTEXTUAL_GROUP_LIMIT = 6;

const COMPACT_GROUP_PRIORITY: readonly ChecklistGroup[] = [
  "form",
  "input",
  "label",
  "textarea",
  "sidebar",
  "sheet",
  "table",
  "tabs",
  "dialog",
  "drawer",
  "command",
  "calendar",
  "carousel",
  "separator",
  "skeleton",
  "progress",
  "popover",
];

/**
 * Capability → group mapping. Keys are the `capabilityHints` bullet markers
 * rendered by `buildCapabilityHints`; matching is intentionally substring-
 * based on the lowercased hints text so minor wording drift does not break
 * the mapping.
 */
const CAPABILITY_TO_GROUPS: ReadonlyArray<{ needle: string; groups: readonly ChecklistGroup[] }> = [
  { needle: "forms requested", groups: ["input", "label", "textarea", "form"] },
  { needle: "auth pages requested", groups: ["input", "label", "form", "dialog"] },
  { needle: "carousel/slider requested", groups: ["carousel"] },
  { needle: "app shell requested", groups: ["sidebar", "sheet", "tabs", "table", "skeleton", "progress", "separator"] },
  { needle: "data table / crud requested", groups: ["table", "input", "separator"] },
  { needle: "search/command palette requested", groups: ["command", "dialog"] },
  { needle: "calendar/date selection requested", groups: ["calendar", "popover"] },
  { needle: "e-commerce requested", groups: ["sheet", "dialog", "drawer", "carousel", "separator"] },
  { needle: "payments requested", groups: ["dialog"] },
];

/** Route-path → group hints. Used when capabilityHints is empty or misses
 *  a route-specific component pool. Matching is prefix-based on the route
 *  path so `/kontakt` and `/kontakt/form` both trigger. */
const ROUTE_TO_GROUPS: ReadonlyArray<{ prefixes: readonly string[]; groups: readonly ChecklistGroup[] }> = [
  { prefixes: ["/contact", "/kontakt"], groups: ["input", "label", "textarea", "form"] },
  { prefixes: ["/pricing", "/priser", "/prices"], groups: ["separator"] },
  { prefixes: ["/login", "/logga-in", "/register", "/registrera", "/signup", "/signin", "/sign-in", "/sign-up"], groups: ["input", "label", "form"] },
  { prefixes: ["/dashboard", "/admin", "/backoffice", "/instrumentpanel"], groups: ["sidebar", "sheet", "table", "tabs", "skeleton"] },
  { prefixes: ["/search", "/sok", "/sök"], groups: ["command", "dialog"] },
];

/** Import reminder, not a palette. No "Brands/Tech" row (Sparkles, Bot, Brain):
 *  it pulled every trade towards an AI look (A10, 2026-12-10). */
const COMMON_LUCIDE_ICONS = {
  "UI controls": ["Plus", "Minus", "X", "Check", "ChevronDown", "ChevronRight", "ChevronLeft", "ChevronUp"],
  Navigation: ["Menu", "ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown", "ExternalLink", "Home"],
  Status: ["Info", "AlertCircle", "AlertTriangle", "CheckCircle", "XCircle", "Loader", "Clock"],
  Social: ["Github", "Twitter", "Linkedin", "Facebook", "Instagram", "Mail", "Phone", "MapPin"],
  "Common UI": ["Search", "Settings", "User", "Users", "Heart", "Star", "Eye", "EyeOff", "Download", "Upload", "Share", "Copy", "Edit", "Trash"],
} as const;

function collectGroups(params: RequiredImportsChecklistParams): ChecklistGroup[] {
  const selected = new Set<ChecklistGroup>(BASELINE_GROUPS);

  const hints = params.capabilityHints?.toLowerCase() ?? "";
  if (hints) {
    for (const entry of CAPABILITY_TO_GROUPS) {
      if (hints.includes(entry.needle)) {
        for (const group of entry.groups) selected.add(group);
      }
    }
  }

  const routes = params.routePlan?.routes ?? [];
  for (const route of routes) {
    const path = route.path?.toLowerCase() ?? "";
    if (!path) continue;
    for (const entry of ROUTE_TO_GROUPS) {
      if (entry.prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
        for (const group of entry.groups) selected.add(group);
      }
    }
  }

  // Return in the declared order of `ChecklistGroup` so the rendered table
  // is stable across runs regardless of detection order.
  const ORDER: readonly ChecklistGroup[] = [
    "button",
    "card",
    "badge",
    "separator",
    "input",
    "label",
    "textarea",
    "form",
    "tabs",
    "table",
    "carousel",
    "dialog",
    "sheet",
    "drawer",
    "popover",
    "calendar",
    "command",
    "skeleton",
    "progress",
    "sidebar",
  ];
  return ORDER.filter((group) => selected.has(group));
}

function renderRow(group: ChecklistGroup): string | null {
  const specifiers = GROUP_COMPONENTS[group];
  if (!specifiers || specifiers.length === 0) return null;

  // Cross-check against SHADCN_COMPONENTS so the subpath cannot drift from
  // the authoritative registry. If any specifier is missing there we skip
  // the row entirely rather than emit a broken import suggestion.
  const subpaths = new Set(specifiers.map((name) => SHADCN_COMPONENTS[name]));
  if (subpaths.size !== 1) return null;
  const subpath = subpaths.values().next().value as string | undefined;
  if (!subpath) return null;

  const joined = specifiers.join(", ");
  return `| ${joined} | \`import { ${joined} } from "@/components/ui/${subpath}";\` |`;
}

/**
 * Deterministic builder for the Required Imports Checklist section.
 *
 * Returns a list of prompt lines (already split), or an empty array when
 * there is nothing actionable to render (e.g. neither capabilityHints nor
 * routePlan was provided — the block would just repeat the static baseline
 * and eat token budget for no gain).
 */
export function renderRequiredImportsChecklistBlock(
  params: RequiredImportsChecklistParams,
): string[] {
  const hasAnyContext =
    Boolean(params.capabilityHints && params.capabilityHints.trim()) ||
    Boolean(params.routePlan && params.routePlan.routes.length > 0);
  if (!hasAnyContext) return [];

  const groups = collectGroups(params);
  const baselineSet = new Set<ChecklistGroup>(BASELINE_GROUPS);
  const compactOrderIndex = new Map<ChecklistGroup, number>(
    COMPACT_GROUP_PRIORITY.map((group, index) => [group, index]),
  );
  const orderedGroups = params.compactMode
    ? [
        ...groups
          .filter((group) => !baselineSet.has(group))
          .sort((a, b) => {
            const aRank = compactOrderIndex.get(a) ?? Number.MAX_SAFE_INTEGER;
            const bRank = compactOrderIndex.get(b) ?? Number.MAX_SAFE_INTEGER;
            return aRank - bRank;
          })
          .slice(0, COMPACT_CONTEXTUAL_GROUP_LIMIT),
        ...BASELINE_GROUPS.filter((group) => groups.includes(group)),
      ]
    : groups;
  const rows = orderedGroups
    .map(renderRow)
    .filter((line): line is string => Boolean(line));
  if (rows.length === 0) return [];

  return [
    "## Required Imports Checklist",
    "",
    "If your code uses these components, the matching import MUST be present. Do NOT rely on the post-generation import-validator to add them for you — it wastes tokens and can pick the wrong casing/module.",
    "",
    "| Component(s) | Import |",
    "|---|---|",
    ...rows,
    "",
    "Rules:",
    "- Merge into an existing `@/components/ui/<subpath>` import statement when one already exists for that subpath — do not duplicate the statement.",
    "- Only import specifiers you actually reference in JSX/TS. The table above is a reminder, not a requirement to import everything.",
    "- React hooks (`useState`, `useEffect`, …) and `next/navigation` hooks (`useRouter`, `usePathname`, …) still need their own `import { … } from \"react\"` / `\"next/navigation\"` lines when used.",
    "",
  ];
}

export function renderLucideIconsReminderBlock(): string[] {
  return [
    "### Lucide icons commonly needed",
    "",
    ...Object.entries(COMMON_LUCIDE_ICONS).map(
      ([category, iconNames]) => `- ${category}: ${iconNames.join(", ")}`,
    ),
    "",
    "CRITICAL: Each icon used in JSX MUST be imported from \"lucide-react\". Group all lucide imports in ONE statement at top of file. Example: import { Menu, X, ArrowRight, Sparkles } from \"lucide-react\";",
    "",
  ];
}

/**
 * Nordlunden A1: Next requires a default export only on App Router
 * `page.tsx` / `layout.tsx`. Named components (`SiteHeader`, `ContactForm`,
 * `SiteFooter`) may stay named — do not tell the model every JSX file needs
 * `export default`. The import lines are the recurring autofix waste.
 */
export function renderAppRouterModuleContractBlock(): string[] {
  return [
    "## App Router module contract",
    "",
    "Import and route-module rules for this generation. Do not invent extra default exports.",
    "- Use native <a href=\"#section\"> for same-page fragments, including links generated from data. Repeat clicks must scroll again even if the hash is unchanged. Use next/link for page navigation.",
    "- In contact sections use the confirmed project contact details for working mailto: or tel: links when provided. Never invent details or substitute a link back to the source homepage for a direct contact method.",
    "",
    "- Every JSX tag you render must be imported or locally defined in the same file. Forgotten `<Button>`, `<Link>`, `<Badge>`, and `<Label>` imports are the most common mechanical repair. `Link` comes from `\"next/link\"`; shadcn primitives come from `@/components/ui/<name>`.",
    "- When `app/layout.tsx` uses `React` or `ReactNode`, import them (`import type { ReactNode } from \"react\"` or `import React, { type ReactNode } from \"react\"`). Do not rely on a global React namespace.",
    "- `app/**/page.tsx` and `app/**/layout.tsx` MUST have exactly one `export default`. Next.js App Router will not mount the route without it.",
    "- Regular components (`SiteHeader`, `ContactForm`, `SiteFooter`, and other UI modules) MAY use named exports (`export function SiteHeader`). Do NOT add a dummy `export default` on those files.",
    "",
  ];
}

export function renderHydrationDeterminismBlock(): string[] {
  return [
    "## Render determinism (hydration)",
    "",
    "- For procedural SVG shared by server and browser, use fixed geometry or a seeded integer generator. Serialize computed path coordinates at a fixed precision (for example, two decimal places) so both renders produce identical attributes.",
    "- Do NOT call `Math.random()`, `Date.now()`, `new Date()` with no arguments, `performance.now()`, or `crypto.randomUUID()` in render scope (component body, JSX, `useState`/`useMemo` initializers). These are non-deterministic across server and client and cause React hydration mismatches. Use deterministic values, or move the call into `useEffect` after mount.",
    "- Do NOT put a raw `<script>` (including JSON-LD) or `<Analytics />` inside `ThemeProvider` or any other Client Component. React 19 then warns \"Encountered a script tag while rendering React component\" and the preview shows a hydration overlay. Place JSON-LD and Analytics as siblings of `ThemeProvider` under `<body>`, or in `<head>`.",
    "",
  ];
}

/** Exposed for tests only. */
export const __testing = {
  collectGroups,
  GROUP_COMPONENTS,
  BASELINE_GROUPS,
  COMMON_LUCIDE_ICONS,
};
