import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isBuiltinPackage, parseManifestDependencySpec } from "@/lib/gen/autofix/dep-completer";
import { getAllDossiers } from "@/lib/gen/dossiers/registry";
import {
  isGeneratedProjectPackage,
  partitionUndecidableModuleDiagnostics,
} from "./generated-only-modules";

function unresolved(specifier: string) {
  return {
    code: "TS2307",
    message: `Cannot find module '${specifier}' or its corresponding type declarations.`,
  };
}

describe("isGeneratedProjectPackage", () => {
  it("covers dossier SDKs and allowlisted packages the platform does not install", () => {
    for (const pkg of [
      "@supabase/ssr",
      "@clerk/nextjs",
      "@vercel/blob",
      "maplibre-gl",
      "server-only",
      // Allowlist-only (no dossier): the prompt advertises react-query.
      "@tanstack/react-query",
      "gsap",
      "@radix-ui/react-dropdown-menu",
      // Every live dossier dependency stays covered.
      ...getAllDossiers().flatMap((dossier) =>
        (dossier.dependencies ?? [])
          .map((dep) => parseManifestDependencySpec(dep).pkg)
          .filter((pkg) => pkg && !isBuiltinPackage(pkg)),
      ),
    ]) {
      expect(isGeneratedProjectPackage(pkg), pkg).toBe(true);
    }
  });

  it("excludes packages the preview runtime already ships and unknown names", () => {
    for (const pkg of ["clsx", "tailwind-merge", "react", "totally-made-up-package"]) {
      expect(isGeneratedProjectPackage(pkg), pkg).toBe(false);
    }
  });
});

describe("partitionUndecidableModuleDiagnostics", () => {
  let cacheDir: string;

  beforeAll(() => {
    // Minimal stand-in for a warm cache: `stripe` is installed (it is both a
    // dossier dependency AND a platform dependency), the other SDKs are not.
    cacheDir = mkdtempSync(join(tmpdir(), "generated-only-modules-"));
    mkdirSync(join(cacheDir, "node_modules", "stripe"), { recursive: true });
  });

  afterAll(() => {
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("drops unresolved-module errors for dossier SDKs the cache cannot install", () => {
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      [unresolved("@vercel/blob"), unresolved("@supabase/ssr")],
      cacheDir,
    );
    expect(kept).toEqual([]);
    expect(suppressedModules).toEqual(["@supabase/ssr", "@vercel/blob"]);
  });

  it("drops allowlisted packages outside any dossier (export pins them)", () => {
    // mongodb / @neondatabase / next-sanity lost their dossiers but keep a
    // KNOWN_PACKAGES pin, so the VM installs them when code imports them.
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      [
        unresolved("mongodb"),
        unresolved("@neondatabase/serverless"),
        unresolved("next-sanity"),
        unresolved("@tanstack/react-query"),
      ],
      cacheDir,
    );
    expect(kept).toEqual([]);
    expect(suppressedModules).toEqual([
      "@neondatabase/serverless",
      "@tanstack/react-query",
      "mongodb",
      "next-sanity",
    ]);
  });

  it("normalizes subpath imports to the package name", () => {
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      [unresolved("@supabase/ssr/dist/module"), unresolved("maplibre-gl/dist/maplibre-gl.css")],
      cacheDir,
    );
    expect(kept).toEqual([]);
    expect(suppressedModules).toEqual(["@supabase/ssr", "maplibre-gl"]);
  });

  it("keeps a misspelled or invented package as an explained error", () => {
    const diagnostics = [unresolved("framer-motoin"), unresolved("@acme/invented")];
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      diagnostics,
      cacheDir,
    );
    expect(suppressedModules).toEqual([]);
    expect(kept).toHaveLength(2);
    expect(kept[0]!.code).toBe("TS2307");
    expect(kept[0]!.message).toContain(diagnostics[0]!.message);
    expect(kept[0]!.message).toContain('Package "framer-motoin" is not installed');
    expect(kept[1]!.message).toContain('Package "@acme/invented"');
  });

  it("leaves relative and alias imports untouched", () => {
    const diagnostics = [unresolved("./missing"), unresolved("@/components/ui/nope")];
    const { kept } = partitionUndecidableModuleDiagnostics(diagnostics, cacheDir);
    expect(kept).toEqual(diagnostics);
  });

  it("keeps a bad subpath of an INSTALLED dossier package (a real error)", () => {
    const diagnostics = [unresolved("stripe/does-not-exist")];
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      diagnostics,
      cacheDir,
    );
    expect(kept).toEqual(diagnostics);
    expect(suppressedModules).toEqual([]);
  });

  it("keeps every non-TS2307 diagnostic, including stub-shaped TS2305", () => {
    const diagnostics = [
      { code: "TS2322", message: "Type 'string' is not assignable to type 'number'." },
      { code: "TS2305", message: `Module '"@clerk/nextjs"' has no exported member 'useUser'.` },
      { code: "TS2304", message: "Cannot find name 'Badge'." },
    ];
    const { kept, suppressedModules } = partitionUndecidableModuleDiagnostics(
      diagnostics,
      cacheDir,
    );
    expect(kept).toEqual(diagnostics);
    expect(suppressedModules).toEqual([]);
  });
});
