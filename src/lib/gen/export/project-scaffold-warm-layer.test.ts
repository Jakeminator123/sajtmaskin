// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KNOWN_PACKAGES } from "../autofix/dep-completer";
import { runAutoFix } from "../autofix/pipeline";
import { parseCodeProject, serializeCodeProject, type CodeFile } from "../parser";
import { buildPreviewWarmCachePackages, previewWarmCacheFileContent } from "./preview-warm-cache";
import {
  baselinePackageJsonContent,
  buildCompleteProject,
  withoutUnusedThreeStack,
} from "./project-scaffold";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(__dirname, "../../../..");
const warmPackageJsonPath = path.join(repoRoot, "preview-host/guest/warm/package.json");

type FilesJson = Record<string, string>;
const { dependencyFingerprint } = require(
  path.join(repoRoot, "preview-host/src/runtime/package-install.js"),
) as { dependencyFingerprint: (files: FilesJson) => string };
const { writeWarmState } = require(
  path.join(repoRoot, "preview-host/guest/scripts/write-warm-state.cjs"),
) as { writeWarmState: (warmDir: string) => { fingerprint: string } };
const { resolveWarmBaseDelta } = require(
  path.join(repoRoot, "preview-host/guest/lib/warm-base.js"),
) as { resolveWarmBaseDelta: (input: { warmPackageJson: string; projectPackageJson: string }) => unknown };

function hostPackageJson(generated: Parameters<typeof buildCompleteProject>[0]): string {
  return buildCompleteProject(generated).find((file) => file.path === "package.json")!.content;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe("guest warm layer = scaffold baseline", () => {
  const warm = readFileSync(warmPackageJsonPath, "utf8");

  it("warm/package.json is the generated baseline byte string (npm run preview-warm:write)", () => {
    expect(warm).toBe(baselinePackageJsonContent());
  });

  it("a project that only imports baseline packages sends the same bytes to the host", () => {
    const content = hostPackageJson([
      {
        path: "app/page.tsx",
        content: [
          'import { toast } from "sonner";',
          'import { motion } from "framer-motion";',
          'import { Dialog } from "radix-ui";',
          'import { Check } from "lucide-react";',
          "export default function Page() { return null; }",
        ].join("\n"),
        language: "tsx",
      },
      {
        path: "app/globals.css",
        content: '@import "tailwindcss";\n@import "tw-animate-css";\n',
        language: "css",
      },
    ]);
    expect(content).toBe(warm);
    expect(hostPackageJson([])).toBe(warm);
  });

  it("host fingerprint equals the guest image's stamped warm fingerprint", () => {
    const warmDir = mkdtempSync(path.join(tmpdir(), "sajtmaskin-warm-"));
    tempDirs.push(warmDir);
    mkdirSync(path.join(warmDir, "project"));
    writeFileSync(path.join(warmDir, "project", "package.json"), warm, "utf8");
    const stamped = writeWarmState(warmDir);

    const projectFingerprint = dependencyFingerprint({ "package.json": hostPackageJson([]) });
    expect(stamped.fingerprint).toBe(projectFingerprint);
  });

  it.each(["absent", "thin"])("keeps the warm layer through autofix when the model manifest is %s", async (manifest) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline regression")));
    const files: CodeFile[] = [{
      path: "app/page.tsx", language: "tsx",
      content: '"use client";\nimport { toast } from "sonner";\nimport { BarChart } from "recharts";\nexport default function Page() { return <button onClick={() => toast("Hej")}><BarChart /></button>; }',
    }];
    if (manifest === "thin") {
      files.push({ path: "package.json", language: "json", content: '{"name":"sajtmaskin-project"}' });
    }
    const fixed = await runAutoFix(serializeCodeProject(files));
    const content = hostPackageJson(parseCodeProject(fixed.fixedContent).files);

    expect(content).toBe(warm);
    expect(dependencyFingerprint({ "package.json": content })).toBe(dependencyFingerprint({ "package.json": warm }));
    expect(resolveWarmBaseDelta({ warmPackageJson: warm, projectPackageJson: content }))
      .toEqual({ ok: true, deltaPackages: [] });
  });

  it.each([
    { verbatimRepo: false, dependencies: { sonner: "^2.0.0" }, expected: "^2.0.0" },
    { verbatimRepo: true, dependencies: {}, expected: KNOWN_PACKAGES.sonner },
  ])("preserves explicit specs and the imported-repo fallback ($verbatimRepo)", async ({ verbatimRepo, dependencies, expected }) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline regression")));
    const fixed = await runAutoFix(serializeCodeProject([
      { path: "app/page.tsx", language: "tsx", content: 'import { toast } from "sonner";\nexport default function Page() { return <button onClick={() => toast("Hej")}>Visa</button>; }' },
      { path: "package.json", language: "json", content: JSON.stringify({ name: "custom", dependencies }) },
    ]), { verbatimRepo });
    const content = parseCodeProject(fixed.fixedContent).files.find((file) => file.path === "package.json")!.content;

    expect(JSON.parse(content).dependencies.sonner).toBe(expected);
  });

  it("an extra dependency changes the fingerprint (no false warm hit)", () => {
    const content = hostPackageJson([
      { path: "app/page.tsx", content: 'import gsap from "gsap";\nexport default 1;', language: "tsx" },
    ]);
    expect(content).not.toBe(warm);
    expect(dependencyFingerprint({ "package.json": content })).not.toBe(
      dependencyFingerprint({ "package.json": warm }),
    );
  });
});

describe("three-stack injection is filtered at the source", () => {
  const injected = {
    three: "0.185.1",
    "@react-three/fiber": "9.8.2",
    "@react-three/drei": "10.7.9",
    stripe: "^20",
  };

  it("drops the stack when no code imports it", () => {
    expect(withoutUnusedThreeStack(injected, { stripe: "^20" })).toEqual({ stripe: "^20" });
  });

  it("keeps the stack when the code imports a member", () => {
    expect(withoutUnusedThreeStack(injected, { "@react-three/fiber": "9.8.2" })).toEqual(injected);
  });
});

describe("guest npm cache list = dossier packages outside the baseline", () => {
  const cacheListPath = path.join(repoRoot, "preview-host/guest/warm/cache-packages.json");
  const { buildCacheProjectPackageJson, fillWarmCache, readCachePackages } = require(
    path.join(repoRoot, "preview-host/guest/scripts/fill-warm-cache.cjs"),
  ) as {
    buildCacheProjectPackageJson: (baseline: string, packages: Record<string, string>) => string;
    readCachePackages: (listPath: string) => Record<string, string>;
    fillWarmCache: (options: {
      warmDir: string;
      listPath: string;
      runNpm: (args: string[], cwd: string) => boolean;
      log: (line: string) => void;
    }) => { mode: string; packages: number; failed: string[] };
  };

  it("cache-packages.json is the generated list (npm run preview-warm:write)", () => {
    expect(readFileSync(cacheListPath, "utf8")).toBe(previewWarmCacheFileContent());
  });

  it("lists the heavy dossier packages with the range the export pins, and nothing from the baseline", () => {
    const packages = buildPreviewWarmCachePackages();
    expect(packages).toMatchObject({
      three: "0.185.1",
      "@react-three/fiber": "9.8.2",
      "@react-three/drei": "10.7.9",
      "@lottiefiles/dotlottie-react": "^0.13.0",
      "@rive-app/react-canvas": "^4.18.0",
    });
    expect(Object.keys(packages)).toContain("maplibre-gl");
    const baseline = JSON.parse(baselinePackageJsonContent()) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const baselineNames = [...Object.keys(baseline.dependencies), ...Object.keys(baseline.devDependencies)];
    expect(Object.keys(packages).filter((name) => baselineNames.includes(name))).toEqual([]);
    expect(Object.keys(packages)).toEqual([...Object.keys(packages)].sort((a, b) => a.localeCompare(b, "en")));
  });

  it("the image's cache project is the baseline plus the list, with baseline pins untouched", () => {
    const baseline = baselinePackageJsonContent();
    const project = JSON.parse(
      buildCacheProjectPackageJson(baseline, { ...readCachePackages(cacheListPath), next: "0.0.1" }),
    ) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const base = JSON.parse(baseline) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(project.dependencies.three).toBe("0.185.1");
    expect(project.dependencies.next).toBe(base.dependencies.next);
    expect(project.devDependencies).toEqual(base.devDependencies);
  });

  function warmDirWithBaseline(): string {
    const warmDir = mkdtempSync(path.join(tmpdir(), "sajtmaskin-warm-cache-"));
    tempDirs.push(warmDir);
    mkdirSync(path.join(warmDir, "project"), { recursive: true });
    writeFileSync(path.join(warmDir, "project", "package.json"), baselinePackageJsonContent(), "utf8");
    return warmDir;
  }

  it("fills the cache with one combined install and removes the throwaway project", () => {
    const warmDir = warmDirWithBaseline();
    const calls: { args: string[]; hadPackageJson: boolean }[] = [];
    const state = fillWarmCache({
      warmDir,
      listPath: cacheListPath,
      log: () => {},
      runNpm: (args, cwd) => {
        const manifest = JSON.parse(readFileSync(path.join(cwd, "package.json"), "utf8")) as {
          dependencies: Record<string, string>;
        };
        calls.push({ args, hadPackageJson: manifest.dependencies.three === "0.185.1" });
        return true;
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[0]).toBe("install");
    expect(calls[0]!.hadPackageJson).toBe(true);
    expect(state).toMatchObject({ mode: "install", failed: [] });
    expect(state.packages).toBe(Object.keys(buildPreviewWarmCachePackages()).length);
    expect(() => readFileSync(path.join(warmDir, "cache-project", "package.json"))).toThrow();
    expect(JSON.parse(readFileSync(path.join(warmDir, ".sajtmaskin-warm-cache.json"), "utf8"))).toMatchObject({
      mode: "install",
      failed: [],
    });
  });

  it("falls back to one package at a time, records what failed and never throws", () => {
    const warmDir = warmDirWithBaseline();
    const added: string[] = [];
    const state = fillWarmCache({
      warmDir,
      listPath: cacheListPath,
      log: () => {},
      runNpm: (args) => {
        if (args[0] === "install") return false;
        added.push(args[2]!);
        return !args[2]!.startsWith("three@");
      },
    });

    expect(state.mode).toBe("cache-add");
    expect(state.failed).toEqual(["three"]);
    expect(added).toContain("three@0.185.1");
    expect(added).toContain("@rive-app/react-canvas@^4.18.0");
    expect(added).toHaveLength(state.packages);
  });
});
