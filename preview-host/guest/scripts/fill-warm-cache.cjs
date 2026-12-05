"use strict";

// Image build step: puts the dossier packages from `cache-packages.json` into
// the image's npm cache, with everything they depend on.
//
// A project that is the warm baseline plus a few of these packages is seeded
// with the baseline `node_modules` and then runs `npm install` for the rest.
// That install must find the tarballs AND their dependencies on disk, so this
// script resolves them the same way a project would: one throwaway project
// with the baseline plus every listed package, installed once. The project is
// deleted afterwards; only the cache stays in the image.
//
// The cache is an optimisation, so a failure here never fails the image build.
// If the combined install fails, each package is added on its own
// (`npm cache add`, tarball without dependencies), and what could not be
// fetched is recorded. The result is written next to the warm state and shown
// in the guest's `/health` (`warm.cache`).
//
//   node scripts/fill-warm-cache.cjs <warmDir> <cache-packages.json>

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const CACHE_STATE_NAME = ".sajtmaskin-warm-cache.json";
const INSTALL_ARGS = ["install", "--no-audit", "--no-fund", "--include=dev", "--ignore-scripts", "--force"];

function readCachePackages(listPath) {
  const parsed = JSON.parse(fs.readFileSync(listPath, "utf8"));
  const packages = parsed && typeof parsed === "object" ? parsed.packages : null;
  if (!packages || typeof packages !== "object" || Array.isArray(packages)) {
    throw new Error(`${listPath} has no "packages" object`);
  }
  for (const [name, range] of Object.entries(packages)) {
    if (typeof range !== "string" || !range.trim() || /\s/.test(name)) {
      throw new Error(`${listPath}: invalid entry ${JSON.stringify(name)}`);
    }
  }
  return packages;
}

/** The baseline package.json with the cache packages added as dependencies. */
function buildCacheProjectPackageJson(baselinePackageJson, cachePackages) {
  const baseline = JSON.parse(baselinePackageJson);
  const declared = new Set([
    ...Object.keys(baseline.dependencies ?? {}),
    ...Object.keys(baseline.devDependencies ?? {}),
  ]);
  const dependencies = { ...(baseline.dependencies ?? {}) };
  for (const [name, range] of Object.entries(cachePackages)) {
    // The baseline's own pin wins: its tarball is already in the cache.
    if (!declared.has(name)) dependencies[name] = range;
  }
  return JSON.stringify({ ...baseline, name: "sajtmaskin-warm-cache", private: true, dependencies }, null, 2);
}

function defaultRunNpm(args, cwd) {
  const result = spawnSync("npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  return result.status === 0;
}

function fillWarmCache({ warmDir, listPath, runNpm = defaultRunNpm, log = console.log }) {
  const cachePackages = readCachePackages(listPath);
  const names = Object.keys(cachePackages);
  const projectDir = path.join(warmDir, "cache-project");
  const state = { mode: "install", packages: names.length, failed: [], writtenAt: new Date().toISOString() };
  try {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, "package.json"),
      buildCacheProjectPackageJson(fs.readFileSync(path.join(warmDir, "project", "package.json"), "utf8"), cachePackages),
      "utf8",
    );
    if (!runNpm(INSTALL_ARGS, projectDir)) {
      log("[preview-guest] WARNING: combined cache install failed; adding packages one by one (no dependencies).");
      state.mode = "cache-add";
      for (const name of names) {
        if (!runNpm(["cache", "add", `${name}@${cachePackages[name]}`], projectDir)) state.failed.push(name);
      }
    }
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(warmDir, CACHE_STATE_NAME), JSON.stringify(state, null, 2), "utf8");
  if (state.failed.length > 0) {
    log(`[preview-guest] WARNING: not cached: ${state.failed.join(", ")}`);
  }
  log(`[preview-guest] warm npm cache: ${state.packages - state.failed.length}/${state.packages} package(s), mode ${state.mode}`);
  return state;
}

if (require.main === module) {
  const [warmDir, listPath] = process.argv.slice(2);
  if (!warmDir || !listPath) {
    console.error("usage: fill-warm-cache.cjs <warmDir> <cache-packages.json>");
    process.exit(2);
  }
  fillWarmCache({ warmDir: path.resolve(warmDir), listPath: path.resolve(listPath) });
}

module.exports = {
  CACHE_STATE_NAME,
  INSTALL_ARGS,
  buildCacheProjectPackageJson,
  fillWarmCache,
  readCachePackages,
};
