"use strict";

// The image's warm baseline, used IN PLACE (H27).
//
// Measured on Fly 2026-12-07 (shared-cpu-2x, 4096 MB, arn): the guest's root
// filesystem is overlayfs, and the baseline `node_modules` (645 MB, 43 492
// files) lies in the read-only lower layer. Hard-linking a lower file makes
// overlayfs copy the whole file up first, so linking the tree file by file
// took 169 s. `cp -a` took 41 s, `tar` 47 s, `fs.cpSync` 25 s once the files
// had been read, and renaming the directory fails with EXDEV. A plain
// `npm install --prefer-offline` from the image's npm cache takes 46-48 s.
// `next dev` started directly in the baseline's own project directory served
// the first page after 17 s with no install at all.
//
// So the baseline is never linked or copied file by file. The `live`
// workspace (the customer's preview) takes over the baseline's project
// directory: the baseline's own top-level files (its package.json) are
// removed, the workspace's files are copied in, and the workspace path
// becomes a link to that directory. The path jail resolves the workspace
// through realpath, so the file API stays inside the project directory.
//
// A machine has one baseline and it is used once. The claim file is written
// BEFORE anything changes, and from then on every warm seed in this machine
// is refused; the caller installs from the npm cache instead. A takeover that
// fails halfway therefore never leaves a half baseline that a later seed could
// stamp as complete, and deleting the workspace removes only the link.

const fs = require("node:fs");
const path = require("node:path");

const IN_PLACE_WORKSPACE = "live";
const CLAIM_NAME = ".sajtmaskin-warm-claim.json";
// Never copied into the baseline: node_modules is the baseline's, .next is a cache.
const NOT_COPIED = new Set(["node_modules", ".next"]);

function warmProjectDir(warmDir) {
  return path.join(warmDir, "project");
}

function claimPath(warmDir) {
  return path.join(warmDir, CLAIM_NAME);
}

/** The claim, or null while the baseline is unused. An unreadable claim still counts as a claim. */
function readWarmClaim(warmDir) {
  if (!fs.existsSync(claimPath(warmDir))) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(claimPath(warmDir), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : { workspace: null };
  } catch {
    return { workspace: null };
  }
}

function isDirectoryLink(dir) {
  try {
    return fs.lstatSync(dir).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Why this workspace may not take the baseline now, or null when it may.
 * Every reason means "install from the npm cache instead".
 */
function warmInPlaceRefusal({ warmDir, workspaceName, workspaceDir, enabled = true }) {
  if (!enabled) return "warm_in_place_disabled";
  // A verify workspace is deleted when its job ends; letting it take the
  // baseline would leave the customer's preview on the slow path.
  if (workspaceName !== IN_PLACE_WORKSPACE) return "warm_reserved_for_live";
  if (readWarmClaim(warmDir) || isDirectoryLink(workspaceDir)) return "warm_in_use";
  if (!fs.existsSync(path.join(warmProjectDir(warmDir), "node_modules"))) return "source_node_modules_missing";
  // A workspace with its own tree installs on top of it, as before.
  if (fs.existsSync(path.join(workspaceDir, "node_modules"))) return "workspace_has_node_modules";
  // The baseline's package.json is removed in the takeover; the project's must exist.
  if (!fs.existsSync(path.join(workspaceDir, "package.json"))) return "workspace_package_json_missing";
  return null;
}

function linkDirectory(target, linkPath) {
  // "junction" is ignored on Linux (a plain symlink) and needs no privilege on Windows.
  fs.symlinkSync(target, linkPath, "junction");
}

/**
 * Moves the workspace onto the baseline's project directory. Call only after
 * {@link warmInPlaceRefusal} returned null. Throws on failure; the claim is
 * already written then, and the workspace directory is left as it was unless
 * the link was created.
 *
 * @returns {{ projectDir: string }}
 */
function takeOverWarmBaseline({ warmDir, workspaceName, workspaceDir, link = linkDirectory }) {
  const projectDir = warmProjectDir(warmDir);
  fs.writeFileSync(
    claimPath(warmDir),
    JSON.stringify({ workspace: workspaceName, claimedAt: new Date().toISOString() }, null, 2),
    { encoding: "utf8", flag: "wx" },
  );
  for (const entry of fs.readdirSync(projectDir)) {
    if (entry === "node_modules") continue;
    fs.rmSync(path.join(projectDir, entry), { recursive: true, force: true });
  }
  // The workspace holds what the host just wrote: small, and the machine's own files.
  for (const entry of fs.readdirSync(workspaceDir)) {
    if (NOT_COPIED.has(entry)) continue;
    fs.cpSync(path.join(workspaceDir, entry), path.join(projectDir, entry), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  // Moved aside first, so a failed link puts the workspace back untouched.
  const aside = `${workspaceDir}.before-warm-${process.pid}-${Date.now()}`;
  fs.renameSync(workspaceDir, aside);
  try {
    link(projectDir, workspaceDir);
  } catch (error) {
    fs.renameSync(aside, workspaceDir);
    throw error;
  }
  try {
    fs.rmSync(aside, { recursive: true, force: true });
  } catch {
    // The workspace is already in place; a leftover copy is never a valid workspace name.
  }
  return { projectDir };
}

module.exports = {
  CLAIM_NAME,
  IN_PLACE_WORKSPACE,
  isDirectoryLink,
  readWarmClaim,
  takeOverWarmBaseline,
  warmInPlaceRefusal,
  warmProjectDir,
};
