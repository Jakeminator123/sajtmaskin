import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

const IS_CI = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
const IS_LOCAL_PR = !IS_CI && process.env.npm_lifecycle_event === "test:pr";
/**
 * Stabilitets-lane-filer (grandmaster S1): `*.stability.test.ts(x)` körs av
 * `vitest.stability.config.ts` via lokal `test:stability` och
 * `test:stability:blocking` (granskad mängd i quality-core). Discovery kräver
 * att faktisk lane-discovery motsvarar hela den blockerande mängden. De
 * exkluderas från standard-sviten här så att ett oklassificerat/flaky case
 * inte kan smyga in i `test:ci`.
 */
export const STABILITY_TEST_GLOBS = ["**/*.stability.test.{ts,tsx}"];

/**
 * Postgres-lane-filer: `*.postgres.test.ts` körs ENBART av
 * `npm run test:postgres` (egen config: `vitest.postgres.config.ts`), mot en
 * riktig databas.
 *
 * Varför de exkluderas här i stället för att bara skippa sig själva: de kräver
 * `POSTGRES_URL` i processen, och standard-sviten körs medvetet UTAN databas.
 * Flera tester verifierar att appen degraderar snyggt när DB saknas — sätter man
 * en URL för hela `test:ci` ändras förutsättningen för dem tyst. Egen lane
 * håller den skiljelinjen tydlig i stället för att låta en env-variabel avgöra
 * vad hundratals tester tror om världen.
 */
export const POSTGRES_TEST_GLOBS = ["**/*.postgres.test.ts"];

/** Delade exclude-globs (vendor-/build-träd) som båda lane-configarna använder. */
export const SHARED_TEST_EXCLUDE = [
  "node_modules/**",
  ".next/**",
  "old/**",
  "e2e/**",
  "_template_refs/**",
  "data/**",
];

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      // clerk-auth dossier components import the GENERATED site's dependency
      // `@clerk/nextjs` (not installed in this repo). Alias to an inert stub
      // so the demo-mode branch is unit-testable (dossier-config-fallback).
      // The subpath must come FIRST — Vite matches string aliases by prefix,
      // so the package-root entry would otherwise rewrite `/server` imports
      // (the dossier middleware) onto the root stub.
      "@clerk/nextjs/server": path.resolve(__dirname, "tests/stubs/clerk-nextjs-server.ts"),
      "@clerk/nextjs": path.resolve(__dirname, "tests/stubs/clerk-nextjs.tsx"),
      "@calcom/embed-react": path.resolve(__dirname, "tests/stubs/calcom-embed-react.tsx"),
      // matter-physics-2d dossier: the generated site installs matter-js; the
      // repo tests drive the stage through this inert, typed engine fake.
      "matter-js": path.resolve(__dirname, "tests/stubs/matter-js.ts"),
      // xyflow-spatial-canvas dossier: same idea for React Flow. The stylesheet
      // subpath must come first (prefix matching, see the clerk note above).
      "@xyflow/react/dist/style.css": path.resolve(__dirname, "tests/stubs/xyflow-react-style.css"),
      "@xyflow/react": path.resolve(__dirname, "tests/stubs/xyflow-react.tsx"),
      "maplibre-gl/dist/maplibre-gl.css": path.resolve(__dirname, "tests/stubs/maplibre-gl-style.css"),
      "maplibre-gl": path.resolve(__dirname, "tests/stubs/maplibre-gl.ts"),
      "react-compare-slider": path.resolve(__dirname, "tests/stubs/react-compare-slider.tsx"),
      "qrcode.react": path.resolve(__dirname, "tests/stubs/qrcode-react.tsx"),
      // animated-logo-lottie / animated-logo-rive: WASM players that only the
      // generated site installs.
      "@lottiefiles/dotlottie-react": path.resolve(__dirname, "tests/stubs/lottiefiles-dotlottie-react.tsx"),
      "@rive-app/react-canvas": path.resolve(__dirname, "tests/stubs/rive-app-react-canvas.tsx"),
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    // Must stay above the `asyncUtilTimeout` set in `vitest.setup.ts`, or a
    // slow `waitFor` dies on a bare "test timed out" instead of testing-
    // library's message naming what it never found. Only a hung or failing
    // test spends this budget.
    testTimeout: 15_000,
    // Den lokala PR-spegeln kör exakt samma filer som CI, men lämnar CPU/IO
    // till OS och andra worktrees. CI behåller full workerpool, alla gröna
    // loggar och bail=0 för komplett feldiagnostik i GitHub Actions.
    ...(IS_LOCAL_PR
      ? {
          maxWorkers: 4,
          silent: "passed-only" as const,
          bail: 1,
        }
      : {}),
    // Minimal jsdom polyfills for layout/observation APIs the @shadcn/react
    // MessageScroller primitive needs (ResizeObserver/IntersectionObserver/
    // element scroll methods). See vitest.setup.ts.
    setupFiles: ["./vitest.setup.ts"],
    // Only this repo's suites — never vendor trees under data/ (repo-cache tests).
    include: [
      "src/**/*.{test,spec}.{ts,tsx}",
      "tests/**/*.{test,spec}.{ts,tsx}",
      "scripts/**/*.{test,spec}.ts",
    ],
    exclude: [
      ...SHARED_TEST_EXCLUDE,
      ...STABILITY_TEST_GLOBS,
      ...POSTGRES_TEST_GLOBS,
    ],
  },
});
