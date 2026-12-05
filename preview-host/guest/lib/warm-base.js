"use strict";

// Decides whether a project can start from the image's warm baseline
// `node_modules` and install only the packages on top ("base seed").
//
// The rule is deliberately narrow: every package the baseline declares must be
// declared by the project with the IDENTICAL version string, and the project
// may only ADD packages. Then the baseline tree is a valid subset of what npm
// would build, and a plain `npm install` on top resolves just the delta from
// the image's npm cache. Anything else (a changed baseline version, a removed
// baseline package, a lockfile, another package manager, overrides) falls back
// to the full install, exactly as before.

const fs = require("node:fs");
const path = require("node:path");

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"];
const TREE_SHAPING_FIELDS = ["overrides", "resolutions", "pnpm", "workspaces", "peerDependencies"];
const LOCKFILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-lock.yml", "yarn.lock"];

function parsePackageJson(raw) {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function declaredPackages(pkg) {
  const out = new Map();
  for (const field of DEPENDENCY_FIELDS) {
    const section = pkg[field];
    if (!section || typeof section !== "object" || Array.isArray(section)) continue;
    for (const [name, spec] of Object.entries(section)) {
      if (typeof spec === "string") out.set(name, { spec });
    }
  }
  return out;
}

function stable(value) {
  return JSON.stringify(value ?? null);
}

/**
 * @returns {{ ok: true, deltaPackages: string[] } | { ok: false, reason: string }}
 */
function resolveWarmBaseDelta({ warmPackageJson, projectPackageJson, lockfiles = [] }) {
  if (lockfiles.length > 0) return { ok: false, reason: `lockfile:${lockfiles[0]}` };
  const warm = parsePackageJson(warmPackageJson);
  const project = parsePackageJson(projectPackageJson);
  if (!warm) return { ok: false, reason: "warm_package_json_unreadable" };
  if (!project) return { ok: false, reason: "project_package_json_unreadable" };
  if (typeof project.packageManager === "string" && !/^npm@/i.test(project.packageManager.trim())) {
    return { ok: false, reason: "package_manager_not_npm" };
  }
  for (const field of TREE_SHAPING_FIELDS) {
    if (stable(warm[field]) !== stable(project[field])) return { ok: false, reason: `field_differs:${field}` };
  }
  const warmPackages = declaredPackages(warm);
  const projectPackages = declaredPackages(project);
  if (warmPackages.size === 0) return { ok: false, reason: "warm_baseline_empty" };
  // The section is not compared: installs run with `--include=dev`, so moving a
  // package between `dependencies` and `devDependencies` does not change the tree.
  for (const [name, { spec }] of warmPackages) {
    const declared = projectPackages.get(name);
    if (!declared) return { ok: false, reason: `baseline_package_missing:${name}` };
    if (declared.spec !== spec) return { ok: false, reason: `baseline_version_differs:${name}` };
  }
  const deltaPackages = [...projectPackages.keys()].filter((name) => !warmPackages.has(name)).sort();
  return { ok: true, deltaPackages };
}

/** Reads both package.json files from disk and applies {@link resolveWarmBaseDelta}. */
function resolveWarmBaseDeltaFromDisk({ warmProjectDir, workspaceDir }) {
  const read = (file) => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  return resolveWarmBaseDelta({
    warmPackageJson: read(path.join(warmProjectDir, "package.json")),
    projectPackageJson: read(path.join(workspaceDir, "package.json")),
    lockfiles: LOCKFILES.filter((name) => fs.existsSync(path.join(workspaceDir, name))),
  });
}

module.exports = {
  LOCKFILES,
  resolveWarmBaseDelta,
  resolveWarmBaseDeltaFromDisk,
};
