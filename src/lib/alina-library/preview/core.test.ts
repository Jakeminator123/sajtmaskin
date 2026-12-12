import { describe, expect, it } from "vitest";
import type { LibraryItemSource } from "../contract";
import { createPreviewCore, previewCore as core, type PlanFile, type PreviewCore } from "./core";
import cultFamilyButtonDemo from "./__fixtures__/cult-ui-family-button-demo.json";
import reuiBadgeBlock from "./__fixtures__/reui-c-badge-1.json";
import shadcnDialogDemo from "./__fixtures__/shadcn-dialog-demo.json";
import shadcnLogin01 from "./__fixtures__/shadcn-login-01.json";
import { PREVIEW_PACKAGE_PINS } from "./shell-document";

const pins = { ...PREVIEW_PACKAGE_PINS };

/** Untransformed TS is close enough for import planning (type-only imports aside). */
function planFixture(source: LibraryItemSource, preview: PreviewCore = core) {
  const files: PlanFile[] = [
    ...source.files.map((f) => ({ path: f.path, own: true, code: f.content })),
    ...source.dependencyFiles.map((f) => ({ path: f.path, own: false, code: f.content })),
  ];
  const entry = preview.pickEntry(source.files);
  if (!entry) throw new Error("no entry");
  return { entry, plan: preview.planPreview({ files, entryPath: entry.path, npm: source.npm, pins }) };
}

function moduleCode(plan: ReturnType<typeof planFixture>["plan"], key: string): string {
  const found = plan.modules.find((m) => m.key === key);
  if (!found) throw new Error(`module ${key} missing; have ${plan.modules.map((m) => m.key).join(", ")}`);
  return found.code;
}

describe("createPreviewCore is self-contained", () => {
  it("runs from its own source text, as the shell embeds it", () => {
    const fromSource = new Function(`return (${createPreviewCore.toString()})();`)() as PreviewCore;
    const { plan } = planFixture(shadcnLogin01 as LibraryItemSource, fromSource);
    expect(plan.fatal).toBeNull();
    expect(plan).toEqual(planFixture(shadcnLogin01 as LibraryItemSource).plan);
  });
});

describe("paths and module keys", () => {
  it("normalises paths and strips script extensions and index files", () => {
    expect(core.normalizePath("./registry\\new-york-v4//ui/../ui/button.tsx")).toBe("registry/new-york-v4/ui/button.tsx");
    expect(core.moduleKeyForPath("registry/new-york-v4/ui/button.tsx")).toBe("@/registry/new-york-v4/ui/button");
    expect(core.moduleKeyForPath("components/thing/index.ts")).toBe("@/components/thing");
    expect(core.moduleKeyForPath("styles/theme.css")).toBe("@/styles/theme.css");
  });

  it("chooses sucrase transforms by extension", () => {
    expect(core.transformsFor("a.ts")).toEqual(["typescript"]);
    expect(core.transformsFor("a.tsx")).toEqual(["typescript", "jsx"]);
    expect(core.transformsFor("a.jsx")).toEqual(["jsx"]);
  });
});

describe("import scanning and rewriting", () => {
  const code = [
    '"use client"',
    'import * as React from "react"',
    "import {",
    "  Card,",
    "  type CardProps,",
    '} from "@/registry/new-york-v4/ui/card"',
    'import Default, { a as b } from "./local"',
    'import "./side.css"',
    'export { x } from "../re-export"',
    'const Lazy = React.lazy(() => import("./lazy"))',
    'const label = "imported from elsewhere"',
  ].join("\n");

  it("finds static, side-effect, re-export and dynamic specifiers but not prose", () => {
    expect(core.findImportSpecifiers(code)).toEqual([
      "react",
      "@/registry/new-york-v4/ui/card",
      "./local",
      "../re-export",
      "./side.css",
      "./lazy",
    ]);
  });

  it("rewrites only the mapped specifiers", () => {
    const out = core.rewriteImportSpecifiers(code, { "./local": "@/lib/local", "./lazy": "@/lazy" });
    expect(out).toContain('import Default, { a as b } from "@/lib/local"');
    expect(out).toContain('import("@/lazy")');
    expect(out).toContain('import * as React from "react"');
    expect(out).toContain('"imported from elsewhere"');
  });

  it("collects imported names for placeholder modules", () => {
    expect(core.findImportedNames(code, "@/registry/new-york-v4/ui/card")).toEqual({
      hasDefault: false,
      namespace: false,
      named: ["Card", "CardProps"],
    });
    expect(core.findImportedNames(code, "./local")).toEqual({ hasDefault: true, namespace: false, named: ["a"] });
    expect(core.findImportedNames(code, "react").namespace).toBe(true);
  });

  it("lists export names in source order", () => {
    const source = [
      'export const description = "A bar chart"',
      "export function ChartBarDefault() { return null }",
      "function Inner() {}",
      "export default function Page() {}",
      "export { Inner as Named, helper }",
    ].join("\n");
    expect(core.listExportNames(source)).toEqual(["description", "ChartBarDefault", "default", "Named", "helper"]);
  });
});

describe("entry selection", () => {
  it("prefers page, then demo/example, then block, then a non-ui component", () => {
    expect(core.pickEntry([{ path: "blocks/login-01/components/login-form.tsx" }, { path: "blocks/login-01/page.tsx" }])).toEqual({
      path: "blocks/login-01/page.tsx",
      kind: "page",
    });
    expect(core.pickEntry([{ path: "registry/magicui/marquee.tsx" }, { path: "registry/example/marquee-demo.tsx" }])?.kind).toBe("demo");
    expect(core.pickEntry([{ path: "registry/new-york-v4/charts/chart-bar-default.tsx" }])?.kind).toBe("block");
    expect(core.pickEntry([{ path: "c-badge-1.tsx", type: "registry:block" }])?.kind).toBe("block");
    expect(core.pickEntry([{ path: "registry/new-york-v4/ui/button.tsx", type: "registry:ui" }])).toEqual({
      path: "registry/new-york-v4/ui/button.tsx",
      kind: "component",
    });
    expect(core.pickEntry([{ path: "hooks/use-x.ts" }, { path: "lib/thing.tsx" }, { path: "components/hero.tsx" }])?.path).toBe(
      "components/hero.tsx",
    );
    expect(core.pickEntry([{ path: "README.md" }])).toBeNull();
  });
});

describe("local import resolution", () => {
  const keys = [
    "@/registry/new-york-v4/ui/button",
    "@/registry/new-york-v4/ui/card",
    "@/registry/default/ui/family-button",
    "@/registry/new-york-v4/hooks/use-mobile",
    "@/badge",
    "@/registry/x/utils",
  ];

  it("resolves exact paths, relative paths and aliases by path suffix", () => {
    expect(core.resolveLocalImport("@/registry/new-york-v4/ui/button", "a/page.tsx", keys)).toBe("@/registry/new-york-v4/ui/button");
    expect(core.resolveLocalImport("@/components/ui/card", "a/page.tsx", keys)).toBe("@/registry/new-york-v4/ui/card");
    expect(core.resolveLocalImport("../ui/family-button", "registry/default/example/demo.tsx", keys)).toBe(
      "@/registry/default/ui/family-button",
    );
    expect(core.resolveLocalImport("@/hooks/use-mobile", "a/page.tsx", keys)).toBe("@/registry/new-york-v4/hooks/use-mobile");
    expect(core.resolveLocalImport("@/components/reui/badge", "c-badge-1.tsx", keys)).toBe("@/badge");
  });

  it("refuses a bare match on a generic basename and unknown files", () => {
    expect(core.resolveLocalImport("@/lib/utils", "a/page.tsx", keys)).toBeNull();
    expect(core.resolveLocalImport("@/components/ui/input", "a/page.tsx", keys)).toBeNull();
  });
});

describe("npm specifiers", () => {
  const declared = core.declaredVersions(["recharts@3.8.0", "@radix-ui/react-icons", "@scope/pkg@^1.2.0", "cn"]);

  it("reads declared versions", () => {
    expect(declared).toEqual({ recharts: "3.8.0", "@scope/pkg": "^1.2.0" });
  });

  it("pins React, prefers the item's version, then the baseline, then latest", () => {
    expect(core.npmModuleUrl("react", declared, pins)).toBe("https://esm.sh/react@19.3.1");
    expect(core.npmModuleUrl("react-dom/client", declared, pins)).toBe("https://esm.sh/react-dom@19.3.1/client?external=react");
    expect(core.npmModuleUrl("recharts", declared, pins)).toBe("https://esm.sh/recharts@3.8.0?external=react,react-dom");
    expect(core.npmModuleUrl("lucide-react", declared, pins)).toBe("https://esm.sh/lucide-react@0.577.0?external=react,react-dom");
    expect(core.npmModuleUrl("@radix-ui/react-icons", declared, pins)).toBe(
      "https://esm.sh/@radix-ui/react-icons?external=react,react-dom",
    );
    expect(core.npmModuleUrl("motion/react", declared, pins)).toBe("https://esm.sh/motion/react?external=react,react-dom");
  });
});

describe("planPreview on real registry items", () => {
  it("plans @shadcn/login-01: page entry, aliases resolved, `cn` mapped to the built-in utils", () => {
    const { entry, plan } = planFixture(shadcnLogin01 as LibraryItemSource);
    expect(entry).toEqual({ path: "registry/new-york-v4/blocks/login-01/page.tsx", kind: "page" });
    expect(plan.fatal).toBeNull();
    expect(plan.missing).toEqual([]);
    expect(plan.entryKey).toBe("@/registry/new-york-v4/blocks/login-01/page");
    expect(plan.entryExports).toContain("default");
    const keys = plan.modules.map((m) => m.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "@/registry/new-york-v4/blocks/login-01/components/login-form",
        "@/registry/new-york-v4/ui/field",
        "@/registry/new-york-v4/ui/separator",
        "@/__sm__/utils",
      ]),
    );
    expect(moduleCode(plan, "@/registry/new-york-v4/ui/button")).toContain('from "@/__sm__/utils"');
    expect(plan.remote["radix-ui"]).toBe("https://esm.sh/radix-ui@1.8.3?external=react,react-dom");
    expect(plan.remote["tailwind-merge"]).toBe("https://esm.sh/tailwind-merge@3.7.3?external=react,react-dom");
    expect(plan.remote.react).toBe("https://esm.sh/react@19.3.1");
    expect(plan.remote["react/"]).toBe("https://esm.sh/react@19.3.1/");
    expect(plan.remote.cn).toBeUndefined();
  });

  it("plans @shadcn/dialog-demo with placeholders for the files the resolver did not deliver", () => {
    const { entry, plan } = planFixture(shadcnDialogDemo as LibraryItemSource);
    expect(entry.kind).toBe("demo");
    expect(plan.missing.map((m) => m.specifier).sort()).toEqual([
      "@/registry/new-york-v4/ui/button",
      "@/registry/new-york-v4/ui/input",
      "@/registry/new-york-v4/ui/label",
    ]);
    const input = moduleCode(plan, "@/__sm__/missing/registry/new-york-v4/ui/input");
    expect(input).toContain("export const Input = make(");
    expect(core.describePlanGaps(plan)).toMatch(/^Saknade filer visas som platshållare: /);
  });

  it("plans @reui/c-badge-1 (style radix-nova) whose files sit at bare paths", () => {
    const { entry, plan } = planFixture(reuiBadgeBlock as LibraryItemSource);
    expect(entry).toEqual({ path: "c-badge-1.tsx", kind: "block" });
    expect(plan.missing).toEqual([]);
    expect(moduleCode(plan, "@/c-badge-1")).toContain('from "@/badge"');
  });

  it("plans @cult-ui/family-button-demo: relative import resolved, motion/react behind the parallax shim", () => {
    const { plan } = planFixture(cultFamilyButtonDemo as LibraryItemSource);
    expect(plan.missing).toEqual([]);
    expect(moduleCode(plan, "@/registry/default/example/family-button-demo")).toContain(
      'from "@/registry/default/ui/family-button"',
    );
    const shim = moduleCode(plan, "@/__sm__/motion/motion-react");
    expect(shim).toContain('export * from "https://esm.sh/motion/react?external=react,react-dom"');
    expect(shim).toContain("flags.parallax === false");
    expect(plan.motionSpecifiers).toEqual(["@/__sm__/motion/motion-react"]);
    expect(moduleCode(plan, "@/registry/default/example/family-button-demo")).toContain('from "@/__sm__/motion/motion-react"');
    expect(plan.remote["react-use-measure"]).toBe("https://esm.sh/react-use-measure?external=react,react-dom");
  });

  it("shims next/* imports and collects next/font/google names", () => {
    const files: PlanFile[] = [
      {
        path: "app/page.tsx",
        own: true,
        code: [
          'import Link from "next/link"',
          'import Image from "next/image"',
          'import { useRouter } from "next/navigation"',
          'import { Inter, Geist_Mono } from "next/font/google"',
          'import { cookies } from "next/headers"',
          'import "react-day-picker/style.css"',
          "export default function Page() { return null }",
        ].join("\n"),
      },
    ];
    const plan = core.planPreview({ files, entryPath: "app/page.tsx", npm: [], pins });
    expect(plan.fatal).toBeNull();
    expect(moduleCode(plan, "@/__sm__/next/link")).toContain('React.createElement("a"');
    expect(moduleCode(plan, "@/__sm__/next/image")).toContain('React.createElement("img"');
    expect(moduleCode(plan, "@/__sm__/next/navigation")).toContain("export function usePathname()");
    expect(moduleCode(plan, "@/__sm__/next/font/google")).toContain('export const Geist_Mono = font("Geist Mono")');
    expect(plan.missing.map((m) => m.specifier)).toEqual(["next/headers"]);
    expect(plan.ignored).toEqual(["react-day-picker/style.css"]);
  });

  it("reports a failed entry transform as fatal and a failed dependency as a placeholder", () => {
    const fatal = core.planPreview({
      files: [{ path: "a.tsx", own: true, code: null, error: "Error transforming a.tsx: Unexpected token (3:4)" }],
      entryPath: "a.tsx",
      npm: [],
      pins,
    });
    expect(fatal.fatal).toBe("Fel i a.tsx: Unexpected token (3:4)");

    const partial = core.planPreview({
      files: [
        { path: "a.tsx", own: true, code: 'import { B } from "./b"\nexport default function A() { return null }' },
        { path: "b.tsx", own: false, code: null, error: "boom" },
      ],
      entryPath: "a.tsx",
      npm: [],
      pins,
    });
    expect(partial.fatal).toBeNull();
    expect(partial.failed).toEqual([{ path: "b.tsx", message: "boom" }]);
    expect(moduleCode(partial, "@/a")).toContain('from "@/__sm__/missing/b"');
  });

  it("appends item CSS without directives the browser build cannot follow", () => {
    const plan = core.planPreview({
      files: [
        { path: "a.tsx", own: true, code: "export default function A() { return null }" },
        { path: "styles/x.css", own: true, code: '@import "tailwindcss";\n@plugin "x";\n.a { color: red; }' },
      ],
      entryPath: "a.tsx",
      npm: [],
      pins,
    });
    expect(plan.css).toBe("/* styles/x.css */\n.a { color: red; }");
  });
});
