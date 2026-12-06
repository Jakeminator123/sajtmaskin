import { describe, expect, it } from "vitest";
import { getAllScaffolds } from "./registry";
import { resolveScaffoldSerializeMode, serializeScaffoldForPrompt } from "./serialize";
import type { ScaffoldManifest } from "./types";

function makeLongFile(label: string): string {
  return [
    `export const ${label} = () => {`,
    "  return (",
    "    <section>",
    `      <h2>${label}</h2>`,
    `      <p>${"content ".repeat(400)}</p>`,
    "    </section>",
    "  );",
    "};",
  ].join("\n");
}

describe("serializeScaffoldForPrompt", () => {
  it("keeps structural mode within a predictable budget", () => {
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Test scaffold",
      description: "A scaffold used for prompt-budget tests.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("Layout") },
        { path: "app/page.tsx", content: makeLongFile("HomePage") },
        { path: "app/globals.css", content: ".root { color: red; }\n".repeat(500) },
        { path: "components/hero.tsx", content: makeLongFile("Hero") },
        { path: "components/features.tsx", content: makeLongFile("Features") },
        { path: "components/testimonials.tsx", content: makeLongFile("Testimonials") },
        { path: "components/non-critical.tsx", content: "NON_CRITICAL_PAYLOAD\n".repeat(600) },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "normal",
    });

    expect(out.length).toBeLessThanOrEqual(22_500);
    expect(out).toContain("## Scaffold File Tree");
    expect(out).toContain("## Critical Scaffold Files");
    expect(out).toContain("### FileContract: app/layout.tsx");
    expect(out).toContain("### FileContract: app/page.tsx");
    expect(out).not.toContain("NON_CRITICAL_PAYLOAD");
  });

  it("prioritizes route/capability-relevant files in critical scaffold selection", () => {
    const scaffold: ScaffoldManifest = {
      id: "auth-pages",
      label: "Auth aware scaffold",
      description: "A scaffold for relevance ranking tests.",
      allowedBuildIntents: ["website", "app"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("Layout") },
        { path: "app/globals.css", content: ".root { color: red; }\n".repeat(150) },
        { path: "app/page.tsx", content: makeLongFile("HomePage") },
        { path: "components/login-form.tsx", content: makeLongFile("LoginForm") },
        { path: "components/pricing-table.tsx", content: makeLongFile("PricingTable") },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 18_000,
      contextPolicy: "light",
      routePlan: {
        provenance: { primarySource: "prompt", sources: ["prompt"] },
        siteType: "app-shell",
        reason: "test",
        routes: [{ path: "/login", name: "Login", intent: "auth", required: true }],
      },
      capabilities: {
        needsMotion: false,
        needs3D: false,
        needsCharts: false,
        needsDatabase: false,
        needsAuth: true,
        needsAppShell: false,
        needsDataUI: false,
        needsForms: true,
        needsEcommerce: false,
        needsCarousel: false,
        needsPremiumVisuals: false,
        needsCalendar: false,
        needsCommandSearch: false,
        needsThemeToggle: false,
      },
    });

    expect(out).toContain("### FileContract: components/login-form.tsx");
  });

  function nestedRouteScaffold(files: ScaffoldManifest["files"]): ScaffoldManifest {
    return {
      id: "blog",
      label: "Nested route scaffold",
      description: "A scaffold used to verify nested route ranking.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: "export default function Layout(){ return null; }" },
        { path: "app/globals.css", content: ".root { color: red; }" },
        { path: "app/page.tsx", content: "export default function HomePage(){ return null; }" },
        ...files,
      ],
    };
  }

  it("keeps a nested route page over a generic component when slots run out", () => {
    const scaffold = nestedRouteScaffold([
      { path: "app/blog/page.tsx", content: "export default function BlogIndex(){ return null; }" },
      { path: "components/non-critical.tsx", content: "NON_CRITICAL_PAYLOAD\n".repeat(20) },
    ]);

    // `light` selects 4 files, so the nested page and the component compete.
    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "light",
    });

    expect(out).toContain("### FileContract: app/blog/page.tsx");
    expect(out).not.toContain("### FileContract: components/non-critical.tsx");
    expect(out).not.toContain("NON_CRITICAL_PAYLOAD");
  });

  it("renders nested route pages before generic components so budget cuts hit components first", () => {
    const scaffold = nestedRouteScaffold([
      { path: "app/blog/page.tsx", content: "export default function BlogIndex(){ return null; }" },
      { path: "components/site-header.tsx", content: "export const SiteHeader = () => null;" },
    ]);

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "normal",
    });

    const nestedPageIdx = out.indexOf("### FileContract: app/blog/page.tsx");
    const componentIdx = out.indexOf("### FileContract: components/site-header.tsx");
    expect(nestedPageIdx).toBeGreaterThan(-1);
    expect(componentIdx).toBeGreaterThan(-1);
    expect(nestedPageIdx).toBeLessThan(componentIdx);
  });

  it("keeps a nested layout over a generic component when slots run out", () => {
    const scaffold = nestedRouteScaffold([
      { path: "app/blog/layout.tsx", content: "export default function BlogLayout(){ return null; }" },
      { path: "components/non-critical.tsx", content: "NON_CRITICAL_PAYLOAD\n".repeat(20) },
    ]);

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "light",
    });

    expect(out).toContain('```tsx file="app/blog/layout.tsx"');
    expect(out).not.toContain("NON_CRITICAL_PAYLOAD");
  });

  it("ranks a static nested route page over a dynamic-segment page", () => {
    const scaffold = nestedRouteScaffold([
      { path: "app/blog/page.tsx", content: "export default function BlogIndex(){ return null; }" },
      { path: "app/blog/[slug]/page.tsx", content: "export default function BlogPost(){ return null; }" },
    ]);

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "light",
    });

    expect(out).toContain("### FileContract: app/blog/page.tsx");
    expect(out).not.toContain("### FileContract: app/blog/[slug]/page.tsx");
  });

  it("renders a route-page as excerpt by default and shrinks Critical Scaffold Files", () => {
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Excerpt scaffold",
      description: "A scaffold used to verify excerpt-by-default for page.tsx.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("Layout") },
        {
          path: "app/page.tsx",
          maxPromptChars: 120,
          content: [
            'import Hero from "@/components/hero";',
            'import Features from "@/components/features";',
            "",
            "export default function HomePage() {",
            "  return (",
            "    <main>",
            "      <Hero>",
            `        ${"long body content ".repeat(500)}`,
            "      </Hero>",
            "      <Features />",
            "    </main>",
            "  );",
            "}",
          ].join("\n"),
        },
        { path: "app/globals.css", content: ".root { color: red; }" },
        {
          path: "components/hero.tsx",
          content: [
            'import Link from "next/link";',
            "",
            "export const Hero = (props: { title: string }) => {",
            `  return <section>${"hero body ".repeat(300)}</section>;`,
            "};",
          ].join("\n"),
        },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "normal",
    });

    expect(out).toContain("### FileContract: app/page.tsx");
    expect(out).toContain("- completeness: partial-not-executable");
    expect(out).toContain("- mustEmit: true");
    expect(out).toContain("- routePath: /");
    expect(out).toContain("representativeLines");
    expect(out).toContain("export default function HomePage()");
    expect(out).toContain("excerpt budget (120 chars)");
    expect(out).not.toContain('```tsx file="app/page.tsx"');
    expect(out).not.toContain(
      "long body content long body content long body content long body content",
    );
    expect(out).toContain("### FileContract: components/hero.tsx");
    expect(out).toContain("- completeness: signature-only");
    expect(out).not.toContain("hero body hero body hero body");
  });

  it("respects an explicit serialization=full override on a route-page file", () => {
    const fullPage = [
      'import Hero from "@/components/hero";',
      "",
      "export default function HomePage() {",
      `  return <main>${"full body content ".repeat(40)}</main>;`,
      "}",
    ].join("\n");
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Override scaffold",
      description: "A scaffold used to verify per-file serialization overrides.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("Layout") },
        { path: "app/page.tsx", content: fullPage, serialization: "full" },
        { path: "app/globals.css", content: ".root { color: red; }" },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 22_000,
      contextPolicy: "normal",
    });

    expect(out).toContain("full body content full body content");
    expect(out).not.toContain("// excerpt truncated — full file");
  });

  it("keeps inspirational mode page context to import-reference only", () => {
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Inspirational scaffold",
      description: "A scaffold used to verify init/inspirational safety.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("Layout") },
        {
          path: "app/page.tsx",
          content: [
            'import Hero from "@/components/hero";',
            "",
            "export default function HomePage() {",
            `  return <main>${"never include page body ".repeat(100)}</main>;`,
            "}",
          ].join("\n"),
        },
        { path: "app/globals.css", content: ".root { color: red; }" },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "inspirational", {
      maxChars: 10_000,
      contextPolicy: "normal",
    });

    expect(out).toContain("## Import Reference (from scaffold app/page.tsx)");
    expect(out).toContain('import Hero from "@/components/hero";');
    expect(out).not.toContain('```tsx file="app/page.tsx"');
    expect(out).not.toContain("never include page body");
  });

  it("renders oversized scaffold files as contracts instead of truncated TSX snippets", () => {
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Oversized scaffold",
      description: "A scaffold used for truncation tests.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: makeLongFile("HugeLayout") },
        { path: "components/site-header.tsx", content: makeLongFile("HugeHeader") },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 4_000,
      contextPolicy: "normal",
    });

    expect(out).not.toContain("// ... truncated");
    expect(out).not.toContain("content content content content");
    expect(out).toContain("### FileContract: app/layout.tsx");
    expect(out).toContain("### FileContract: components/site-header.tsx");
    expect(out).toContain("omitted to keep Critical Scaffold Files under 6000 chars");
  });

  it("keeps client-component imports out of representative lines", () => {
    const scaffold: ScaffoldManifest = {
      id: "landing-page",
      label: "Client component scaffold",
      description: "A scaffold used to verify client component contract extraction.",
      allowedBuildIntents: ["website"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: "export default function Layout(){ return null; }" },
        {
          path: "components/site-header.tsx",
          serialization: "excerpt",
          maxPromptChars: 240,
          content: [
            '"use client";',
            "",
            'import { Button } from "@/components/ui/button";',
            'import { useState } from "react";',
            "",
            "export function SiteHeader() {",
            "  const [open, setOpen] = useState(false);",
            "  return <Button onClick={() => setOpen(!open)}>Menu</Button>;",
            "}",
          ].join("\n"),
        },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 10_000,
      contextPolicy: "normal",
    });

    expect(out).toContain('  - `import { Button } from "@/components/ui/button";`');
    const representativeLines = out.split("- representativeLines")[1] ?? "";
    expect(representativeLines).toContain('"use client";');
    expect(representativeLines).not.toContain('import { Button } from "@/components/ui/button";');
  });

  it("keeps Critical Scaffold Files under 6k across all runtime scaffolds", () => {
    for (const scaffold of getAllScaffolds()) {
      const out = serializeScaffoldForPrompt(scaffold, "structural", {
        maxChars: 42_000,
        contextPolicy: "normal",
      });
      const critical = out.split("## Critical Scaffold Files\n\n")[1] ?? "";
      const criticalWithoutHints = critical.split("\n\n## Scaffold Hints")[0] ?? critical;
      expect(
        criticalWithoutHints.length,
        `${scaffold.id} Critical Scaffold Files too large`,
      ).toBeLessThanOrEqual(6_000);
      expect(criticalWithoutHints).not.toMatch(/```tsx file="(?:app|src\/app)\/[^"]*page\.tsx"/);
      expect(criticalWithoutHints).toContain("FileContract");
    }
  });
});

describe("resolveScaffoldSerializeMode", () => {
  it("keeps a normal auto website init inspirational", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "auto",
        siteKind: "marketing",
      }),
    ).toBe("inspirational");
  });

  it("keeps Scaffold: Av inspirational on a normal init", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "off",
        siteKind: "app",
      }),
    ).toBe("inspirational");
  });

  it("keeps a manual landing-page or base-nextjs pick inspirational on a normal init", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "manual",
        scaffoldId: "landing-page",
        siteKind: "marketing",
      }),
    ).toBe("inspirational");
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "manual",
        scaffoldId: "base-nextjs",
        siteKind: "marketing",
      }),
    ).toBe("inspirational");
  });

  it("makes a manual saas-landing pick structural even when context is normal", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "manual",
        scaffoldId: "saas-landing",
        siteKind: "marketing",
      }),
    ).toBe("structural");
  });

  it("makes a manual commerce scaffold structural even when context is normal", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init",
        contextPolicy: "normal",
        scaffoldMode: "manual",
        scaffoldId: "ecommerce",
        siteKind: "commerce",
      }),
    ).toBe("structural");
  });

  it("keeps follow-up structural on a content website", () => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "followUp",
        contextPolicy: "normal",
        scaffoldMode: "auto",
        buildIntent: "website",
        siteKind: "marketing",
      }),
    ).toBe("structural");
  });

  it.each(["marketing", "editorial", undefined] as const)(
    "keeps heavy auto website context inspirational for a %s scaffold",
    (siteKind) => {
      expect(resolveScaffoldSerializeMode({
        generationMode: "init", contextPolicy: "heavy", scaffoldMode: "auto",
        buildIntent: "website", siteKind,
      })).toBe("inspirational");
    },
  );

  it.each([
    ["website", "auto", "commerce"],
    ["website", "auto", "app"],
    ["app", "auto", undefined],
    ["website", "manual", "editorial"],
    ["website", "off", "app"],
  ] as const)("keeps heavy %s/%s/%s structural", (buildIntent, scaffoldMode, siteKind) => {
    expect(
      resolveScaffoldSerializeMode({
        generationMode: "init", contextPolicy: "heavy", buildIntent, scaffoldMode, siteKind,
      }),
    ).toBe("structural");
  });
});

describe("structural serialize copy", () => {
  it("tells the model to keep an explicit scaffold choice instead of collapsing to a landing", () => {
    const scaffold: ScaffoldManifest = {
      id: "app-shell",
      label: "App Shell",
      description: "Workspace shell.",
      siteKind: "app",
      structureProfile: "application-shell",
      contentProfile: "workspace-tools",
      allowedBuildIntents: ["app"],
      tags: [],
      promptHints: [],
      files: [
        { path: "app/layout.tsx", content: "export default function Root() { return null; }" },
        { path: "app/page.tsx", content: "export default function Home() { return null; }" },
        { path: "app/globals.css", content: ".root { color: red; }" },
      ],
    };

    const out = serializeScaffoldForPrompt(scaffold, "structural", {
      maxChars: 12_000,
      contextPolicy: "normal",
    });

    expect(out).toContain("keep its architecture and required or Route-Plan-selected pages");
    expect(out).toContain("do not resurrect routes omitted by the Route Plan");
    expect(out).toContain("do not collapse it into a generic marketing landing");
  });

  it("does not tell inspirational landing-page or base-nextjs to keep architecture", () => {
    for (const id of ["landing-page", "base-nextjs"] as const) {
      const scaffold = getAllScaffolds().find((entry) => entry.id === id);
      expect(scaffold, id).toBeTruthy();
      const out = serializeScaffoldForPrompt(scaffold!, "inspirational", {
        maxChars: 12_000,
        contextPolicy: "normal",
      });
      expect(out).toContain("Invent a unique page flow");
      expect(out).toContain("create the visual design, layout, and page structure from scratch");
      expect(out).not.toContain("keep its architecture");
    }
  });
});
