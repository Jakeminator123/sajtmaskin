import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import type { CodeFile } from "@/lib/gen/parser";
import type { RoutePlan } from "@/lib/gen/route-plan";
import { runFinalizePreflightAll } from "@/lib/gen/stream/finalize-preflight/passes";
import {
  isPublicInformationRoute,
  menuLabelForRoute,
  syncNavItemsFromRoutePlan,
} from "./sync-nav-from-route-plan";

const DASHBOARD_SIDEBAR = readFileSync(
  join(__dirname, "dashboard/files/components/dashboard-sidebar.tsx"),
  "utf8",
);
const BLOG_SITE_HEADER = readFileSync(
  join(__dirname, "blog/files/components/site-header.tsx"),
  "utf8",
);
const LANDING_SITE_HEADER = readFileSync(
  join(__dirname, "landing-page/files/components/site-header.tsx"),
  "utf8",
);
const SAAS_MARKETING_HEADER = readFileSync(
  join(__dirname, "saas-landing/files/components/marketing-header.tsx"),
  "utf8",
);
const ECOMMERCE_SITE_HEADER = readFileSync(
  join(__dirname, "ecommerce/files/components/site-header.tsx"),
  "utf8",
);
const ECOMMERCE_SITE_FOOTER = readFileSync(
  join(__dirname, "ecommerce/files/components/site-footer.tsx"),
  "utf8",
);

const SIDEBAR_SURFACE = { navSurface: "components/dashboard-sidebar.tsx" };
const HEADER_SURFACE = { navSurface: "components/site-header.tsx" };

function file(path: string, content: string): CodeFile {
  return { path, content, language: "tsx" };
}

function offertlyftetPlan(): RoutePlan {
  return {
    provenance: { primarySource: "prompt", sources: ["prompt", "scaffold"] },
    siteType: "app-shell",
    reason: "Offertlyftet-class dashboard init",
    routes: [
      { path: "/", name: "Hem", intent: "Landing", required: true },
      { path: "/logga-in", name: "Logga in", intent: "Auth", required: true },
      { path: "/dashboard", name: "Översikt", intent: "App home", required: true },
    ],
  };
}

function onePagePlan(): RoutePlan {
  return {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "one-page",
    reason: "explicit one-page cap",
    routes: [{ path: "/", name: "Hem", intent: "Everything on one page", required: true }],
    explicitPageCount: 1,
  };
}

function extractNavHrefs(content: string): string[] {
  const hrefs: string[] = [];
  const re = /href:\s*["'](\/[^"']*)["']/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    hrefs.push(match[1]!);
  }
  return hrefs;
}

function extractNavLabels(content: string): string[] {
  const labels: string[] = [];
  const re = /label:\s*["']([^"']*)["']/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    labels.push(match[1]!);
  }
  return labels;
}

describe("syncNavItemsFromRoutePlan", () => {
  it("rewrites dashboard-scaffold navItems to the route plan (Offertlyftet)", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", DASHBOARD_SIDEBAR)],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/dashboard-sidebar.tsx"]);
    const sidebar = result.files[0]!.content;
    expect(extractNavHrefs(sidebar)).toEqual(["/", "/logga-in", "/dashboard"]);
    expect(extractNavLabels(sidebar)).toEqual(["Hem", "Logga in", "Översikt"]);
    expect(sidebar).not.toContain("/users");
    expect(sidebar).not.toContain("/analytics");
    expect(sidebar).not.toContain("/settings");
    expect(sidebar).toMatch(/import\s*\{\s*LayoutDashboard\s*\}\s*from\s*["']lucide-react["']/);
    expect(sidebar).not.toContain("Users");
    expect(sidebar).not.toContain("BarChart3");
  });

  // Granskningsfynd på diffen: import-synken ersatte hela lucide-importen —
  // en ikon som används utanför navItems (LogOut) tappades och gav en
  // runtime-ReferenceError. Behåll refererade namn, släpp bara oanvända.
  it("keeps lucide icons used outside navItems and drops only unused ones", () => {
    const withLogout = DASHBOARD_SIDEBAR.replace(
      /import \{ LayoutDashboard, BarChart3, Settings, Users \} from "lucide-react";/,
      'import { LayoutDashboard, BarChart3, Settings, Users, LogOut } from "lucide-react";',
    ).concat('\n\nexport const logoutGlyph = <LogOut className="h-4 w-4" />;\n');
    expect(withLogout).toContain("LogOut");

    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", withLogout)],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/dashboard-sidebar.tsx"]);
    const sidebar = result.files[0]!.content;
    expect(extractNavHrefs(sidebar)).toEqual(["/", "/logga-in", "/dashboard"]);
    const importLine = sidebar.match(/import\s*\{[^}]*\}\s*from\s*["']lucide-react["'];?/)?.[0] ?? "";
    expect(importLine).toContain("LogOut");
    expect(importLine).toContain("LayoutDashboard");
    expect(importLine).not.toContain("Users");
    expect(importLine).not.toContain("BarChart3");
  });

  it("keeps \"use client\" as the first statement when lucide import is inserted", () => {
    const withoutLucide = [
      `"use client";`,
      ``,
      `import Link from "next/link";`,
      ``,
      `const navItems = [`,
      `  { label: "Översikt", href: "/", icon: LayoutDashboard },`,
      `];`,
      ``,
      `export function DashboardSidebar() {`,
      `  return <Link href="/">Hem</Link>;`,
      `}`,
    ].join("\n");

    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", withoutLucide)],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/dashboard-sidebar.tsx"]);
    const sidebar = result.files[0]!.content;
    expect(sidebar.trimStart().startsWith('"use client"')).toBe(true);
    expect(sidebar).toMatch(
      /^(\s*)"use client";?\s*\r?\nimport \{[^}]*\} from "lucide-react";/,
    );
    expect(extractNavHrefs(sidebar)).toEqual(["/", "/logga-in", "/dashboard"]);
  });

  it("keeps aliased lucide specifiers used outside navItems", () => {
    const withAlias = DASHBOARD_SIDEBAR.replace(
      /import \{ LayoutDashboard, BarChart3, Settings, Users \} from "lucide-react";/,
      'import { LayoutDashboard, BarChart3, Settings, Users, LogOut as LogoutIcon } from "lucide-react";',
    ).concat('\n\nexport const logoutGlyph = <LogoutIcon className="h-4 w-4" />;\n');

    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", withAlias)],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/dashboard-sidebar.tsx"]);
    const importLine =
      result.files[0]!.content.match(/import\s*\{[^}]*\}\s*from\s*["']lucide-react["'];?/)?.[0] ??
      "";
    expect(importLine).toContain("LogOut as LogoutIcon");
    expect(importLine).toContain("LayoutDashboard");
    expect(importLine).not.toContain("Users");
    expect(importLine).not.toContain("BarChart3");
  });

  it("leaves a user-rewritten sidebar (other form) untouched", () => {
    const rewritten = [
      `"use client";`,
      `import Link from "next/link";`,
      `export function DashboardSidebar() {`,
      `  return (`,
      `    <aside>`,
      `      <Link href="/">Hem</Link>`,
      `      <Link href="/custom">Anpassad</Link>`,
      `    </aside>`,
      `  );`,
      `}`,
    ].join("\n");

    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", rewritten)],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(rewritten);
  });

  it("does not rewrite on follow-up even when the scaffold form still matches", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", DASHBOARD_SIDEBAR)],
      routePlan: offertlyftetPlan(),
      isFollowUp: true,
      scaffold: SIDEBAR_SURFACE,
    });

    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(DASHBOARD_SIDEBAR);
  });

  // SM-048/SM-051: the manifest points the surface out. Without a
  // `navSurface` (auth-pages, portfolio, base-nextjs, projekt-bas-app, or a
  // scaffold-less run) nothing is guessed from filenames and nothing changes.
  it("is a no-op when the scaffold has no navSurface", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", DASHBOARD_SIDEBAR)],
      routePlan: offertlyftetPlan(),
      scaffold: {},
    });
    expect(result.changedPaths).toEqual([]);

    const noScaffold = syncNavItemsFromRoutePlan({
      files: [file("components/dashboard-sidebar.tsx", DASHBOARD_SIDEBAR)],
      routePlan: offertlyftetPlan(),
      scaffold: null,
    });
    expect(noScaffold.changedPaths).toEqual([]);
  });

  it("only touches the file the navSurface points at", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [
        file("components/dashboard-sidebar.tsx", DASHBOARD_SIDEBAR),
        file("components/site-header.tsx", BLOG_SITE_HEADER),
      ],
      routePlan: offertlyftetPlan(),
      scaffold: SIDEBAR_SURFACE,
    });
    expect(result.changedPaths).toEqual(["components/dashboard-sidebar.tsx"]);
    expect(result.files[1]!.content).toBe(BLOG_SITE_HEADER);
  });
});

describe("syncNavItemsFromRoutePlan — header form ({ label, href })", () => {
  it("removes the blog header link when the plan drops /blog, keeping '/'", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", BLOG_SITE_HEADER)],
      routePlan: onePagePlan(),
      scaffold: HEADER_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/site-header.tsx"]);
    const header = result.files[0]!.content;
    expect(extractNavHrefs(header)).toEqual(["/"]);
    expect(header).not.toContain('href: "/blog"');
    expect(header).not.toContain("Blogg\", href");
    // The route plan owns the items. Imports, markup and menu behaviour
    // must survive exactly as supplied by the scaffold.
    const navItems = /^const navItems = \[[\s\S]*?^\];/m;
    expect(header.split(navItems)).toEqual(BLOG_SITE_HEADER.split(navItems));
  });

  it("keeps the blog header link when the plan includes /blog", () => {
    const plan: RoutePlan = {
      ...onePagePlan(),
      routes: [
        { path: "/", name: "Hem", intent: "Landing", required: true },
        { path: "/blog", name: "Blogg", intent: "Articles", required: true },
      ],
    };
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", BLOG_SITE_HEADER)],
      routePlan: plan,
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(BLOG_SITE_HEADER);
  });

  it("never touches in-page anchors: landing-page header is a no-op", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER)],
      routePlan: onePagePlan(),
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(LANDING_SITE_HEADER);
    expect(result.files[0]!.content).toContain("#erbjudande");
  });

  it("never touches in-page anchors: saas-landing marketing header is a no-op", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/marketing-header.tsx", SAAS_MARKETING_HEADER)],
      routePlan: onePagePlan(),
      scaffold: { navSurface: "components/marketing-header.tsx" },
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(SAAS_MARKETING_HEADER);
    expect(result.files[0]!.content).toContain("#pricing");
  });

  it("keeps mailto:, external, template and hash-on-root hrefs while dropping unplanned pages", () => {
    const header = [
      `const navItems = [`,
      `  { label: "Start", href: "/" },`,
      `  { label: "Om", href: "/om" },`,
      `  { label: "Kontakt", href: "mailto:hej@example.com" },`,
      `  { label: "Extern", href: "https://example.com" },`,
      // Protocol-relative URL is external — must survive the filter
      // (PR #986 AI-review finding F-5d7cbff1a261).
      `  { label: "CDN", href: "//cdn.example.com" },`,
      `  { label: "Sektion", href: "/#kontakt" },`,
      "  { label: \"Dynamisk\", href: `/product/${1}` },",
      `];`,
      `export function SiteHeader() { return null; }`,
    ].join("\n");
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", header)],
      routePlan: onePagePlan(),
      scaffold: HEADER_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/site-header.tsx"]);
    const next = result.files[0]!.content;
    expect(next).not.toContain('href: "/om"');
    expect(next).toContain('href: "/"');
    expect(next).toContain("mailto:hej@example.com");
    expect(next).toContain("https://example.com");
    expect(next).toContain("//cdn.example.com");
    expect(next).toContain('href: "/#kontakt"');
    expect(next).toContain("/product/${1}");
  });
});

describe("syncNavItemsFromRoutePlan — beställda sidor länkas (F14)", () => {
  function brochurePlan(): RoutePlan {
    return {
      provenance: { primarySource: "brief", sources: ["brief", "scaffold"] },
      siteType: "brochure",
      reason: "customer chose pages",
      routes: [
        { path: "/", name: "Hem", intent: "Landing", required: true },
        { path: "/om-oss", name: "Om oss", intent: "About", required: true },
        { path: "/tjanster", name: "Tjänster", intent: "Services", required: true },
        { path: "/tjanster/[slug]", name: "Tjänst", intent: "Detail", required: false },
        { path: "/tjanster/flytt", name: "Flytt", intent: "Detail", required: false },
        { path: "/tack", name: "Tack", intent: "Form receipt", required: false },
        { path: "/integritetspolicy", name: "Integritetspolicy", intent: "Legal", required: false },
      ],
    };
  }

  function planOf(routes: Array<[string, string]>): RoutePlan {
    return {
      provenance: { primarySource: "brief", sources: ["brief"] },
      siteType: "brochure",
      reason: "test",
      routes: routes.map(([path, name]) => ({ path, name, intent: "x", required: true })),
    };
  }

  function page(route: string): CodeFile {
    return file(`app${route === "/" ? "" : route}/page.tsx`, "export default function Page() { return null; }");
  }

  /** The layout that renders the scaffold header, so the header is in use. */
  const LAYOUT = file(
    "app/layout.tsx",
    `import { SiteHeader } from "@/components/site-header";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body><SiteHeader />{children}</body></html>; }`,
  );

  const PAGES = [
    page("/"),
    page("/om-oss"),
    page("/tjanster"),
    page("/tjanster/[slug]"),
    page("/tjanster/flytt"),
    page("/tack"),
    page("/integritetspolicy"),
  ];

  function syntaxErrors(code: string): number {
    const source = ts.createSourceFile("x.tsx", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    return (source as unknown as { parseDiagnostics: unknown[] }).parseDiagnostics.length;
  }

  it("adds a header link for each planned public page that has a page file but no nav link", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, ...PAGES],
      routePlan: brochurePlan(),
      scaffold: HEADER_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/site-header.tsx"]);
    const header = result.files[0]!.content;
    expect(extractNavHrefs(header)).toEqual(["/om-oss", "/tjanster"]);
    expect(extractNavLabels(header)).toEqual([
      "[Sektion 1]",
      "[Sektion 2]",
      "Kontakt",
      "Om oss",
      "Tjänster",
    ]);
    expect(header).toContain('href: "#erbjudande"');
    const navItems = /^const navItems = \[[\s\S]*?^\];/m;
    expect(header.split(navItems)).toEqual(LANDING_SITE_HEADER.split(navItems));
    expect(syntaxErrors(header)).toBe(0);
    // Pages are never removed.
    expect(result.files.slice(2)).toEqual(PAGES);
  });

  it("leaves technical, dynamic and nested detail pages out of the menu", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, ...PAGES],
      routePlan: brochurePlan(),
      scaffold: HEADER_SURFACE,
    });
    const header = result.files[0]!.content;
    expect(header).not.toContain('"/tack"');
    expect(header).not.toContain('"/integritetspolicy"');
    expect(header).not.toContain("/tjanster/");
  });

  it("matches technical pages on word parts, not exact names", () => {
    for (const path of [
      "/allmanna-villkor",
      "/personuppgiftspolicy",
      "/dataskyddspolicy",
      "/orderbekraftelse",
      "/logga-ut",
      "/unsubscribe",
      "/avregistrera",
      "/cookies",
      "/mitt-konto",
      "/sok",
      "/_components",
    ]) {
      expect(isPublicInformationRoute(path), path).toBe(false);
    }
    for (const path of ["/om-oss", "/kontakt", "/priser", "/tjanster", "/sokrates", "/galleri"]) {
      expect(isPublicInformationRoute(path), path).toBe(true);
    }
  });

  it("matches konto, admin, kassa, profil, register, search and cookies only as whole words", () => {
    for (const path of [
      "/kontor",
      "/om-kontoret",
      "/kontorsstadning",
      "/administration",
      "/ekonomiadministration",
      "/kassasystem",
      "/profilklader",
      "/registervard",
      "/research",
    ]) {
      expect(isPublicInformationRoute(path), path).toBe(true);
    }
    for (const path of ["/konto", "/mitt-konto", "/admin", "/kassa", "/profil", "/register", "/search", "/sok", "/cookies"]) {
      expect(isPublicInformationRoute(path), path).toBe(false);
    }
  });

  it("writes Swedish menu text: plan name translated, else a readable slug", () => {
    expect(menuLabelForRoute("/contact", "Contact")).toBe("Kontakt");
    expect(menuLabelForRoute("/pricing", "Pricing")).toBe("Priser");
    expect(menuLabelForRoute("/support", "Support")).toBe("Kundservice");
    expect(menuLabelForRoute("/work", "Work")).toBe("Projekt");
    expect(menuLabelForRoute("/om-oss", "  ")).toBe("Om oss");
    expect(menuLabelForRoute("/om-oss", "/om-oss")).toBe("Om oss");
    expect(menuLabelForRoute("/var-historia", "Vår historia")).toBe("Vår historia");

    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, page("/"), page("/contact"), page("/pricing")],
      routePlan: planOf([["/", "Home"], ["/contact", "Contact"], ["/pricing", "Pricing"]]),
      scaffold: HEADER_SURFACE,
    });
    expect(extractNavLabels(result.files[0]!.content).slice(3)).toEqual(["Priser"]);
  });

  it("does not double a menu item that already has the same text (ecommerce `Om oss → /#om`)", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", ECOMMERCE_SITE_HEADER), LAYOUT, page("/"), page("/products"), page("/om-oss")],
      routePlan: planOf([["/", "Hem"], ["/products", "Produkter"], ["/om-oss", "Om oss"]]),
      scaffold: HEADER_SURFACE,
    });
    const labels = extractNavLabels(result.files[0]!.content);
    expect(labels.filter((label) => label === "Om oss")).toHaveLength(1);
    expect(result.files[0]!.content).not.toContain('href: "/om-oss"');
  });

  it("does not double a menu item that already has the same text (landing `Kontakt → #kontakt`)", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, page("/"), page("/kontakt")],
      routePlan: planOf([["/", "Hem"], ["/kontakt", "Kontakt"]]),
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(LANDING_SITE_HEADER);
  });

  it("leaves a scaffold header nobody imports, so the preflight warning stands", () => {
    const ownHeader = file(
      "components/header.tsx",
      `export function Header() { return <nav><a href="/">Hem</a><a href="/#kontakt">Kontakt</a></nav>; }`,
    );
    const layout = file(
      "app/layout.tsx",
      `import { Header } from "@/components/header";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body><Header />{children}</body></html>; }`,
    );
    const files = [file("components/site-header.tsx", LANDING_SITE_HEADER), ownHeader, layout, page("/"), page("/om-oss")];
    const result = syncNavItemsFromRoutePlan({
      files,
      routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files).toEqual(files);
    const preflight = runFinalizePreflightAll({
      files: result.files,
      actualRoutes: ["/", "/om-oss"],
      plannedRoutePaths: ["/", "/om-oss"],
    });
    expect(preflight.unlinkedPlannedRoutes.map((route) => route.path)).toContain("/om-oss");
  });

  it("adds no link when the page is already linked from the footer", () => {
    const footer = file(
      "components/site-footer.tsx",
      `export function SiteFooter() { return <footer><a href="/om-oss">Om oss</a><a href="/tjanster">Tjänster</a></footer>; }`,
    );
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), footer, LAYOUT, ...PAGES],
      routePlan: brochurePlan(),
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(LANDING_SITE_HEADER);
  });

  it("never adds a link to a planned page whose file is missing (no dead link)", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, page("/"), page("/om-oss")],
      routePlan: brochurePlan(),
      scaffold: HEADER_SURFACE,
    });
    expect(extractNavHrefs(result.files[0]!.content)).toEqual(["/om-oss"]);
  });

  it("adds nothing on follow-up", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", LANDING_SITE_HEADER), LAYOUT, ...PAGES],
      routePlan: brochurePlan(),
      isFollowUp: true,
      scaffold: HEADER_SURFACE,
    });
    expect(result.changedPaths).toEqual([]);
  });

  it("filters and adds in the same pass on the blog header", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", BLOG_SITE_HEADER), LAYOUT, ...PAGES],
      routePlan: brochurePlan(),
      scaffold: HEADER_SURFACE,
    });
    expect(extractNavHrefs(result.files[0]!.content)).toEqual(["/", "/om-oss", "/tjanster"]);
  });

  it("handles other array names, `name:`, href first, `as const` and `satisfies`", () => {
    const shapes = [
      `const sections = [\n  { name: "Tjänster", href: "#tjanster" },\n  { name: "Kontakt", href: "#kontakt" },\n] as const;`,
      `const links = [\n  { href: "/", label: "Hem" },\n] as const;`,
      `const menu = [\n  { title: 'Hem', href: '/' },\n] satisfies Array<{ title: string; href: string }>;`,
      `export const items: Array<{ label: string; href: string }> = [\n  { label: "Hem", href: "/" },\n];`,
    ];
    for (const decl of shapes) {
      const name = /(?:const)\s+(\w+)/.exec(decl)![1]!;
      const header = `import Link from "next/link";\n${decl}\nexport function SiteHeader() { return <nav>{${name}.map((item) => <Link key={item.href} href={item.href}>x</Link>)}</nav>; }\n`;
      const result = syncNavItemsFromRoutePlan({
        files: [file("components/site-header.tsx", header), LAYOUT, page("/"), page("/om-oss")],
        routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
        scaffold: HEADER_SURFACE,
      });
      const next = result.files[0]!.content;
      expect(result.changedPaths, decl).toEqual(["components/site-header.tsx"]);
      expect(next, decl).toMatch(/\/om-oss/);
      expect(next, decl).toMatch(/(?:label|name|title): ["']Om oss["']/);
      expect(syntaxErrors(next), decl).toBe(0);
    }
    // Same key order as the existing items.
    const hrefFirst = `const links = [\n  { href: "/", label: "Hem" },\n] as const;\nexport function H() { return links.map((l) => l.href); }\n`;
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", hrefFirst), LAYOUT, page("/"), page("/om-oss")],
      routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
      scaffold: HEADER_SURFACE,
    });
    expect(result.files[0]!.content).toContain(`{ href: "/om-oss", label: "Om oss" },\n] as const;`);
  });

  it("leaves unknown forms untouched", () => {
    const unknown = [
      // Items without href: the JSX builds `#${id}`, an added page link would break.
      `const sections = [\n  { id: "om", label: "Om" },\n] as const;\nexport function H() { return sections.map((s) => s.id); }`,
      // Template literal text.
      "const navItems = [\n  { label: `Hem`, href: \"/\" },\n];\nexport function H() { return navItems.map((s) => s.href); }",
      // Extra field.
      `const navItems = [\n  { label: "Hem", href: "/", external: false },\n];\nexport function H() { return navItems.map((s) => s.href); }`,
      // Expression as text.
      `const navItems = [\n  { label: t("nav.home"), href: "/" },\n];\nexport function H() { return navItems.map((s) => s.href); }`,
      // Not rendered with .map.
      `const navItems = [\n  { label: "Hem", href: "/" },\n];\nexport function H() { return null; }`,
      // Two candidate arrays: cannot tell the menu from the other list.
      `const a = [{ label: "Hem", href: "/" }];\nconst b = [{ label: "X", href: "/x" }];\nexport function H() { return [a.map((i) => i), b.map((i) => i)]; }`,
    ];
    for (const header of unknown) {
      const result = syncNavItemsFromRoutePlan({
        files: [file("components/site-header.tsx", header), LAYOUT, page("/"), page("/om-oss")],
        routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
        scaffold: HEADER_SURFACE,
      });
      expect(result.changedPaths, header).toEqual([]);
      expect(result.files[0]!.content).toBe(header);
    }
  });

  it("leaves a list of social links or languages alone, even as the only array", () => {
    const social = `import Link from "next/link";\nconst socialLinks = [\n  { label: "Instagram", href: "https://instagram.com/x" },\n];\nexport function SiteHeader() { return <header><nav><Link href="/">Hem</Link></nav>{socialLinks.map((s) => <a key={s.href} href={s.href}>{s.label}</a>)}</header>; }`;
    const languages = `const languages = [\n  { label: "EN", href: "/en" },\n  { label: "SV", href: "/" },\n];\nexport function SiteHeader() { return <header><a href="/">Hem</a>{languages.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}</header>; }`;
    // No name hint, but not a single internal link either.
    const external = `const items = [\n  { label: "Facebook", href: "https://facebook.com/x" },\n];\nexport function SiteHeader() { return <header>{items.map((s) => <a key={s.href} href={s.href}>{s.label}</a>)}</header>; }`;
    for (const header of [social, languages, external]) {
      const result = syncNavItemsFromRoutePlan({
        files: [file("components/site-header.tsx", header), LAYOUT, page("/"), page("/om-oss")],
        routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
        scaffold: HEADER_SURFACE,
      });
      expect(result.changedPaths, header).toEqual([]);
      expect(result.files[0]!.content).toBe(header);
    }
  });

  it("leaves an `as const` menu alone when a type must cover every href", () => {
    const plan = planOf([["/", "Hem"], ["/besok", "Besök"], ["/om-oss", "Om oss"]]);
    const pages = [page("/"), page("/besok"), page("/om-oss")];
    const menu = `const links = [\n  { label: "Hem", href: "/" },\n  { label: "Besök", href: "/besok" },\n] as const;\n`;
    const render = `export function SiteHeader() { return <nav>{links.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}</nav>; }\n`;
    const unsafe = [
      // Reviewer's case: an exhaustive table keyed on the hrefs (TS2741 on a new one).
      `${menu}type Href = (typeof links)[number]["href"];\nconst icons: Record<Href, string> = { "/": "home", "/besok": "pin" };\n${render}`,
      `${menu}const icons: Record<(typeof links)[number]["href"], string> = { "/": "home", "/besok": "pin" };\n${render}`,
      `${menu}type Keys = keyof typeof links;\n${render}`,
    ];
    for (const header of unsafe) {
      const result = syncNavItemsFromRoutePlan({
        files: [file("components/site-header.tsx", header), LAYOUT, ...pages],
        routePlan: plan,
        scaffold: HEADER_SURFACE,
      });
      expect(result.changedPaths, header).toEqual([]);
    }
    // A `typeof` table in a file that imports the header counts too.
    const exported = `export ${menu}${render}`;
    const importer = file(
      "app/page.tsx",
      `import { links, SiteHeader } from "@/components/site-header";\nconst icons: Record<(typeof links)[number]["href"], string> = { "/": "h", "/besok": "b" };\nexport default function Page() { return <SiteHeader />; }`,
    );
    const viaImporter = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", exported), importer, page("/besok"), page("/om-oss")],
      routePlan: plan,
      scaffold: HEADER_SURFACE,
    });
    expect(viaImporter.changedPaths).toEqual([]);
    // The union as a prop annotation only widens (Linje's `current`): allowed.
    const prop = `${menu}export function SiteHeader({ current }: { current: (typeof links)[number]["href"] }) { return <nav>{links.map((l) => <a key={l.href} href={l.href} aria-current={current === l.href ? "page" : undefined}>{l.label}</a>)}</nav>; }\n`;
    const allowed = syncNavItemsFromRoutePlan({
      files: [file("components/site-header.tsx", prop), LAYOUT, ...pages],
      routePlan: plan,
      scaffold: HEADER_SURFACE,
    });
    expect(allowed.changedPaths).toEqual(["components/site-header.tsx"]);
    expect(allowed.files[0]!.content).toContain(`{ label: "Om oss", href: "/om-oss" },\n] as const;`);
  });

  /**
   * The 11 real versions in the build quality fixture, with one ordered page
   * (`/om-oss`) added that no link reaches. Tenn and Runa render `#${id}` from
   * `{ id, label }` items, a form that cannot take a page link safely; Linje
   * (`links`, href first) and Lyktrutan (`sections`, `name:`) take it.
   */
  it("adds the link in 6 of the 11 real fixture headers and leaves the other 5 as they are", () => {
    const dir = join(__dirname, "../eval/fixtures/byggkvalitet/versions");
    const names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
    expect(names).toHaveLength(11);
    const changed: string[] = [];
    for (const name of names) {
      const files = (JSON.parse(readFileSync(join(dir, name), "utf8")) as CodeFile[]).map((entry) => ({
        path: entry.path,
        content: entry.content,
        language: entry.language ?? "tsx",
      }));
      const before = files.find((entry) => entry.path === "components/site-header.tsx")!.content;
      const result = syncNavItemsFromRoutePlan({
        files: [...files, page("/om-oss")],
        routePlan: planOf([["/", "Hem"], ["/om-oss", "Om oss"]]),
        scaffold: HEADER_SURFACE,
      });
      const after = result.files.find((entry) => entry.path === "components/site-header.tsx")!.content;
      if (after !== before) {
        changed.push(name.replace(/\.json$/, ""));
        expect(after, name).toMatch(/(?:label|name): "Om oss"/);
        expect(after, name).toContain('"/om-oss"');
        expect(syntaxErrors(after), name).toBe(0);
      }
    }
    expect(changed).toEqual([
      "5ff9cae5-c068-46a6-b4cf-d92d7a6d496a",
      "8e92075e-3e34-4b56-a9f7-f59ae9c6c1da",
      "c5852b7c-ba31-4c71-b4c2-fc0d14e6827e",
      "c630e2c3-8fb1-49a7-9aa8-c64fdee0931f",
      "e50dfdef-73ec-48e1-91b5-b8fc4d6f0340",
      "eb14afa7-08c9-4b9c-9e0d-0b1364f8ace0",
    ]);
  });
});

describe("syncNavItemsFromRoutePlan — footerLinks form + multiple surfaces (SM-055)", () => {
  const ECOMMERCE_SURFACES = {
    navSurface: ["components/site-header.tsx", "components/site-footer.tsx"],
  };
  const FOOTER_ONLY = { navSurface: "components/site-footer.tsx" };

  function productsPlan(): RoutePlan {
    return {
      provenance: { primarySource: "prompt", sources: ["prompt", "scaffold"] },
      siteType: "brochure",
      reason: "ecommerce default catalog",
      routes: [
        { path: "/", name: "Hem", intent: "Landing", required: true },
        { path: "/products", name: "Produkter", intent: "Catalog", required: true },
      ],
    };
  }

  function storefrontPlan(): RoutePlan {
    return {
      provenance: { primarySource: "prompt", sources: ["prompt", "scaffold"] },
      siteType: "brochure",
      reason: "ecommerce with declared extras planned",
      routes: [
        { path: "/", name: "Hem", intent: "Landing", required: true },
        { path: "/products", name: "Produkter", intent: "Catalog", required: true },
        { path: "/categories", name: "Kategorier", intent: "Browse", required: false },
        { path: "/om", name: "Om oss", intent: "About", required: false },
      ],
    };
  }

  it("filters unplanned ecommerce footer links on a one-page plan and keeps '/'", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER)],
      routePlan: onePagePlan(),
      scaffold: FOOTER_ONLY,
    });

    expect(result.changedPaths).toEqual(["components/site-footer.tsx"]);
    const footer = result.files[0]!.content;
    expect(footer).toContain('href: "/"');
    expect(footer).not.toContain('href: "/products"');
    expect(footer).not.toContain('href: "/categories"');
    expect(footer).not.toContain('href: "/om"');
    expect(footer).not.toContain("/category/category-1");
    expect(footer).not.toContain("/category/category-2");
    expect(footer).not.toContain("Butik:");
    expect(footer).toContain("Info:");
    expect(footer).toContain("[Butiksnamn]");
  });

  it("keeps /products on the default catalog plan and still drops undeclared category slugs", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER)],
      routePlan: productsPlan(),
      scaffold: FOOTER_ONLY,
    });

    expect(result.changedPaths).toEqual(["components/site-footer.tsx"]);
    const footer = result.files[0]!.content;
    expect(footer).toContain('href: "/products"');
    expect(footer).toContain('href: "/"');
    expect(footer).not.toContain('href: "/categories"');
    expect(footer).not.toContain('href: "/om"');
    expect(footer).not.toContain("/category/category-1");
    expect(footer).not.toContain("/category/category-2");
  });

  it("drops only example category slugs when /products, /categories and /om are planned", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER)],
      routePlan: storefrontPlan(),
      scaffold: FOOTER_ONLY,
    });

    expect(result.changedPaths).toEqual(["components/site-footer.tsx"]);
    const footer = result.files[0]!.content;
    expect(footer).toContain('href: "/products"');
    expect(footer).toContain('href: "/categories"');
    expect(footer).toContain('href: "/#om"');
    expect(footer).toContain('href: "/"');
    expect(footer).not.toContain("/category/category-1");
    expect(footer).not.toContain("/category/category-2");
  });

  it("syncs header and footer together when navSurface is a list, leaving other files alone", () => {
    const extra = file("components/cart-drawer.tsx", "export function CartDrawer(){ return null; }");
    const result = syncNavItemsFromRoutePlan({
      files: [
        file("components/site-header.tsx", ECOMMERCE_SITE_HEADER),
        file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER),
        extra,
      ],
      routePlan: onePagePlan(),
      scaffold: ECOMMERCE_SURFACES,
    });

    expect(result.changedPaths).toEqual([
      "components/site-header.tsx",
      "components/site-footer.tsx",
    ]);
    const header = result.files[0]!.content;
    const footer = result.files[1]!.content;
    expect(extractNavHrefs(header)).toEqual(["/", "/#om"]);
    expect(header).not.toContain('href: "/products"');
    expect(footer).toContain('href: "/"');
    expect(footer).not.toContain('href: "/products"');
    expect(result.files[2]!.content).toBe(extra.content);
  });

  it("does not touch footerLinks when the footer is not in navSurface", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [
        file("components/site-header.tsx", ECOMMERCE_SITE_HEADER),
        file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER),
      ],
      routePlan: onePagePlan(),
      scaffold: HEADER_SURFACE,
    });

    expect(result.changedPaths).toEqual(["components/site-header.tsx"]);
    expect(result.files[1]!.content).toBe(ECOMMERCE_SITE_FOOTER);
  });

  it("does not rewrite footerLinks on follow-up", () => {
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-footer.tsx", ECOMMERCE_SITE_FOOTER)],
      routePlan: onePagePlan(),
      isFollowUp: true,
      scaffold: FOOTER_ONLY,
    });

    expect(result.changedPaths).toEqual([]);
    expect(result.files[0]!.content).toBe(ECOMMERCE_SITE_FOOTER);
  });

  it("keeps mailto and external footer hrefs while dropping unplanned pages", () => {
    const footer = [
      `const footerLinks = {`,
      `  Butik: [`,
      `    { label: "Produkter", href: "/products" },`,
      `    { label: "Kontakt", href: "mailto:hej@example.com" },`,
      `  ],`,
      `  Extra: [`,
      `    { label: "Extern", href: "https://example.com" },`,
      `    { label: "CDN", href: "//cdn.example.com" },`,
      `  ],`,
      `};`,
      `export function SiteFooter() { return null; }`,
    ].join("\n");
    const result = syncNavItemsFromRoutePlan({
      files: [file("components/site-footer.tsx", footer)],
      routePlan: onePagePlan(),
      scaffold: FOOTER_ONLY,
    });

    expect(result.changedPaths).toEqual(["components/site-footer.tsx"]);
    const next = result.files[0]!.content;
    expect(next).not.toContain('href: "/products"');
    expect(next).toContain("Butik:");
    expect(next).toContain("mailto:hej@example.com");
    expect(next).toContain("https://example.com");
    expect(next).toContain("//cdn.example.com");
  });
});
