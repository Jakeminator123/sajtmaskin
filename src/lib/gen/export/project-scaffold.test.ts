import { describe, expect, it } from "vitest";
import {
  applyBaselinePackageJsonMerge,
  buildCompleteProject,
  mergePackageJsonWithBaseline,
  mergeTsconfigWithBaseline,
} from "./project-scaffold";
import { buildExportableProject } from "./build-exportable-project";
import { runProjectSanityChecks } from "../validation/project-sanity";
import type { CodeFile } from "../parser";
import { PIPELINE_ENV_LOCAL_MARKER } from "../preview/env-local";
import { KNOWN_PACKAGES } from "../autofix/dep-completer";

// Compare stale model input with the unmodified baseline. Independent platform /
// source-template parity is owned by project-scaffold-baseline-parity.test.ts.
const baseline = mergePackageJsonWithBaseline({}, { dependencies: {} }) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

describe("mergePackageJsonWithBaseline", () => {
  it("fills scripts and devDependencies when the model omits them", () => {
    const model = JSON.parse(
      JSON.stringify({
        dependencies: {
          next: "^16.2.3",
          react: "^19.2.0",
          "react-dom": "^19.2.0",
          "lucide-react": "^0.460.0",
        },
      }),
    ) as Record<string, unknown>;

    const merged = mergePackageJsonWithBaseline(model, { dependencies: {} }) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
      dependencies: Record<string, string>;
    };

    expect(merged.scripts.dev).toBe("next dev --webpack");
    expect(merged.scripts.build).toBe("next build");
    expect(merged.devDependencies.typescript).toBeDefined();
    expect(merged.devDependencies.tailwindcss).toBeDefined();
    for (const name of ["next", "react", "react-dom", "lucide-react"]) {
      expect(baseline.dependencies[name]).toBeTruthy();
      expect(merged.dependencies[name]).toBe(baseline.dependencies[name]);
    }
  });

  it("lets the model override individual script names", () => {
    const merged = mergePackageJsonWithBaseline(
      { scripts: { dev: "next dev -p 4000" } } as Record<string, unknown>,
      { dependencies: {} },
    ) as { scripts: Record<string, string> };
    expect(merged.scripts.dev).toBe("next dev -p 4000");
    expect(merged.scripts.build).toBe("next build");
  });

  it("ships postcss override so user `npm audit` stays clean (GHSA-qx2v-qp2m-jg93)", () => {
    const merged = mergePackageJsonWithBaseline({}, { dependencies: {} }) as {
      overrides: Record<string, string>;
    };
    expect(merged.overrides.postcss).toBe("^8.5.10");
  });

  it("baseline overrides win when the model emits a conflicting postcss override", () => {
    const merged = mergePackageJsonWithBaseline(
      { overrides: { postcss: "8.0.0", foo: "1.0.0" } } as Record<string, unknown>,
      { dependencies: {} },
    ) as { overrides: Record<string, string> };
    expect(merged.overrides.postcss).toBe("^8.5.10");
    expect(merged.overrides.foo).toBe("1.0.0");
  });

  it("pins lucide and three / @react-three/* to baseline so model cannot downgrade load-bearing deps", () => {
    const model = {
      dependencies: {
        "lucide-react": "^0.460.0",
        "@react-three/fiber": "^8.17.10",
        "@react-three/drei": "^9.117.3",
        three: "^0.150.0",
      },
    } as Record<string, unknown>;
    const merged = mergePackageJsonWithBaseline(model, {
      dependencies: {
        "lucide-react": "^0.469",
        "@react-three/fiber": "^9",
        "@react-three/drei": "^10",
      },
    }) as { dependencies: Record<string, string> };
    expect(merged.dependencies["lucide-react"]).toBe(baseline.dependencies["lucide-react"]);
    for (const name of ["@react-three/fiber", "@react-three/drei", "three"]) {
      expect(KNOWN_PACKAGES[name]).toBeTruthy();
      expect(merged.dependencies[name]).toBe(KNOWN_PACKAGES[name]);
    }
  });

  it.each([
    ["the model's stale pin", "1.4.3", undefined],
    ["the detected major range", undefined, "^1"],
  ])("normalizes radix-ui from %s to the exact baseline", (_source, modelRadix, detectedRadix) => {
    const merged = mergePackageJsonWithBaseline(
      {
        dependencies: {
          ...(modelRadix === undefined ? {} : { "radix-ui": modelRadix }),
          "model-only-package": "2.3.4",
        },
      },
      {
        dependencies: {
          ...(detectedRadix === undefined ? {} : { "radix-ui": detectedRadix }),
          "detected-only-package": "^5.6.7",
        },
      },
    ) as { dependencies: Record<string, string> };

    expect(merged.dependencies["radix-ui"]).toBe(baseline.dependencies["radix-ui"]);
    expect(merged.dependencies["model-only-package"]).toBe("2.3.4");
    expect(merged.dependencies["detected-only-package"]).toBe("^5.6.7");
  });

  it("pins eslint-config-next in devDependencies so the model cannot leave it on an older minor", () => {
    const merged = mergePackageJsonWithBaseline(
      { devDependencies: { "eslint-config-next": "16.2.9" } } as Record<string, unknown>,
      { dependencies: {} },
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(merged.devDependencies["eslint-config-next"]).toBe(baseline.devDependencies["eslint-config-next"]);
    expect(merged.dependencies["eslint-config-next"]).toBeUndefined();
  });

  it("moves a misplaced eslint-config-next out of dependencies", () => {
    const merged = mergePackageJsonWithBaseline(
      { dependencies: { "eslint-config-next": "16.2.9" } } as Record<string, unknown>,
      { dependencies: {} },
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(merged.devDependencies["eslint-config-next"]).toBe(baseline.devDependencies["eslint-config-next"]);
    expect(merged.dependencies["eslint-config-next"]).toBeUndefined();
    expect(merged.dependencies.next).toBe(baseline.dependencies.next);
  });

  it("H12: keeps the baseline build tooling when the model re-lists tailwind v3 or an older TypeScript", () => {
    const merged = mergePackageJsonWithBaseline(
      {
        dependencies: { tailwindcss: "^3.4.1" },
        devDependencies: { "@tailwindcss/postcss": "^4", typescript: "^5.0.0" },
      } as Record<string, unknown>,
      { dependencies: {} },
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(baseline.devDependencies.tailwindcss).toMatch(/^4\./);
    expect(baseline.devDependencies["@tailwindcss/postcss"]).toBe(baseline.devDependencies.tailwindcss);
    for (const name of ["tailwindcss", "@tailwindcss/postcss", "typescript"]) {
      expect(merged.devDependencies[name]).toBe(baseline.devDependencies[name]);
      expect(merged.dependencies[name]).toBeUndefined();
    }
  });

  it("moves a misplaced next out of devDependencies", () => {
    const merged = mergePackageJsonWithBaseline(
      { devDependencies: { next: "16.2.9" } } as Record<string, unknown>,
      { dependencies: {} },
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(merged.dependencies.next).toBe(baseline.dependencies.next);
    expect(merged.devDependencies.next).toBeUndefined();
    expect(merged.devDependencies["eslint-config-next"]).toBe(baseline.devDependencies["eslint-config-next"]);
  });
});

describe("mergeTsconfigWithBaseline", () => {
  it("keeps baseline libs/plugins/include while letting the model extend options", () => {
    const merged = mergeTsconfigWithBaseline({
      compilerOptions: {
        strict: false,
        lib: ["dom", "webworker"],
        paths: {
          "@generated/*": ["./generated/*"],
        },
      },
      include: ["custom/**/*.ts"],
    });

    const compilerOptions = merged.compilerOptions as {
      strict: boolean;
      lib: string[];
      plugins: Array<Record<string, unknown>>;
      paths: Record<string, unknown>;
    };

    expect(compilerOptions.strict).toBe(false);
    expect(compilerOptions.lib).toEqual(
      expect.arrayContaining(["dom", "dom.iterable", "esnext", "webworker"]),
    );
    expect(compilerOptions.plugins).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "next" })]),
    );
    expect(compilerOptions.paths).toMatchObject({
      "@/*": ["./*"],
      "@generated/*": ["./generated/*"],
    });
    expect(merged.include).toEqual(
      expect.arrayContaining(["next-env.d.ts", ".next/types/**/*.ts", "custom/**/*.ts"]),
    );
  });
});

describe("applyBaselinePackageJsonMerge", () => {
  it("fills a thin model package.json (name + version only) with next, react, and tailwindcss", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({ name: "model-draft", version: "0.0.1" }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: "export default function Page() { return <main>Hi</main>; }",
        language: "tsx",
      },
    ];
    const merged = applyBaselinePackageJsonMerge(files);
    const pkg = JSON.parse(merged.find((file) => file.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.dependencies.next).toBeDefined();
    expect(pkg.dependencies.react).toBeDefined();
    expect(pkg.dependencies["react-dom"]).toBeDefined();
    expect(pkg.devDependencies.tailwindcss).toBeDefined();
    expect(pkg.dependencies.tailwindcss).toBeUndefined();
    expect(pkg.scripts.build).toBe("next build");
  });
});

describe("buildCompleteProject", () => {
  it("merges minimal package.json and keeps the legacy full .env.local fallback when scope is absent", () => {
    const generated: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: { next: "^16.0.0", react: "^19.0.0", "react-dom": "^19.0.0" },
        }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div>Hi</div>; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const layout = files.find((f) => f.path === "app/layout.tsx")?.content ?? "";
    const robots = files.find((f) => f.path === "app/robots.ts")?.content ?? "";
    const sitemap = files.find((f) => f.path === "app/sitemap.ts")?.content ?? "";
    expect(layout).not.toContain("https://example.com");
    expect(robots).not.toContain("https://example.com");
    expect(sitemap).not.toContain("https://example.com");
    expect(layout).toContain("process.env.NEXT_PUBLIC_SITE_URL");
    const pkg = files.find((f) => f.path === "package.json");
    expect(pkg).toBeDefined();
    const parsed = JSON.parse(pkg!.content) as { scripts: Record<string, string> };
    expect(parsed.scripts.dev).toBe("next dev --webpack");

    const env = files.find((f) => f.path === ".env.local");
    expect(env).toBeDefined();
    expect(env!.content).toContain("Sajtmaskin");
    expect(env!.content).toMatch(/^[A-Z0-9_]+=/m);
  });

  it("persists only selected dossier placeholders in the F2 .env.local artifact", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" },
    ];

    const files = buildCompleteProject(generated, undefined, {
      lifecycleStage: "design",
      selectedDossierEnvKeys: ["STRIPE_SECRET_KEY", "MY_DOSSIER_ONLY_KEY"],
    });
    const env = files.find((file) => file.path === ".env.local");

    expect(env?.content).toContain("STRIPE_SECRET_KEY=sk_test_placeholder_preview_not_real");
    expect(env?.content).toContain(
      "MY_DOSSIER_ONLY_KEY=my_dossier_only_key_placeholder_preview_not_real",
    );
    expect(env?.content).not.toContain("CONTENTFUL_ACCESS_TOKEN=");
  });

  it("replaces a legacy pipeline env artifact but preserves a model-authored env file", () => {
    const baseFiles: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: "export default function Page() { return null; }",
        language: "tsx",
      },
    ];
    const legacyPipelineEnv = {
      path: ".env.local",
      content: `${PIPELINE_ENV_LOCAL_MARKER}\nSTRIPE_SECRET_KEY=old\nCONTENTFUL_ACCESS_TOKEN=old\n`,
      language: "text" as const,
    };

    const scoped = buildCompleteProject(
      [...baseFiles, legacyPipelineEnv],
      undefined,
      {
        lifecycleStage: "design",
        selectedDossierEnvKeys: ["STRIPE_SECRET_KEY"],
      },
    );
    const scopedEnv = scoped.find((file) => file.path === ".env.local");
    expect(scopedEnv?.content).toContain("STRIPE_SECRET_KEY=");
    expect(scopedEnv?.content).not.toContain("CONTENTFUL_ACCESS_TOKEN=");

    const modelEnv = {
      path: ".env.local",
      content: "MODEL_SELECTED_KEY=kept",
      language: "text" as const,
    };
    const modelAuthored = buildCompleteProject(
      [...baseFiles, modelEnv],
      undefined,
      {
        lifecycleStage: "design",
        selectedDossierEnvKeys: [],
      },
    );
    expect(
      modelAuthored.find((file) => file.path === ".env.local")?.content,
    ).toBe("MODEL_SELECTED_KEY=kept");
  });

  it("omits F3 tier-3 stubs and does not write an artifact for an empty dossier scope", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" },
    ];

    const f3Files = buildCompleteProject(generated, undefined, {
      lifecycleStage: "integrations",
      selectedDossierEnvKeys: [
        "STRIPE_SECRET_KEY",
        "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY",
        "MY_DOSSIER_ONLY_KEY",
      ],
    });
    const f3Env = f3Files.find((file) => file.path === ".env.local");
    expect(f3Env?.content).toContain("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=");
    expect(f3Env?.content).not.toContain("STRIPE_SECRET_KEY=");
    expect(f3Env?.content).not.toContain("MY_DOSSIER_ONLY_KEY=");

    const emptyScopedFiles = buildCompleteProject(generated, undefined, {
      lifecycleStage: "design",
      selectedDossierEnvKeys: [],
    });
    expect(emptyScopedFiles.find((file) => file.path === ".env.local")).toBeUndefined();
  });

  it("keeps original tsconfig bytes when mergeTsconfigWithBaseline is a no-op", () => {
    const first = buildCompleteProject([
      { path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" },
    ]);
    const tsconfig = first.find((file) => file.path === "tsconfig.json");
    expect(tsconfig).toBeDefined();

    const second = buildCompleteProject([
      { path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" },
      tsconfig!,
    ]);
    expect(second.find((file) => file.path === "tsconfig.json")?.content).toBe(tsconfig!.content);
  });

  it("keeps a pipeline-authored .env.local when the new scoped body is empty", () => {
    const existing = {
      path: ".env.local",
      content: `${PIPELINE_ENV_LOCAL_MARKER}\nRESEND_API_KEY=re_placeholder_preview_not_a_real_key\n`,
      language: "text" as const,
    };
    const files = buildCompleteProject(
      [
        { path: "app/page.tsx", content: "export default function Page() { return null; }", language: "tsx" },
        existing,
      ],
      undefined,
      { lifecycleStage: "design", selectedDossierEnvKeys: [] },
    );
    expect(files.find((file) => file.path === ".env.local")?.content).toBe(existing.content);
  });

  it("ships a standard .gitignore that ignores .env* but keeps env.example tracked", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];

    const files = buildCompleteProject(generated);
    const gitignore = files.find((f) => f.path === ".gitignore");
    expect(gitignore).toBeDefined();
    expect(gitignore!.content).toContain("node_modules");
    expect(gitignore!.content).toContain(".env*");
    // env.example (no leading dot, PROJECT_ENV_FILE_PATH) must stay tracked: a
    // `.env*` git pattern does NOT match it, so it is never ignored.
    expect(gitignore!.content).not.toMatch(/^env\.example$/m);
  });

  it("does not replace an existing .env.local from the model", () => {
    const custom = "# my env\nFOO=bar\n";
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: ".env.local", content: custom, language: "text" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];

    const files = buildCompleteProject(generated);
    const envFiles = files.filter((f) => f.path === ".env.local");
    expect(envFiles).toHaveLength(1);
    expect(envFiles[0]!.content).toBe(custom);
  });

  it("materializes the baseline runtime, tooling, Node range and lint command", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];
    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      engines: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
      scripts: Record<string, string>;
    };
    expect(pkg.engines.node).toBe(">=24.11.0 <25");
    for (const name of ["next", "react", "react-dom"]) {
      expect(pkg.dependencies[name]).toBe(baseline.dependencies[name]);
    }
    expect(pkg.scripts.lint).toBe("eslint .");
    for (const name of ["eslint", "eslint-config-next"]) {
      expect(baseline.devDependencies[name]).toBeTruthy();
      expect(pkg.devDependencies[name]).toBe(baseline.devDependencies[name]);
    }
  });

  it("ships a canonical use-reduced-motion hook so motion components avoid hand-rolled mounted guards", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div />; }`,
        language: "tsx",
      },
    ];
    const files = buildCompleteProject(generated);
    const hook = files.find((f) => f.path === "hooks/use-reduced-motion.ts");
    expect(hook).toBeDefined();
    expect(hook!.content).toContain('"use client"');
    expect(hook!.content).toContain("prefers-reduced-motion: reduce");
    expect(hook!.content).toContain("export function useReducedMotion");
    expect(hook!.content).toContain("addEventListener");
    expect(hook!.content).toContain("removeEventListener");
  });

  it("ships useIsMobile so shadcn sidebar typechecks without autofix stubs", () => {
    // Prod 2026-08-11: quality gate TS2307 on `@/lib/hooks/use-mobile` because
    // autofix treats the path as runtime-provided while server tsc does not.
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div />; }`,
        language: "tsx",
      },
      {
        path: "components/ui/sidebar.tsx",
        content: [
          '"use client";',
          'import { useIsMobile } from "@/lib/hooks/use-mobile";',
          "export function Sidebar() {",
          "  const mobile = useIsMobile();",
          "  return <aside data-mobile={mobile} />;",
          "}",
        ].join("\n"),
        language: "tsx",
      },
    ];
    const files = buildCompleteProject(generated);
    const hook = files.find((f) => f.path === "lib/hooks/use-mobile.ts");
    expect(hook).toBeDefined();
    expect(hook!.content).toContain('"use client"');
    expect(hook!.content).toContain("useSyncExternalStore");
    expect(hook!.content).toContain("export function useIsMobile");
    expect(hook!.content).toContain("(max-width: 767px)");
    const alias = files.find((f) => f.path === "hooks/use-mobile.ts");
    expect(alias).toBeDefined();
    expect(alias!.content).toContain('from "@/lib/hooks/use-mobile"');
    // Baseline wins over a colliding generated .tsx stub.
    const colliding: CodeFile[] = [
      ...generated,
      {
        path: "lib/hooks/use-mobile.tsx",
        content: "export function useIsMobile() { return false; }\n",
        language: "tsx",
      },
    ];
    const merged = buildCompleteProject(colliding);
    const mobileFiles = merged.filter((f) => f.path.startsWith("lib/hooks/use-mobile"));
    expect(mobileFiles).toHaveLength(1);
    expect(mobileFiles[0]!.path).toBe("lib/hooks/use-mobile.ts");
    expect(mobileFiles[0]!.content).toContain("useSyncExternalStore");

    // Same-path repair/generated content must also lose to the baseline.
    const samePath: CodeFile[] = [
      ...generated,
      {
        path: "lib/hooks/use-mobile.ts",
        content: [
          '"use client";',
          "import { useEffect, useState } from \"react\";",
          "export function useIsMobile() {",
          "  const [v, setV] = useState(false);",
          "  useEffect(() => setV(true), []);",
          "  return v;",
          "}",
        ].join("\n"),
        language: "tsx",
      },
    ];
    const forced = buildCompleteProject(samePath);
    const forcedHook = forced.find((f) => f.path === "lib/hooks/use-mobile.ts");
    expect(forcedHook).toBeDefined();
    expect(forcedHook!.content).toContain("useSyncExternalStore");
    expect(forcedHook!.content).not.toContain("useEffect");
  });

  it("uses useSyncExternalStore (lint-safe) instead of a setState-in-effect guard", () => {
    // Regression guard: the earlier `useState(false) + useEffect(setState)` shape
    // is flagged as an ERROR by eslint-config-next's
    // `react-hooks/set-state-in-effect`, which hard-blocked the F3 ReleaseGate
    // lint check for every generated site. `useSyncExternalStore` is the
    // React-blessed external-store subscription and is lint-clean.
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div />; }`,
        language: "tsx",
      },
    ];
    const files = buildCompleteProject(generated);
    const hook = files.find((f) => f.path === "hooks/use-reduced-motion.ts");
    expect(hook).toBeDefined();
    expect(hook!.content).toContain("useSyncExternalStore");
    expect(hook!.content).not.toContain("useEffect");
    expect(hook!.content).not.toMatch(/useState\s*\(/);
  });

  it("drops generated hooks/use-reduced-motion.tsx so baseline .ts wins (extension collision)", () => {
    // Repro: an earlier autofix/repair pass emitted `.tsx` alongside the
    // baseline `.ts`. Webpack picked the `.tsx` (which contained a leaked
    // `ts` markdown fence on line 1) and the preview crashed with
    // `ReferenceError: ts is not defined`. The baseline must always win.
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div />; }`,
        language: "tsx",
      },
      {
        path: "hooks/use-reduced-motion.tsx",
        content: [
          "ts",
          'import { useReducedMotion as useFramerReducedMotion } from "framer-motion";',
          "",
          "export function useReducedMotion() {",
          "  return useFramerReducedMotion();",
          "}",
        ].join("\n"),
        language: "tsx",
      },
    ];
    const files = buildCompleteProject(generated);
    const matching = files.filter((f) => f.path.startsWith("hooks/use-reduced-motion"));
    expect(matching).toHaveLength(1);
    expect(matching[0]!.path).toBe("hooks/use-reduced-motion.ts");
    expect(matching[0]!.content).toContain("matchMedia");
  });

  it("baseline package.json passes peer-compatibility sanity checks", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <div>Baseline sanity</div>; }`,
        language: "tsx",
      },
    ];
    const files = buildCompleteProject(generated);
    const sanity = runProjectSanityChecks(files);
    expect(sanity.issues.some((issue) => issue.category === "dependency_install_failure")).toBe(
      false,
    );
  });

  it("merges a model tsconfig with baseline compiler essentials", () => {
    const generated: CodeFile[] = [
      {
        path: "tsconfig.json",
        content: JSON.stringify({
          compilerOptions: {
            strict: false,
            lib: ["webworker"],
          },
          include: ["src/**/*.ts"],
        }),
        language: "json",
      },
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];

    const files = buildCompleteProject(generated);
    const tsconfig = JSON.parse(files.find((f) => f.path === "tsconfig.json")!.content) as {
      compilerOptions: {
        strict: boolean;
        lib: string[];
        plugins: Array<Record<string, unknown>>;
      };
      include: string[];
    };

    expect(tsconfig.compilerOptions.strict).toBe(false);
    expect(tsconfig.compilerOptions.lib).toEqual(
      expect.arrayContaining(["dom", "dom.iterable", "esnext", "webworker"]),
    );
    expect(tsconfig.compilerOptions.plugins).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "next" })]),
    );
    expect(tsconfig.include).toEqual(
      expect.arrayContaining(["next-env.d.ts", ".next/types/**/*.ts", "src/**/*.ts"]),
    );
  });

  it("pins react/next/fiber/drei to baseline even when model and code use old versions", () => {
    const generated: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: {
            react: "^18.2.0",
            "react-dom": "^18.2.0",
            next: "^14.0.0",
            "@react-three/fiber": "^8.17.10",
            "@react-three/drei": "^9.117.3",
            three: "^0.150.0",
          },
        }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: `import { Canvas } from "@react-three/fiber";\nimport { OrbitControls } from "@react-three/drei";\nexport default function Page() { return <Canvas><OrbitControls /></Canvas>; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    for (const name of ["react", "react-dom", "next"]) {
      expect(pkg.dependencies[name]).toBe(baseline.dependencies[name]);
    }
    for (const name of ["@react-three/fiber", "@react-three/drei", "three"]) {
      expect(pkg.dependencies[name]).toBe(KNOWN_PACKAGES[name]);
    }
  });

  it("prunes the 3D stack from package.json when no file imports it (capability false-positive bloat)", () => {
    const generated: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: {
            next: "^16.0.0",
            react: "^19.0.0",
            "react-dom": "^19.0.0",
            three: "0.182.0",
            "@react-three/fiber": "9.7.0",
            "@react-three/drei": "10.7.9",
          },
        }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <main>No 3D here</main>; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.three).toBeUndefined();
    expect(pkg.dependencies["@react-three/fiber"]).toBeUndefined();
    expect(pkg.dependencies["@react-three/drei"]).toBeUndefined();
  });

  it("keeps three (shared peer dep) when only the React-Three wrappers are imported", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/scene.tsx",
        content: `"use client";\nimport { Canvas } from "@react-three/fiber";\nexport default function Scene() { return <Canvas />; }`,
        language: "tsx",
      },
      {
        path: "app/page.tsx",
        content: `import Scene from "./scene";\nexport default function Page() { return <Scene />; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@react-three/fiber"]).toBe(KNOWN_PACKAGES["@react-three/fiber"]);
    expect(pkg.dependencies.three).toBe(KNOWN_PACKAGES.three);
  });

  it("detects scoped @radix-ui imports via dep-completer in buildCompleteProject", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `import { Dialog } from "@radix-ui/react-dialog";\nexport default function Page() { return <Dialog />; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@radix-ui/react-dialog"]).toBeDefined();
  });

  it("pins tier-3 SDK imports restored from dossiers before project sanity", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/api/checkout-session/route.ts",
        content: `import Stripe from "stripe";\nexport async function POST() { return Response.json({ ok: Boolean(Stripe) }); }`,
        language: "ts",
      },
      {
        path: "components/clerk-provider-shell.tsx",
        content: `import { ClerkProvider } from "@clerk/nextjs";\nexport function ClerkProviderShell({ children }: { children: React.ReactNode }) { return <ClerkProvider>{children}</ClerkProvider>; }`,
        language: "tsx",
      },
      {
        path: "app/page.tsx",
        content: `export default function Page() { return <main>Checkout</main>; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated);
    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.stripe).toBeDefined();
    expect(pkg.dependencies["@clerk/nextjs"]).toBeDefined();
    const sanity = runProjectSanityChecks(files);
    expect(sanity.issues.filter((issue) => issue.category === "dependency_install_failure")).toEqual([]);
  });

  it("ships a minimal eslint flat config for generated Next projects", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];

    const files = buildCompleteProject(generated);
    const eslintConfig = files.find((f) => f.path === "eslint.config.mjs");
    expect(eslintConfig).toBeDefined();
    expect(eslintConfig!.content).toContain('eslint-config-next/core-web-vitals');
    expect(eslintConfig!.content).toContain('eslint-config-next/typescript');
    expect(eslintConfig!.content).toContain("globalIgnores");
  });

  it("keeps the React Compiler-era react-hooks rules advisory (warn) so they never hard-block the ReleaseGate", () => {
    // The F3 ReleaseGate treats `eslint .` errors as blocking and warnings as
    // advisory. eslint-config-next ships these rules as errors; a single
    // hand-rolled setState-in-effect would otherwise fail the whole gate.
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];

    const files = buildCompleteProject(generated);
    const eslintConfig = files.find((f) => f.path === "eslint.config.mjs");
    expect(eslintConfig).toBeDefined();
    expect(eslintConfig!.content).toContain('"react-hooks/set-state-in-effect": "warn"');
    expect(eslintConfig!.content).toContain('"react-hooks/purity": "warn"');
    expect(eslintConfig!.content).toContain('"react-hooks/set-state-in-render": "warn"');
    expect(eslintConfig!.content).toContain('"react-hooks/use-memo": "warn"');
    // No react-hooks rule should be pinned to error in the generated config.
    expect(eslintConfig!.content).not.toMatch(/"react-hooks\/[^"]+":\s*"error"/);
    // Regression guard: the react-hooks warn override MUST be scoped to
    // eslint-config-next's own react-hooks glob. An unscoped override applies
    // these rule names to `.cjs` files too, where eslint-config-next does not
    // register the react-hooks plugin — ESLint then aborts the whole run with
    // "could not find plugin react-hooks", re-hard-blocking the ReleaseGate.
    expect(eslintConfig!.content).toContain('files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"]');
  });

  it("includes dependencies required by copied ui components when completing the project", () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: `import { HoverCard } from "@/components/ui/hover-card";\nexport default function Page() { return <HoverCard />; }`,
        language: "tsx",
      },
    ];

    const files = buildCompleteProject(generated, [
      {
        filename: "hover-card.tsx",
        content: [
          '"use client";',
          'import * as React from "react";',
          'import * as HoverCardPrimitive from "@radix-ui/react-hover-card";',
          'export function HoverCard() {',
          "  return <HoverCardPrimitive.Root />;",
          "}",
        ].join("\n"),
      },
    ]);

    const pkg = JSON.parse(files.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies["@radix-ui/react-hover-card"]).toBe("^1");
  });
});

describe("buildExportableProject", () => {
  it("produces the same output as manual buildCompleteProject + repairGeneratedFiles", async () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "components/counter.tsx",
        content: `"use client";\nexport default function Counter() {\n  const [c, setC] = useState(0);\n  return <button onClick={() => setC(c+1)}>{c}</button>;\n}`,
        language: "tsx",
      },
      { path: "app/page.tsx", content: `export default function Page() { return <div>Hi</div>; }`, language: "tsx" },
    ];

    const exported = await buildExportableProject(generated);
    expect(exported.length).toBeGreaterThan(generated.length);

    const pkg = JSON.parse(exported.find((f) => f.path === "package.json")!.content) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.dev).toBe("next dev --webpack");

    const counter = exported.find((f) => f.path === "components/counter.tsx");
    expect(counter).toBeDefined();
    expect(counter!.content).toContain('import { useState } from "react"');
  });

  // REGRESSION GUARD (Codex P2 from #282): the SHARED exportable project — which
  // also feeds the verify / quality-gate lane via `exportableToQualityGateFiles`
  // — MUST keep the placeholder `.env.local`. The fix for shipping a clean ZIP
  // strips `.env.local` ONLY at the zip/download boundary (see
  // `strip-env-local-for-zip.ts`), NEVER in this shared builder. Removing it
  // here (the superseded #282 approach) would regress the verify lane: an
  // env-dependent project could pass live preview but fail/repair in verify.
  // Do NOT change this to assert `.env.local` is absent.
  it("STILL ships the placeholder .env.local so the verify lane keeps its env", async () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      { path: "app/page.tsx", content: `export default function Page() { return <div>Hi</div>; }`, language: "tsx" },
    ];

    const exported = await buildExportableProject(generated);
    const paths = exported.map((f) => f.path);
    expect(paths).toContain(".env.local");
    // And the new standard .gitignore rides along too (inert for verify).
    expect(paths).toContain(".gitignore");
  });

  it("rehydrates a scoped pipeline env artifact for preview/verify parity", async () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "app/page.tsx",
        content: "export default function Page() { return null; }",
        language: "tsx",
      },
      {
        path: ".env.local",
        content: `${PIPELINE_ENV_LOCAL_MARKER}\nSTRIPE_SECRET_KEY=scoped\n`,
        language: "text",
      },
    ];

    const exported = await buildExportableProject(generated);
    const env = exported.find((file) => file.path === ".env.local");

    expect(env?.content).toContain("STRIPE_SECRET_KEY=");
    expect(env?.content).toContain("CONTENTFUL_ACCESS_TOKEN=");
  });

  it("verbatimRepo: passes an imported repo through untouched (no scaffold merge, no dep pins)", async () => {
    const templatePkg = {
      dependencies: { next: "14.2.3", react: "18.3.1", "react-dom": "18.3.1" },
      scripts: { dev: "next dev" },
      packageManager: "pnpm@11.1.0",
    };
    const generated: CodeFile[] = [
      { path: "package.json", content: JSON.stringify(templatePkg), language: "json" },
      { path: "pnpm-lock.yaml", content: "lockfileVersion: 9", language: "text" },
      {
        path: "src/app/page.tsx",
        content: "export default function Page() { return <div>Template</div>; }",
        language: "tsx",
      },
      {
        path: ".env.local",
        content: `${PIPELINE_ENV_LOCAL_MARKER}\nSTRIPE_SECRET_KEY=scoped\n`,
        language: "text",
      },
    ];

    const exported = await buildExportableProject(generated, { verbatimRepo: true });
    const paths = exported.map((f) => f.path);

    // Verbatim: no scaffold files injected, template versions untouched.
    expect(paths).not.toContain("app/layout.tsx");
    expect(paths).not.toContain("app/globals.css");
    const pkg = JSON.parse(exported.find((f) => f.path === "package.json")!.content) as {
      dependencies: Record<string, string>;
      packageManager?: string;
    };
    expect(pkg.dependencies.next).toBe("14.2.3");
    expect(pkg.dependencies.react).toBe("18.3.1");
    expect(pkg.packageManager).toBe("pnpm@11.1.0");
    // Pipeline-authored env artifact is dropped, but preview↔verify parity
    // (Codex P2 on #594) re-ships the PLACEHOLDER envelope: live preview
    // writes a runtime `.env.local`, so verify must not build env-less.
    const env = exported.find((f) => f.path === ".env.local");
    expect(env).toBeDefined();
    expect(env!.content).toContain("CONTENTFUL_ACCESS_TOKEN=");
    // Placeholders only — the scoped pipeline value never rides along raw.
    expect(env!.content).not.toContain("STRIPE_SECRET_KEY=scoped");
    // The repo's lockfile survives so frozen installs stay consistent.
    expect(paths).toContain("pnpm-lock.yaml");
    // Preview↔verify parity: the placeholder API route the preview VM injects
    // (startPreviewSession skipProjectScaffold path) ships in verify/export too.
    expect(paths).toContain("src/app/api/placeholder/route.ts");
    expect(paths).not.toContain("app/api/placeholder/route.ts");
  });

  it.each(["app", "src/app"])("exports a JavaScript import under %s without injecting TypeScript", async (appRoot) => {
    const files: CodeFile[] = [
      { path: "package.json", content: '{"dependencies":{"next":"16.2.3"}}', language: "json" },
      { path: `${appRoot}/page.js`, content: "export default function Page() { return <main>Ateljén</main>; }", language: "js" },
      { path: `${appRoot}/layout.jsx`, content: "export default function Layout({ children }) { return <html><body>{children}</body></html>; }", language: "jsx" },
    ];
    const exported = await buildExportableProject(files, { verbatimRepo: true });
    const routes = exported.filter((file) => file.path.includes("/api/placeholder/"));
    expect(exported.slice(0, files.length)).toEqual(files);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({
      path: `${appRoot}/api/placeholder/route.js`,
      language: "js",
      content: expect.stringContaining("function GET(request)"),
    });
    expect(routes[0]!.content).not.toContain("NextRequest");
  });

  it("uses the root App Router when both directories are present and honors an owned placeholder", async () => {
    const owned = { path: "app/api/placeholder/route.jsx", content: "export function GET(){ return new Response('owned'); }", language: "jsx" };
    const files: CodeFile[] = [
      { path: "src/app/page.tsx", content: "export default function Legacy() { return null; }", language: "tsx" },
      { path: "app/page.jsx", content: "export default function Active() { return null; }", language: "jsx" },
      owned,
    ];
    const exported = await buildExportableProject(files, { verbatimRepo: true });
    expect(exported.filter((file) => file.path.includes("/api/placeholder/"))).toEqual([owned]);
  });

  it("assembles scaffold files beside the existing src App Router without replacing its JSX layout", () => {
    const layout = { path: "src/app/layout.jsx", content: "export default function Layout({ children }) { return <html><body>{children}</body></html>; }", language: "jsx" };
    const page = { path: "src/app/page.jsx", content: "export default function Page() { return <main>Ateljén</main>; }", language: "jsx" };
    const assembled = buildCompleteProject([layout, page]);
    expect(assembled).toEqual(expect.arrayContaining([layout, page]));
    expect(assembled.map(({ path }) => path)).toContain("src/app/globals.css");
    expect(assembled.some(({ path }) => path.startsWith("app/") || path === "src/app/layout.tsx")).toBe(false);
  });

  it.each(["app", "src/app"])("fills a missing %s root layout without altering its grouped child layout", (root) => {
    const layout = {
      path: `${root}/(public)/layout.tsx`,
      content: "// The app layout owns <html><body></body></html>.\nexport default function Layout({ children }) { return <section>{children}</section>; }",
      language: "tsx",
    };
    const page = { path: `${root}/(public)/page.tsx`, content: "export default () => <main>Ateljén</main>", language: "tsx" };
    const assembled = buildCompleteProject([layout, page]);
    const rootLayout = assembled.find((file) => file.path === `${root}/layout.tsx`);
    expect(rootLayout?.content).toContain("<html");
    expect(rootLayout?.content).toContain("<body");
    expect(assembled).toContainEqual(layout);
    expect(assembled).toContainEqual(page);
  });

  it.each([
    ["jsx", "export default function Layout({ children }) { return <html><body>{children}</body></html>; }"],
    ["ts", 'import { createElement as h } from "react"; export default function Layout({ children }) { return h("html", null, h("body", null, children)); }'],
  ])("keeps a complete grouped %s root layout without a second document", (extension, content) => {
    const layout = {
      path: `app/(public)/layout.${extension}`,
      content,
      language: extension,
    };
    const page = { path: "app/(public)/page.jsx", content: "export default () => <main>Ateljén</main>", language: "jsx" };
    const assembled = buildCompleteProject([layout, page]);
    expect(assembled.filter((file) => /\/layout\./.test(file.path))).toEqual([layout]);
  });

  // Codex P2 on #594, ownership rule: a TEMPLATE-authored `.env.local` (not
  // pipeline-authored) is the repo's own file and must pass through verbatim —
  // never be replaced by the placeholder envelope.
  it("verbatimRepo: keeps a template-authored .env.local untouched", async () => {
    const generated: CodeFile[] = [
      { path: "package.json", content: "{}", language: "json" },
      {
        path: "src/app/page.tsx",
        content: "export default function Page() { return null; }",
        language: "tsx",
      },
      {
        path: ".env.local",
        content: "MY_TEMPLATE_KEY=template-owned\n",
        language: "text",
      },
    ];

    const exported = await buildExportableProject(generated, { verbatimRepo: true });
    const env = exported.find((f) => f.path === ".env.local");
    expect(env?.content).toBe("MY_TEMPLATE_KEY=template-owned\n");
  });
});

describe("runProjectSanityChecks peer heuristics", () => {
  it("flags imported third-party packages that are not pinned in package.json", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: { react: "19.2.4", next: "16.2.3" },
        }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: `import confetti from "canvas-confetti"; export default function Page() { return null; }`,
        language: "tsx",
      },
    ];
    const result = runProjectSanityChecks(files);
    expect(result.issues.some((i) => i.message.includes("canvas-confetti"))).toBe(true);
    expect(result.issues.some((i) => i.category === "dependency_install_failure")).toBe(true);
  });

  it("does not flag manually pinned third-party packages", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: {
            react: "19.2.4",
            next: "16.2.3",
            "canvas-confetti": "^1.9.3",
          },
        }),
        language: "json",
      },
      {
        path: "app/page.tsx",
        content: `import confetti from "canvas-confetti"; export default function Page() { return null; }`,
        language: "tsx",
      },
    ];
    const result = runProjectSanityChecks(files);
    expect(result.issues.some((i) => i.message.includes("canvas-confetti"))).toBe(false);
  });

  it("flags @react-three/fiber <9 with react 19", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: { react: "19.2.4", "@react-three/fiber": "8.17.10" },
        }),
        language: "json",
      },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];
    const result = runProjectSanityChecks(files);
    expect(result.issues.some((i) => i.message.includes("@react-three/fiber") && i.severity === "error")).toBe(true);
    expect(result.issues.some((i) => i.category === "dependency_install_failure")).toBe(true);
  });

  it("does not flag @react-three/fiber 9 with react 19", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: { react: "19.2.4", "@react-three/fiber": "9.1.2" },
        }),
        language: "json",
      },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];
    const result = runProjectSanityChecks(files);
    expect(result.issues.some((i) => i.message.includes("@react-three/fiber"))).toBe(false);
  });

  it("accepts next 16.2.3 with its supported react 18 peer", () => {
    const files: CodeFile[] = [
      {
        path: "package.json",
        content: JSON.stringify({
          dependencies: { react: "18.2.0", next: "16.2.3" },
        }),
        language: "json",
      },
      { path: "app/page.tsx", content: `export default function Page() { return null; }`, language: "tsx" },
    ];
    const result = runProjectSanityChecks(files);
    // Published next@16.2.3 peerDependencies include ^18.2.0.
    expect(result.issues.some((i) => i.message.includes("next") && i.message.includes("react >=19"))).toBe(false);
    expect(result.issues.some((i) => i.category === "dependency_install_failure")).toBe(false);
  });
});
