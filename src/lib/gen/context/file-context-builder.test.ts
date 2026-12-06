import { describe, expect, it } from "vitest";
import { buildFileContext } from "./file-context-builder";
import type { CodeFile } from "../parser";

function makeFile(path: string, body: string): CodeFile {
  const ext = path.split(".").pop() ?? "";
  return { path, content: body, language: ext };
}

const PIN_GLOBAL_CSS = "/* PIN_GLOBALS_MARKER */ body { background: oklch(0.2 0 0); }";
const PIN_LAYOUT_TSX = "/* PIN_LAYOUT_MARKER */ export default function Layout() { return null; }";

describe("buildFileContext pinnedFiles (Fix A)", () => {
  it("includes pinned files with full content even when maxFilesWithContent would exclude them", () => {
    const files: CodeFile[] = [
      makeFile("app/page.tsx", "// page\n".repeat(5)),
      makeFile("components/A.tsx", "// a\n".repeat(5)),
      makeFile("components/B.tsx", "// b\n".repeat(5)),
      makeFile("components/C.tsx", "// c\n".repeat(5)),
      makeFile("components/D.tsx", "// d\n".repeat(5)),
      makeFile("components/E.tsx", "// e\n".repeat(5)),
      makeFile("app/globals.css", PIN_GLOBAL_CSS),
      makeFile("app/layout.tsx", PIN_LAYOUT_TSX),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 2,
      pinnedFiles: ["app/globals.css", "app/layout.tsx"],
      maxChars: 20_000,
    });

    expect(ctx.summary).toContain("PIN_GLOBALS_MARKER");
    expect(ctx.summary).toContain("PIN_LAYOUT_MARKER");
  });

  it("ignores pinned paths that don't exist in files", () => {
    const files: CodeFile[] = [makeFile("app/page.tsx", "// page")];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 4,
      pinnedFiles: ["app/globals.css", "app/page.tsx"],
      maxChars: 20_000,
    });

    expect(ctx.summary).toContain("app/page.tsx");
    expect(ctx.totalFiles).toBe(1);
  });

  it("emits pinned files first in the content section", () => {
    const files: CodeFile[] = [
      makeFile("app/page.tsx", "/* PAGE_MARKER */"),
      makeFile("app/globals.css", PIN_GLOBAL_CSS),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 4,
      pinnedFiles: ["app/globals.css"],
      maxChars: 20_000,
    });

    const pinIdx = ctx.summary.indexOf("PIN_GLOBALS_MARKER");
    const pageIdx = ctx.summary.indexOf("PAGE_MARKER");
    expect(pinIdx).toBeGreaterThan(0);
    expect(pageIdx).toBeGreaterThan(0);
    expect(pinIdx).toBeLessThan(pageIdx);
  });

  it("dedupes repeated pinned paths", () => {
    const files: CodeFile[] = [
      makeFile("app/globals.css", PIN_GLOBAL_CSS),
      makeFile("app/page.tsx", "// page"),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 4,
      pinnedFiles: ["app/globals.css", "app/globals.css"],
      maxChars: 20_000,
    });

    const matches = ctx.summary.match(/PIN_GLOBALS_MARKER/g) ?? [];
    expect(matches.length).toBe(1);
  });
});

describe("buildFileContext binary / favicon exclusion", () => {
  it("keeps favicon/base64 in the file table but never in Current File Contents", () => {
    const files: CodeFile[] = [
      makeFile("app/page.tsx", "/* PAGE_CONTENT */"),
      makeFile("app/layout.tsx", "/* LAYOUT_CONTENT */"),
      {
        path: "app/favicon.ico",
        language: "binary",
        content: "base64:AAAA" + "A".repeat(400),
      },
      {
        path: "public/hero.png",
        language: "binary",
        content: "base64:BBBB" + "B".repeat(400),
      },
      makeFile("components/header.tsx", "/* HEADER_CONTENT */"),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 6,
      maxChars: 20_000,
    });

    expect(ctx.summary).toContain("| app/favicon.ico |");
    expect(ctx.summary).toContain("| public/hero.png |");
    expect(ctx.summary).toContain("## Current File Contents");
    expect(ctx.summary).toContain("### app/page.tsx");
    expect(ctx.summary).toContain("### components/header.tsx");
    expect(ctx.summary).not.toContain("### app/favicon.ico");
    expect(ctx.summary).not.toContain("### public/hero.png");
    expect(ctx.summary).not.toContain("base64:AAAA");
    expect(ctx.summary).not.toContain("base64:BBBB");
  });

  it("does not let a binary file consume a content slot under a tight cap", () => {
    const files: CodeFile[] = [
      {
        path: "app/favicon.ico",
        language: "binary",
        content: "base64:FFFF",
      },
      makeFile("app/page.tsx", "/* PAGE_SLOT */"),
      makeFile("app/layout.tsx", "/* LAYOUT_SLOT */"),
      makeFile("components/a.tsx", "/* A_SLOT */"),
      makeFile("components/b.tsx", "/* B_SLOT */"),
      makeFile("components/c.tsx", "/* C_SLOT */"),
      makeFile("components/d.tsx", "/* D_SLOT */"),
      makeFile("components/e.tsx", "/* E_SLOT */"),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 3,
      maxChars: 20_000,
    });

    const contentSection = ctx.summary.split("## Current File Contents")[1] ?? "";
    const contentHeaders = [...contentSection.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    expect(contentHeaders).toHaveLength(3);
    expect(contentHeaders).not.toContain("app/favicon.ico");
    expect(contentHeaders[0]).toBe("app/page.tsx");
  });
});

function shownFiles(summary: string): string[] {
  const contentSection = summary.split("## Current File Contents")[1] ?? "";
  return [...contentSection.matchAll(/^### (.+)$/gm)].map((m) => m[1]);
}

// Prod chat 92c84c88 (2026-11-28): "lägg en knapp bredvid … längst upp" reached
// the model without components/site-header.tsx. The six slots held the page,
// layout, globals, an API route, robots.ts and sitemap.ts, so the header was
// rewritten blind and the owner's logo disappeared.
describe("buildFileContext shows what the visitor sees before what renders nothing", () => {
  const layout = [
    `import { SiteHeader } from "@/components/site-header";`,
    `import { SiteFooter } from "@/components/site-footer";`,
    `import "./globals.css";`,
    `export default function RootLayout({ children }) { return <body><SiteHeader />{children}<SiteFooter /></body>; }`,
  ].join("\n");
  const project: CodeFile[] = [
    makeFile("app/api/placeholder/route.ts", "export async function GET() { return new Response('ok'); }"),
    makeFile("app/globals.css", "body { margin: 0; }"),
    makeFile("app/layout.tsx", layout),
    makeFile("app/page.tsx", `import { Intro } from "../components/intro";\nexport default function Page() { return <Intro />; }`),
    makeFile("app/robots.ts", "export default function robots() { return {}; }"),
    makeFile("app/sitemap.ts", "export default function sitemap() { return []; }"),
    makeFile("components/intro.tsx", "export function Intro() { return <h1>Hej</h1>; }"),
    makeFile("components/site-footer.tsx", "export function SiteFooter() { return <footer />; }"),
    makeFile("components/site-header.tsx", "export function SiteHeader() { return <header>LOGO_MARKER</header>; }"),
    makeFile("components/unused-card.tsx", "export function UnusedCard() { return <div />; }"),
  ];

  it("gives the layout's header and footer a slot ahead of route handlers, robots and sitemap", () => {
    const ctx = buildFileContext({
      files: project,
      includeContents: true,
      maxFilesWithContent: 6,
      maxChars: 20_000,
    });

    expect(shownFiles(ctx.summary)).toEqual([
      "app/page.tsx",
      "app/layout.tsx",
      "app/globals.css",
      "components/site-header.tsx",
      "components/site-footer.tsx",
      "components/intro.tsx",
    ]);
    expect(ctx.summary).toContain("LOGO_MARKER");
  });

  it("resolves the same imports in a src/ project", () => {
    const ctx = buildFileContext({
      files: project.map((file) => ({ ...file, path: `src/${file.path}` })),
      includeContents: true,
      maxFilesWithContent: 4,
      maxChars: 20_000,
    });

    expect(shownFiles(ctx.summary)).toEqual([
      "src/app/page.tsx",
      "src/app/layout.tsx",
      "src/app/globals.css",
      "src/components/site-header.tsx",
    ]);
  });

  it("puts files that render nothing last, after components and lib", () => {
    const ctx = buildFileContext({
      files: [...project, makeFile("lib/data.ts", "export const data = [];")],
      includeContents: true,
      maxFilesWithContent: 20,
      maxChars: 20_000,
    });

    expect(shownFiles(ctx.summary).slice(-3)).toEqual([
      "app/api/placeholder/route.ts",
      "app/robots.ts",
      "app/sitemap.ts",
    ]);
  });

  it("skips a file that does not fit instead of hiding every file behind it", () => {
    const files: CodeFile[] = [
      makeFile("app/page.tsx", "/* PAGE */"),
      makeFile("components/huge.tsx", "x".repeat(5_000)),
      makeFile("components/small.tsx", "/* SMALL_MARKER */"),
    ];

    const ctx = buildFileContext({
      files,
      includeContents: true,
      maxFilesWithContent: 6,
      maxChars: 1_500,
    });

    expect(shownFiles(ctx.summary)).toEqual(["app/page.tsx", "components/small.tsx"]);
  });
});
