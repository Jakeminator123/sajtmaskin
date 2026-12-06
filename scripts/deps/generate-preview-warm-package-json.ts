/**
 * Generates the two files the preview guest image's warm layer is built from:
 *
 * - `preview-host/guest/warm/package.json`: the scaffold baseline. The guest
 *   takes its warm `node_modules` whole only when the dependency fingerprint
 *   (policy + exact `package.json` bytes + lockfiles) is equal, so the file
 *   must be the byte string the preview host receives for an own-engine
 *   project without extra dependencies, never a hand copy.
 * - `preview-host/guest/warm/cache-packages.json`: dossier packages outside the
 *   baseline. The image adds them to its npm cache so a baseline project with
 *   extra packages installs only the delta, from disk.
 *
 *   npm run preview-warm:write   # rewrite the files
 *   npm run preview-warm:check   # exit 1 when a file drifted
 *
 * A changed file only takes effect after a new guest image is built.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { previewWarmCacheFileContent } from "../../src/lib/gen/export/preview-warm-cache";
import { baselinePackageJsonContent } from "../../src/lib/gen/export/project-scaffold";

interface GeneratedFile {
  path: string;
  /** No trailing newline for the baseline: the bytes must equal what the preview host hashes. */
  expected: string;
  source: string;
}

function generatedFiles(): GeneratedFile[] {
  return [
    {
      path: "preview-host/guest/warm/package.json",
      expected: baselinePackageJsonContent(),
      source: "the scaffold baseline",
    },
    {
      path: "preview-host/guest/warm/cache-packages.json",
      expected: previewWarmCacheFileContent(),
      source: "the dossier manifests and KNOWN_PACKAGES",
    },
  ];
}

function readCurrent(absolutePath: string): string | null {
  try {
    return readFileSync(absolutePath, "utf8");
  } catch {
    return null;
  }
}

function main(): void {
  const check = process.argv.includes("--check");
  let drifted = false;
  for (const file of generatedFiles()) {
    const absolutePath = resolve(process.cwd(), file.path);
    const current = readCurrent(absolutePath);
    if (current === file.expected) {
      console.log(check ? `${file.path} matches ${file.source}.` : `${file.path} already up to date.`);
      continue;
    }
    if (check) {
      drifted = true;
      console.error(
        `${file.path} differs from ${file.source}. Run \`npm run preview-warm:write\` and build a new guest image.`,
      );
      continue;
    }
    writeFileSync(absolutePath, file.expected, "utf8");
    console.log(`Wrote ${file.path} — build a new guest image to use it.`);
  }
  if (drifted) process.exit(1);
}

main();
