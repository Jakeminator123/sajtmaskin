"use strict";

// A verify workspace that only typechecks reads live's installed node_modules
// through a link instead of installing its own.
//
// Since H27 the `live` workspace sits on the image's baseline in place, and
// copying that tree means reading lower-layer files (the slow path H27
// removed), so every verify workspace installed from the npm cache: 46-59 s of
// a quality gate that only runs `tsc --noEmit`. Before H27 a verify workspace
// copied live's tree whenever the dependency fingerprints matched
// (`workspace-reuse`); a link gives tsc the same tree without the copy.
//
// What keeps the gate honest and live untouched:
//   - Live's tree must be the one stamped after its last checked install
//     (`deps-state`, or the exact warm seed) for the same fingerprint, with no
//     change to live running, and npm's hidden lockfile (or pnpm's/yarn's
//     marker) unchanged since the stamp. The agent drops the stamp at every
//     change to live's tree (exec, seed, DELETE, a write under node_modules);
//     a restarted agent has none.
//   - The agent runs exactly one command in a linked workspace: the host's
//     typecheck, which reads the workspace's own tsconfig.json and no other
//     (no `-p`; `extends` and `references` are refused). tsc reads; the one
//     file it writes is its build info (`incremental`), next to tsconfig.json
//     in the verify workspace. tsconfig.json must be plain JSON (tsc also reads
//     comments, trailing commas and escapes, which a text check cannot follow)
//     with only allowlisted keys and values: anything that could move a write
//     (tsBuildInfoFile, outDir, generateTrace, ...) or a path into node_modules
//     or out of the workspace is refused. The compile cache of newer
//     TypeScript goes to the OS temp directory.
//   - Live's install config (.npmrc and the like, outside the dependency
//     fingerprint) must be the verify workspace's, and live's install must not
//     have needed the fallback command, such as --legacy-peer-deps (the host
//     says so in deps-state); the cold path then reports that fallback itself.
//   - The run counts only when live's stamp is the same object and the marker
//     unchanged afterwards; otherwise the host discards it and installs.
//
// Not covered: a plain write into live's tree by something other than the
// package manager (the project's own code in live, `next dev`) leaves the
// markers alone. A cold install runs the version's own install scripts anyway.
//
// Every refusal means "install as before". Deleting the workspace removes the
// link, never what it points to (`removeWorkspace` in workspace.js).

const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

// The host's typecheck (`VERIFY_COMMANDS.typecheck` in
// preview-host/src/runtime/verify-jobs.js; scripts/test-guest-agent.mjs locks the two together).
const LINKED_TREE_COMMAND = "node ./node_modules/typescript/bin/tsc --noEmit";
// Rewritten by the package manager at every install: npm's hidden lockfile, pnpm, yarn classic and berry.
const TREE_MARKERS = [".package-lock.json", ".modules.yaml", ".yarn-integrity", ".yarn-state.yml"];
// Project files that change what an install produces but are not in the dependency fingerprint.
const INSTALL_CONFIG_FILES = [".npmrc", ".yarnrc", ".yarnrc.yml", ".pnpmfile.cjs", "pnpm-workspace.yaml"];

// tsconfig.json allowlist. Built from the generated projects' tsconfig
// (TSCONFIG and mergeTsconfigWithBaseline in src/lib/gen/export/project-scaffold.ts)
// plus options a model commonly adds that only change what tsc reports. An
// option that names a file or directory tsc writes or reads from is not here,
// except the path-valued ones checked below.
const TSCONFIG_TOP_LEVEL = {
  compilerOptions: "options",
  include: "paths-in-workspace",
  files: "paths-in-workspace",
  exclude: "strings",
};
const TSCONFIG_COMPILER_OPTIONS = {
  // The generated projects' own options.
  target: "word",
  lib: "words",
  allowJs: "boolean",
  skipLibCheck: "boolean",
  strict: "boolean",
  noEmit: "boolean",
  esModuleInterop: "boolean",
  module: "word",
  moduleResolution: "word",
  resolveJsonModule: "boolean",
  isolatedModules: "boolean",
  jsx: "word",
  incremental: "boolean",
  plugins: "plugins",
  paths: "path-map",
  // Checking options a model adds to a Next.js tsconfig.
  baseUrl: "path-in-workspace",
  checkJs: "boolean",
  skipDefaultLibCheck: "boolean",
  strictNullChecks: "boolean",
  strictFunctionTypes: "boolean",
  strictBindCallApply: "boolean",
  strictPropertyInitialization: "boolean",
  strictBuiltinIteratorReturn: "boolean",
  noImplicitAny: "boolean",
  noImplicitThis: "boolean",
  noImplicitReturns: "boolean",
  noImplicitOverride: "boolean",
  noUnusedLocals: "boolean",
  noUnusedParameters: "boolean",
  noFallthroughCasesInSwitch: "boolean",
  noUncheckedIndexedAccess: "boolean",
  noUncheckedSideEffectImports: "boolean",
  noPropertyAccessFromIndexSignature: "boolean",
  exactOptionalPropertyTypes: "boolean",
  alwaysStrict: "boolean",
  useUnknownInCatchVariables: "boolean",
  allowSyntheticDefaultImports: "boolean",
  allowImportingTsExtensions: "boolean",
  allowArbitraryExtensions: "boolean",
  allowUnreachableCode: "boolean",
  allowUnusedLabels: "boolean",
  forceConsistentCasingInFileNames: "boolean",
  verbatimModuleSyntax: "boolean",
  erasableSyntaxOnly: "boolean",
  moduleDetection: "word",
  resolvePackageJsonExports: "boolean",
  resolvePackageJsonImports: "boolean",
  downlevelIteration: "boolean",
  experimentalDecorators: "boolean",
  emitDecoratorMetadata: "boolean",
  useDefineForClassFields: "boolean",
  importHelpers: "boolean",
  jsxImportSource: "package",
};
const WORD_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
const PACKAGE_RE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

function nodeModulesOf(dir) {
  return path.join(dir, "node_modules");
}

function pathExists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** True when the workspace's node_modules is a link (to live's tree). */
function isLinkedTreeWorkspace(workspaceDir) {
  try {
    return fs.lstatSync(nodeModulesOf(workspaceDir)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Size, mtime and inode of each install marker, or null when the tree has none. */
function treeSignature(nodeModulesDir) {
  const parts = [];
  for (const name of TREE_MARKERS) {
    try {
      const stat = fs.statSync(path.join(nodeModulesDir, name));
      parts.push(`${name}:${stat.size}:${stat.mtimeMs}:${stat.ino}`);
    } catch {
      /* not this package manager */
    }
  }
  return parts.length > 0 ? parts.join("|") : null;
}

/** A relative path or glob that stays in the workspace and out of node_modules. */
function isWorkspacePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || /[\0-\x1f]/.test(value)) return false;
  const normalized = value.replace(/\\/g, "/");
  if (normalized.startsWith("/") || normalized.startsWith("~") || /^[a-z]:/i.test(normalized)) return false;
  return normalized.split("/").every((segment) => segment !== ".." && segment.toLowerCase() !== "node_modules");
}

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function valueAllowed(kind, value) {
  switch (kind) {
    case "boolean":
      return typeof value === "boolean";
    case "word":
      return typeof value === "string" && WORD_RE.test(value);
    case "words":
      return Array.isArray(value) && value.every((entry) => typeof entry === "string" && WORD_RE.test(entry));
    case "package":
      return typeof value === "string" && value.length <= 128 && PACKAGE_RE.test(value);
    case "strings":
      return Array.isArray(value) && value.every((entry) => typeof entry === "string");
    case "path-in-workspace":
      return isWorkspacePath(value);
    case "paths-in-workspace":
      return Array.isArray(value) && value.every(isWorkspacePath);
    case "path-map":
      return isPlainObject(value) && Object.values(value).every((targets) => Array.isArray(targets) && targets.every(isWorkspacePath));
    case "plugins":
      // Language-service plugins: tsc on the command line never loads them.
      return (
        Array.isArray(value) &&
        value.every((entry) => isPlainObject(entry) && Object.keys(entry).length === 1 && typeof entry.name === "string" && PACKAGE_RE.test(entry.name))
      );
    default:
      return false;
  }
}

/** A key as it may appear in a reason code (the rest of the file never reaches the log). */
const keyLabel = (key) => (/^[A-Za-z][\w$-]{0,63}$/.test(key) ? key : "other");

// In valid JSON a string followed by a colon is always an object key. JSON.parse
// keeps the last of two equal keys; a second one is refused rather than trusted
// to resolve the same way in tsc.
function hasDuplicateKey(text, parsed) {
  let tokens = 0;
  const stringToken = /"(?:[^"\\]|\\.)*"(\s*:)?/g;
  let match;
  while ((match = stringToken.exec(text)) !== null) if (match[1]) tokens += 1;
  const countKeys = (value) => {
    if (Array.isArray(value)) return value.reduce((sum, entry) => sum + countKeys(entry), 0);
    if (isPlainObject(value)) return Object.keys(value).reduce((sum, key) => sum + 1 + countKeys(value[key]), 0);
    return 0;
  };
  return tokens !== countKeys(parsed);
}

/**
 * Why tsc in this workspace might write or read outside it through the link,
 * or null when its tsconfig.json is plain JSON with only allowlisted keys and
 * values. Anything unknown refuses (an install, never a wrong answer).
 */
function tsconfigRefusal(workspaceDir) {
  let text;
  try {
    text = fs.readFileSync(path.join(workspaceDir, "tsconfig.json"), "utf8");
  } catch {
    return "tsconfig_missing";
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Comments, trailing commas, \x escapes, a BOM: tsc reads them, so a check must not guess.
    return "tsconfig_not_json";
  }
  if (!isPlainObject(parsed)) return "tsconfig_not_json";
  if (hasDuplicateKey(text, parsed)) return "tsconfig_duplicate_key";
  for (const [key, value] of Object.entries(parsed)) {
    const kind = Object.hasOwn(TSCONFIG_TOP_LEVEL, key) ? TSCONFIG_TOP_LEVEL[key] : null;
    if (!kind) return `tsconfig_not_allowed:${keyLabel(key)}`;
    if (kind === "options") {
      if (!isPlainObject(value)) return `tsconfig_value_not_allowed:${key}`;
      for (const [option, optionValue] of Object.entries(value)) {
        const optionKind = Object.hasOwn(TSCONFIG_COMPILER_OPTIONS, option) ? TSCONFIG_COMPILER_OPTIONS[option] : null;
        if (!optionKind) return `tsconfig_not_allowed:${keyLabel(option)}`;
        if (!valueAllowed(optionKind, optionValue)) return `tsconfig_value_not_allowed:${option}`;
      }
    } else if (!valueAllowed(kind, value)) {
      return `tsconfig_value_not_allowed:${key}`;
    }
  }
  return null;
}

/** A hash of the workspace's install config files, or null when one cannot be read. */
function installConfigSignature(dir) {
  const hash = createHash("sha256");
  for (const name of INSTALL_CONFIG_FILES) {
    let content;
    try {
      content = fs.readFileSync(path.join(dir, name));
    } catch (error) {
      if (error?.code === "ENOENT") continue;
      return null;
    }
    hash.update(`${name}\n${content.length}\n`);
    hash.update(content);
  }
  return hash.digest("hex");
}

/**
 * What live's tree is right after a checked install, or null when it has none.
 * `usedFallback`: the host's install needed the fallback command.
 */
function stampLiveTree({ liveDir, fingerprint, usedFallback = false }) {
  if (typeof fingerprint !== "string" || !fingerprint) return null;
  let nodeModulesDir;
  try {
    nodeModulesDir = fs.realpathSync(nodeModulesOf(liveDir));
  } catch {
    return null;
  }
  return {
    fingerprint: fingerprint.toLowerCase(),
    nodeModulesDir,
    signature: treeSignature(nodeModulesDir),
    installConfig: installConfigSignature(liveDir),
    usedFallback: usedFallback === true,
  };
}

/** Why live's tree may not be read for this fingerprint now, or null when it may. */
function liveTreeRefusal({ liveDir, fingerprint, liveFingerprint, stamp, liveBusy }) {
  const wanted = typeof fingerprint === "string" ? fingerprint.toLowerCase() : "";
  if (!wanted || (liveFingerprint ?? "").toLowerCase() !== wanted) return "fingerprint_mismatch";
  if (liveBusy) return "live_busy";
  let current;
  try {
    current = fs.realpathSync(nodeModulesOf(liveDir));
  } catch {
    return "source_node_modules_missing";
  }
  if (!stamp) return "live_tree_unstamped";
  if (stamp.fingerprint !== wanted) return "fingerprint_mismatch";
  if (!stamp.signature) return "live_tree_unverifiable";
  if (current !== stamp.nodeModulesDir || treeSignature(stamp.nodeModulesDir) !== stamp.signature) return "live_tree_changed";
  // The cold path hits the same fallback and reports it (install-peer-fallback): let it.
  if (stamp.usedFallback) return "live_install_used_fallback";
  return null;
}

/** Why this workspace may not get a link to live's tree, or null when it may. */
function linkRefusal({ workspaceName, workspaceDir, ...live }) {
  if (workspaceName === "live") return "link_not_for_live";
  const refusal = liveTreeRefusal(live);
  if (refusal) return refusal;
  if (pathExists(nodeModulesOf(workspaceDir))) return "workspace_has_node_modules";
  const installConfig = installConfigSignature(workspaceDir);
  if (installConfig === null || installConfig !== live.stamp.installConfig) return "install_config_differs";
  return tsconfigRefusal(workspaceDir);
}

/**
 * Why the agent will not run this command in a linked workspace, or null when
 * it will. `fingerprint` is the verify workspace's own stamp (written when the
 * link was made).
 */
function linkedExecRefusal({ command, workspaceDir, ...live }) {
  if (command !== LINKED_TREE_COMMAND) return "command_not_allowed";
  const refusal = liveTreeRefusal(live);
  if (refusal) return refusal;
  let target;
  try {
    target = fs.realpathSync(nodeModulesOf(workspaceDir));
  } catch {
    return "link_broken";
  }
  if (target !== live.stamp.nodeModulesDir) return "live_tree_changed";
  const installConfig = installConfigSignature(workspaceDir);
  if (installConfig === null || installConfig !== live.stamp.installConfig) return "install_config_differs";
  return tsconfigRefusal(workspaceDir);
}

/** After the run: the same stamp, nothing running in live and the marker unchanged. */
function linkedRunStable({ stampAtStart, stampNow, liveBusy }) {
  return (
    stampAtStart !== null &&
    stampNow === stampAtStart &&
    !liveBusy &&
    treeSignature(stampAtStart.nodeModulesDir) === stampAtStart.signature
  );
}

function linkDirectory(target, linkPath) {
  // "junction" is ignored on Linux (a plain symlink) and needs no privilege on Windows.
  fs.symlinkSync(target, linkPath, "junction");
}

/** Creates `<workspace>/node_modules` as a link to the stamped tree. Call only after {@link linkRefusal} returned null. */
function linkLiveTree({ workspaceDir, stamp, link = linkDirectory }) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  link(stamp.nodeModulesDir, nodeModulesOf(workspaceDir));
}

/** First path segment is node_modules: a write there changes the tree. */
function touchesNodeModules(paths) {
  return (Array.isArray(paths) ? paths : []).some(
    (p) => typeof p === "string" && path.posix.normalize(p.replace(/\\/g, "/")).split("/")[0] === "node_modules",
  );
}

module.exports = {
  INSTALL_CONFIG_FILES,
  LINKED_TREE_COMMAND,
  TREE_MARKERS,
  installConfigSignature,
  isLinkedTreeWorkspace,
  linkLiveTree,
  linkRefusal,
  linkedExecRefusal,
  linkedRunStable,
  stampLiveTree,
  touchesNodeModules,
  treeSignature,
  tsconfigRefusal,
};
