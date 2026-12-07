import { inferFileLanguage } from "@/lib/utils/infer-file-language";
import { runDepCompleter, resolveKnownVersion } from "../autofix/dep-completer";
import type { CodeFile } from "../parser";
import {
  dossierMockPreviewEnvValue,
  formatDotenvBody,
  isPipelineAuthoredEnvLocal,
  loadAllPlaceholderRecordForF2,
  loadHarmlessPlaceholderRecord,
  PIPELINE_ENV_LOCAL_MARKER,
  type PreviewLifecycleStage,
} from "@/lib/gen/preview/env-local";
import { SHADCN_COMPONENTS } from "@/lib/gen/data/shadcn-components";
import { findAppRouterRootFiles, resolveAppRouterRoot } from "@/lib/gen/route-plan/path-utils";
import { PLACEHOLDER_API_ROUTE } from "./placeholder-route";

/**
 * Download/export scaffold.
 *
 * This is separate from the small runtime scaffolds under `gen/scaffolds/`:
 * - runtime scaffolds shape the model prompt before generation
 * - this file fills in missing project boilerplate when exporting/downloading
 *
 * `_template_refs/` is a third, separate concept: research material only.
 */
/**
 * Node-engine-range för **exporterade/nedladdade** projekt.
 *
 * Matcha Vercel/preview-host-lanen: Node 24. Bredare ranges kan få Vercel
 * att välja/varna om runtime-versioner som Next/Vercel inte stödjer för
 * exporterade projekt.
 */
const GENERATED_PROJECT_NODE_RANGE = ">=24.11.0 <25";

const PACKAGE_JSON = `{
  "name": "sajtmaskin-project",
  "version": "0.1.0",
  "private": true,
  "engines": {
    "node": "${GENERATED_PROJECT_NODE_RANGE}"
  },
  "scripts": {
    "dev": "next dev --webpack",
    "build": "next build",
    "start": "next start",
    "typecheck": "tsc --noEmit",
    "lint": "eslint ."
  },
  "dependencies": {
    "next": "16.5.1",
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "radix-ui": "1.8.1",
    "class-variance-authority": "0.7.1",
    "clsx": "2.1.1",
    "tailwind-merge": "3.3.0",
    "lucide-react": "0.577.0",
    "next-themes": "0.4.6",
    "sonner": "2.0.7",
    "recharts": "2.15.4",
    "cmdk": "1.1.1",
    "vaul": "1.1.2",
    "input-otp": "1.4.2",
    "embla-carousel-react": "8.6.0",
    "react-day-picker": "9.14.0",
    "react-resizable-panels": "4.7.2",
    "react-hook-form": "7.71.2",
    "@hookform/resolvers": "5.2.2",
    "zod": "4.3.6",
    "framer-motion": "12.38.0",
    "@tanstack/react-table": "8.21.3",
    "date-fns": "4.1.0",
    "react-error-boundary": "6.1.2",
    "react-intersection-observer": "10.0.3",
    "canvas-confetti": "1.9.4",
    "@tanstack/react-virtual": "3.14.4",
    "tw-animate-css": "1.4.0"
  },
  "devDependencies": {
    "eslint": "9.39.4",
    "eslint-config-next": "16.5.1",
    "typescript": "5.9.3",
    "@types/node": "24.19.2",
    "@types/react": "19.3.3",
    "@types/react-dom": "19.3.0",
    "@types/canvas-confetti": "1.9.0",
    "@tailwindcss/postcss": "4.1.18",
    "tailwindcss": "4.1.18"
  },
  "overrides": {
    "postcss": "^8.5.10"
  }
}`;

/** Parsed once — baseline for merge when the model emits a partial `package.json`. */
const BASELINE_PACKAGE_JSON = JSON.parse(PACKAGE_JSON) as Record<string, unknown>;

const TSCONFIG = `{
  "compilerOptions": {
    "target": "ES2017",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": true,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "react-jsx",
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./*"] }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts", ".next/dev/types/**/*.ts"],
  "exclude": ["node_modules"]
}`;
const BASELINE_TSCONFIG = JSON.parse(TSCONFIG) as Record<string, unknown>;

const NEXT_CONFIG = `import type { NextConfig } from "next";

/** Tier 2 preview-host (Fly): public URL is /{chatId}/* — the path key is the own-engine chat id, not the app project id. */
const previewBasePath = process.env.SAJTMASKIN_PREVIEW_BASE_PATH?.trim() || "";

const nextConfig: NextConfig = {
  // Preview only: no Next dev indicator in the builder iframe. Published
  // sites have no SAJTMASKIN_PREVIEW_BASE_PATH, so nothing changes there.
  ...(previewBasePath ? { basePath: previewBasePath, devIndicators: false as const } : {}),
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "plus.unsplash.com" },
      { protocol: "https", hostname: "images.pexels.com" },
      { protocol: "https", hostname: "*.blob.vercel-storage.com" },
      { protocol: "https", hostname: "api.dicebear.com" },
    ],
  },
  async rewrites() {
    return [{ source: "/placeholder.svg", destination: "/api/placeholder" }];
  },
};

export default nextConfig;
`;


const POSTCSS_CONFIG = `const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};
export default config;
`;

const ESLINT_CONFIG = `import { defineConfig, globalIgnores } from "eslint/config";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

export default defineConfig([
  ...nextCoreWebVitals,
  ...nextTypescript,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "dist/**",
    "next-env.d.ts",
  ]),
  // React Compiler-era react-hooks rules ship as errors in eslint-config-next.
  // They are quality signals ("prefer this pattern"), not runtime breakage, so
  // they must stay ADVISORY (warn) — a hand-rolled setState-in-effect renders
  // fine, and a single such warning should never hard-fail \`eslint .\` (the F3
  // ReleaseGate treats lint errors as blocking, warnings as advisory).
  //
  // The files scope below MUST match eslint-config-next's own react-hooks glob
  // (js, jsx, mjs, ts, tsx, mts, cts): eslint-config-next registers the
  // react-hooks plugin ONLY for those extensions. An unscoped override would
  // reference these rule names for e.g. a .cjs config file too, where the
  // plugin is NOT registered — ESLint then aborts the whole run with "could
  // not find plugin react-hooks", re-hard-blocking the ReleaseGate this fix
  // removes. (The Sajtmaskin app avoids this by injecting the same warns into
  // the already-scoped eslint-config-next objects.)
  {
    files: ["**/*.{js,jsx,mjs,ts,tsx,mts,cts}"],
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/config": "warn",
      "react-hooks/error-boundaries": "warn",
      "react-hooks/gating": "warn",
      "react-hooks/globals": "warn",
      "react-hooks/set-state-in-render": "warn",
      "react-hooks/use-memo": "warn",
    },
  },
]);
`;

const GLOBALS_CSS = `@import "tailwindcss";

@theme inline {
  --color-background: hsl(222 47% 11%);
  --color-foreground: hsl(210 40% 98%);
  --color-card: hsl(222 47% 14%);
  --color-card-foreground: hsl(210 40% 98%);
  --color-popover: hsl(222 47% 14%);
  --color-popover-foreground: hsl(210 40% 98%);
  --color-primary: hsl(217 91% 60%);
  --color-primary-foreground: hsl(0 0% 100%);
  --color-secondary: hsl(215 28% 17%);
  --color-secondary-foreground: hsl(210 40% 98%);
  --color-muted: hsl(217 33% 17%);
  --color-muted-foreground: hsl(215 20% 70%);
  --color-accent: hsl(159 64% 46%);
  --color-accent-foreground: hsl(222 47% 11%);
  --color-destructive: hsl(0 72% 51%);
  --color-destructive-foreground: hsl(0 0% 100%);
  --color-border: hsl(217 22% 26%);
  --color-input: hsl(217 22% 26%);
  --color-ring: hsl(217 91% 60%);
  --radius: 0.625rem;
}

@layer base {
  * {
    @apply border-border;
  }
  body {
    @apply bg-background text-foreground;
  }
}
`;

const LAYOUT_TSX = `import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Inter } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

export const metadata: Metadata = {
  ...(siteUrl ? { metadataBase: new URL(siteUrl) } : {}),
  title: "Sajtmaskin Project",
  description: "Generated by Sajtmaskin",
  openGraph: {
    title: "Sajtmaskin Project",
    description: "Generated by Sajtmaskin",
    ...(siteUrl ? { url: siteUrl } : {}),
    siteName: "Sajtmaskin Project",
    locale: "sv_SE",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Sajtmaskin Project",
    description: "Generated by Sajtmaskin",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="sv" className="dark" suppressHydrationWarning>
      <body className={\`\${inter.variable} antialiased\`}>
        {children}
      </body>
    </html>
  );
}
`;

const ROBOTS_TS = `import type { MetadataRoute } from "next";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
    },
    ...(siteUrl ? { sitemap: \`\${siteUrl}/sitemap.xml\` } : {}),
  };
}
`;

const SITEMAP_TS = `import type { MetadataRoute } from "next";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

export default function sitemap(): MetadataRoute.Sitemap {
  return siteUrl
    ? [
        {
          url: siteUrl,
          lastModified: new Date(),
        },
      ]
    : [];
}
`;

const LIB_UTILS = `import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
`;

/**
 * Canonical reduced-motion hook shipped with every exported project.
 *
 * Rationale: without this file, ad-hoc motion components often hand-roll
 * a \`useState(false) + useEffect(() => setReduced(mql.matches), [])\` guard.
 * That shape reads an external store (\`matchMedia\`) by calling setState
 * synchronously inside an effect — exactly what React 19 +
 * eslint-plugin-react-hooks flags under \`react-hooks/set-state-in-effect\`,
 * which ships as an ERROR in \`eslint-config-next\` and therefore hard-blocks
 * the F3 ReleaseGate lint check.
 *
 * The canonical fix is \`useSyncExternalStore\` — the React-blessed primitive
 * for subscribing to an external store like \`matchMedia\`. It is lint-clean
 * (no setState-in-effect), SSR-safe (\`getServerSnapshot\` returns \`false\` so
 * server + first client render agree, then it flips to the live value after
 * hydration) and returns a primitive boolean so it never re-renders in a loop.
 */
const LIB_USE_REDUCED_MOTION = `"use client";

import { useSyncExternalStore } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
`;

/**
 * Canonical mobile breakpoint hook shipped with every exported project.
 *
 * shadcn \`sidebar\` (and several other registry components) import
 * \`@/lib/hooks/use-mobile\`. Autofix treats that path as runtime-provided
 * (preview shims stub it), so it never materializes the file — but the
 * server quality-gate \`tsc\` runs against real project files and fails with
 * TS2307. Shipping the hook in the baseline closes that gap the same way
 * \`hooks/use-reduced-motion.ts\` does for motion.
 *
 * Uses \`useSyncExternalStore\` (lint-safe) instead of \`useState\`+\`useEffect\`
 * setState-in-effect, which \`eslint-config-next\` flags as an error.
 */
const LIB_USE_MOBILE = `"use client";

import { useSyncExternalStore } from "react";

// 768px matches shadcn sidebar's useIsMobile breakpoint.
const MOBILE_QUERY = "(max-width: 767px)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(MOBILE_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function getSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(MOBILE_QUERY).matches;
}

function getServerSnapshot(): boolean {
  return false;
}

export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
`;

/** Alias path for registry imports that still use \`@/hooks/use-mobile\`. */
const LIB_USE_MOBILE_ALIAS = `export { useIsMobile } from "@/lib/hooks/use-mobile";
`;

/** Present from first unpack so \`tsc\` / editors agree with Next before first \`next dev\`. */
const NEXT_ENV_D_TS = `/// <reference types="next" />
/// <reference types="next/image-types/global" />

// This file is maintained by Next.js — do not edit manually.
`;

/**
 * Standard Next.js project ignore list. Inert for typecheck/build/verify (git
 * never reads it during those), but it keeps `node_modules`, build output and
 * env files out of a user's repo after they `git init` an exported project.
 *
 * `.env*` matches every dotted env file (`.env`, `.env.local`, …) but NOT the
 * canonical `env.example` (no leading dot, `PROJECT_ENV_FILE_PATH`), so the env
 * template stays tracked. `!.env.example` re-includes the dotted variant if a
 * project ships one.
 */
const GITIGNORE = `node_modules
.next
out
build
dist
.env*
!.env.example
.vercel
*.log
.DS_Store
`;

const SCAFFOLD_FILES: Record<string, string> = {
  "package.json": PACKAGE_JSON,
  "next-env.d.ts": NEXT_ENV_D_TS,
  "tsconfig.json": TSCONFIG,
  "next.config.ts": NEXT_CONFIG,
  "app/api/placeholder/route.ts": PLACEHOLDER_API_ROUTE,
  "postcss.config.mjs": POSTCSS_CONFIG,
  "eslint.config.mjs": ESLINT_CONFIG,
  "app/globals.css": GLOBALS_CSS,
  "app/layout.tsx": LAYOUT_TSX,
  "app/robots.ts": ROBOTS_TS,
  "app/sitemap.ts": SITEMAP_TS,
  "lib/utils.ts": LIB_UTILS,
  "lib/hooks/use-mobile.ts": LIB_USE_MOBILE,
  "hooks/use-mobile.ts": LIB_USE_MOBILE_ALIAS,
  "hooks/use-reduced-motion.ts": LIB_USE_REDUCED_MOTION,
  ".gitignore": GITIGNORE,
};

/**
 * Paths the baseline fills in for EVERY project, regardless of scaffold or
 * dossier selection. Derived from {@link SCAFFOLD_FILES} so it cannot drift.
 * Consumed by `scaffolds/baseline-paths.ts` (dossier file-evidence must never
 * treat a baseline path as a dossier's own delivery).
 */
export const SCAFFOLD_BASELINE_FILE_PATHS: readonly string[] = Object.keys(SCAFFOLD_FILES);

// First line MUST be `PIPELINE_ENV_LOCAL_MARKER` — the env.example builder
// uses it to tell this pipeline-authored placeholder file apart from a
// genuinely model-emitted `.env.local` (see env-local.ts for the rationale).
const GENERATED_ENV_LOCAL_HEADER = `${PIPELINE_ENV_LOCAL_MARKER}
# Scoped placeholders for verification; preview builds its own merged env.
`;

/**
 * Dependencies where the scaffold baseline must always win over the model.
 * The LLM sometimes pins older majors that conflict with peer requirements
 * (e.g. React 18 + Next 16). Keep this list short and only add packages whose
 * version is load-bearing for the whole tree.
 * Lucide is pinned because generated icon validation is tied to its exact
 * runtime export set.
 *
 * The React-Three 3D stack used to live here, but it is no longer part of the
 * always-installed baseline (it is capability-gated). `applyThreeStackPolicy`
 * below pins/prunes it on demand instead.
 */
const BASELINE_PINNED_DEPS = [
  "react",
  "react-dom",
  "next",
  "radix-ui",
  "lucide-react",
] as const;

/**
 * Same idea as {@link BASELINE_PINNED_DEPS}, for load-bearing *dev* pins.
 * The build tooling belongs here: the baseline `globals.css`
 * (`@import "tailwindcss"`) and `postcss.config.mjs` (`@tailwindcss/postcss`)
 * only build with the Tailwind v4 pair, and a re-listed version would also
 * break the warm layer's dependency fingerprint.
 */
const BASELINE_PINNED_DEV_DEPS = [
  "eslint-config-next",
  "tailwindcss",
  "@tailwindcss/postcss",
  "typescript",
  "@types/react",
  "@types/react-dom",
] as const;

/**
 * Heavy, capability-gated React-Three 3D stack. `three` is the shared peer
 * dependency of fiber/drei/rapier, so the stack is treated as one group:
 *  - if any member is imported by the generated code (detected by the dep
 *    scan), keep the stack and pin every present member to the canonical
 *    platform version (KNOWN_PACKAGES), ensuring `three` ships even when only
 *    the React wrappers are imported (it is their peer dependency);
 *  - if nothing in the stack is imported, strip any members that leaked into
 *    the model `package.json` (capability false-positive bloat — e.g. a brief
 *    that tagged `visual-3d` on a prompt that never rendered a Canvas).
 */
const THREE_STACK = [
  "three",
  "@react-three/fiber",
  "@react-three/drei",
  "@react-three/rapier",
] as const;

/**
 * Drop React-Three stack members from a capability-injected dependency map
 * unless the scanned code imports one of them. Finalize applies this at the
 * injection point so the stack is never added just to be stripped again by
 * {@link applyThreeStackPolicy} during the baseline merge.
 */
export function withoutUnusedThreeStack(
  injected: Record<string, string>,
  detected: Record<string, string>,
): Record<string, string> {
  if (THREE_STACK.some((pkg) => detected[pkg] !== undefined)) return injected;
  const next = { ...injected };
  for (const pkg of THREE_STACK) delete next[pkg];
  return next;
}

/**
 * Exact baseline pins (`dependencies` + `devDependencies`). The registry check
 * skips these: they are verified by `npm run baseline-deps:verify` and
 * installed by the guest image's warm layer, so asking npm about them on every
 * finalize only costs time.
 */
export function getBaselinePackagePins(): Readonly<Record<string, string>> {
  return {
    ...((BASELINE_PACKAGE_JSON.dependencies as Record<string, string> | undefined) ?? {}),
    ...((BASELINE_PACKAGE_JSON.devDependencies as Record<string, string> | undefined) ?? {}),
  };
}

function applyThreeStackPolicy(
  dependencies: Record<string, string>,
  detected: Record<string, string>,
): void {
  const used = THREE_STACK.some((pkg) => detected[pkg] !== undefined);
  if (!used) {
    for (const pkg of THREE_STACK) delete dependencies[pkg];
    return;
  }
  for (const pkg of THREE_STACK) {
    if (dependencies[pkg] === undefined && detected[pkg] === undefined) continue;
    dependencies[pkg] = resolveKnownVersion(pkg) ?? dependencies[pkg] ?? detected[pkg];
  }
  const threePin = resolveKnownVersion("three");
  if (threePin) dependencies.three = threePin;
}

/**
 * Model `package.json` is merged **onto** the Sajtmaskin baseline so scripts, devDependencies,
 * and core tooling survive thin LLM output. Zip export, preview runtime, persist
 * (`buildCompleteProject`) and the verifier (`applyBaselinePackageJsonMerge`)
 * share this merge so a thin model draft cannot be judged as the shipped manifest.
 *
 * `overrides` are merged with the baseline winning on conflicts. The postcss
 * override (`^8.5.10`) closes the GHSA-qx2v-qp2m-jg93 audit warning that
 * Next 16.x's transitive postcss otherwise triggers on user `npm audit`.
 */
export function mergePackageJsonWithBaseline(
  model: Record<string, unknown>,
  detected: { dependencies: Record<string, string> },
): Record<string, unknown> {
  const b = BASELINE_PACKAGE_JSON;
  const bScripts = (b.scripts as Record<string, string> | undefined) ?? {};
  const bDep = (b.dependencies as Record<string, string> | undefined) ?? {};
  const bDevDep = (b.devDependencies as Record<string, string> | undefined) ?? {};
  const bOverrides = (b.overrides as Record<string, string> | undefined) ?? {};
  const mScripts = (model.scripts as Record<string, string> | undefined) ?? {};
  const mDep = (model.dependencies as Record<string, string> | undefined) ?? {};
  const mDevDep = (model.devDependencies as Record<string, string> | undefined) ?? {};
  const mOverrides = (model.overrides as Record<string, string> | undefined) ?? {};

  const dependencies: Record<string, string> = { ...bDep, ...mDep };
  const devDependencies: Record<string, string> = { ...bDevDep, ...mDevDep };
  // Keep actual manifest declarations and the baseline's exact pins. A
  // detected import only adds packages the manifest does not already declare:
  // replacing a baseline pin (`sonner: 2.0.7`) with the allowlist range
  // (`^2`) changed package.json bytes for nearly every project, so the
  // dependency fingerprint never matched the guest image's warm layer.
  for (const [name, version] of Object.entries(detected.dependencies)) {
    if (!Object.hasOwn(dependencies, name) && !Object.hasOwn(devDependencies, name)) {
      dependencies[name] = version;
    }
  }
  for (const key of BASELINE_PINNED_DEPS) {
    if (bDep[key] !== undefined) {
      dependencies[key] = bDep[key];
      delete devDependencies[key];
    }
  }

  applyThreeStackPolicy(dependencies, detected.dependencies);

  // Home-section pins: an older leftover in the other section would still
  // install and defeat the lock. Each pin lives in its baseline section,
  // never both. React's types must move with the runtime: react-dom types
  // from a newer minor can require that same minor of @types/react.
  for (const key of BASELINE_PINNED_DEV_DEPS) {
    if (bDevDep[key] !== undefined) {
      devDependencies[key] = bDevDep[key];
      delete dependencies[key];
    }
  }
  return {
    ...b,
    ...model,
    scripts: { ...bScripts, ...mScripts },
    dependencies,
    devDependencies,
    overrides: { ...mOverrides, ...bOverrides },
  };
}

/**
 * Exact `package.json` bytes the preview host receives for an own-engine
 * project that adds no dependencies beyond the baseline (imports of baseline
 * packages included). `preview-host/guest/warm/package.json` is generated from
 * this string (`npm run preview-warm:write`), so the guest image's warm
 * `node_modules` matches the project's dependency fingerprint byte for byte.
 */
export function baselinePackageJsonContent(): string {
  return applyBaselinePackageJsonMerge([], { dependencies: {} })[0]!.content;
}

function parseModelPackageJson(content: string): Record<string, unknown> {
  try {
    const model = JSON.parse(content) as unknown;
    if (model !== null && typeof model === "object" && !Array.isArray(model)) {
      return model as Record<string, unknown>;
    }
  } catch {
    // Thin or invalid model output — fall back to baseline.
  }
  return {};
}

/**
 * Apply {@link mergePackageJsonWithBaseline} to a project file list. This is
 * the package.json the verifier must judge: the same merge persist uses via
 * {@link buildCompleteProject}. A missing `package.json` is filled from the
 * baseline. Does not mutate `mergePackageJsonWithBaseline` itself.
 */
export function applyBaselinePackageJsonMerge(
  files: readonly CodeFile[],
  detected?: { dependencies: Record<string, string> },
): CodeFile[] {
  const resolvedDetected =
    detected ?? runDepCompleter(files.map((file) => file.content).join("\n"));
  let found = false;
  const next = files.map((file) => {
    if (file.path !== "package.json") return file;
    found = true;
    return {
      ...file,
      content: JSON.stringify(
        mergePackageJsonWithBaseline(parseModelPackageJson(file.content), resolvedDetected),
        null,
        2,
      ),
      language: file.language || "json",
    };
  });
  if (found) return next;
  return [
    ...next,
    {
      path: "package.json",
      content: JSON.stringify(mergePackageJsonWithBaseline({}, resolvedDetected), null, 2),
      language: "json",
    },
  ];
}

const UNSAFE_TSCONFIG_COMPILER_KEYS = new Set([
  "noLib",
  "noResolve",
  "types",
  "typeRoots",
  "rootDir",
  "rootDirs",
  "outDir",
  "outFile",
  "declaration",
  "declarationDir",
  "composite",
]);

function stripUnsafeCompilerOptions(
  opts: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(opts).filter(([k]) => !UNSAFE_TSCONFIG_COMPILER_KEYS.has(k)),
  );
}

/** Semantic JSON equality (key order ignored). Used to keep tsconfig bytes stable. */
function jsonValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null) return left === right;
  if (typeof left !== typeof right) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => jsonValuesEqual(item, right[index]));
  }
  if (typeof left === "object") {
    const leftRecord = left as Record<string, unknown>;
    const rightRecord = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftRecord);
    const rightKeys = Object.keys(rightRecord);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightRecord, key) &&
        jsonValuesEqual(leftRecord[key], rightRecord[key]),
    );
  }
  return false;
}

export function mergeTsconfigWithBaseline(
  model: Record<string, unknown>,
): Record<string, unknown> {
  const baseline = BASELINE_TSCONFIG;
  const baselineCompilerOptions =
    (baseline.compilerOptions as Record<string, unknown> | undefined) ?? {};
  const modelCompilerOptions = stripUnsafeCompilerOptions(
    (model.compilerOptions as Record<string, unknown> | undefined) ?? {},
  );

  const mergedLib = Array.from(
    new Set([
      ...(((baselineCompilerOptions.lib as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      )),
      ...(((modelCompilerOptions.lib as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      )),
    ]),
  );

  const mergedInclude = Array.from(
    new Set([
      ...((((baseline.include as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      ))),
      ...((((model.include as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      ))),
    ]),
  );

  const mergedExclude = Array.from(
    new Set([
      ...((((baseline.exclude as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      ))),
      ...((((model.exclude as unknown[]) ?? []).filter(
        (value): value is string => typeof value === "string" && value.trim().length > 0,
      ))),
    ]),
  );

  const mergedPlugins = Array.from(
    new Map(
      [
        ...((((baselineCompilerOptions.plugins as unknown[]) ?? []).filter(
          (value): value is Record<string, unknown> =>
            Boolean(value) && typeof value === "object" && !Array.isArray(value),
        ))),
        ...((((modelCompilerOptions.plugins as unknown[]) ?? []).filter(
          (value): value is Record<string, unknown> =>
            Boolean(value) && typeof value === "object" && !Array.isArray(value),
        ))),
      ].map((plugin) => [JSON.stringify(plugin), plugin]),
    ).values(),
  );

  return {
    ...baseline,
    ...model,
    compilerOptions: {
      ...baselineCompilerOptions,
      ...modelCompilerOptions,
      paths: {
        ...(((baselineCompilerOptions.paths as Record<string, unknown> | undefined) ?? {})),
        ...(((modelCompilerOptions.paths as Record<string, unknown> | undefined) ?? {})),
      },
      lib: mergedLib,
      plugins: mergedPlugins,
    },
    include: mergedInclude,
    exclude: mergedExclude,
  };
}

export interface ProjectEnvLocalOptions {
  /**
   * When finalizing a version, limit pipeline-authored placeholders to the
   * env keys declared by the selected dossiers. Undefined preserves the
   * legacy full-catalog fallback for independent export/verify callers.
   */
  selectedDossierEnvKeys?: readonly string[];
  /** F3 must not carry F2-only tier-3 stub values into the file artifact. */
  lifecycleStage?: PreviewLifecycleStage;
}

/**
 * Exported for `buildExportableProject`'s verbatim branch (Codex P2 on #594):
 * an imported repo without its own `.env.local` must verify with the same
 * placeholder envelope the non-verbatim assembly gets, so quality-gate /
 * server-verify build in the same environment as the live preview VM.
 */
export function buildPlaceholderEnvLocalBody(options?: ProjectEnvLocalOptions): string | null {
  try {
    const selectedKeys = options?.selectedDossierEnvKeys;
    const lifecycleStage = options?.lifecycleStage;
    const record: Record<string, string> = {};
    if (selectedKeys === undefined) {
      Object.assign(record, loadAllPlaceholderRecordForF2());
    } else {
      const placeholders =
        lifecycleStage === "integrations"
          ? loadHarmlessPlaceholderRecord()
          : loadAllPlaceholderRecordForF2();
      for (const rawKey of selectedKeys) {
        const key = typeof rawKey === "string" ? rawKey.trim() : "";
        if (!key || Object.hasOwn(record, key)) continue;
        const placeholder = placeholders[key];
        if (placeholder !== undefined) {
          record[key] = placeholder;
        } else if (lifecycleStage !== "integrations") {
          // Selected keys outside the catalog still need an F2-only mock value
          // for the shared verification lane. F3 intentionally omits them.
          record[key] = dossierMockPreviewEnvValue(key);
        }
      }
    }
    if (Object.keys(record).length === 0) return null;
    return `${GENERATED_ENV_LOCAL_HEADER}\n${formatDotenvBody(record)}\n`;
  } catch {
    return null;
  }
}

/**
 * Sibling source extensions that resolve to the same module under bundler
 * resolution. When a baseline-shipped helper exists at one extension, any
 * generated file with the same module stem at a different extension creates
 * an extension-collision that the bundler resolves non-deterministically.
 *
 * Real-world repro: scaffold ships `hooks/use-reduced-motion.ts`. An older
 * autofix path (or an LLM "fix" round) emits `hooks/use-reduced-motion.tsx`
 * with a markdown fence remnant on line 1. Webpack picks the `.tsx` and the
 * preview crashes with `ReferenceError: ts is not defined`. Drop the
 * generated sibling so the baseline always wins.
 */
const COLLIDING_SOURCE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js"] as const;

function moduleStemForCollision(path: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  for (const ext of COLLIDING_SOURCE_EXTENSIONS) {
    if (normalized.endsWith(ext)) {
      return normalized.slice(0, -ext.length);
    }
  }
  return null;
}

/**
 * Build the set of module stems that the baseline scaffold owns (i.e. paths
 * in `SCAFFOLD_FILES` that have a source extension). Used to drop any
 * generated sibling at a different extension (`.ts` vs `.tsx`) so the
 * baseline file is the single canonical source after merge.
 */
function buildBaselineOwnedStems(baselineFiles: ReadonlyArray<readonly [string, string]>): Map<string, string> {
  const stems = new Map<string, string>();
  for (const [baselinePath] of baselineFiles) {
    const stem = moduleStemForCollision(baselinePath);
    if (stem) stems.set(stem, baselinePath);
  }
  return stems;
}

/**
 * Baseline helpers where generated/repair content must NEVER win — even when
 * the path matches exactly. These are runtime-provided import targets; a
 * hand-rolled stub (or import-validator repair file) would otherwise replace
 * the lint-safe baseline and re-break quality-gate `tsc`.
 *
 * Deliberately excludes mergeable baseline files like `package.json` /
 * `tsconfig.json` / `app/layout.tsx`.
 */
const BASELINE_FORCE_OWNED_STEMS = new Set<string>([
  "lib/utils",
  "lib/hooks/use-mobile",
  "hooks/use-mobile",
  "hooks/use-reduced-motion",
]);

/**
 * Canonical shadcn component stems (kebab-case import subpaths such as
 * `carousel`, `alert-dialog`, `sonner`). Derived from the registry *values*
 * because keys are the PascalCase exported names while the file stem under
 * `components/ui/` is the import subpath. Lower-cased so matching is
 * case-insensitive against generated paths.
 */
const CANONICAL_SHADCN_UI_STEMS = new Set<string>(
  Object.values(SHADCN_COMPONENTS).map((subpath) => subpath.toLowerCase()),
);

/** `components/ui/<stem>.tsx` or `src/components/ui/<stem>.tsx` (no nested dirs). */
const CANONICAL_UI_PATH_RE = /^(?:src\/)?components\/ui\/([^/]+)\.tsx$/i;

/**
 * Return the canonical shadcn stem for a generated path if it is a host-owned
 * shadcn UI file (`@/components/ui/<stem>`), otherwise `null`. Custom files
 * under `components/ui/` whose stem is not in the registry return `null` and
 * are therefore preserved untouched.
 */
function canonicalShadcnUiStem(path: string): string | null {
  const match = CANONICAL_UI_PATH_RE.exec(path.replace(/\\/g, "/"));
  if (!match) return null;
  const stem = match[1].toLowerCase();
  return CANONICAL_SHADCN_UI_STEMS.has(stem) ? stem : null;
}

/** `<stem>` for a `uiComponents` entry filename (`carousel.tsx` → `carousel`). */
function uiComponentStem(filename: string): string {
  return filename
    .replace(/\\/g, "/")
    .replace(/\.tsx$/i, "")
    .toLowerCase();
}

function providesDocumentMarkup(content: string): boolean {
  const source = content.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, "");
  const jsxDocument = /<html[\s>]/i.test(source) && /<\/html>/i.test(source) &&
    /<body[\s>]/i.test(source) && /<\/body>/i.test(source);
  const reactDocument = /\b(?:createElement|h)\(\s*["']html["']/.test(source) &&
    /\b(?:createElement|h)\(\s*["']body["']/.test(source);
  return jsxDocument || reactDocument;
}

export function buildCompleteProject(
  generatedFiles: CodeFile[],
  uiComponents?: Array<{ filename: string; content: string }>,
  envLocalOptions?: ProjectEnvLocalOptions,
  selectedDossierDependencies?: Record<string, string>,
): CodeFile[] {
  const result: CodeFile[] = [];

  const appRoot = resolveAppRouterRoot(generatedFiles);
  const baselineFiles = Object.entries(SCAFFOLD_FILES).map(([path, content]) => [
    path.replace(/^app\//, `${appRoot}/`), content,
  ] as const);
  const baselineOwnedStems = buildBaselineOwnedStems(baselineFiles);
  // The baseline can fill a missing layout. Any existing supported extension
  // already owns that route entry.
  const rootLayout = `${appRoot}/layout.tsx`;
  const hasRootLayout = findAppRouterRootFiles(generatedFiles, "layout").some(({ path, content }) =>
    path.replace(/\\/g, "/").startsWith(`${appRoot}/layout.`) || providesDocumentMarkup(content),
  );
  if (hasRootLayout) baselineOwnedStems.delete(`${appRoot}/layout`);

  // Stems for which a canonical replacement is actually available to inject.
  // We only drop an LLM-emitted canonical shadcn file when its host-provided
  // replacement exists here, so we never delete a UI file without re-injecting
  // a working one (avoids breaking `@/components/ui/*` imports).
  const availableCanonicalUiStems = new Set<string>(
    (uiComponents ?? []).map((comp) => uiComponentStem(comp.filename)),
  );

  const filteredGeneratedFiles: CodeFile[] = [];
  for (const file of generatedFiles) {
    const stem = moduleStemForCollision(file.path);
    if (stem !== null && BASELINE_FORCE_OWNED_STEMS.has(stem)) {
      // Drop ANY generated sibling (same path or extension collision) so the
      // canonical baseline file is the single source after merge.
      continue;
    }
    if (stem !== null && baselineOwnedStems.has(stem)) {
      const canonicalPath = baselineOwnedStems.get(stem);
      if (canonicalPath !== file.path.replace(/\\/g, "/")) {
        // Extension collision against a baseline-owned helper — drop the
        // generated sibling so the baseline file is the single source.
        continue;
      }
    }

    // The LLM (or a repair round) sometimes emits its own copy of a canonical
    // shadcn component under `components/ui/`. That file would otherwise win
    // over the host-provided canonical one and ship — a real incident was a
    // generated `components/ui/carousel.tsx` with a self-import
    // (`import { Carousel } from "@/components/ui/carousel"`) next to
    // `function Carousel(){}` → TS2440 → broken build. Drop it so the
    // canonical version (injected below from `uiComponents`) wins. Only drop
    // when that replacement is available; otherwise keep the generated file.
    const canonicalUiStem = canonicalShadcnUiStem(file.path);
    if (canonicalUiStem !== null && availableCanonicalUiStems.has(canonicalUiStem)) {
      continue;
    }

    filteredGeneratedFiles.push(file);
  }

  const generatedPaths = new Set(filteredGeneratedFiles.map((f) => f.path));

  const allCode = [
    ...filteredGeneratedFiles.map((f) => f.content),
    ...(uiComponents ?? []).map((component) => component.content),
  ].join("\n");
  const { dependencies: importedDependencies } = runDepCompleter(allCode);
  // Selected dossiers can declare peers and types that never appear in imports.
  // Add them at assembly too, even if autofix had no valid manifest to update.
  const dependencies = selectedDossierDependencies
    ? {
        ...withoutUnusedThreeStack(selectedDossierDependencies, importedDependencies),
        ...importedDependencies,
      }
    : importedDependencies;

  const mergeModelPackageJson = (file: CodeFile): CodeFile => {
    if (file.path !== "package.json") return file;
    return applyBaselinePackageJsonMerge([file], { dependencies })[0]!;
  };

  const mergeModelTsconfig = (file: CodeFile): CodeFile => {
    if (file.path !== "tsconfig.json") return file;
    try {
      const model = JSON.parse(file.content) as Record<string, unknown>;
      const merged = mergeTsconfigWithBaseline(model);
      // Follow-up re-runs this merge on the already-persisted scaffold
      // tsconfig. If the result is semantically identical, keep the original
      // bytes so JSON.stringify(…, null, 2) cannot flip files_revision and
      // trip planPreviewPatch → structural_change (prod 2026-09-08).
      if (jsonValuesEqual(merged, model)) return file;
      return { ...file, content: JSON.stringify(merged, null, 2) };
    } catch {
      const merged = mergeTsconfigWithBaseline({});
      return { ...file, content: JSON.stringify(merged, null, 2) };
    }
  };

  for (const [filePath, content] of baselineFiles) {
    if (filePath === rootLayout && hasRootLayout) continue;
    if (filePath === "package.json" && !generatedPaths.has(filePath)) {
      result.push(applyBaselinePackageJsonMerge([], { dependencies })[0]!);
      continue;
    }
    if (!generatedPaths.has(filePath)) {
      result.push({ path: filePath, content, language: inferFileLanguage(filePath) });
    }
  }

  for (const comp of uiComponents ?? []) {
    const destPath = `components/ui/${comp.filename}`;
    if (!generatedPaths.has(destPath)) {
      result.push({ path: destPath, content: comp.content, language: "tsx" });
    }
  }

  result.push(
    ...filteredGeneratedFiles.map((file) => mergeModelTsconfig(mergeModelPackageJson(file))),
  );

  const envIndex = result.findIndex((file) => file.path === ".env.local");
  const existingEnv = envIndex >= 0 ? result[envIndex] : null;
  const shouldOwnEnvArtifact =
    envLocalOptions !== undefined &&
    (!existingEnv || isPipelineAuthoredEnvLocal(existingEnv.content));
  if (envIndex < 0 || shouldOwnEnvArtifact) {
    const envBody = buildPlaceholderEnvLocalBody(envLocalOptions);
    if (envBody) {
      const envFile = { path: ".env.local", content: envBody, language: "text" };
      if (envIndex >= 0) {
        result[envIndex] = envFile;
      } else {
        result.push(envFile);
      }
    }
    // Empty scoped body on a fresh project still writes nothing (envIndex < 0).
    // Do not splice an existing pipeline-authored `.env.local`: follow-up
    // rounds with a momentarily empty dossier pick must keep the artifact
    // init persisted. The preview host always rebuilds runtime `.env.local`
    // via buildPreviewEnvLocalContents and never treats this file as
    // generated/user values (see isPipelineAuthoredEnvLocal).
  }

  return result.sort((a, b) => a.path.localeCompare(b.path));
}

