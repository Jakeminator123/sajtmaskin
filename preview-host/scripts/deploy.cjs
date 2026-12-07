'use strict';

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { isSourceSha } = require("../src/release.js");
const { gitReader } = require("./lib/guest-fingerprint.cjs");
const guestDeploy = require("./lib/guest-deploy.cjs");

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
    return { sourceSha, contextDir, prefix };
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

function flyAppFromConfig(contextDir) {
  const config = fs.readFileSync(path.join(contextDir, "fly.toml"), "utf8");
  const app = config.match(/^app\s*=\s*"([a-z0-9-]+)"\s*(?:#.*)?$/m)?.[1];
  if (!app) throw new Error("fly.toml does not name the Fly app; cannot verify the deployed release.");
  return app;
}

function healthUrlFromFlyConfig(contextDir) {
  return `https://${flyAppFromConfig(contextDir)}.fly.dev/health`;
}

async function fetchHealth(url) {
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

function describeGuestField(guest) {
  if (!guest || typeof guest !== "object") return "no guest field";
  const value = (field, pattern) => (typeof guest[field] === "string" && pattern.test(guest[field]) ? guest[field] : "unknown");
  return `guest.current ${guest.current === true || guest.current === false ? guest.current : "unknown"}, imageTag ${value("imageTag", /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/)}, fingerprint ${value("fingerprint", /^[a-f0-9]{12}$/)}, expectedFingerprint ${value("expectedFingerprint", /^[a-f0-9]{12}$/)}`;
}

// Fly reports success when its health check passes; the release is verified
// only when the live host reports the exact commit this script built and
// (H22, unless --host-only) that it runs the guest image its source expects.
async function assertLiveRelease(sourceSha, healthUrl, {
  getHealth = fetchHealth,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 6,
  delayMs = 5_000,
  requireGuestCurrent = false,
} = {}) {
  let observed = "no response";
  let guestMismatch = false;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const health = await getHealth(healthUrl);
      const liveSha = health?.release?.sourceSha;
      if (liveSha === sourceSha && (!requireGuestCurrent || health?.guest?.current === true)) return health;
      guestMismatch = liveSha === sourceSha;
      observed = guestMismatch ? describeGuestField(health?.guest) : `release.sourceSha ${isSourceSha(liveSha) ? liveSha : "unknown"}`;
    } catch (error) {
      guestMismatch = false;
      observed = `health request failed: ${error?.message || "unknown error"}`;
    }
    if (attempt < attempts) await sleep(delayMs);
  }
  if (guestMismatch) {
    throw new Error(`Fly deploy finished and ${healthUrl} reports ${sourceSha}, but not the guest image its source expects (${observed}). Treat the release as unverified.`);
  }
  throw new Error(`Fly deploy finished, but ${healthUrl} does not report ${sourceSha} (${observed}). Treat the release as unverified and check fly status and fly releases.`);
}

const { ALLOW_UNKNOWN_STAGED_GUEST_IMAGE, APPLY_STAGED_GUEST_IMAGE, FIRST_GUEST_IMAGE, GUEST_IMAGE_SECRET, GUEST_NO_CACHE } = guestDeploy;
const FLAGS = ["--plan", "--host-only", "--dry-run", ALLOW_UNMERGED, FIRST_GUEST_IMAGE, GUEST_NO_CACHE, APPLY_STAGED_GUEST_IMAGE, ALLOW_UNKNOWN_STAGED_GUEST_IMAGE];

function parseArgs(args) {
  const usage = `Usage: npm run deploy [-- [--plan] [--host-only [${APPLY_STAGED_GUEST_IMAGE} | ${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE}] | ${FIRST_GUEST_IMAGE}] [${GUEST_NO_CACHE}] [--dry-run] [${ALLOW_UNMERGED}]]. Build context and identity cannot be overridden.`;
  if (args.some((arg) => !FLAGS.includes(arg)) || new Set(args).size !== args.length) throw new Error(usage);
  if (args.includes("--plan") && args.includes("--dry-run")) throw new Error(`Use --plan or --dry-run, not both. ${usage}`);
  for (const guestFlag of [FIRST_GUEST_IMAGE, GUEST_NO_CACHE]) {
    if (args.includes("--host-only") && args.includes(guestFlag)) {
      throw new Error(`--host-only skips the guest step, ${guestFlag} is about the guest step: use one of them. ${usage}`);
    }
  }
  if (args.includes(APPLY_STAGED_GUEST_IMAGE) && !args.includes("--host-only")) {
    throw new Error(`${APPLY_STAGED_GUEST_IMAGE} goes with --host-only: it puts a staged ${GUEST_IMAGE_SECRET} live with a host deploy that builds no guest image. ${usage}`);
  }
  if (args.includes(ALLOW_UNKNOWN_STAGED_GUEST_IMAGE) && !args.includes("--host-only")) {
    throw new Error(`${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE} goes with --host-only: it lets a host deploy that should keep the guest image go on when fly secrets list cannot say whether ${GUEST_IMAGE_SECRET} is staged. ${usage}`);
  }
  if (args.includes(ALLOW_UNKNOWN_STAGED_GUEST_IMAGE) && args.includes(APPLY_STAGED_GUEST_IMAGE)) {
    throw new Error(`${APPLY_STAGED_GUEST_IMAGE} already goes on when the staged state cannot be read, ${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE} is for keeping the image in use: use one of them. ${usage}`);
  }
  return {
    dryRun: args.includes("--dry-run"),
    plan: args.includes("--plan"),
    hostOnly: args.includes("--host-only"),
    allowUnmerged: args.includes(ALLOW_UNMERGED),
    firstGuestImage: args.includes(FIRST_GUEST_IMAGE),
    guestNoCache: args.includes(GUEST_NO_CACHE),
    applyStagedGuestImage: args.includes(APPLY_STAGED_GUEST_IMAGE),
    allowUnknownStagedGuestImage: args.includes(ALLOW_UNKNOWN_STAGED_GUEST_IMAGE),
  };
}

function deployArgs(sourceSha, guestFingerprint) {
  return [
    "deploy", "--remote-only", "--config", "fly.toml",
    "--build-arg", `PREVIEW_HOST_BUILD_SHA=${sourceSha}`,
    "--build-arg", `PREVIEW_HOST_GUEST_FINGERPRINT=${guestFingerprint}`,
  ];
}

function npmRunner(args, options) {
  return spawnSync("npm", args, { ...options, shell: process.platform === "win32" });
}

async function readHealthOnce(getHealth, healthUrl) {
  try {
    return { health: await getHealth(healthUrl) };
  } catch (error) {
    return { error };
  }
}

function stagedCheckPlan({ hostOnly, applyStagedGuestImage, allowUnknownStagedGuestImage }) {
  if (applyStagedGuestImage) return `a staged ${GUEST_IMAGE_SECRET} goes live with this host deploy (${APPLY_STAGED_GUEST_IMAGE})`;
  if (allowUnknownStagedGuestImage) return `stop if ${GUEST_IMAGE_SECRET} is staged; warn if that cannot be read (${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE})`;
  return `stop if ${GUEST_IMAGE_SECRET} is staged${hostOnly ? ", or if that cannot be read" : ""} (it would go live with this host deploy)`;
}

function planSteps({ guestStep, guest, hostApp, healthUrl, sourceSha, hostOnly, guestNoCache, applyStagedGuestImage, allowUnknownStagedGuestImage }) {
  const steps = [];
  if (guestStep) {
    steps.push("npm run preview-warm:check (repo root)");
    steps.push(`fly ${guestDeploy.guestBuildArgs(guest, { noCache: guestNoCache }).join(" ")} (guest files at ${sourceSha})`);
    steps.push(`smoke test: one throwaway machine from ${guest.imageRef} in ${guest.app}; its /health must report release.fingerprint ${guest.shortFingerprint}…, a warm fingerprint and warm.cache.failed 0, and the image self-test must pass (seed in place within 20 s, next dev, the first page, a package from the cache); destroyed afterwards, also when the test fails or the command is interrupted`);
    steps.push("print the guest image in use and the rollback command");
    steps.push(`fly ${guestDeploy.stageGuestImageArgs(hostApp, guest.imageRef).join(" ")}`);
  } else {
    steps.push(`fly secrets list -a ${hostApp} --json: ${stagedCheckPlan({ hostOnly, applyStagedGuestImage, allowUnknownStagedGuestImage })}`);
  }
  steps.push(`fly ${deployArgs(sourceSha, guest.fingerprint).join(" ")} (host files at ${sourceSha})`);
  steps.push(`verify ${healthUrl}: release.sourceSha ${sourceSha}${hostOnly ? "" : " and guest.current true"}`);
  return steps.map((step, index) => `  ${index + 1}. ${step}`);
}

/**
 * H22 (a)-(c): warm check, build and push, smoke test; returns the rollback
 * commands. `main` stages the image (d) under its interrupt watcher.
 */
async function runGuestStep({ guest, live, hostApp, hostDir, fly, runFly, runNpm, readGit, sleep, randomToken, signals, noCache, log, warn }) {
  const repoRoot = String(readGit(["rev-parse", "--show-toplevel"])).trim();
  log("Guest 1/4: npm run preview-warm:check");
  const checked = runNpm(["run", "preview-warm:check"], { cwd: repoRoot || hostDir, stdio: "inherit" });
  if (checked?.error || checked?.status !== 0) {
    throw new Error("Guest step stopped: npm run preview-warm:check failed (the warm layer does not match the scaffold baseline). Run npm run preview-warm:write, commit and merge it, then deploy again. Nothing was built and the host is unchanged.");
  }
  const contextDir = guestDeploy.materializeGuestBuild(guest, { readGit });
  try {
    log(`Guest 2/4: building and pushing ${guest.imageRef}${noCache ? " without the build cache" : ""}`);
    const built = runFly(fly, guestDeploy.guestBuildArgs(guest, { noCache }), { cwd: contextDir, stdio: "inherit" });
    if (built?.error || built?.status !== 0) {
      throw new Error(`Guest image build failed (${built?.signal || built?.status || built?.error?.message}). The host is unchanged.`);
    }
  } finally {
    fs.rmSync(contextDir, { recursive: true, force: true });
  }
  log("Guest 3/4: smoke test of the pushed image");
  await guestDeploy.smokeTestGuestImage({ build: guest, fly, runFly, sleep, randomToken, signals, log, warn });

  const previousRef = live.imageTag ? `registry.fly.io/${guest.app}:${live.imageTag}` : null;
  const rollback = guestDeploy.rollbackCommands(hostApp, previousRef);
  if (previousRef) {
    log(`Previous guest image: ${previousRef}`);
  } else {
    warn(`Previous guest image: unknown (${live.reason}). Fly does not show secret values; take the previous PREVIEW_GUEST_IMAGE from the last deploy output, or for the image built by hand before H22 from preview-host/guest/README.md ("Första gästbilden"), if you may need to roll back.`);
  }
  log(`Rollback if needed: ${rollback.join("  then  ")}`);
  return rollback;
}

/**
 * P2 after H22: a PREVIEW_GUEST_IMAGE left staged (an earlier deploy stopped
 * after staging) goes live with ANY host deploy. Before a host deploy that
 * builds no guest image: stop on Staged/Partial unless
 * --apply-staged-guest-image says it is meant; never assume that nothing is
 * staged. When the state cannot be read, --host-only (whose whole point is
 * to keep the guest image) stops too unless
 * --allow-unknown-staged-guest-image is given; the other cases warn, and the
 * deploy without --host-only requires guest.current afterwards.
 */
function checkStagedGuestImage({ fly, runFly, hostApp, guest, live, options, cwd, nothingDone, log, warn }) {
  const staged = guestDeploy.readStagedGuestImage({ fly, runFly, hostApp, cwd });
  const flag = options.applyStagedGuestImage;
  if (options.allowUnknownStagedGuestImage && staged.state !== "unknown" && staged.state !== "staged") {
    warn(`${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE} has no effect: fly secrets list answered (${GUEST_IMAGE_SECRET} is ${staged.state === "absent" ? "not set" : "deployed"} on ${hostApp}).`);
  }
  if (staged.state === "staged") {
    if (flag) {
      log(`${GUEST_IMAGE_SECRET} is staged on ${hostApp} (${staged.status}); ${APPLY_STAGED_GUEST_IMAGE}: this host deploy puts it live.`);
      return;
    }
    const ordinary = guestDeploy.decideGuestStep({ hostOnly: false, firstGuestImage: false, build: guest, live });
    throw new Error([
      `Deploy stopped before the host deploy. ${nothingDone}`,
      ...guestDeploy.stagedGuestImageRefusal({ hostApp, guestApp: guest.app, live, status: staged.status, hostOnly: options.hostOnly, ordinary }),
    ].join("\n"));
  }
  if (staged.state === "unknown") {
    if (options.hostOnly && !flag && !options.allowUnknownStagedGuestImage) {
      throw new Error([
        `Deploy stopped before the host deploy. ${nothingDone}`,
        ...guestDeploy.unknownStagedGuestImageRefusal({ hostApp, reason: staged.reason }),
      ].join("\n"));
    }
    const inUse = live.imageTag ? `registry.fly.io/${guest.app}:${live.imageTag}` : null;
    warn(`WARNING: could not tell whether ${GUEST_IMAGE_SECRET} is staged on ${hostApp} (${staged.reason}). If it is, this host deploy puts it live${flag ? " (as asked)" : " and changes the guest image"}. Check with fly secrets list -a ${hostApp}${flag ? "" : `; to return to the image in use afterwards: ${guestDeploy.rollbackCommands(hostApp, inUse).join("  then  ")}`}.`);
    return;
  }
  if (flag) {
    warn(`${APPLY_STAGED_GUEST_IMAGE}: nothing is staged (${GUEST_IMAGE_SECRET} is ${staged.state === "absent" ? "not set" : "deployed"} on ${hostApp}); the host deploy keeps the guest image in use.`);
  }
}

function interruptedWhileStaging({ signal, hostApp, guest, rollback, during }) {
  if (during === "staging") {
    return `Interrupted by ${signal} while ${GUEST_IMAGE_SECRET} was being staged on ${hostApp}. It may now be staged as ${guest.imageRef} (fly secrets list -a ${hostApp} shows Staged), and a staged value goes live with the next host deploy. The host was not deployed. To keep the guest image in use: ${rollback.join("  then  ")}. To switch to the new image instead, run the deploy again.`;
  }
  return `Interrupted by ${signal} during the host deploy. ${GUEST_IMAGE_SECRET} is staged as ${guest.imageRef}; check fly status -a ${hostApp} and fly releases -a ${hostApp} to see whether the host deploy went through. If it did not, the staged value goes live with the next host deploy. To return to the previous guest image: ${rollback.join("  then  ")}`;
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
  readGit = gitReader(hostDir),
  runNpm = npmRunner,
  getHealth = fetchHealth,
  sleep,
  randomToken,
  signals,
  log = console.log,
  warn = console.warn,
} = {}) {
  const options = parseArgs(args);
  const release = prepareDeployment(hostDir);
  try {
    log(`Preview-host source SHA: ${release.sourceSha}`);
    assertMergedSource(release.sourceSha, { runGit, allowUnmerged: options.allowUnmerged, log, warn });
    const healthUrl = healthUrlFromFlyConfig(release.contextDir);
    const hostApp = flyAppFromConfig(release.contextDir);
    // H22: the guest image this source needs, from Git objects at the same commit.
    const guest = guestDeploy.readGuestBuild({ sourceSha: release.sourceSha, guestDir: `${release.prefix}guest`, readGit });
    log(`Guest image for this source: ${guest.tag} (fingerprint ${guest.shortFingerprint}).`);
    if (options.dryRun) return;

    const live = guestDeploy.describeLiveGuest(await readHealthOnce(getHealth, healthUrl));
    const decision = guestDeploy.decideGuestStep({
      hostOnly: options.hostOnly, firstGuestImage: options.firstGuestImage, build: guest, live,
    });
    log(`Guest image in use: ${live.known ? `${live.imageTag} (fingerprint ${live.fingerprint})` : `unknown, ${live.reason}`}.`);
    log(`Guest step: ${decision.run ? "needed" : decision.blocked ? `blocked without ${FIRST_GUEST_IMAGE}` : "skipped"} (${decision.reason}).`);
    const nothingDone = "Nothing was built, pushed, set or deployed.";
    if (options.firstGuestImage && live.known) {
      // The flag is the deliberate first switch only; it must not become a habit.
      throw new Error(`Deploy stopped: ${FIRST_GUEST_IMAGE} is only for a host whose guest image has no fingerprint. The image in use is ${live.imageTag} (fingerprint ${live.fingerprint}), so the guest step is automatic: run the deploy without the flag. ${nothingDone}`);
    }
    if (options.firstGuestImage && live.kind === "unreachable") {
      // Without an answer the image in use may well carry a fingerprint, and
      // the build below could then replace a tag in use before any test.
      throw new Error(`Deploy stopped: ${FIRST_GUEST_IMAGE} needs to see that the guest image in use has no fingerprint, and ${healthUrl} did not answer (${live.reason}). Run the command again when /health answers; to deploy only the host meanwhile: npm --prefix preview-host run deploy -- --host-only. ${nothingDone}`);
    }
    if (options.hostOnly && !options.applyStagedGuestImage && live.fingerprint !== guest.shortFingerprint) {
      warn(`WARNING: --host-only keeps the guest image in use (${live.imageTag ?? "unknown"}), which is not the one this source expects (${guest.tag}). The host will report guest.current false or null until the next deploy without --host-only.`);
    }
    if (options.guestNoCache && !decision.run && !decision.blocked) {
      warn(`${GUEST_NO_CACHE} has no effect: the guest step is skipped (${decision.reason}).`);
    }
    const planInput = {
      guest, hostApp, healthUrl, sourceSha: release.sourceSha, hostOnly: options.hostOnly,
      guestNoCache: options.guestNoCache, applyStagedGuestImage: options.applyStagedGuestImage,
      allowUnknownStagedGuestImage: options.allowUnknownStagedGuestImage,
    };
    if (decision.blocked) {
      // H22: the first switch of guest image is never a side effect of a host deploy.
      const refusal = guestDeploy.firstGuestImageRefusal({ build: guest, live });
      if (!options.plan) throw new Error([`Deploy stopped. ${nothingDone}`, ...refusal].join("\n"));
      log("Plan: the deploy would stop here, before anything is built, pushed, set or deployed.");
      for (const line of refusal) log(line);
      log(`With ${FIRST_GUEST_IMAGE} the steps would be:`);
      for (const line of planSteps({ ...planInput, guestStep: true })) log(line);
      log("--plan: nothing was built, pushed, set or deployed.");
      return;
    }
    if (options.plan) {
      log("Plan:");
      for (const line of planSteps({ ...planInput, guestStep: decision.run })) log(line);
      log("--plan: nothing was built, pushed, set or deployed.");
      return;
    }

    const fly = findExecutable();
    let rollback = null;
    if (decision.run) {
      rollback = await runGuestStep({
        guest, live, hostApp, hostDir, fly, runFly, runNpm, readGit, sleep, randomToken, signals,
        noCache: options.guestNoCache, log, warn,
      });
    } else {
      checkStagedGuestImage({ fly, runFly, hostApp, guest, live, options, cwd: release.contextDir, nothingDone, log, warn });
    }
    // From the stage on, Ctrl-C (or a kill) must not leave a staged secret
    // behind without a word: record it and say what is staged. Installed only
    // here: before the stage Ctrl-C stops the build at once, and the smoke
    // test has its own handler that destroys its machine.
    const interrupts = rollback ? guestDeploy.watchInterrupts(signals) : null;
    try {
      if (rollback) {
        const stageArgs = guestDeploy.stageGuestImageArgs(hostApp, guest.imageRef);
        log(`Guest 4/4: fly ${stageArgs.join(" ")}`);
        const staged = runFly(fly, stageArgs, { stdio: "inherit" });
        const signal = await interrupts.settle();
        if (signal) throw new Error(interruptedWhileStaging({ signal, hostApp, guest, rollback, during: "staging" }));
        if (staged?.error || staged?.status !== 0) {
          throw new Error(`Staging ${GUEST_IMAGE_SECRET} failed (${staged?.signal || staged?.status || staged?.error?.message}). ${guest.imageRef} is pushed and tested, the host is unchanged; run the deploy again.`);
        }
      }
      const stagedNote = rollback
        ? ` ${GUEST_IMAGE_SECRET} is staged as ${guest.imageRef} and applies at the next host deploy; to undo: ${rollback.join("  then  ")}`
        : "";
      const result = runFly(fly, deployArgs(release.sourceSha, guest.fingerprint), {
        cwd: release.contextDir, stdio: "inherit",
      });
      const signal = await interrupts?.settle();
      if (signal) throw new Error(interruptedWhileStaging({ signal, hostApp, guest, rollback, during: "host deploy" }));
      if (result.error) throw new Error(`Fly deploy failed (${result.error.message}).${stagedNote}`);
      if (result.status !== 0) throw new Error(`Fly deploy failed (${result.signal || result.status}).${stagedNote}`);
    } finally {
      interrupts?.stop();
    }
    let health;
    try {
      health = await assertLiveRelease(release.sourceSha, healthUrl, { getHealth, sleep, requireGuestCurrent: !options.hostOnly });
    } catch (error) {
      throw new Error(`${error.message}${rollback ? ` To return to the previous guest image: ${rollback.join("  then  ")}` : ""}`);
    }
    log(`Verified: ${healthUrl} reports release.sourceSha ${release.sourceSha}.`);
    if (!options.hostOnly) {
      log(`Verified: guest.current is true (${health.guest.imageTag}).`);
    } else if (health?.guest?.current !== true) {
      warn(`--host-only: ${describeGuestField(health?.guest)}. Run npm --prefix preview-host run deploy without --host-only to bring the guest image up to date.`);
    }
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

module.exports = {
  prepareDeployment,
  deployArgs,
  assertMergedSource,
  assertLiveRelease,
  fetchHealth,
  healthUrlFromFlyConfig,
  main,
};
