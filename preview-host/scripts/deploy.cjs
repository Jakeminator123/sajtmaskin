'use strict';

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { isSourceSha } = require("../src/release.js");

// Only files consumed by Docker/Fly. Ignored caches, secrets and unrelated local
// docs/test edits never enter the upload or affect its source identity.
const BUILD_INPUTS = [
  "Dockerfile", ".dockerignore", "fly.toml", "package.json", "package-lock.json",
  "src", "scripts/write-release.cjs",
];

function prepareDeployment(hostDir) {
  const git = (args, encoding = "utf8") => execFileSync("git", args, {
    cwd: hostDir, encoding, stdio: ["ignore", "pipe", "pipe"],
  });
  const sourceSha = git(["rev-parse", "--verify", "HEAD"]).trim();
  if (!isSourceSha(sourceSha)) throw new Error("Cannot identify the preview-host source commit.");
  const dirty = git(["status", "--porcelain", "--untracked-files=all", "--", ...BUILD_INPUTS]);
  if (dirty.trim()) {
    throw new Error("Preview-host build inputs have uncommitted changes. Commit them before deploying.");
  }
  const prefix = git(["rev-parse", "--show-prefix"]).trim();
  const tree = prefix ? `${sourceSha}:${prefix.replace(/\/$/, "")}` : sourceSha;
  const entries = git(["ls-tree", "-rz", "--full-tree", tree]).split("\0").filter(Boolean);
  const contextDir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-host-release-"));
  try {
    for (const entry of entries) {
      const [, mode, type, hash, name] = entry.match(/^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]+)$/) || [];
      if (!name || !BUILD_INPUTS.some((input) => name === input || name.startsWith(`${input}/`))) continue;
      if (type !== "blob" || !["100644", "100755"].includes(mode)) {
        throw new Error(`Unsupported build input type: ${name}`);
      }
      const destination = path.join(contextDir, name);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, git(["cat-file", "blob", hash], null));
      fs.chmodSync(destination, mode === "100755" ? 0o755 : 0o644);
    }
    return { sourceSha, contextDir };
  } catch (error) {
    fs.rmSync(contextDir, { recursive: true, force: true });
    throw error;
  }
}

// The Fly app serves production, staging and local dev alike, so only commits
// that already reached a shared branch may be deployed (H06).
const MERGED_BRANCHES = ["preview", "master"];
const ALLOW_UNMERGED = "--allow-unmerged";

function gitRunner(hostDir) {
  return (args) => spawnSync("git", args, { cwd: hostDir, stdio: ["ignore", "ignore", "inherit"] });
}

function findMergedBranch(sourceSha, runGit) {
  const fetched = runGit(["fetch", "--quiet", "origin", ...MERGED_BRANCHES]);
  if (fetched.error || fetched.status !== 0) {
    return { problem: "could not fetch origin/preview and origin/master" };
  }
  for (const branch of MERGED_BRANCHES) {
    const result = runGit(["merge-base", "--is-ancestor", sourceSha, `origin/${branch}`]);
    if (!result.error && result.status === 0) return { branch };
    if (result.error || result.status !== 1) return { problem: `could not compare with origin/${branch}` };
  }
  return { problem: `${sourceSha} is not in origin/preview or origin/master` };
}

function assertMergedSource(sourceSha, { runGit, allowUnmerged = false, log = console.log, warn = console.warn }) {
  const { branch, problem } = findMergedBranch(sourceSha, runGit);
  if (branch) {
    log(`Deploy gate: source commit is in origin/${branch}.`);
    return branch;
  }
  if (!allowUnmerged) {
    throw new Error(`Deploy refused: ${problem}. The host is shared by production and staging; merge the host change to preview or master first. Emergency only: npm run deploy -- ${ALLOW_UNMERGED}`);
  }
  warn(`WARNING: ${ALLOW_UNMERGED} bypasses the deploy gate (${problem}). This deploys an unmerged commit to the host that serves production customers. Redeploy from preview or master as soon as the emergency is over.`);
  return null;
}

function healthUrlFromFlyConfig(contextDir) {
  const config = fs.readFileSync(path.join(contextDir, "fly.toml"), "utf8");
  const app = config.match(/^app\s*=\s*"([a-z0-9-]+)"\s*(?:#.*)?$/m)?.[1];
  if (!app) throw new Error("fly.toml does not name the Fly app; cannot verify the deployed release.");
  return `https://${app}.fly.dev/health`;
}

async function fetchHealth(url) {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Fly reports success when its health check passes; the release is verified
// only when the live host reports the exact commit this script built.
async function assertLiveRelease(sourceSha, healthUrl, {
  getHealth = fetchHealth,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 6,
  delayMs = 5_000,
} = {}) {
  let observed = "no response";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const liveSha = (await getHealth(healthUrl))?.release?.sourceSha;
      if (liveSha === sourceSha) return;
      observed = `release.sourceSha ${isSourceSha(liveSha) ? liveSha : "unknown"}`;
    } catch (error) {
      observed = `health request failed: ${error?.message || "unknown error"}`;
    }
    if (attempt < attempts) await sleep(delayMs);
  }
  throw new Error(`Fly deploy finished, but ${healthUrl} does not report ${sourceSha} (${observed}). Treat the release as unverified and check fly status and fly releases.`);
}

function parseArgs(args) {
  const allowed = new Set(["--dry-run", ALLOW_UNMERGED]);
  if (args.some((arg) => !allowed.has(arg)) || new Set(args).size !== args.length) {
    throw new Error(`Usage: npm run deploy [-- [--dry-run] [${ALLOW_UNMERGED}]]. Build context and identity cannot be overridden.`);
  }
  return { dryRun: args.includes("--dry-run"), allowUnmerged: args.includes(ALLOW_UNMERGED) };
}

function deployArgs(sourceSha) {
  return ["deploy", "--remote-only", "--config", "fly.toml", "--build-arg", `PREVIEW_HOST_BUILD_SHA=${sourceSha}`];
}

function findFly() {
  for (const executable of ["fly", "flyctl"]) {
    const result = spawnSync(executable, ["version"], { stdio: "ignore" });
    if (!result.error && result.status === 0) return executable;
  }
  throw new Error("Fly CLI not found on PATH (fly or flyctl). Install it before deploying.");
}

async function main(args, {
  hostDir = path.join(__dirname, ".."),
  findExecutable = findFly,
  runFly = spawnSync,
  runGit = gitRunner(hostDir),
  getHealth = fetchHealth,
  sleep,
  log = console.log,
  warn = console.warn,
} = {}) {
  const { dryRun, allowUnmerged } = parseArgs(args);
  const release = prepareDeployment(hostDir);
  try {
    log(`Preview-host source SHA: ${release.sourceSha}`);
    assertMergedSource(release.sourceSha, { runGit, allowUnmerged, log, warn });
    const healthUrl = healthUrlFromFlyConfig(release.contextDir);
    if (dryRun) return;
    const result = runFly(findExecutable(), deployArgs(release.sourceSha), {
      cwd: release.contextDir, stdio: "inherit",
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Fly deploy failed (${result.signal || result.status}).`);
    await assertLiveRelease(release.sourceSha, healthUrl, { getHealth, sleep });
    log(`Verified: ${healthUrl} reports release.sourceSha ${release.sourceSha}.`);
  } finally {
    fs.rmSync(release.contextDir, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    // Never print child-process objects: they may contain environment or output.
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { prepareDeployment, deployArgs, assertMergedSource, assertLiveRelease, main };
