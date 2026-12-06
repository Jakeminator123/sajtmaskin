import { describe, expect, it, vi } from "vitest";
import { mergeGeneratedProjectFiles } from "../stream/finalize-merge";
import type { CodeFile } from "../parser";
import { extractAppRoutePathsFromFilePaths, type RoutePlan } from "../route-plan";
import { findRetainedOnePageRoutes, describeRetainedOnePageRoute } from "../route-plan/route-plan-verify";
import { buildTurnSummaryReceipt } from "../stream/turn-summary";
import { serializeScaffoldForPrompt, type ScaffoldSerializeMode } from "./serialize";
import type { ScaffoldManifest } from "./types";
import { isUnderRoutePath, resolveScaffoldRouteDelivery } from "./route-delivery";

vi.mock("@/lib/logging/dev-log", () => ({ devLogAppend: vi.fn() }));
vi.mock("@/lib/db/chat-repository-pg", () => ({
  getPreferredVersion: vi.fn(),
  getLatestVersion: vi.fn(),
  getVersionById: vi.fn(),
  getKnownBrokenImageReplacements: vi.fn(),
  updateVersionFiles: vi.fn(),
}));

const sharedPaths = [
  "app/page.tsx",
  "app/layout.tsx",
  "app/globals.css",
  "app/api/health/route.ts",
  "components/shared.tsx",
  "app/catalogue/page.tsx",
];
const routePaths = [
  "app/must/page.tsx",
  "app/maybe/page.tsx",
  "app/catalog/page.tsx",
  "app/product/[id]/page.tsx",
  "app/story/page.tsx",
  "app/story/[slug]/page.tsx",
  "app/login/page.tsx",
  "app/signup/page.tsx",
  "app/forgot-password/page.tsx",
];

function fixture(): ScaffoldManifest {
  return {
    id: "blog",
    label: "Route delivery fixture",
    description: "Route delivery fixture",
    allowedBuildIntents: ["website"],
    tags: [],
    promptHints: [],
    routeContract: {
      requiredRoutes: [{ path: "/must", name: "Must", planIntent: "Required by scaffold" }],
      optionalRoutes: [{ path: "/maybe", name: "Maybe", planIntent: "Optional page" }],
      declaredRoutePaths: ["/catalog", "/story", "/login", "/signup", "/forgot-password"],
      dynamicRoutePatterns: ["/product/[id]", "/story/[slug]"],
      deliveryGroups: [
        ["/catalog", "/product/[id]"],
        ["/login", "/signup", "/forgot-password"],
      ],
    },
    files: [...sharedPaths, ...routePaths].map((path) => ({
      path,
      content: path.endsWith(".css")
        ? "body { color: black; }"
        : path.endsWith("route.ts")
          ? "export function GET() { return new Response('ok'); }"
          : "export default function Fixture() { return <div>Fixture</div>; }",
    })),
  };
}

function plan(paths: string[]): RoutePlan {
  return {
    provenance: { primarySource: "prompt", sources: ["prompt"] },
    siteType: "brochure",
    reason: "fixture",
    routes: paths.map((path) => ({ path, name: path, intent: "fixture", required: true })),
  };
}

it("keeps a unique contact form and its link while retiring an inert byte-copy on the home page", () => {
  const page = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
  const copied = '<section id="priser"><h2>Prisinfo</h2><p>Be om offert.</p></section>';
  const emitted = [
    page("app/page.tsx", `import { SiteNav } from "@/components/site-nav";
      export default function Home() { return <main><SiteNav /><section id="kontakt"><h2>Kontakt</h2></section>${copied}</main>; }`),
    page("components/site-nav.tsx", `const navItems = [{ label: "Kontakt", href: "/contact" }, { label: "Priser", href: "/pricing" }];
      export function SiteNav() { return <nav><a href="/contact">Kontakt</a><a href="/pricing">Priser</a>
      <a href="#kontakt">Hoppa till kontaktuppgifter</a><a href="mailto:test@example.test">Mejl</a>
      <a href="//example.test/contact">Extern</a></nav>; }`),
    page("app/pricing/page.tsx", `export default function Pricing() { return ${copied}; }`),
    page("app/(marketing)/contact/page.tsx", 'export default function Contact() { return <form action="/api/contact" method="POST"><a href="/pricing">Priser</a><input name="actualMessage" /><button>Skicka</button></form>; }'),
    page("app/api/contact/route.ts", "export function POST() { return Response.json({ ok: true }); }"),
  ];
  const routePlan = { ...plan(["/"]), siteType: "one-page" as const, explicitPageCount: 1 };

  for (const resolvedScaffold of [{ ...fixture(), navSurface: "components/site-nav.tsx", files: [] }, null]) {
    const merged = mergeGeneratedProjectFiles({
      chatId: "one-page-delivery", originalFilesJson: JSON.stringify(emitted), generatedFiles: emitted,
      emittedFiles: emitted, resolvedScaffold, routePlan,
    });
    const files = JSON.parse(merged.filesJson) as CodeFile[];
    const paths = files.map(({ path }) => path);
    expect(paths).toContain("app/page.tsx");
    expect(paths).toContain("app/api/contact/route.ts");
    expect(paths).not.toContain("app/pricing/page.tsx");
    expect(files.find(({ path }) => path === "app/(marketing)/contact/page.tsx")?.content)
      .toBe(emitted[3]!.content.replace('href="/pricing"', 'href="/#priser"'));
    const nav = files.find(({ path }) => path === "components/site-nav.tsx")!.content;
    expect(nav).toContain('href="/#priser"');
    expect(nav).toContain('href: "/#priser"');
    expect(nav).toContain('href="/contact"');
    expect(nav).toContain('href: "/contact"');
    expect(nav).toContain('href="#kontakt"');
    expect(nav).toContain('href="mailto:test@example.test"');
    expect(nav).toContain('href="//example.test/contact"');

    const retained = findRetainedOnePageRoutes(routePlan, extractAppRoutePathsFromFilePaths(paths));
    expect(retained).toEqual(["/contact"]);
    const receipt = buildTurnSummaryReceipt({
      generationMode: "init", files,
      unresolvedFindings: retained.map((path) => ({ id: "one-page-route-retained", detail: describeRetainedOnePageRoute(path) })),
    });
    expect(receipt.outcomeSummary).toContain(describeRetainedOnePageRoute("/contact"));
  }
});

it("retains duplicate-looking route entries with a dedicated layout, dynamic segment, or an import consumer", () => {
  const file = (path: string, content: string): CodeFile => ({ path, content, language: "tsx" });
  const copy = '<section id="copy"><h2>Information</h2></section>';
  const emitted = [
    file("app/page.tsx", `import Copy from "./shared/page";
      export default function Page() { return <main>${copy}<Copy /></main>; }`),
    file("app/shared/page.tsx", 'export default function Copy() { return <section id="shared">Används på startsidan</section>; }'),
    file("app/extra/layout.tsx", 'export default function Layout({ children }) { return <><p>Unikt innehåll</p>{children}</>; }'),
    file("app/extra/page.tsx", `export default function Page() { return ${copy}; }`),
    file("app/dynamic/[slug]/page.tsx", `export default function Page() { return ${copy}; }`),
  ];
  const merged = mergeGeneratedProjectFiles({
    chatId: "one-page-preserve", originalFilesJson: JSON.stringify(emitted), generatedFiles: emitted, resolvedScaffold: null,
    routePlan: { ...plan(["/"]), siteType: "one-page", explicitPageCount: 1 },
  });
  expect(JSON.parse(merged.filesJson)).toEqual(emitted);
});

it("keeps a page when its otherwise identical home copy has an ambiguous anchor", () => {
  const staticCopy = '<section id="info"><h2>Information</h2></section>';
  const emitted: CodeFile[] = [
    { path: "app/page.tsx", language: "tsx", content: `export default function Home() { return <main><a href="/info">Läs</a><p id="info">Annan information</p>${staticCopy}</main>; }` },
    { path: "app/info/page.tsx", language: "tsx", content: `export default function Info() { return ${staticCopy}; }` },
  ];
  const result = mergeGeneratedProjectFiles({
    chatId: "one-page-ambiguous-anchor", originalFilesJson: JSON.stringify(emitted), generatedFiles: emitted,
    resolvedScaffold: null, routePlan: { ...plan(["/"]), siteType: "one-page", explicitPageCount: 1 },
  });
  expect(JSON.parse(result.filesJson)).toEqual(emitted);
});

it.each(["inline", "nav module"])("keeps the only copy of a scaffold form linked via %s", (source) => {
  const template = fixture();
  const scaffold = {
    ...template,
    files: template.files.map((file) => file.path === "app/must/page.tsx"
      ? { ...file, content: 'export default function FormPage() { return <form><label>Meddelande <input name="actualMessage"/></label></form>; }' }
      : file),
  };
  const page: CodeFile = {
    path: "app/page.tsx", language: "tsx",
    content: source === "inline"
      ? 'export default function Home() { return <a href="/must">Fyll i formuläret</a>; }'
      : 'import { nav } from "@/lib/nav"; export default function Home() { return <nav>{nav.map(item => <a key={item.href} href={item.href}>{item.text}</a>)}</nav>; }',
  };
  const generated: CodeFile[] = source === "inline" ? [page] : [
    page,
    { path: "src/lib/nav.ts", language: "ts", content: 'export const nav = [{ href: "/must", text: "Fyll i formuläret" }];' },
  ];
  const result = mergeGeneratedProjectFiles({
    chatId: "one-page-scaffold-emission", originalFilesJson: JSON.stringify(generated), generatedFiles: generated,
    emittedFiles: generated, resolvedScaffold: scaffold,
    routePlan: { ...plan(["/"]), siteType: "one-page", explicitPageCount: 1 },
  });
  const files = JSON.parse(result.filesJson) as CodeFile[];
  expect(files.find(({ path }) => path === "app/must/page.tsx")?.content).toContain('name="actualMessage"');
  for (const emitted of generated) expect(files).toContainEqual(emitted);
  expect(files.some(({ path }) => path === "app/maybe/page.tsx")).toBe(false);
});

const home: CodeFile = {
  path: "app/page.tsx",
  content: "export default function Home() { return <main>Home</main>; }",
  language: "tsx",
};

describe.each([
  ["structural", {}],
  ["inspirational", {}],
  ["structural full dump", { forceFullDump: true }],
] as const)("route delivery at serializer and materializer — %s", (label, extraOptions) => {
  const mode: ScaffoldSerializeMode = label === "inspirational" ? "inspirational" : "structural";

  it.each([
    ["root-only excludes even required routes", ["/"], []],
    ["required", ["/", "/must"], ["app/must/page.tsx"]],
    ["optional", ["/", "/maybe"], ["app/maybe/page.tsx"]],
    [
      "declared and dynamic delivery group",
      ["/", "/catalog"],
      ["app/catalog/page.tsx", "app/product/[id]/page.tsx"],
    ],
    [
      "parent delivers dynamic descendant",
      ["/", "/story"],
      ["app/story/page.tsx", "app/story/[slug]/page.tsx"],
    ],
    [
      "dynamic alone does not deliver its parent",
      ["/", "/story/[slug]"],
      ["app/story/[slug]/page.tsx"],
    ],
    [
      "auth delivery group",
      ["/", "/signup"],
      ["app/login/page.tsx", "app/signup/page.tsx", "app/forgot-password/page.tsx"],
    ],
  ])("%s", (_label, plannedPaths, deliveredRoutes) => {
    const scaffold = fixture();
    const routePlan = plan(plannedPaths);
    const before = JSON.stringify(scaffold);
    const merged = mergeGeneratedProjectFiles({
      chatId: "route-fixture",
      originalFilesJson: "[]",
      generatedFiles: [home],
      resolvedScaffold: scaffold,
      routePlan,
    });
    const materializedPaths = (JSON.parse(merged.filesJson) as CodeFile[])
      .map((file) => file.path)
      .sort();
    const expected = [...sharedPaths, ...deliveredRoutes].sort();
    // The existing materializer is the policy control: no new route deletion.
    expect(materializedPaths).toEqual(expected);
    const prompt = serializeScaffoldForPrompt(scaffold, mode, {
      maxChars: 50_000,
      routePlan,
      ...extraOptions,
    });
    for (const path of [...sharedPaths, ...routePaths]) {
      if (expected.includes(path)) expect(prompt, path).toContain(path);
      else expect(prompt, path).not.toContain(path);
    }
    expect(JSON.stringify(scaffold)).toBe(before);
  });

  it.each(["missing plan", "empty plan", "missing contract", "empty contract"])(
    "fail-open: %s",
    (condition) => {
      const scaffold = fixture();
      if (condition === "missing contract") delete scaffold.routeContract;
      if (condition === "empty contract")
        scaffold.routeContract = {
          requiredRoutes: [],
          optionalRoutes: [],
          declaredRoutePaths: [],
          dynamicRoutePatterns: [],
        };
      const routePlan =
        condition === "missing plan" ? undefined : plan(condition === "empty plan" ? [] : ["/"]);
      const merged = mergeGeneratedProjectFiles({
        chatId: "route-fail-open",
        originalFilesJson: "[]",
        generatedFiles: [home],
        resolvedScaffold: scaffold,
        routePlan,
      });
      expect((JSON.parse(merged.filesJson) as CodeFile[]).map((file) => file.path).sort()).toEqual(
        [...sharedPaths, ...routePaths].sort(),
      );
      const prompt = serializeScaffoldForPrompt(scaffold, mode, {
        maxChars: 50_000,
        routePlan,
        ...extraOptions,
      });
      for (const path of [...sharedPaths, ...routePaths]) expect(prompt).toContain(path);
    },
  );

  it("neutral follow-up keeps established route files even under a narrower plan", () => {
    const scaffold = fixture();
    const routePlan = plan(["/"]);
    const previousFiles: CodeFile[] = scaffold.files.map((file) => ({ ...file, language: "tsx" }));
    const merged = mergeGeneratedProjectFiles({
      chatId: "route-followup",
      originalFilesJson: "[]",
      generatedFiles: [home],
      resolvedScaffold: scaffold,
      routePlan,
      previousFiles,
    });
    expect((JSON.parse(merged.filesJson) as CodeFile[]).map((file) => file.path).sort()).toEqual(
      [...sharedPaths, ...routePaths].sort(),
    );
    const prompt = serializeScaffoldForPrompt(scaffold, mode, {
      generationMode: "followUp",
      maxChars: 50_000,
      routePlan,
      ...extraOptions,
    });
    for (const path of [...sharedPaths, ...routePaths]) expect(prompt).toContain(path);
  });
});

describe("extracted route policy retains its existing classification", () => {
  it("reports the deepest owner and keeps descendants when their parent is delivered", () => {
    const contract = fixture().routeContract;
    const dropped = resolveScaffoldRouteDelivery(contract, plan(["/"]))!;
    expect(dropped.classifyDrop("src\\app\\story\\[slug]\\page.tsx")).toEqual({
      routePath: "/story/[slug]",
      category: "dynamic",
    });
    expect(dropped.classifyDrop("app/must/page.tsx")).toEqual({
      routePath: "/must",
      category: "required",
    });
    expect(dropped.classifyDrop("app/maybe/page.tsx")).toEqual({
      routePath: "/maybe",
      category: "optional",
    });
    expect(dropped.classifyDrop("app/catalog/page.tsx")).toEqual({
      routePath: "/catalog",
      category: "declared",
    });
    expect(dropped.classifyDrop("app/catalogue/page.tsx")).toBeNull();
    expect(
      resolveScaffoldRouteDelivery(contract, plan(["/", "/story"]))!.classifyDrop(
        "src/app/story/[slug]/page.tsx",
      ),
    ).toBeNull();
  });

  it("retains normalization, exact route boundaries and shared files", () => {
    expect(isUnderRoutePath("src\\app\\catalog\\page.tsx", ["/catalog"])).toBe(true);
    expect(isUnderRoutePath("app/catalogue/page.tsx", ["/catalog"])).toBe(false);
    const delivered = resolveScaffoldRouteDelivery(
      fixture().routeContract,
      plan(["/", "catalog/", "/catalog"]),
    )!;
    expect(delivered.plannedRoutePaths).toEqual(["/", "/catalog"]);
    expect(delivered.classifyDrop("app/product/[id]/page.tsx")).toBeNull();
    for (const path of sharedPaths) expect(delivered.classifyDrop(path)).toBeNull();
  });
});
