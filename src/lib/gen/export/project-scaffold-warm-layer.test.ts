// @vitest-environment node
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

function hostPackageJson(generated: Parameters<typeof buildCompleteProject>[0]): string {
  return buildCompleteProject(generated).find((file) => file.path === "package.json")!.content;
}

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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
