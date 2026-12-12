import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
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

  it("answers a CSS module import with the plain class names, whose rules are in the plan's CSS", async () => {
    const plan = core.planPreview({
      files: [
        {
          path: "blocks/dish.tsx",
          own: true,
          code: 'import styles from "./menu.module.css"\nimport "./side.css"\nexport default function Dish() { return styles.dish }',
        },
        { path: "blocks/menu.module.css", own: true, code: ".dish { display: grid; }" },
        { path: "blocks/side.css", own: true, code: ".side { color: red; }" },
      ],
      entryPath: "blocks/dish.tsx",
      npm: [],
      pins,
    });
    expect(plan.fatal).toBeNull();
    expect(plan.missing).toEqual([]);
    expect(moduleCode(plan, "@/blocks/dish")).toContain('from "@/__sm__/styles"');
    expect(plan.css).toContain(".dish { display: grid; }");
    const stub = moduleCode(plan, "@/__sm__/styles");
    const styles = (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(stub)}`)).default as Record<
      string,
      string
    >;
    expect(styles.dish).toBe("dish");
  });
});

describe("sampleProps", () => {
  type Props = Record<string, unknown>;
  const asList = (value: unknown) => value as Props[];

  it("fills the FAQ accordion: title and three distinct questions", () => {
    const source = [
      "type FaqAccordionProps = {",
      "  id?: string;",
      "  title: string;",
      "  description?: string;",
      "  eyebrow?: string;",
      "  items: Array<{ question: string; answer: string }>;",
      "};",
      'export function FaqAccordion({ id = "faq", title, description, eyebrow, items }: FaqAccordionProps) {',
      "  return <section id={id}>{items.map(({ question }) => <p key={question}>{question}</p>)}</section>;",
      "}",
    ].join("\n");
    const props = core.sampleProps(source, "FaqAccordion") as Props;
    expect(typeof props.title).toBe("string");
    expect((props.title as string).length).toBeGreaterThan(0);
    expect(props.id).toBeUndefined();
    const items = asList(props.items);
    expect(items).toHaveLength(3);
    expect(new Set(items.map((item) => item.question)).size).toBe(3);
    for (const item of items) expect(typeof item.answer).toBe("string");
  });

  it("reads an interface through a destructured parameter, with required numbers, booleans and links", () => {
    const source = [
      "interface CardProps extends React.HTMLAttributes<HTMLDivElement> {",
      "  heading: string",
      "  rating: number",
      "  featured: boolean",
      "  href: string",
      "  imageUrl: string",
      "  note?: string",
      "}",
      "export function Card({ heading, rating, featured, href, imageUrl }: CardProps) { return null }",
    ].join("\n");
    const props = core.sampleProps(source, "Card") as Props;
    expect(props).toMatchObject({ heading: "Rubrik för sektionen", rating: 5, featured: false, href: "#" });
    expect(String(props.imageUrl)).toMatch(/^data:image\/svg\+xml,/);
    expect(props.note).toBeUndefined();
  });

  it("reads an inline type literal on a props parameter and a default export", () => {
    const source = "export default function Hero(props: { title: string; subtitle?: string; tags: readonly string[] }) { return null }";
    const props = core.sampleProps(source, "default") as Props;
    expect(props.title).toBe("Rubrik för sektionen");
    expect(typeof props.subtitle).toBe("string");
    expect(props.tags).toHaveLength(3);
  });

  it("reads FC<Props>, forwardRef<El, Props> and an intersection with foreign attributes", () => {
    const fc = [
      "type BannerProps = { message: React.ReactNode; tone: 'info' | 'warning' }",
      "export const Banner: React.FC<BannerProps> = ({ message, tone }) => null",
    ].join("\n");
    expect(core.sampleProps(fc, "Banner")).toEqual({ message: expect.any(String), tone: "info" });

    const ref = [
      "type FieldProps = React.InputHTMLAttributes<HTMLInputElement> & { label: string }",
      "export const Field = React.forwardRef<HTMLInputElement, FieldProps>(({ label, ...rest }, ref) => null)",
    ].join("\n");
    expect(core.sampleProps(ref, "Field")).toEqual({ label: "Exempel" });
  });

  it("picks the first literal of a union and fills nested arrays of objects", () => {
    const source = [
      "type Plan = { name: string; price: string; size: 'sm' | 'lg'; perks: { label: string }[] }",
      "export function Plans({ plans }: { plans: Plan[]; layout: \"grid\" | \"list\" }) { return null }",
    ].join("\n");
    const props = core.sampleProps(source, "Plans") as Props;
    expect(props.layout).toBe("grid");
    const plans = asList(props.plans);
    expect(plans).toHaveLength(3);
    expect(new Set(plans.map((plan) => plan.name)).size).toBe(3);
    expect(plans[0]).toMatchObject({ price: "495 kr", size: "sm" });
    expect(asList(plans[0].perks)).toHaveLength(3);
  });

  it("gives function-typed members a callable no-op", () => {
    const source = [
      "type Props = { label: string; onSelect: (id: string) => void; render(item: string): React.ReactNode; onClose?: () => void }",
      "export function Picker({ label, onSelect }: Props) { return null }",
    ].join("\n");
    const props = core.sampleProps(source, "Picker") as Props;
    expect(typeof props.onSelect).toBe("function");
    expect((props.onSelect as (id: string) => unknown)("x")).toBeUndefined();
    expect(typeof props.render).toBe("function");
    expect(props.onClose).toBeUndefined();
  });

  it("leaves a prop to the component when the component gives it a default itself", () => {
    const source = [
      'import type { LucideIcon } from "lucide-react";',
      "type Feature = { icon: LucideIcon; title: string };",
      "const DEFAULTS: Feature[] = [];",
      "export function Features({",
      "  heading,",
      "  features = DEFAULTS,",
      "  columns: cols = 3,",
      "  layout = { gap: 4, dense: [1, 2] },",
      "  onPick = () => undefined,",
      "  footer,",
      "}: { heading: string; features: Feature[]; columns: number; layout: { gap: number }; onPick: () => void; footer: string }) {",
      "  return null;",
      "}",
    ].join("\n");
    const props = core.sampleProps(source, "Features") as Props;
    expect(Object.keys(props).sort()).toEqual(["footer", "heading"]);

    const allDefaulted = 'export function Card({ title = "Hej" }: { title: string }) { return null }';
    expect(core.sampleProps(allDefaulted, "Card")).toBeNull();
  });

  it("leaves out required members of unknown or imported types; arrays of them stay empty", () => {
    const source = [
      'import type { Product } from "./types"',
      "type Props = { title: string; product: Product; icon: LucideIcon; products: Product[]; when: Date }",
      "export function Shelf({ title, product, products }: Props) { return null }",
    ].join("\n");
    expect(core.sampleProps(source, "Shelf")).toEqual({ title: "Rubrik för sektionen", products: [] });
  });

  it("returns null when there is nothing to fill or the input is not a component", () => {
    expect(core.sampleProps("export function A() { return null }", "A")).toBeNull();
    expect(core.sampleProps("export function A({ x }) { return null }", "A")).toBeNull();
    expect(core.sampleProps("type P = { a?: number }\nexport function A(p: P) { return null }", "A")).toBeNull();
    expect(core.sampleProps("export function A(p: { title: string }) {}", "Missing")).toBeNull();
    expect(core.sampleProps("", "A")).toBeNull();
    expect(core.sampleProps("type P = { a: string", "A")).toBeNull();
  });

  it("is quick and silent on garbage and oversized input", () => {
    const inputs = [
      "{".repeat(300_000),
      "export function A(p: " + "{".repeat(140_000),
      "export function A(p: " + "Array<".repeat(40_000),
      "export function A(p: P) {}\n" + "type P = {a: P[]; b: P; c: string}\n".repeat(4_000),
      "type X<".repeat(20_000) + "\nexport function A(p: X) {}",
      "export function A(p: " + "(".repeat(70_000) + ")".repeat(70_000) + ") {}",
    ];
    for (const input of inputs) {
      const started = performance.now();
      const result = core.sampleProps(input, "A");
      expect(performance.now() - started).toBeLessThan(1000);
      if (result) expect(typeof result).toBe("object");
    }
    expect(core.sampleProps("{".repeat(300_000), "A")).toBeNull();
  });

  it("survives the shell's toString round trip", () => {
    const fromSource = new Function(`return (${createPreviewCore.toString()})();`)() as PreviewCore;
    const source = "type P = { title: string; items: { question: string }[] }\nexport function A(p: P) { return null }";
    expect(fromSource.sampleProps(source, "A")).toEqual(core.sampleProps(source, "A"));
  });

  describe("on the Sajtmaskin registry blocks", () => {
    const dir = path.join(process.cwd(), "src/lib/sajtmaskin-registry/blocks");
    const files = readdirSync(dir).filter((name) => name.endsWith(".tsx"));
    const read = (name: string) => readFileSync(path.join(dir, name), "utf8");
    const requiredArrays: Record<string, string[]> = {
      "faq-accordion.tsx": ["items"],
      "pricing-section.tsx": ["tiers"],
      "restaurant-menu-dish.tsx": [],
      "restaurant-menu-list.tsx": ["groups"],
      "restaurant-menu-tabs.tsx": ["categories"],
      "saas-hero.tsx": [],
    };

    function arraysAreFilled(value: unknown, where: string): void {
      if (Array.isArray(value)) {
        expect(value.length, where).toBeGreaterThan(0);
        value.forEach((item, index) => arraysAreFilled(item, `${where}[${index}]`));
      } else if (value && typeof value === "object") {
        for (const [key, inner] of Object.entries(value)) arraysAreFilled(inner, `${where}.${key}`);
      }
    }

    it("knows every block file", () => {
      expect(files.sort()).toEqual(Object.keys(requiredArrays).sort());
    });

    it.each(Object.keys(requiredArrays))("%s gets a title-like string and filled required arrays", (name) => {
      const source = read(name);
      const exportName = core.listExportNames(source).find((n) => core.isPascalCase(n)) as string;
      const related = files.filter((other) => other !== name).map(read);
      const props = core.sampleProps(source, exportName, related) as Props;
      expect(props, name).not.toBeNull();
      for (const key of requiredArrays[name]) expect(Array.isArray(props[key]), `${name}.${key}`).toBe(true);
      arraysAreFilled(props, name);
      if (name === "restaurant-menu-dish.tsx") expect(props.dish).toMatchObject({ id: "exempel-1", price: "495 kr" });
      else expect(typeof props.title).toBe("string");
    });

    it("restaurant-menu-tabs: ids stay unique and dishes need the sibling file", () => {
      const source = read("restaurant-menu-tabs.tsx");
      const withSibling = core.sampleProps(source, "RestaurantMenuTabs", [read("restaurant-menu-dish.tsx")]) as Props;
      const categories = asList(withSibling.categories);
      expect(categories.map((category) => category.id)).toEqual(["exempel-1", "exempel-2", "exempel-3"]);
      expect(asList(categories[0].dishes)).toHaveLength(3);
      const alone = core.sampleProps(source, "RestaurantMenuTabs") as Props;
      expect(asList(alone.categories)[0].dishes).toEqual([]);
    });
  });
});
