/**
 * Generates `preview-host/guest/warm/package.json` from the scaffold baseline.
 *
 * The guest image copies its warm `node_modules` into a project only when the
 * dependency fingerprint (policy + exact `package.json` bytes + lockfiles) is
 * equal, so the warm file must be the byte string the preview host receives
 * for an own-engine project without extra dependencies — never a hand copy.
 *
 *   npm run preview-warm:write   # rewrite the file
 *   npm run preview-warm:check   # exit 1 when the file drifted
 *
 * A changed file only takes effect after a new guest image is built.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { baselinePackageJsonContent } from "../../src/lib/gen/export/project-scaffold";

const WARM_PACKAGE_JSON_PATH = resolve(process.cwd(), "preview-host/guest/warm/package.json");

function main(): void {
  const expected = baselinePackageJsonContent();
  const check = process.argv.includes("--check");
  let current: string | null = null;
  try {
    current = readFileSync(WARM_PACKAGE_JSON_PATH, "utf8");
  } catch {
    current = null;
  }
  if (check) {
    if (current !== expected) {
      console.error(
        "preview-host/guest/warm/package.json differs from the scaffold baseline. Run `npm run preview-warm:write` and build a new guest image.",
      );
      process.exit(1);
    }
    console.log("preview-host/guest/warm/package.json matches the scaffold baseline.");
    return;
  }
  if (current === expected) {
    console.log("preview-host/guest/warm/package.json already up to date.");
    return;
  }
  // No trailing newline: the bytes must equal what the preview host hashes.
  writeFileSync(WARM_PACKAGE_JSON_PATH, expected, "utf8");
  console.log("Wrote preview-host/guest/warm/package.json — build a new guest image to use it.");
}

main();
