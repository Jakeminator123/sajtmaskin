'use strict';

// H22: one fingerprint for what the preview guest image is built from.
//
// It is computed from Git objects at a commit, never from the working copy:
// a blob hash is the committed content, so the result is the same on Windows
// and Linux whatever line endings the checkout has. Paths that the guest's
// own .dockerignore keeps out of the build context do not count, so a README
// edit needs no new image. .dockerignore syntax this file does not understand
// fails closed instead of silently counting the wrong files.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { isSourceSha } = require("../../src/release.js");

const GUEST_DIR = "preview-host/guest";
const FINGERPRINT_SCHEME = "sajtmaskin-guest-image:v1";
// Docker always reads these, even when .dockerignore names them.
const ALWAYS_INCLUDED = new Set(["Dockerfile", ".dockerignore"]);

function globToRegExp(pattern) {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      index += 1;
      if (pattern[index + 1] === "/") {
        index += 1;
        source += "(?:[^/]*/)*";
      } else {
        source += ".*";
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|]/g, "\\$&");
    }
  }
  // A pattern that matches a directory also excludes everything under it.
  return new RegExp(`^${source}(?:/.*)?$`);
}

/** Docker's rules: anchored at the context root, last match wins, `!` re-includes. */
function compileDockerignore(text) {
  const rules = [];
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    const pattern = (negate ? line.slice(1).trim() : line)
      .replace(/^\.\//, "")
      .replace(/^\/+/, "")
      .replace(/\/+$/, "");
    const segments = pattern.split("/");
    if (!pattern || /[[\]\\]/.test(pattern) || segments.some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error(`Unsupported .dockerignore pattern for the guest fingerprint: ${line}`);
    }
    rules.push({ negate, regex: globToRegExp(pattern) });
  }
  return rules;
}

function isExcluded(rules, relativePath) {
  let excluded = false;
  for (const rule of rules) {
    if (rule.regex.test(relativePath)) excluded = !rule.negate;
  }
  return excluded;
}

/**
 * Pure: the fingerprint of the entries (`{ mode, type, hash, path }`, paths
 * relative to the guest directory) that the given .dockerignore lets into the
 * build context.
 */
function fingerprintFromEntries(entries, dockerignoreText = "") {
  const rules = compileDockerignore(dockerignoreText);
  const included = entries
    .filter((entry) => ALWAYS_INCLUDED.has(entry.path) || !isExcluded(rules, entry.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!included.some((entry) => entry.path === "Dockerfile")) {
    throw new Error("The guest build content has no Dockerfile.");
  }
  const hash = crypto.createHash("sha256");
  hash.update(`${FINGERPRINT_SCHEME}\n`);
  for (const entry of included) hash.update(`${entry.mode} ${entry.type} ${entry.hash}\t${entry.path}\0`);
  return { fingerprint: hash.digest("hex"), entries: included, rules };
}

function parseTreeEntries(output) {
  return String(output)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const match = line.match(/^(\d{6}) (\w+) ([a-f0-9]{40,64})\t([\s\S]+)$/);
      if (!match) throw new Error("Unexpected git ls-tree output for the guest directory.");
      const [, mode, type, hash, entryPath] = match;
      return { mode, type, hash, path: entryPath };
    });
}

/** Reads Git output as text (or bytes with `{ buffer: true }`); throws when Git fails. */
function gitReader(cwd) {
  return (args, { buffer = false } = {}) =>
    execFileSync("git", args, {
      cwd,
      encoding: buffer ? null : "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
}

/** The guest's build content and fingerprint at a commit (any revision Git resolves). */
function readGuestTree(revision, { readGit, guestDir = GUEST_DIR } = {}) {
  let sourceSha;
  try {
    sourceSha = String(readGit(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`])).trim();
  } catch {
    throw new Error(`Cannot resolve ${revision} to a commit.`);
  }
  if (!isSourceSha(sourceSha)) throw new Error(`Cannot resolve ${revision} to a commit.`);
  let output;
  try {
    output = readGit(["ls-tree", "-rz", "--full-tree", `${sourceSha}:${guestDir}`]);
  } catch {
    throw new Error(`${guestDir} does not exist at ${sourceSha}.`);
  }
  const all = parseTreeEntries(output);
  const ignoreEntry = all.find((entry) => entry.path === ".dockerignore");
  const dockerignore = ignoreEntry ? String(readGit(["cat-file", "blob", ignoreEntry.hash])) : "";
  const { fingerprint, entries, rules } = fingerprintFromEntries(all, dockerignore);
  return { sourceSha, guestDir, fingerprint, entries, rules };
}

/** Build-content paths with uncommitted or untracked changes (dockerignored paths do not count). */
function dirtyGuestInputs(tree, { readGit }) {
  // `:(top)` anchors the pathspec at the repository root whatever the cwd;
  // porcelain output paths are always relative to the root.
  const output = String(readGit(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", `:(top)${tree.guestDir}`]));
  const records = output.split("\0");
  const prefix = `${tree.guestDir}/`;
  const dirty = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length < 4) continue;
    const status = record.slice(0, 2);
    const repoPath = record.slice(3);
    // A rename or copy is followed by its source path.
    if (/[RC]/.test(status)) index += 1;
    if (!repoPath.startsWith(prefix)) continue;
    const relativePath = repoPath.slice(prefix.length);
    if (ALWAYS_INCLUDED.has(relativePath) || !isExcluded(tree.rules, relativePath)) dirty.push(relativePath);
  }
  return dirty;
}

/** Writes exactly the fingerprinted files, from Git objects, into `contextDir`. */
function materializeGuestContext(tree, contextDir, { readGit }) {
  for (const entry of tree.entries) {
    if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
      throw new Error(`Unsupported guest build input type: ${entry.path}`);
    }
    const destination = path.join(contextDir, ...entry.path.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, readGit(["cat-file", "blob", entry.hash], { buffer: true }));
    fs.chmodSync(destination, entry.mode === "100755" ? 0o755 : 0o644);
  }
}

module.exports = {
  GUEST_DIR,
  compileDockerignore,
  dirtyGuestInputs,
  fingerprintFromEntries,
  gitReader,
  isExcluded,
  materializeGuestContext,
  readGuestTree,
};
